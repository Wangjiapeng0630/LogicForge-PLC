"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { session, local } = require("../tiaxmz-tgdwjp/scripts/agent-core.cjs");
const { scan } = require("../tiaxmz-tgdwjp/scripts/tia-review.cjs");
const { sha } = require("../tiaxmz-tgdwjp/scripts/fault-map.cjs");
const {
  main,
  transport,
  consult,
} = require("../tiaxmz-tgdwjp/scripts/agent.cjs");
const { Readable, PassThrough } = require("node:stream");
function fixture(t, raw, child) {
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), "lf-scan-"));
  t.after(() => fs.rmSync(snapshot, { recursive: true, force: true }));
  const blocks = [raw, child].filter(Boolean).map((text, i) => {
    const name = i ? "Aux" : "Main",
      source = name + ".s7dcl";
    fs.writeFileSync(path.join(snapshot, source), text);
    return {
      id: i ? "FC21" : "OB1",
      name,
      source,
      language: "LAD",
      hash: sha(text),
      route: i ? "referenced" : "entry",
      ...scan(text),
    };
  });
  const plc = {
    plc: "Station",
    device: "Rack",
    partial: false,
    tags: [{ name: "Speed", address: "%MD100", dataType: "Real" }],
    blocks,
    crossRefs: { complete: true, rows: [] },
  };
  fs.writeFileSync(
    path.join(snapshot, "index.json"),
    JSON.stringify({
      schema: 1,
      version: "21",
      project: "Test",
      complete: true,
      plcs: [plc],
      gaps: [],
    }),
  );
  return {
    snapshot,
    goal: "Station 的 Speed 时序异常",
    mode: "diagnose",
    timing: true,
  };
}
const net = (...rungs) => ["NETWORK", ...rungs, "END_NETWORK", ""].join("\n");
const rung = (...ops) => ["RUNG wire#powerrail", ...ops, "END_RUNG"].join("\n");
const move = (x, y = "Speed") =>
  "Move(\n in := " + x + ',\n out1 => "' + y + '"\n)';
const edge = (kind = "P", bit = "Latch") =>
  kind + '_Contact(\n operand := "Sensor",\n bit := "' + bit + '"\n)';
const press = net(rung(edge(), move("8")));
const clear = net(rung('Contact( "Clear" )', move("0")));
const seq = (rows, initial = { value: 2 }) => ({
  initial,
  source: "synthetic",
  rows: rows.map(([inputs, observed, expected = observed, dtMs = 10]) => ({
    inputs,
    observed,
    expected,
    dtMs,
  })),
});
const execute = (task, sequence) => {
  const job = sequence ? { ...task, sequence } : task;
  const out = local(session(job), job);
  assert.ok(!out.proposal && !out.reference);
  return out.diagnoses?.[0]?.timing || out;
};
const window = () =>
  seq(
    [
      [{ Sensor: false }, 2],
      [{ Sensor: true }, 8, 2],
      [{ Sensor: true }, 8, 2],
      [{ Sensor: false }, 8, 8],
    ],
    { value: 2, memory: { Latch: false } },
  );
