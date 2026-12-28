"use strict";
const { infer, validateProbes } = require("./agent-hypotheses.cjs");
const { formula, simulate } = require("./agent-math.cjs");
const { requireThat: check } = require("./repair-core.cjs");

function screen(edge, goal) {
  const op = edge.operation;
  if (!op) return [];
  let t;
  try {
    t = formula(op);
  } catch {
    return [];
  }
  const hints = [];
  function add(kind, summary, check) {
    hints.push({ kind, summary, check });
  }
  if (t.sign === "+" && t.left.symbol && t.left.symbol === t.right.symbol)
    add(
      "duplicate-add",
      "相加的两路都取自 " + t.left.symbol,
      "确认是有意翻倍，还是漏接了另一路计数。",
    );
  if (t.sign === "/" && t.right.number === 0)
    add("zero-divisor", "分母为常量 0", "核对分母来源、使能和异常处理。");
  if (
    !edge.depth &&
    /百分|[%％](?![a-z])|percent/i.test(goal) &&
    t.sign === "*"
  ) {
    const scale =
      t.left.sign === "/"
        ? t.right.number
        : t.right.sign === "/"
          ? t.left.number
          : undefined;
    if (scale !== undefined && scale !== 100)
      add(
        "percent-scale",
        "比值乘以 " + scale,
        "若 PLC 约定输出 0–100%，请核对倍率和 HMI 二次缩放。",
      );
  }
  if (
    !edge.depth &&
    /清零|复位|reset/i.test(goal) &&
    op.reset &&
    /^move$/i.test(op.operator) &&
    t.number !== undefined &&
    t.number !== 0
  )
    add(
      "reset-value",
      "同一梯级中 " + op.reset + " 触点之后写入 " + t.number,
      "确认触点是否控制此赋值、复位目标和后续覆盖。",
    );
  return hints;
}

