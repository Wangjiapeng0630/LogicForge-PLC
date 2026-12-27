const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const readline = require("node:readline");
const path = require("node:path");
const exec = promisify(execFile);

async function configuration() {
  const command =
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$file=Join-Path $env:USERPROFILE '.config/mimocode/mimocode.jsonc'; $config=Get-Content -Raw -Encoding UTF8 $file | ConvertFrom-Json; ConvertTo-Json -Compress -InputObject @($config.mcp.'tia-portal'.command)";
  let result;
  try {
    result = await exec("pwsh", ["-NoProfile", "-Command", command], {
      windowsHide: true,
      timeout: 8000,
    });
  } catch {
    // Standard Windows PowerShell can read the shipped MiMo configuration on a typical install.
    const fs = require("node:fs"),
      os = require("node:os");
    const str = fs.readFileSync(
      path.join(os.homedir(), ".config/mimocode/mimocode.jsonc"),
      "utf8",
    );
    const match = str.match(
      /"tia-portal"\s*:\s*\{[^}]*?"command"\s*:\s*(\[(?:[^"\]]|"(?:\\.|[^"\\])*")*\])/s,
    );
    if (!match) throw Error("无法读取 MiMoCode 的 tia-portal 启动配置。");
    result = { stdout: match[1] };
  }
  const argv = JSON.parse(result.stdout.trim());
  if (
    !Array.isArray(argv) ||
    !path.isAbsolute(argv[0]) ||
    path.basename(argv[0]).toLowerCase() !== "tiamcpserver.exe"
  )
    throw Error("需要配置使用本地 TiaMcpServer.exe 的 tia-portal 服务。");
  return argv;
}
async function withEngine(run) {
  const [exe, ...args] = await configuration();
  return session([exe, ...args, "--profile", "full"], run);
}
function executable(file) {
  if (
    !file ||
    !path.isAbsolute(file) ||
    path.basename(file).toLowerCase() !== "tiamcpserver.exe"
  )
    throw Error("请提供 TiaMcpServer.exe 的绝对路径");
  return file;
}
const offlineTools = new Set([
  "Bootstrap",
  "ConnectIsolated",
  "OpenProject",
  "GetState",
  "GetDevices",
  "GetSoftwareTree",
  "GetPlcTags",
  "GetCrossReferences",
  "ExportAsDocuments",
  "CloseProject",
  "Disconnect",
]);
async function withReader(run) {
  const location = process.env.LOGICFORGE_TIA_V21;
  if (location && !path.isAbsolute(location))
    throw Error("LOGICFORGE_TIA_V21 需要 V21 安装目录绝对路径");
  const [exe, ...args] = location
    ? [
        process.env.LOGICFORGE_READ_MCP,
        "--tia-portal-location",
        location,
        "--tia-major-version",
        "21",
      ]
    : await configuration();
  const file = executable(process.env.LOGICFORGE_READ_MCP || exe);
  return session(
    [file, ...args, "--profile", "full", "--read-only"],
    async (call, v) => {
      const [major, minor, patch] = v.split(".").map(Number);
      if (major !== 2 || minor !== 7 || !(patch >= 11))
        throw Error(
          "深度只读需要 2.7.11 以上的 2.7.x 服务。建议将 LOGICFORGE_READ_MCP 指向 2.7.13 的 V21 程序。",
        );
      return run((name, args) => {
        if (!offlineTools.has(name)) throw Error("只读采集拒绝 " + name);
        return call(name, args);
      }, v);
    },
  );
}
async function withNetwork(run) {
  const file = executable(process.env.LOGICFORGE_NETWORK_MCP);
  return session(
    [
      file,
      "--access-mode",
      "read-only",
      "--max-item-chars",
      "220000",
      "--max-document-chars",
      "540000",
    ],
    (call, v) => {
      if (!/^4\.8\./.test(v)) throw Error("通信适配器仅验证了 Czarnak 4.8.x");
      return run((name, args) => {
        if (
          name === "network_read" &&
          (args?.operations?.length !== 1 ||
            args.operations[0].operation !== "list_network_objects" ||
            args.operations[0].objectKinds?.join() !==
              "communicationConnection")
        )
          throw Error("只允许枚举通信连接");
        if (
          !["bind_project", "network_read", "get_project_status"].includes(name)
        )
          throw Error("通信采集拒绝 " + name);
        return call(name, args);
      }, v);
    },
  );
}
async function assemble(data, requestPage) {
  if (!data?.meta?.truncated) return data;
  const { exportId, totalLength } = data.meta;
  let body = data.message,
    meta = data.meta;
  if (
    !exportId ||
    typeof body !== "string" ||
    !Number.isSafeInteger(totalLength) ||
    totalLength < 1 ||
    totalLength > 8000000 ||
    meta.offset !== 0
  )
    throw Error("分页头不完整或返回量超限");
  for (let n = 0; !meta.eof; n++) {
    if (
      n >= 512 ||
      meta.nextOffset !== body.length ||
      body.length >= totalLength
    )
      throw Error("分页偏移不连续");
    const page = await requestPage({ exportId, offset: body.length });
    meta = page?.meta;
    if (
      meta?.exportId !== exportId ||
      meta.offset !== body.length ||
      meta.totalLength !== totalLength ||
      typeof page.message !== "string" ||
      !page.message.length ||
      page.message.length > totalLength - body.length
    )
      throw Error("分页句柄、长度或偏移不匹配");
    body += page.message;
  }
  if (meta.eof !== true || body.length !== totalLength)
    throw Error("分页未收齐");
  return JSON.parse(body);
}
async function session([exe, ...args], run) {
  const child = spawn(exe, args, {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const waiting = new Map();
  let seq = 0;
  function fail(error) {
    for (const cb of waiting.values())
      cb({ error: { message: error.message } });
    waiting.clear();
  }
  child.on("error", fail);
  child.on("exit", () => fail(Error("博图 MCP 已退出")));
  child.stdin.on("error", fail);
  const stream = readline.createInterface({ input: child.stdout });
  stream.on("line", (line) => {
    try {
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
    } catch {}
  });
  function request(method, params) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          waiting.delete(id);
          reject(Error("MCP 超时，请检查本机配置"));
        },
        method === "tools/call" ? 120000 : 15000,
      );
      waiting.set(id, (msg) => {
        clearTimeout(timer);
        waiting.delete(id);
        if (msg.error) reject(Error(msg.error.message));
        else resolve(msg.result);
      });
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    });
  }
  try {
    const hello = await request("initialize", {
      protocolVersion: "2025-06-18",
      clientInfo: { name: "LogicForge", version: "2.2.0" },
      capabilities: {},
    });
    child.stdin.write(
      '{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}\n',
    );
    async function call(name, args = {}, slice = false) {
      const r = await request("tools/call", { name, arguments: args });
      const raw = r.content?.map((c) => c.text).join("\n");
      let data = r.structuredContent ?? raw;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {}
      }
      if (
        !slice &&
        !r.isError &&
        [
          "GetPlcTags",
          "GetCrossReferences",
          "GetSoftwareTree",
          "GetDevices",
        ].includes(name)
      )
        data = await assemble(data, (args) => call("GetExport", args, true));
      if (
        name === "GetCrossReferences" &&
        !r.isError &&
        data?.complete === false &&
        Array.isArray(data.items)
      )
        return data;
      if (
        name === "CompileAndDiagnosePlc" &&
        Number.isInteger(data?.errorCount)
      )
        return data;
      if (
        r.isError ||
        data?.ok === false ||
        data?.success === false ||
        data?.meta?.success === false ||
        !data
      )
        throw Error(
          String(data?.message || raw || "MCP 未返回数据").slice(0, 1600),
        );
      return data;
    }
    return await run(call, hello.serverInfo.version);
  } finally {
    stream.close();
    child.stdin.end();
    if (child.exitCode === null && child.pid) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill();
          resolve();
        }, 1500);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}
module.exports = { withEngine, withReader, withNetwork, assemble };

if (require.main === module && process.argv[2] === "--check") {
  withEngine(async (run) => {
    const result = await run("Bootstrap");
    if (String(result.environment?.tiaVersionInUse) !== "21")
      throw Error("TIA version mismatch");
  }).catch(() => {
    process.exitCode = 1;
  });
}
