"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { session, local } = require("../tiaxmz-tgdwjp/scripts/agent-core.cjs");
const { scan } = require("../tiaxmz-tgdwjp/scripts/tia-review.cjs");
const { sha } = require("../tiaxmz-tgdwjp/scripts/fault-map.cjs");
const { Readable, PassThrough } = require("node:stream");
const {
  main,
  transport,
  consult,
} = require("../tiaxmz-tgdwjp/scripts/agent.cjs");
const { formula } = require("../tiaxmz-tgdwjp/scripts/agent-math.cjs");

function fixture(
  t,
  {
    second = "Feed",
    scale = "7",
    reset = "3",
    contact = 'Contact( "Reset" )',
    prefix = "",
    long = false,
    duplicate = false,
    expr = "IN1 / (IN2 + 1) * IN3",
    extra = "",
    remote = false,
  } = {},
) {
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), "lf-rules-"));
  t.after(() => fs.rmSync(snapshot, { recursive: true, force: true }));
  const calc =
    'NETWORK\nRUNG wire#powerrail\n{ S7_Expression := "' +
    expr +
    '" }\nCalculate(\n in1 := "Subtotal",\n in2 := "Inspected",\n in3 := ' +
    scale +
    ',\n out => "Yield"\n)\nEND_RUNG\nEND_NETWORK';
  const add =
    "NETWORK\nRUNG wire#powerrail\n" +
    (long ? "\n".repeat(148) : "") +
    'Add(\n in1 := "Feed",\n in2 := "' +
    second +
    '",\n out => "Subtotal"\n)\nEND_RUNG\nEND_NETWORK';
  const clear =
    "NETWORK\nRUNG wire#powerrail\n" +
    contact +
    "\n" +
    prefix +
    "Move(\n in := " +
    reset +
    ',\n out1 => "Yield"\n)\nEND_RUNG\nEND_NETWORK';
  function station(plc, raw) {
    const source = plc + ".s7dcl";
    fs.writeFileSync(path.join(snapshot, source), raw);
    return {
      plc,
      device: plc + " rack",
      partial: false,
      crossRefs: { complete: true, rows: [] },
      tags: ["Subtotal", "Feed", "Reserve", "Yield", "Inspected"].map(
        (name, i) => ({ name, address: "%MW" + i * 2, dataType: "Int" }),
      ),
      blocks: [
        {
          id: "OB1",
          name: "Main",
          language: "LAD",
          source,
          hash: sha(raw),
          route: "entry",
          ...scan(raw),
        },
      ],
    };
  }
  const stations = [
    station(
      "PLC_13",
      [
        add,
        calc,
        clear,
        extra,
        remote
          ? 'NETWORK\n"Demo".PUT(ID := W#16#105, ADDR_1 := P#M20.0 INT 1, SD_1 := P#M0.0 INT 1)\nEND_NETWORK'
          : "",
      ].join("\n"),
    ),
  ];
  if (duplicate) stations.push(station("PLC_22", add));
  if (remote) {
    const display = station("Screen", "NETWORK\nEND_NETWORK");
    display.tags = [{ name: "Received", address: "%MW20", dataType: "Int" }];
    stations.push(display);
  }
  const connections = {
    items: remote
      ? [
          {
            kind: "S7Connection",
            id: "105",
            station: "PLC_13",
            device: "PLC_13 rack",
            partner: "Screen",
            name: "DemoLink",
            valid: true,
          },
        ]
      : [],
  };
  fs.writeFileSync(
    path.join(snapshot, "index.json"),
    JSON.stringify({
      schema: 1,
      project: "Test",
      complete: true,
      plcs: stations,
      version: "21",
      gaps: [],
      connections,
    }),
  );
  return {
    snapshot,
    goal: "Yield 百分比异常，复位后不对",
    mode: "diagnose",
    samples: [
      {
        inputs: { Feed: 2, Reserve: 3, Inspected: 7 },
        observed: 3.5,
        expected: 62.5,
      },
    ],
  };
}
const run = (task, opt) => local(session(task, opt), task);
test("同一工程无复位及量纲要求时只显示重复输入，零分母另行列出", (t) => {
  const task = fixture(t);
  const d = run({ ...task, goal: "Yield 异常" }).diagnoses[0];
  assert.deepEqual(
    d.findings.map((f) => f.kind),
    ["duplicate-add"],
  );
  const zero = run(fixture(t, { expr: "IN1 / 0" })).diagnoses[0];
  assert.ok(zero.findings.some((f) => f.kind === "zero-divisor"));
  assert.match(zero.results[0].unknown, /分母为零/);
});
test("真实 CLI 包装线示例独立运行，不要求 TIA 或模型", () => {
  const { execFileSync } = require("node:child_process");
  const out = execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, "../tiaxmz-tgdwjp/scripts/agent-demo.cjs"),
      "diagnose",
    ],
    { encoding: "utf8" },
  );
  assert.match(out, /Pack OB1 N1 .*两路都取自 Blue/);
  assert.match(out, /Pack OB1 N2 PUT/);
});

