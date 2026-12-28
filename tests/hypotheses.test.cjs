"use strict";
const assert = require("node:assert/strict"),
  test = require("node:test"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { session, local } = require("../tiaxmz-tgdwjp/scripts/agent-core.cjs");
const { consult } = require("../tiaxmz-tgdwjp/scripts/agent.cjs");
const { scan } = require("../tiaxmz-tgdwjp/scripts/tia-review.cjs");
const { sha } = require("../tiaxmz-tgdwjp/scripts/fault-map.cjs");
const { Readable, PassThrough } = require("node:stream");
function fixture(
  t,
  {
    op = "Div",
    a = '"Raw"',
    b = "10.0",
    siblings = false,
    extra = "",
    alias = false,
    otherType = false,
  } = {},
) {
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), "lf-experiment-"));
  t.after(() => fs.rmSync(snapshot, { recursive: true, force: true }));
  const names = ["Raw", "Left", "Right", "Result", "Blue", "Green"];
  const tags = names.map((name, i) => ({
    name,
    dataType: otherType && name === "Right" ? "Int" : "Real",
    address: "%MD" + (alias && name === "Right" ? alias : i * 4),
  }));
  const pre = siblings
    ? 'NETWORK\nMul(\n in1 := "Blue",\n in2 := 30,\n out => "Left"\n)\nMul(\n in1 := "Green",\n in2 := 30,\n out => "Right"\n)\nEND_NETWORK\n'
    : "";
  const code =
    pre +
    "NETWORK\n" +
    op +
    "(\n in1 := " +
    a +
    ",\n in2 := " +
    b +
    ',\n out => "Result"\n)\nEND_NETWORK' +
    extra;
  const source = "Demo.s7dcl";
  fs.writeFileSync(path.join(snapshot, source), code);
  const block = {
    id: "OB1",
    name: "Main",
    language: "LAD",
    route: "entry",
    hash: sha(code),
    source,
    ...scan(code),
  };
  const plc = {
    plc: "Plant",
    device: "Rack",
    partial: false,
    tags,
    blocks: [block],
    crossRefs: { complete: true, rows: [] },
  };
  fs.writeFileSync(
    path.join(snapshot, "index.json"),
    JSON.stringify({
      schema: 1,
      version: "21",
      complete: true,
      project: "Bench",
      plcs: [plc],
      gaps: [],
    }),
  );
  return { snapshot, mode: "diagnose", goal: "Plant 的 Result 读数不对" };
}
const row = (inputs, observed, expected) => ({ inputs, observed, expected });
function trial(task, rows, source = "synthetic") {
  const job = rows ? { ...task, probes: { rows, source } } : task;
  const events = [];
  const out = local(session(job, { onEvent: (e) => events.push(e) }), job);
  assert.ok(!out.proposal && !events.some((e) => e.name === "compare"));
  const proof = out.diagnoses?.[0]?.verification;
  for (const n of proof?.evidence || []) assert.equal(events[n - 1].seq, n);
  return { out, events, proof };
}
const scale = [
  row({ Raw: 0 }, 0, 0),
  row({ Raw: 250 }, 25, 2.5),
  row({ Raw: 700 }, 70, 7),
];
test("无样本只生成假设。零输入和重复输入不是两份独立证据", (t) => {
  const task = fixture(t);
  const { proof } = trial(task);
  assert.equal(proof.status, "untested");
  assert.ok(proof.hypotheses.some((h) => h.kind === "scale"));
  for (const rows of [[scale[0]], [scale[1], scale[1]]]) {
    const { out, proof } = trial(task, rows);
    assert.equal(out.state, "needs_input");
    assert.ok(!proof.candidate);
  }
});
test("直接观测先复现，按期望逐条排除并记录反例行号", (t) => {
  const { out, proof } = trial(fixture(t), scale);
  assert.equal(out.state, "observed");
  assert.equal(proof.status, "supported");
  assert.match(proof.candidate, /10.0 → 100$/);
  assert.equal(proof.hypotheses[0].counterexample.row, 2);
  assert.equal(
    proof.hypotheses.filter((x) => x.status === "consistent").length,
    1,
  );
  assert.ok(proof.baseline.every((r) => r.consistent));
});
test("反例优先，不允许多数表决覆盖一条冲突观测", (t) => {
  const task = fixture(t);
  for (const sample of [row({ Raw: 300 }, 31, 3), row({}, 0, 0)]) {
    const { out, proof } = trial(task, [...scale, sample]);
    assert.equal(out.state, "needs_input");
    assert.equal(proof.status, "conflict");
    assert.equal(proof.candidate, undefined);
  }
  const none = trial(task, [...scale, row({ Raw: 300 }, 30, 3.4)]);
  assert.equal(none.proof.status, "unresolved");
  assert.ok(none.proof.hypotheses.every((h) => h.status === "excluded"));
});
test("在同一上游网络发现并验证同型备选，主动建议能区分的纸面输入", (t) => {
  const task = fixture(t, { op: "Sub", b: '"Left"', siblings: true });
  const initial = trial(task);
  assert.deepEqual(initial.proof.inputs, ["Raw", "Left", "Right"]);
  assert.ok(initial.events.some((e) => e.name === "block"));
  assert.ok(initial.events.some((e) => e.name === "tags"));
  const first = row({ Raw: 300, Left: 30, Right: 30 }, 270, 270);
  const next = trial(task, [first]).proof.nextTest;
  assert.ok(next.distinct > 1);
  assert.equal(next.inputs[next.key] % 30, 0);
  const missing = trial(task, [row({ Raw: 300, Left: 30 }, 270, 240)]);
  assert.deepEqual(missing.proof.nextTest.missing, ["Right"]);
  const { proof } = trial(task, [
    first,
    row({ Raw: 300, Left: 30, Right: 60 }, 270, 240),
  ]);
  assert.equal(proof.status, "supported");
  assert.match(proof.candidate, /Left → Right/);
});
test("同地址别名和异型标签不能成为已验证替换项", (t) => {
  for (const opt of [
    { alias: 4 },
    { alias: 6 },
    { alias: 12 },
    { otherType: true },
  ]) {
    const task = fixture(t, { op: "Sub", b: '"Left"', siblings: true, ...opt });
    const { proof } = trial(task, [
      row({ Raw: 300, Left: 30, Right: 30 }, 270, 270),
      row({ Raw: 300, Left: 30, Right: 60 }, 270, 240),
    ]);
    assert.deepEqual(proof.ignored, ["Right"]);
    assert.ok(!proof.candidate);
  }
});
test("比值倒置与零分母分离，保留其他覆盖写入，控制组不报故障", (t) => {
  const task = fixture(t, {
    b: '"Left"',
    extra: '\nNETWORK\nMove(\n in := 0,\n out1 => "Result"\n)\nEND_NETWORK',
  });
  const a = row({ Raw: 8, Left: 8 }, 1, 1),
    b = row({ Raw: 8, Left: 4 }, 2, 0.5);
  const { proof } = trial(task, [a, b]);
  assert.equal(proof.otherWrites[0].n, 2);
  assert.match(proof.candidate, /互换/);
  assert.equal(
    trial(task, [a, { ...b, expected: 2 }]).proof.status,
    "no_mismatch",
  );
  assert.equal(
    trial(task, [a, b, row({ Raw: 4, Left: 0 }, 0, 0)]).proof.status,
    "conflict",
  );
  assert.equal(
    trial(task, [a, b, row({ Raw: 0, Left: 4 }, 0, 0)]).proof.status,
    "unresolved",
  );
});
test("拒绝多算术写入、伪造输出、越界数量和混合来源", (t) => {
  const task = fixture(t);
  const extra =
    '\nNETWORK\nAdd(\n in1 := "Raw",\n in2 := 2,\n out => "Result"\n)\nEND_NETWORK';
  assert.equal(trial(fixture(t, { extra }), scale).proof.status, "unresolved");
  assert.equal(
    trial(task, [row({ Raw: 300, Result: 0 }, 30, 3)]).proof.status,
    "unresolved",
  );
  assert.equal(trial(task, Array(33).fill(scale[0])).out.state, "stopped");
  assert.equal(trial(task, scale, "online").out.state, "stopped");
  assert.equal(
    trial(task, [row({ Raw: Infinity }, 1, 1)]).out.state,
    "stopped",
  );
  assert.equal(
    trial({ ...task, samples: [scale[0]] }, scale).out.state,
    "stopped",
  );
});
test("交互样本只在同一变量累积，换问题清空，不混用记录与合成数据", async (t) => {
  const task = fixture(t);
  let text = "";
  const output = new PassThrough();
  output.on("data", (buf) => (text += buf.toString()));
  const commands = [
    task.goal,
    "合成样本 " + JSON.stringify(scale[0]),
    "记录样本 " + JSON.stringify(scale[1]),
    "合成样本 " + JSON.stringify(scale[1]),
    task.goal,
    "合成样本 " + JSON.stringify(scale[1]),
    "退出",
  ];
  await consult(
    task.snapshot,
    Readable.from([commands.join("\n") + "\n"]),
    output,
  );
  assert.match(text, /不能混合/);
  assert.equal(text.match(/仅此项符合/g)?.length, 1);
});
