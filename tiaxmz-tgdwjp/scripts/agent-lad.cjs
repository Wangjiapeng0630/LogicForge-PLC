"use strict";
// Small, fail-closed reader for numbered LAD document exports. Wires belong to
// ONE network. An END_RUNG feeder is not a new unconditional network.
const { requireThat: check } = require("./repair-core.cjs");
const { formula } = require("./agent-math.cjs");
const rail = "wire#powerrail";
const wire = /^wire#w\d+$/;
const symbol = (value) => {
  check(
    /^"[^"]+"(?:(?:\.[\p{L}\p{N}_]+)*|\."[^".\r\n]+")$/u.test(value),
    "无法识别符号 " + value,
  );
  return value.replaceAll('"', "");
};
function ms(value) {
  const m = value?.match(/^T#(\d+(?:\.\d+)?)(ms|s|m|h)$/i);
  check(m, "仅支持固定、单单位的时间常量");
  const result =
    Number(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2].toLowerCase()];
  check(
    Number.isInteger(result) && result >= 0 && result <= 2147483647,
    "时间超出支持范围",
  );
  return result;
}
function parseNetwork({ plc, id, n, source, evidence }) {
  const lines = source
    .split("\n")
    .map((row) => {
      const m = row.match(/^(\d+) (.*)$/);
      check(m, "网络缺少行号");
      return { line: Number(m[1]), text: m[2].trim() };
    })
    .filter((l) => l.text);
  check(
    lines.length <= 2000 &&
      lines.shift()?.text === "NETWORK" &&
      lines.pop()?.text === "END_NETWORK",
    "需要完整的有限 LAD 网络",
  );
  const taps = new Map(),
    feeds = new Map(),
    actions = [],
    edges = [],
    timers = [];
  const location = (line) => ({ plc, id, n, line, evidence });
  let gate = null,
    expression,
    hadAction = false;
  function attach(item) {
    gate = { and: [gate, item] };
  }
  function statement() {
    const row = lines.shift();
    check(row, "指令未闭合");
    return row.text;
  }
  while (lines.length) {
    const { line, text } = lines.shift();
    const begin = text.match(/^RUNG (wire#\w+)$/);
    if (begin) {
      check(!gate, "梯级嵌套");
      gate = begin[1] === rail ? { power: true } : { tap: begin[1] };
      hadAction = false;
      continue;
    }
    check(gate, "梯级外存在未知逻辑 " + text);
    const end = text.match(/^END_RUNG(?: (wire#w\d+))?$/);
    if (end) {
      check(!expression, "算式未绑定");
      if (end[1]) {
        check(!hadAction, "支路使能含未解析的指令结果");
        const list = feeds.get(end[1]) || [];
        list.push(gate);
        feeds.set(end[1], list);
      }
      gate = null;
      continue;
    }
    if (wire.test(text)) {
      check(!hadAction && !taps.has(text), "存在重复或无法确定的分支接点");
      gate = { join: text, left: gate };
      taps.set(text, gate);
      continue;
    }
    if (text === "{") {
      check(!expression, "重复算式");
      while (true) {
        const t = statement();
        if (t === "}") break;
        if (/^S7_Templates\s*:=\s*"[^"]*"\s*;?$/.test(t)) continue;
        const m = t.match(/^S7_Expression\s*:=\s*"([^"]+)"\s*;?$/);
        check(m && !expression, "无法解析 LAD 属性");
        expression = m[1];
      }
      continue;
    }
    const contact = text.match(/^(I_)?Contact\(\s*("[^"]+")\s*\)$/);
    if (contact) {
      check(!hadAction && !expression, "无法确定触点条件");
      attach({ contact: symbol(contact[2]), negated: !!contact[1], line });
      continue;
    }
    const call = text.match(/^(?:"([^"]+)"\.)?(\w+)\s*\($/);
    check(call, "未支持的 LAD 行 " + line + " " + text);
    const [, instance, op] = call;
    const pins = new Map(),
      outputs = [];
    while (true) {
      const t = statement();
      if (t === ")") break;
      const m = t.match(/^(\w+)\s*(:=|=>)\s*(.*?)\s*,?$/);
      check(
        m && !pins.has(m[1]) && !outputs.some((o) => o.pin === m[1]),
        "引脚非法或重复 " + t,
      );
      if (m[2] === "=>")
        outputs.push({ pin: m[1], name: m[3] ? symbol(m[3]) : null });
      else pins.set(m[1], m[3]);
    }
    const loc = location(line);
    if (/^[PN]_Contact$/.test(op)) {
      check(
        !hadAction &&
          !instance &&
          !expression &&
          !outputs.length &&
          pins.size === 2,
        "边沿指令位置或引脚不受支持",
      );
      const edge = {
        ...loc,
        edge: symbol(pins.get("operand")),
        memory: symbol(pins.get("bit")),
        rising: op === "P_Contact",
      };
      edges.push(edge);
      attach(edge);
      continue;
    }
    if (op === "TONR" || op === "TOF") {
      check(
        !expression &&
          !hadAction &&
          instance &&
          pins.size === (op === "TONR" ? 2 : 1) &&
          outputs.every((o) => o.pin === "et"),
        "不支持的定时器接线",
      );
      const reset = pins.get("r");
      if (op === "TONR") check(wire.test(reset), "定时器复位不是可解析的接线");
      const preset = ms(pins.get("pt"));
      check(preset > 0, "需要正预置时间");
      const timer = {
        ...loc,
        op,
        instance,
        preset,
        gate,
        reset: reset ? { feed: reset } : null,
        outputs,
      };
      timers.push(timer);
      actions.push(timer);
      gate = { timer: instance };
      hadAction = true;
      continue;
    }
    check(
      !instance &&
        /^(Move|Calculate|Div|Mul|Add|Sub)$/.test(op) &&
        outputs.length &&
        outputs.every((o) => /^out\d*$/.test(o.pin) && o.name),
      "未支持的运算 " + op,
    );
    check((op === "Calculate") === !!expression, "算式与指令不匹配");
    const args = [...pins].map(([pin, v]) => {
      const value = /^T#/i.test(v) ? String(ms(v)) : v;
      return {
        pin,
        value,
        symbol: value.startsWith('"') ? symbol(value) : undefined,
      };
    });
    const tree = formula({ operator: op, pins: args, expression });
    actions.push({ ...loc, op, tree, gate, outputs });
    expression = undefined;
    hadAction = true;
  }
  check(!gate && !expression, "网络未完整闭合");
  check(
    actions.length && edges.every((e) => e.edge !== e.memory),
    "网络无可用操作或边沿位自引用",
  );
  // Resolve control flow only after collecting every feeder, including those
  // serialized after their consumer. Reject cycles and disconnected feeds.
  const used = new Set();
  let budget = 2048;
  function expand(x, depth = 0) {
    check(x && --budget >= 0 && depth < 64, "接线缺失、循环或过深");
    const sub = (v) => expand(v, depth + 1);
    if (x.tap) return sub(taps.get(x.tap));
    if (x.join || x.feed) {
      const name = x.join || x.feed;
      const paths = feeds.get(name) || [];
      used.add(name);
      const any = [...(x.left ? [x.left] : []), ...paths];
      check(any.length, "复位接线缺少来源");
      return { or: any.map(sub) };
    }
    if (x.and) return { and: x.and.map(sub) };
    return x;
  }
  for (const a of actions) {
    a.gate = expand(a.gate);
    if (a.reset) a.reset = expand(a.reset);
  }
  check(
    [...feeds.keys()].every((k) => used.has(k)),
    "未解析的梯级分支",
  );
  return { actions, edges, timers };
}
module.exports = { parseNetwork };
