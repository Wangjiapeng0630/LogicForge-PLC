"use strict";
// LF_Proof v1: read-only, bounded, paired edge experiment.
// The operator/host attests the simulator context. UI cells alone cannot prove it.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: equal } = require("node:util");
const { requireThat: check, save } = require("./repair-core.cjs");
const { sha } = require("./fault-map.cjs");
const { session, local, version } = require("./agent-core.cjs");

const { stimulus, render, fingerprint } = require("./agent-sim-plan.cjs");
const proofLayout = {
  Stamp: "D600",
  Scan: "D604",
  Signal: "608.0",
  Enable: "608.1",
  Bit_Ref: "608.2",
  Bit_Mut: "608.3",
  Good: "D660",
  Total: "D664",
  Value_Ref: "D668",
  Value_Mut: "D672",
};
for (let i = 1; i <= 5; i++) {
  proofLayout["A" + i] = "D" + (612 + i * 8);
  proofLayout["B" + i] = "D" + (616 + i * 8);
}
const cell =
  /\s(\d+):(TagName|Address|MonitorValue) Description: (\d+):(\d+)(?: Value: (.*))?$/;
const dintTags = new Set(["Stamp", "Scan", "Good", "Total"]);
function parseDInt(text, name) {
  // V18 may group decimal DInt digits with underscores in the monitor UI.
  // Validate the display format first and keep the original evidence untouched.
  check(
    typeof text === "string" &&
      /^-?(?:\d{1,10}|[1-9]\d{0,2}(?:_\d{3}){1,3})$/.test(text),
    "DInt 格式错误 " + name,
  );
  const value = Number(text.replaceAll("_", ""));
  check(value >= -2147483648 && value <= 2147483647, "DInt 超出范围 " + name);
  return value;
}
function sample(tree) {
  return {
    time: new Date().toISOString(),
    rows: tree
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => cell.test(l)),
  };
}
function parseTable({ rows }, profile) {
  const chain = profile === "LF_Chain/v1" ? require("./agent-chain.cjs") : null;
  const layout = chain?.layout ?? proofLayout,
    count = Object.keys(layout).length;
  check(
    Array.isArray(rows) &&
      rows.length >= count * 3 &&
      rows.length <= count * 3 + 3,
    "监视表缺行或存在多余行",
  );
  const table = new Map();
  for (const line of rows) {
    const m = typeof line === "string" && line.match(cell);
    check(
      m &&
        m[1] === m[3] &&
        m[4] === { TagName: "2", Address: "4", MonitorValue: "9" }[m[2]],
      "监视单元格行列不匹配",
    );
    const row = table.get(m[1]) || {};
    check(!Object.hasOwn(row, m[2]), "重复监视单元格");
    row[m[2]] = m[5];
    table.set(m[1], row);
  }
  const values = {};
  for (const [id, row] of table) {
    if (
      id === String(count + 1) &&
      row.TagName === "IndentLevel=1;Text=" &&
      !row.Address &&
      !row.MonitorValue
    )
      continue;
    const name = row.TagName?.match(/^IndentLevel=1;Text=LF_(\w+)$/)?.[1];
    check(
      name &&
        Object.hasOwn(layout, name) &&
        !Object.hasOwn(values, name) &&
        row.Address === "%M" + layout[name],
      "变量名、地址错误或重复",
    );
    const v = row.MonitorValue;
    if (layout[name].includes(".")) {
      check(v === "TRUE" || v === "FALSE", "布尔值不可读 " + name);
      values[name] = v === "TRUE";
    } else if ((chain?.integers ?? dintTags).has(name)) {
      values[name] = parseDInt(v, name);
      if (layout[name][0] === "W")
        check(
          values[name] >= -32768 && values[name] <= 32767,
          "Int 超出范围 " + name,
        );
    } else {
      check(
        typeof v === "string" &&
          /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v) &&
          Number.isFinite(Number(v)),
        "数值不可读 " + name,
      );
      values[name] = Number(v);
    }
  }
  check(Object.keys(values).length === count, "监视表不完整");
  return values;
}
function readPair(plan, capture) {
  const { samples } = capture;
  const chain = plan.profile === "LF_Chain/v1";
  const { rows } = chain ? plan.stimulus : stimulus(plan);
  if (chain || plan.profile === "LF_Proof/v2") {
    check(
      typeof plan.runId === "string" &&
        /^[a-f0-9-]{36}$/.test(plan.runId) &&
        plan.sourceHash === sha(render(plan)) &&
        capture.runId === plan.runId &&
        capture.planId === fingerprint(plan) &&
        typeof capture.instance === "string" &&
        capture.instance.trim() &&
        capture.status === "stopped" &&
        capture.family === "S7-1200",
      "计划、实例或运行标记不符",
    );
  } else
    check(
      capture.instance === plan.instance &&
        typeof plan.instance === "string" &&
        plan.instance.trim(),
      "实例不符",
    );
  check(
    capture.source === "tia-v18-monitor" &&
      capture.transport === "PLCSIM Softbus" &&
      capture.plc === plan.plc &&
      capture.stopped === true,
    "仿真来源、实例、站点或停止声明不符",
  );
  check(
    Array.isArray(samples) &&
      samples.length === 2 &&
      Date.parse(samples[1].time) > Date.parse(samples[0].time),
    "需要同一次运行中先后两份读数",
  );
  const [a, b] = samples.map((x) => parseTable(x, plan.profile));
  check(equal(a, b), "两次监视读数不一致");
  check(
    Number.isInteger(plan.stamp) &&
      plan.stamp > 0 &&
      plan.stamp <= 2147483647 &&
      a.Stamp === plan.stamp &&
      a.Scan === 5,
    "完成标记错误或扫描未完成",
  );
  if (chain) {
    const last = rows.at(-1);
    check(
      a.Before === a.A5 &&
        a.After === a.B5 &&
        a.Sum === a.T5 &&
        a.Enable &&
        a.Clear === last.clear &&
        a.Left === last.left &&
        a.Right === last.right &&
        a.Accept === last.accept &&
        a.Reject === last.reject,
      "跨块测试终态不符",
    );
    return a;
  }
  check(a.Value_Ref === a.A5 && a.Value_Mut === a.B5, "锁存末值不一致");
  check(
    a.Enable &&
      !a.Signal &&
      !a.Bit_Ref &&
      !a.Bit_Mut &&
      a.Good === rows.at(-1).good &&
      a.Total === 10,
    "测试终态不符",
  );
  return a;
}

