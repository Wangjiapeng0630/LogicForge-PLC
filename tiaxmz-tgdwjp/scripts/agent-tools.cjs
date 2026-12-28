"use strict";
// Snapshot adapter. No tool accepts an engineering path, a shell command or an MCP method.
const fs = require("node:fs"),
  path = require("node:path");
const { json, requireThat: check, summary } = require("./repair-core.cjs");
const { checkSource, verifyBlocks } = require("./desk-memory.cjs");
const { sha } = require("./fault-map.cjs");
const { query, network } = require("./tia-review.cjs");
const { analyze, stations } = require("./investigate.cjs");
const { changes } = require("./desk-index.cjs");

function load(dir, input) {
  const snapshot = fs.realpathSync.native(dir),
    file = path.join(snapshot, "index.json");
  const digest = () => sha(fs.readFileSync(file)),
    stamp = digest(),
    d = json(file);
  check(d.schema === 1 && d.complete && d.plcs.length, "需要已完成的工程快照");
  const verify = () =>
    input ? checkSource({ input, snapshot }, d) : verifyBlocks(snapshot, d);
  const raw = verify();
  const checkIndex = () =>
    check(stamp === digest(), "快照索引变化，重新开始任务");
  function guard() {
    checkIndex();
    verify();
  }
  function plc(name) {
    const list = d.plcs.filter((p) => p.plc === name);
    check(list.length === 1, "站点不存在或不唯一");
    return list[0];
  }
  function block(name, id) {
    const list = plc(name).blocks.filter((b) => b.id === id);
    check(list.length === 1, "程序块不存在或不唯一");
    return list[0];
  }
  return { snapshot, d, stamp, guard, checkIndex, raw, plc, block };
}
const page = (items, offset = 0) => ({
  total: items.length,
  items: items.slice(offset, offset + 50),
  next: offset + 50 < items.length ? offset + 50 : null,
});
function calls(p, id) {
  const targets = new Map(),
    reverse = new Map();
  for (const b of p.blocks) {
    const list = targets.get(b.name) || [];
    list.push(b.id);
    targets.set(b.name, list);
    for (const c of b.calls || []) {
      const callers = reverse.get(c.target) || [];
      callers.push({ id: b.id, n: c.n, route: b.route });
      reverse.set(c.target, callers);
    }
  }
  const visit = [id],
    seen = new Set(),
    nodes = [];
  while (visit.length && nodes.length < 80) {
    const key = visit.shift();
    if (seen.has(key)) continue;
    seen.add(key);
    const b = p.blocks.find((b) => b.id === key);
    const ambiguous = targets.get(b.name).length !== 1;
    const callers = ambiguous ? [] : reverse.get(b.name) || [];
    nodes.push({
      id: key,
      name: b.name,
      route: b.route,
      ambiguous,
      callers,
      callees: (b.calls || []).map((c) => ({
        ...c,
        ids: targets.get(c.target) || [],
      })),
    });
    for (const c of callers) if (!seen.has(c.id)) visit.push(c.id);
  }
  return {
    plc: p.plc,
    nodes,
    truncated: visit.length > 0,
    limits: "静态直接调用，未覆盖间接调用、HMI 和现场执行条件",
  };
}
function resolve(d, text, plc) {
  const q = text.toLowerCase();
  const chosen = d.plcs.filter((p) =>
    new RegExp(
      "(?<![a-z\\d_])" +
        p.plc.replace(/[.*+?^$()|[\]\\]/g, "\\$&") +
        "(?![\\da-z_])",
      "i",
    ).test(text),
  );
  const requested = text.match(/(?<![a-z\d_])PLC_\d+(?![\da-z_])/gi) || [];
  if (
    requested.some(
      (v) => !chosen.some((p) => p.plc.toLowerCase() === v.toLowerCase()),
    )
  )
    return {
      matches: [],
      question: "描述中的站点不在快照里，请核对 PLC 名称。",
    };
  const scope = plc
    ? d.plcs.filter((p) => p.plc === plc)
    : chosen.length
      ? chosen
      : d.plcs;
  if (plc && chosen.some((p) => p.plc !== plc))
    return {
      matches: [],
      question: "描述的 PLC 与选定站点不同，请确认目标站。",
    };
  const addresses =
    q.match(/(?<![a-z0-9_])%?[iqm](?:[bwd]\d+|\d+\.[0-7])(?![a-z0-9.])/g) || [];
  const matches = [];
  for (const p of scope) {
    for (const t of p.tags) {
      const name = t.name?.toLowerCase();
      const byAddress = addresses.some(
        (a) =>
          a.replace(/^%/, "") === t.address?.toLowerCase().replace(/^%/, ""),
      );
      if (
        byAddress ||
        (name &&
          (q === name ||
            (name.length >= 2 && !/^\d+$/.test(name) && q.includes(name))))
      )
        matches.push({
          plc: p.plc,
          term: t.name,
          address: t.address,
          byAddress,
        });
    }
  }
  const best = matches.filter(
    (x) =>
      x.byAddress ||
      (!addresses.length &&
        !matches.some(
          (y) =>
            y.plc === x.plc &&
            y.term.length > x.term.length &&
            y.term.includes(x.term),
        )),
  );
  if (
    addresses.length > 1 &&
    new Set(addresses.map((x) => x.replace(/^%/, ""))).size > 1
  )
    return {
      matches: best.slice(0, 20),
      question: "发现多个地址，请确认先从哪个地址追踪。",
    };
  if (!best.length && addresses.length && scope.length === 1)
    for (const term of addresses) best.push({ plc: scope[0].plc, term });
  return { matches: best.slice(0, 20), total: best.length };
}