test("正沿仅脉冲一次，下降沿反事实覆盖整段窗口，证据含源行", (t) => {
  const task = fixture(t, press);
  const v = execute(task, window());
  assert.equal(v.status, "supported");
  assert.equal(v.candidate.kind, "edge");
  assert.equal(v.candidate.line, 3);
  assert.deepEqual(
    v.scans.map((x) => x.writes.length),
    [0, 1, 0, 0],
  );
  assert.equal(v.hypotheses[0].counterexample.scan, 2);
  assert.equal(execute(task).status, "untested");
  const short = window();
  short.rows.pop();
  assert.equal(execute(task, short).status, "unresolved");
});
test("不同网络同一记忆位、未知初值、漏填布尔、观测冲突均不归因", (t) => {
  const task = fixture(t, press);
  assert.match(execute(fixture(t, press + press), window()).question, /复用/);
  for (const alter of [
    (s) => delete s.initial.memory,
    (s) => delete s.rows[0].inputs.Sensor,
    (s) => (s.rows[0].inputs.Sensor = 0),
    (s) => (s.rows[1].dtMs = -1),
    (s) => (s.rows = Array(129).fill(s.rows[0])),
  ]) {
    const w = window();
    alter(w);
    assert.equal(execute(task, w).status, "unresolved");
  }
  const w = window();
  w.rows[1].observed = 42;
  assert.equal(execute(task, w).status, "conflict");
});
test("同扫后写覆盖需有不同写值，单独清零仍保留", (t) => {
  const task = fixture(t, net(rung('Contact( "Run" )', move("12"))) + clear);
  const w = seq([
    [{ Run: false, Clear: false }, 2],
    [{ Run: true, Clear: true }, 0, 12],
    [{ Run: false, Clear: true }, 0],
  ]);
  const proof = execute(task, w);
  assert.equal(proof.candidate.kind, "overwrite");
  assert.equal(proof.candidate.gates[0].name, "Clear");
  assert.deepEqual(proof.candidate.changes, [2]);
  assert.deepEqual(
    proof.scans[1].writes.map((x) => x.value),
    [12, 0],
  );
  assert.deepEqual(proof.hypotheses.at(-1).values, [2, 12, 0]);
  assert.equal(proof.windows[1].overwritten, true);
  w.rows[1].expected = 0;
  assert.equal(execute(task, w).status, "no_mismatch");
});
test("并联清零支路只在对应网络生效", (t) => {
  const task = fixture(
    t,
    net(
      rung('Contact( "Panel" )', "wire#w1", move("0")),
      rung('Contact( "Remote" )') + " wire#w1",
    ),
  );
  const w = seq([
    [{ Panel: false, Remote: false }, 2],
    [{ Panel: false, Remote: true }, 0],
  ]);
  assert.equal(execute(task, w).status, "no_mismatch");
});
test("OB1 跨块顺序以调用网络为准，条件调用和重复调用拒绝推算", (t) => {
  const call = net(rung('"Aux"()'));
  const w = seq([
    [{ Clear: false }, 8],
    [{ Clear: true }, 0, 8],
    [{ Clear: false }, 8],
  ]);
  const task = fixture(t, call + clear, net(rung(move("8"))));
  const proof = execute(task, w);
  assert.equal(proof.status, "supported");
  assert.deepEqual(
    proof.order.map((x) => x.id),
    ["FC21", "OB1"],
  );
  for (const src of [call + call, net(rung('Contact( "Go" )', '"Aux"()'))]) {
    const r = execute(fixture(t, src + clear, net(rung(move("8")))), w);
    assert.equal(r.status, "unresolved");
  }
});
test("TONR 并联复位与采样同扫，另一路复位也可独立生效", (t) => {
  const src = net(
    rung(
      'I_Contact( "Sensor" )',
      '"Clock".TONR(\n r := wire#w1,\n pt := T#5s,\n et => "Reading"\n)',
    ),
    rung(edge()) + " wire#w1",
    rung('Contact( "Reset" )') + " wire#w1",
    rung(edge("P", "Sample"), move('"Reading"')),
  );
  const task = fixture(t, src);
  const w = seq(
    [
      [{ Sensor: true, Reset: false }, 2],
      [{ Sensor: false, Reset: false }, 2],
      [{ Sensor: false, Reset: false }, 2],
      [{ Sensor: false, Reset: false }, 2],
      [{ Sensor: true, Reset: false }, 0, 20],
      [{ Sensor: true, Reset: true }, 0, 20],
    ],
    {
      value: 2,
      memory: { Sample: true, Latch: true },
      timers: { Clock: { active: false, elapsedMs: 0 } },
    },
  );
  const proof = execute(task, w);
  assert.equal(proof.candidate.kind, "reset-edge");
  assert.equal(proof.scans[3].timers[0].elapsedMs, 20);
  assert.equal(proof.windows[4].resetAndWrite, true);
  assert.equal(proof.scans[5].timers[0].reset, true);
});
test("TOF 下降沿计时，延时内再次触发取消关断，到期不写", (t) => {
  const task = fixture(
    t,
    net(
      rung(
        'Contact( "Enabled" )',
        '"Clock".TOF(\n pt := T#0.02s,\n et =>\n)',
        move("4"),
      ),
    ),
  );
  const w = seq(
    [true, false, false, true, false, false, false].map((Enabled) => [
      { Enabled },
      4,
    ]),
    { value: 2, timers: { Clock: { active: false, elapsedMs: 0, q: false } } },
  );
  const proof = execute(task, w);
  assert.deepEqual(
    proof.scans.map((x) => x.timers[0].q),
    [true, true, true, true, true, true, false],
  );
  assert.equal(proof.scans.at(-1).writes.length, 0);
});
test("未解析指令、悬空导线、循环接线及混合诊断输入均拒绝给出结论", (t) => {
  for (const op of [
    "Unknown()",
    "wire#w1\nwire#w1",
    '"Clock".TONR(\n r := wire#w9,\n pt := T#5s,\n et => "Reading"\n)',
  ]) {
    const v = execute(fixture(t, net(rung(op, move("8")))), window());
    assert.equal(v.status, "unresolved");
  }
  const task = fixture(t, press);
  assert.equal(execute({ ...task, samples: [] }, window()).state, "stopped");
  assert.throws(() => session({ ...task, mode: "proposal" }), /时序/);
  assert.throws(() => session({ ...task, reference: task.snapshot }), /参考/);
  assert.throws(() => transport(session(task)), /禁止/);
  assert.throws(() => session(task).preview({}), /只读/);
});
test("含明确边沿词的普通诊断自动进入时序分析", (t) => {
  const task = fixture(t, press);
  delete task.timing;
  const v = execute({ ...task, goal: "Station 的 Speed 上升沿不更新" });
  assert.equal(v.status, "untested");
  assert.equal(v.edges[0].memory, "Latch");
});
test("分母为零时不归因，未发生的写入不能算覆盖", (t) => {
  const task = fixture(
    t,
    net(rung('Div(\n in1 := 1,\n in2 := "Den",\n out => "Speed"\n)')) + clear,
  );
  const invalid = execute(task, seq([[{ Den: 0, Clear: true }, 0]]));
  assert.equal(invalid.status, "unresolved");
  assert.match(invalid.question, /分母为零/);
  const missed = execute(
    task,
    seq([1, 2, 4].map((Den) => [{ Den, Clear: false }, 1 / Den, 0])),
  );
  assert.equal(missed.status, "unresolved");
  assert.ok(!missed.candidate);
});
test("交互序列必须绑定同一目标；不能开启模型或审批", async (t) => {
  const task = fixture(t, press);
  let text = "";
  const output = new PassThrough();
  output.on("data", (chunk) => (text += chunk.toString()));
  await consult(
    task.snapshot,
    Readable.from([
      "时序 " + task.goal + "\n序列 " + JSON.stringify(window()) + "\n退出\n",
    ]),
    output,
  );
  assert.match(text, /样本支持/);
  const job = path.join(task.snapshot, "job.json");
  fs.writeFileSync(job, JSON.stringify(task));
  await assert.rejects(main(["run", job, "unused", "--review"]), /只读/);
  await assert.rejects(main(["mimo", job, "unused"]), /只读/);
});

