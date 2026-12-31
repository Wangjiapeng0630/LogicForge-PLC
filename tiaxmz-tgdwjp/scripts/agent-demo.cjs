#!/usr/bin/env node
"use strict";
// Synthetic fragments for the offline parser. Not a TIA project or importable PLC code.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { sha } = require("./fault-map.cjs");
const { scan } = require("./tia-review.cjs");
const { main } = require("./agent.cjs");

// Fictional station, only for the offline parser. No project files or PLC transport.
function chainExample(dir, options = {}) {
  const network = (...lines) =>
    [
      "NETWORK",
      "RUNG wire#powerrail",
      ...lines,
      "END_RUNG",
      "END_NETWORK",
      "",
    ].join("\n");
  const a = network('"RateBlock"()'),
    b = network('"CountBlock"()');
  const main = options.main ?? a + b;
  const calc = network(
    'Contact( "Cycle" )',
    '"Gate".TOF(\n pt := T#200ms,\n et =>\n)',
    "{",
    ' S7_Expression := "IN3 / (IN1 + IN2) * IN4"',
    "}",
    'Calculate(\n in1 := "Reject",\n in2 := "Accept",\n in3 := "Pieces",\n in4 := 100.0,\n out => "Yield"\n)',
  );
  const reset = network(
    'Contact( "Reset" )',
    'Move(\n in := 0.0,\n out1 => "Yield"\n)',
  );
  const sum = network(
    'Add(\n in1 := "North",\n in2 := "South",\n out => "Pieces"\n)',
  );
  const blocks = [
    ["OB1", "Main", main],
    ["FC27", "RateBlock", options.consumer ?? calc + reset],
    ["FC36", "CountBlock", options.producer ?? sum],
  ].map(([id, name, text]) => {
    const source = id + ".s7dcl";
    fs.writeFileSync(path.join(dir, source), text);
    return {
      id,
      name,
      source,
      language: "LAD",
      hash: sha(text),
      route: id === "OB1" ? "entry" : "referenced",
      ...scan(text),
    };
  });
  const plc = {
    plc: "Demo",
    device: "Demo rack",
    partial: false,
    blocks,
    crossRefs: { complete: true, rows: [] },
    tags: [
      { name: "Yield", address: "%MD104", dataType: "Real" },
      { name: "Pieces", address: "%MD108", dataType: "DInt" },
    ],
  };
  fs.writeFileSync(
    path.join(dir, "index.json"),
    JSON.stringify({
      schema: 1,
      version: "21",
      project: "Demo",
      complete: true,
      plcs: [plc],
      gaps: [],
    }),
  );
  return { a, b, calc, reset, sum };
}
async function demo() {
  const fault = process.argv[2] === "diagnose";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "logicforge-demo-"));
  function station(plc, tags, code) {
    const source = plc + ".s7dcl";
    fs.writeFileSync(path.join(dir, source), code);
    return {
      plc,
      device: plc + " rack",
      tags: tags.map(([name, address]) => ({ name, address, dataType: "Int" })),
      partial: false,
      crossRefs: { complete: true, rows: [] },
      blocks: [
        {
          id: "OB1",
          name: "Main",
          language: "LAD",
          source,
          hash: sha(code),
          route: "entry",
          ...scan(code),
        },
      ],
    };
  }
  try {
    if (process.argv[2] === "design-chain") {
      const folder = path.join(dir, "snapshot");
      fs.mkdirSync(folder);
      chainExample(folder);
      const preview = require("./agent-chain.cjs").prepare(
        folder,
        path.join(dir, "out"),
      );
      if (preview.state !== "preview") throw Error(preview.reason);
      const { read, sources, later, input, term } = preview.selected;
      console.log(
        "合成预演，未运行仿真。",
        read.block,
        "先读取",
        input,
        sources[0].block,
        "随后更新。",
        term,
        "还会在",
        later[0].block,
        "N" + later[0].network,
        "被清零。",
      );
      console.table(
        preview.scans.map(
          ({ scan, expectedSum, expectedBefore, expectedAfter, role }) => ({
            scan,
            expectedSum,
            expectedBefore,
            expectedAfter,
            role,
          }),
        ),
      );
      return;
    }
    if (process.argv[2] === "design-sim") {
      // Invented paired FCs. Only exercise local design and prediction.
      const fragment = (body) =>
        [
          "NETWORK",
          "RUNG wire#powerrail",
          body,
          "END_RUNG",
          "END_NETWORK",
          "",
        ].join("\n");
      function snapshot(edge) {
        const folder = path.join(dir, edge);
        fs.mkdirSync(folder);
        const code = fragment(
          [
            edge + "_Contact(",
            ' operand := "Pulse",',
            ' bit := "Memo"',
            ")",
            'Contact( "Enabled" )',
            "{",
            ' S7_Expression := "IN1 / IN2 * IN3"',
            "}",
            "Calculate(",
            ' in1 := "Accepted",',
            ' in2 := "Checked",',
            " in3 := 100.0,",
            ' out => "Rate"',
            ")",
          ].join("\n"),
        );
        const blocks = [fragment('"Inspect"()'), code].map((text, i) => {
          const id = i ? "FC12" : "OB1",
            source = id + ".s7dcl";
          fs.writeFileSync(path.join(folder, source), text);
          return {
            id,
            source,
            name: i ? "Inspect" : "Main",
            language: "LAD",
            hash: sha(text),
            route: i ? "referenced" : "entry",
            ...scan(text),
          };
        });
        const plc = {
          plc: "Demo",
          device: "Demo rack",
          partial: false,
          blocks,
          crossRefs: { complete: true, rows: [] },
          tags: [{ name: "Rate", address: "%MD100", dataType: "Real" }],
        };
        fs.writeFileSync(
          path.join(folder, "index.json"),
          JSON.stringify({
            schema: 1,
            version: "21",
            project: "Demo",
            complete: true,
            plcs: [plc],
            connections: {
              items: [
                {
                  name: "DemoLink",
                  station: plc.plc,
                  device: plc.device,
                  partner: "Display",
                  kind: "S7Connection",
                  id: "105",
                  valid: true,
                },
              ],
            },
            gaps: ["Synthetic example only"],
          }),
        );
        return folder;
      }
      const preview = require("./agent-sim-design.cjs").designSimulation(
        snapshot("N"),
        snapshot("P"),
        path.join(dir, "out"),
      );
      console.log(
        "离线合成预演 · " +
          preview.plc +
          " " +
          preview.block +
          " N" +
          preview.network +
          " · " +
          preview.term,
      );
      console.table(
        preview.scans.map(({ scan, signal, good, total, normal, fault }) => ({
          scan,
          signal,
          good,
          total,
          normal,
          fault,
        })),
      );
      console.log(preview.limits);
      return;
    }
    const pack = station(
      "Pack",
      [
        ["Blue", "%MW2"],
        ["Green", "%MW4"],
        ["Packed", "%MW6"],
      ],
      [
        "NETWORK",
        "Add(",
        ' in1 := "Blue",',
        fault ? ' in2 := "Blue",' : ' in2 := "Green",',
        ' out => "Packed"',
        ")",
        "END_NETWORK",
        "NETWORK",
        '"Demo".PUT(ID := W#16#105, ADDR_1 := P#M20.0 INT 1, SD_1 := P#M6.0 INT 1)',
        "END_NETWORK",
      ].join("\n"),
    );
    const display = station(
      "Display",
      [["DisplayCount", "%MW20"]],
      "NETWORK\nEND_NETWORK",
    );
    const snapshot = {
      schema: 1,
      version: "21",
      project: "包装线演示",
      complete: true,
      mode: "offline-read",
      gaps: ["虚构快照，未编译，不可导入。"],
      plcs: [pack, display],
      connections: {
        items: [
          {
            kind: "S7Connection",
            id: "105",
            station: pack.plc,
            device: pack.device,
            partner: display.plc,
            name: "DemoLink",
            valid: true,
          },
        ],
      },
    };
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(snapshot));
    await main(
      fault
        ? ["diagnose", dir, "Display 的 %MW20 箱数只跟着蓝箱变，绿箱增加时不变"]
        : ["trace", dir, "Display 的 %MW20 从哪里来？"],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
module.exports = { chainExample };
if (require.main === module)
  demo().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