function verify(plan, capture) {
  if (plan.profile === "LF_Chain/v1")
    return require("./agent-chain.cjs").evaluate(plan, readPair(plan, capture));
  return evaluate(plan, readPair(plan, capture), "recorded");
}
function predict(plan) {
  if (plan.profile === "LF_Chain/v1")
    return require("./agent-chain.cjs").evaluate(plan);
  const { rows, fall, rise } = stimulus(plan);
  const values = {};
  for (const r of rows) {
    values["A" + r.scan] = r.scan < fall ? 25 : rows[fall - 1].good * 10;
    values["B" + r.scan] = r.scan < rise ? 25 : rows[rise - 1].good * 10;
  }
  return evaluate(plan, values, "synthetic");
}
function evaluate(plan, values, source) {
  const { rows, rise, fall } = stimulus(plan);
  const {
    plc,
    term,
    signal,
    memory,
    enable,
    numerator,
    denominator,
    inactive,
    block,
    network,
  } = plan;
  check(Array.isArray(inactive) && inactive.length <= 32, "缺少禁用条件清单");
  const names = [
    signal,
    memory,
    enable,
    numerator,
    denominator,
    term,
    ...inactive,
  ];
  check(
    names.every((n) => typeof n === "string" && n.trim()) &&
      new Set(names).size === names.length &&
      typeof plc === "string" &&
      plc.trim(),
    "变量绑定重复或缺失",
  );
  const scans = rows.map((row, i) => ({
    ...row,
    normal: values["A" + (i + 1)],
    fault: values["B" + (i + 1)],
  }));
  const first = scans.find((x) => x.normal !== x.fault);
  const run = (key, observed) => {
    const sequence = {
      source,
      initial: { value: 25, memory: { [memory]: false } },
      rows: scans.map((x) => ({
        // No elapsed-time measurements. Reject timer paths below.
        dtMs: 0,
        inputs: {
          ...Object.fromEntries(inactive.map((n) => [n, false])),
          [signal]: x.signal,
          [enable]: true,
          [numerator]: x.good,
          [denominator]: x.total,
        },
        expected: x.normal,
        observed: x[observed],
      })),
    };
    const task = {
      mode: "diagnose",
      timing: true,
      plc,
      goal: term,
      snapshot: plan[key].snapshot,
      sequence,
    };
    const s = session(task);
    check(s.identity.index === plan[key].index, "快照与计划摘要不匹配 " + key);
    const report = local(s, task);
    const d = report.diagnoses?.[0],
      t = d?.timing;
    check(
      ["observed", "needs_input"].includes(report.state) &&
        report.diagnoses?.length === 1 &&
        d.plc === plc &&
        d.term === term &&
        t &&
        t.timers?.length === 0,
      "未唯一定位无定时器的目标 " +
        key +
        " " +
        (report.question || report.reason || ""),
    );
    const e = t.edges[0];
    check(
      t.edges.length === 1 &&
        e.id === block &&
        e.n === network &&
        e.memory === memory &&
        e.edge === signal &&
        e.rising === (key === "fault"),
      "触发沿、记忆位或目标网络与计划不符 " + key,
    );
    return report;
  };
  const normal = run("normal", "normal"),
    fault = run("fault", "fault");
  const a = normal.diagnoses[0].timing,
    b = fault.diagnoses[0].timing;
  const singleWrite = (t, scan) =>
    t.scans?.length === 5 &&
    t.scans.every(
      (r) =>
        r.writes.length === (r.scan === scan ? 1 : 0) &&
        r.writes.every((w) => w.id === block && w.n === network),
    );
  const failures = [];
  if (a.status !== "no_mismatch" || !singleWrite(a, fall))
    failures.push(a.question || "正常路径未仅在计划下降沿扫描更新");
  if (
    b.status !== "supported" ||
    b.candidate?.kind !== "edge" ||
    !singleWrite(b, rise)
  )
    failures.push(b.question || "故障路径不支持单一沿反转");
  if (first?.scan !== rise) failures.push("未在计划上升沿扫描首次分歧");
  // Independent percentage oracle. Neither branch may supply the expected
  // values for this check, even if both snapshots contain the same bug.
  let previous = false,
    reference = 25,
    mutant = 25;
  for (const x of scans) {
    if (previous && !x.signal) reference = (x.good * 100) / x.total;
    if (!previous && x.signal) mutant = (x.good * 100) / x.total;
    previous = x.signal;
    x.expectedNormal = reference;
    x.expectedFault = mutant;
    if (x.normal !== reference || x.fault !== mutant)
      failures.push("百分比测试向量不符 #" + x.scan);
  }
  return {
    version,
    source,
    proposal:
      plan.profile !== "LF_Proof/v2" || failures.length
        ? undefined
        : {
            level: "L1",
            plc,
            block,
            network,
            signal,
            memory,
            from: "PContact",
            to: "NContact",
            requiresApproval: true,
            reason: "沿反转可解释所列扫描。需确认业务采样时点，不自动改写。",
          },
    state: failures.length ? "conflict" : "matched",
    plc,
    term,
    block,
    network,
    firstDifference: first?.scan ?? null,
    scans,
    failures,
    values,
    normal,
    fault,
    limits:
      source === "synthetic"
        ? "预演全部使用合成值，无实测证据。"
        : "离线比对。仅 A/B 末值来自锁存表，激励由试验计划约定还原。未测扫描间隔。仿真实例、停止状态及块映射由采集方声明，文件不能证明来源。无执行授权。",
  };
}

