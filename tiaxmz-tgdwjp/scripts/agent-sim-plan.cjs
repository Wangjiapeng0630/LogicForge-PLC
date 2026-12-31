"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, randomInt } = require("node:crypto");
const { requireThat: check, save, json } = require("./repair-core.cjs");
const { sha } = require("./fault-map.cjs");

// LF_Proof is a five-scan, single-pulse test. A v1 recording has a fixed stimulus.
function stimulus(plan) {
  const legacy = plan.profile === "LF_Proof/v1";
  check(legacy || plan.profile === "LF_Proof/v2", "未知仿真试验");
  const { rise, fall, good } = legacy
    ? { rise: 2, fall: 4, good: [2, 3, 4, 4, 5] }
    : plan.stimulus || {};
  check(
    Number.isInteger(rise) &&
      Number.isInteger(fall) &&
      rise >= 2 &&
      fall <= 5 &&
      fall - rise >= 2,
    "需包含初态、上升、保持及下降",
  );
  check(
    Array.isArray(good) &&
      good.length === 5 &&
      good.every(
        (x, i) =>
          Number.isInteger(x) && x >= 0 && x <= 10 && (!i || x >= good[i - 1]),
      ) &&
      good[rise - 1] !== good[fall - 1],
    "需提供五个非递减计数，两个沿的计数须不同",
  );
  const rows = good.map((x, i) => ({
    scan: i + 1,
    signal: i + 1 >= rise && i + 1 < fall,
    good: x,
    total: 10,
  }));
  return { rise, fall, rows };
}
function render(plan) {
  if (plan.profile === "LF_Chain/v1")
    return require("./agent-chain.cjs").render(plan);
  const { rise, fall, rows } = stimulus(plan);
  check(
    plan.profile === "LF_Proof/v2" &&
      /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(plan.plc) &&
      typeof plan.plc === "string" &&
      Number.isInteger(plan.stamp) &&
      plan.stamp > 0 &&
      plan.stamp <= 2147483647,
    "测试站名或标记无效",
  );
  const body = [
    'ORGANIZATION_BLOCK "' + plan.plc + ' Main"',
    "{ S7_Optimized_Access := 'TRUE' }",
    "VERSION : 0.1",
    "BEGIN",
    '    IF "LF_Scan" = 0 THEN',
    '        "LF_Bit_Ref" := FALSE;',
    '        "LF_Bit_Mut" := FALSE;',
    '        "LF_Value_Ref" := 25.0;',
    '        "LF_Value_Mut" := 25.0;',
    '        "LF_Stamp" := 0;',
    "    END_IF;",
    '    IF ("LF_Scan" >= 0) AND ("LF_Scan" < 5) THEN',
    '        "LF_Scan" := "LF_Scan" + 1;',
    '        "LF_Enable" := TRUE;',
    '        "LF_Signal" := ("LF_Scan" >= ' +
      rise +
      ') AND ("LF_Scan" < ' +
      fall +
      ");",
    '        "LF_Total" := 10;',
    '        CASE "LF_Scan" OF',
    ...rows.map(
      (r) => "            " + r.scan + ': "LF_Good" := ' + r.good + ";",
    ),
    "        END_CASE;",
    '        "LF_Ref"();',
    '        "LF_Mut"();',
    '        CASE "LF_Scan" OF',
    ...rows.map(
      ({ scan: n }) =>
        "            " +
        n +
        ': "LF_A' +
        n +
        '" := "LF_Value_Ref"; "LF_B' +
        n +
        '" := "LF_Value_Mut";',
    ),
    "        END_CASE;",
    '        IF "LF_Scan" = 5 THEN',
    '            "LF_Stamp" := ' + plan.stamp + ";",
    "        END_IF;",
    "    END_IF;",
    "END_ORGANIZATION_BLOCK",
    "",
  ];
  return body.join("\r\n");
}
function fingerprint(plan) {
  return sha(JSON.stringify(plan));
}
function prepare(file, target, evidence) {
  const config = json(file);
  const plan = {
    profile: "LF_Proof/v2",
    runId: randomUUID(),
    stamp: randomInt(10000000, 2147483647),
  };
  for (const k of [
    "plc",
    "block",
    "network",
    "term",
    "signal",
    "memory",
    "enable",
    "numerator",
    "denominator",
    "inactive",
  ])
    plan[k] = config[k];
  plan.stimulus = config.stimulus ?? {
    rise: 3,
    fall: 5,
    good: [1, 2, 4, 6, 8],
  };
  for (const k of ["normal", "fault"]) {
    const snapshot = fs.realpathSync.native(
      path.resolve(path.dirname(file), config[k].snapshot),
    );
    plan[k] = { snapshot, index: config[k].index };
  }
  if (evidence) plan.designHash = sha(JSON.stringify(evidence, null, 2));
  const source = render(plan);
  plan.sourceHash = sha(source);
  // Test the bindings on both models before creating a file or requesting a run.
  const preflight = require("./agent-sim.cjs").predict(plan);
  check(
    preflight.state === "matched",
    "快照未通过预演 " + preflight.failures.join(" / "),
  );
  const dir = require("./agent-execute.cjs").destination(
    { snapshot: plan.normal.snapshot, reference: plan.fault },
    target,
  );
  if (evidence) save(path.join(dir, "design.json"), evidence);
  save(path.join(dir, "plan.json"), plan);
  fs.writeFileSync(path.join(dir, "bench.scl"), source, { flag: "wx" });
  const preview = {
    state: "preview",
    source: "synthetic",
    runId: plan.runId,
    stamp: plan.stamp,
    planId: fingerprint(plan),
    sourceHash: plan.sourceHash,
    scans: preflight.scans,
    proposal: preflight.proposal,
    limits: "合成预演，无运行证据或执行权限。",
  };
  save(path.join(dir, "preview.json"), preview);
  return preview;
}
module.exports = { stimulus, render, prepare, fingerprint };
