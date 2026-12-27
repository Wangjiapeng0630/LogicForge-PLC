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
  if (out.question) lines.push(out.question);
  if (out.reason) lines.push(out.reason);
  for (const x of out.candidates || [])
    lines.push(x.plc + "  " + x.term + "  " + (x.address || ""));
  for (const gap of out.gaps || []) lines.push("覆盖提示  " + gap);
  lines.push("本轮读取 " + out.evidence.length + " 项证据");
  return lines
    .join("\n")
    .replace(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
      " ",
    );
}
async function main([cmd, file, target, flag, ...rest]) {
  check(!rest.length, "参数过多");
  if (cmd === "trace" && file && target) {
    const task = { snapshot: file, goal: target, plc: flag };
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
    "trace <快照目录> <问题> [PLC] | run 或 mimo <任务.json> <新结果目录> [--review] | capture <工程> <新目录> | compile-copy <工程> <新目录> | serve <任务.json>",
  );
  const task = configure(file);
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
module.exports = { main, transport, configure };
