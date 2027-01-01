"use strict";
// Fixed, single-request desktop transport. No model, MCP, shell command or write approval.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { isDeepStrictEqual: equal } = require("node:util");
const core = require("./agent-core.cjs");
const chain = require("./agent-chain.cjs");
const { open } = require("./agent-tools.cjs");
const { sha } = require("./fault-map.cjs");
const { requireThat: check, save, within } = require("./repair-core.cjs");
const { fingerprint } = require("./agent-sim-plan.cjs");
const { validateDesign } = require("./agent-sim-design.cjs");
const { verify } = require("./agent-sim.cjs");
const { formatReport } = require("./agent.cjs");

function localFile(file, name) {
  const local = (x) => typeof x === "string" && path.isAbsolute(x) && !/^[\\/]{2}/.test(x);
  check(local(file), "请选择本机绝对路径");
  const result = fs.realpathSync.native(file);
  check(local(result) && (!name || path.basename(result) === name) &&
    fs.statSync(result).isFile(), "请核对本机文件 " + (name || ""));
  return result;
}
function text(file) {
  check(fs.statSync(file).size <= 1024 * 1024, "记录超过 1 MiB");
  const raw = fs.readFileSync(file);
  check(raw.length <= 1024 * 1024, "记录超过 1 MiB");
  return raw.toString("utf8").replace(/^\uFEFF/, "");
}
const runs = path.join(os.homedir(), ".local", "share", "tia-desk", "agent-runs");
function folder(snapshot) {
  const root = runs;
  check(!within(snapshot, root), "记录不能写入快照内");
  fs.mkdirSync(root, { recursive: true });
  check(!within(snapshot, fs.realpathSync.native(root)), "请检查记录目录");
  return fs.mkdtempSync(path.join(root, "run-"));
}
function sourceName(project, version) {
  return project + "  ·  TIA " + (/^\d/.test(version) ? "V" : "") + version;
}
function describeOrder(b) {
  const place = (v) => "OB1 N" + v.obNetwork + " → " + v.block + " N" + v.network;
  return place(b.consumer) + " 读取「" + b.intermediate + "」，" +
    b.overwrite.block + " N" + b.overwrite.network + " 可清零「" + b.term +
    "」。\n" + place(b.producer) + " 随后更新合计。";
}
function diagnose(m, snapshot) {
  const task = { snapshot, goal: m.goal, mode: "diagnose", plc: m.plc || undefined };
  if (m.observations) {
    const data = JSON.parse(text(localFile(m.observations)));
    const keys = Object.keys(data);
    check(keys.length === 1 && ["probes", "sequence"].includes(keys[0]) &&
      Array.isArray(data[keys[0]]?.rows), "请选择只含 probes 或 sequence 的样本 JSON");
    task[keys[0]] = data[keys[0]];
  }
  const s = core.session(task, { budget: 100 });
  const report = core.local(s, task);
  check(!m.index || m.index === report.index, "快照已变更，请重新加载工程");
  const [d] = report.diagnoses || [];
  const unique = report.state !== "stopped" && report.diagnoses?.length === 1;
  const summary = [];
  if (unique) {
    const a = open({ snapshot, mode: "diagnose" });
    check(a.current.stamp === report.index, "诊断期间快照已变化");
    try {
      const analysis = chain.analyze(a, d.plc);
      const paths = analysis.eligible.filter(({ binding }) => binding.term === d.term);
      if (paths.length === 1) {
        report.chain = paths[0];
        summary.push(describeOrder(report.chain.binding), "可能读取上次合计，需用扫描记录区分先后顺序和清零覆盖。");
      }
    } catch (e) {
      // A limit in the optional cross-block analysis must not hide the original diagnosis.
      report.chainGap = e.message;
      summary.push("未完成跨块分析  " + e.message);
    }
    a.guard();
  }
  if (m.action === "design")
    check(unique && report.chain && m.index === report.index && m.term === d.term && m.plc === d.plc,
      "请先对同一站点和变量完成诊断，确认只有一条可隔离路径");
  const out = folder(snapshot);
  const reportFile = path.join(out, "diagnosis.json");
  save(reportFile, report);
  const answer = {
    diagnosis: unique ? path.basename(out) + "." + sha(fs.readFileSync(reportFile)) : "",
    state: report.state, out, index: report.index, plc: unique ? d.plc : "",
    term: unique ? d.term : "", evidence: report.evidence.length,
    title: unique ? d.plc + "  /  " + d.term : "请确认目标站点与变量",
    sourceName: sourceName(report.project, report.tia), canDesign: Boolean(report.chain),
    detail: [...summary, report.question, "", formatReport({ ...report, question: null })]
      .filter((line) => line != null).join("\n").trim(),
  };
  if (m.action !== "design") return answer;
  const design = chain.prepare(snapshot, path.join(out, "design"), d.plc, d.term);
  if (design.state !== "preview") return {
    ...answer, state: "needs_input",
    title: "当前目标没有唯一可隔离路径",
    detail: design.reason + "。未创建试验入口。\n\n" + answer.detail,
  };
  const planFile = path.join(design.folder, "plan.json");
  const plan = JSON.parse(text(planFile));
  check(plan.normal.index === report.index && plan.term === d.term && plan.plc === d.plc,
    "快照或目标与诊断不一致");
  return {
    ...answer, state: "preview", plan: planFile, planId: fingerprint(plan),
    runId: plan.runId, scans: design.scans,
    title: d.plc + "  /  " + d.term + "  ·  合成预演",
    detail: [
      describeOrder(plan.binding),
      "A 先读后求和，B 先求和后读。比较两路均读新值、均读旧值、没有清零三种解释。",
      "需逐次批准独立 V18 副本、测试 OB1、FC91–93、26 个内部变量及唯一新 Softbus 虚拟 CPU。",
      "仅生成本机试验文件，尚未导入、装载或运行。完成标记 " + plan.stamp,
      "试验 " + plan.runId, "目录 " + design.folder, "", answer.detail,
    ].join("\n"),
  };
}

