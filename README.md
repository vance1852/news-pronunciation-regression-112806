# 播报发音规则的编译与词表升级听审工具

面向新闻播报场景的发音规则编译器与听审工作台：把**合成词表、待播稿（稿型 + 槽位封闭候选 + 引述语段）、播音端能力资料**编译成各端可交付的带声调音素输入，并在词表升级（rev1 核准基线 → rev2 候选）时找出具体受影响句子，区分纯标记变化、栏目认可同音变体与需要重新听审的播音差异；同时核对核准台账、定位使旧核准失效的规则、生成人工移交与核定片段导出。

实现为 **Node.js 24.22.2 + 原生 JavaScript ESM，仅依赖 Node 标准库**，无第三方包。

## 快速开始

```bash
node --test            # 运行全部测试（含 fixtures 交换资料校验与领域测试，共 28 项）
node cli.mjs all       # 全流程：编译 / 比较 / 核准核对 / 各端生成 / 听审报告，写入 out/
node bundle.mjs        # 校验 fixtures 清单并查看源字节数与场景字段（交换资料读取器）
```

常用命令：

```bash
node cli.mjs compile                       # 编译当前稿型并生成各端输入
node cli.mjs compare                      # 打印 rev1/rev2 升级比较摘要
node cli.mjs audit                         # 列出每条核准的状态与致因规则
node cli.mjs audit --why APR-002          # 打印“哪条规则让该核准失去核准”的完整链条
node cli.mjs approve --shape lead --site east --place 青湾 --quoteTone 确认 \
  --phones qing1,wan1 --endpoints tv,review --ledger data/approval-ledger.json  # 登记新听审核准
node cli.mjs import-shapes data/shapes.next.json   # 导入下一套稿型（JSON 或 program.txt 式 DSL）
node cli.mjs regenerate --pack data/shapes.next.json  # 用导入稿型重新生成各端输入
node cli.mjs export                        # 导出仍有效的独立核定片段
node cli.mjs help
```

所有命令支持 `--root <目录>`（默认当前目录）与 `--out <目录>`（默认 `<root>/out`）。

## 资料约定（与交接合成资料一致）

- `fixtures/program.txt` 是交接源文本（行式 DSL），`fixtures/scenario.json` 保存编制条件、目标端、等价范围、必须区分地名、稿型槽位候选、嵌套引述与核准/候选变更记录；`fixtures/manifest.json` 保存两个文件的 SHA-256。`bundle.mjs` 的 `readBundle()` 先校验字节清单，被篡改会直接报错（`bundle.test.mjs` 覆盖）。**不要改动 fixtures 内文件**。
- phone 由演练音节标识 + 声调数字 + 可选变体标记组成：`qing1`、`wan1a`（`wan` + 声调 `1` + 变体标记 `a`）。听感核 = 音节 + 声调；尾部字母是变体/标记。
- 稿型槽位的候选集只来自数据中的封闭集合（`scenario.shapeSlots` 或导入稿型包的 `slotCandidates`），枚举不越界。
- 语段边界以 token 列表与引用语境记录；两端资料只是假定能力，无需合成音频。

### 工作区附加资料（本工具随附的值班台合成资料）

- `data/desk-policy.json`：受保护否定词（`不是`）等栏目策略。
- `data/approval-ledger.json`：值班台本地核准台账（APR-002、APR-003），与 `scenario.approved`（APR-FIXTURE-001）合并核对；每条核准只对其记录的语境与读音、且按 `checkedEndpoints` 作用域生效。
- `data/shapes.next.json`：编辑导入的“下一套稿型”（lead/close 之外新增 `bulletin` 与含引语槽位的 `echo`）。

## 规则模型

词表规则是带维度的登记项，匹配条件全部满足才适用：

