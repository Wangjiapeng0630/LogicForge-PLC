# LogicForge·序匠 | Agent 内核 v3.0.0-alpha.10 预发布

> AI 可以提出方案，但工程师保留决定权；自动化可以提高效率，但责任不能被自动化。

[桌面包](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/download/v3.0.0-alpha.10/LogicForge-Desktop-v3.0.0-alpha.10-Windows.zip) · [命令行包](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/download/v3.0.0-alpha.10/LogicForge-Agent-v3.0.0-alpha.10.zip) · [测试报告](TEST-REPORT-alpha.10.md) · [校验文件](https://github.com/Wangjiapeng0630/LogicForge-PLC/releases/download/v3.0.0-alpha.10/SHA256SUMS.txt)

本次将内核接入桌面端。源码内桌面和安装器仍标为 v2.2，已发布的稳定桌面版为 v2.1。可在 Node.js 22+ 上对已有快照做追踪、对照和提案。重新读取工程、编译或执行还需要 Windows、TIA Portal V21、Openness 权限和本地 MCP。安装路径和服务版本见[桌面手册](../desktop/README.md)。第三方软件没有打包。

## alpha.10 桌面接入与历史证据

[桌面使用方法](../desktop/README.md#本机-agent-诊断与历史复核) · 从源码可运行 `dotnet run --project desktop/LogicForge.csproj -c Release`，需 .NET 8 SDK。独立进程 `desk-agent.cjs` 从标准输入接收一次 JSON 请求。仅处理本机诊断、生成合成预演、复核历史记录三种操作，不透传任意命令、模型或 MCP 请求。桌面退出或任务超时会终止该子进程。

- 诊断沿用 `agent-core` 的证据和反例规则，同时查找 OB1 读写顺序。输入有歧义或依赖不足时保留待核对项。若已有唯一目标，复核记录可关联诊断文件摘要、问题、站点和变量。独立选择记录时仅复核该次试验。
- 复核支持 `LF_Proof/v2` 和 `LF_Chain/v1`。从本机快照、试验设计、测试入口和两次原始读数重新计算。逐项比较计划标识、历史实例名单、审批与 STOP 事件顺序、V18 源网络及重开导出的 XML。不依赖上一次的结论文件。部分早期记录缺少审批时的 XML 摘要，只给部分复核，撤下修改提案。文件一致性不能代替独立来源认证。
- 本轮仅在 WPF 中复核已有记录。alpha.6 的两次读数可重算，审批摘要缺失。alpha.8 的触发沿试验首次分歧在第 2 次。alpha.9 的跨块试验在第 1、2、5 次区分了读写先后，第 3 次合计不变，第 4 次清零后均为 0。后两轮导出和事件记录相符。分析用的是升级后的 V21 快照，V18 证据来自隔离试验的历史导出。没有新增副本、装载或仿真。结果不涵盖整线时序、实际通信、传感器、定时器延迟或硬件运行。
- 运行 `npm test -- --full --windows` 可检查离线用例、窗口和隔离安装。仓库只提供虚构测试数据，不分发比赛工程或采集目录。

### 用预发布包复现

两个包的 `demo/` 均由虚构程序生成。桌面操作见[第一次试用](../desktop/README.md#第一次试用)。命令行包在解压目录执行 `node scripts/agent.cjs diagnose ./demo "Yield 晚一拍" Demo`。下文的 `scripts/` 指命令行包，桌面包的脚本在 `skill/scripts/`，源码脚本在 `tiaxmz-tgdwjp/scripts/`。本文中的宿主工具面向开发者，需使用命令行包或源码。Windows 用户如遇到历史复核脚本权限问题，请联系管理员核实执行策略和文件来源。

## alpha.9 跨块调用顺序与后写覆盖

**先用虚构的两个 FC 做离线预演。** 只需 Node.js 22+。以下命令在便携包根目录执行。源码目录中将 `scripts/` 改为 `tiaxmz-tgdwjp/scripts/`。示例会清理临时结果。第二条命令使用自己的索引并保留结果。

```powershell
node scripts/agent-demo.cjs design-chain
node scripts/agent.cjs design-chain ./baseline ./review
```

`design-chain` 读取一个现有的 LAD 快照，按站点和符号连接直接算术依赖，再按 OB1 中的调用顺序和块内网络顺序排列。它只处理 OB1 或从 OB1 无条件单次直调的 FC。最多 128 个候选，每个候选最多 160 次只读查询。末尾可加站名缩小范围。检查 `review/chains.json` 的 links、unresolved、eligible。先读后写只说明可能读到旧值，条件写不保证每次扫描都更新。遗漏的符号、别名、间接写、并发 OB 和跨站同步仍需另查。

目前只有唯一符合“先计算百分比、同块跟随条件清零、后续另一 FC 无条件求和”的路径才会生成 `trial/`。它包含设计依据、计划、变量表、入口草稿和合成预演。无候选或存在歧义时会保留分析并返回 needs_input。五次激励是固定试验模板，预演不能充当运行记录。不会调用模型、修改工程或连接设备。

### V18 副本实测

在六站 V21 快照的 108 个输出候选中，71 个可以建模，37 个暂不能建模。找到 6 条直接数据依赖，其中 1 条符合试验模板。在同源的 V18 工程副本上核对原 OB1 和两个 FC 的相关网络。OB1 N8 先调用 FC8，FC8 N2 读合计计算百分比，N3 可能写零。OB1 N9 随后调用 FC9，FC9 N2 才更新合计。没有对完整工程做跨版本等价性证明。

隔离副本用 FC92 计算 A，FC91 更新合计，FC93 再计算 B。A、B 各自保留清零网络。初始合计 1，分母固定为 8 + 2。原始计数器、通信和定时使能未接入。编译及保存重开复编均为 0 错误、0 警告。S7-PLCSIM V18 虚拟 1214C 运行一次，26 个变量在两次读取中一致，15 个锁存值与预演一致，实例已确认 STOP。

| 扫描 | 合计实测 | A 先计算 | B 先求和 | 判别作用 |
| --- | ---: | ---: | ---: | --- |
| 1 | 2 | 10% | 20% | 首次分歧 |
| 2 | 3 | 20% | 30% | 持续变化 |
| 3 | 3 | 30% | 30% | 合计不变，无法区分顺序 |
| 4 | 5 | 0% | 0% | 后写清零掩盖差异 |
| 5 | 6 | 50% | 60% | 撤销清零后再次分歧 |

第 1、2、5 次排除“两路均取本次合计”和“两路均取上次合计”。第 4 次排除“不清零”的对照。清零前的 30% 和 50% 是计算预期，未直接锁存。双读验证同一次运行的稳定结果，没有测扫描耗时。真实工程是否需要同一扫描更新，取决于业务采样点、通信分母新鲜度、计时使能、复位优先级及分母为零的处理。不能据此断定整线有故障或直接互换整个 FC。内核最高只给 L1 建议。

### 复核 LF_Chain/v1

1. 需要 Windows、PowerShell 7、TIA Portal V18、Openness 权限、匹配的 S7-PLCSIM V18 和专用工程副本。以下脚本仅处理本地文件。把可信的 V18 原始导出 `OB1.xml` 和按块号命名的两个 FC XML 放进 trial。只有已验证的 V18 FlgNet 结构、定时边界和接线布局可以提取。相同功能的另一种序列化也可能被拒绝。草稿保留本地导出的头部和注释，不要公开。
2. 审核每一处差异，逐次批准副本和新仿真实例。检查 FC91–93 及 LF_Chain 的 26 个变量未被占用，检查 M400–491 的字节重叠、别名、保持区、其他 OB、通信和外设访问。确认批准范围后，受信任宿主只在新的隔离副本内导入，编译、保存、重开、复编，核对实际变量类型和地址。回读文件命名为 `read-LF_Add.xml`、`read-LF_ReadBefore.xml`、`read-LF_ReadAfter.xml` 及 `read-站点名 Main.xml`。
3. 在开始会话前用 stage-sim 校验原始文件、三个测试块和 OB1。按[宿主流程](#第二步-宿主管理审批与采集)使用 openTrial。审批绑定计划、导出摘要、绑定关系、激励和一次性随机数。只接受本机内部 Softbus 上唯一新建的虚拟 1200。已确认工作区、实例、目标站点和仿真入口时，可直接使用本次会话的连接选项，无需展开证书详情。装载前仍要核对预览明确指向目标站的仿真模块。若实例不唯一、站点不符或出现其他连接路径，立即停止。不要安装证书或更改系统信任设置。禁止向实体 PLC 装载，禁止复用旧实例。读数异常仍需确认该实例已停止。运行中仅采集两次锁存表，成功后保留 capture.json 和 events.jsonl。verify-sim.ps1 会重新校验 XML 和读数，单独的 Node 校验只覆盖计划、设计、快照和监视记录。
4. 本次实测使用专用本机宿主和人工核对。便携包只提供只读采集器源码，未发布窗口点击或装载控制。可用 `pwsh -File tools/build-chain-reader.ps1 -Output ./ChainTableReader.exe` 编译，需 Windows .NET Framework 4.x 编译器。采集宿主在后台执行 `ChainTableReader.exe <副本.ap18> <新的原始记录.tsv>` 两次，每次传入不同的新文件名并将标准输出返回给 collect。前台必须为默认路径的 V18 副本窗口，鼠标指向 LF_Chain 第一行 LF_Stamp 名称单元格，监视列已开启。仅支持本次验证过的网格布局。窗口、列、焦点变化或超时均须停止采集。该读取器不证明实例身份或 STOP 状态，文件摘要也不证明数据来源。

```powershell
$trial = './review/trial'
# 原始导出就绪后生成待审草稿
pwsh -File tools/chain-sim.ps1 -Folder $trial -Draft
# 仅在副本已获批准并完成重开回读后
pwsh -File tools/stage-sim.ps1 -Folder $trial
# 本轮仿真停止并取得两份读数后，输出目录必须全新
pwsh -File tools/verify-sim.ps1 -Plan "$trial/plan.json" -Capture "$trial/capture.json" -Exports $trial -Output ./checked
```

## 从两份快照设计一次 V18 仿真试验

**先试离线演示。** 在解压后的命令行包根目录运行以下命令。只需 Node.js 22+，无需安装博图、配置模型或联网。源码检出目录请把 `scripts/` 换成 `tiaxmz-tgdwjp/scripts/`。

```powershell
node scripts/agent-demo.cjs design-sim
```

演示在临时目录生成两份虚构的 LAD 快照，从中找出 Demo 站 FC12 第 1 网络的更新沿差异。预演中两条路径在第 2 次扫描首次分歧，末值为 60% 和 40%。演示退出后会清理临时目录。它没有运行虚拟 CPU。

### 自有快照与审批边界

1. 准备同一项目的两份完整快照。第一份代表拟保留的行为，第二份代表待核对的行为。输入是含 index.json 和源文件的快照目录，不能将 .ap18 文件直接传入。示例使用命令行包的路径。
2. 在两份快照之外指定全新结果目录。工具自动比较目标，推导站点、FC、网络、沿记忆、使能、分子和分母，重新计算受约束的五次输入。它不会连接博图。
3. 检查 summary.md、report.json 和 trial/design.json。原输入只用来寻找差异，可能超出业务范围。预演保留脉冲，将分子排序为非递减计数，分母固定为 10，初值固定为 25%，不沿用原数值预测和时间间隔。trial/plan.json、bench.scl 和 preview.json 分别是试验计划、入口草稿和合成推算。
4. 目前只支持参考下降沿、对照上升沿串联常开使能的单个百分比计算。可建模目标中必须只有一项有输出差异，不接受目标缺失或超过目标数量预算。其他未建模项仍须检查。出现多个差异、额外门控、无法隔离的清零或不满足计数约束时，保留对照报告并停止，不执行试验。

```powershell
node scripts/agent.cjs design-sim ./baseline ./candidate ./review
```

### 仅供受信任的本机宿主使用

实际试验还需要 Windows、PowerShell 7、TIA Portal V18、对应的 Openness 权限和 S7-PLCSIM V18。工程师必须逐次核实差异并批准独立副本与新虚拟实例。包内不提供绕过审批的接口，不含现场工程、证书、博图或自动操作博图界面的驱动。文件摘要用于识别变化，不能证明宿主或读数可信。

- **离线生成草稿**。从可信的 V18 FC 导出中提取对应网络。以下命令将两份待审 XML 写入 trial/draft，全新目录才可生成。只接受与本次验证一致的 V18 FlgNet 结构、接线、引脚顺序和常量。等价但序列化不同的 XML 也可能被拒绝。FC 其余头部和接口来自本地导出，须另行审查，不要公开。
- **副本编译与回读**。核对设备型号、占用地址、所有 OB、FC 编号和定时任务。只在专用隔离副本中使用测试入口和 LF_Proof 测试变量。宿主负责导入、编译、保存、重开和导出，编译异常时停止。把原 FC 导出放到 trial 目录并按块号命名，如 FC12.xml。另需同目录的 read-LF_Ref.xml、read-LF_Mut.xml 和 `read-站点名 Main.xml`。stage-sim.ps1 在试验开始前校验设计摘要和三个回读块，写入 networks.json 及 OB1.sha256。
- **一次授权与采集**。按下文的[宿主流程](#第二步-宿主管理审批与采集)核对本机内部 Softbus 和唯一新实例。openTrial 绑定设计、程序回读和本次计划，采集两次监视表并确认停止。没有可靠读数或未确认 STOP 时不能报告匹配。verify-sim.ps1 可在事后离线复核。严禁连接实体 PLC，严禁将本试验副本投用。

```powershell
# 步骤之间需要单独的工程师审查、受控副本操作和仿真采集
$trial = './review/trial'
pwsh -NoProfile -File ./tools/check-sim-network.ps1 -Plan "$trial/plan.json" -Original ./source/FC12.xml -DraftPair
# 副本重开且回读文件齐备后
pwsh -NoProfile -File ./tools/stage-sim.ps1 -Folder $trial
# 宿主已确认 STOP 并保存 capture.json 后
pwsh -NoProfile -File ./tools/verify-sim.ps1 -Plan "$trial/plan.json" -Capture "$trial/capture.json" -Exports $trial -Output ./checked
```

### alpha.8 实测范围

对同一六站项目的两份 V21 快照做离线设计。108 个输出候选中，70 个在窗口内未见差异，37 个未建模，1 个符合试验条件。随后在同源 V18 专用副本上提取单网络，编译及重开复编均为 0 错误、0 警告。通过本机 V18 虚拟 1214C 的一次运行读回两组锁存值。双读的 20 个变量一致，以下 10 个输出与预演一致，已确认虚拟实例停止。

| 扫描 | 计划信号 | 计划计数 | 参考下降沿实测 | 对照上升沿实测 |
| --- | --- | --- | --- | --- |
| 1 | 0 | 2 / 10 | 25% | 25% |
| 2 | 1 | 4 / 10 | 25% | 40% |
| 3 | 1 | 6 / 10 | 25% | 40% |
| 4 | 0 | 6 / 10 | 60% | 40% |
| 5 | 0 | 8 / 10 | 60% | 40% |

试验使用人为注入的已知变更，激励由入口程序还原。两次读取来自同一次运行。没有验证原始 OB1、六站整线、真实扫描间隔或跨版本工程等价性。结果仅供工程师复核采样时点，未执行修复。实机仍需分别验证输入滤波、调度、断电初态、计数溢出、零分母保护、通信和安全联锁。

## 离线测试设计与双快照对照

在仓库根目录用 Node.js 22+ 运行。便携包中把 `tiaxmz-tgdwjp/scripts/` 换成 `scripts/`。输入须为含 index.json 及对应源文件的已完成快照目录，输出须为两份快照之外的全新目录。命令仅做 L0 本地读取，写出报告，无需 API 密钥。

```powershell
node tiaxmz-tgdwjp/scripts/agent.cjs design-tests ./baseline ./tests-all
node tiaxmz-tgdwjp/scripts/agent.cjs design-tests ./baseline ./tests-station PLC_2
node tiaxmz-tgdwjp/scripts/agent.cjs compare-tests ./baseline ./candidate ./comparison
```

**只有一份快照时**，内核从 LAD 的 out 或 out数字 引脚发现带引号的符号目标，核对写入行和 OB1 调用顺序，尝试在内存中反转边沿、屏蔽同一扫描的后写覆盖、交换减除操作数或改变加乘运算符。保留能触发新写入或能区分假设的用例。假设只用于设计测试，不能当作工程已有的缺陷。

**有两份快照时**，请先确认是同一设备、同一站名和符号约定。内核按站名与符号配对，给两侧输入同一组按名称绑定的数据。先看 summary.md 首部的差异与扫描记录，再看 report.json 的 changes、cases、hypotheses 和 evidence。动作按块、网络、网络内序号对齐，插入或移动操作会使对齐偏移。基线也可能有错，需对照工程需求决定应保留的行为。

- cases 中的 stimulus 是合成输入，base 和 alternative 是本地推算。witness 给出用例编号、首次输出分歧的扫描号和两侧结果，编号从 1 开始。evidence 的序号限定在每个目标的单侧，保存工具参数和结果摘要。报告包含工程名称或符号，分享前要脱敏。
- different 表示找到了区分输入。no_difference_in_window 只说明有限窗口内数值相同。missing、unsupported、not_exercised、inconclusive、budget 分别表示无法配对、无法建模、未有效触发、部分窗口无法计算和超预算。退出码 0 表示至少有一个有效结果。自动化验收必须另查 counts 和逐目标状态。
- 每轮最多 128 个目标，每个目标每侧最多 160 次工具读取，最多 128 个输入窗口及 12 个假设。初值取 1，沿记忆位为假，定时器清零。常规触点按有限组合给值，沿信号合成高低变化，数值采用不对称正数。未覆盖所有初态、长定时、零值、边界和互锁组合。
- 支持 OB1 或从 OB1 单次无条件直接调用的 FC 中的一部分 LAD。仅截取目标写入网络，外部输入由测试给定，跨站来源不清或调用证据不足时跳过。没有模拟整个 PLC、精度与溢出、实际扫描周期、地址别名、总线延迟或上位机异步写入。部分合成值可能在现场不可达。

### alpha.7 离线验证记录

同一决赛工程的六站 V21 快照发现 108 个候选，71 个目标触发写入，保留 125 个用例，145 个假设中有 125 个产生输出分歧。其余 37 个目标中，22 个遇到不支持的 LAD 行，9 个来源或调用证据不足，4 个写入无法确定，2 个含不支持的运动指令。同快照自比，71 个可测目标均未见差异。

六份已知变更的历史快照都检出了预期网络的差异，涵盖停机时间来源、时间换算、分子分母互换、触发沿、清零条件和复位沿。另在两份纯文本快照副本中分别改变加法和计数来源，也能找出对应网络。以上是同一工程的回归和合成对照，不能估算对陌生工程的检出率。

design-tests 与 compare-tests 不调用 MiMo、TIA 或 PLCSIM，不会把预测填成观测。design-sim 仅支持上文所列的一种对照试验，无法执行任意用例。后续若要验证实际行为，仍需分别检查仿真读数、实机任务周期、I/O 刷新、通信延迟、断电恢复和安全联锁。

## 无需博图的演示

Node.js 22+ 即可运行。在仓库根目录执行 `node tiaxmz-tgdwjp/scripts/agent-demo.cjs`，在预发布命令行压缩包中执行 `node scripts/agent-demo.cjs`。程序在临时目录构造两站虚构快照，退出时清理。预期从 Display 站的 %MW20 追到 Pack 站的 OB1 N2 PUT，再追到 OB1 N1 的 Blue 与 Green 加法。不调用模型或 TIA。片段仅用于演示解析，不是可导入程序。

## 没有正常版本时怎么查

命令行开发版 alpha.2 新增本机只读诊断。先运行 `node tiaxmz-tgdwjp/scripts/agent-demo.cjs diagnose`。用便携包时运行 `node scripts/agent-demo.cjs diagnose`。演示故意将两路加法都接到 Blue。从 Display 的 %MW20 沿 PUT 追到 Pack 的 OB1 N1，可以看到重复输入的证据。需工程师确认是否本就需要翻倍。

有自己的快照时，按下方“先试本机追踪”设置 `$agent`，再执行以下命令。

```powershell
node $agent consult 'D:\Review\snapshot'
# 也可直接查询一次
node $agent diagnose 'D:\Review\snapshot' '合格率显示 8%，复位后是 1%' PLC_1
```

在 consult 输入含标签名或地址的问题。多个站点命中同名标签时，按提示输入 `选择 1` 等编号，核对 PLC 名称和地址。输入 `证据 6` 查看本轮第 6 项记录，网络编号以输出中的方括号为准。换问题后证据编号重新开始，输入 `退出` 结束。选择时重新校验快照。交互只保留本轮信息，不会自动续用上一个站点。

需要保存证据或代入数字时，按下例编写 diagnose.json，替换为实际快照路径和标签。运行 `node $agent run .\diagnose.json .\diagnosis-01`。输出目录必须尚不存在。report.json 列出结论和证据编号，events.jsonl 包含工程片段，应只保存在授权的位置。

```json
{
  "mode": "diagnose",
  "goal": "包装总数只跟着蓝箱变",
  "plc": "Pack",
  "term": "Packed",
  "snapshot": "./snapshot",
  "samples": [
    { "inputs": { "Blue": 3, "Green": 5 }, "observed": 6, "expected": 8 }
  ]
}
```

- 输入样本可选，最多 32 组。按源码符号名填写。观测值和期望值由工程师提供，差值按推算值减去对应值计算。样本只验证已识别的单站普通计算路径。假定输入稳定、普通支路执行、复位支路不生效。未使用的输入另列。
- 规则检查重复加数、顶层常量零除数、百分比语境下的比值倍率，以及复位语境下同梯级正触点后的非零 Move。只解析受支持的结构化指令和由 IN 引脚、十进制数、括号与四则运算组成的 Calculate 表达式。变量按名称或地址匹配，无法理解任意故障描述。局部算术向上追两层，识别到通信伙伴时可继续查源站。通信成功与支路实际导通仍需核对。
- 缺少输入、循环依赖、无法区分多处写入或分母为零时不输出该样本数值。跨站来源不代入样本。推算未模拟 PLC 类型、溢出、扫描周期、脉冲、定时器或画面缩放。零条线索不代表程序正确。
- 此模式禁止 reference、模型、提案和审批执行。observed 只表示发现静态线索，needs_input 表示需补充信息，stopped 表示本轮中止。

## V18 仿真试验计划

alpha.6 在原有百分比更新沿实验上增加 LF_Proof/v2。可改变脉冲和计数，仍只适用于同一种五扫描单脉冲实验。正常与故障模型来自两个已完成的 LAD 快照。对照模型分别要求同一网络的下降沿和上升沿。运行前先核对模型绑定及业务约定。已知目标的试验不能衡量盲诊准确率。

### 第一步 生成预演与独立的 OB1 测试入口

用下一节的 JSON 为模板填写变量与两份快照，删除 instance、stamp 和 profile。可附加 `"stimulus":{"rise":3,"fall":5,"good":[1,2,4,6,8]}`，省略时用这组默认值。rise 和 fall 从 1 开始，至少保留一次高电平，两个沿的计数须不同。固定初值 25、分母 10、使能为真。所有快照路径相对于配置文件。

```powershell
node tiaxmz-tgdwjp/scripts/agent.cjs plan-sim ./config.json ./trial
```

便携包路径去掉 tiaxmz-tgdwjp/。输出目录须全新并在快照外。plan.json 固定快照路径、索引摘要、试验编号、随机完成标记、刺激和入口源码摘要。preview.json 仅为合成预演。bench.scl 只生成隔离副本测试用的 OB1，假定原入口名为“站点名 Main”。不自动导入。禁止用它替换生产入口，禁止连接任何实体控制器。确认测试地址无冲突、非保持区和初态符合试验要求。需另行准备本节下方的测试表及独立 FC91、FC92，核对未调用其他控制逻辑。

### 第二步 宿主管理审批与采集

`scripts/agent-sim-host.cjs` 暴露 openTrial 和 executeTrial，供受信任本机宿主调用，不注册模型工具。宿主须核对工程副本、具体改动、回读和本机接口，展示试验差异并取得工程师逐次同意。宿主是信任边界，不可由模型生成审批结果。标准版暂未提供独立无人值守的博图驱动。参考[西门子 S7-PLCSIM V18 手册](https://cache.industry.siemens.com/dl/files/755/109814755/att_1120613/v1/PLCSIM_Help_en-US.pdf#page=8)。

- 分步模式用 openTrial(trialDirectory, priorInstanceNames) 取得 review。审批须带对应 planId、nonce 和布尔 allow。每次实验单独建目录，events.jsonl 已存在时拒绝重复打开。运行前清点全部实例。只允许一个新建、唯一通电、内部 Softbus 的 S7-1200。register 核对未组态 STOP，bind 核对装载后站名和 STOP，running 核对 RUN。宿主需从最新实际界面获取四次状态，无法区分目标时停止。
- collect 接收一个返回监视表辅助功能文本的异步函数，读取两次，每次上限 15 秒。核对全部 20 个变量、完成标记、末值、双读一致性。V18 显示的 DInt 支持纯十进制和下划线三位分组，原始单元格文本保留。失败也须停止同一实例。stopped 再检查相同实例的 STOP，才保存完整 capture.json 及诊断。事件日志保留阶段和摘要，不含用户凭据。
- 回调模式 executeTrial(trialDirectory, host) 依次调用 inventory、authorize、createNewStopped、loadStopped、observe、run、readMonitor 和 stop。观察对象为 instance、plc（未组态时 null）、family、transport、mode、powered（通电实例名数组）。宿主须保证创建及装载保持 STOP，只按经核对的新实例 ID 启停，在自己的驱动层实现操作超时和异常清理。运行或采集失败时内核请求 stop 后再 observe，无法确认时必须由工程师检查。回调模式只用模拟适配器做回归。不能保证宿主崩溃、进程挂起或驱动误报时停机。

### 第三步 独立复核

```powershell
pwsh -NoProfile -File ./tools/verify-sim.ps1 -Plan ./trial/plan.json -Capture ./trial/capture.json -Exports ./exports -Output ./checked
```

除了下节三个 FC 文件，还需要 `read-站点名 Main.xml`。脚本检查编译回读 OB1 的受限 SCL 语句序列、两份 LAD 网络，并对照双读和独立百分比推算。只支持本次 V18 导出格式，不比较 OB 属性或全工程。成功的 v2 诊断给出 L1 触点建议，由工程师确认正确采样时点。没有直接写入、自动修复或下载入口。不要将预演当成仿真结果，也不要将一次匹配当成安全认证。计划和证据包含工程路径与变量，请仅在本机留存。


## V18 仿真记录复核

alpha.5 只支持一类已知试验，即 LF_Proof/v1 双路径百分比更新沿。Node.js 22+ 负责回放，PowerShell 7 负责 V18 XML 对照。两者都只读已有材料，不打开工程、不启动仿真、不调用模型。实际试验还需单独准备经工程师批准的隔离副本、专门的测试入口和仅使用内部 Softbus 的新 PLCSIM 实例。不要把测试入口用于生产或连接实体设备。

在仓库或 CLI 包根目录，使用本机已有文件执行以下命令。结果目录必须全新，且位于两份快照外。

```powershell
pwsh -NoProfile -File ./tools/verify-sim.ps1 -Plan ./plan.json -Capture ./capture.json -Exports ./exports -Output ./result-01
```

- exports 放原始 FC 的 V18 Openness 导出（如 FC6.xml）和编译后回读的 read-LF_Ref.xml、read-LF_Mut.xml。脚本按计划将原网络的六个符号换成内部测试变量，只允许 FC92 的 NContact 改成 PContact，逐一比较完整 FlgNet。XML 结构或 UId 变化也会拒绝。此处不校验 OB1、其他网络、在线块或跨版本工程等价性。
- plan.json 示例见下方。正常和故障各需一个受支持的 LAD 快照目录，路径相对计划文件。index 为各自 index.json 文件原始字节的 SHA-256 小写十六进制。先检查站点、网络、变量绑定和快照来源。inactive 列出在隔离测试中不生效、在快照模型中固定为假的其他布尔输入。
- capture.json 由采集宿主保存。包含 source 为 `tia-v18-monitor`、transport 为 `PLCSIM Softbus`、与计划一致的 plc 和 instance、确认停止后的 stopped 为 true，以及 samples 数组。数组应是同一运行完成后两次独立读取的快照。采集宿主可对博图 LF_Proof 表的两份辅助功能文本分别调用 `require("./tiaxmz-tgdwjp/scripts/agent-sim.cjs").sample(tree)`，便携包去掉路径中的 tiaxmz-tgdwjp/。返回 time（UTC 时间）和 rows（带行号的 TagName、Address、MonitorValue 原始单元格行）。LF_Proof 只支持相应的辅助功能文本格式。新增的 LF_Chain 读取器仅用于跨块模板。传入自制 JSON、改时间戳或重放旧记录都不能证明本次实际运行。每次实验要换新的正 DInt 完成标记并保留独立证据。
- 只回放记录时可用 `node tiaxmz-tgdwjp/scripts/agent.cjs verify-sim plan.json capture.json result-02`。该命令跳过 XML 对照。report.json 给出两份输入摘要、两组快照推算、实测与规则期望、首次分歧和反例。matched 只表示本窗口匹配，conflict 或输入不全均以非零退出。完整复核还应看到 networks.json 和联检 PASS。任何结果均不授予改写或装载权限。

```json
{
  "profile":"LF_Proof/v1", "instance":"替换为新实例", "stamp":12345,
  "plc":"Station", "block":"FC6", "network":4, "term":"Rate",
  "signal":"Sensor", "memory":"Latch", "enable":"Run",
  "numerator":"Good", "denominator":"Total", "inactive":["Clear"],
  "normal":{"snapshot":"normal","index":"替换为正常快照摘要"},
  "fault":{"snapshot":"fault","index":"替换为故障快照摘要"}
}
```

**v1 固定实验约定**。仅用于解释本次试验的内部地址。两条路径初值 25，记忆位均为假，使能为真，分母 10，连续五次扫描中信号为 0、1、1、0、0，分子为 2、3、4、4、5。FC91 在下降沿更新，FC92 在上升沿更新。测试 OB1 逐扫描锁存结果，最后写入完成标记。监视表读取的是锁存结果。中间输入按测试约定还原，dtMs 的 0 仅为占位，拒绝定时器路径。

| 变量（前缀 LF_） | 本次测试表地址 |
| --- | --- |
| Stamp、Scan | %MD600、%MD604 |
| Signal、Enable、Bit_Ref、Bit_Mut | %M608.0 至 %M608.3 |
| A1、B1 到 A5、B5 | 从 %MD620 至 %MD656，每项 4 字节，A/B 交错 |
| Good、Total、Value_Ref、Value_Mut | %MD660、%MD664、%MD668、%MD672 |


## 时序和状态诊断

alpha.4 支持逐扫描检验。先从快照取得目标的写入位置、调用顺序、布尔信号、数值输入、边沿记忆位和定时器实例。在仓库根目录运行下例，便携包去掉命令路径中的 `tiaxmz-tgdwjp/`。

```powershell
node tiaxmz-tgdwjp/scripts/agent.cjs timing 'D:\Review\snapshot' 'Station 的 Speed 触发沿是否正确'
node tiaxmz-tgdwjp/scripts/agent.cjs run .\timing.json .\timing-result
```

交互模式可输入 `时序 Station 的 Speed 何时写入`，再输入 `序列`、一个空格和单行 sequence 对象。下例假定快照中 Sensor 的正沿用 Latch 存储上次值，触发一次写 8。目标原值为 2，期望在下降沿才写 8。请替换成自己的信号与记录。

```json
{
  "snapshot": "./snapshot",
  "mode": "diagnose",
  "goal": "Station 的 Speed 更新时机不对",
  "timing": true,
  "sequence": {
    "source": "synthetic",
    "initial": {"value": 2, "memory": {"Latch": false}},
    "rows": [
      {"dtMs": 0, "inputs": {"Sensor": false}, "observed": 2, "expected": 2},
      {"dtMs": 8, "inputs": {"Sensor": true}, "observed": 8, "expected": 2},
      {"dtMs": 9, "inputs": {"Sensor": true}, "observed": 8, "expected": 2},
      {"dtMs": 8, "inputs": {"Sensor": false}, "observed": 8, "expected": 8}
    ]
  }
}
```

- 每行是一轮调用，dtMs 为上次调用至本次的毫秒间隔。输入在调用点取值，observed 与 expected 是所列网络执行后的末值。1 至 128 行，不能与 samples、probes 混用。人工序列标 synthetic，已有记录可标 recorded。普通趋势图不能保证覆盖每个扫描。
- 定时器需在 initial.timers 中按实例名声明初态，例如 `{"TimerDB":{"active":false,"elapsedMs":0,"q":false}}`。active 表示上次使能（TONR 还要求未复位），elapsedMs 表示已累计时间，TOF 另需 q。离散模型先按上次使能考虑间隔，再处理当前输入和复位。边沿要求给定独立记忆初值。参阅 Siemens STEP 7 V21 的[上升沿](https://docs.tia.siemens.cloud/r/en-us/v21/lad-s7-1200-s7-1500-s7-1200-g2/bit-logic-operations-s7-1200-s7-1500-s7-1200-g2/p-scan-operand-for-positive-signal-edge-s7-1200-s7-1500-s7-1200-g2?contentId=s7_wEUjrTWNDuj1RbiydBQ)、[下降沿](https://docs.tia.siemens.cloud/r/en-us/v21/lad-s7-1200-s7-1500-s7-1200-g2/bit-logic-operations-s7-1200-s7-1500-s7-1200-g2/n-scan-operand-for-negative-signal-edge-s7-1200-s7-1500-s7-1200-g2)、[TONR](https://docs.tia.siemens.cloud/r/en-us/v21/lad-s7-1200-s7-1500-s7-1200-g2/timer-operations-s7-1200-s7-1500-s7-1200-g2/tonr-time-accumulator-s7-1200-s7-1500-s7-1200-g2?tocId=DsG8YU_4mfuuGAraHhBR2w) 和 [TOF](https://docs.tia.siemens.cloud/r/en-us/v21/lad-s7-1200-s7-1500-s7-1200-g2/timer-operations-s7-1200-s7-1500-s7-1200-g2/tof-generate-off-delay-s7-1200-s7-1500-s7-1200-g2?contentId=tduU5NPra2zAa2IVt4F4Sg)。
- 在 report.json 的 diagnoses[].timing 中查看 order、writers、scans、hypotheses 以及冲突扫描。先用原路径复核观测，再分别反转一个边沿或在同扫冲突中保留前写值。后者只用于定位覆盖，不代表可以删除清零或保护逻辑。判为 supported 至少需要 3 行，边沿还要出现两个方向的变化。假设仅解释这段窗口。
- 仅支持 OB1 和由其单次无条件直接调用的 FC，处理目标写入所在网络的部分 LAD 导出格式。支持普通及反相触点、P/N 边沿、部分并联接线、固定时基的 TONR/TOF、Move 及受限四则运算。其他网络产生的数值作为外部输入。缺失初态、未知接线、观测冲突或多个解释未排除时不作唯一归因。
- 未模拟中断、漏扫、跨站传输、CPU 定时器刷新细节、共享存储别名、类型溢出和 HMI 异步写入。应另查实际调用条件、边沿位是否被其他网络复用以及定时器复位和数据采集时刻。保持本机只读，不能用于下载或现场强制。

## 用反例区分故障假设

alpha.3 本地开发版支持从单条算术写入生成待检验假设。在 `consult` 输入变量问题后，按提示提供指令写入瞬间的输入、观测和期望。交互示例如下，名称需替换成快照中的真实标签。假定故障算式为 Raw / 10，业务期望为 Raw / 100。

```text
Plant 的 Result 显示偏大
合成样本 {"inputs":{"Raw":0},"observed":0,"expected":0}
合成样本 {"inputs":{"Raw":250},"observed":25,"expected":2.5}
合成样本 {"inputs":{"Raw":700},"observed":70,"expected":7}
```

只给 0 时，除以 10 和除以 100 都得 0。工具保留多种解释，建议一组能产生不同预测的纸面输入。第二行非零数据可以排除原除数，报告会给出反例编号、预测值和期望值。建议的输入未经现场约束校验，禁止拿来强制变量。

需要审计时，把以下任务存为 `probe.json`，执行 `node $agent run .\probe.json .\probe-out`。直接输入使用 `probes`，整条算式推演使用 `samples`，两者不能混用。

```json
{
  "mode": "diagnose",
  "snapshot": "./snapshot",
  "goal": "Plant 的 Result 显示偏大",
  "probes": {
    "source": "synthetic",
    "rows": [
      {"inputs": {"Raw": 0}, "observed": 0, "expected": 0},
      {"inputs": {"Raw": 250}, "observed": 25, "expected": 2.5},
      {"inputs": {"Raw": 700}, "observed": 70, "expected": 7}
    ]
  }
}
```

- 合成数据用 `synthetic`。确有记录时用 `recorded` 或交互命令 `记录样本`。来源是提交者声明。每次 1 至 32 行，每行最多 12 个输入。必须使用同一量纲，不能直接拿有缩放的画面值代替指令结果。换问题清空样本。
- 候选包括现有算式、最外层运算符、符号输入互换、数值常量乘以 0.01、0.1、10 或 100，以及同块同类型输入替换。同网络同类上游指令产生的备选量可自动发现。也可在输入中补充同块直接引用的标签。仅核对可解析的绝对地址范围，无法证明间接寻址或外部别名安全。
- 报告中的 `diagnoses[].verification` 先核对原算式能否复现所有观测，再按期望排除候选。绝对误差阈值为 0.000001。未模拟 PLC 的整除、溢出、数据类型精度、扫描顺序或保护支路。只支持单个明确的算术写入，另有常量 Move 时单列提示。多处算术写入、跨站来源或分母为零应另查。
- `untested` 只有待验假设。若观测与原算式冲突则返回 `conflict`。未排除其他解释或证据不足时返回 `unresolved`。原式符合多组期望时返回 `no_mismatch`。只有原式已被反例排除、一个候选符合至少两组不同的相关输入、其余候选均被排除时才可能返回 `supported`。结果只在列出的假设与样本范围内有效，不生成可执行提案。

## 先试本机追踪

在仓库根目录执行。命令行包中也有 scripts 目录，使用便携包时将第一行改为 `$agent = '.\scripts\agent.cjs'`。

```powershell
$agent = '.\tiaxmz-tgdwjp\scripts\agent.cjs'
node $agent trace 'D:\Review\snapshot' 'PLC_1 的 %MW1074 是谁写入的？'
```

替换站名和地址。整个过程只读本地快照。具备通信证据时沿单元素直接指针追查 GET / PUT，显示上游运算与 OB 调用路径。同名或多站命中时请根据返回的候选缩小范围。这里使用名称、地址和结构化引用规则，不能理解任意自然语言。没有经过核验的伙伴时，不按同地址推断跨站写入。

### 两种采集

都选择有权使用、已经关闭的完整 .ap21 工程，输出必须是工程外**尚不存在**的目录，父目录要已存在。

```powershell
# 只读采集，服务为 TiaMcpServer 2.7.13 V21，通信服务为可选的 Czarnak 4.8.0
$env:LOGICFORGE_TIA_V21 = 'D:\Siemens\Portal V21'
$env:LOGICFORGE_READ_MCP = 'D:\MCP\2.7.13\runtime\v21\TiaMcpServer.exe'
$env:LOGICFORGE_NETWORK_MCP = 'D:\MCP\4.8.0\TiaMcpServer.exe'
node $agent capture 'D:\Plant\Plant.ap21' 'D:\Review\snapshot'

# 常规采集，使用本机 mimocode.jsonc 中的 tia-portal 服务配置
node $agent compile-copy 'D:\Plant\Plant.ap21' 'D:\Review\baseline'
```

第一种不编译，包含交叉引用并可选读取连接信息。此类快照不能接入模型或执行，作为参考快照时同样生效。第二种会在隔离临时副本逐站编译、导出，适合建立开发基线。两种命令都不调用模型。不能把任一快照的结果直接套在其他版本上。采集结束请检查 gaps、每站编译状态和未读块。项目可能含上位机等未覆盖设备。

## 离线任务和审计

在 D:\Review 保存 task.json。路径相对任务文件解析。示例仅在两个快照分别来自当前工程和你指定的参考版本时使用。只想看差异时改用 compare。

```json
{
  "goal": "对照参考版，检查生产统计程序的变化并生成还原提案",
  "mode": "restore",
  "input": "../Plant/Plant.ap21",
  "snapshot": "baseline",
  "reference": "reference"
}
```

```powershell
node $agent run D:\Review\task.json D:\Review\result-1
```

| mode | 需要的数据 | 本地输出 |
|---|---|---|
| overview | snapshot 和 goal | 设备、站点、缺口、编译状态 |
| trace（默认） | 目标描述，可加 plc、term | 变量来源、上游运算、调用影响 |
| impact | plc、id，如 FC8 | 分页读块，追踪静态调用者 |
| compare | reference，可指定 plc | from 为参考版，to 为当前版 |
| restore | reference 和 input | 定位差异、读完网络、检查候选完整块与参考版逐字一致 |
| proposal | proposal 对象 | 校验给定方案，生成完整原稿、候选稿、风险及回退说明 |

结果目录中 report.json 保存状态、证据摘要和提案，events.jsonl 包含实际工具观察。工程快照、原文、路径及变量可能敏感，不应随仓库或日志公开。每次运行建立独立会话，工具默认上限 48 次。哈希用于比对变化，不能证明来源可信。应使用自己采集并妥善保管的快照。

### 模型与工具

- `node $agent serve D:\Review\task.json` 在标准输入输出上提供 MCP 工具。宿主可以读取、检索、追踪、比较和提案。compare 仅在加载参考时出现。服务不提供审批、执行、任意路径读取或原始 TIA 调用。外部宿主拥有的其他工具不受此服务控制。
- `node $agent mimo D:\Review\task.json D:\Review\model-1` 是单独的**付费模型入口**，会把目标和选取的工程数据传给 MiMoCode。仅在获准披露、已配置模型和额度时运行。默认 run 不切换到此入口。模型按 goal 自主选择调查动作，不会按 mode 自动执行。每轮只允许 read、ask、finish、propose，最多 12 轮。工程数据作为观察传递。检测到工具权限未隔离、响应异常或超时会停止。真实付费会话尚未验证。
- agent-core.cjs 提供 session、local 和 drive。可注入 next 回调实现其他提供方。模型只收到目标、站点、工具描述、上次观察及剩余预算。追问返回 needs_input，补充需求后重新启动。暂未实现持久化对话恢复。

### 提案权限

- L0 读取和追踪。L1 输出具体差异。通用 documents 接受已读完整块的 plc、id、hash 和替换全文 text。只作人工评审，未做通用语法校验，绝不导入。
- patch 仍只支持同站静态可达 LAD FC 的受限统计输入替换，最多 12 处。develop 复用桌面已有的统计建块规则，先验证完整 LAD OB1、Int MW 输入和名称，生成新 DB、1 至 4 个 FC 与末尾调用。此阶段未开放任意 SCL、FB、设备组态、驱动输出或联锁修改。
- L2 需要在本机控制台显式给 run 或 mimo 增加 `--review`。它重新生成提案，展示本次完整差异。工程师核对范围、设备、输入、公式及回退后输入本轮确认短语。不要通过机器人或脚本代替人工批准。超时、拒绝、跨会话重放和基线变化都会阻止本次导入。默认没有 --review。服务端 propose 不能直接调用执行器。
- 仅在全新独立副本执行。目标站编译、保存前回读、重开复编和回读通过后再采集全站复查。只有 execution/result.json 中 accepted 为 true 且 audit.ok 为 true 才表示离线验收通过。编译报错或范围漂移时保留诊断并停止，不自动接受新语义。未验证的副本不要使用。回退时保留原基线，弃用本轮副本。
- 本机执行器、文件目录、程序和 MCP 需可信。上述边界针对新内核的工具协议，不替代计算机权限控制。旧版桌面、单网络修复和宿主直接提供的工程工具尚未全部迁移。
- 无原工程写入或在线下载入口。离线编译和静态可达都不能证明实机行为。现场另行验证扫描顺序、复位条件、数值边界、通信触发与错误状态、HMI 写入、联锁及异常恢复。

## 验证范围

- alpha.6 在本机标准版 S7-PLCSIM V18 的新 1214C 实例上运行了同一基线、同一网络的第二组输入。上升沿在第 3 次扫描、下降沿在第 5 次扫描，正常实测 25、25、25、25、80，故障实测 25、25、40、40、40。20 个变量双读一致，已确认 STOP。分步宿主负责桌面操作和 Softbus 核对，内核负责试验状态和数据验证。采集时宿主转换了大整数的千位分组。更新后的解析器已用原始两份记录复核通过。博图关闭时出现异常报告，后续重新打开、编译、回读三个试验块均通过，原因未确定。没有执行建议的修复或整线测试。
- alpha.5 在决赛项目的 V18 专用副本中提取一处网络，以内部变量替代外部信号，目标站编译 0 错误、0 警告。本机 S7-PLCSIM V18 单实例运行一次，读到正常 25、25、25、40、40，故障 25、30、30、30、30。两次读表一致，随后已停止。与同源 V21 快照的两组时序预测吻合。运行由外部宿主通过界面完成。仅涉及一个已知的触发沿故障，未覆盖整站原 OB1、跨站通信、真实 I/O、定时器、延迟或实机。
- alpha.4 使用同一基线的另外三份独立 V21 离线副本，分别改变更新沿、写零条件、计时复位沿。每份仅一处网络发生源码差异，保存重开后重新采集 6 站 80 块。三组连续合成序列都定位到注入位置，正常对照逐扫描相符，冲突与缺少记忆初值时不输出唯一解释。覆盖案例只定位后写使能，不能推断正确的替换信号。未运行 PLCSIM 或实机。
- alpha.3 在三份独立 V21 离线副本中分别注入接错同类型输入、计时除数变化、比值输入颠倒。每份通过目标站编译、保存、重开编译和回读，再采集 6 站 80 块。每份仅 1 块 1 网络与基线不同。先生成 7、8、9 个候选，再用每例 3 组合成数据排除 6、7、8 个候选。故意矛盾的观测均暂停归因，对照均未报算式不符。开发者知晓故障类型，三份来自同一基线，不代表陌生工程准确率。没有运行现场 PLC、仿真器或模型。
- alpha.2 复用已有六站练习快照，诊断过程中未加载参考版本。事后对照，3 条候选与 2 个块内的 3 处人为差异位置吻合。对照版未触发这三条规则。开发时已知故障类型，属于回归验证。另在具备连接信息的快照上追查订单总量来源。没有重新采集、编译或运行模型。
- alpha.1 在 Windows 上用六站决赛项目的 V21 离线副本采集和编译。6 台 PLC 均为 0 错误、0 警告，读取 80 个程序块和 643 个标签。与同一基线的既有快照比对，80 个块无差异。未完整审计两台 PC 站。
- 在另一份同源练习副本上对照指定正常版本，找出 2 个块的 3 处网络差异。生成的候选全文与参考版对应块一致。另用给定的结构化计划预览了新 DB、FC 和 OB1 调用。这些候选没有在博图中导入或编译。
- 模型选工具及批准后的写入流程经过模拟验证。尚待验证真实模型的无参考故障定位、其他工程样本和真实副本上的完整审批执行。未做现场 PLC 测试。

## 从提交构建预发布包

使用 Windows、PowerShell 7、Git、Node.js 22+ 与 .NET 8 SDK。在已检出可信版本的仓库根目录运行 `pwsh -NoProfile -File tools/build-agent.ps1 -Output dist/agent-alpha10`。请指定新目录。脚本只读取 HEAD 已跟踪内容，在独立临时目录构建桌面包和命令行包，并输出两份手册、测试报告和 SHA256SUMS.txt。示例由 agent-demo 的虚构片段生成。脚本不会发布到 GitHub。

## 自动验证

在源码仓库用 `node --test tests/agent.test.cjs tests/diagnosis.test.cjs tests/hypotheses.test.cjs tests/timing.test.cjs` 验证内核，用 `npm test -- --full --windows` 执行全套回归。测试不发送模型请求，审批与导入测试使用模拟服务。用 `node --test tests/chain.test.cjs` 单独检查桌面传输、关联诊断和跨块试验。