// Simulated UI cells for parser tests only. Never treat these as hardware evidence.
const sim = require("../tiaxmz-tgdwjp/scripts/agent-sim.cjs");
function monitor() {
  const cells = [];
  function add(name, address, value) {
    const i = cells.length / 3 + 1;
    cells.push(
      "1 text " +
        i +
        ":TagName Description: " +
        i +
        ":2 Value: IndentLevel=1;Text=LF_" +
        name,
      "2 text " + i + ":Address Description: " + i + ":4 Value: %M" + address,
      "3 item " + i + ":MonitorValue Description: " + i + ":9 Value: " + value,
    );
  }
  add("Stamp", "D600", 7382);
  add("Scan", "D604", 5);
  for (let i = 1; i <= 5; i++) {
    add("A" + i, "D" + (612 + 8 * i), i >= 4 ? 40 : 25);
    add("B" + i, "D" + (616 + 8 * i), i >= 2 ? 30 : 25);
  }
  add("Enable", "608.1", "TRUE");
  add("Signal", "608.0", "FALSE");
  add("Bit_Mut", "608.3", "FALSE");
  add("Bit_Ref", "608.2", "FALSE");
  add("Good", "D660", 5);
  add("Total", "D664", 10);
  add("Value_Ref", "D668", 40);
  add("Value_Mut", "D672", 30);
  const { rows } = sim.sample("unrelated text\n" + cells.join("\r\n"));
  return {
    source: "tia-v18-monitor",
    transport: "PLCSIM Softbus",
    instance: "lab",
    plc: "Station",
    stopped: true,
    samples: [0, 1].map((i) => ({
      time: new Date(1000 + i).toISOString(),
      rows: [...rows],
    })),
  };
}
const profile = {
  profile: "LF_Proof/v1",
  instance: "lab",
  stamp: 7382,
  plc: "Station",
};
test("V18 监视表支持 DInt 千位分组，双读比对不改原始记录", () => {
  const cap = monitor();
  for (const [i, sample] of cap.samples.entries()) {
    sample.rows[2] = sample.rows[2].replace(
      /7382$/,
      i ? "1234567890" : "1_234_567_890",
    );
  }
  const original = structuredClone(cap);
  const plan = { ...profile, stamp: 1234567890 };
  assert.equal(sim.readPair(plan, cap).Stamp, plan.stamp);
  assert.deepEqual(cap, original);
  cap.samples[1].rows[2] += "0";
  assert.throws(() => sim.readPair(plan, cap));
});
test("监视表拒绝 DInt 错分组、越界、指数、小数及 REAL 混用分隔符", () => {
  for (const text of [
    "_123",
    "1_23",
    "1_234_",
    "12__345",
    "0_000",
    "2_147_483_648",
    "-2_147_483_649",
    "1.0",
    "1e3",
    "1 000",
    "1,000",
  ]) {
    const sample = monitor().samples[0];
    sample.rows[2] = sample.rows[2].replace(/7382$/, text);
    assert.throws(() => sim.parseTable(sample), /DInt/);
  }
  const sample = monitor().samples[0];
  sample.rows[8] = sample.rows[8].replace(/25$/, "1_000");
  assert.throws(() => sim.parseTable(sample), /数值不可读/);
});
function dual(t, fc = false) {
  const model = (kind) => {
    const text = net(
      rung(
        edge(kind),
        'Contact( "Run" )',
        '{\n S7_Expression := "IN1 / IN2 * IN3"\n}',
        'Calculate(\n in1 := "Good",\n in2 := "Total",\n in3 := 100.0,\n out => "Speed"\n)',
      ),
    );
    const { snapshot } = fc
      ? fixture(t, net(rung('"Aux"()')), text)
      : fixture(t, text);
    if (fc) {
      const f = path.join(snapshot, "index.json");
      const data = JSON.parse(fs.readFileSync(f));
      data.connections = {
        items: [
          {
            name: "DemoLink",
            station: "Station",
            device: "Rack",
            partner: "Display",
            kind: "S7Connection",
            id: "105",
            valid: true,
          },
        ],
      };
      fs.writeFileSync(f, JSON.stringify(data));
    }
    return {
      snapshot,
      index: sha(fs.readFileSync(path.join(snapshot, "index.json"))),
    };
  };
  return {
    ...profile,
    term: "Speed",
    numerator: "Good",
    denominator: "Total",
    signal: "Sensor",
    memory: "Latch",
    enable: "Run",
    inactive: [],
    block: "OB1",
    network: 1,
    normal: model("N"),
    fault: model("P"),
  };
}
test("LF_Proof 双读按变量名及地址解析，拒绝混站、重复、缺项、过期和不稳定值", () => {
  const cap = monitor();
  cap.samples[1].rows.reverse();
  assert.equal(sim.readPair(profile, cap).B2, 30);
  for (const change of [
    (c) => (c.source = "synthetic"),
    (c) => (c.transport = "TCP/IP"),
    (c) => (c.plc = "Other"),
    (c) => (c.stopped = false),
    (c) => (c.instance = "old"),
    (c) => c.samples.pop(),
    (c) => c.samples.reverse(),
    (c) => c.samples[0].rows.pop(),
    (c) => c.samples[0].rows.push(c.samples[0].rows[0]),
    (c) => (c.samples[0].rows[1] += "0"),
    (c) => (c.samples[0].rows[2] += "0"),
    (c) => (c.samples[0].rows[8] += "NaN"),
    (c) => c.samples.forEach((x) => (x.rows[2] += "0")),
    (c) => c.samples.forEach((x) => (x.rows[5] += "0")),
    (c) => c.samples.forEach((x) => (x.rows[59] += "1")),
    (c) =>
      c.samples.forEach(
        (x) => (x.rows[38] = x.rows[38].replace("TRUE", "FALSE")),
      ),
  ]) {
    const v = monitor();
    change(v);
    assert.throws(() => sim.readPair(profile, v));
  }
});
test("LF_Proof 对照两份快照，错误末值和无分歧不能通过", (t) => {
  const plan = dual(t);
  const out = sim.verify(plan, monitor());
  assert.equal(out.state, "matched");
  assert.equal(out.firstDifference, 2);
  assert.equal(out.normal.diagnoses[0].timing.status, "no_mismatch");
  assert.equal(out.fault.diagnoses[0].timing.candidate.kind, "edge");
  assert.ok(!out.proposal && !out.fault.proposal && out.normal.localOnly);
  for (const i of [8, 17, 20]) {
    const cap = monitor();
    for (const s of cap.samples) s.rows[i] = s.rows[i].replace(/\d+$/, "25.5");
    assert.equal(sim.verify(plan, cap).state, "conflict");
  }
  const flat = monitor();
  for (const s of flat.samples) {
    for (const i of [11, 17, 23, 29, 35, 59])
      s.rows[i] = s.rows[i].replace(/\d+$/, s.rows[i - 3].split(" ").pop());
  }
  assert.equal(sim.verify(plan, flat).state, "conflict");
  assert.throws(
    () => sim.verify({ ...plan, normal: plan.fault }, monitor()),
    /触发沿/,
  );
  assert.throws(
    () =>
      sim.verify(
        { ...plan, normal: { ...plan.normal, index: "x" } },
        monitor(),
      ),
    /摘要/,
  );
});
test("verify-sim 保存输入摘要，不覆盖结果，不接受审批参数", async (t) => {
  const plan = dual(t),
    root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-monitor-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = path.join(root, "plan.json"),
    c = path.join(root, "capture.json"),
    dir = path.join(root, "out");
  fs.writeFileSync(p, JSON.stringify(plan));
  fs.writeFileSync(c, JSON.stringify(monitor()));
  const out = sim.verifyFiles(p, c, dir);
  assert.equal(
    JSON.parse(fs.readFileSync(out.report)).captureHash,
    sha(fs.readFileSync(c)),
  );
  assert.throws(() => sim.verifyFiles(p, c, dir), /全新目录/);
  assert.throws(
    () => sim.verifyFiles(p, c, path.join(plan.normal.snapshot, "out")),
    /快照外/,
  );
  await assert.rejects(main(["verify-sim", p, c, "--review"]), /verify-sim/);
  await assert.rejects(main(["verify-sim", p, c, dir, "--review"]), /参数过多/);
});