// Bind the two samples to the same review, new instance, readbacks and STOP event.
function audit(events, plan, capture, result, files) {
  const expected = ["review", "approved", "registered", "ready", "running",
    "sample", "sample", "stop_required", "stopped", result.state];
  check(events.length === expected.length && events.every((e, i) =>
    e.stage === expected[i] && e.runId === plan.runId && e.planId === fingerprint(plan) &&
    Number.isFinite(Date.parse(e.time)) && (!i || Date.parse(e.time) >= Date.parse(events[i - 1].time))),
    "审批、采集或停止事件缺失、错序或不属于本计划");
  check(Array.isArray(events[0].prior) && !events[0].prior.some(
    (x) => x.trim().toLowerCase() === capture.instance.trim().toLowerCase()) &&
    [2, 3, 4, 8].every((i) => events[i].instance === capture.instance),
    "实例身份与本次新增清单不符");
  const legacy = plan.profile === "LF_Proof/v2" && !Object.hasOwn(plan, "designHash") &&
    !Object.hasOwn(events[0], "exportsAtReview");
  check(legacy || equal(events[0].exportsAtReview, files), "审批后的 V18 导出发生变化");
  check(!events[7].error && capture.samples.every((s, i) => {
    const e = events[5 + i];
    return e.index === i + 1 && e.hash === sha(JSON.stringify(s.rows)) && e.time === s.time;
  }), "双读原始行与采集事件不一致");
  check(events[9].firstDifference === result.firstDifference &&
    equal(events[9].failures, result.failures), "重算与宿主记录不一致");
  return !legacy;
}