const specs = {
  overview: ["列出设备、站点、块数、变量数和采集缺口", ""],
  blocks: ["分页列出程序块、语言、路径、调用状态与源码摘要", "plc offset?"],
  tags: ["分页查看变量定义，可按变量名或地址筛选", "plc term? offset?"],
  connections: ["查看配置的本机通信端点和伙伴，不推断运行状态", "plc offset?"],
  diagnostics: ["查看采集时的编译诊断，不触发编译", "plc"],
  search: ["按关键词或地址搜索各站标签和源码行", "term plc? offset?"],
  resolve: ["在描述中定位已知变量或地址，歧义时先追问", "term plc?"],
  lookup: ["追踪读写、运算、静态调用路径和跨站来源候选", "plc term"],
  impact: ["向上递归查调用者，列出直接调用的块", "plc id"],
  network: [
    "读取网络全文，n 从 1 开始，0 为声明，按 next 继续",
    "plc id n offset?",
  ],
  block: ["分页读完整块原文，按字符偏移 next 继续", "plc id offset?"],
  compare: ["比较指定参考快照与当前快照，from 为参考，to 为当前", "plc?"],
};
function schema([description, params], name) {
  const keys = params ? params.split(" ") : [];
  const properties = Object.fromEntries(
    keys
      .map((k) => k.replace("?", ""))
      .map((k) => [
        k,
        ["offset", "n"].includes(k)
          ? { type: "integer", minimum: 0 }
          : { type: "string", minLength: 1, maxLength: 1024 },
      ]),
  );
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required: keys.filter((k) => !k.endsWith("?")),
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
  };
}
function validate(tool, a) {
  check(
    tool && a && typeof a === "object" && !Array.isArray(a),
    "工具不可用或参数非法",
  );
  const { properties, required } = tool.inputSchema;
  check(
    required.every((k) => Object.hasOwn(a, k)),
    "缺少工具参数",
  );
  for (const [key, v] of Object.entries(a)) {
    check(Object.hasOwn(properties, key), "不支持参数 " + key);
    check(
      properties[key].type === "integer"
        ? Number.isSafeInteger(v) && v >= 0
        : typeof v === "string" && v.trim() && v.length <= 1024,
      "工具参数错误 " + key,
    );
  }
}
function open(config) {
  check(
    (config.sequence === undefined && config.timing === undefined) ||
      config.mode === "diagnose",
    "时序验证仅支持本机 diagnose",
  );
  check(
    config.mode !== "diagnose" || !config.reference,
    "只读诊断禁止加载参考工程",
  );
  const input = config.input ? fs.realpathSync.native(config.input) : undefined;
  const current = load(config.snapshot, input),
    { d, plc, block, snapshot } = current;
  const reference = config.reference ? load(config.reference) : null;
  const localOnly = [current, reference].some(
    (x) => x?.d.mode === "offline-read",
  );
  const guard = () => {
    current.guard();
    reference?.guard();
  };
  const tools = Object.entries(specs)
    .filter(([name]) => reference || name !== "compare")
    .map(([name, v]) => schema(v, name));
  let index;
  function read(name, a = {}) {
    validate(
      tools.find((t) => t.name === name),
      a,
    );
    const p = a.plc ? plc(a.plc) : null,
      b = a.id ? block(a.plc, a.id) : null;
    const off = a.offset ?? 0;
    switch (name) {
      case "overview":
        return {
          project: d.project,
          version: d.version,
          gaps: d.gaps,
          evidence: d.evidence,
          devices: d.devices,
          plcs: d.plcs.map((p) => ({
            plc: p.plc,
            device: p.device,
            tags: p.tags.length,
            partial: p.partial,
            blocks: p.blocks.length,
            read: p.blocks.filter((b) => b.source).length,
            compile: p.compile?.state || "未核验",
          })),
        };
      case "tags":
        return {
          ...page(
            p.tags.filter(
              (t) =>
                !a.term ||
                [t.name, t.address].some((v) =>
                  v?.toLowerCase().includes(a.term.toLowerCase()),
                ),
            ),
            off,
          ),
          partial: p.partial,
        };
      case "blocks":
        return page(
          p.blocks.map(
            ({ id, name, language, route, hash, blockPath, sections }) => ({
              id,
              name,
              language,
              route,
              hash,
              blockPath,
              networks: sections?.length,
            }),
          ),
          off,
        );
      case "diagnostics":
        return p.compile ? summary(p.compile) : { state: "未编译或未采集" };
      case "connections":
        return d.connections
          ? page(
              d.connections.items.filter(
                (c) => c.station === p.plc && c.device === p.device,
              ),
              off,
            )
          : { state: "通信端点未核验" };
      case "search":
        return query(snapshot, a.term, a.plc, off);
      case "resolve":
        return resolve(d, a.term, a.plc);
      case "impact":
        return calls(p, b.id);
      case "network":
        return network(snapshot, a.plc, a.id, a.n, off);
      case "block": {
        const text = current.raw.get(b.hash);
        check(
          b.source && text !== undefined && off <= text.length,
          "缺少源码或偏移超界",
        );
        return {
          plc: a.plc,
          id: b.id,
          name: b.name,
          hash: b.hash,
          text: text.slice(off, off + 6000),
          next: text.length > off + 6000 ? off + 6000 : null,
        };
      }
      case "lookup": {
        index ??= stations(snapshot, "");
        const { pages, cards, ...view } = lookup(
          snapshot,
          a.term,
          a.plc,
          index,
        );
        return {
          ...view,
          locations: cards.map(({ where, title, route }) => ({
            where,
            title,
            route,
          })),
        };
      }
      case "compare":
        return changes(reference.d, d, reference.raw, current.raw, a.plc);
      default:
        throw Error("未注册工具");
    }
  }
  guard();
  return {
    current,
    reference,
    input,
    snapshot,
    localOnly,
    tools,
    guard,
    read,
    checkIndex() {
      current.checkIndex();
      reference?.checkIndex();
    },
  };
}
function lookup(snapshot, term, plc, index) {
  return analyze(snapshot, term, plc, false, index);
}
module.exports = { open, resolve, calls, lookup };
