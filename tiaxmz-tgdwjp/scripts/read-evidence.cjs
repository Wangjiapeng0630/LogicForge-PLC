"use strict";
const norm = (v) =>
  String(v ?? "")
    .replace(/"/g, "")
    .trim()
    .replace(/^%/, "")
    .toLowerCase();
const id = (v) =>
  String(v ?? "")
    .trim()
    .toUpperCase()
    .replace(/^W#16#/, "")
    .replace(/^0+(?=[A-F0-9])/, "");
const routes = {
  entry: "OB 入口",
  referenced: "OB 静态可达",
  unconfirmed: "未确认 OB 路径",
  data: "数据块",
  unread: "未读取",
};
const route = (b) => routes[b?.route] || "未确认 OB 路径";
function endpoint(s, t) {
  const key = id(t.connection);
  if (!/^W#16#[A-F0-9]+$/i.test(t.connection) || !key) return;
  const list = (s.connections || []).filter(
    (c) =>
      c.kind === "S7Connection" &&
      c.station === s.plc &&
      c.device === s.device &&
      id(c.id) === key,
  );
  if (list.length === 1 && list[0].valid && list[0].partner) return list[0];
}
const width = (a) => ({ B: 8, W: 16, D: 32 })[a[2]] || 1;
// Only a single, aligned, direct M/I/Q operand. Do not infer a peer by address alone.
function pointer(raw) {
  const m = String(raw).match(
    /^P#([MIQ])(\d+)\.([0-7])\s+(BOOL|BYTE|CHAR|WORD|INT|DWORD|DINT|REAL)\s+1$/i,
  );
  if (!m) return;
  const [, area, byte, bit, t] = m,
    kind = t.toUpperCase();
  if (kind !== "BOOL" && bit !== "0") return;
  const w = {
    BYTE: "B",
    CHAR: "B",
    WORD: "W",
    INT: "W",
    DWORD: "D",
    DINT: "D",
    REAL: "D",
  }[kind];
  return "%" + area.toUpperCase() + (w ? w + byte : byte + "." + bit);
}
function incoming(s, all, tags, query) {
  const links = [],
    lines = [],
    actions = [];
  for (const origin of all)
    for (const tr of origin.transfers) {
      const put = tr.op === "PUT",
        peer = endpoint(origin, tr);
      if (
        !["PUT", "GET"].includes(tr.op) ||
        !peer ||
        (put ? peer.partner !== s.plc : origin !== s)
      )
        continue;
      const dst = pointer(put ? tr.remote : tr.local),
        src = pointer(put ? tr.local : tr.remote);
      if (
        !dst ||
        !src ||
        width(dst) !== width(src) ||
        (!tags.some((t) => norm(t.address) === norm(dst)) &&
          norm(query) !== norm(dst))
      )
        continue;
      const from = put ? origin.plc : peer.partner;
      const senders = all.filter((x) => x.plc === from);
      if (
        senders.length !== 1 ||
        all.filter((x) => x.plc === s.plc).length !== 1
      )
        continue;
      const sender = senders[0];
      const labels = sender.tags.filter((t) => norm(t.address) === norm(src));
      const label = labels.length === 1 ? labels[0].name : "";
      const call = origin.blocks.find((b) => b.id === tr.id);
      links.push({
        plc: origin.plc,
        id: tr.id,
        n: tr.n,
        slot: tr.slot,
        op: tr.op,
        connection: tr.connection,
        from,
        src,
        label,
        to: s.plc,
        dst,
        route: route(call),
      });
      lines.push(
        origin.plc +
          " " +
          tr.id +
          " N" +
          tr.n +
          " · " +
          tr.op +
          " · " +
          tr.connection +
          " · " +
          route(call) +
          "\n" +
          from +
          " " +
          src +
          " " +
          label +
          " → " +
          s.plc +
          " " +
          dst +
          "  /  " +
          peer.name,
      );
      actions.push([origin.plc, tr.id + " N" + tr.n], [from, label || src]);
    }
  return { lines, actions, links };
}

function lookup(s, all, q) {
  const key = norm(q);
  const tags = s.tags.filter(
    (t) => norm(t.address) === key || norm(t.name) === key,
  );
  const names = new Set([key, ...tags.map((t) => norm(t.name))]);
  const result =
      tags.length > 1 && !tags.some((t) => norm(t.address) === key)
        ? { lines: [], actions: [] }
        : incoming(s, all, tags, q),
    rows = new Map();
  for (const x of s.crossRefs.rows) {
    if (
      !names.has(norm(x.source)) &&
      !names.has(norm(x.target)) &&
      norm(x.id) !== key.replace(/\s/g, "") &&
      norm(x.block) !== key
    )
      continue;
    const owner =
      x.type === "UsedBy"
        ? x.path?.startsWith(s.plc + "\\")
          ? s.blocks.find((b) => b.name === x.target)
          : null
        : s.blocks.find((b) => b.id === x.id);
    const site = owner ? owner.id + " · " + route(owner) : "外部或未定位";
    const access =
      { Read: "读", Write: "写", ReadWrite: "读写", Call: "调用" }[x.access] ||
      "关联";
    const line =
      s.plc +
      " " +
      site +
      " · " +
      access +
      " · " +
      x.source +
      " / " +
      x.target +
      "\n" +
      (x.where || x.path || "");
    rows.set(line, (rows.get(line) || 0) + 1);
  }
  const nativeRows = Array.from(
    rows,
    ([line, n]) => line + (n > 1 ? "  ×" + n : ""),
  );
  return { ...result, nativeRows };
}
module.exports = { lookup, route, endpoint, pointer };
