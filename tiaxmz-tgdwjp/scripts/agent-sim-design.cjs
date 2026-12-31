"use strict";
// Compile a fresh differential witness into a restricted LF_Proof trial.
// No simulator driver, authorization, or untrusted executable text here.
const fs = require("node:fs"),
  path = require("node:path");
const { isDeepStrictEqual: equal } = require("node:util");
const { requireThat: check, save, json } = require("./repair-core.cjs");
const { sha } = require("./fault-map.cjs");
const { design } = require("./agent-test-design.cjs");

function project(result) {
  check(
    result.status === "different" &&
      result.changes?.length === 1 &&
      result.changes[0].field === "gate",
    "需要单一触发条件差异",
  );
  const { base, candidate } = result;
  check(
    [base, candidate].every(
      (m) => m.edges.length === 1 && m.inputs.length === 2 && !m.notes.length,
    ),
    "依赖或边沿不唯一",
  );
  const edge = base.edges[0],
    alt = candidate.edges[0];
  const { id: block, n: network, memory, edge: signal } = edge;
  check(/^FC[0-9]+$/.test(block), "目前只支持 FC 网络");
  const change = result.changes[0];
  const before = structuredClone(change.before),
    trigger = before?.and?.[0]?.and?.[1],
    enable = before?.and?.[1]?.contact;
  check(
    edge.rising === false &&
      alt.rising === true &&
      alt.memory === memory &&
      alt.edge === signal &&
      alt.id === block &&
      alt.n === network &&
      enable &&
      equal(before, {
        and: [
          {
            and: [
              { power: true },
              { id: block, n: network, edge: signal, memory, rising: false },
            ],
          },
          { contact: enable, negated: false },
        ],
      }),
    "只支持下降沿串联常开使能",
  );
  trigger.rising = true;
  check(equal(before, change.after), "存在额外门控差异");
  const [writer, ...rest] = base.writers;
  const t = writer.tree;
  const numerator = t?.left?.left?.symbol,
    denominator = t?.left?.right?.symbol;
  check(
    writer.op === "Calculate" &&
      writer.id === block &&
      writer.n === network &&
      writer.line === change.baseLine &&
      numerator &&
      denominator &&
      numerator !== denominator &&
      equal(t, {
        left: {
          left: { symbol: numerator },
          sign: "/",
          right: { symbol: denominator },
        },
        sign: "*",
        right: { number: 100 },
      }) &&
      rest.every(
        (a) =>
          a.op === "Move" &&
          a.tree.number === 0 &&
          a.id === block &&
          a.n > network,
      ),
    "需要单一百分比计算及可禁用的后续清零",
  );
  const inactive = base.contacts.filter((k) => k !== signal && k !== enable);
  const witness = result.hypotheses[0]?.witness;
  const sample = result.cases.find((c) => c.id === witness?.case);
  const rows = sample?.stimulus?.rows;
  check(
    sample?.stimulus?.source === "synthetic" &&
      rows?.length === 5 &&
      rows.every(
        (r) =>
          r.inputs[enable] === true &&
          inactive.every((k) => r.inputs[k] === false) &&
          typeof r.inputs[signal] === "boolean" &&
          Number.isSafeInteger(r.inputs[numerator]) &&
          Number.isSafeInteger(r.inputs[denominator]) &&
          r.inputs[denominator] > 0,
      ),
    "用例存在未隔离的输入或时序",
  );
  const rise = rows.findIndex((r) => r.inputs[signal]) + 1;
  const fall = rows.findIndex((r, i) => i >= rise && !r.inputs[signal]) + 1;
  check(
    rise === witness.scan &&
      rise >= 2 &&
      fall - rise >= 2 &&
      rows.every(
        (r, i) => r.inputs[signal] === (i + 1 >= rise && i + 1 < fall),
      ),
    "未找到可区分的单脉冲",
  );
  // Preserve the pulse, project counts onto the monotone domain of the bench.
  // Reject unsupported magnitudes instead of silently clipping them.
  const good = rows.map((r) => r.inputs[numerator]).sort((a, b) => a - b);
  check(
    good[0] >= 0 && good[4] <= 10 && good[rise - 1] !== good[fall - 1],
    "计数投影无效",
  );
  return {
    plc: result.plc,
    term: result.term,
    block,
    network,
    signal,
    memory,
    enable,
    numerator,
    denominator,
    inactive,
    stimulus: { rise, fall, good },
  };
}

function validateDesign(plan, folder) {
  const chain = plan.profile === "LF_Chain/v1";
  if (chain) check(/^[0-9a-f]{64}$/.test(plan.designHash), "缺少跨块设计摘要");
  if (!Object.hasOwn(plan, "designHash")) return;
  const file = path.join(folder, "design.json");
  const raw = fs.readFileSync(file);
  check(sha(raw) === plan.designHash, "自主测试设计记录已变化");
  const record = JSON.parse(raw.toString("utf8"));
  if (chain) {
    check(
      equal(record.binding, plan.binding) &&
        equal(
          json(path.join(folder, "tags.json")),
          require("./agent-chain.cjs").tags,
        ),
      "跨块设计或变量表不匹配",
    );
    return;
  }
  check(
    record.baseline === plan.normal.index &&
      record.candidate === plan.fault.index,
    "设计与快照不匹配",
  );
  for (const [k, v] of Object.entries(project(record.selected)))
    check(equal(plan[k], v), "设计与试验不匹配 " + k);
}

function designSimulation(normal, fault, output) {
  const summary = design(normal, output, { candidate: fault });
  const dir = summary.dir,
    report = json(path.join(dir, "report.json"));
  const changed = report.results.filter((r) => r.status === "different");
  check(
    changed.length === 1 && !report.counts.budget && !report.counts.missing,
    "需要唯一可区分目标和完整配对，详见对照报告",
  );
  const selected = changed[0],
    config = project(selected);
  config.normal = {
    snapshot: fs.realpathSync.native(normal),
    index: report.baseline,
  };
  config.fault = {
    snapshot: fs.realpathSync.native(fault),
    index: report.candidate,
  };
  const evidence = {
    baseline: report.baseline,
    candidate: report.candidate,
    counts: report.counts,
    selected,
    projection:
      "保留沿和使能，分子排序为非递减计数，分母固定 10，初值 25%。丢弃原窗口的数值预测与时间间隔，重新预演。仅限本网络。",
  };
  const file = path.join(dir, "bindings.json");
  save(file, config);
  const folder = path.join(dir, "trial");
  const preview = require("./agent-sim-plan.cjs").prepare(
    file,
    folder,
    evidence,
  );
  validateDesign(json(path.join(folder, "plan.json")), folder);
  return {
    folder,
    counts: summary.counts,
    plc: config.plc,
    block: config.block,
    network: config.network,
    term: config.term,
    ...preview,
  };
}
module.exports = { project, designSimulation, validateDesign };