function verifyFiles(file, record, output) {
  const read = (f) => {
    const raw = fs.readFileSync(f);
    check(raw.length <= 256 * 1024, "输入超过 256 KiB");
    return {
      data: JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")),
      hash: sha(raw),
    };
  };
  const { data: plan, hash: planHash } = read(file),
    { data: capture, hash: captureHash } = read(record);
  for (const k of plan.profile === "LF_Chain/v1"
    ? ["normal"]
    : ["normal", "fault"])
    plan[k].snapshot = fs.realpathSync.native(
      path.resolve(path.dirname(file), plan[k].snapshot),
    );
  require("./agent-sim-design.cjs").validateDesign(plan, path.dirname(file));
  const out = verify(plan, capture);
  const dir = require("./agent-execute.cjs").destination(
    { snapshot: plan.normal.snapshot, reference: plan.fault },
    output,
  );
  const report = path.join(dir, "report.json");
  const { samples, source, transport, instance, plc, stopped } = capture;
  const context = {
    source,
    transport,
    instance,
    plc,
    stopped,
    runId: capture.runId,
    planId: capture.planId,
  };
  save(report, {
    ...out,
    designHash: plan.designHash,
    planHash,
    captureHash,
    context,
    sampleTimes: samples.map((x) => x.time),
  });
  const { state, firstDifference, scans, failures } = out;
  return {
    state,
    firstDifference,
    scans,
    failures,
    candidate:
      state === "matched"
        ? plan.profile === "LF_Chain/v1"
          ? out.proposal?.reason
          : out.fault.diagnoses[0].timing.candidate.description
        : undefined,
    report,
  };
}
module.exports = { sample, parseTable, readPair, verify, verifyFiles, predict };
