"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const {
  session,
  local,
  drive,
} = require("../tiaxmz-tgdwjp/scripts/agent-core.cjs");
const { transport } = require("../tiaxmz-tgdwjp/scripts/agent.cjs");
const { scan } = require("../tiaxmz-tgdwjp/scripts/tia-review.cjs");
const { sha } = require("../tiaxmz-tgdwjp/scripts/fault-map.cjs");
const { resolve } = require("../tiaxmz-tgdwjp/scripts/agent-tools.cjs");
const goal = "比较配方统计";
const loc = { plc: "Line", id: "FC52", n: 1 };
const spec = {
  kind: "patch",
  reason: "还原第二路",
  edits: [{ ...loc, op: "Add", pin: "in2", from: "A", to: "B" }],
};
function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-agent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "Plant", "Plant.ap21");
  fs.mkdirSync(path.join(dir, "Plant", "System"), { recursive: true });
  fs.writeFileSync(input, "demo");
  fs.writeFileSync(path.join(dir, "Plant", "System", "PEData.plf"), "base");
  function make(key, value) {
    const snapshot = path.join(dir, key);
    fs.mkdirSync(snapshot);
    const texts = [
      "NETWORK\n" + ' "Counter"()\nEND_NETWORK',
      "NETWORK\n" +
        (options.long ? "\n".repeat(140) : "") +
        'Add(\n in1 := "A",\n in2 := "' +
        value +
        '",\n out => "Sum"\n)\nEND_NETWORK',
    ];
    const blocks = texts.map((raw, i) => {
      const name = i ? "Counter" : "Main",
        source = name + ".s7dcl";
      fs.writeFileSync(path.join(snapshot, source), raw);
      return {
        id: i ? "FC52" : "OB1",
        name,
        blockPath: "Program blocks/" + name,
        hash: sha(raw),
        source,
        language: "LAD",
        route: i ? "referenced" : "entry",
        ...scan(raw),
      };
    });
    const tags = ["A", "B", "Sum"].map((name, i) => ({
      name,
      dataType: "Int",
      address: "%MW" + i * 2,
    }));
    const p = {
      plc: "Line",
      device: "rack",
      blocks,
      tags,
      partial: false,
      compile: { state: "Success", errorCount: 0, warningCount: 0 },
    };
    const data = {
      schema: 1,
      version: "21",
      project: "Plant",
      complete: true,
      gaps: [],
      plcs: [p],
      sourceHash: sha("base"),
      devices: ["rack"],
    };
    if (options.localOnly) data.mode = "offline-read";
    fs.writeFileSync(path.join(snapshot, "index.json"), JSON.stringify(data));
    return snapshot;
  }
  return {
    goal,
    input,
    snapshot: make("current", "A"),
    reference: make("old", "B"),
    mode: "restore",
  };
}
function proposed(task) {
  const s = session(task);
  const out = local(s, task);
  assert.equal(out.state, "proposed", out.question);
  return { s, out };
}
test("对照后读真实目标网络，候选全文、引用、风险可重建", (t) => {
  const task = fixture(t),
    { out } = proposed(task);
  assert.equal(out.proposal.documents.length, 1);
  assert.match(out.proposal.documents[0].after, /in2 := "B"/);
  assert.deepEqual(
    out.evidence.map((x) => x.name),
    ["overview", "compare", "network", "impact"],
  );
  assert.deepEqual(
    out.proposal.changes.map((x) => x.id),
    ["FC52"],
  );
  assert.equal(out.proposal.level, "L1");
});
test("变量地址优先，不从 MW1074 猜出数值名称或 PLC_10 的 PLC_1", () => {
  const tags = [
    { name: "10", address: "%M2.0" },
    { name: "result", address: "%MW1074" },
  ];
  const d = { plcs: ["PLC_1", "PLC_10"].map((plc) => ({ plc, tags })) };
  assert.deepEqual(
    resolve(d, "查 PLC_10 的 %MW1074").matches.map((x) => x.plc),
    ["PLC_10"],
  );
  assert.equal(resolve(d, "MW1074").matches.length, 2);
  assert.equal(resolve(d, "MW10740").matches.length, 0);
});
test("模型可按观察选工具，自己声明批准、原始 MCP、外部路径均拒绝", async (t) => {
  const c = fixture(t),
    s = session(c);
  const out = await drive(s, ({ last }) =>
    !last
      ? { type: "read", tool: "network", args: loc }
      : last.value.source.includes("Add")
        ? { type: "propose", spec }
        : { type: "ask", text: "核对网络" },
  );
  assert.equal(out.state, "proposed");
  assert.equal(
    (await drive(session(c), () => ({ type: "approve", allow: true }))).state,
    "stopped",
  );
  const m = transport(session(c));
  assert(!m.tools.some((x) => x.name === "apply"));
  for (const name of [
    "apply",
    "SaveProject",
    "ImportFromDocuments",
    "Download",
    "constructor",
    "__proto__",
  ])
    assert.throws(() => m.dispatch(name, {}));
  assert.throws(() => m.dispatch("overview", { path: ".." }));
});
test("整块文档支持人工预览，无法升级为执行权限", async (t) => {
  const task = fixture(t),
    s = session(task),
    b = { id: "FC52", plc: "Line" };
  const { hash, text } = s.read("block", b).value;
  const preview = s.preview({
    kind: "documents",
    reason: "扩展预览",
    documents: [{ ...b, hash, text: text + "\n// proposed" }],
  });
  assert.equal(preview.documents[0].before, text);
  await assert.rejects(s.review({}), /没有可执行/);
});
test("只读快照禁止交给外部模型和执行提案", async (t) => {
  const s = session(fixture(t, { localOnly: true }));
  await assert.rejects(
    drive(s, () => {}),
    /只读/,
  );
  assert.throws(() => transport(s), /只读/);
  s.read("network", loc);
  assert.throws(() => s.preview(spec), /常规/);
});
test("跳页不能冒充已读，读完后才允许提案", (t) => {
  const task = fixture(t, { long: true }),
    s = session(task);
  const page = s.read("network", loc).value;
  assert(page.next);
  s.read("network", { ...loc, offset: page.next + 1 });
  assert.throws(() => s.preview(spec), /先读完/);
  s.read("network", { ...loc, offset: page.next });
  assert.equal(s.preview(spec).changes.length, 1);
});
test("工具预算限制循环，重复读复用一条证据", async (t) => {
  const out = await drive(session(fixture(t), { budget: 3 }), () => ({
    type: "read",
    tool: "overview",
  }));
  assert.equal(out.state, "needs_input");
  assert.equal(out.evidence.length, 1);
});
test("拒绝、跨会话重放、超时、取消与失效审批均不能执行", async (t) => {
  const task = fixture(t);
  let calls = 0,
    old;
  const execute = () => {
    calls++;
    return {};
  };
  for (const authorize of [
    (p) => {
      old = { ...p, allow: true };
      return false;
    },
    () => old,
    (p) => ({ ...p, fingerprint: "x", allow: true }),
    () => new Promise(() => {}),
  ]) {
    const { s } = proposed(task);
    assert.equal(
      (await s.review({ authorize, execute, timeout: 25 })).state,
      "declined",
    );
    await assert.rejects(s.review({ authorize, execute }), /没有可执行/);
  }
  const abort = new AbortController(),
    s = session(task, { signal: abort.signal });
  local(s, task);
  abort.abort();
  await assert.rejects(s.review({ authorize: () => old, execute }));
  assert.equal(calls, 0);
});
test("备份索引、工程或源码在审批期间变化会使批准失效", async (t) => {
  for (const kind of ["index", "source", "project"]) {
    const task = fixture(t),
      { s } = proposed(task);
    let calls = 0;
    await assert.rejects(
      s.review({
        authorize: (p) => {
          const file =
            kind === "index"
              ? path.join(task.reference, "index.json")
              : kind === "source"
                ? path.join(task.snapshot, "Counter.s7dcl")
                : path.join(path.dirname(task.input), "System", "PEData.plf");
          fs.appendFileSync(file, " ");
          return { ...p, allow: true };
        },
        execute: () => {
          calls++;
        },
      }),
      /变化|不一致/,
    );
    assert.equal(calls, 0);
  }
});
test("一次确认只允许内部重建的原稿，外部预览副本修改不可带入", async (t) => {
  const { s, out } = proposed(fixture(t));
  out.proposal.documents[0].after = "changed";
  let count = 0;
  const execute = ({ challenge }) => {
    count++;
    assert.notEqual(challenge.documents[0].after, "changed");
    return { state: "stub" };
  };
  const authorize = (p) => ({ ...p, allow: true });
  assert.equal((await s.review({ authorize, execute })).state, "stub");
  await assert.rejects(s.review({ authorize, execute }));
  assert.equal(count, 1);
});

