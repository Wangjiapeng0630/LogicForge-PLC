"use strict";
const { build, replay, validate } = require("./agent-scan.cjs");
const same = (x, y) => Math.abs(x - y) <= 1e-6;
function location({ plc, id, n, line, evidence }) {
  return { plc, id, n, line, evidence };
}
function controls(g) {
  if (g.contact) return [{ line: g.line, name: g.contact, negated: g.negated }];
  if (g.edge) return [{ line: g.line, name: g.edge, rising: g.rising }];
  if (g.timer) return [{ timer: g.timer }];
  return (g.and || g.or || []).flatMap(controls);
}
function testTiming(s, trace, sequence, blocked) {
  const unknown = (question) => ({ status: "unresolved", question });
  if (blocked)
    return unknown("追踪有缺口或跨站来源，请先确认本地写入和通信时刻。");
  let m;
  try {
    m = build(s, trace);
  } catch (e) {
    return unknown(e.message);
  }
  const alternatives = [
    { kind: "unchanged", description: "现有执行顺序及触发条件符合期望" },
  ];
  for (const e of m.edges) {
    const reset = m.resetEdges.has(e.memory);
    alternatives.push({
      ...location(e),
      kind: reset ? "reset-edge" : "edge",
      flip: e.memory,
      signal: e.edge,
      description:
        (reset ? "定时器复位沿" : "触发沿") +
        "可能相反 · " +
        e.edge +
        " " +
        (e.rising ? "上升沿 → 下降沿" : "下降沿 → 上升沿"),
    });
  }
  for (const writer of m.writers.slice(1)) {
    const gates = controls(writer.gate);
    const detail = gates
      .map(
        (g) =>
          g.timer || "L" + g.line + " " + (g.negated ? "取反 " : "") + g.name,
      )
      .join("、");
    alternatives.push({
      ...location(writer),
      kind: "overwrite",
      mask: writer,
      gates,
      description:
        writer.id +
        " N" +
        writer.n +
        " 同一扫描后写覆盖，核查" +
        (detail || "无条件写入") +
        " 与写入优先级",
    });
  }
  const answer = {
    status: "untested",
    plc: m.plc,
    term: m.term,
    order: m.order,
    contacts: m.contacts,
    inputs: m.inputs,
    edges: m.edges,
    timers: m.timers.map((t) => ({
      ...location(t),
      instance: t.instance,
      preset: t.preset,
      op: t.op,
      reset: t.reset,
    })),
    writers: m.writers.map((a) => ({ ...location(a), op: a.op, gate: a.gate })),
    hypotheses: alternatives.map(({ mask, ...h }) => h),
    scope:
      "仅推算所列网络。假定每扫描依次执行一次，外部输入按表给定。未模拟异步写入、PLC 精度和实时调度。",
  };
  if (!sequence)
    return {
      ...answer,
      question: "请提供初值及连续扫描的间隔、输入、末值观测和期望。",
    };
  try {
    validate(m, sequence);
  } catch (e) {
    return { ...answer, status: "unresolved", question: e.message };
  }
  answer.sequence = sequence;
  let original;
  try {
    original = replay(m, sequence);
  } catch (e) {
    return { ...answer, status: "unresolved", question: e.message };
  }
  answer.scans = original;
  const conflict = original.find((x) => !same(x.value, x.observed));
  if (conflict)
    return {
      ...answer,
      status: "conflict",
      question:
        "扫描 #" +
        conflict.scan +
        " 原路径推算 " +
        conflict.value +
        "，观测 " +
        conflict.observed +
        "。请查采样点、初态、漏扫及外部写入。",
    };
  const windows = original.map((scan, i) => ({
    scan: scan.scan,
    overwritten:
      scan.writes.length > 1 &&
      scan.writes.slice(0, -1).some((w) => !same(w.value, scan.value)),
    resetAndWrite: scan.timers.some((t) => t.reset) && scan.writes.length > 0,
    held: !scan.writes.length,
    dtMs: sequence.rows[i].dtMs,
  }));
  answer.windows = windows;
  for (const [i, h] of alternatives.entries()) {
    const proof = answer.hypotheses[i];
    try {
      // Only the diagnostic copy skips a colliding writer. Its reset behavior on a
      // separate scan remains intact. This is never emitted as an edit or approval.
      const scans = i ? replay(m, sequence, h) : original;
      proof.values = scans.map((x) => x.value);
      proof.changes = scans
        .filter((x, j) => !same(x.value, original[j].value))
        .map((x) => x.scan);
      const bad = scans.find((x) => !same(x.value, x.expected));
      if (bad) {
        proof.status = "excluded";
        proof.counterexample = {
          scan: bad.scan,
          predicted: bad.value,
          expected: bad.expected,
        };
      } else proof.status = "consistent";
    } catch (e) {
      proof.status = "unknown";
      proof.reason = e.message;
    }
  }
  const current = answer.hypotheses[0];
  if (current.status === "consistent")
    return {
      ...answer,
      status: "no_mismatch",
      question: "给定窗口内未复现偏差。请提供覆盖异常的完整扫描序列。",
    };
  const live = answer.hypotheses.filter((h) => h.status !== "excluded");
  if (live.length !== 1 || live[0].status !== "consistent")
    return {
      ...answer,
      status: "unresolved",
      question: !live.length
        ? "所有单项解释都与期望冲突，请核对组合故障或未建模的状态。"
        : "证据不足以区分候选，请补充能分开各支路触发时刻的扫描。",
    };
  const winner = live[0];
  if (original.length < 3)
    return {
      ...answer,
      status: "unresolved",
      question: "请至少提供三个连续扫描，覆盖变化前后。",
    };
  if (winner.signal) {
    const signals = sequence.rows.map((r) => r.inputs[winner.signal]);
    const transitions = signals.filter(
      (value, i) => i && value !== signals[i - 1],
    );
    if (new Set(transitions).size !== 2)
      return {
        ...answer,
        status: "unresolved",
        question: "还需覆盖 " + winner.signal + " 的上升和下降两种变化。",
      };
  }
  if (winner.kind === "overwrite" && !windows.some((w) => w.overwritten))
    return {
      ...answer,
      status: "unresolved",
      question: "没有观察到同一扫描不同值覆盖。",
    };
  return { ...answer, status: "supported", candidate: winner };
}
function describeTiming(t) {
  const lines = [
    "时序诊断 · " +
      (t.sequence?.source === "synthetic"
        ? "合成序列"
        : t.sequence
          ? "用户提供的记录"
          : "静态路径"),
  ];
  if (t.scope) lines.push(t.scope);
  for (const b of t.order || [])
    lines.push(
      "  OB1 N" +
        b.obNetwork +
        " / " +
        b.id +
        " N" +
        b.n +
        " [证据 " +
        b.evidence.join(",") +
        "]",
    );
  if (t.contacts)
    lines.push(
      "  布尔输入 " + t.contacts.join("、"),
      "  数值输入 " + t.inputs.join("、"),
    );
  for (const x of t.edges || [])
    lines.push(
      "  " +
        x.id +
        " N" +
        x.n +
        " L" +
        x.line +
        " " +
        x.edge +
        " " +
        (x.rising ? "上升沿" : "下降沿") +
        " · 记忆 " +
        x.memory,
    );
  for (const x of t.timers || [])
    lines.push("  " + x.op + " " + x.instance + " · PT " + x.preset + " ms");
  for (const x of t.scans || []) {
    const writes = x.writes
      .map((w) => w.id + " N" + w.n + "=" + w.value)
      .join(" → ");
    const time = x.timers
      .map(
        (t) =>
          t.instance +
          (t.reset ? " 复位" : "") +
          " ET=" +
          t.elapsedMs +
          " Q=" +
          Number(t.q),
      )
      .join(" ");
    lines.push(
      "  #" +
        x.scan +
        " " +
        time +
        " " +
        (writes || "保持 " + x.value) +
        "  观测 " +
        x.observed +
        "  期望 " +
        x.expected,
    );
  }
  for (const h of t.hypotheses || []) {
    const bad = h.counterexample;
    lines.push(
      "  " +
        ({ consistent: "符合", excluded: "排除", unknown: "缺证" }[h.status] ||
          "待验") +
        "  " +
        h.description +
        (bad
          ? " · 扫描 #" +
            bad.scan +
            " 推算 " +
            bad.predicted +
            "，期望 " +
            bad.expected
          : ""),
    );
  }
  if (t.candidate)
    lines.push(
      "  限于所测假设，样本支持 " +
        t.candidate.id +
        " N" +
        t.candidate.n +
        " L" +
        t.candidate.line +
        " " +
        t.candidate.description,
      "  变化扫描 " +
        t.candidate.changes.join("、") +
        " · 假设末值 " +
        t.candidate.values.join(" → "),
    );
  return lines;
}
module.exports = { testTiming, describeTiming };