function diagnose(s, task) {
  const { goal, station: plc } = s.identity;
  const { read } = s;
  const ask = (question, candidates = [], diagnoses = []) =>
    s.report("needs_input", { question, candidates, diagnoses });
  const query = (term) =>
    read("resolve", { term, ...(plc ? { plc } : {}) }).value;
  if (goal.length > 1024)
    return ask("请将描述缩短到 1024 字以内，包含变量名或地址。");
  const found = query(goal);
  if (found.question && (!task.term || !found.matches.length))
    return ask(found.question, found.matches);
  let matches = found.matches;
  if (task.term) {
    const exact = query(task.term);
    if (exact.question) return ask(exact.question, exact.matches);
    matches = exact.matches.filter(
      (m) => m.byAddress || m.term.toLowerCase() === task.term.toLowerCase(),
    );
    if (found.matches.length)
      matches = matches.filter((m) =>
        found.matches.some((f) => f.term === m.term && f.plc === m.plc),
      );
    else
      matches = matches.filter((m) => {
        const scoped = read("resolve", { term: goal, plc: m.plc }).value;
        return !scoped.question && !scoped.matches.length;
      });
    if (matches.length !== 1)
      return ask(
        "目标变量或站点不唯一，或与描述不一致。请核对 PLC 和标签。",
        found.matches,
      );
  }
  if (
    !matches.length ||
    matches.length > 3 ||
    matches.some((m) => matches.filter((x) => x.plc === m.plc).length > 1)
  )
    return ask("请指定一个目标标签或地址和 PLC 站点。", matches);
  if (matches.length > 1 && matches.some((m) => m.term !== matches[0].term))
    return ask("发现多个目标，请明确要诊断的变量和站点。", matches);
  const timing =
    task.timing === true ||
    task.sequence !== undefined ||
    (task.timing === undefined &&
      task.probes === undefined &&
      task.samples === undefined &&
      /上升沿|下降沿|扫描末|同一扫描|后写覆盖|复位时序|时序异常|定时器复位/.test(
        goal,
      ));
  if (timing)
    check(
      task.probes === undefined &&
        task.samples === undefined &&
        (!Object.hasOwn(task, "sequence") || !!task.sequence),
      "时序验证需单独使用有效的 sequence",
    );
  const samples = task.samples ?? [];
  if (task.probes !== undefined) {
    validateProbes(task.probes);
    check(!samples.length, "请分开使用整条路径样本和单指令样本");
  }
  check(
    Array.isArray(samples) && samples.length <= 32,
    "每轮最多提供 32 组样本",
  );
  const diagnoses = matches.map(({ plc, term, address }) => {
    const { traces } = require("./agent-trace.cjs").collect(s, { plc, term });
    const origins = traces.flatMap((t) => t.origins),
      links = traces.flatMap((t) => t.links);
    const omitted = traces.some((t) => t.omitted);
    const findings = [],
      sources = [],
      warnings = traces
        .flatMap((t) => t.notes)
        .filter((v) => /先调用|后续网络|交叉引用不完整/.test(v));
    for (const view of traces)
      for (const e of view.edges) {
        check(view.plc === e.plc, "跨站写入需单独确认");
        const { plc, id, n, symbol, route, evidence } = e;
        const location = { plc, id, n, symbol, route, evidence };
        const op = e.operation;
        if (op) {
          location.first = op.first;
          location.output = op.output;
        }
        sources.push({ ...location, line: e.line, depth: e.depth });
        if (e.ambiguous || e.route.startsWith("未确认")) {
          warnings.push(plc + " " + id + " N" + n + " 未确认 OB 调用路径");
          continue;
        }
        for (const hint of screen(e, goal))
          findings.push({ ...location, ...hint });
      }
    if (omitted) warnings.push("追踪结果有截断，无法确认全部写入。");
    if (origins.length) warnings.push("存在跨站来源候选，需另查通信写入。");
    const results =
      matches.length === 1 && !omitted && !origins.length && !links.length
        ? samples.map((sample) => simulate(traces[0].edges, sample))
        : [];
    return {
      plc,
      term,
      address,
      findings,
      timing:
        timing && matches.length === 1
          ? require("./agent-timing.cjs").testTiming(
              s,
              traces[0],
              task.sequence,
              omitted ||
                origins.length ||
                links.length ||
                warnings.some((w) => /未确认|截断|不完整/.test(w)),
            )
          : undefined,
      verification:
        !timing && matches.length === 1 && !samples.length
          ? infer(
              s,
              traces[0],
              task.probes,
              omitted ||
                origins.length ||
                links.length ||
                warnings.some((w) => /未确认|截断|不完整/.test(w)),
            )
          : undefined,
      sources,
      origins,
      links,
      warnings,
      results,
      assumption: results.length
        ? "仅在普通算式已执行、复位支路不生效且输入稳定时做数学推算。未模拟 PLC 数据类型、溢出、时序或 HMI 缩放。"
        : undefined,
    };
  });
  if (matches.length > 1)
    return ask(
      "同名标签出现在多个站点，请确认画面绑定的 PLC 和地址。确认前不做样本推算。",
      matches,
      diagnoses,
    );
  const d = diagnoses[0];
  if (timing) {
    if (d.timing?.status === "supported")
      return s.report("observed", { diagnoses });
    return ask(d.timing?.question || "请核实扫描路径。", [], diagnoses);
  }
  if (
    samples.length &&
    (!d.results.length ||
      d.results.some((r) => r.unknown || Math.abs(r.observedDelta) > 1e-6))
  )
    return ask(
      "静态推算不足以解释观测，请核对输入、写入条件和观测时刻。",
      matches,
      diagnoses,
    );
  if (d.warnings.some((w) => /未确认|截断|不完整/.test(w)))
    return ask(
      "写入路径或引用覆盖不完整，请核对调用条件和外部写入。",
      matches,
      diagnoses,
    );
  if (task.probes) {
    const proof = d.verification;
    if (proof?.status === "supported")
      return s.report("observed", { diagnoses });
    return ask(proof?.question || "需核实指令和输入。", [], diagnoses);
  }
  if (!d.findings.length && d.verification?.question)
    return ask(d.verification.question, [], diagnoses);
  if (!d.findings.length)
    return ask(
      "当前规则未定位可疑算式。请补充触发条件、观测值及预期值，不能据此判定正常。",
      [],
      diagnoses,
    );
  return s.report("observed", { diagnoses });
}
module.exports = { diagnose, screen };