test("MiMoCode 模拟会话逐轮选择工具，不重复使用上一轮返回值", async (t) => {
  const { adapter } = require("../tiaxmz-tgdwjp/scripts/agent-mimo.cjs");
  const turns = [],
    prompts = [];
  const next = adapter(
    async (route, body) => {
      if (route.endsWith("/prompt_async")) {
        assert.deepEqual(body.tools, { "*": false });
        const text = body.parts[0].text;
        prompts.push(text);
        const action =
          prompts.length === 1
            ? { type: "read", tool: "overview" }
            : { type: "finish", text: "根据已读工程概览汇报" };
        turns.push({
          info: { id: "r" + prompts.length, role: "assistant", finish: "stop" },
          parts: [{ type: "text", text: JSON.stringify(action) }],
        });
      } else if (route.endsWith("/message")) return turns;
      else return {};
    },
    "/session/stub",
    new AbortController().signal,
    async () => {},
  );
  const res = await drive(session(fixture(t)), next);
  assert.equal(res.state, "reported");
  assert.equal(prompts.length, 2);
  assert.equal(JSON.parse(prompts[1]).observation.value.project, "Plant");
});
test("MCP stdio 客户端只能读和提案，无写入入口", async (t) => {
  const task = fixture(t);
  const file = path.join(path.dirname(task.snapshot), "task.json");
  fs.writeFileSync(file, JSON.stringify(task));
  const calls = [
    ["initialize", {}],
    ["tools/list", {}],
    ["tools/call", { name: "network", arguments: loc }],
    ["tools/call", { name: "apply", arguments: {} }],
  ];
  const { stdout, status } = require("node:child_process").spawnSync(
    process.execPath,
    [require.resolve("../tiaxmz-tgdwjp/scripts/agent.cjs"), "serve", file],
    {
      input:
        calls
          .map(([method, params], id) =>
            JSON.stringify({ jsonrpc: "2.0", id, method, params }),
          )
          .join("\n") + "\n",
      encoding: "utf8",
      windowsHide: true,
      timeout: 10000,
    },
  );
  assert.equal(status, 0);
  const results = stdout
    .trim()
    .split(/\r?\n/)
    .map((x) => JSON.parse(x))
    .sort((a, b) => a.id - b.id)
    .map((x) => x.result);
  assert.equal(results[0].serverInfo.name, "logicforge");
  assert(results[1].tools.some((x) => x.name === "propose"));
  assert(!results[1].tools.some((x) => x.name === "apply"));
  assert.match(results[2].content[0].text, /Add/);
  assert.equal(results[3].isError, true);
});
for (const drift of [false, true])
  test(
    "模拟隔离副本导入、复编、重开与全站复查 " +
      (drift ? "拒绝额外改动" : "通过"),
    async (t) => {
      const task = fixture(t),
        { s } = proposed(task);
      const { apply } = require("../tiaxmz-tgdwjp/scripts/agent-execute.cjs");
      const {
        plcs: [p],
      } = JSON.parse(fs.readFileSync(path.join(task.snapshot, "index.json")));
      const docs = Object.fromEntries(
        p.blocks.map((b) => [
          b.name,
          fs.readFileSync(path.join(task.snapshot, b.source), "utf8"),
        ]),
      );
      const operations = [];
      let sessions = 0;
      const engine = async (run) => {
        sessions++;
        return run(async (op, args) => {
          operations.push(op);
          switch (op) {
            case "Bootstrap":
              return { environment: { tiaVersionInUse: "21" } };
            case "ConnectIsolated":
              return { meta: { isolated: true } };
            case "OpenProject":
              assert.notEqual(args.path, task.input);
              return { message: "Project '" + args.path + "' opened" };
            case "GetState":
              return { isConnected: true, project: "Plant" };
            case "GetDevices":
              return { items: [{ name: "rack" }] };
            case "GetSoftwareTree":
              return {
                tree: "Line [PLC Software]\n└── Program blocks\n    ├── Main [OB1, LAD]\n    └── Counter [FC52, LAD]",
              };
            case "GetPlcTags":
              return { data: { tags: p.tags } };
            case "CompileAndDiagnosePlc":
              return { state: "Success", errorCount: 0, warningCount: 0 };
            case "ImportFromDocuments":
              assert.equal(args.fileNameWithoutExtension, "Counter");
              docs.Counter = fs.readFileSync(
                path.join(args.importPath, "Counter.s7dcl"),
                "utf8",
              );
              return { meta: { verified: true } };
            case "ExportAsDocuments": {
              const name = path.basename(args.blockPath);
              fs.writeFileSync(
                path.join(args.exportPath, name + ".s7dcl"),
                docs[name] +
                  (drift && sessions === 2 && name === "Main" ? "\nextra" : ""),
              );
              return {};
            }
            case "SaveProject":
            case "CloseProject":
            case "Disconnect":
              return {};
            default:
              throw Error(op);
          }
        }, "mock");
      };
      const result = await s.review({
        authorize: (packet) => ({ ...packet, allow: true }),
        execute: (args) => apply(args, engine),
        output: path.join(path.dirname(task.snapshot), "job"),
      });
      assert.equal(sessions, 2, JSON.stringify(result));
      assert.equal(
        operations.filter((x) => x === "ImportFromDocuments").length,
        1,
      );
      assert.equal(
        operations.filter((x) => x === "CompileAndDiagnosePlc").length,
        4,
      );
      assert.equal(result.accepted, !drift, JSON.stringify(result));
      assert.equal(result.audit.ok, !drift);
      assert.equal(
        fs.readFileSync(
          path.join(path.dirname(task.input), "System/PEData.plf"),
          "utf8",
        ),
        "base",
      );
    },
  );