const simPlan = require("../tiaxmz-tgdwjp/scripts/agent-sim-plan.cjs");
const { openTrial } = require("../tiaxmz-tgdwjp/scripts/agent-sim-host.cjs");
function simulateTrial(t) {
  const task = dual(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-trial-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "config.json"),
    dir = path.join(root, "trial");
  fs.writeFileSync(file, JSON.stringify(task));
  const preview = simPlan.prepare(file, dir);
  const plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json")));
  const host = openTrial(dir, ["old"]);
  const target = {
    family: "S7-1200",
    instance: "new",
    powered: ["new"],
    plc: task.plc,
    mode: "STOP",
    transport: "PLCSIM Softbus",
  };
  const cells = monitor().samples[0].rows;
  for (const [i, x] of [
    [1, plan.stamp],
    [6, 25],
    [9, 25],
    [11, 80],
    [17, 8],
    [19, 80],
    [20, 40],
    [8, 40],
    [10, 40],
    [12, 40],
  ]) {
    const idx = i * 3 - 1;
    cells[idx] = cells[idx].replace(/\d+$/, String(x));
  }
  return { dir, plan, preview, host, target, tree: cells.join("\n") };
}
test("v2 入口与预演绑定，激励非法、同值或注入语句一律拒绝", (t) => {
  const { plan, preview } = simulateTrial(t);
  assert.equal(preview.source, "synthetic");
  assert.deepEqual(
    preview.scans.map((s) => s.normal),
    [25, 25, 25, 25, 80],
  );
  assert.deepEqual(
    preview.scans.map((s) => s.fault),
    [25, 25, 40, 40, 40],
  );
  assert.match(simPlan.render(plan), /LF_Scan" >= 3/);
  assert.throws(() => simPlan.render({ ...plan, plc: 'Station"\\' }));
  for (const p of [
    { rise: 1 },
    { fall: 6 },
    { rise: 4 },
    { good: [1, 2, 4, 4, 4] },
    { good: [1, 2, 3, 4, 11] },
  ])
    assert.throws(() =>
      simPlan.render({ ...plan, stimulus: { ...plan.stimulus, ...p } }),
    );
});
test("v2 一次审批只绑定一份计划和一个新实例，禁止错站及重放", async (t) => {
  const { dir, plan, host, target, tree } = simulateTrial(t);
  assert.throws(() => host.bind(target));
  assert.throws(() => openTrial(dir, ["old"]), /EEXIST/);
  assert.equal(host.approve({ ...host.review, allow: true }), "approved");
  for (const patch of [
    { instance: "old", powered: ["old"] },
    { plc: "Other" },
    { transport: "TCP/IP" },
    { family: "S7-1500" },
    { powered: ["old", "new"] },
    { mode: "RUN" },
  ])
    assert.throws(() => host.register({ ...target, plc: null, ...patch }));
  host.register({ ...target, plc: null });
  host.bind(target);
  assert.throws(() => host.running(target));
  host.running({ ...target, mode: "RUN" });
  await host.collect(async () => tree);
  assert.equal(host.stage, "stop_required");
  assert.equal(fs.existsSync(path.join(dir, "capture.json")), false);
  assert.throws(() =>
    host.stopped({ ...target, instance: "other", powered: ["other"] }),
  );
  const result = host.stopped(target);
  assert.equal(result.state, "matched");
  assert.equal(result.firstDifference, 3);
  assert.equal(result.proposal.requiresApproval, true);
  assert.throws(() => host.stopped(target));
  const record = JSON.parse(fs.readFileSync(path.join(dir, "capture.json")));
  assert.throws(() => sim.verify({ ...plan, runId: "other" }, record));
  assert.throws(() => sim.verify(plan, monitor()));
});
test("v2 错误审批、入口变化、采集异常均不可发出匹配报告", async (t) => {
  const a = simulateTrial(t);
  assert.equal(a.host.approve({ allow: true, nonce: "wrong" }), "cancelled");
  assert.throws(() => a.host.approve({ ...a.host.review, allow: true }));
  const b = simulateTrial(t);
  fs.appendFileSync(path.join(b.dir, "bench.scl"), "changed");
  assert.throws(
    () => b.host.approve({ ...b.host.review, allow: true }),
    /变化/,
  );
  const { host, tree, target, dir } = simulateTrial(t);
  host.approve({ ...host.review, allow: true });
  host.register({ ...target, plc: null });
  host.bind(target);
  host.running({ ...target, mode: "RUN" });
  let calls = 0;
  await assert.rejects(
    host.collect(async () => (++calls === 1 ? tree : "missing")),
    /监视表/,
  );
  assert.equal(host.stage, "stop_required");
  assert.throws(() => host.stopped(target), /已停止/);
  assert.equal(fs.existsSync(path.join(dir, "capture.json")), false);
});

test("模拟宿主采集失败仍请求目标 STOP，禁止不明状态下给出成功", async (t) => {
  const {
    executeTrial,
  } = require("../tiaxmz-tgdwjp/scripts/agent-sim-host.cjs");
  const { dir, tree, target } = simulateTrial(t);
  for (const outcome of ["denied", "lost", "no-stop", "matched"]) {
    const trial = path.join(path.dirname(dir), outcome);
    fs.mkdirSync(trial);
    for (const name of ["plan.json", "bench.scl"])
      fs.copyFileSync(path.join(dir, name), path.join(trial, name));
    const events = [];
    let mode = "STOP";
    const api = {
      inventory: async () => ["old"],
      authorize: async (q) => ({ ...q, allow: outcome !== "denied" }),
      createNewStopped: async () => ({ ...target, plc: null }),
      loadStopped: async () => {
        events.push("load");
        return target;
      },
      run: async (id) => {
        events.push("run " + id);
        mode = "RUN";
      },
      observe: async () => ({ ...target, mode }),
      readMonitor: async () => {
        if (outcome === "lost") throw Error("lost");
        return tree;
      },
      stop: async (id) => {
        events.push("stop " + id);
        if (outcome !== "no-stop") mode = "STOP";
      },
    };
    const run = executeTrial(trial, api);
    if (outcome === "denied") {
      assert.equal((await run).state, "cancelled");
      assert.deepEqual(events, []);
      continue;
    }
    if (outcome === "matched") assert.equal((await run).state, "matched");
    else await assert.rejects(run, outcome === "lost" ? /lost/ : /STOP/);
    assert.deepEqual(events, ["load", "run new", "stop new"]);
    assert.equal(
      fs.existsSync(path.join(trial, "capture.json")),
      outcome === "matched",
    );
  }
});

const { design } = require("../tiaxmz-tgdwjp/scripts/agent-test-design.cjs");
function designReport(t, snapshot, candidate, station) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-design-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "results");
  const summary = design(snapshot, out, { candidate, station });
  assert.equal(summary.dir, fs.realpathSync.native(out));
  const data = JSON.parse(fs.readFileSync(path.join(out, "report.json")));
  assert.deepEqual(data.counts, summary.counts);
  return data;
}
const sumNet = (op = "Add", rhs = '"Bin"."Blue"') =>
  net(
    rung(
      op + '(\n in1 := "Bin"."Red",\n in2 := ' + rhs + ',\n out => "Speed"\n)',
    ),
  );
