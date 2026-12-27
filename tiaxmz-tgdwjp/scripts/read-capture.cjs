"use strict";
const fs = require("node:fs"),
  path = require("node:path");
const { withNetwork } = require("./review-engine.cjs");
async function collectCrossRefs(call, plc, data) {
  const result = (plc.crossRefs = {
    blocks: 0,
    complete: true,
    rows: [],
    unread: [],
  });
  for (const b of plc.blocks) {
    try {
      const d = await call("GetCrossReferences", {
        softwarePath: plc.device,
        objectPath: b.blockPath,
        objectKind: "Block",
        filter: "AllObjects",
      });
      if (!Array.isArray(d?.items)) throw Error("缺少引用列表");
      for (const x of d.items) {
        if (
          typeof x.sourceName !== "string" ||
          typeof x.referenceName !== "string"
        )
          throw Error("引用缺少对象名");
        result.rows.push({
          id: b.id,
          block: b.name,
          source: x.sourceName,
          target: x.referenceName,
          path: x.referencePath,
          where: x.referenceLocation,
          access: x.access,
          type: x.referenceType,
        });
      }
      if (
        d.complete !== true ||
        d.meta?.success === false ||
        d.truncation ||
        d.unreadBranches?.length
      )
        throw Error(d.truncation || d.message || "未确认完整");
      result.blocks++;
    } catch (e) {
      result.complete = false;
      result.unread.push(b.id);
      data.gaps.push(
        plc.plc +
          " " +
          b.id +
          " 交叉引用不完整 · " +
          String(e.message).slice(0, 170),
      );
    }
  }
}
function sameFile(a, b) {
  if (typeof a !== "string" || !path.isAbsolute(a)) return false;
  return fs.realpathSync.native(a) === fs.realpathSync.native(b);
}
async function collectConnections(file, adapter = withNetwork) {
  return adapter(async (call, version) => {
    const bind = await call("bind_project", { projectPath: file });
    const binding = bind?.result?.value?.binding;
    if (
      bind.success !== true ||
      binding?.state !== "verified" ||
      !sameFile(binding.projectPath, file)
    )
      throw Error("通信服务绑定的副本不符");
    const items = [],
      cursors = new Set();
    let cursor, total;
    do {
      const op = {
        operationId: "links",
        operation: "list_network_objects",
        objectKinds: ["communicationConnection"],
        pageSize: 200,
        ...(cursor ? { cursor } : {}),
      };
      const res = await call("network_read", { operations: [op] });
      const page = res?.batch?.operations?.[0],
        d = page?.result;
      if (
        res.success !== true ||
        page?.status !== "succeeded" ||
        page.omission ||
        !Array.isArray(d?.items) ||
        !Number.isSafeInteger(d.totalCount) ||
        d.returnedCount !== d.items.length ||
        d.totalCount > 20000 ||
        d.totalCount < 0
      )
        throw Error("通信端点列表不完整");
      total ??= d.totalCount;
      if (total !== d.totalCount) throw Error("通信清单发生变化");
      for (const item of d.items) {
        const e = item.evidence,
          s = item.selector;
        items.push({
          name: e?.name,
          kind: e?.typeIdentifier,
          station: e?.deviceItemPath?.at(-1),
          device: s?.deviceName,
          partner: e?.partnerEndpointName,
          id: s?.localConnectionId,
          valid: e?.connectionIsValid === true && item.selectable === true,
        });
      }
      cursor = d.nextCursor;
      if (
        cursor &&
        (typeof cursor !== "string" ||
          cursors.has(cursor) ||
          cursors.size >= 100)
      )
        throw Error("端点分页异常");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    if (total !== items.length) throw Error("通信端点数量不符");
    const check = await call("get_project_status", {});
    const state = check?.result?.value;
    if (
      check.success !== true ||
      state?.isModified !== false ||
      !sameFile(state.path, file)
    )
      throw Error("通信查询后工程状态未通过核验");
    return { version, items };
  });
}
function summary(d) {
  const x = d.plcs.map((p) => p.crossRefs);
  return {
    reader: d.engine,
    refs: x.reduce((n, y) => n + (y?.rows?.length || 0), 0),
    read: x.reduce((n, y) => n + (y?.blocks || 0), 0),
    total: d.plcs.reduce((n, p) => n + p.blocks.length, 0),
    links: d.connections?.items?.length ?? null,
    network: d.connections?.version ?? null,
  };
}
module.exports = { collectCrossRefs, collectConnections, summary };
