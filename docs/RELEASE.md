# LogicForge·序匠 v3.0.0-alpha.1

> AI 可以提出方案，但工程师保留决定权；自动化可以提高效率，但责任不能被自动化。

本次预发布面向试用 Agent 内核的开发者和自动化工程师。下载 **LogicForge-Agent-v3.0.0-alpha.1.zip** 并对照 SHA256SUMS.txt 校验。解压后使用 Node.js 22 或更新版本，在包根目录运行以下命令。

```powershell
node scripts/agent-demo.cjs
```

演示使用虚构数据，追踪一个包装计数变量的跨站来源。无需博图、模型账号或联网。真实工程采集需要 Windows、TIA Portal V21、Openness 权限和另行配置的本机 MCP。

## 能力与限制

- 可查读写、调用路径及 GET / PUT 来源候选，对照参考快照生成带完整差异、风险和回退说明的提案。
- 常规 run 在本机执行。mimo 是可选的付费模型入口，可能向模型发送工程片段。使用前须核实数据授权。
- MCP 仅提供查询和提案。通用文档限人工评审。限定统计修改与建块需工程师逐次批准，只在隔离副本执行，不支持在线下载。
- 六站 V21 离线基线实测 80 个块、643 个变量，6 台 PLC 编译均为 0 错误、0 警告。对照练习版定位到 2 个块、3 处网络差异。该结果依赖指定的参考版本。
- 本轮模型交互及批准后的写入链路使用模拟测试，未在真实副本导入候选稿。未验证实机行为或完整上位机逻辑。包内不含比赛工程、第三方 MCP 或模型凭据。

[内核手册](https://github.com/Wangjiapeng0630/LogicForge-PLC/blob/v3.0.0-alpha.1/docs/AGENT-V3.md) · [测试范围](https://github.com/Wangjiapeng0630/LogicForge-PLC/blob/v3.0.0-alpha.1/docs/AGENT-V3.md#验证范围) · [稳定桌面版 v2.1](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/tag/v2.1)

此版本为命令行预览。源码中的桌面端为 v2.2 开发版，本次未发布新的桌面安装器。
