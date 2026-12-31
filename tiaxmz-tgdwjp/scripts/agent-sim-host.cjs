"use strict";
// Trusted local host only. The host supplies interactive approval and observations.
// No communication driver, network discovery, arbitrary method or device address.
const fs = require("node:fs"),
  path = require("node:path");
const { requireThat: check, json } = require("./repair-core.cjs");
const { sha } = require("./fault-map.cjs");
const { sample, parseTable, verify, predict } = require("./agent-sim.cjs");
const { render, fingerprint } = require("./agent-sim-plan.cjs");
const { isDeepStrictEqual: equal } = require("node:util");
const { randomUUID } = require("node:crypto");
function openTrial(folder, prior) {
  const file = path.join(folder, "plan.json"),
    plan = json(file);
  // A design-generated plan also needs reopened V18 readbacks from the trusted host.
  function readbacks() {
    if (!plan.designHash) return;
    check(
      /^FC[0-9]+$/.test(plan.block) &&
        /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(plan.plc),
      "不支持的块",
    );
    const net = json(path.join(folder, "networks.json"));
    if (plan.profile === "LF_Chain/v1") {
      const producer = plan.binding.producer.block;
      check(
        /^FC[0-9]+$/.test(producer) &&
          producer !== plan.block &&
          net.state === "matched" &&
          net.runId === plan.runId &&
          net.profile === plan.profile &&
          Object.keys(net.files).length === 7,
        "未核验 V18 跨块路径",
      );
      for (const name of [
        "OB1.xml",
        producer + ".xml",
        plan.block + ".xml",
        "read-" + plan.plc + " Main.xml",
        "read-LF_Add.xml",
        "read-LF_ReadBefore.xml",
        "read-LF_ReadAfter.xml",
      ]) {
        check(
          sha(fs.readFileSync(path.join(folder, name))) ===
            net.files[name]?.toLowerCase(),
          "V18 回读已变化 " + name,
        );
      }
      return net.files;
    }
    check(
      net.state === "matched" &&
        net.block === plan.block &&
        net.network === plan.network,
      "未核验 V18 网络",
    );
    const records = {
      original: plan.block + ".xml",
      Ref: "read-LF_Ref.xml",
      Mut: "read-LF_Mut.xml",
      OB1: "read-" + plan.plc + " Main.xml",
    };
    const hashes = {
      ...net.sha256,
      OB1: fs.readFileSync(path.join(folder, "OB1.sha256"), "utf8").trim(),
    };
    for (const [k, name] of Object.entries(records)) {
      check(
        sha(fs.readFileSync(path.join(folder, name))) ===
          hashes[k]?.toLowerCase(),
        "V18 回读已变化 " + k,
      );
    }
    return hashes;
  }
  const exportsAtReview = readbacks();
  const planId = fingerprint(plan),
    nonce = randomUUID();
  check(
    Array.isArray(prior) &&
      prior.every((s) => typeof s === "string" && s.length),
    "需要运行前实例清单",
  );
  const excluded = new Set(prior.map((n) => n.trim().toLowerCase()));
  const capture = {
    runId: plan.runId,
    planId,
    source: "tia-v18-monitor",
    plc: plan.plc,
    transport: "PLCSIM Softbus",
    family: "S7-1200",
    samples: [],
    stopped: false,
  };
  const log = path.join(folder, "events.jsonl");
  function guard() {
    require("./agent-sim-design.cjs").validateDesign(plan, folder);
    check(equal(readbacks(), exportsAtReview), "V18 审批后回读变化");
    check(
      fingerprint(json(file)) === planId &&
        plan.sourceHash === sha(render(plan)) &&
        sha(fs.readFileSync(path.join(folder, "bench.scl"))) ===
          plan.sourceHash,
      "测试计划或入口已变化",
    );
  }
  guard();
  check(predict(plan).state === "matched", "快照预演失败");
  const event = (stage, details = {}) =>
    fs.appendFileSync(
      log,
      JSON.stringify({
        time: new Date().toISOString(),
        stage,
        runId: plan.runId,
        planId,
        ...details,
      }) + "\n",
      { flag: stage === "review" ? "wx" : "a" },
    );
  let state = "review",
    last;
  event(state, { prior, exportsAtReview });
  function move(stage, details) {
    state = stage;
    event(stage, details);
    return stage;
  }
  function expect(stage) {
    check(state === stage, "当前阶段 " + state + "，不能执行 " + stage);
  }
  function target(observation, mode) {
    const { instance, plc, transport, family, powered } = observation;
    check(
      typeof instance === "string" &&
        instance.trim() &&
        instance === instance.trim() &&
        !excluded.has(instance.toLowerCase()) &&
        (!capture.instance || instance === capture.instance) &&
        (state === "approved" ? plc === null : plc === plan.plc) &&
        transport === capture.transport &&
        family === capture.family &&
        observation.mode === mode &&
        Array.isArray(powered) &&
        powered.length === 1 &&
        powered[0] === instance,
      "无法唯一确认新建的内部仿真实例或状态",
    );
  }
  const challenge = {
    binding: plan.binding,
    designHash: plan.designHash,
    exportsAtReview,
    block: plan.block,
    network: plan.network,
    term: plan.term,
    signal: plan.signal,
    memory: plan.memory,
    nonce,
    planId,
    runId: plan.runId,
    plc: plan.plc,
    sourceHash: plan.sourceHash,
    stamp: plan.stamp,
    stimulus: plan.stimulus,
    transport: capture.transport,
    prior,
  };
  return {
    get stage() {
      return state;
    },
    get review() {
      return structuredClone(challenge);
    },
    approve(decision) {
      expect("review");
      guard();
      if (
        decision?.allow !== true ||
        decision.nonce !== nonce ||
        decision.planId !== planId
      )
        return move("cancelled");
      return move("approved");
    },
    register(observation) {
      expect("approved");
      guard();
      target(observation, "STOP");
      capture.instance = observation.instance;
      return move("registered", { instance: capture.instance });
    },
    bind(observation) {
      expect("registered");
      guard();
      target(observation, "STOP");
      return move("ready", { instance: capture.instance });
    },
    running(observation) {
      expect("ready");
      target(observation, "RUN");
      guard();
      return move("running", { instance: capture.instance });
    },
    async collect(readTree) {
      expect("running");
      state = "sampling";
      try {
        for (let i = 0; i < 2; i++) {
          guard();
          let timer, tree;
          try {
            tree = await Promise.race([
              readTree(),
              new Promise((_, reject) => {
                timer = setTimeout(
                  () => reject(Error("读取监视表超时")),
                  15000,
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
          const s = sample(tree),
            values = parseTable(s, plan.profile);
          check(
            values.Stamp === plan.stamp && values.Scan === 5,
            "标记或扫描数不符",
          );
          if (i)
            check(
              equal(values, last) &&
                Date.parse(s.time) > Date.parse(capture.samples[0].time),
              "双读不一致",
            );
          last = values;
          capture.samples.push(s);
          event("sample", {
            index: i + 1,
            time: s.time,
            hash: sha(JSON.stringify(s.rows)),
          });
          if (!i) await new Promise((resolve) => setTimeout(resolve, 250));
        }
        return move("stop_required");
      } catch (e) {
        move("stop_required", { error: e.message });
        throw e;
      }
    },
    stopped(observation) {
      check(
        ["ready", "running", "stop_required"].includes(state),
        "当前阶段不能确认 STOP",
      );
      target(observation, "STOP");
      capture.stopped = true;
      capture.status = "stopped";
      move("stopped", { instance: capture.instance });
      guard();
      check(capture.samples.length === 2, "采集不完整，已停止");
      const result = verify(plan, capture);
      fs.writeFileSync(
        path.join(folder, "capture.json"),
        JSON.stringify(capture, null, 2),
        { flag: "wx" },
      );
      move(result.state, {
        firstDifference: result.firstDifference,
        failures: result.failures,
      });
      return {
        state,
        firstDifference: result.firstDifference,
        scans: result.scans,
        proposal: result.proposal,
      };
    },
  };
}

// Adapter contract for trusted hosts with instance-scoped control. No global STOP,
// no blind retry, no IP fallback. A timeout can never certify a stopped CPU.
async function executeTrial(folder, host) {
  const trial = openTrial(folder, await host.inventory());
  const decision = await host.authorize(trial.review);
  if (trial.approve(decision) !== "approved") return { state: trial.stage };
  const initial = await host.createNewStopped(trial.review);
  trial.register(initial);
  const id = initial.instance;
  await host.loadStopped(id, trial.review);
  trial.bind(await host.observe(id));
  let failure, stop;
  try {
    await host.run(id);
    trial.running(await host.observe(id));
    await trial.collect(() => host.readMonitor(id));
  } catch (e) {
    failure = e;
  } finally {
    try {
      await host.stop(id);
      stop = await host.observe(id);
    } catch (e) {
      throw new Error(
        "无法确认 STOP，请立即核对虚拟实例 " + id + " · " + e.message,
        { cause: failure || e },
      );
    }
  }
  try {
    const result = trial.stopped(stop);
    if (failure) throw failure;
    return result;
  } catch (e) {
    if (
      trial.stage !== "stopped" &&
      trial.stage !== "matched" &&
      trial.stage !== "conflict"
    )
      throw new Error("未确认目标 STOP，请核对 " + id, { cause: e });
    throw failure || e;
  }
}
module.exports = { openTrial, executeTrial };
