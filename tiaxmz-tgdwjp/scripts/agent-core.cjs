"use strict";
const { randomUUID } = require("node:crypto");
const { sha } = require("./fault-map.cjs");
const { requireThat: check } = require("./repair-core.cjs");
const tools = require("./agent-tools.cjs"),
  plans = require("./agent-plan.cjs");
const digest = (x) => sha(JSON.stringify(x));
const key = (plc, id, n) => JSON.stringify([plc, id, n ?? null]);
const version = "3.0.0-alpha.1";
const limits =
  "仅离线静态证据。未核实执行条件、通信成功、地址别名、HMI 或现场行为。";
function session(config, { budget = 48, signal, onEvent = () => {} } = {}) {
  check(
    Number.isInteger(budget) && budget > 0 && budget <= 128,
    "工具预算需为 1 至 128",
  );
  const a = tools.open(config);
  const station = config.plc;
  if (station) a.current.plc(station);
  const { current, reference } = a;
  const id = randomUUID(),
    goal = config.goal;
  check(
    typeof goal === "string" && goal.trim() && goal.length <= 4096,
    "需要明确任务目标",
  );
  const evidence = [],
    cache = new Map(),
    pages = new Map();
  const identity = {
    version,
    id,
    goal,
    station,
    project: current.d.project,
    tia: current.d.version,
    sourceHash: current.d.sourceHash,
    index: current.stamp,
    reference: reference?.stamp,
    localOnly: a.localOnly,
  };
  let used = 0,
    closed = false,
    proposal = null;
  function active() {
    check(!closed, "本轮已结束");
    signal?.throwIfAborted();
    check(used++ < budget, "本轮工具预算已用完");
    a.checkIndex();
  }
  function read(name, args = {}) {
    active();
    const k = digest([name, args]);
    if (cache.has(k)) return structuredClone(cache.get(k));
    const value = a.read(name, args);
    a.checkIndex();
    const event = {
      seq: evidence.length + 1,
      name,
      args: structuredClone(args),
      hash: digest(value),
    };
    const record = { ...event, value };
    if (name === "network" || name === "block") {
      const page = key(args.plc, args.id, name === "network" ? args.n : null);
      if ((args.offset ?? 0) === (pages.get(page) ?? 0))
        pages.set(page, value.next === null ? -1 : value.next);
    }
    evidence.push(event);
    cache.set(k, record);
    onEvent(structuredClone(record));
    return structuredClone(record);
  }
  function preview(spec) {
    active();
    a.guard();
    const source = structuredClone(spec);
    const seen = (plc, id, n) => pages.get(key(plc, id, n)) === -1;
    const candidate = plans.prepare(a, source, seen);
    check(
      !station || candidate.documents.every((x) => x.plc === station),
      "提案跨出指定目标站",
    );
    const packet = {
      ...identity,
      level: "L1",
      evidence: structuredClone(evidence),
      ...candidate,
    };
    const fingerprint = digest(packet);
    proposal = { source, packet, fingerprint };
    closed = true;
    return structuredClone({ ...packet, fingerprint });
  }
  function report(state, details = {}) {
    closed = true;
    if (state !== "stopped" && state !== "declined") a.guard();
    return {
      ...identity,
      state,
      limits,
      gaps: current.d.gaps,
      referenceGaps: reference?.d.gaps,
      evidence: structuredClone(evidence),
      ...details,
    };
  }
  // The host owns this method. A model receives only observations, never this handle.
  async function review({ authorize, output, execute, timeout = 120000 }) {
    check(
      proposal && proposal.source.kind !== "documents" && !a.localOnly,
      "没有可执行的待审提案",
    );
    const pending = proposal;
    proposal = null;
    const challenge = {
      ...pending.packet,
      input: a.input,
      output,
      fingerprint: pending.fingerprint,
      nonce: randomUUID(),
    };
    check(
      Number.isInteger(timeout) && timeout > 0 && timeout <= 180000,
      "审批时限无效",
    );
    const expires = Date.now() + timeout;
    const abort = AbortSignal.any([
      AbortSignal.timeout(timeout),
      ...(signal ? [signal] : []),
    ]);
    abort.throwIfAborted();
    let timer;
    let decision;
    try {
      decision = await Promise.race([
        Promise.resolve().then(() =>
          authorize(structuredClone(challenge), abort),
        ),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), timeout);
          abort.addEventListener("abort", () => resolve(null), { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (
      abort.aborted ||
      Date.now() >= expires ||
      decision?.allow !== true ||
      ["nonce", "id", "fingerprint"].some((k) => decision[k] !== challenge[k])
    )
      return report("declined");
    const guard = () => {
      signal?.throwIfAborted();
      a.guard();
    };
    guard();
    const fresh = plans.prepare(a, pending.source, () => true);
    check(
      digest({ ...identity, level: "L1", evidence, ...fresh }) ===
        pending.fingerprint,
      "提案已变化",
    );
    const apply = execute ?? require("./agent-execute.cjs").apply;
    const approval = {
      id: decision.id,
      nonce: decision.nonce,
      allow: decision.allow,
      fingerprint: decision.fingerprint,
      approvedAt: new Date().toISOString(),
    };
    return apply({
      a,
      spec: pending.source,
      challenge,
      approval,
      output,
      guard,
    });
  }
  return {
    identity: structuredClone(identity),
    tools: structuredClone(a.tools),
    read,
    preview,
    report,
    review,
    restore: (diff) => plans.restore(a, diff),
    remaining: () => budget - used,
  };
}

// Provider contract: next({goal, tools, last, remaining}) returns one typed action.
// No provider-controlled paths, execution verbs, approval decisions or automatic fallback.
async function drive(s, next) {
  check(!s.identity.localOnly, "只读采集仅支持本机追踪，不能交给模型");
  let last = null;
  try {
    while (s.remaining() > 0) {
      const step = await next({
        goal: s.identity.goal,
        station: s.identity.station,
        tools: structuredClone(s.tools),
        last,
        remaining: s.remaining(),
      });
      if (step?.type === "read") last = s.read(step.tool, step.args);
      else if (step?.type === "propose")
        return s.report("proposed", { proposal: s.preview(step.spec) });
      else if (
        ["ask", "finish"].includes(step?.type) &&
        typeof step.text === "string" &&
        step.text.trim()
      ) {
        check(step.type === "ask" || last, "没有读取证据");
        return s.report(step.type === "ask" ? "needs_input" : "reported", {
          text: step.text,
        });
      } else throw Error("模型动作不在允许范围");
    }
    return s.report("needs_input", {
      question: "工具预算已用完，请缩小站点或网络范围。",
    });
  } catch (e) {
    return s.report("stopped", { reason: e.message });
  }
}

function local(s, task) {
  const read = (name, args) => s.read(name, args).value;
  const page = (tool, args) => {
    let offset = 0;
    do {
      offset = read(tool, { ...args, offset }).next;
    } while (offset !== null);
  };
  const inspect = ({ plc, id, n }) => {
    page(
      n == null ? "block" : "network",
      n == null ? { plc, id } : { plc, id, n },
    );
    return read("impact", { plc, id });
  };
  const station = task.plc ? { plc: task.plc } : {};
  const project = read("overview");
  const mode = task.mode ?? "trace";
  if (mode === "overview") return s.report("observed", { project });
  if (mode === "compare" || mode === "restore") {
    const diff = read("compare", station);
    if (mode === "compare" || !diff.count)
      return s.report("compared", { diff });
    try {
      for (const x of diff.rows) if (x.id && x.n) inspect(x);
      const spec = s.restore(diff);
      return s.report("proposed", { diff, proposal: s.preview(spec) });
    } catch (e) {
      return s.report("needs_input", { diff, question: e.message });
    }
  }
  if (mode === "proposal") {
    const v = task.proposal;
    if (v.kind === "develop") {
      inspect({ plc: v.plc, id: "OB1" });
      page("tags", { plc: v.plc });
    } else for (const x of v.edits ?? v.documents ?? []) inspect(x);
    return s.report("proposed", { proposal: s.preview(v) });
  }
  if (mode === "impact") {
    const impact = inspect({ plc: task.plc, id: task.id });
    return s.report("observed", { impact });
  }
  check(mode === "trace", "未知任务模式");
  if (!task.term && s.identity.goal.length > 1024)
    return s.report("needs_input", {
      question: "请给出目标站点和简短变量名或地址。",
    });
  const found = read("resolve", {
    ...station,
    term: task.term || s.identity.goal,
  });
  if (found.question || found.matches.length !== 1) {
    if (!found.question && task.term && task.plc && !found.matches.length)
      found.matches.push({ plc: task.plc, term: task.term });
    else
      return s.report("needs_input", {
        question: found.question || "请指定唯一的 PLC 和变量名或地址。",
        candidates: found.matches,
      });
  }
  const queue = [found.matches[0]],
    visited = new Set(),
    networks = new Set(),
    traces = [],
    impacts = new Map();
  const net = (x) => {
    const k = key(x.plc, x.id, x.n);
    if (networks.has(k)) return;
    networks.add(k);
    page("network", { plc: x.plc, id: x.id, n: x.n });
    const b = key(x.plc, x.id);
    if (!impacts.has(b))
      impacts.set(b, read("impact", { plc: x.plc, id: x.id }));
  };
  try {
    while (queue.length) {
      const { plc, term } = queue.shift(),
        k = JSON.stringify([plc, term]);
      if (visited.has(k)) continue;
      visited.add(k);
      const view = read("lookup", { plc, term });
      traces.push({
        plc,
        term,
        origins: view.origins,
        edges: view.edges,
        notes: view.notes,
        nativeRows: view.nativeRows,
        rows: view.rows,
        omitted: view.omitted,
      });
      for (const x of view.links) {
        net(x);
        queue.push({ plc: x.from, term: x.label || x.src });
      }
      for (const x of view.edges) {
        net(x);
        // Follow incoming communication for operands that have no local writer.
        if (x.depth === 0)
          for (const input of x.inputs)
            if (!view.edges.some((y) => y.depth > 0 && y.symbol === input))
              queue.push({ plc, term: input });
      }
    }
  } catch (e) {
    return s.report("stopped", { reason: e.message, traces });
  }
  const hit = traces.some(
    (x) => x.rows.length || x.nativeRows.length || x.origins.length,
  );
  return s.report(hit ? "observed" : "needs_input", {
    traces,
    impact: [...impacts.values()],
    question: hit
      ? undefined
      : "没有足够的匹配证据，请核对站点、名称及外部来源。",
  });
}
module.exports = { session, local, drive, version };
