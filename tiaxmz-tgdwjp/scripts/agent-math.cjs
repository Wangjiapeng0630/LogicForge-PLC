"use strict";
// Mathematical hypotheses only. Never evaluate snapshot text as host code.
const { requireThat: check } = require("./repair-core.cjs");
const literal = /^[+-]?\d+(?:\.\d+)?$/;
function operand(p) {
  if (literal.test(p.value) && Number.isFinite(Number(p.value)))
    return { number: Number(p.value) };
  if (
    p.symbol &&
    /^"[^"]+"(?:(?:\.[\p{L}\p{N}_]+)*|\."[^".\r\n]+")$/u.test(p.value) &&
    p.value.replaceAll('"', "") === p.symbol
  )
    return { symbol: p.symbol };
  throw Error("不支持的操作数 " + p.value);
}
function formula(op) {
  check(op, "无法识别写入指令");
  const pins = new Map();
  for (const p of op.pins) {
    const k = p.pin.toUpperCase();
    check(!pins.has(k), "重复的输入引脚");
    pins.set(k, operand(p));
  }
  const name = op.operator.toLowerCase();
  const sign = new Map([
    ["add", "+"],
    ["sub", "-"],
    ["mul", "*"],
    ["div", "/"],
  ]).get(name);
  if (name === "move" && pins.size === 1 && pins.has("IN"))
    return pins.get("IN");
  if (sign && pins.size === 2 && pins.has("IN1") && pins.has("IN2"))
    return { sign, left: pins.get("IN1"), right: pins.get("IN2") };
  const expr = op.expression;
  check(
    name === "calculate" && expr && expr.length <= 512,
    "不支持的指令或表达式",
  );
  const tokens = expr.match(/IN\d+|\d+(?:\.\d+)?|[^\s]/gi) || [];
  check(tokens.length <= 128, "表达式过长");
  let i = 0;
  function primary() {
    const t = tokens[i++];
    if (t === "(") {
      const sub = sum();
      check(tokens[i++] === ")", "缺少右括号");
      return sub;
    }
    if (literal.test(t)) return operand({ value: t });
    const pin = pins.get(t?.toUpperCase());
    check(pin, "表达式含未知引脚或语法");
    return pin;
  }
  function chain(next, ops) {
    let left = next();
    while (ops.includes(tokens[i]))
      left = { left, sign: tokens[i++], right: next() };
    return left;
  }
  const product = () => chain(primary, ["*", "/"]);
  const sum = () => chain(product, ["+", "-"]);
  const tree = sum();
  check(i === tokens.length, "表达式含未解析部分");
  return tree;
}
function calculate(tree, get) {
  if (tree.symbol) return get(tree.symbol);
  if (tree.number !== undefined) return tree.number;
  const a = calculate(tree.left, get),
    b = calculate(tree.right, get);
  check(tree.sign !== "/" || b !== 0, "分母为零，需核对保护条件");
  const value =
    tree.sign === "+"
      ? a + b
      : tree.sign === "-"
        ? a - b
        : tree.sign === "*"
          ? a * b
          : a / b;
  check(Number.isFinite(value), "结果超出数值范围");
  return value;
}
function simulate(edges, sample) {
  const steps = [],
    used = new Set(),
    active = new Set();
  const inputs = sample?.inputs;
  try {
    check(
      inputs &&
        typeof inputs === "object" &&
        !Array.isArray(inputs) &&
        Object.values(inputs).every(Number.isFinite),
      "样本输入必须是有限数值",
    );
    for (const k of ["expected", "observed"])
      check(
        !Object.hasOwn(sample, k) || Number.isFinite(sample[k]),
        "期望和观测必须是有限数值",
      );
    const roots = [
      ...new Set(edges.filter((e) => !e.depth).map((e) => e.symbol)),
    ];
    check(roots.length === 1, "未确认唯一写入目标");
    const memo = new Map();
    function get(symbol) {
      if (memo.has(symbol)) return memo.get(symbol);
      const writers = edges.filter((e) => e.symbol === symbol);
      if (Object.hasOwn(inputs, symbol)) {
        check(
          symbol !== roots[0] && !writers.some((e) => e.operation),
          "不能用样本覆盖计算节点 " + symbol,
        );
        used.add(symbol);
        return inputs[symbol];
      }
      check(!active.has(symbol), "循环依赖 " + symbol);
      const normal = writers.filter(
        (e) => !(e.operation?.reset && e.operator.toLowerCase() === "move"),
      );
      check(
        normal.length === 1 && normal[0].operation,
        "缺少输入或存在不明确的写入 " + symbol,
      );
      const e = normal[0];
      check(
        !e.ambiguous && !e.route.startsWith("未确认"),
        "未确认调用路径 " + symbol,
      );
      active.add(symbol);
      const value = calculate(formula(e.operation), get);
      active.delete(symbol);
      memo.set(symbol, value);
      steps.push({ symbol, value, id: e.id, n: e.n });
      return value;
    }
    const value = get(roots[0]);
    const unused = Object.keys(inputs).filter((x) => !used.has(x));
    const result = { value, steps, unused };
    for (const key of ["observed", "expected"])
      if (Object.hasOwn(sample, key)) {
        result[key] = sample[key];
        result[key + "Delta"] = value - sample[key];
        check(Number.isFinite(result[key + "Delta"]), "差值超出范围");
      }
    return result;
  } catch (e) {
    return { unknown: e.message };
  }
}
module.exports = { formula, simulate, calculate };
