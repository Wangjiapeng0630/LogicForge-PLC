"use strict";
// LF_Proof v1: read-only, bounded, paired edge experiment.
// The operator/host attests the simulator context. UI cells alone cannot prove it.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: equal } = require("node:util");
const { requireThat: check, save } = require("./repair-core.cjs");
const { sha } = require("./fault-map.cjs");
const { session, local, version } = require("./agent-core.cjs");

const layout = {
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
  layout["A" + i] = "D" + (612 + i * 8);
  layout["B" + i] = "D" + (616 + i * 8);
}
const cell =
  /\s(\d+):(TagName|Address|MonitorValue) Description: (\d+):(\d+)(?: Value: (.*))?$/;
function sample(tree) {
  return {
    time: new Date().toISOString(),
    rows: tree
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => cell.test(l)),
  };
}
function parseTable({ rows }) {
  check(
    Array.isArray(rows) && rows.length >= 60 && rows.length <= 63,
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
      id === "21" &&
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
  check(Object.keys(values).length === 20, "LF_Proof 不完整");
  return values;
}
function readPair(plan, capture) {
  const { samples } = capture;
  check(
    plan.profile === "LF_Proof/v1" &&
      capture.source === "tia-v18-monitor" &&
      capture.transport === "PLCSIM Softbus" &&
      capture.plc === plan.plc &&
      capture.instance === plan.instance &&
      typeof plan.instance === "string" &&
      plan.instance.trim() &&
      capture.stopped === true,
    "仿真来源、实例、站点或停止声明不符",
  );
  check(
    Array.isArray(samples) &&
      samples.length === 2 &&
      Date.parse(samples[1].time) > Date.parse(samples[0].time),
    "需要同一次运行中先后两份读数",
  );
  const [a, b] = samples.map(parseTable);
  check(equal(a, b), "两次监视读数不一致");
  check(
    Number.isInteger(plan.stamp) &&
      plan.stamp > 0 &&
      plan.stamp <= 2147483647 &&
      a.Stamp === plan.stamp &&
      a.Scan === 5,
    "完成标记错误或扫描未完成",
  );
  check(a.Value_Ref === a.A5 && a.Value_Mut === a.B5, "锁存末值不一致");
  check(
    a.Enable &&
      !a.Signal &&
      !a.Bit_Ref &&
      !a.Bit_Mut &&
      a.Good === 5 &&
      a.Total === 10,
    "测试终态不符",
  );
  return a;
}

function verify(plan, capture) {
  const values = readPair(plan, capture);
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
  const scans = [2, 3, 4, 4, 5].map((good, i) => ({
    scan: i + 1,
    signal: i === 1 || i === 2,
    good,
    total: 10,
    normal: values["A" + (i + 1)],
    fault: values["B" + (i + 1)],
  }));
  const first = scans.find((x) => x.normal !== x.fault);
  const run = (key, observed) => {
    const sequence = {
      source: "recorded",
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
  if (a.status !== "no_mismatch" || !singleWrite(a, 4))
    failures.push(a.question || "正常路径未仅在第 4 扫描更新");
  if (
    b.status !== "supported" ||
    b.candidate?.kind !== "edge" ||
    !singleWrite(b, 2)
  )
    failures.push(b.question || "故障路径不支持单一沿反转");
  if (first?.scan !== 2) failures.push("未在第 2 扫描首次分歧");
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
      "离线比对。仅 A/B 末值来自锁存表，激励由 LF_Proof/v1 约定还原。未测扫描间隔。仿真实例、停止状态及块映射由采集方声明，文件不能证明来源。无执行授权。",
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
  for (const k of ["normal", "fault"])
    plan[k].snapshot = fs.realpathSync.native(
      path.resolve(path.dirname(file), plan[k].snapshot),
    );
  const out = verify(plan, capture);
  const dir = require("./agent-execute.cjs").destination(
    { snapshot: plan.normal.snapshot, reference: plan.fault },
    output,
  );
  const report = path.join(dir, "report.json");
  const { samples, source, transport, instance, plc, stopped } = capture;
  const context = { source, transport, instance, plc, stopped };
  save(report, {
    ...out,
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
        ? out.fault.diagnoses[0].timing.candidate.description
        : undefined,
    report,
  };
}
module.exports = { sample, parseTable, readPair, verify, verifyFiles };
