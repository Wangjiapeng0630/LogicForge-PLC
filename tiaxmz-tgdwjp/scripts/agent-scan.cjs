"use strict";
const { requireThat: check } = require("./repair-core.cjs");
const { calculate } = require("./agent-math.cjs");
const { parseNetwork } = require("./agent-lad.cjs");

function build(s, trace) {
  const { plc, term } = trace;
  const roots = trace.edges.filter((e) => !e.depth);
  check(
    roots.length &&
      roots.length <= 12 &&
      roots.every((e) => e.symbol === term && !e.ambiguous && e.operation),
    "目标写入不唯一、超出范围或无法解析",
  );
  const blocks = new Map(),
    nets = new Map();
  function network(id, n) {
    const source = [],
      evidence = [];
    let offset = 0;
    do {
      const page = s.read("network", { plc, id, n, offset });
      source.push(page.value.source);
      evidence.push(page.seq);
      offset = page.value.next;
    } while (offset !== null);
    return { plc, id, n, source: source.join("\n"), evidence };
  }
  for (const root of roots) {
    const { id, n } = root;
    if (!blocks.has(id)) {
      const impact = s.read("impact", { plc, id });
      const block = impact.value.nodes[0];
      check(
        block?.id === id && !block.ambiguous && !impact.value.truncated,
        "调用关系不完整",
      );
      const evidence = [impact.seq];
      let order;
      if (id !== "OB1") {
        check(
          /^FC\d+$/.test(id) &&
            block.callers.length === 1 &&
            block.callers[0].id === "OB1",
          "只支持 OB1 或从 OB1 唯一直接调用的 FC",
        );
        order = block.callers[0].n;
        const caller = network("OB1", order);
        const lines = caller.source
          .split("\n")
          .map((l) => l.replace(/^\d+ /, ""))
          .filter(Boolean);
        check(
          lines.join("\n") ===
            [
              "NETWORK",
              "RUNG wire#powerrail",
              '"' + block.name + '"()',
              "END_RUNG",
              "END_NETWORK",
            ].join("\n"),
          "调用并非无条件的单次直接调用",
        );
        evidence.push(...caller.evidence);
      }
      blocks.set(id, { order, evidence });
    }
    const key = id + "/" + n;
    if (nets.has(key)) continue;
    const net = network(id, n),
      block = blocks.get(id);
    net.evidence = [root.evidence[0], ...block.evidence, ...net.evidence];
    const parsed = parseNetwork(net);
    const writes = parsed.actions.filter((a) =>
      a.outputs.some((o) => o.name === term),
    );
    check(
      writes.length === roots.filter((e) => e.id === id && e.n === n).length &&
        writes.every((a) =>
          roots.some(
            (e) => e.id === id && e.n === n && e.operation.first === a.line,
          ),
        ),
      "索引与网络写入不一致",
    );
    nets.set(key, {
      ...parsed,
      id,
      n,
      order: block.order ?? n,
      evidence: net.evidence,
    });
  }
  const ordered = [...nets.values()].sort(
    (a, b) => a.order - b.order || a.n - b.n,
  );
  for (let i = 1; i < ordered.length; i++)
    check(
      ordered[i].id === ordered[i - 1].id ||
        ordered[i].order !== ordered[i - 1].order,
      "不能确认同网络内的跨块顺序",
    );
  const actions = ordered.flatMap((n) => n.actions),
    edges = ordered.flatMap((n) => n.edges),
    timers = ordered.flatMap((n) => n.timers);
  check(
    actions.length <= 48 && edges.length <= 12 && timers.length <= 6,
    "超出单轮状态分析规模",
  );
  check(
    new Set(edges.map((x) => x.memory)).size === edges.length,
    "边沿记忆位复用，不能独立回放",
  );
  check(
    new Set(timers.map((x) => x.instance)).size === timers.length,
    "定时器实例复用，不能独立回放",
  );
  const written = new Set(
    actions.flatMap((a) => a.outputs.map((o) => o.name).filter(Boolean)),
  );
  const contacts = new Set(),
    inputs = new Set(),
    resetEdges = new Set();
  function walk(node, reset = false) {
    if (!node) return;
    if (node.contact) contacts.add(node.contact);
    if (node.edge) {
      contacts.add(node.edge);
      if (reset) resetEdges.add(node.memory);
    }
    for (const sub of node.and || node.or || []) walk(sub, reset);
  }
  function data(tree) {
    if (!tree) return;
    if (tree.symbol && !written.has(tree.symbol)) inputs.add(tree.symbol);
    data(tree.left);
    data(tree.right);
  }
  for (const a of actions) {
    walk(a.gate);
    walk(a.reset, true);
    data(a.tree);
  }
  check(
    [...contacts].every((k) => !inputs.has(k) && !written.has(k)) &&
      edges.every(
        (e) =>
          !contacts.has(e.memory) &&
          !written.has(e.memory) &&
          !inputs.has(e.memory),
      ),
    "状态量别名或内部控制依赖未解析",
  );
  const writers = actions.filter((a) => a.outputs.some((o) => o.name === term));
  return {
    plc,
    term,
    actions,
    edges,
    timers,
    writers,
    resetEdges,
    contacts: [...contacts],
    inputs: [...inputs],
    order: ordered.map(({ id, n, order, evidence }) => ({
      id,
      n,
      obNetwork: order,
      evidence,
    })),
  };
}