test("offline test generation uses the slice, keeps synthetic traces separate from observations", (t) => {
  const { snapshot } = fixture(t, sumNet());
  const r = designReport(t, snapshot, undefined, "Station");
  assert.equal(r.level, "L0");
  assert.deepEqual(r.counts, { designed: 1 });
  const item = r.results[0],
    c = item.cases[0];
  assert.equal(item.hypotheses[0].kind, "change_operator");
  const x = c.stimulus.rows[0].inputs;
  assert.equal(c.stimulus.source, "synthetic");
  assert.equal(c.base[0].value, x["Bin.Red"] + x["Bin.Blue"]);
  assert.equal(
    c.contrasts[0].alternative[0].value,
    x["Bin.Red"] - x["Bin.Blue"],
  );
  assert.ok(!("observed" in c.base[0]));
  assert.ok(
    item.evidence.base.some(
      (e) => e.name === "network" && e.hash.length === 64,
    ),
  );
  assert.deepEqual(designReport(t, snapshot, undefined, "Station"), r);
});
test("paired snapshots compare shared stimuli, preserve input identity and locate changes", (t) => {
  const a = fixture(t, sumNet()).snapshot;
  const b = fixture(t, sumNet("Add", '"Bin"."Red"')).snapshot;
  const same = designReport(t, a, a);
  assert.deepEqual(same.counts, { no_difference_in_window: 1 });
  const diff = designReport(t, a, b).results[0];
  assert.equal(diff.status, "different");
  assert.equal(diff.changes[0].location, "OB1 N1 #1");
  assert.equal(diff.changes[0].field, "tree");
  const w = diff.hypotheses[0].witness;
  const x = diff.cases[w.case - 1].stimulus.rows[w.scan - 1].inputs;
  assert.equal(w.alternative, 2 * x["Bin.Red"]);
  assert.notEqual(w.base, w.alternative);
  assert.equal(fs.readFileSync(path.join(a, "Main.s7dcl"), "utf8"), sumNet());
});
test("design explores edge flips, simultaneous overwrite and independent enable bits", (t) => {
  const a = fixture(t, press + clear).snapshot;
  const b = fixture(t, press + clear.replace("Clear", "Override")).snapshot;
  const item = designReport(t, a).results[0];
  assert.deepEqual(
    item.hypotheses.filter((h) => h.witness).map((h) => h.kind),
    ["flip_edge", "mask_late_write"],
  );
  assert.ok(
    item.cases.some((c) => c.base.some((row) => row.writes.length === 2)),
  );
  const r = designReport(t, a, b).results[0];
  assert.equal(r.status, "different");
  assert.equal(r.changes[0].field, "gate");
  assert.match(r.changes[0].location, /N2/);
});
test("unsupported slices, unreachable writers, unmatched targets and failed arithmetic never pass as comparable", (t) => {
  const a = fixture(
    t,
    net(rung('Contact( "Clear" )', 'I_Contact( "Clear" )', move("2"))),
  ).snapshot;
  const b = fixture(t, sumNet("Div", "0")).snapshot;
  const c = fixture(t, net(rung(move("1", "Other")))).snapshot;
  const d = fixture(t, net(rung("Mystery()", move("1")))).snapshot;
  assert.equal(designReport(t, a, a).results[0].status, "not_exercised");
  assert.ok(designReport(t, b, b).results[0].blocked);
  assert.deepEqual(designReport(t, a, c).counts, { missing: 2 });
  assert.equal(designReport(t, d).results[0].status, "unsupported");
});
test("test designer rejects path reuse, source drift, unknown stations and execution switches", async (t) => {
  const a = fixture(t, press).snapshot;
  const b = fixture(t, clear).snapshot;
  assert.throws(
    () => design(a, path.join(b, "result"), { candidate: b }),
    /快照外/,
  );
  assert.throws(() => design(a, b), /全新/);
  assert.throws(() => design(a, b, { station: "Missing" }), /站点/);
  await assert.rejects(
    main(["design-tests", a, b, "--review"]),
    /design-tests/,
  );
  await assert.rejects(
    main(["compare-tests", a, b, "--review"]),
    /compare-tests/,
  );
  fs.appendFileSync(path.join(a, "Main.s7dcl"), " ");
  assert.throws(
    () => design(b, path.join(a, "result"), { candidate: a }),
    /不一致/,
  );
});