test("终端可在同名站点中选择，再按本轮编号查源码", async (t) => {
  const task = fixture(t, { duplicate: true });
  let text = "";
  const output = new PassThrough();
  output.on("data", (chunk) => (text += chunk.toString()));
  await consult(
    task.snapshot,
    Readable.from([task.goal + "\n选择 1\n证据 6\n退出\n"]),
    output,
  );
  assert.match(text, /同名标签/);
  assert.match(text, /S7_Expression/);
  assert.doesNotMatch(text, /诊断未完成/);
});
test("多地址需显式选择，指定的标签不能与描述冲突", (t) => {
  const task = fixture(t);
  const goal = "%MW6 %MW0 百分比 清零";
  assert.equal(run({ ...task, goal, term: "Yield" }).diagnoses.length, 1);
  assert.equal(run({ ...task, goal, term: "Reserve" }).diagnoses.length, 0);
  assert.equal(
    run({ ...task, goal: "PLC_99", term: "Yield" }).diagnoses.length,
    0,
  );
});
test("诊断沿写入追溯并读完多页网络，证据可定位，样本只算普通分支", (t) => {
  const events = [];
  const out = run(fixture(t, { long: true }), {
    onEvent: (e) => events.push(e),
  });
  assert.equal(out.state, "observed");
  const d = out.diagnoses[0];
  assert.deepEqual(d.findings.map((f) => f.kind).sort(), [
    "duplicate-add",
    "percent-scale",
    "reset-value",
  ]);
  const add = d.findings.find((f) => f.n === 1);
  assert.deepEqual(
    add.evidence.map((i) => events[i - 1].name),
    ["lookup", "impact", "network", "network"],
  );
  assert.equal(d.results[0].value, 3.5);
  assert.deepEqual(d.results[0].unused, ["Reserve"]);
  assert.equal(d.results[0].expectedDelta, -59);
  assert.equal(d.results[0].observedDelta, 0);
  assert.equal(
    events.some((e) => e.name === "compare"),
    false,
  );
});
test("正常对照仍可推算，零命中不宣称正常", (t) => {
  const task = fixture(t, { second: "Reserve", scale: "100", reset: "0" });
  const out = run(task);
  assert.equal(out.state, "needs_input");
  assert.equal(out.diagnoses[0].findings.length, 0);
  assert.equal(out.diagnoses[0].results[0].value, 62.5);
});
test("复位触点不跨梯级，不接受边沿，地址百分号不推断量纲", (t) => {
  for (const options of [
    { prefix: "END_RUNG\nRUNG wire#powerrail\n" },
    { contact: 'P_Contact( "Reset" )' },
  ]) {
    const task = fixture(t, options);
    const d = run({ ...task, goal: "%MW6 复位" }).diagnoses[0];
    assert.deepEqual(
      d.findings.map((f) => f.kind),
      ["duplicate-add"],
    );
    assert.match(d.results[0].unknown, /不明确/);
  }
});
test("同名标签不串站、不套样本，缺目标或站点冲突时提问", (t) => {
  const task = fixture(t, { duplicate: true });
  const out = run(task);
  assert.equal(out.state, "needs_input");
  assert.equal(out.diagnoses.length, 2);
  assert.ok(out.diagnoses.every((d) => !d.results.length));
  for (const goal of ["PLC_99 Yield", "PLC_22 Yield", "%MW2 %MW4", "不对劲"]) {
    const r = run({ ...task, goal, plc: "PLC_13" });
    assert.equal(r.state, "needs_input");
    assert.equal(r.diagnoses.length, 0);
  }
});
test("诊断沿已匹配的 PUT 追溯原站，拒绝混用两站样本", (t) => {
  const task = fixture(t, { remote: true });
  const d = run({ ...task, goal: "Screen Received" }).diagnoses[0];
  assert.equal(d.links[0].op, "PUT");
  assert.equal(d.findings[0].plc, "PLC_13");
  assert.equal(d.results.length, 0);
});
test("拒绝参考、提案、模型、审批和预算超限", async (t) => {
  const task = fixture(t);
  assert.throws(() => session({ ...task, reference: "missing" }), /禁止加载/);
  const s = session(task);
  assert.throws(() => s.preview({}), /只读诊断/);
  assert.throws(() => transport(s), /禁止/);
  assert.equal(run(task, { budget: 3 }).state, "stopped");
  const file = path.join(task.snapshot, "job.json");
  fs.writeFileSync(file, JSON.stringify(task));
  for (const args of [
    ["mimo", file, "unused"],
    ["run", file, "unused", "--review"],
  ])
    await assert.rejects(main(args), /只读诊断/);
});
test("输入缺失、非数值、覆盖中间值、分母为零和观测矛盾均不自动确认", (t) => {
  const task = fixture(t);
  const samples = [
    {},
    { Feed: 2, Inspected: -1 },
    { Feed: 2, Inspected: 3, Subtotal: 4 },
    { Feed: "2", Inspected: 3 },
  ].map((inputs) => ({ inputs }));
  samples.push({ ...task.samples[0], observed: 99 });
  const out = run({ ...task, samples });
  assert.equal(out.state, "needs_input");
  const r = out.diagnoses[0].results;
  assert.ok(r.slice(0, 4).every((x) => x.unknown && x.value === undefined));
  assert.match(r[1].unknown, /分母为零/);
  assert.equal(r[4].observedDelta, -95.5);
});
test("表达式只接受受限语法，额外写入与循环引用均停止推算", (t) => {
  for (const expression of [
    "IN1;process.exit()",
    "IN1 2",
    "IN1/IN2",
    "IN1 + (2",
    "IN1".repeat(200),
  ])
    assert.throws(() =>
      formula({
        operator: "Calculate",
        expression,
        pins: [{ pin: "in1", value: "3" }],
      }),
    );
  const extra =
    'NETWORK\nMove(\n in := 2,\n out1 => "Subtotal"\n)\nEND_NETWORK';
  for (const opts of [{ extra }, { second: "Yield" }])
    assert.ok(run(fixture(t, opts)).diagnoses[0].results[0].unknown);
});
