"use strict";
// Local, bounded experiments on verified LAD slices. No simulator or model transport.
const fs = require("node:fs"),
  path = require("node:path");
const { requireThat: check, save } = require("./repair-core.cjs");
const { sha } = require("./fault-map.cjs");
const { open } = require("./agent-tools.cjs");
const { collect } = require("./agent-trace.cjs");
const { build, replay } = require("./agent-scan.cjs");
const { destination } = require("./agent-execute.cjs");
const limits = {
  targets: 128,
  readsPerTarget: 160,
  windows: 128,
  hypotheses: 12,
};
const unique = (xs) => [...new Set(xs)].sort();
function discover(a, station) {
  const targets = new Map();
  const plcs = a.current.d.plcs.filter((p) => !station || p.plc === station);
  check(plcs.length, "找不到指定站点");
  for (const p of plcs)
    for (const b of p.blocks) {
      if (b.language !== "LAD" || !b.source) continue;
      for (const match of a.current.raw
        .get(b.hash)
        .matchAll(
          /^\s*out\d*\s*=>\s*("[^"\r\n]+"(?:\.(?:[\p{L}\p{N}_]+|"[^".\r\n]+"))?)\s*,?\s*$/gmu,
        )) {
        const term = match[1].replaceAll('"', "");
        const key = JSON.stringify([p.plc, term]);
        targets.set(key, { plc: p.plc, term });
      }
    }
  return targets;
}
function model(a, target, log) {
  const station = a.current.plc(target.plc);
  check(!station.partial, "站点快照不完整");
  const s = {
    read(name, args) {
      check(log.length < limits.readsPerTarget, "超过目标读取预算");
      const value = a.read(name, args);
      const seq = log.length + 1;
      log.push({ seq, name, args, hash: sha(JSON.stringify(value)) });
      return { seq, value };
    },
  };
  const { traces } = collect(s, target);
  const notes = unique(traces.flatMap((t) => t.notes));
  check(
    traces.length &&
      !traces.some(
        (t) =>
          t.omitted ||
          t.links.length ||
          t.origins.length ||
          t.edges.some((e) => e.ambiguous || e.route.startsWith("未确认")),
      ) &&
      !notes.some((v) => /截断|交叉引用不完整/.test(v)),
    "来源、调用或跨站依赖未确认",
  );
  const m = build(s, traces[0]);
  return { ...m, notes };
}
// Each candidate changes only the in-memory expression or replay option.
function variants(m) {
  const out = [];
  // Restrict mutations to arithmetic that can feed a target writer.
  const needed = new Set([m.term]);
  const relevant = new Set();
  function visit(tree) {
    if (!tree) return;
    if (tree.symbol) needed.add(tree.symbol);
    visit(tree.left);
    visit(tree.right);
  }
  for (const a of [...m.actions].reverse()) {
    if (!a.outputs.some((o) => needed.has(o.name))) continue;
    relevant.add(a);
    visit(a.tree);
  }
  for (const edge of m.edges)
    out.push({
      kind: "flip_edge",
      at: edge,
      model: m,
      options: { flip: edge.memory },
    });
  for (const a of m.writers.slice(1))
    out.push({
      kind: "mask_late_write",
      at: a,
      model: m,
      options: { mask: a },
    });
  for (const [i, a] of m.actions.entries()) {
    if (!a.tree?.sign || !relevant.has(a)) continue;
    const copy = structuredClone(m),
      t = copy.actions[i].tree;
    const swap = ["-", "/"].includes(t.sign);
    if (swap) [t.left, t.right] = [t.right, t.left];
    else t.sign = t.sign === "+" ? "-" : "/";
    out.push({
      kind: swap ? "swap_operands" : "change_operator",
      at: { id: a.id, n: a.n, line: a.line, before: a.tree, after: t },
      model: copy,
    });
  }
  return out.slice(0, limits.hypotheses);
}
function* windows(models) {
  const all = (k) => unique(models.flatMap((m) => m[k]));
  const bits = all("contacts"),
    nums = all("inputs");
  const signals = unique(models.flatMap((m) => m.edges.map((e) => e.edge)));
  const gates = bits.filter((x) => !signals.includes(x));
  check(!bits.some((x) => nums.includes(x)), "两个模型对输入类型的要求冲突");
  check(gates.length <= 30 && nums.length <= 48, "输入组合超出预算");
  // Do not seed a missing internal write from the other slice's external inputs.
  const external = new Set([...bits, ...nums]);
  for (const m of models)
    check(
      m.actions.every((a) => a.outputs.every((o) => !external.has(o.name))) &&
        m.edges.every((e) => !external.has(e.memory)),
      "两个模型的内部状态与边界输入冲突",
    );
  const initial = {
    value: 1,
    memory: Object.fromEntries(
      models.flatMap((m) => m.edges.map((e) => [e.memory, false])),
    ),
    timers: Object.fromEntries(
      models.flatMap((m) =>
        m.timers.map((t) => [
          t.instance,
          { active: false, elapsedMs: 0, q: false },
        ]),
      ),
    ),
  };
  const max = 2 ** gates.length - 1;
  const masks = new Set([0, max]);
  for (let i = 0; i < gates.length; i++) {
    masks.add(2 ** i);
    masks.add(max - 2 ** i);
  }
  for (let i = 0; i <= max && masks.size < limits.windows; i++) masks.add(i);
  const times = models.some((m) => m.timers.length)
    ? [0, 11, 17, 23, 31, 43, 59, 71]
    : signals.length
      ? [0, 11, 17, 23, 31]
      : [0, 11];
  let count = 0;
  for (const mask of masks) {
    // Try simultaneous transitions and independent pulses for multiple edge inputs.
    for (const pulse of signals.length > 1 ? [null, ...signals] : [null]) {
      if (++count > limits.windows) return;
      const rows = times.map((dtMs, i) => ({
        dtMs,
        inputs: Object.fromEntries([
          ...gates.map((name, j) => [name, Boolean(mask & (1 << j))]),
          ...signals.map((name) => [
            name,
            (!pulse || pulse === name) && [1, 2, 5, 6].includes(i),
          ]),
          ...nums.map((name, j) => [
            name,
            2 + 3 * (i % 2 ? nums.length - 1 - j : j) + i,
          ]),
        ]),
      }));
      yield { source: "synthetic", initial, rows };
    }
  }
}
// Compare action structure independently of source line renumbering.
function changes(left, right) {
  const clean = (obj) =>
    JSON.parse(
      JSON.stringify(obj, (k, v) =>
        ["line", "evidence", "plc"].includes(k) ? undefined : v,
      ),
    );
  const index = (m) => {
    const rows = new Map(),
      counts = new Map();
    for (const a of m.actions) {
      const key = a.id + " N" + a.n;
      const ordinal = (counts.get(key) || 0) + 1;
      counts.set(key, ordinal);
      rows.set(key + " #" + ordinal, a);
    }
    return rows;
  };
  const before = index(left),
    after = index(right),
    out = [];
  for (const location of unique([...before.keys(), ...after.keys()])) {
    const a = before.get(location),
      b = after.get(location);
    if (!a || !b) {
      out.push({
        location,
        field: "action",
        before: a || null,
        after: b || null,
      });
      continue;
    }
    for (const field of [
      "op",
      "gate",
      "tree",
      "outputs",
      "instance",
      "preset",
      "reset",
    ]) {
      const x = clean(a[field] ?? null),
        y = clean(b[field] ?? null);
      if (JSON.stringify(x) !== JSON.stringify(y))
        out.push({
          location,
          field,
          baseLine: a.line,
          candidateLine: b.line,
          before: x,
          after: y,
        });
    }
  }
  return out;
}
function details(m) {
  return {
    notes: m.notes,
    order: m.order,
    contacts: m.contacts,
    inputs: m.inputs,
    edges: m.edges,
    writers: m.writers,
  };
}
function experiment(m, other) {
  const trials = other ? [{ kind: "snapshot", model: other }] : variants(m);
  const hypotheses = trials.map(({ kind, at }) => ({
    kind,
    at,
    compared: 0,
    blocked: 0,
  }));
  const cases = [],
    reached = new Set();
  let attempted = 0,
    blocked = 0,
    reason,
    otherWrites = false;
  for (const stimulus of windows(other ? [m, other] : [m])) {
    attempted++;
    let base;
    try {
      base = replay(m, stimulus);
    } catch (e) {
      blocked++;
      reason ??= e.message;
      continue;
    }
    const fresh = [];
    for (const scan of base)
      for (const w of scan.writes) {
        const key = [w.id, w.n, w.line].join("/");
        if (!reached.has(key)) {
          fresh.push(key);
          reached.add(key);
        }
      }
    const contrasts = [];
    for (const [i, t] of trials.entries()) {
      const h = hypotheses[i];
      if (h.witness) continue;
      let alt;
      try {
        alt = replay(t.model, stimulus, t.options);
      } catch (e) {
        h.blocked++;
        h.reason ??= e.message;
        continue;
      }
      h.compared++;
      otherWrites ||= alt.some((row) => row.writes.length);
      const first = base.findIndex((row, k) => row.value !== alt[k].value);
      if (first < 0) continue;
      h.witness = {
        case: cases.length + 1,
        scan: first + 1,
        base: base[first].value,
        alternative: alt[first].value,
      };
      contrasts.push({ hypothesis: i + 1, alternative: alt });
    }
    if (fresh.length || contrasts.length)
      cases.push({ id: cases.length + 1, stimulus, fresh, base, contrasts });
  }
  const distinguished = hypotheses.filter((h) => h.witness).length;
  const status =
    other && distinguished
      ? "different"
      : !reached.size || (other && !otherWrites)
        ? "not_exercised"
        : !other
          ? "designed"
          : blocked || hypotheses[0].blocked
            ? "inconclusive"
            : "no_difference_in_window";
  return {
    status,
    attempted,
    blocked,
    reason,
    distinguished,
    hypotheses,
    cases,
  };
}
function describe(x) {
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (x.symbol) return x.symbol;
  if (x.number !== undefined) return String(x.number);
  if (x.sign)
    return (
      "(" + describe(x.left) + " " + x.sign + " " + describe(x.right) + ")"
    );
  if (x.edge)
    return (x.rising ? "上升沿 " : "下降沿 ") + x.edge + " [" + x.memory + "]";
  if (x.power) return "常通";
  if (x.contact) return (x.negated ? "非 " : "") + x.contact;
  if (x.timer) return x.timer + ".Q";
  if (x.and || x.or)
    return (
      "(" + (x.and || x.or).map(describe).join(x.and ? " 与 " : " 或 ") + ")"
    );
  return JSON.stringify(x);
}
const labels = {
  different: "推算有差异",
  not_exercised: "未触发有效对照",
  designed: "已生成",
  inconclusive: "部分窗口无法计算",
  no_difference_in_window: "窗口内未见差异",
  unsupported: "无法建模",
  missing: "目标不匹配",
  budget: "超出预算",
};
function render(report) {
  const lines = [
    "# LogicForge·序匠 离线测试设计",
    "",
    report.scope,
    "",
    ...Object.entries(report.counts).map(
      ([key, n]) => "- " + labels[key] + " " + n,
    ),
    "",
    "## 逐目标结果",
    "",
    "以下为纯文本记录。详见 report.json 中的 cases、hypotheses 和 evidence。",
    "",
  ];
  // Lead with observable differences, leave unknowns and unchanged targets visible.
  const ordered = [...report.results].sort(
    (x, y) =>
      Number(y.status === "different") - Number(x.status === "different"),
  );
  for (const r of ordered) {
    const w = r.hypotheses?.find((h) => h.witness)?.witness;
    const loc = r.base?.order.map((o) => o.id + " N" + o.n).join("、") || "";
    lines.push(
      "    " +
        [
          r.plc,
          r.term,
          loc,
          labels[r.status],
          r.error || r.reason || "",
          w
            ? (r.status === "different"
                ? "对照"
                : "假设 " + r.hypotheses.find((h) => h.witness).kind) +
              " 用例 " +
              w.case +
              " 第 " +
              w.scan +
              " 扫描 " +
              w.base +
              " → " +
              w.alternative
            : "",
          ...unique([...(r.base?.notes || []), ...(r.candidate?.notes || [])]),
        ]
          .join(" ")
          .replace(/[\r\n]/g, " ")
          .trimEnd(),
    );
    if (r.status === "designed")
      lines.push(
        "      保留 " +
          r.cases.length +
          " 个用例，区分 " +
          r.distinguished +
          " / " +
          r.hypotheses.length +
          " 个假设",
      );
    if (r.status === "different") {
      const c = r.cases[w.case - 1];
      lines.push("      假设初态 " + JSON.stringify(c.stimulus.initial));
      for (const [i, row] of c.stimulus.rows.slice(0, w.scan).entries()) {
        lines.push(
          "      扫描 " +
            (i + 1) +
            "  +" +
            row.dtMs +
            " ms  " +
            JSON.stringify(row.inputs) +
            "  两侧推算 " +
            c.base[i].value +
            " / " +
            c.contrasts[0].alternative[i].value,
        );
      }
      for (const item of r.changes)
        lines.push(
          "      " +
            (
              item.location +
              " " +
              item.field +
              "  " +
              describe(item.before) +
              " → " +
              describe(item.after)
            ).replace(/[\r\n]/g, " "),
        );
      lines.push(
        "      复核基线是否符合需求。若应保持基线行为，先核对上列改动及上游约束，修改后重放同一输入。",
      );
    }
  }
  return lines.join("\n") + "\n";
}
function design(snapshot, output, { candidate, station } = {}) {
  const a = open({ snapshot, mode: "diagnose" }),
    b = candidate ? open({ snapshot: candidate, mode: "diagnose" }) : null;
  const left = discover(a, station),
    right = b ? discover(b, station) : left;
  const keys = unique([...left.keys(), ...right.keys()]);
  const results = [],
    counts = {};
  for (const [index, key] of keys.entries()) {
    const target = left.get(key) || right.get(key);
    const evidence = { base: [], candidate: [] };
    const r = { ...target, evidence };
    if (index >= limits.targets) r.status = "budget";
    else if (!left.has(key) || !right.has(key)) r.status = "missing";
    else
      try {
        const m = model(a, target, evidence.base);
        r.base = details(m);
        const other = b && model(b, target, evidence.candidate);
        if (other) {
          r.candidate = details(other);
          r.changes = changes(m, other);
        }
        Object.assign(r, experiment(m, other));
      } catch (e) {
        r.status = "unsupported";
        r.error = e.message;
      }
    results.push(r);
    counts[r.status] = (counts[r.status] || 0) + 1;
  }
  const report = {
    schema: 1,
    mode: b ? "compare-tests" : "design-tests",
    level: "L0",
    scope:
      "仅对 LAD 符号输出所在网络做合成输入推算。初值和上游输入是假设，可能在整线不可达。未验证别名、PLC 数值精度、调度或硬件行为。差异不判定故障，未见差异不证明等价。未运行 PLCSIM，未写工程。",
    limits,
    baseline: a.current.stamp,
    candidate: b?.current.stamp,
    station,
    counts,
    results,
  };
  a.guard();
  b?.guard();
  const dir = destination({ snapshot: a.snapshot, reference: b }, output);
  save(path.join(dir, "report.json"), report);
  fs.writeFileSync(path.join(dir, "summary.md"), render(report));
  return {
    dir,
    counts,
    targets: results.length,
    witnesses: results.reduce((sum, r) => sum + (r.distinguished || 0), 0),
  };
}
module.exports = { design, discover, model };
