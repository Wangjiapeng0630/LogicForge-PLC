#!/usr/bin/env node
"use strict";
// Synthetic fragments for the offline parser. Not a TIA project or importable PLC code.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { sha } = require("./fault-map.cjs");
const { scan } = require("./tia-review.cjs");
const { main } = require("./agent.cjs");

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
demo().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
