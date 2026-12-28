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
