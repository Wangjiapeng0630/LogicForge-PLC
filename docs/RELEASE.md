# LogicForge·序匠 v3.0.0-alpha.10 | 桌面 Agent 诊断与历史复核

> AI 可以提出方案，但工程师保留决定权；自动化可以提高效率，但责任不能被自动化。

现在可以在桌面直接询问「Yield 晚一拍，清零后看不出差异」，核对相关网络的读写顺序，查看哪些假设与样本矛盾。已有可用的 PLCSIM V18 记录时，桌面还会重算每次扫描并检查记录完整性。

## 下载与试用

- **Windows 桌面** · [LogicForge-Desktop-v3.0.0-alpha.10-Windows.zip](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/download/v3.0.0-alpha.10/LogicForge-Desktop-v3.0.0-alpha.10-Windows.zip)。准备 .NET 8 Desktop Runtime 和 Node.js 22+，解压到新目录，启动 `LogicForge.exe`。桌面沿用 v2.2 预览 1，版本标识中有 Agent α10。
- **命令行** · [LogicForge-Agent-v3.0.0-alpha.10.zip](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/download/v3.0.0-alpha.10/LogicForge-Agent-v3.0.0-alpha.10.zip)。用 Node.js 22+ 在包根目录执行 `node scripts/agent-demo.cjs design-chain`。
- [SHA256SUMS.txt](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/download/v3.0.0-alpha.10/SHA256SUMS.txt) 可核对文件摘要。便携包未签名。本次是预发布，稳定版仍为 [v2.1](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/tag/v2.1)。

在首页点「Agent 诊断」，选 `demo/index.json`。站点填 `Demo`，问题填「Yield 晚一拍，清零后看不出差异」，添加 `demo/probes.json` 后运行本机诊断。两个包都附虚构快照。此示例无需博图、MiMo 或工程文件。

## 验证范围

- 本机 179 项自动化测试通过。另通过 WPF 窗口及隔离安装、升级、备份和回滚检查。
- 复核三轮已有 V18 记录。alpha.8 和 alpha.9 相符，alpha.6 缺少审批时的 XML 摘要，标为部分复核。未新增仿真或实机测试。
- 当前 Agent 诊断入口只分析本机文件。设计试验生成合成预期，不能代替实测。无自动装载或运行入口。其他云端功能仍需另行配置并核对工程数据授权。
- 包中不含比赛工程、原始采集记录、第三方 MCP、模型凭据或 PLC 驱动。

[桌面使用手册](https://github.com/Wangjiapeng0630/LogicForge-PLC/blob/v3.0.0-alpha.10/desktop/README.md) · [Agent 内核手册](https://github.com/Wangjiapeng0630/LogicForge-PLC/blob/v3.0.0-alpha.10/docs/AGENT-V3.md) · [测试报告](https://github.com/Wangjiapeng0630/LogicForge-PLC/blob/v3.0.0-alpha.10/docs/TEST-REPORT-alpha.10.md) · [更新记录](https://github.com/Wangjiapeng0630/LogicForge-PLC/blob/v3.0.0-alpha.10/CHANGELOG.md)