function validate(m, sequence) {
  const { initial, rows, source } = sequence;
  check(
    ["synthetic", "recorded"].includes(source) &&
      Array.isArray(rows) &&
      rows.length >= 1 &&
      rows.length <= 128,
    "请注明来源并提供 1–128 个连续扫描",
  );
  const finite = (x) =>
    Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER;
  check(finite(initial?.value), "需要目标初值");
  for (const { memory } of m.edges)
    check(
      typeof initial.memory?.[memory] === "boolean",
      "缺少边沿记忆初值 " + memory,
    );
  for (const { instance, preset, op } of m.timers) {
    const t = initial.timers?.[instance];
    check(
      typeof t?.active === "boolean" &&
        Number.isInteger(t.elapsedMs) &&
        t.elapsedMs >= 0 &&
        t.elapsedMs <= preset,
      "定时器初态不完整 " + instance,
    );
    if (op === "TOF")
      check(
        typeof t.q === "boolean" &&
          (!t.active || (t.q && t.elapsedMs === 0)) &&
          (!t.q || t.elapsedMs < preset),
        "关断延时初态冲突 " + instance,
      );
  }
  const names = new Set([...m.contacts, ...m.inputs]);
  for (const [i, r] of rows.entries()) {
    check(
      r &&
        Number.isSafeInteger(r.dtMs) &&
        r.dtMs >= 0 &&
        r.dtMs <= 2147483647 &&
        finite(r.observed) &&
        finite(r.expected),
      "扫描 #" + (i + 1) + " 需要时间间隔、观测和期望",
    );
    check(
      r.inputs && Object.keys(r.inputs).every((k) => names.has(k)),
      "扫描包含未绑定输入",
    );
    for (const k of m.contacts)
      check(
        typeof r.inputs[k] === "boolean",
        "扫描 #" + (i + 1) + " 缺少布尔信号 " + k,
      );
    for (const k of m.inputs)
      check(finite(r.inputs[k]), "扫描 #" + (i + 1) + " 缺少数值 " + k);
  }
}

// Millisecond discrete model. Accrue the interval using the preceding enable.
// No inference about CPU scheduling, asynchronous writers or hardware inputs.
function replay(m, { initial, rows }, variant = {}) {
  const memory = new Map(Object.entries(initial.memory || {})),
    timers = new Map(Object.entries(structuredClone(initial.timers || {})));
  let value = initial.value;
  const scans = [];
  for (const [index, row] of rows.entries()) {
    const pulses = new Map(),
      state = new Map(Object.entries(row.inputs)),
      writes = [],
      updates = [];
    for (const edge of m.edges) {
      const previous = memory.get(edge.memory),
        now = state.get(edge.edge);
      const rising = edge.memory === variant.flip ? !edge.rising : edge.rising;
      pulses.set(edge.memory, previous !== now && now === rising);
      memory.set(edge.memory, now);
    }
    function enabled(g) {
      if (g.power) return true;
      if (g.and) return g.and.every(enabled);
      if (g.or) return g.or.some(enabled);
      if (g.contact) return state.get(g.contact) !== g.negated;
      if (g.edge) return pulses.get(g.memory);
      if (g.timer) return timers.get(g.timer).q;
      throw Error("未知使能路径");
    }
    for (const a of m.actions) {
      const on = enabled(a.gate);
      if (a.instance) {
        const t = timers.get(a.instance),
          reset = a.reset ? enabled(a.reset) : false;
        const before = t.elapsedMs;
        if (a.op === "TONR") {
          t.elapsedMs = reset
            ? 0
            : Math.min(a.preset, before + (t.active ? row.dtMs : 0));
          t.q = t.elapsedMs >= a.preset;
          t.active = on && !reset;
        } else {
          t.elapsedMs =
            on || t.active
              ? 0
              : t.q
                ? Math.min(a.preset, before + row.dtMs)
                : before;
          t.q = on || (t.q && t.elapsedMs < a.preset);
          t.active = on;
        }
        for (const o of a.outputs) if (o.name) state.set(o.name, t.elapsedMs);
        updates.push({
          instance: a.instance,
          on,
          reset,
          before,
          elapsedMs: t.elapsedMs,
          q: t.q,
        });
        continue;
      }
      if (!on) continue;
      const result = calculate(a.tree, (key) => {
        check(state.has(key), "缺少当前扫描内的中间值 " + key);
        return state.get(key);
      });
      check(
        Number.isFinite(result) && Math.abs(result) <= Number.MAX_SAFE_INTEGER,
        "算式超出推算范围",
      );
      for (const o of a.outputs) {
        if (o.name === m.term) {
          if (variant.mask === a && writes.length) continue;
          writes.push({ id: a.id, n: a.n, line: a.line, value: result });
          value = result;
        }
        state.set(o.name, result);
      }
    }
    scans.push({
      scan: index + 1,
      value,
      observed: row.observed,
      expected: row.expected,
      pulses: Object.fromEntries(pulses),
      timers: updates,
      writes,
    });
  }
  return scans;
}
module.exports = { build, replay, validate };
