#!/usr/bin/env node
"use strict";
const fs = require("node:fs"),
  path = require("node:path");
const { session, local, version } = require("./agent-core.cjs");
const { json, save, requireThat: check } = require("./repair-core.cjs");
const { serve, tool } = require("./review-mcp.cjs");
const { capture, captureReadOnly } = require("./tia-review.cjs");

function configure(file) {
  const task = json(file);
  for (const name of ["input", "snapshot", "reference"])
    if (task[name]) task[name] = path.resolve(path.dirname(file), task[name]);
  return task;
}
function transport(s) {
  check(!s.identity.localOnly, "本机只读快照禁止交给模型");
  const proposal = tool(
    "propose",
    "仅提案，不执行。先分页读完目标网络或块。spec 为 patch（reason, edits）、develop（reason, plc, plan）或 documents（reason, documents，每项 plc,id,hash,text），kind 指定类型。",
    { spec: { type: "object" } },
    ["spec"],
  );
  return {
    exclusive: true,
    serverInfo: { name: "logicforge", version },
    tools: [...s.tools, proposal],
    dispatch(name, args) {
      if (name === "propose") {
        check(Object.keys(args).length === 1 && args.spec, "提案格式错误");
        return s.preview(args.spec);
      }
      return s.read(name, args);
    },
  };
}
async function authorize(packet, signal) {
  check(
    process.stdin.isTTY && process.stderr.isTTY,
    "审批必须由工程师在本机终端交互完成",
  );
  const io = require("node:readline/promises").createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: true,
  });
  try {
    console.error(
      JSON.stringify(packet, null, 2).replace(
        /[\u202a-\u202e\u2066-\u2069]/g,
        (c) => "\\u" + c.charCodeAt(0).toString(16),
      ),
    );
    const phrase = "批准副本 " + packet.nonce.slice(0, 8);
    const answer = await io.question(
      "仅在副本导入、编译、保存、重开和复查。核对全部差异后输入「" +
        phrase +
        "」，其他输入取消。\n",
      { signal },
    );
    return {
      allow: answer === phrase,
      nonce: packet.nonce,
      id: packet.id,
      fingerprint: packet.fingerprint,
    };
  } catch {
    return null;
  } finally {
    io.close();
  }
}
function formatReport(out) {
  const lines = [out.project + " · " + out.goal, out.limits];
  for (const t of out.traces || []) {
    lines.push("", t.plc + " / " + t.term);
    for (const x of t.origins) lines.push("跨站候选  " + x);
    for (const x of t.edges)
      lines.push(
        (x.depth ? "上游 " + x.depth : "直接写入") +
          "  " +
          x.line +
          " · " +
          x.route,
      );
    if (!t.edges.length && !t.origins.length)
      lines.push(...t.rows.slice(0, 8), ...t.nativeRows.slice(0, 5));
    for (const note of t.notes) lines.push("待核对  " + note);
    if (
      t.omitted ||
      (!t.edges.length &&
        !t.origins.length &&
        (t.rows.length > 8 || t.nativeRows.length > 5))
    )
      lines.push("仅显示部分结果");
  }
  for (const d of out.diagnoses || []) {
    lines.push(
      "",
      d.plc +
        " / " +
        d.term +
        " " +
        (d.address || "") +
        " · " +
        d.findings.length +
        " 条规则提示",
    );
    for (const f of d.findings)
      lines.push(
        "  " +
          f.plc +
          " " +
          f.id +
          " N" +
          f.n +
          " L" +
          f.first +
          "–" +
          f.output +
          "  " +
          f.summary +
          "。" +
          f.check +
          "  [证据 " +
          f.evidence.join(",") +
          "]",
      );
    if (d.timing)
      lines.push(...require("./agent-timing.cjs").describeTiming(d.timing));
    const v = d.verification;
    if (v?.hypotheses) {
      const pending = v.status === "untested";
      lines.push(
        "  " +
          v.id +
          " N" +
          v.n +
          " · " +
          (pending
            ? "待检验假设"
            : v.source === "synthetic"
              ? "合成样本检验"
              : "用户提供的记录") +
          "  [证据 " +
          v.evidence.join(",") +
          "]",
        "  " + v.scope,
      );
      for (const h of v.hypotheses) {
        const x = h.counterexample;
        lines.push(
          "  " +
            ({
              excluded: "排除",
              unknown: "缺证",
              consistent: "符合",
              insufficient: "样本不足",
            }[h.status] || "待验") +
            "  " +
            h.description +
            (x
              ? " · 反例 #" +
                x.row +
                " 推算 " +
                x.value +
                "，期望 " +
                x.expected
              : ""),
        );
      }
      if (v.status === "supported")
        lines.push(
          "  在已检验的单项假设中，仅此项符合全部样本  " + v.candidate,
        );
      if (v.otherWrites.length)
        lines.push(
          "  另有写入  " +
            v.otherWrites.map((x) => x.id + " N" + x.n).join("、") +
            "，需另查触发顺序。",
        );
    }
    if (v?.nextTest?.predictions)
      lines.push(
        "  仅供纸面区分，请勿写入设备。假设 " +
          v.nextTest.key +
          " = " +
          v.nextTest.inputs[v.nextTest.key] +
          "，其他输入不变",
        ...v.nextTest.predictions.map(
          (p) => "    " + p.description + " → " + p.value,
        ),
      );
    if (v?.baseline)
      for (const row of v.baseline)
        if (!row.consistent)
          lines.push(
            "  观测冲突 #" +
              row.row +
              " " +
              (row.unknown || "推算 " + row.value + "，观测 " + row.observed),
          );
    for (const e of d.sources)
      lines.push(
        "  " +
          e.line +
          " · " +
          e.route +
          "  [网络 " +
          e.evidence.slice(2).join(",") +
          "]",
      );
    for (const link of d.links)
      lines.push(
        "  " +
          link.plc +
          " " +
          link.id +
          " N" +
          link.n +
          " " +
          link.op +
          " [网络 " +
          link.evidence.slice(2).join(",") +
          "]",
      );
    for (const w of [...d.origins, ...d.warnings]) lines.push("  待核对  " + w);
    if (d.assumption) lines.push(d.assumption);
    for (const r of d.results)
      lines.push(
        r.unknown ||
          r.steps.map((t) => t.symbol + "=" + t.value).join(" → ") +
            (r.expected === undefined ? "" : "  期望 " + r.expected) +
            (r.observed === undefined ? "" : "  观测 " + r.observed) +
            (r.unused.length ? "  算式未引用 " + r.unused.join("、") : ""),
      );
  }
  if (out.question) lines.push(out.question);
  if (out.reason) lines.push(out.reason);
  for (const [i, x] of (out.candidates || []).entries())
    lines.push(i + 1 + ". " + x.plc + "  " + x.term + "  " + (x.address || ""));
  for (const gap of out.gaps || []) lines.push("覆盖提示  " + gap);
  lines.push("本轮读取 " + out.evidence.length + " 项证据");
  return lines
    .join("\n")
    .replace(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
      " ",
    );
}
// No provider, shell, task file, approval or execution channel in this loop.
async function consult(
  snapshot,
  input = process.stdin,
  output = process.stdout,
) {
  const io = require("node:readline").createInterface({
    input,
    output,
    terminal: !!(input.isTTY && output.isTTY),
  });
  const show = (text) =>
    output.write(
      text.replace(
        /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
        " ",
      ) + "\n",
    );
  let previous,
    probes,
    events = [];
  const prompt = () => output.write("序匠 > ");
  show(
    "本机只读诊断 · 请输入含变量名或地址的故障描述。可输入 选择 1、证据 5、合成样本 JSON、记录样本 JSON、时序 问题、序列 JSON 或 退出。",
  );
  try {
    prompt();
    for await (const line of io) {
      const text = line.trim();
      if (/^(退出|exit)$/i.test(text)) break;
      try {
        if (!text) continue;
        const evidence = text.match(/^证据\s*(\d+)$/);
        if (evidence) {
          const record = events[Number(evidence[1]) - 1];
          check(record, "本轮没有该证据编号。");
          const v = record.value;
          const body =
            record.name === "network"
              ? [v.plc, v.id, "N" + v.n, "\n" + v.source].join(" ")
              : JSON.stringify(record, null, 2);
          show(
            record.name !== "network" && body.length > 6000
              ? body.slice(0, 6000) + "\n… 仅显示前 6000 字符"
              : body,
          );
          continue;
        }
        const choice = text.match(/^选择\s*(\d+)$/);
        const task = { snapshot, mode: "diagnose", goal: text };
        const timing = text.match(/^时序\s+(.+)$/),
          sequence = text.match(/^序列\s+(.+)$/);
        if (timing) Object.assign(task, { timing: true, goal: timing[1] });
        if (sequence) {
          const d = previous?.diagnoses?.length === 1 && previous.diagnoses[0];
          check(d?.timing?.order, "请先用时序命令定位目标。");
          Object.assign(task, {
            goal: previous.goal,
            plc: d.plc,
            term: d.term,
            sequence: JSON.parse(sequence[1]),
          });
        }
        if (choice) {
          const selected = previous?.candidates?.[Number(choice[1]) - 1];
          check(selected, "请先看候选编号。");
          Object.assign(task, {
            goal: previous.goal,
            timing: previous.timingQuery,
            plc: selected.plc,
            term: selected.term,
          });
        }
        const probe = text.match(/^(合成|记录)样本\s+(.+)$/);
        if (probe) {
          const d = previous?.diagnoses?.length === 1 && previous.diagnoses[0];
          check(d?.verification?.inputs, "请先定位唯一的算术写入。");
          const source = probe[1] === "合成" ? "synthetic" : "recorded";
          check(
            !probes || probes.source === source,
            "不能混合不同来源，请重新输入故障描述。",
          );
          const rows = [...(probes?.rows || []), JSON.parse(probe[2])];
          require("./agent-hypotheses.cjs").validateProbes({ source, rows });
          Object.assign(task, {
            plc: d.plc,
            goal: previous.goal,
            term: d.term,
            probes: { source, rows },
          });
        }
        const lastIndex = previous?.index;
        previous = undefined;
        events = [];
        const current = [];
        const s = session(task, { onEvent: (e) => current.push(e) });
        if (choice || probe || sequence)
          check(lastIndex === s.identity.index, "快照已变，请重新输入问题。");
        const out = local(s, task);
        events = current;
        previous = { ...out, timingQuery: task.timing };
        probes = task.probes;
        show(formatReport(out));
      } catch (e) {
        show("诊断未完成 · " + e.message);
      } finally {
        prompt();
      }
    }
  } finally {
    io.close();
  }
}
async function main([cmd, file, target, flag, ...rest]) {
  check(!rest.length, "参数过多");
  if (cmd === "design-tests" || cmd === "compare-tests") {
    const pair = cmd === "compare-tests";
    check(
      file && target && (!pair || flag) && (!flag || !flag.startsWith("--")),
      pair
        ? "compare-tests <基线快照> <对照快照> <新目录>"
        : "design-tests <快照> <新目录> [PLC]",
    );
    const result = require("./agent-test-design.cjs").design(
      file,
      pair ? flag : target,
      pair ? { candidate: target } : { station: flag },
    );
    console.log(JSON.stringify(result, null, 2));
    if (
      !(
        result.counts.designed ||
        result.counts.different ||
        result.counts.no_difference_in_window
      )
    )
      process.exitCode = 1;
    return;
  }
  if (cmd === "design-chain") {
    check(
      file && target && (!flag || !flag.startsWith("--")),
      "design-chain <快照> <新目录> [PLC]",
    );
    const out = require("./agent-chain.cjs").prepare(file, target, flag);
    console.log(JSON.stringify(out, null, 2));
    if (out.state !== "preview") process.exitCode = 1;
    return;
  }
  if (cmd === "design-sim") {
    check(
      file && target && flag && !flag.startsWith("--"),
      "design-sim <基线快照> <对照快照> <新目录>",
    );
    console.log(
      JSON.stringify(
        require("./agent-sim-design.cjs").designSimulation(file, target, flag),
        null,
        2,
      ),
    );
    return;
  }
  if (cmd === "plan-sim") {
    check(file && target && !flag, "plan-sim <配置.json> <新目录>");
    console.log(
      JSON.stringify(
        require("./agent-sim-plan.cjs").prepare(file, target),
        null,
        2,
      ),
    );
    return;
  }
  if (cmd === "verify-sim") {
    check(
      file && target && flag && !flag.startsWith("--"),
      "verify-sim <计划.json> <读数.json> <新结果目录>",
    );
    const result = require("./agent-sim.cjs").verifyFiles(file, target, flag);
    console.log(JSON.stringify(result, null, 2));
    if (result.state !== "matched") process.exitCode = 1;
    return;
  }
  if (cmd === "consult" && file && !target) return consult(file);
  if (["trace", "diagnose", "timing"].includes(cmd) && file && target) {
    const task = {
      ...(cmd === "timing"
        ? { mode: "diagnose", timing: true }
        : { mode: cmd }),
      snapshot: file,
      goal: target,
      plc: flag,
    };
    const out = local(session(task), task);
    console.log(formatReport(out));
    if (out.state === "stopped") process.exitCode = 1;
    return;
  }
  if (cmd === "capture" || cmd === "compile-copy") {
    check(file && target && !flag, "需要关闭的工程和新快照目录");
    const data = await (cmd === "capture" ? captureReadOnly : capture)(
      file,
      target,
    );
    console.log(
      JSON.stringify({
        version,
        complete: data.complete,
        stations: data.plcs.map((p) => ({
          plc: p.plc,
          compile: p.compile?.state ?? null,
        })),
        gaps: data.gaps,
      }),
    );
    return;
  }
  if (cmd === "serve" && file && !target) {
    const config = configure(file);
    return serve(config.snapshot, transport(session(config)));
  }
  check(
    ["run", "mimo"].includes(cmd) &&
      file &&
      target &&
      (!flag || flag === "--review"),
    "design-tests <快照> <新目录> [PLC] | compare-tests <基线快照> <对照快照> <新目录> | design-chain <快照> <新目录> [PLC] | design-sim <基线快照> <对照快照> <新目录> | plan-sim <配置.json> <新目录> | verify-sim <计划.json> <读数.json> <新结果目录> | consult <快照目录> | trace、diagnose 或 timing <快照目录> <问题> [PLC] | run 或 mimo <任务.json> <新结果目录> [--review] | capture <工程> <新目录> | compile-copy <工程> <新目录> | serve <任务.json>",
  );
  const task = configure(file);
  check(
    task.mode !== "diagnose" || (cmd === "run" && !flag),
    "只读诊断仅允许本机 run 且禁止审批",
  );
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const { destination } = require("./agent-execute.cjs");
  const a = require("./agent-tools.cjs").open(task);
  const dest = destination(a, target);
  const events = path.join(dest, "events.jsonl");
  const s = session(task, {
    budget: cmd === "mimo" ? 12 : 48,
    signal: controller.signal,
    onEvent: (event) => fs.appendFileSync(events, JSON.stringify(event) + "\n"),
  });
  const out =
    cmd === "mimo"
      ? await require("./agent-mimo.cjs").mimo(s, dest, controller.signal)
      : local(s, task);
  save(path.join(dest, "report.json"), out);
  if (task.mode === "diagnose") console.log(formatReport(out));
  console.log(
    JSON.stringify(
      {
        state: out.state,
        goal: out.goal,
        steps: out.evidence.length,
        question: out.question,
        text: out.text,
        reason: out.reason,
        changes: out.proposal?.changes,
        development: out.proposal?.development?.diff,
        report: path.join(dest, "report.json"),
      },
      null,
      2,
    ),
  );
  if (out.state === "stopped") process.exitCode = 1;
  if (flag) {
    check(out.state === "proposed", "没有待审批提案");
    const result = await s.review({
      output: path.join(dest, "execution"),
      authorize,
    });
    save(path.join(dest, "decision-result.json"), result);
    console.log(JSON.stringify(result, null, 2));
    if (result.state !== "verified") process.exitCode = 1;
  }
}
if (require.main === module)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { main, transport, configure, consult, formatReport };
