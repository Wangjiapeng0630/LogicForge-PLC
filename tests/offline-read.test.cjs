"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { assemble } = require("../tiaxmz-tgdwjp/scripts/review-engine.cjs");
const {
  collectConnections,
} = require("../tiaxmz-tgdwjp/scripts/read-capture.cjs");
const {
  lookup,
  pointer,
} = require("../tiaxmz-tgdwjp/scripts/read-evidence.cjs");

test("按字符偏移合并分页，拒绝跨句柄、跳页、缺尾和过量", async () => {
  const header = {
    message: '{"值":',
    meta: {
      exportId: "export",
      offset: 0,
      nextOffset: 5,
      totalLength: 7,
      truncated: true,
    },
  };
  const reply = async ({ exportId, offset }) => ({
    message: "1}",
    meta: { exportId, offset, totalLength: 7, eof: true },
  });
  assert.deepEqual(await assemble(header, reply), { 值: 1 });
  for (const change of [
    { offset: 6 },
    { totalLength: 8 },
    { exportId: "another" },
    { eof: false },
  ])
    await assert.rejects(
      assemble(header, async (p) => {
        let page = await reply(p);
        Object.assign(page.meta, change);
        return page;
      }),
      /分页/,
    );
  await assert.rejects(
    assemble(
      { ...header, meta: { ...header.meta, totalLength: 9000000 } },
      reply,
    ),
    /超限/,
  );
});

test("通信适配器需绑定同一文件，核对分页和读取后的工程状态", async () => {
  const stub =
    ({ file = __filename, modified = false, total = 2, cursor = false } = {}) =>
    (run) =>
      run(async (name, args) => {
        if (name === "bind_project")
          return {
            success: true,
            result: {
              value: { binding: { state: "verified", projectPath: file } },
            },
          };
        if (name === "get_project_status")
          return {
            success: true,
            result: { value: { isModified: modified, path: file } },
          };
        assert.equal(name, "network_read");
        const op = args.operations[0];
        assert.equal(op.operation, "list_network_objects");
        return {
          success: true,
          batch: {
            operations: [
              {
                status: "succeeded",
                result: {
                  items: [
                    { selector: {}, evidence: { name: op.cursor || "first" } },
                  ],
                  totalCount: total,
                  returnedCount: 1,
                  nextCursor: cursor || !op.cursor ? "next" : null,
                },
              },
            ],
          },
        };
      }, "4.8.0");
  assert.deepEqual(
    (await collectConnections(__filename, stub())).items.map((x) => x.name),
    ["first", "next"],
  );
  for (const opt of [
    { file: __dirname },
    { modified: true },
    { total: 3 },
    { cursor: true },
  ])
    await assert.rejects(
      collectConnections(__filename, stub(opt)),
      /副本|状态|数量|分页/,
    );
});

function pair() {
  const station = (plc) => ({
    plc,
    device: "rack" + plc,
    blocks: [],
    tags: [],
    transfers: [],
    connections: [],
    crossRefs: { complete: true, rows: [] },
  });
  const a = station("A"),
    b = station("B");
  a.blocks = [{ id: "FC1", name: "Batch", route: "unconfirmed" }];
  a.tags = [{ name: "Sum", address: "%MW6" }];
  b.tags = [{ name: "Count", address: "%MW4" }];
  a.transfers = [
    {
      id: "FC1",
      n: 2,
      op: "PUT",
      connection: "W#16#0101",
      local: "P#M6.0 INT 1",
      remote: "P#M4.0 INT 1",
    },
  ];
  a.connections = [
    {
      kind: "S7Connection",
      device: "rackA",
      station: "A",
      id: "101",
      valid: true,
      partner: "B",
      name: "L1",
    },
  ];
  return [a, b];
}
test("按本机连接 ID 追踪 PUT 与 GET，保留未确认 OB 标记", () => {
  const [a, b] = pair();
  const p = lookup(b, [a, b], "Count");
  assert.match(p.lines[0], /未确认 OB 路径/);
  assert.match(p.lines[0], /A %MW6 Sum → B %MW4/);
  assert.deepEqual(p.actions, [
    ["A", "FC1 N2"],
    ["A", "Sum"],
  ]);
  a.transfers[0].op = "GET";
  assert.match(lookup(a, [a, b], "MW6").lines[0], /B %MW4 Count → A %MW6/);
  assert.deepEqual(lookup(b, [a, b], "Count").lines, []);
});
test("不按同名、同地址猜伙伴，拒绝歧义连接、跨宽度与间接指针", () => {
  for (const edit of [
    (a) => a.connections.push({ ...a.connections[0] }),
    (a) => (a.connections[0].device = "rackB"),
    (a) => (a.connections[0].valid = false),
    (a) => (a.transfers[0].connection = "id"),
    (a) => (a.transfers[0].remote = "P#M4.0 INT 2"),
    (a) => (a.transfers[0].local = "P#M6.0 DINT 1"),
  ]) {
    const [a, b] = pair();
    edit(a);
    assert.deepEqual(lookup(b, [a, b], "MW4").lines, []);
  }
  assert.equal(pointer("P#DB1.DBX4.0 INT 1"), undefined);
  assert.equal(pointer("P#M0.1 INT 1"), undefined);
  assert.equal(pointer("P#I0.3 BOOL 1"), "%I0.3");
});
test("DB 成员关联不推断为写入，重复引用合并计数", () => {
  const [a, b] = pair();
  const row = {
    id: "DB1",
    source: '"Inputs".Run',
    target: "Screen",
    type: "UsedBy",
    access: "Undefined",
    where: "Event",
  };
  a.crossRefs.rows.push(row, row);
  const matches = lookup(a, [a, b], "Inputs.Run").nativeRows;
  assert.equal(matches.length, 1);
  assert.match(matches[0], /关联.*\nEvent  ×2/);
  assert.doesNotMatch(matches[0], /写/);
});
