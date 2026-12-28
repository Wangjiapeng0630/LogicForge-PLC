"use strict";
const { formula, calculate } = require("./agent-math.cjs");
const { requireThat: check } = require("./repair-core.cjs");

// Single-instruction counterfactuals, never plans or writable documents.
// Observations are direct operands and the result immediately after this writer.
function validateProbes(probes) {
  check(
    probes &&
      ["synthetic", "recorded"].includes(probes.source) &&
      Array.isArray(probes.rows) &&
      probes.rows.length >= 1 &&
      probes.rows.length <= 32,
    "需注明样本来源并提供 1–32 组指令样本",
  );
  for (const r of probes.rows) {
    check(
      r &&
        r.inputs &&
        typeof r.inputs === "object" &&
        !Array.isArray(r.inputs) &&
        Object.keys(r.inputs).length <= 12 &&
        Object.keys(r.inputs).every((k) => k.trim() && k.length <= 128),
      "每组需提供至多 12 个直接输入",
    );
    check(
      [...Object.values(r.inputs), r.observed, r.expected].every(
        (v) => Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER,
      ),
      "输入、指令观测和业务期望必须是有效数字",
    );
  }
}
// Try small perturbations on a copy of the supplied numbers. The suggested
// experiment is a paper calculation only, never an online forcing request.
function perturbations(key, x, upstream) {
  const writers = upstream.filter((e) => e.symbol === key);
  if (writers.length === 1) {
    const op = writers[0].operation;
    if (/^move$/i.test(op.operator) && !op.pins[0].symbol) return [];
    try {
      const t = formula(op);
      const step = t.sign === "*" && (t.left.number || t.right.number);
      if (step && Number.isInteger(x / step))
        return [x + step, x - step].filter((v) => v >= 0);
    } catch {
      return [];
    }
  }
  return [x * 2, x + 1, x / 2];
}
function distinguish(candidates, hypotheses, rows, upstream) {
  const live = candidates.filter((_, i) => hypotheses[i].status !== "excluded");
  if (!live.length) return;
  const original = rows.at(-1).inputs;
  const keys = [...new Set(live.flatMap((x) => x.needed))];
  const missing = keys.filter((k) => !Object.hasOwn(original, k));
  if (missing.length) return { missing };
  let best;
  for (const key of keys) {
    for (const next of perturbations(key, original[key], upstream)) {
      if (
        next === original[key] ||
        !Number.isFinite(next) ||
        Math.abs(next) > Number.MAX_SAFE_INTEGER
      )
        continue;
      const inputs = { ...original, [key]: next };
      let predictions;
      try {
        predictions = live.map((h) => ({
          description: h.description,
          value: calculate(h.variant, (k) => inputs[k]),
        }));
      } catch {
        continue;
      }
      const sorted = predictions.map((x) => x.value).sort((a, b) => a - b);
      const distinct = sorted.filter(
        (v, i) => !i || v - sorted[i - 1] > 2e-6,
      ).length;
      if (!best || distinct > best.distinct)
        best = { inputs, key, predictions, distinct };
    }
  }
  return best && (best.distinct > 1 || live.length === 1) ? best : undefined;
}
// Check byte ranges only for the simple, absolute addresses represented in a tag table.
function range(address) {
  const m = address
    ?.trim()
    .toUpperCase()
    .match(/^%?([IQM])([BWD])?(\d+)(?:\.([0-7]))?$/);
  if (!m || !!m[2] === (m[4] !== undefined)) return;
  const start = Number(m[3]) * 8 + Number(m[4] || 0);
  const end = start + ({ B: 8, W: 16, D: 32 }[m[2]] || 1);
  if (Number.isSafeInteger(end)) return { area: m[1], start, end };
}
function separate(tag, others) {
  const r = range(tag?.address);
  return (
    r &&
    others.every((t) => {
      const x = range(t?.address);
      return x && (x.area !== r.area || x.end <= r.start || r.end <= x.start);
    })
  );
}
function infer(s, trace, probes, blocked) {
  const { plc, edges, term } = trace;
  const rows = probes?.rows || [];
  const unresolved = (question) => ({ status: "unresolved", question });
  const direct = edges.filter((e) => !e.depth);
  const mains = direct.filter(
    (e) => e.operation && !/^move$/i.test(e.operator),
  );
  if (
    blocked ||
    mains.length !== 1 ||
    direct.some(
      (e) =>
        e.ambiguous ||
        e.route.startsWith("未确认") ||
        (!mains.includes(e) &&
          !(
            e.operation &&
            /^move$/i.test(e.operator) &&
            /^[+-]?\d+(\.\d+)?$/.test(e.operation.pins[0].value)
          )),
    )
  )
    return probes
      ? unresolved("写入路径不唯一、未覆盖或涉及跨站，需先核实具体写入位置。")
      : undefined;
  const e = mains[0],
    op = e.operation;
  let tree;
  try {
    tree = formula(op);
  } catch {
    return probes ? unresolved("该指令超出可验证的算式范围。") : undefined;
  }
  if (!tree.sign || op.pins.length > 6)
    return probes ? unresolved("需要可解析的简单四则运算。") : undefined;
  const inputs = [...new Set(op.pins.map((p) => p.symbol).filter(Boolean))];
  if (!inputs.length || inputs.includes(e.symbol))
    return probes
      ? unresolved("没有可独立观测的输入或存在自引用。")
      : undefined;
  const facts = {
    plc,
    id: e.id,
    n: e.n,
    first: op.first,
    output: op.output,
    route: e.route,
    symbol: e.symbol,
    inputs,
    evidence: [...e.evidence],
    source: probes?.source ?? "none",
    otherWrites: direct
      .filter((x) => x !== e)
      .map((x) => ({ id: x.id, n: x.n, line: x.line, evidence: x.evidence })),
    scope: "仅检验该算式写入瞬间，其他写入、执行条件、类型转换及显示链路另查。",
  };
  const candidates = [];
  const symbols = (t) =>
    t.sign
      ? [...symbols(t.left), ...symbols(t.right)]
      : t.symbol
        ? [t.symbol]
        : [];
  const add = (kind, description, variant) =>
    candidates.push({
      kind,
      description,
      variant,
      needed: [...new Set(symbols(variant))],
    });
  add("unchanged", "现有算式符合期望", tree);
  // Test one difference at a time. Do not fit constants from expected answers.
  for (const sign of ["+", "-", "*", "/"])
    if (sign !== tree.sign)
      add("operator", "最外层运算 " + tree.sign + " → " + sign, {
        ...tree,
        sign,
      });
  function variant(changes) {
    return formula({ ...op, pins: op.pins.map((p, i) => changes.get(i) || p) });
  }
  const ordered = (t) =>
    t.sign &&
    (t.sign === "-" || t.sign === "/" || ordered(t.left) || ordered(t.right));
  for (const [i, p] of op.pins.entries()) {
    if (!p.symbol) {
      if (Number(p.value) !== 0)
        for (const ratio of [0.01, 0.1, 10, 100]) {
          const value = String(Number(p.value) * ratio);
          if (
            !/^[+-]?\d+(\.\d+)?$/.test(value) ||
            !Number.isFinite(Number(value))
          )
            continue;
          add(
            "scale",
            p.pin + " 常量 " + p.value + " → " + value,
            variant(new Map([[i, { ...p, value }]])),
          );
        }
    } else if (ordered(tree)) {
      for (let j = i + 1; j < op.pins.length; j++) {
        const q = op.pins[j];
        if (q.symbol && q.symbol !== p.symbol)
          add(
            "swap",
            p.pin + " 与 " + q.pin + " 的输入互换",
            variant(
              new Map([
                [i, { ...q, pin: p.pin }],
                [j, { ...p, pin: q.pin }],
              ]),
            ),
          );
      }
    }
  }
  // A replacement must be a distinct same-type tag in the same PLC and occur
  // as an operand in the same block. The reference project is never queried.
  const supplied = [
    ...new Set(rows.flatMap((r) => Object.keys(r.inputs))),
  ].filter((x) => !inputs.includes(x));
  if (supplied.includes(e.symbol) || supplied.includes(term))
    return unresolved("输出不能作为额外输入。");
  if (supplied.length > 6)
    return unresolved("额外候选过多，请保留不超过 6 个同站备选量。");
  const ignored = [],
    peers = new Set();
  const upstream = edges.filter(
    (x) =>
      x.depth === 1 &&
      x.id === e.id &&
      x.n < e.n &&
      inputs.includes(x.symbol) &&
      x.operation,
  );
  if (supplied.length || upstream.length) {
    let offset = 0,
      body = "";
    do {
      const page = s.read("block", { plc, id: e.id, offset });
      facts.evidence.push(page.seq);
      body += page.value.text;
      offset = page.value.next;
    } while (offset !== null);
    const refs = require("./fault-map.cjs").references(body);
    // Same-network outputs of the same upstream instruction class are plausible
    // wiring alternatives. Never infer equivalence from names alone.
    for (const r of refs)
      if (
        r.mode === "write" &&
        !inputs.includes(r.symbol) &&
        r.symbol !== e.symbol &&
        upstream.some((x) => x.n === r.n && x.operator === r.op)
      )
        peers.add(r.symbol);
    if (peers.size > 6) return unresolved("同网络备选量过多，请缩小诊断范围。");
    const extras = [...new Set([...supplied, ...peers])];
    const tags = new Map();
    for (const name of [e.symbol, ...inputs, ...extras]) {
      const page = s.read("tags", { plc, term: name });
      facts.evidence.push(page.seq);
      const hits = page.value.items.filter((t) => t.name === name);
      if (!page.value.partial && page.value.next === null && hits.length === 1)
        tags.set(name, hits[0]);
    }
    const used = new Set(
      refs
        .filter((t) => t.mode === "read" || t.mode === "write")
        .map((t) => t.symbol),
    );
    for (const name of extras) {
      const alt = tags.get(name);
      const isolated = separate(
        alt,
        [e.symbol, ...inputs, ...extras.filter((n) => n !== name)].map((k) =>
          tags.get(k),
        ),
      );
      let added = false;
      for (const [i, p] of op.pins.entries()) {
        const src = tags.get(p.symbol);
        if (
          !isolated ||
          !used.has(name) ||
          !src?.dataType ||
          !src.address ||
          !alt?.address ||
          src.dataType !== alt.dataType ||
          src.address === alt.address
        )
          continue;
        add(
          "binding",
          p.pin + " 的 " + p.symbol + " → " + name,
          variant(
            new Map([[i, { ...p, symbol: name, value: '"' + name + '"' }]]),
          ),
        );
        added = true;
      }
      if (!added && supplied.includes(name)) ignored.push(name);
    }
  }
  const alternativesNeeded = [...new Set(candidates.flatMap((h) => h.needed))];
  const report = {
    ...facts,
    inputs: alternativesNeeded,
    ignored,
    rows,
    tolerance: 1e-6,
  };
  if (!rows.length)
    return {
      ...report,
      status: "untested",
      hypotheses: candidates.map(({ kind, description }) => ({
        kind,
        description,
      })),
      question:
        "请提供写入时的 " +
        alternativesNeeded.join("、") +
        "，以及指令结果和业务期望。可附同块同类型备选输入。",
    };
  const evaluate = (t, r) => {
    try {
      return {
        value: calculate(t, (key) => {
          check(Object.hasOwn(r.inputs, key), "缺少 " + key);
          return r.inputs[key];
        }),
      };
    } catch (err) {
      return { unknown: err.message };
    }
  };
  const near = (a, b) =>
    Number.isFinite(a) &&
    Number.isFinite(b) &&
    Math.abs(a - b) <= report.tolerance;
  const baseline = rows.map((row, i) => {
    const predicted = evaluate(tree, row);
    return {
      row: i + 1,
      ...predicted,
      observed: row.observed,
      consistent: near(predicted.value, row.observed),
    };
  });
  report.baseline = baseline;
  if (baseline.some((x) => !x.consistent))
    return {
      ...report,
      status: "conflict",
      question:
        "原算式无法复现全部观测，暂停归因。检查取样时刻、输入、零分母和其他写入。",
    };
  const hypotheses = candidates.map(
    ({ kind, description, variant, needed }) => {
      const tests = rows.map((r, i) => {
        const prediction = evaluate(variant, r);
        return {
          row: i + 1,
          ...prediction,
          expected: r.expected,
          match: prediction.unknown ? null : near(prediction.value, r.expected),
        };
      });
      const counterexample = tests.find((t) => t.match === false);
      const distinct = new Set(
        rows.map((r) => JSON.stringify(needed.map((k) => r.inputs[k]))),
      ).size;
      const status = counterexample
        ? "excluded"
        : tests.some((t) => t.match === null)
          ? "unknown"
          : distinct < 2
            ? "insufficient"
            : "consistent";
      return { kind, description, status, distinct, tests, counterexample };
    },
  );
  report.hypotheses = hypotheses;
  const ok = hypotheses.filter((x) => x.status === "consistent");
  const pending = hypotheses.filter((x) =>
    ["unknown", "insufficient"].includes(x.status),
  );
  const current = hypotheses[0];
  if (current.status === "consistent")
    return {
      ...report,
      status: "no_mismatch",
      question:
        "现有算式符合已给期望。请提供异常时刻的数据，不据此判定工程正常。",
    };
  if (
    !pending.length &&
    ok.length === 1 &&
    !ignored.length &&
    current.status === "excluded"
  )
    return { ...report, status: "supported", candidate: ok[0].description };
  const alternatives = ok.concat(pending);
  if (!ignored.length)
    report.nextTest = distinguish(candidates, hypotheses, rows, upstream);
  return {
    ...report,
    status: "unresolved",
    question: ignored.length
      ? "备选量未经同块同类型验证，请核对 " + ignored.join("、")
      : !alternatives.length
        ? "现有单项假设均被反例排除。请核对需求、量纲及组合故障。"
        : report.nextTest?.missing
          ? "需要补测同块候选量 " + report.nextTest.missing.join("、")
          : pending.some((h) => h.status === "unknown")
            ? "存在不可计算的候选。请补齐输入，并核实分母和有效范围。"
            : "还不能区分候选。请提供另一组独立输入，逐个改变操作数，避免相等或固定比例。",
  };
}
module.exports = { infer, validateProbes };
