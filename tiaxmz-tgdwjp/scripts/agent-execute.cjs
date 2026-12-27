"use strict";
// Host-only. No approval tool is registered on an agent transport.
const fs = require("node:fs"),
  path = require("node:path");
const {
  requireThat: check,
  within,
  save,
  importBatch,
} = require("./repair-core.cjs");
const { batch } = require("./fault-map.cjs");
const { capture } = require("./tia-review.cjs");
const { checkSource } = require("./desk-memory.cjs");
const { auditScope, auditDevelopment } = require("./desk-audit.cjs");
const { build } = require("./desk-build.cjs");
const plan = require("./desk-plan.cjs");

function destination(a, output) {
  const dir = path.join(
    fs.realpathSync.native(path.dirname(path.resolve(output))),
    path.basename(path.resolve(output)),
  );
  for (const parent of [
    a.input && path.dirname(a.input),
    a.snapshot,
    a.reference?.snapshot,
  ].filter(Boolean))
    check(!within(parent, dir), "结果必须保存在工程与快照外");
  check(!fs.existsSync(dir), "请指定全新目录");
  fs.mkdirSync(dir);
  return dir;
}
async function apply(
  { a, spec, challenge, approval: decision, output, guard },
  engine,
) {
  check(
    decision?.allow === true &&
      ["id", "nonce", "fingerprint"].every(
        (k) => decision[k] && decision[k] === challenge[k],
      ),
    "缺少匹配的工程师确认",
  );
  check(!a.localOnly && ["patch", "develop"].includes(spec.kind), "禁止执行");
  guard();
  const dir = destination(a, output),
    d = a.current.d;
  const project = { input: a.input, snapshot: a.snapshot };
  const progress = {
    id: challenge.id,
    state: "running",
    level: "L2",
    accepted: false,
    compile: null,
    reopened: null,
    readback: null,
    audit: null,
  };
  const result = path.join(dir, "result.json");
  save(path.join(dir, "approval.json"), {
    ...challenge,
    decision,
  });
  save(result, progress);
  try {
    let receipt, approval;
    if (spec.kind === "patch") {
      const p = batch(project, spec.edits);
      check(p.token === challenge.token, "审批不匹配");
      const folder = path.join(dir, "attempt-1");
      fs.mkdirSync(folder);
      receipt = await importBatch(
        { ...project, guard },
        folder,
        {
          p: p.p,
          dir: path.dirname(a.input),
          project: d.project,
          hash: d.sourceHash,
        },
        p.blocks.map(({ b, text }) => ({
          b,
          transform: (raw) => (raw.startsWith("\uFEFF") ? "\uFEFF" : "") + text,
        })),
        engine,
      );
    } else {
      const ctx = plan.context(d, spec.plc);
      const diff = plan.validate(ctx, spec.plan);
      check(
        plan.planToken(d, ctx, spec.plan, diff) === challenge.token,
        "开发审批不匹配",
      );
      approval = {
        id: challenge.nonce,
        turn: challenge.id,
        token: challenge.token,
        development: true,
        device: ctx.p.device,
        project: d.project,
        diff,
        plan: spec.plan,
      };
      receipt = await build({
        project,
        dir,
        d,
        ctx,
        plan: spec.plan,
        guard,
        stage: (msg) => console.error(msg),
        infer: async () => {
          throw Error("编译失败，查看编译诊断，重新提案并审批");
        },
      });
    }
    save(path.join(dir, "receipt.json"), receipt);
    progress.compile = receipt.compile ?? null;
    progress.reopened = receipt.reopened ?? null;
    progress.readback = receipt.verified ?? null;
    check(
      receipt.state === "verified" &&
        receipt.saved &&
        receipt.projectFile &&
        within(dir, fs.realpathSync.native(receipt.projectFile)),
      "未通过保存、回读及重开核验",
    );
    guard();
    const snapshot = path.join(dir, "audit-snapshot");
    const after = await capture(receipt.projectFile, snapshot, engine);
    const current = checkSource(
      { input: receipt.projectFile, snapshot },
      after,
    );
    progress.audit = approval
      ? auditDevelopment(
          project,
          approval,
          {
            id: decision.nonce,
            turn: decision.id,
            token: challenge.token,
            allow: decision.allow,
          },
          receipt,
          after,
          current,
        )
      : auditScope(project, challenge, after, current);
    check(progress.audit.ok, "全站复查未通过，禁止使用候选副本");
    guard();
    Object.assign(progress, {
      state: "verified",
      accepted: true,
      projectFile: receipt.projectFile,
    });
  } catch (e) {
    progress.state = "unverified";
    progress.reason = e.message;
  } finally {
    save(result, progress);
  }
  return progress;
}
module.exports = { apply, destination };