function xmlCheck(dir, paired) {
  const script = path.resolve(__dirname, "../../tools", paired ? "check-sim-pair.ps1" : "chain-sim.ps1");
  // Use only the checker shipped with this application. Never run anything from the trial folder.
  const shell = process.platform === "win32"
    ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "pwsh";
  // Avoid inheriting incompatible PowerShell 7 modules from a developer terminal.
  const env = { ...process.env };
  if (process.platform === "win32") {
    for (const key of Object.keys(env)) if (key.toLowerCase() === "psmodulepath") delete env[key];
    env.PSModulePath = path.join(path.dirname(shell), "Modules");
  }
  try {
    const output = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-File", script, "-Folder", dir],
      { env, windowsHide: true, timeout: 45000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(output.replace(/^\uFEFF/, ""));
  } catch (err) {
    const reason = err.stderr?.toString().split(/\r?\n/)[0]?.slice(0, 240);
    throw new Error("V18 XML 校验失败。请检查本机脚本、执行策略及试验导出。 " + (reason || err.code || ""));
  }
}

function linkDiagnosis(key, plan) {
  if (!key) return;
  check(typeof key === "string" && /^run-[a-zA-Z0-9_-]{6}\.[0-9a-f]{64}$/.test(key),
    "无效的诊断标识");
  const [run, hash] = key.split(".");
  const file = localFile(path.join(runs, run, "diagnosis.json"), "diagnosis.json");
  check(within(fs.realpathSync.native(runs), file), "诊断目录越界");
  const raw = fs.readFileSync(file);
  check(sha(raw) === hash, "诊断报告已变化，请重新诊断");
  const d = JSON.parse(raw);
  check(d.localOnly && d.index === plan.normal.index && d.diagnoses?.length === 1 &&
    d.diagnoses[0].plc === plan.plc && d.diagnoses[0].term === plan.term &&
    (plan.profile !== chain.profile || equal(d.chain?.binding, plan.binding)),
    "历史记录与本次诊断的证据不符");
  return { run, hash, id: d.id, goal: d.goal, state: d.state };
}

function verifyTrial(m, snapshot) {
  const file = localFile(m.plan, "plan.json");
  const dir = path.dirname(file);
  const load = (name) => text(localFile(path.join(dir, name), name));
  const planText = load("plan.json"), plan = JSON.parse(planText);
  const paired = plan.profile === "LF_Proof/v2";
  check(paired || plan.profile === chain.profile, "该试验类型不支持桌面复核");
  check(/^[A-Za-z][A-Za-z_0-9]{0,47}$/.test(plan.plc) && /^FC[0-9]+$/.test(plan.block),
    "试验站点或块号无效");
  for (const side of paired ? ["normal", "fault"] : ["normal"]) {
    const src = plan[side].snapshot;
    const input = localFile(path.join(src, "index.json"), "index.json");
    check(path.dirname(input) === src && sha(fs.readFileSync(input)) === plan[side].index,
      "计划快照路径或内容不匹配");
  }
  snapshot ||= plan.normal.snapshot;
  check(plan.normal.snapshot === snapshot &&
    (!m.index || m.index === plan.normal.index) && (!m.plc || plan.plc === m.plc) &&
    (!m.term || plan.term === m.term) && (!m.planId || m.planId === fingerprint(plan)),
    "计划与快照、目标或本轮标识不符，不能混用其他轮次");
  const diagnosis = linkDiagnosis(m.diagnosis, plan);
  check(sha(load("bench.scl")) === plan.sourceHash, "测试入口已变化");
  validateDesign(plan, dir);
  const captureText = load("capture.json"), capture = JSON.parse(captureText);
  const result = verify(plan, capture);
  const eventText = load("events.jsonl");
  const events = eventText.trim().split(/\r?\n/).map((x) => JSON.parse(x));
  const xml = xmlCheck(dir, paired);
  check(xml.state === "matched" && xml.runId === plan.runId && xml.profile === plan.profile &&
    Object.keys(xml.files).length === (paired ? 4 : 7), "V18 源网络与重开回读不匹配");
  const bound = audit(events, plan, capture, result, xml.files);
  check(planText === load("plan.json") && eventText === load("events.jsonl") &&
    captureText === load("capture.json"), "核验过程中证据已变化");
  const out = folder(snapshot);
  const state = !bound && result.state === "matched" ? "partial" : result.state;
  const raw = fs.readFileSync(path.join(snapshot, "index.json"));
  check(sha(raw) === plan.normal.index, "快照在复核期间已变化");
  const meta = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
  const record = {
    ...result, state, approvalBound: bound, profile: plan.profile, index: plan.normal.index,
    agent: core.version, project: meta.project, tia: meta.version, exportVersion: "V18",
    diagnosis, plc: plan.plc, term: plan.term, block: plan.block, network: plan.network,
    planId: capture.planId, runId: plan.runId, instance: capture.instance,
    sampleTimes: capture.samples.map((s) => s.time), stopped: capture.stopped,
    hashes: { plan: sha(planText), capture: sha(captureText), events: sha(eventText), files: xml.files },
    sourceNote: "仅复核历史文件。读数来源与停止状态仍需人工核对。",
  };
  if (!bound) delete record.proposal;
  save(path.join(out, "verification.json"), record);
  const labels = {
    read_before_write: "一路先读，一路先求和",
    both_read_current: "两路均取本次合计",
    both_read_previous: "两路均取上次合计",
    reset_omitted: "没有清零覆盖",
  };
  return {
    state, out, title: plan.plc + "  /  " + plan.term + "  ·  " + plan.block + " N" + plan.network,
    runId: plan.runId, scans: result.scans, planId: capture.planId,
    sourceName: sourceName(meta.project, meta.version),
    detail: [
      diagnosis ? "关联问题  " + diagnosis.goal : "独立复核  ·  只判断所选试验",
      paired ? "下降沿为基线，上升沿为对照。两条路径使用同一组输入。" : describeOrder(plan.binding),
      "分析快照 " + sourceName(meta.project, meta.version) + "  ·  XML 回读与监视表来自 V18 历史记录",
      capture.instance + "  ·  PLCSIM Softbus  ·  " + (paired ? 20 : 26) + " 项双读一致  ·  已记录 STOP",
      bound ? "审批、块回读、采集与停止记录一致" : "旧记录缺少审批时的 XML 摘要，只能复算读数与现有文件，不给出完整核验结论。",
      result.firstDifference ? "首次分歧  #" + result.firstDifference : "两路读数没有分歧",
      ...result.failures,
      ...(paired
        ? result.fault.diagnoses[0].timing.hypotheses.map((h) =>
          h.description + (h.status === "excluded" ? "   排除，反例 #" + h.counterexample?.scan :
            h.status === "consistent" ? "   这组读数未排除" : "   缺少证据"))
        : result.hypotheses.map(({ hypothesis, rejected }) => labels[hypothesis] +
          (rejected.length ? "   排除，反例在第 " + rejected.join("、") + " 次" : "   这组读数未排除"))),
      state === "matched" ? result.proposal?.reason : "证据缺失或冲突，不给出修改建议。",
      result.limits, record.sourceNote,
      "试验 " + plan.runId, "采集 " + record.sampleTimes.join("  /  "),
    ].join("\n"),
  };
}
function request(m) {
  check(["diagnose", "design", "verify"].includes(m.action), "仅允许本机诊断、预演和复核");
  const snapshot = m.action === "verify" && !m.indexFile ? null :
    path.dirname(localFile(m.indexFile, "index.json"));
  return m.action === "verify" ? verifyTrial(m, snapshot) : diagnose(m, snapshot);
}
module.exports = { request, audit };
if (require.main === module) {
  try {
    const input = fs.readFileSync(0, "utf8");
    check(input.length < 32768, "请求过长");
    process.stdout.write(JSON.stringify(request(JSON.parse(input))));
  } catch (error) {
    process.stdout.write(JSON.stringify({ state: "error", detail: error.message.slice(0, 1200) }));
    process.exitCode = 1;
  }
}
