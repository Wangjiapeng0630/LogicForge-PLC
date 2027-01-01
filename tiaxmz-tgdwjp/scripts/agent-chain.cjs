"use strict";
// Cross-FC slice analysis. External I/O, timer and communication values are boundaries.
const fs = require("node:fs"),
  path = require("node:path");
const { randomInt, randomUUID } = require("node:crypto");
const { isDeepStrictEqual: equal } = require("node:util");
const { open } = require("./agent-tools.cjs");
const { discover, model } = require("./agent-test-design.cjs");
const { destination } = require("./agent-execute.cjs");
const { requireThat: check, save } = require("./repair-core.cjs");
const { sha } = require("./fault-map.cjs");
const { calculate } = require("./agent-math.cjs");
const profile = "LF_Chain/v1";
const layout = {
  Stamp: "D400",
  Scan: "D404",
  Enable: "408.0",
  Clear: "408.1",
  Left: "W410",
  Right: "W412",
  Reject: "W414",
  Accept: "W416",
  Sum: "D420",
  Before: "D424",
  After: "D428",
};
for (let i = 1; i <= 5; i++) {
  layout["A" + i] = "D" + (420 + 12 * i);
  layout["B" + i] = "D" + (424 + 12 * i);
  layout["T" + i] = "D" + (428 + 12 * i);
}
const integers = new Set([
  "Stamp",
  "Scan",
  "Sum",
  "Left",
  "Right",
  "Reject",
  "Accept",
  "T1",
  "T2",
  "T3",
  "T4",
  "T5",
]);
const tags = Object.entries(layout).map(([k, v]) => ({
  name: "LF_" + k,
  address: "%M" + v,
  type: v.includes(".")
    ? "Bool"
    : v[0] === "W"
      ? "Int"
      : integers.has(k)
        ? "DInt"
        : "Real",
}));
const location = (m, a) => ({
  block: a.id,
  network: a.n,
  obNetwork: m.order.find((o) => o.id === a.id && o.n === a.n).obNetwork,
  line: a.line,
});
function symbols(t) {
  if (!t) return [];
  return t.symbol ? [t.symbol] : [...symbols(t.left), ...symbols(t.right)];
}
function binding(a, p, c) {
  const [sum] = p.writers,
    [calc, clear] = c.writers;
  if (!sum || !calc || !clear) return;
  const left = sum.tree?.left?.symbol,
    right = sum.tree?.right?.symbol;
  const reject = calc.tree?.left?.right?.left?.symbol,
    accept = calc.tree?.left?.right?.right?.symbol;
  const reset = clear.gate.and?.[1]?.contact;
  const timer = c.timers[0];
  if (
    !(
      left &&
      right &&
      reject &&
      accept &&
      reset &&
      new Set([left, right, p.term, reject, accept, c.term, reset]).size ===
        7 &&
      p.actions.length === 1 &&
      sum.op === "Add" &&
      sum.gate.power &&
      sum.outputs.length === 1 &&
      c.writers.length === 2 &&
      c.actions.length === 3 &&
      c.timers.length === 1 &&
      timer.op === "TOF" &&
      timer.n === calc.n &&
      timer.id === calc.id &&
      calc.gate.timer === timer.instance &&
      calc.op === "Calculate" &&
      calc.outputs.length === 1 &&
      clear.outputs.length === 1 &&
      clear.op === "Move" &&
      clear.tree?.number === 0 &&
      clear.gate.and.length === 2 &&
      clear.gate.and[0].power &&
      clear.gate.and[1].negated === false &&
      clear.id === calc.id &&
      calc.n < clear.n &&
      /^FC\d+$/.test(calc.id) &&
      /^FC\d+$/.test(sum.id) &&
      sum.id !== calc.id &&
      equal(calc.tree, {
        left: {
          left: { symbol: p.term },
          sign: "/",
          right: {
            left: { symbol: reject },
            sign: "+",
            right: { symbol: accept },
          },
        },
        sign: "*",
        right: { number: 100 },
      })
    )
  )
    return;
  const producer = location(p, sum),
    consumer = location(c, calc);
  if (consumer.obNetwork >= producer.obNetwork) return;
  return {
    plc: c.plc,
    term: c.term,
    producer: { ...producer, name: a.current.block(c.plc, sum.id).name },
    consumer: { ...consumer, name: a.current.block(c.plc, calc.id).name },
    overwrite: location(c, clear),
    left,
    right,
    intermediate: p.term,
    reject,
    accept,
    reset,
    gate: { op: timer.op, instance: timer.instance, preset: timer.preset },
    add: sum.tree,
    formula: calc.tree,
  };
}
function analyze(a, station) {
  const models = new Map(),
    unresolved = [],
    links = [],
    eligible = [];
  const targets = discover(a, station);
  check(targets.size <= 128, "目标超过 128 个，请指定单站");
  for (const [key, target] of targets) {
    const evidence = [];
    try {
      const m = model(a, target, evidence);
      models.set(key, { m, evidence });
    } catch (e) {
      unresolved.push({ ...target, reason: e.message });
    }
  }
  for (const { m: c, evidence: reads } of models.values())
    for (const input of c.inputs) {
      const upstream = models.get(JSON.stringify([c.plc, input]));
      if (!upstream) continue;
      const { m: p, evidence: writes } = upstream;
      for (const writer of c.writers.filter((w) =>
        symbols(w.tree).includes(input),
      )) {
        const read = location(c, writer);
        const sources = p.writers.map((w) => ({
          ...location(p, w),
          conditional: !w.gate.power,
        }));
        const before = sources.filter(
          (w) =>
            w.obNetwork < read.obNetwork ||
            (w.block === read.block && w.network < read.network),
        );
        const later = c.writers
          .slice(c.writers.indexOf(writer) + 1)
          .map((x) => location(c, x));
        const status = sources.some(
          (w) => w.obNetwork === read.obNetwork && w.network === read.network,
        )
          ? "same_network"
          : !before.length
            ? "read_before_update"
            : before.some((w) => !w.conditional)
              ? "prior_write"
              : "conditional_write";
        const item = {
          plc: c.plc,
          term: c.term,
          input,
          read,
          sources,
          status,
          later,
          notes: [...p.notes, ...c.notes],
        };
        links.push(item);
        const b = binding(a, p, c);
        if (b && status === "read_before_update" && writer === c.writers[0])
          eligible.push({ binding: b, link: item, reads, writes });
      }
    }
  return {
    index: a.current.stamp,
    targets: targets.size,
    modeled: models.size,
    links,
    unresolved,
    eligible,
  };
}
function stimulus() {
  // one change, one unchanged control, one reset masking a change and a recovery.
  return {
    initial: 1,
    rows: [
      [1, 1],
      [2, 1],
      [2, 1],
      [3, 2],
      [4, 2],
    ].map(([left, right], i) => ({
      left,
      right,
      reject: 2,
      accept: 8,
      clear: i === 3,
    })),
  };
}
function render(plan) {
  check(
    plan.profile === profile &&
      equal(plan.stimulus, stimulus()) &&
      typeof plan.plc === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(plan.plc) &&
      Number.isInteger(plan.stamp) &&
      plan.stamp > 0 &&
      plan.stamp <= 2147483647,
    "跨块试验计划无效",
  );
  return [
    'ORGANIZATION_BLOCK "' + plan.plc + ' Main"',
    "{ S7_Optimized_Access := 'TRUE' }",
    "VERSION : 0.1",
    "BEGIN",
    '    IF "LF_Scan" = 0 THEN',
    '        "LF_Sum" := 1;',
    '        "LF_Stamp" := 0;',
    "    END_IF;",
    '    IF ("LF_Scan" >= 0) AND ("LF_Scan" < 5) THEN',
    '        "LF_Scan" := "LF_Scan" + 1;',
    '        "LF_Enable" := TRUE;',
    '        "LF_Clear" := "LF_Scan" = 4;',
    '        "LF_Reject" := 2;',
    '        "LF_Accept" := 8;',
    '        CASE "LF_Scan" OF',
    ...plan.stimulus.rows.map(
      (r, i) =>
        "            " +
        (i + 1) +
        ': "LF_Left" := ' +
        r.left +
        '; "LF_Right" := ' +
        r.right +
        ";",
    ),
    "        END_CASE;",
    '        "LF_ReadBefore"();',
    '        "LF_Add"();',
    '        "LF_ReadAfter"();',
    '        CASE "LF_Scan" OF',
    ...plan.stimulus.rows.map(
      (_, i) =>
        "            " +
        (i + 1) +
        ': "LF_A' +
        (i + 1) +
        '" := "LF_Before"; "LF_B' +
        (i + 1) +
        '" := "LF_After"; "LF_T' +
        (i + 1) +
        '" := "LF_Sum";',
    ),
    "        END_CASE;",
    '        IF "LF_Scan" = 5 THEN',
    '            "LF_Stamp" := ' + plan.stamp + ";",
    "        END_IF;",
    "    END_IF;",
    "END_ORGANIZATION_BLOCK",
    "",
  ].join("\r\n");
}
function derive(a, plan) {
  const b = plan.binding;
  check(
    a.current.stamp === plan.normal.index &&
      plan.plc === b.plc &&
      plan.term === b.term &&
      plan.block === b.consumer.block &&
      plan.network === b.consumer.network,
    "跨块目标错配",
  );
  const read = (term) => model(a, { plc: b.plc, term }, []);
  check(
    equal(binding(a, read(b.intermediate), read(b.term)), b),
    "快照与调用链不符",
  );
  a.guard();
}
// Counterexamples apply to the isolated experiment only. No field diagnosis
// follows from synthetic inputs, and the pre-reset values are not monitored.
function compare(scans) {
  const alternatives = {
    read_before_write: (s) => [s.expectedBefore, s.expectedAfter],
    both_read_current: (s) => [s.expectedAfter, s.expectedAfter],
    both_read_previous: (s) => [s.expectedBefore, s.expectedBefore],
    reset_omitted: (s) => [s.rawBefore, s.rawAfter],
  };
  return Object.entries(alternatives).map(([hypothesis, predict]) => {
    const rejected = [];
    for (const s of scans) {
      const [a, b] = predict(s);
      if (s.observed.before !== a || s.observed.after !== b)
        rejected.push(s.scan);
    }
    return { hypothesis, rejected };
  });
}
function evaluate(plan, values) {
  const source = render(plan);
  check(
    sha(source) === plan.sourceHash &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        plan.runId,
      ) &&
      /^[a-f0-9]{64}$/.test(plan.designHash),
    "测试入口或编号变化",
  );
  const a = open({ snapshot: plan.normal.snapshot, mode: "diagnose" });
  derive(a, plan);
  const b = plan.binding,
    failures = [];
  let prev = plan.stimulus.initial;
  const scans = plan.stimulus.rows.map((row, i) => {
    const scan = i + 1,
      { left, right, accept, reject, clear } = row;
    const inputs = new Map([
      [b.left, left],
      [b.right, right],
      [b.accept, accept],
      [b.reject, reject],
    ]);
    const expectedSum = calculate(b.add, (key) => inputs.get(key));
    const rate = (v) =>
      calculate(b.formula, (key) =>
        key === b.intermediate ? v : inputs.get(key),
      );
    const rawBefore = rate(prev),
      rawAfter = rate(expectedSum);
    const expectedBefore = clear ? 0 : Math.round(rawBefore),
      expectedAfter = clear ? 0 : Math.round(rawAfter);
    check(
      expectedSum === left + right &&
        Math.abs(rawBefore - prev * 10) < 1e-8 &&
        Math.abs(rawAfter - expectedSum * 10) < 1e-8,
      "独立算式校验失败",
    );
    const observed = values
      ? {
          sum: values["T" + scan],
          before: values["A" + scan],
          after: values["B" + scan],
        }
      : undefined;
    if (observed) {
      if (observed.sum !== expectedSum) failures.push("上游合计不符 #" + scan);
      if (
        observed.before !== expectedBefore ||
        observed.after !== expectedAfter
      )
        failures.push(
          (clear ? "清零覆盖" : "读写顺序或算式") + "不符 #" + scan,
        );
    }
    const previous = prev;
    prev = expectedSum;
    return {
      scan,
      ...row,
      previous,
      expectedSum,
      rawBefore,
      rawAfter,
      expectedBefore,
      expectedAfter,
      observed,
      role: clear
        ? "reset_masks_change"
        : previous === expectedSum
          ? "unchanged_control"
          : "order_witness",
    };
  });
  const firstDifference =
    scans.find((x) =>
      values
        ? x.observed.before !== x.observed.after
        : x.expectedBefore !== x.expectedAfter,
    )?.scan ?? null;
  const result = {
    state: failures.length ? "conflict" : "matched",
    version: require("./agent-core.cjs").version,
    source: values ? "recorded" : "synthetic",
    firstDifference,
    scans,
    failures,
    chain: b,
    hypotheses: values ? compare(scans) : undefined,
    limits: values
      ? "锁存表双读只验证隔离算式、调用先后和清零覆盖。输入按入口还原，清零前的中间值来自推算。未测原始 TOF、计数器、通信或整线。实例和停止状态需另核采集证据。"
      : "合成预演，没有仿真读数。",
  };
  if (values && !failures.length)
    result.proposal = {
      level: "L1",
      requiresApproval: true,
      reason:
        "先读后写与一个扫描周期的旧值相符。清零可掩盖差异。先确认采样时点、跨站分母新鲜度与复位优先级，不自动交换整个 FC。",
    };
  return result;
}
function prepare(snapshot, output, station, target) {
  const a = open({ snapshot, mode: "diagnose" }),
    analysis = analyze(a, station);
  a.guard();
  const dir = destination({ snapshot: a.snapshot }, output);
  save(path.join(dir, "chains.json"), analysis);
  const coverage = {
    targets: analysis.targets,
    modeled: analysis.modeled,
    unresolved: analysis.unresolved.length,
    links: analysis.links.length,
    eligible: analysis.eligible.length,
  };
  const candidates = analysis.eligible.filter(({ binding }) => !target || binding.term === target);
  if (candidates.length !== 1)
    return {
      state: "needs_input",
      dir,
      ...coverage,
      reason: "需要一条可隔离的先读后加和、百分比与清零路径",
    };
  const design = candidates[0],
    b = design.binding;
  const plan = {
    profile,
    runId: randomUUID(),
    stamp: randomInt(10000000, 2147483647),
    plc: b.plc,
    term: b.term,
    block: b.consumer.block,
    network: b.consumer.network,
    binding: b,
    normal: { snapshot: a.snapshot, index: a.current.stamp },
    stimulus: stimulus(),
    designHash: sha(JSON.stringify(design, null, 2)),
  };
  const source = render(plan);
  plan.sourceHash = sha(source);
  const preview = evaluate(plan);
  const folder = path.join(dir, "trial");
  fs.mkdirSync(folder);
  save(path.join(folder, "design.json"), design);
  save(path.join(folder, "plan.json"), plan);
  save(path.join(folder, "tags.json"), tags);
  save(path.join(folder, "preview.json"), preview);
  fs.writeFileSync(path.join(folder, "bench.scl"), source, { flag: "wx" });
  return {
    state: "preview",
    folder,
    ...coverage,
    selected: design.link,
    scans: preview.scans,
  };
}
module.exports = { analyze, prepare, evaluate, render, profile, layout, integers, tags };
