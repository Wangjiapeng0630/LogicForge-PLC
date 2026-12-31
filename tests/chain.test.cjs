"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { chainExample } = require("../tiaxmz-tgdwjp/scripts/agent-demo.cjs");
const chain = require("../tiaxmz-tgdwjp/scripts/agent-chain.cjs");
const sim = require("../tiaxmz-tgdwjp/scripts/agent-sim.cjs");
const { fingerprint } = require("../tiaxmz-tgdwjp/scripts/agent-sim-plan.cjs");
const { openTrial } = require("../tiaxmz-tgdwjp/scripts/agent-sim-host.cjs");
const { sha } = require("../tiaxmz-tgdwjp/scripts/fault-map.cjs");
const load = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const write = (f, value) => fs.writeFileSync(f, JSON.stringify(value));
function fixture(t, change) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-chain-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, "src");
  fs.mkdirSync(src);
  const parts = chainExample(src);
  if (change) change(src, parts);
  const result = chain.prepare(src, path.join(root, "out"));
  const file = (name) => path.join(result.folder, name);
  return {
    root,
    src,
    file,
    result,
    plan: result.folder && load(file("plan.json")),
  };
}
function cells(plan, patch = {}) {
  const values = {
    Stamp: plan.stamp,
    Scan: 5,
    Enable: "TRUE",
    Clear: "FALSE",
    Left: 4,
    Right: 2,
    Reject: 2,
    Accept: 8,
    Sum: 6,
    Before: 50,
    After: 60,
    A1: 10,
    A2: 20,
    A3: 30,
    A4: 0,
    A5: 50,
    B1: 20,
    B2: 30,
    B3: 30,
    B4: 0,
    B5: 60,
    T1: 2,
    T2: 3,
    T3: 3,
    T4: 5,
    T5: 6,
    ...patch,
  };
  return chain.tags.flatMap(({ name, address }, i) => {
    const n = i + 1;
    return [
      "x " +
        n +
        ":TagName Description: " +
        n +
        ":2 Value: IndentLevel=1;Text=" +
        name,
      "x " + n + ":Address Description: " + n + ":4 Value: " + address,
      "x " +
        n +
        ":MonitorValue Description: " +
        n +
        ":9 Value: " +
        values[name.slice(3)],
    ];
  });
}
function capture(plan, patch) {
  return {
    runId: plan.runId,
    planId: fingerprint(plan),
    family: "S7-1200",
    instance: "fixture",
    source: "tia-v18-monitor",
    transport: "PLCSIM Softbus",
    plc: plan.plc,
    status: "stopped",
    stopped: true,
    samples: [0, 1].map((i) => ({
      time: new Date(i * 1000).toISOString(),
      rows: cells(plan, patch),
    })),
  };
}
test("跨 FC 用实际 OB1 顺序建模，预演不当作读数", (t) => {
  const { result, plan, file } = fixture(t);
  assert.equal(result.state, "preview");
  assert.equal(result.links, 1);
  assert.equal(result.selected.status, "read_before_update");
  assert.equal(result.selected.read.block, "FC27");
  assert.equal(result.selected.sources[0].block, "FC36");
  assert.equal(result.selected.later[0].network, 2);
  const predicted = sim.predict(plan);
  assert.equal(predicted.source, "synthetic");
  assert.equal(predicted.proposal, undefined);
  assert.equal(predicted.hypotheses, undefined);
  assert.deepEqual(
    predicted.scans.map((s) => s.expectedBefore),
    [10, 20, 30, 0, 50],
  );
  assert.deepEqual(
    predicted.scans.map((s) => s.expectedAfter),
    [20, 30, 30, 0, 60],
  );
  assert.equal(fs.readFileSync(file("bench.scl"), "utf8"), chain.render(plan));
  assert.equal(load(file("tags.json")).length, 26);
  assert.throws(() => chain.render({ ...plan, plc: 'A"' }));
  assert.throws(() =>
    sim.predict({ ...plan, binding: { ...plan.binding, left: "Changed" } }),
  );
});
test("已先更新、重复调用、条件调用、错误公式和清零前移均不发试验", (t) => {
  for (const change of [
    ({ a, b }) => ({ main: b + a }),
    ({ a, b }) => ({ main: a + b + b }),
    ({ a, b }) => ({
      main:
        a + b.replace('"CountBlock"()', 'Contact( "Gate" )\n"CountBlock"()'),
    }),
    ({ calc, reset }) => ({
      consumer: calc.replace("IN1 + IN2", "IN1 - IN2") + reset,
    }),
    ({ calc, reset }) => ({ consumer: reset + calc }),
    ({ sum }) => ({ producer: sum + sum }),
  ]) {
    const { result } = fixture(t, (src, p) => chainExample(src, change(p)));
    assert.equal(result.state, "needs_input");
    assert.ok(!fs.existsSync(path.join(result.dir, "trial")));
  }
});
test("多站候选不自动选择，指定站点后才生成", (t) => {
  const { src, result, root } = fixture(t, (src) => {
    const f = path.join(src, "index.json"),
      idx = load(f);
    const other = structuredClone(idx.plcs[0]);
    other.plc = "Other";
    other.device = "Other rack";
    idx.plcs.push(other);
    write(f, idx);
  });
  assert.equal(result.eligible, 2);
  assert.equal(result.state, "needs_input");
  assert.equal(
    chain.prepare(src, path.join(root, "one"), "Other").state,
    "preview",
  );
});
test("双读反例可排除两路均取新值、均取旧值、未清零，矛盾时拒绝提案", (t) => {
  const { file, plan, root } = fixture(t);
  const c = capture(plan),
    r = sim.verify(plan, c);
  assert.equal(r.state, "matched");
  assert.equal(r.proposal.level, "L1");
  assert.equal(r.proposal.requiresApproval, true);
  assert.equal(r.firstDifference, 1);
  assert.deepEqual(
    r.hypotheses.map((h) => h.rejected),
    [[], [1, 2, 5], [1, 2, 5], [4]],
  );
  for (const patch of [
    { T1: 1 },
    { A3: 20 },
    { A4: 30 },
    { B4: 50 },
    { B1: 10 },
  ]) {
    const result = sim.verify(plan, capture(plan, patch));
    assert.equal(result.state, "conflict");
    assert.equal(result.proposal, undefined);
  }
  write(file("capture.json"), c);
  const verify = (name) =>
    sim.verifyFiles(
      file("plan.json"),
      file("capture.json"),
      path.join(root, name),
    );
  assert.equal(verify("ok").state, "matched");
  write(file("tags.json"), chain.tags.slice(1));
  assert.throws(() => verify("bad"), /变量表/);
  write(file("tags.json"), chain.tags);
  fs.appendFileSync(file("design.json"), " ");
  assert.throws(() => verify("bad"), /设计记录/);
});
test("跨块采样拒绝错地址、缺行、漂移、无 STOP、旧编号、越界 Int 及错误终态", (t) => {
  const { plan } = fixture(t);
  for (const alter of [
    (c) => c.samples[0].rows.pop(),
    (c) => (c.samples[1].rows = cells(plan, { T1: 1 })),
    (c) => (c.stopped = false),
    (c) => (c.runId = "other"),
    (c) => (c.transport = "TCP"),
    (c) => (c.samples[0].time = c.samples[1].time),
    (c) => {
      for (const s of c.samples)
        s.rows[1] = s.rows[1].replace("MD400", "MD404");
    },
    (c) => {
      for (const s of c.samples) s.rows.push(s.rows[1]);
    },
  ]) {
    const c = capture(plan);
    alter(c);
    assert.throws(() => sim.verify(plan, c));
  }
  for (const patch of [
    { Left: 40000 },
    { Scan: 4 },
    { Stamp: 0 },
    { Before: 0 },
    { Clear: "TRUE" },
    { Enable: "FALSE" },
  ])
    assert.throws(() => sim.verify(plan, capture(plan, patch)));
});
test("审批绑定 7 个导出，拒绝旧实例和审批后的网络变化", (t) => {
  const { file, plan, result } = fixture(t);
  assert.throws(() => openTrial(result.folder, []));
  const files = {};
  for (const name of [
    "OB1",
    "FC36",
    "FC27",
    "read-LF_Add",
    "read-LF_ReadAfter",
    "read-LF_ReadBefore",
    "read-Demo Main",
  ]) {
    fs.writeFileSync(file(name + ".xml"), name);
    files[name + ".xml"] = sha(name);
  }
  write(file("networks.json"), {
    profile: plan.profile,
    state: "matched",
    runId: plan.runId,
    files,
  });
  const tr = openTrial(result.folder, ["old"]);
  const { nonce, planId, binding } = tr.review;
  assert.deepEqual(binding, plan.binding);
  tr.approve({ allow: true, nonce, planId });
  const o = {
    instance: "old",
    mode: "STOP",
    powered: ["old"],
    plc: null,
    family: "S7-1200",
    transport: "PLCSIM Softbus",
  };
  assert.throws(() => tr.register(o), /唯一/);
  fs.appendFileSync(file("FC36.xml"), "changed");
  assert.throws(
    () => tr.register({ ...o, instance: "new", powered: ["new"] }),
    /回读/,
  );
});
