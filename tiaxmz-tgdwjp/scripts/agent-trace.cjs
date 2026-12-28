"use strict";
const { requireThat: check } = require("./repair-core.cjs");

// Trace and diagnose traverse the same graph. Keep observations connected to the
// lookup, caller graph and every network page, including inter-station transfers.
function collect(s, root, traces = []) {
  const queue = [root],
    visited = new Set(),
    blocks = new Map(),
    pages = new Map();
  function observe(x, seq) {
    const { plc, id, n } = x;
    const key = JSON.stringify([plc, id, n]),
      block = JSON.stringify([plc, id]);
    if (!blocks.has(block)) blocks.set(block, s.read("impact", { plc, id }));
    if (!pages.has(key)) {
      const refs = [],
        lines = new Map();
      let offset = 0;
      do {
        const page = s.read("network", { plc, id, n, offset });
        refs.push(page.seq);
        for (const row of page.value.source.split("\n")) {
          const pos = row.indexOf(" ");
          lines.set(Number(row.slice(0, pos)), row.slice(pos + 1));
        }
        offset = page.value.next;
      } while (offset !== null);
      pages.set(key, { refs, lines });
    }
    const { refs, lines } = pages.get(key);
    const op = x.operation;
    if (op) {
      check(
        lines.get(op.first)?.replace(/\s/g, "") === op.operator + "(" &&
          lines.get(op.output)?.includes("=>"),
        "网络原文与写入索引不一致",
      );
    }
    const impact = blocks.get(block);
    return {
      ...x,
      evidence: [seq, impact.seq, ...refs],
      ambiguous: impact.value.nodes[0]?.ambiguous,
    };
  }
  while (queue.length) {
    const { plc, term } = queue.shift(),
      id = JSON.stringify([plc, term]);
    if (visited.has(id)) continue;
    visited.add(id);
    const { seq, value: v } = s.read("lookup", { plc, term });
    const { origins, notes, nativeRows, rows, omitted } = v;
    const links = v.links.map((x) => observe(x, seq));
    const edges = v.edges.map((x) => observe(x, seq));
    traces.push({
      plc,
      term,
      origins,
      notes,
      nativeRows,
      rows,
      omitted,
      links,
      edges,
    });
    for (const x of links) queue.push({ plc: x.from, term: x.label || x.src });
    for (const x of edges) {
      if (x.depth !== 0) continue;
      for (const input of x.inputs)
        if (!edges.some((y) => y.depth > 0 && y.symbol === input))
          queue.push({ plc, term: input });
    }
  }
  return { traces, impact: [...blocks.values()].map((b) => b.value) };
}
module.exports = { collect };
