"use strict";
const path = require("node:path");
const { sha, batch } = require("./fault-map.cjs");
const { requireThat: check } = require("./repair-core.cjs");
const { scan } = require("./tia-review.cjs");
const planner = require("./desk-plan.cjs");
function exact(a, keys) {
  const ks = keys.split(" ");
  check(
    a &&
      typeof a === "object" &&
      !Array.isArray(a) &&
      Object.keys(a).length === ks.length &&
      ks.every((k) => Object.hasOwn(a, k)),
    "提案字段不符",
  );
}
function develop(d, station, plan, raw) {
  const ctx = planner.context(d, station);
  const diff = planner.validate(ctx, plan);
  return {
    ctx,
    diff,
    token: planner.planToken(d, ctx, plan, diff),
    docs: planner.render(ctx, plan, raw.get(ctx.ob.hash)),
  };
}
const defs = (p) =>
  JSON.stringify(
    p.tags
      .map((t) => JSON.stringify([t.table, t.name, t.address, t.dataType]))
      .sort(),
  );
// Derive only single input replacements from complete documents. Never execute diff excerpts.
function restore(a, diff) {
  const { current: c, reference: r } = a;
  check(
    r && r.d.project === c.d.project && c.d.version === r.d.version,
    "参考工程名称或版本不一致",
  );
  check(
    diff.count &&
      diff.count === diff.rows.length &&
      !diff.missing &&
      diff.rows.every((x) => x.n > 0 && x.what === "网络变化"),
    "存在未覆盖、结构或声明变化，不能自动还原",
  );
  const names = new Set(diff.rows.map((x) => x.plc));
  check(names.size === 1, "发现多站差异，请先指定一个目标站");
  const plc = diff.rows[0].plc,
    p = c.plc(plc),
    other = r.plc(plc);
  check(
    p.device === other.device &&
      !p.partial &&
      !other.partial &&
      defs(p) === defs(other),
    "站点或标签定义不一致",
  );
  check(
    other.compile?.state === "Success" &&
      other.compile.errorCount === 0 &&
      other.compile.warningCount === 0,
    "参考站编译基线未核实",
  );
  const edits = [];
  for (const id of new Set(diff.rows.map((x) => x.id))) {
    const b = c.block(plc, id),
      ref = r.block(plc, id);
    const text = c.raw.get(b.hash),
      lines = text.split(/\r?\n/),
      target = r.raw.get(ref.hash).split(/\r?\n/);
    check(lines.length === target.length, "源码行数变化，需人工规划");
    const sections = scan(text).sections;
    let n = 0,
      op = "";
    const pin =
      /^\s*(in[1-4]?)\s*:=\s*(?:"([^"]+)"|(-?\d+(?:\.\d+)?))\s*,?\s*$/;
    for (let i = 0; i < lines.length; i++) {
      if (sections[n]?.line === i + 1) {
        n++;
        op = "";
      }
      const call = lines[i].trim().match(/^(\w+)\($/);
      if (call) op = call[1];
      if (lines[i] === target[i]) continue;
      const from = lines[i].match(pin),
        to = target[i].match(pin);
      check(
        from && to && from[1] === to[1] && op && n,
        "存在非输入参数变更，不能自动还原",
      );
      edits.push({
        plc,
        id,
        n,
        op,
        pin: from[1],
        from: from[2] ?? from[3],
        to: to[2] ?? to[3],
      });
    }
  }
  return {
    kind: "patch",
    edits,
    reason: "按指定参考快照逐行还原输入。需确认参考版仍符合工艺要求。",
  };
}
function prepare(a, spec, seen) {
  const { current: c, snapshot, input } = a,
    d = c.d;
  const documents = [],
    risks = [
      "离线差异不能确认现场行为。复核执行条件、扫描顺序、外部写入和数值边界。",
    ];
  const original = (plc, id) => {
    const b = c.block(plc, id),
      text = c.raw.get(b.hash);
    check(b.source && text !== undefined, "无法核对原始块");
    return {
      plc,
      id,
      name: b.name,
      language: b.language,
      hash: b.hash,
      before: text,
    };
  };
  check(
    typeof spec?.reason === "string" &&
      spec.reason.trim() &&
      spec.reason.length <= 3000,
    "需要简要说明依据",
  );
  let changes = [],
    token,
    development;
  if (spec.kind === "documents") {
    exact(spec, "kind reason documents");
    check(
      Array.isArray(spec.documents) &&
        spec.documents.length &&
        spec.documents.length <= 24,
      "请提供 1 至 24 个完整候选块",
    );
    const used = new Set();
    for (const x of spec.documents) {
      exact(x, "plc id hash text");
      const old = original(x.plc, x.id),
        key = JSON.stringify([x.plc, x.id]);
      check(
        seen(x.plc, x.id) &&
          !used.has(key) &&
          x.hash === old.hash &&
          typeof x.text === "string" &&
          x.text.trim() &&
          x.text !== old.before &&
          x.text.length <= 1000000,
        "请先读完整块，核对摘要并去掉重复或空改动",
      );
      used.add(key);
      documents.push({ ...old, after: x.text });
    }
    risks.push("通用文档仅供人工评审，未检查语法和控制语义，不可导入。");
  } else {
    check(!a.localOnly && input, "需要可核验的常规工程和编译快照");
    if (spec.kind === "patch") {
      exact(spec, "kind reason edits");
      check(
        Array.isArray(spec.edits) && spec.edits.length <= 12,
        "修改数量无效",
      );
      for (const e of spec.edits) {
        exact(e, "plc id n op pin from to");
        check(seen(e.plc, e.id, e.n), "必须先读完每个目标网络");
      }
      const plan = batch({ input, snapshot }, spec.edits);
      check(
        plan.p.compile?.state === "Success" && plan.p.partial === false,
        "修改需要已核实的编译和标签基线",
      );
      token = plan.token;
      changes = plan.changes;
      for (const { b, text } of plan.blocks) {
        check(
          !/[\x00-\x1f]/.test(b.name) && !/^\.+$/.test(b.name),
          "块名称异常",
        );
        documents.push({ ...original(plan.p.plc, b.id), after: text });
      }
    } else {
      check(spec.kind === "develop", "未支持的提案类型");
      exact(spec, "kind reason plc plan");
      check(seen(spec.plc, "OB1"), "必须先读完 OB1");
      const dev = develop(d, spec.plc, spec.plan, c.raw);
      token = dev.token;
      development = { device: dev.ctx.p.device, diff: dev.diff };
      for (const doc of dev.docs) {
        const old =
          doc.type === "OB"
            ? original(spec.plc, "OB1")
            : { plc: spec.plc, name: doc.name, type: doc.type, before: null };
        documents.push({ ...old, after: doc.text });
      }
      risks.push("增加 OB1 无条件调用，需验证运行周期及新 DB 数据。");
    }
  }
  for (const doc of documents) doc.afterHash = sha(doc.after);
  if (spec.kind !== "patch")
    changes = documents.map((doc) => ({
      plc: doc.plc,
      id: doc.id,
      name: doc.name,
      type: doc.type || doc.language,
      action:
        doc.before === null
          ? "新增"
          : spec.kind === "develop"
            ? "追加调用"
            : "仅文档预览",
      before: doc.hash,
      after: doc.afterHash,
    }));
  const candidate = {
    kind: spec.kind,
    reason: spec.reason,
    changes,
    documents,
    risks,
    token,
    development,
    rollback: "丢弃独立副本，保留当前基线。禁止下载到 PLC。",
  };
  if (a.reference && spec.kind === "patch") {
    for (const doc of documents)
      check(
        a.reference.block(doc.plc, doc.id).hash === doc.afterHash,
        "候选稿未与参考块逐字一致，拒绝部分还原",
      );
  }
  return candidate;
}
module.exports = { prepare, restore, develop };