| 维度 | 字段 | 作用 |
| --- | --- | --- |
| 站点 | `site` | 站名/词的归属记者站（`east`/`north`/`public`）；槽位 `{place}` 按词形归属站点取**本地读法**，不被播报锚点 `at {site}` 覆盖 |
| 说话人 | `speaker` | 如引述结构中的 `N1`；限定规则要求语境给出说话人 |
| 引述语种 | `language` | 小语种词表维度；不同语种规则互不串用（见 `test/engine.test.mjs`） |
| 词边界 | `boundary` | `station`（站名槽位）、`quote`（引语内）、`word`（普通词）、`any`（通用） |
| token 序列 | `tokens`/`form` | 空格显式分词；无空格中文业务词整体为一个 token，读音按字对齐 |

关键语义：

1. **边界感知匹配**：规则的 token 序列必须与语段逐词相等。外层连续整词 `青湾`（tokens `["青湾"]`）不会匹配被拆开记录的引语 `["青","湾"]`，因此“跨过引语的外层词条不能吞掉内层边界”。仅当某 span 没有任何精确命中时，编译器才用“同字 + 同站点 + 读音等长”的字符对齐兜底（rev1 下引语因此取得 east 本地读音 `qing1 wan1`），并保留内层边界标记。
2. **多候选与等价判定**：同一位置的所有适用规则都进入候选集并按具体度/版本排序。候选间按字比较：声调/音节不同 → **听得出区别**（报告指出字与双向触发词条）；听感核相同而标记不同时，若当前语境命中 `approvedVariants` 的等价组（如 `east/station` 的 `wan1↔wan1a`）→ **完全等价的同音候选**；等价组只在其声明语境有效，跨站点套用判为越权变体，需重新听审。
3. **嵌套引语递归**：模板 AST 支持 `「…」` 嵌套与引语内 `{slot}`；引语内 span 的边界为 `quote`、站点取被引述方。
4. **版本叠加**：rev1 = `scenario.tokens` + program.txt 登记（交叉核对一致）；rev2 = rev1 + `candidateChanges`。新旧规则同时保留，新规则凭边界具体度与版本成为默认选定，但旧读法仍是候选与合格替代路线。

## 播音端适配与安全约束

- `tv`：能力音素 `[qing1, qing2, wan1, bu2, shi4]`，`pause: true`，输出含 `PAUSE` 停顿标记。
- `review`（简易回听端）：只能用公开读音表 `[qing1, wan1, bu2, shi4]`，`pause: false`，自带声明替换 `qing2→qing1`。
- 适配路径优先级：端能力直读 → 端声明替换（**必须通过栏目等价范围校验**）→ 栏目认可等价组替换（目标音须在端能力表内）。未获认可的替换只出预览与告警，不进入交付。
- 批次约束检查：
  - `mustDistinguish`：模拟端适配后若 `青湾`/`清湾` 的对比字（`青` 的 `qing1/qing2`）被替换归一（本场景 review 的 `qing2→qing1` 正是），产出 `must-distinguish-collapse` 发现，写明会被误听的词（`清湾` 会听成 `青湾`）、差异字、触发替换、受影响句子与端；
  - 受保护否定词 `不是`：逐音检查端可表示性，缺失即报 `protected-word-unrepresentable`（否定语义可能消失）；
  - 显式 `pause`：端不支持时逐句报 `boundary-pause-unsupported`，指明边界位置。
- 路由车道：`deliver`（直读）/`adapted`（认可替换）/`verified`（核准钉选导出）/`alternative`（封闭候选中的合格替代路线）进入各端 `.phon.txt` 代读队列；`audition`（差异待听审）、`human`（无法表示，移交人工）、`blocked`（合读/未认可替换风险，禁止自动生成）进入听审与移交清单。

## 升级比较与核准工作流

- `compare` 在**同一批**稿型 × 封闭候选生成的句子上比较 rev1/rev2 的选定读音，逐字对齐并归因到规则，分类为：`unchanged`、`marker-only`（纯标记变化）、`approved-variant`（栏目认可同音变体）、`variant-out-of-context`（变体越权）、`audible-change`（可听差异）。
- `audit` 把每条核准记录按 `稿型@站点|槽位=值` 键对到编译单元：
  - `valid-exact`：rev2 默认选定与核准读音逐音一致（APR-FIXTURE-001）；
  - `valid-approved-variant`：核准读音是当前语境认可等价候选（APR-003 的 `qing1 wan1a`）；
  - `superseded-by-new-rule`：核准读音仍是候选但被更高优先级新规则取代（APR-002 的 `qing2 wan1` 被 CC-2 改为 `qing2 wan1a`），`--why` 列出致因规则与逐字差异；
  - `lost-no-candidate` / `context-missing`。
