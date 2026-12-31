"use strict";
// Fictional fragments understood by the offline parser, never an importable project.
const { stations } = require("./investigate.cjs");
const { sha } = require("./fault-map.cjs");

function packagingLine() {
  const parsed = new Map(), links = [];
  const net = (text) => "NETWORK\n" + text + "\nEND_NETWORK\n";
  function block(id, name, raw) {
    const hash = sha(raw);
    parsed.set(hash, { raw });
    return {
      id, name, language: "LAD", hash, source: "memory/" + hash,
      route: id === "OB1" ? "entry" : "referenced",
    };
  }
  const tag = (name, offset) => ({ name, address: "%MW" + offset, dataType: "Int" });
  function math(op, a, b, out) {
    return net(`${op}(\n in1 := "${a}",\n in2 := "${b}",\n out => "${out}"\n)`);
  }
  const departments = ["供料", "装配", "检测", "分拣", "入库"];
  const plcs = departments.map((label, i) => {
    const plc = "PLC_" + (i + 1), device = "S7-1200 · " + label;
    const id = "10" + (i + 1);
    links.push({
      kind: "S7Connection", station: plc, device, partner: "PLC_6",
      id, name: label + "上报", valid: true,
    });
    const a = label + "一线", b = label + "二线", sum = label + "合计";
    return {
      plc, device,
      tags: [tag(a, 2), tag(b, 4), tag(sum, 6)],
      blocks: [
        block("OB1", "Main", net('"计数汇总"()') + net('"上传看板"()')),
        block("FC1", "计数汇总", math("Add", a, b, sum)),
        block("FC2", "上传看板", net(
          `"示例连接".PUT(ID := W#16#${id}, ADDR_1 := P#M${12 + 2 * i}.0 INT 1, SD_1 := P#M6.0 INT 1)`,
        )),
      ],
    };
  });
  plcs.push({
    plc: "PLC_6", device: "S7-1200 · 产量看板",
    tags: [
      ...departments.map((label, i) => tag(label + "数量", 12 + 2 * i)),
      tag("上班结转", 22), tag("累计产量", 24), tag("计划产量", 26), tag("剩余任务", 28),
    ],
    blocks: [
      block("OB1", "Main", net('"更新产量"()') + net('"计算余量"()')),
      block("FC1", "更新产量", math("Add", "入库数量", "上班结转", "累计产量")),
      block("FC2", "计算余量", math("Sub", "计划产量", "累计产量", "剩余任务")),
    ],
  });
  // No fabricated Openness evidence. This fixture only has source and a synthetic link table.
  for (const plc of plcs) plc.crossRefs = { complete: false, rows: [] };
  const data = { complete: true, plcs, connections: { items: links } };
  return {
    project: {
      sample: true, readOnly: true, name: "包装产线",
      gaps: ["虚构的六站数据，仅供离线练习。没有编译、仿真或现场运行记录。"],
      plcs: plcs.map((p) => ({
        name: p.plc, device: p.device, blocks: p.blocks.length, tags: p.tags.length,
      })),
    },
    stations: stations(null, "", { data, parsed }),
  };
}
module.exports = { packagingLine };