const {
  designSimulation,
  validateDesign,
  project,
} = require("../tiaxmz-tgdwjp/scripts/agent-sim-design.cjs");
function designFixture(t) {
  const { normal, fault } = dual(t, true);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-auto-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const preview = designSimulation(
    normal.snapshot,
    fault.snapshot,
    path.join(root, "analysis"),
  );
  const dir = preview.folder;
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name)));
  return {
    preview,
    dir,
    plan: read("plan.json"),
    record: read("design.json"),
    root,
    normal,
    fault,
  };
}
test("自主试验从两份快照推导绑定和单脉冲，并在计数约束下重新预演", (t) => {
  const { preview, dir, plan, record } = designFixture(t);
  assert.equal(preview.state, "preview");
  assert.equal(preview.source, "synthetic");
  assert.equal(plan.block, "FC21");
  assert.equal(plan.enable, "Run");
  assert.equal(plan.memory, "Latch");
  assert.equal(plan.numerator, "Good");
  assert.equal(plan.denominator, "Total");
  assert.deepEqual(plan.stimulus, { rise: 2, fall: 4, good: [2, 4, 6, 6, 8] });
  assert.deepEqual(
    preview.scans.map((r) => r.normal),
    [25, 25, 25, 60, 60],
  );
  assert.deepEqual(
    preview.scans.map((r) => r.fault),
    [25, 40, 40, 40, 40],
  );
  assert.equal(record.selected.hypotheses[0].witness.alternative, 200);
  assert.equal(fs.existsSync(path.join(dir, "capture.json")), false);
  assert.throws(() => openTrial(dir, []), /networks.json/);
});
test("自主试验拒绝无分歧、反向沿、额外条件、错误公式及不满足约束的脉冲", async (t) => {
  const { record, root, normal, fault } = designFixture(t);
  for (const mutate of [
    (x) => x.changes.push(x.changes[0]),
    (x) => (x.changes[0].after.and[1].negated = true),
    (x) => (x.base.writers[0].tree.right.number = 99),
    (x) => (x.cases[0].stimulus.rows[4].inputs.Sensor = true),
    (x) => (x.cases[0].stimulus.rows[0].inputs.Good = 11),
    (x) => (x.cases[0].stimulus.rows[0].inputs.Total = 0),
    (x) => x.candidate.notes.push("pending"),
  ]) {
    const item = structuredClone(record.selected);
    mutate(item);
    assert.throws(() => project(item));
  }
  assert.throws(
    () =>
      designSimulation(
        normal.snapshot,
        normal.snapshot,
        path.join(root, "same"),
      ),
    /唯一/,
  );
  assert.throws(
    () =>
      designSimulation(
        fault.snapshot,
        normal.snapshot,
        path.join(root, "reversed"),
      ),
    /下降沿/,
  );
  await assert.rejects(
    main(["design-sim", normal.snapshot, fault.snapshot, "--review"]),
    /design-sim/,
  );
});
test("自主试验拒绝设计记录、计划或 V18 回读在审批前后变化", (t) => {
  const { dir, plan } = designFixture(t);
  validateDesign(plan, dir);
  assert.throws(
    () => validateDesign({ ...plan, term: "Wrong" }, dir),
    /不匹配/,
  );
  // Synthetic host receipts test the JS change guard, not Siemens XML semantics.
  const files = {
    original: "FC21.xml",
    Ref: "read-LF_Ref.xml",
    Mut: "read-LF_Mut.xml",
    OB1: "read-Station Main.xml",
  };
  const hashes = {};
  for (const [key, name] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), key);
    hashes[key] = sha(key);
  }
  fs.writeFileSync(
    path.join(dir, "networks.json"),
    JSON.stringify({
      state: "matched",
      block: "FC21",
      network: 1,
      sha256: hashes,
    }),
  );
  fs.writeFileSync(path.join(dir, "OB1.sha256"), hashes.OB1);
  const trial = openTrial(dir, []);
  assert.equal(trial.review.designHash, plan.designHash);
  assert.equal(trial.review.exportsAtReview.OB1, hashes.OB1);
  fs.appendFileSync(path.join(dir, files.Ref), "changed");
  assert.throws(() => trial.approve({ ...trial.review, allow: true }), /回读/);
  assert.equal(trial.stage, "review");
  fs.appendFileSync(path.join(dir, "design.json"), " ");
  assert.throws(() => validateDesign(plan, dir), /记录已变化/);
});