- 核准不自动扩散：只有台账中实际检查过的语境+读音可钉选/导出；rev2 其余变化一律进听审。`out/export/` 导出仍有效的核定片段（含按端作用域渲染的音串行）。
- `import-shapes` / `regenerate` 支持导入下一套稿型包并重新生成两端输入；共享的 lead/close/引语单元复用比较结论，新增稿型（bulletin/echo）同样过全部约束。

## 本次合成场景的预期结论（`node cli.mjs all` 产物）

- 11 个当前单元（lead 8 + close 2 + 嵌套引语 1）：**5 句未变**（全部 `青湾` 句与 `不是` 收尾句），**6 句需听审**：
  - 5 个含 `清湾` 的句子被 rev2 候选 `candidate-rev2-north-station-2-清湾`（north/station，`qing2 wan1→qing2 wan1a`）改动；`wan1a` 的等价授权仅覆盖 `east/station`，对 north/station 属越权变体；
  - 嵌套引语被 `candidate-rev2-east-quote-1-青_湾`（east/quote，拆开的 `青 湾`）把首字从 east 本地 `qing1` 改为 `qing2`，与“引用外地记者原话保留对方读法”冲突。
- 回听端 1 组合读风险（`qing2→qing1` 使 `清湾` 合读为 `青湾`，替换不在认可范围）+ 2 句 close 停顿消失；电视端可经候选旧读法路线为全部稿型句生成输入（10 行入队，引语列听审）。
- 核准：APR-FIXTURE-001 持续有效并双端导出；APR-003 以认可变体双端导出（回听端经等价替换回到公开表 `wan1`）；APR-002 被 CC-2 取代、仅在电视端按原核读音导出，新读法需重新听审。
- 导入 `shapes.next.json` 后共 27 单元：电视端 26 行入队、引语 1 句听审；回听端 8 行入队、5 句停顿移交人工、14 句阻断；echo 中引语槽位的 `清湾` 不被 station 边界规则越界改写。

## 代码结构

```
cli.mjs                 CLI 入口（all/compile/compare/audit/import-shapes/regenerate/export）
src/
  phone.mjs             音素标记解析与逐字差异
  dsl.mjs               program.txt DSL 与模板 AST、稿型包归一化
  wordbook.mjs          规则归一化/版本组装/维度匹配/优先级/等价组
  shapes.mjs            稿型枚举（封闭候选）、核准键、引语单元
  compile.mjs           事件展开、候选收集、等价/可听差异分析、核准钉选
  endpoints.mjs         端适配、替换策略校验、合读/否定词/停顿检查、替代路线
  compare.mjs           rev1/rev2 漂移分类与归因
  audit.mjs             核准台账核对与致因链
  workspace.mjs         装载校验后的 fixtures + data/ 资料
  pipeline.mjs          端到端分析与产物写出
  report.mjs            中文听审报告 Markdown
  index.mjs             库 API 出口
test/                   node:test 测试（phone/dsl、引擎行为、fixture 端到端、CLI）
data/                   值班台策略、核准台账、下一套稿型（合成）
out/                    生成产物（gitignore）：summary/compare/audit/queue/audition/wordbook JSON、
                        compile-rev1|rev2.json、endpoints|next 各端 plan/phon/handoff、
                        export 核定片段与 phon、findings、equivalence、听审报告.md
```

## 测试与核对

```bash
node --test             # 28 项：交换字节校验、篡改发现、DSL/AST、维度隔离、
                        # 边界嵌套、版本分类、端约束、核准归因、端到端产物、CLI
node bundle.mjs         # 输出 {"bytes":230,"fields":[...]} 即资料读取正常
```

测试全部使用本地合成资料与临时目录，不访问网络，不依赖 node_modules。
