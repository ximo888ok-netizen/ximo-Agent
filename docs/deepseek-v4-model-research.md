# DeepSeek-V4.1-Flash-1214 × DeepSeek-V4-Pro 深度研究

> 研究基准日：2026-12-23 · 适用项目：`D:\ximo1\ximo-Agent`（XimoAgent v1.5.2）
> 一手来源：DeepSeek API 官方文档（模型/价格、思考模式、Tool Calls、联网工具、图像理解、文件解析、Files API、Responses API、Anthropic API、限速与隔离、错误码、模型列表）、DeepSeek 官方发布公告（2026-04-24 / 08-13 / 11-13 / 11-18 / 12-14）、Hugging Face 官方模型卡（DeepSeek-V4-Pro、DeepSeek-V4.1-Flash-1214），以及本仓库现有实现。

---

## 0. TL;DR — 结论先行

1. **共同底盘**：两者都是 `context_window = 1,048,576`（1M，输入+输出合计）、`max_output_tokens = 393,216`（384K）、思考模式**默认开启**、effort 三档 **low / high / max（默认 high）**；同时支持 Chat Completions / Anthropic Messages / Responses 三种协议、自动前缀 KV 缓存、JSON Output、工具调用、前缀续写（Beta）、FIM（Beta，仅非思考）。
2. **最大乘数是"思考档位"**：同一模型从 Non-Think → High，硬指标普遍暴涨（Flash GPQA 71.2→87.4，HMMT 40.8→91.9，LiveCodeBench 55.2→88.4，SWE Verified 73.7→78.6；Pro GPQA 72.9→89.1，HMMT 31.7→94.0）。**非思考模式只应用于分类/翻译/摘要等零风险短任务**。
3. **Flash High ≈ Pro High 的纯推理/Coding**（GPQA 87.4 vs 89.1、LiveCodeBench 88.4 vs 89.8、SWE Verified 78.6 vs 79.4、HMMT 91.9 vs 94.0）。**Pro 的不可替代性集中在四件事**：参数化世界知识（SimpleQA 28.9 vs 46.2；Max 档 34.1 vs 57.9）、1M 超长检索（MRCR 76.9 vs 83.3；Max 78.7 vs 83.5）、重工具/重浏览 Agent（BrowseComp 53.5 vs 80.4、Terminal Bench 56.6 vs 63.3、MCPAtlas 67.4 vs 74.2、Toolathlon 43.5 vs 49.0）、超高难推理（HLE 29.4 vs 34.5；Apex 19.1 vs 27.4）。
4. **Pro 对位一线旗舰**：强在代码（LiveCodeBench 93.5、Codeforces 3206，均高于 Opus 4.6 Max / GPT-5.4 xHigh）、SWE Verified 80.6 追平 Opus 80.8、中文 SimpleQA 84.4 接近 Gemini 3.1 Pro 85.9；弱在世界知识（SimpleQA 57.9 vs Gemini 75.6）、HLE 37.7 vs 44.4、Apex 38.3 vs 60.9、1M 检索 MRCR 83.5 vs Opus 92.9 / CorpusQA 62.0 vs 71.7、终端与浏览 Agent、GDPval 1554 vs 1674。
5. **V4.1-Flash-1214 是"Agent/CUA 主力"**：相对 1017，Terminal-Bench 4.1 39.2→61.1、Terminal-Bench Science 11.3→46.5、SWE-sweep 4.9→13.1、OSWorld V2.1 74.9→83.3、THU-ResearchMath 42.7→65.7；并行工具调用在总输出长度相近时显著压缩了端到端墙钟时间（官方明确说明）。
6. **能力不对称（选型的关键）**：Flash 有**图像理解**、**CUA 训练**、**deferred tool loading（延迟加载工具）**、**in-history system prompt 更新**、`deepseek_web_search` / `deepseek_read_url`；Pro **没有视觉**、**未针对 CUA 训练**、`defer_loading` 与中途 system 更新会被忽略（`leading-only`），但独有 Responses API 的服务端 `web_search`。
7. **计费是峰谷价（闲时半价）**：高峰 = 北京时间工作日（不含法定节假日）9:00–12:00、14:00–18:00；其余全部闲时。Pro/Flash 单价倍率：缓存命中 7.5×、未命中 4.5×、输出 3.375×。缓存命中把输入成本压到 miss 的约 2%（Flash）/ 3.3%（Pro）。
8. **官方硬约束/坑**（务必写进 harness）：思考模式下 `temperature` / `presence_penalty` / `frequency_penalty` 不生效；`top_p` 按模型分叉；带 `tools` 的历史必须完整回传**所有** assistant 的 `reasoning_content`，否则 400；思考开关是 `thinking: {type: "enabled"|"disabled"}`（不是 `enable_thinking`），**省略即默认开启**；1M 是输入+输出合计，超限直接 400 不截断；图片不能出现在 assistant 消息；思考模式下 `tool_choice` 不支持 required/named。
9. **本仓库高价值发现**：
   - **真实 Bug**：`src/main/deepseek/api-request-builder.ts` 用 `enable_thinking = true`，且"非思考模式"不发送任何 `thinking` / `reasoning_effort` → 按官方规格 API 会**默认开启思考（high）**，"非思考/off"实际未生效，temperature 也被忽略。
   - `contextWindow` 硬编码 `1_000_000`，真实为 `1_048_576`（少用 48,576 tokens ≈ 4.6%）。
   - 未使用：`latest_reminder`、`user_id`、内置 `deepseek_web_search` / `deepseek_read_url`、延迟工具加载、`title`、`safety_check`、Files API。
   - Pro 的 `leading-only` 特性和仓库中途插入 system 消息（如 `planning-phase.ts`）存在语义错配风险（需验证/适配）。

---

## 1. 事实基座（官方规格，已核验）

### 1.1 模型身份与版本

| 项 | `deepseek-flash` | `deepseek-v4-pro` |
|---|---|---|
| 当前权重版本 | **DeepSeek-V4.1-Flash-1214** | **DeepSeek-V4-Pro-0813** |
| 架构 | MoE（V4 系列：Flash 284B 总参 / 13B 激活） | MoE（Pro 1.6T 总参 / 49B 激活） |
| 上下文窗口 | 1M = **1,048,576 tokens**（输入+输出合计） | 同左 |
| 最大输出 | **393,216 tokens**（384K） | 同左 |
| 思考模式 | 默认开启；effort `low/high/max`（默认 `high`） | 同左 |
| 输入模态 | **text + image** | **text**（不支持图像） |
| 输出模态 | text | text |
| 图像理解 | 支持（JPEG/PNG/GIF/WebP） | **不支持** |
| CUA（自动电脑操作） | **V4.1-Flash-1214 及更新版本支持** | 未针对 CUA 训练，不建议 |
| 延迟加载工具（`defer_loading` / `tool_search`） | 支持（Anthropic、Responses） | **忽略**（leading-only 工具集） |
| 中途 system 提示词更新 | `in-history`（最新 system 生效） | **`leading-only`**（只有开头 system 生效） |
| 工具集更新 | `addition-only` | `leading-only`（每次需重发完整 tools） |
| 协议 | Chat Completions / Anthropic / Responses | 同左 |
| JSON Output / 前缀续写 Beta / FIM Beta | 支持 / 支持 / 仅非思考 | 同左 |
| 独有服务端工具 | `deepseek_web_search`、`deepseek_read_url` | Responses API 的 `web_search` |
| 历史别名 | `deepseek-v4-flash`、`deepseek-v4.1-flash`、`deepseek-v4-flash-vision-exp` 均承接至 V4.1-Flash-1214 并按 Flash 计费 | — |

> 官方公告时间线：2026-04-24 V4 预览（1M 上下文普惠，Pro 称"交付质量接近 Opus 4.6 非思考、仍与 Opus 4.6 思考存在差距"）；2026-08-13 V4-Pro 正式版（Agent 增强、原生 Responses API、三档 effort、峰谷定价）；2026-11-13 开放"全家桶"应用 API（联网搜索、文件输入、阅读链接、OCR/ASR/TTS、安全）；2026-11-18 12:00 起模型触发的服务端搜索/抓取工具调用**不再单独计费**（结果拼入上下文按 token 计费）；2026-12-14 发布 **V4.1-Flash-1214**（Coding / 长程任务 / CUA / 递归自我改进增强，权重开源）。

### 1.2 能力矩阵（选型一目了然）

| 能力 | Flash (1214) | Pro | 备注 |
|---|---|---|---|
| 思考 + 三档 effort | ✅ | ✅ | 默认 thinking + high |
| 1M 上下文 / 384K 输出 | ✅ | ✅ | 输入+输出合计 |
| 并行工具调用 | ✅ 原生（并行始终开启） | ✅ | Responses 的 `parallel_tool_calls` 被忽略（恒为开） |
| 图像理解（多模态） | ✅ | ❌ | 图片可放 user/system/tool，不能放 assistant |
| CUA（桌面操控） | ✅（1214+） | ❌（未训练） | 官方：Windows 11 x64 / macOS 14+，不支持 WSL |
| 服务端联网搜索 | ✅ `deepseek_web_search` / `deepseek_read_url`（Chat/Messages/Responses） | ✅ 仅 Responses `web_search` | 均不可与对方的工具混用；均不可与 `tool_search` 同时声明 |
| 延迟加载工具 | ✅ | ❌ | 仅 Anthropic/Responses；Chat Completions 不支持 |
| 中途更新 system prompt | ✅ in-history | ❌ leading-only | 影响指令注入与缓存策略 |
| 中途增删工具 | ✅ addition-only | ❌ leading-only | Pro 需改开头 tools（破坏缓存前缀） |
| 文件解析（PDF/Office/图片 OCR） | ✅ Files API（`deepseek-flash` 引用） | 文档解析依赖 Flash | `text_recognition` / `rich_layout_recognition` |
| 语音（TTS/ASR）、独立 OCR/Search/Fetch | ✅ 独立接口 | ✅ | 按量单独计费 |
| 对话标题 `title` | ✅ 免费，随响应返回 | ✅ | 仅建议会话首轮开启 |
| 内容安全 `safety_check` | ✅ | ✅ | 审核 token 按输出计费，列入 `safety_tokens` |
| Responses API | ✅（无状态，不支持 `previous_response_id`） | ✅（含服务端 `web_search`） | 不支持 `store/truncation/prompt_cache_key` 等 |
| Anthropic API | ✅（至少含 `thinking`/system 语义） | ✅ | Claude 模型名会被映射：`claude-opus*`→Pro，其余 `claude*`→Flash |

### 1.3 价格（每百万 tokens，人民币）

| 项目 | Flash 闲时 | Flash 高峰 | Pro 闲时 | Pro 高峰 |
|---|---:|---:|---:|---:|
| 输入（缓存命中） | **0.02** | 0.04 | **0.15** | 0.30 |
| 输入（缓存未命中） | **1** | 2 | **4.5** | 9.0 |
| 输出 | **4** | 8 | **13.5** | 27.0 |

- **高峰时段**：北京时间周一至周五（不含中国法定节假日）**9:00–12:00、14:00–18:00**；其余（含周末、法定节假日全天）为**闲时（半价）**。
- **并发限制**：Flash **2500**、Pro **500**（账号粒度，与 API Key 无关）；超限返回 HTTP 429。
- **其它计费**：Search API / Fetch API 独立调用 5 元 / 1000 次成功请求；**模型触发的服务端搜索/抓取自 2026-11-18 12:00 起不再单独计费**（按拼入上下文的 token 计费）；文件解析 / OCR 1.5 元 / 1000 页；TTS 3 元 / 万字符（限时 5 折 1.5）；ASR 0.78 元 / 小时（限时 5 折 0.39）；`title` 不计费。
- **Pro / Flash 倍率**：命中 7.5×、未命中 4.5×、输出 3.375×。**闲时 vs 高峰 = 0.5×**。
- **成本直觉**：一次 1M 上下文调用（950K 命中 + 50K 未命中 + 5K 输出）闲时：
  - Flash ≈ 0.019 + 0.05 + 0.02 = **¥0.089**（高峰 ¥0.178）
  - Pro ≈ 0.1425 + 0.225 + 0.0675 = **¥0.435**（高峰 ¥0.870）
  - 若 Pro 全量未命中（1M）：仅输入就 **¥4.5（闲）/ ¥9（高峰）** —— 缓存命中把输入成本压到约 3.3%。**缓存是成本第一杠杆**。

### 1.4 限制速查

| 约束 | 值 |
|---|---|
| 请求体上限 | 48 MiB（含 base64 图片） |
| 上下文窗口合计 | 1,048,576 tokens（输入+输出） |
| `max_tokens` 范围 | 1 ~ 393,216；**未设置**：非思考默认 8K、思考默认 64K、effort=max 默认 128K |
| 思考关闭 | `thinking: {type: "disabled"}` 或 `reasoning_effort: "none"`；**都不传 = 默认开启思考（high）** |
| `effort` 兼容映射 | `minimal→low`，`medium/xhigh→high`，`max→max`；`low/high/max` 为官方档 |
| `temperature` | [0, 2]，默认 1；**思考模式不生效**（不报错） |
| `presence_penalty` / `frequency_penalty` | **思考模式不支持** |
| `top_p` | Flash：思考模式 0.95–1.0（<0.95 按 0.95），非思考恒 1.0；Pro：思考模式忽略（有工具固定 0.95，无工具 1.0），**非思考生效** |
| `stop` | 最多 16 个，每个非空且 ≤512 字节 |
| `tool_choice` | 思考模式不支持 `required` / 指定具体 function（会 400）；有联网工具时 `required` 按 `auto` 处理 |
| 图片 | 最多 600 张/请求；单图缩放后 token 上限 1024；`detail: low` 缩到 512×512；单边最大 8192px（≥15 张图时 4096px）；URL ≤8192 字符、60 秒内下载完；base64/URL 单图 ≤32 MiB；`file_id` 单图 ≤64 MiB；不含 `file_id` 图片总计 ≤64 MiB，含 `file_id` 最高 200 MiB；**图片可出现在 user/system/tool 消息，assistant 消息 400** |
| 文档解析 | PDF/Word/PPT/图片，≤100 MiB、≤1000 页；上传 ≤120s、解析 ≤120s；**同账号并发解析 15 个**；每请求最多引用 20 个文档、文档文本合计 ≤8 MiB；纯文本/表格/电子书 ≤32 MiB（文本 ≤8 MiB），上传免费 |
| 请求保活 | 流式会发 SSE `: keep-alive` 注释；非流式发空行；**10 分钟未开始推理**服务器关闭连接 |
| 错误码 | 400 格式 / 401 认证 / 402 余额 / 408 上传超时 / 413 过大 / 422 参数 / 429 限速 / 500 / 503 繁忙 / 504 网关超时 |

---

## 2. 能力画像：基准拆解（找到"值钱"的能力）

### 2.1 第一个乘数：思考档位（官方模型卡，V4-Pro 卡"Comparison across Modes"）

| 基准 | Flash 非思考 | Flash High | Flash Max | Pro 非思考 | Pro High | Pro Max |
|---|---:|---:|---:|---:|---:|---:|
| MMLU-Pro (EM) | 83.0 | 86.4 | 86.2 | 82.9 | 87.1 | 87.5 |
| SimpleQA-Verified (Pass@1) | 23.1 | 28.9 | 34.1 | 45.0 | 46.2 | **57.9** |
| Chinese-SimpleQA | 71.5 | 73.2 | 78.9 | 75.8 | 77.7 | **84.4** |
| GPQA Diamond | 71.2 | **87.4** | 88.1 | 72.9 | **89.1** | 90.1 |
| HLE | 8.1 | 29.4 | 34.8 | 7.7 | 34.5 | **37.7** |
| LiveCodeBench | 55.2 | **88.4** | 91.6 | 56.8 | **89.8** | **93.5** |
| Codeforces (Rating) | — | 2816 | 3052 | — | 2919 | **3206** |
| HMMT 2026 Feb | 40.8 | **91.9** | 94.8 | 31.7 | **94.0** | 95.2 |
| IMOAnswerBench | 41.9 | 85.1 | 88.4 | 35.3 | 88.0 | 89.8 |
| Apex (Pass@1) | 1.0 | 19.1 | 33.0 | 0.4 | 27.4 | 38.3 |
| Apex Shortlist | 9.3 | 72.1 | 85.7 | 9.2 | 85.5 | 90.2 |
| MRCR 1M (MMR) | 37.5 | 76.9 | 78.7 | 44.7 | 83.3 | **83.5** |
| CorpusQA 1M (ACC) | 15.5 | 59.3 | 60.5 | 35.6 | 56.5 | **62.0** |
| Terminal Bench 2.0 | 49.1 | 56.6 | 56.9 | 59.1 | 63.3 | **67.9** |
| SWE Verified (Resolved) | 73.7 | 78.6 | 79.0 | 73.6 | 79.4 | **80.6** |
| SWE Pro | 49.1 | 52.3 | 52.6 | 52.1 | 54.4 | 55.4 |
| SWE Multilingual | 69.7 | 70.2 | 73.3 | 69.8 | 74.1 | 76.2 |
| BrowseComp (Pass@1) | — | 53.5 | 73.2 | — | **80.4** | 83.4 |
| HLE w/ tools | — | 40.3 | 45.1 | — | 44.7 | 48.2 |
| MCPAtlas Public | 64.0 | 67.4 | 69.0 | 69.4 | 74.2 | 73.6 |
| Toolathlon | 40.7 | 43.5 | 47.8 | 46.3 | 49.0 | 51.8 |

**读法**：
- **永远默认开思考**（除非纯格式/翻译/分类）。Non-think → High 是 1.2×~2.4× 的跃迁，尤其在长上下文检索（MRCR 37.5→76.9）和数学/代码上。
- **High 已经吃到 90% 收益**；**Max 的边际收益集中在知识（Pro SimpleQA 46.2→57.9）、超难推理（Apex 27.4→38.3）、浏览/终端 Agent（Pro BrowseComp 80.4→83.4、Terminal Bench 63.3→67.9）**。Flash 从 High→Max 在纯推理上收益很小（GPQA +0.7、SWE +0.4、HMMT +2.9）——**Flash 调 Max 要用在刀刃上**。
- **Flash High 与 Pro High 几乎打平**的领域：GPQA（87.4/89.1）、LiveCodeBench（88.4/89.8）、HMMT（91.9/94.0）、SWE Verified（78.6/79.4）、SWE Multilingual（70.2/74.1）。**便宜 3~4 倍**。

### 2.2 Flash vs Pro：什么时候值得为 Pro 付 4.5× 输入 / 3.375× 输出

| 场景 | 推荐 | 依据 |
|---|---|---|
| 日常 Coding / 代码生成 / 单文件修复 | Flash High（复杂再 Pro High） | LiveCodeBench、SWE 差距 <1~2 分 |
| 纯数学 / 竞赛推理 / 算法 | Flash High（极难用 Pro Max） | HMMT、IMO 接近；Apex 差距显著 |
| 参数化知识问答 / 事实核验（无检索） | **Pro High / Max** | SimpleQA 28.9→46.2→57.9；FACTS Parametric 33.9→62.6（Base 对比） |
| 1M 超长文档 / 干草堆检索 / 多跳汇总 | **Pro High + 思考**（检索可靠度优先） | MRCR 76.9→83.3；CorpusQA 59.3→62.0 |
| 重浏览 / 多工具编排 / 终端长链 | **Pro High / Max** | BrowseComp 53.5→80.4；Terminal Bench 56.6→63.3；MCPAtlas 67.4→74.2；Toolathlon 43.5→49.0 |
| 桌面 GUI / Computer Use / 截图理解 | **Flash 1214**（自适应 effort） | 只有 Flash 训练了 CUA、有视觉 |
| 摘要 / 翻译 / 巡检分类 / 标题 | Flash 非思考或 low | 便宜、延迟低 |
| 涉密 / 隐私 | 本地模型（已有隐私路由） | 不传云 |

### 2.3 V4.1-Flash-1214 的专项进化（官方模型卡）

| 基准 | 1214 | 1017 | Minimax M4 | Kimi K3.1 Pro | GPT 6.2 Sol | Claude Opus 5.5 |
|---|---:|---:|---:|---:|---:|---:|
| Terminal-Bench 4.1 | **61.1** | 39.2 | 56.6 | 68.2 | 61.5 | 66.4 |
| Terminal-Bench Science 0.1 | **46.5** | 11.3 | 42.9 | 38.1 | 67.1 | 63.3 |
| SWE-sweep | **13.1** | 4.9 | 3.9 | 2.9 | 11.6 | 10.1 |
| OSWorld V2.1（CUA） | **83.3\*** | 74.9\* | 80.0 | 79.6 | 75.5\* | 87.2\* |
| THU-ResearchMath | **65.7** | 42.7 | 44.3 | 53.9 | 86.2 | 81.3 |

- 关键机制：**总输出长度相近下，靠并行工具调用减少工具往返次数与等待时间**（官方原话），端到端墙钟时间大幅缩短；CUA 为专项强化；官方称"整体性能媲美参数量数倍的开源模型，但仍与海外顶尖模型有差距"。
- 开源权重；模型卡明确**本地推理推荐采样**：`temperature=1.0`、`top_p=1.0`、1M context、`max_tokens ≥ 256K`；并强调必须按 `encoding` / `deepseek-recipe` 的官方编码处理多轮、工具、思考、数值 effort、中途 system、图文交错，否则效果会退化。

### 2.4 对位一线旗舰（V4-Pro-Max）

| 基准 | Opus-4.6 Max | GPT-5.4 xHigh | Gemini-3.1-Pro High | V4-Pro Max |
|---|---:|---:|---:|---:|
| MMLU-Pro | 89.1 | 87.5 | 91.0 | 87.5 |
| SimpleQA-Verified | 46.2 | 45.3 | **75.6** | 57.9 |
| Chinese-SimpleQA | 76.4 | 76.8 | 85.9 | **84.4** |
| GPQA Diamond | 91.3 | 93.0 | **94.3** | 90.1 |
| HLE | 40.0 | 39.8 | **44.4** | 37.7 |
| LiveCodeBench | 88.8 | — | 91.7 | **93.5** |
| Codeforces | — | 3168 | 3052 | **3206** |
| HMMT 2026 Feb | 96.2 | **97.7** | 94.7 | 95.2 |
| IMOAnswerBench | 75.3 | **91.4** | 81.0 | 89.8 |
| Apex | 34.5 | 54.1 | **60.9** | 38.3 |
| Apex Shortlist | 85.9 | 78.1 | 89.1 | **90.2** |
| MRCR 1M (MMR) | **92.9** | — | 76.3 | 83.5 |
| CorpusQA 1M (ACC) | **71.7** | — | 53.8 | 62.0 |
| Terminal Bench 2.0 | 65.4 | **75.1** | 68.5 | 67.9 |
| SWE Verified | 80.8 | — | 80.6 | 80.6 |
| SWE Pro | 57.3 | 57.7 | 54.2 | 55.4 |
| SWE Multilingual | 77.5 | — | — | 76.2 |
| BrowseComp | 83.7 | 82.7 | **85.9** | 83.4 |
| HLE w/ tools | **53.1** | 52.0 | 51.6 | 48.2 |
| GDPval-AA (Elo) | 1619 | **1674** | 1314 | 1554 |
| MCPAtlas Public | 73.8 | 67.2 | 69.2 | 73.6 |
| Toolathlon | 47.2 | **54.6** | 48.8 | 51.8 |

**结论**：Pro 是"代码 + 中文世界知识 + 高性价比长上下文"的国产顶配；短板是英文世界知识、超高难推理/新知识（HLE）、1M 精确检索、重工具编排、部分长程浏览与"脑力产值"类（GDPval）。

---

## 3. 短板全表：证据 → 机理 → 补法（"全部补齐"操作清单）

| # | 短板 | 证据 | 机理 | 工程补法（可直接落地） |
|---|---|---|---|---|
| W1 | 非思考模式能力塌方 | MRCR 37.5 vs 78.7（Flash）；HMMT 40.8→91.9 | 无 CoT、检索/规划弱 | 默认 thinking；仅分类/翻译/抽取用非思考；**显式** `thinking: disabled` |
| W2 | 参数化世界知识薄弱 | Flash SimpleQA 34.1（Max）vs Pro 57.9；Pro vs Gemini 75.6 | 参数规模与训练语料时效 | 联网工具（`deepseek_web_search` / `web_search`）、Files 上传/RAG、强制引用；高价值事实用 Pro Max |
| W3 | 1M 长上下文检索不是 100% | MRCR 1M 83.5（Pro）/78.7（Flash）；CorpusQA 62.0 | 稀疏注意力、长程衰减 | 长文任务强制 thinking+Pro；关键信息放开头/结尾；分段+检索+多轮求证；压缩摘要保留引用；探针评测（见 §5.3） |
| W4 | 知识时效（截止） | 官方"需要最新信息请联网" | 静态参数 | `latest_reminder`（日期/地区/平台/语言）；联网工具；把实时数据落成 Files/记忆 |
| W5 | 重工具/浏览 Agent 弱于顶级 | Flash BrowseComp 53.5 vs Pro 80.4；Pro Terminal 67.9 vs GPT 75.1 | 多步工具规划与状态保持 | Pro High/Max；工具精简（≤15 个核心 + 动态加载）；并行工具调用；planning；supervisor；确定性验证；失败重试与熔断 |
| W6 | Pro 无视觉 | 官方：输入模态仅 text | 未训练视觉 | **Flash 当眼睛**：截图→Flash 描述/结构化→Pro 决策；`detail: low`；图片走 tool 消息 |
| W7 | Pro 未训练 CUA | 官方明确"不建议" | 无 CUA 训练 | 桌面任务路由 Flash；Pro 仅做规划；或走官方 DSH CUA MCP |
| W8 | 思考模式参数不可控 | `temperature/top_p` 思考下不生效/分叉 | 设计约束（保证推理稳定） | 需要确定性时用"非思考 + 低温度"；结构约束用 JSON mode / prefix completion / 自校验 |
| W9 | `reasoning_content` 回传硬约束 | 带 tools 必须全量回传，否则 400 | 让模型继续此前思考 | 历史存储保留 `reasoning_content`；压缩只能丢弃**整轮**（assistant + tool 结果），不可局部裁剪；子 Agent / 摘要不得破坏 |
| W10 | 协议缺口 | Responses 无 `previous_response_id`/`truncation`/`prompt_cache_key`；忽略 `parallel_tool_calls`；1M 超限 400 | 无状态设计 | 客户端自管历史；发送前 token 预算预检；协议参数白名单 |
| W11 | 中途 system / 工具集变更能力不对称 | Pro `leading-only`；Flash `in-history` / `addition-only` | 模型能力 | Pro：指令追加到 user 消息或会话开头 system；工具集全程固定；Flash：可用中途 system / `defer_loading` |
| W12 | 输出截断 / JSON 空内容 | `max_tokens` 截断；JSON 模式无法解析时内容变空格且 `finish_reason` 可能仍是 stop | 长度/格式边界 | 截断自动续写（已有）；JSON 校验失败重试；`max_tokens` 动态计算 |
| W13 | 内容安全拒答不可撤回 | 流式已下发文本无法撤回；`finish_reason=content_filter` / `refusal`；`safety_tokens` 计费 | 合规审核 | 前端处理拒答标识并隐藏已流式输出；`safety_check` 仅对对外服务开启；拒答率纳入监控 |
| W14 | 峰谷价与并发 | 高峰 2× 价；并发 Flash 2500 / Pro 500 | 资源调度 | 后台/批量任务安排到闲时；`user_id`（提额后细粒度限流）；429 退避+抖动；并发池 |
| W15 | 视觉细则陷阱 | assistant 图片 400；每图 ≤1024 token；600 张上限；48MiB body | 协议限制 | 图片一律放 user/tool；`detail: low`；JPEG 压缩；复用 `file_id`；超限预检 |
| W16 | CUA 平台限制 | Windows 11 x64、macOS 14+；**不支持 WSL**；锁屏/UAC 阻断；部分系统应用不支持 | 系统权限 | Windows 原生路径优先；锁屏检测与提示；UAC 前停；关动画；PTC 模式；用户授权 |
| W17 | 本地部署效果依赖编码 | 官方模型卡：必须用 encoding / deepseek-recipe，推荐采样 temp 1.0/top_p 1.0/max_tokens≥256K | 提示格式为协议 | 自托管时直接用 `deepseek-recipe`；不要自行拼 chat template |
| W18 | Flash 高端能力封顶 | THU-ResearchMath 65.7 vs GPT 86.2；Apex Max 33.0 vs Pro 38.3 | 13B 激活参数 | 高难/高价值任务仍升档 Pro Max；"成本-质量"分层路由 |

---

## 4. "压榨到一滴不剩"操作手册

### 4.1 路由矩阵（模型 × 思考 × effort × 任务）

| 任务类型 | 模型 | 思考 | effort | 关键配套 |
|---|---|---|---|---|
| 闲聊、格式转换、翻译、标题、分类 | Flash | 关 | — | `temperature` 低（非思考有效） |
| 巡检、摘要、日志归类、简单检索 | Flash | 开 | low | 便宜、TTFT 低 |
| 常规 Coding / 修 Bug / 单文件改动 | Flash | 开 | high | 并行工具 + 单测 |
| 复杂架构、跨文件重构、根因分析 | Pro（或 Flash High → 失败升级） | 开 | high→max | 监督审查（ultra）、确定性门控 |
| 1M 长文档问答 / 多跳检索 | Pro | 开 | high/max | 关键内容首尾放置 + 引用 + 多轮验证 |
| 桌面操控 / 截图理解 / 视觉任务 | Flash 1214 | 开 | low~high 自适应 | 瞬态帧、截图进 tool 消息、CUA guard |
| 重浏览 / 多工具编排 | Pro | 开 | high/max | 工具精简、planning、并行泳道 |
| 后台巡检 / 摘要 / 记忆整理 | Flash | 关/low | — | 排到闲时 |

### 4.2 前缀缓存工程（成本第一杠杆）

1. **稳定前缀顺序**：系统提示 → 环境信息（日期级稳定，已有）→ 运行时状态 → 记忆 → 历史。变动内容尽可能靠近尾部。
2. **工具定义全程稳定**：Chat Completions 不支持延迟加载，`tools` 集合变化会改变开头提示词，令缓存前缀失效。Pro 上尤其禁止中途改工具集。
3. **不要改历史消息**（除整段 compaction）：snip/prune 仅用"仅尾部扩展"的方式批量做，触发越晚越好。
4. **Flash 专用**：中途 system 消息可更新指令（`in-history`）且不破坏前缀；`defer_loading` + `tool_search` 让工具 schema 追加在历史后（前缀仍命中）。
5. **`latest_reminder`** 每轮跟随历史回传；不回传会降低缓存命中。
6. **可观测**：`usage.prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`（OpenAI 兼容）或 `usage.input_tokens_details.cached_tokens`（Responses）；按命中率与峰谷价估算每次成本。
7. **子 Agent 共享前缀**：子 Agent 的 `system + tools + 公共历史` 与主 Agent 保持一致，仅追加差异任务，可复用主前缀缓存。

### 4.3 工具与 Agent Harness 榨取

- **并行工具调用**：两者原生支持，单个 request 内并行完成多工具；Flash 1214 的关键提速来源。注意冲突泳道（GUI 串行、同文件写串行、同 cwd 终端串行）。
- **延迟加载**（Flash，Anthropic/Responses）：`defer_loading: true` 声明大量工具，模型按需 `tool_search` 加载，节省 ~15K token 前缀并保护缓存。**不可与 `deepseek_web_search`/`deepseek_read_url` 同时用**。
- **内置联网搜索**：
  - Flash：`tools: [{type:'deepseek_web_search'}, {type:'deepseek_read_url'}]`（Chat/Messages/Responses），思考模式下为"深度思考搜索"（search / open_page / find_in_page，最多约 20 次工具调用），支持图片搜索；多轮需回传 `server_tool_calls`。
  - Pro：仅 Responses `web_search`（服务端执行，不计费）。
  - 不可混用两套联网工具；`tool_choice` 不能指定它们。
- **Files API + 文档解析**：图像 `purpose=user_data`（≤64MiB via `file_id`）；PDF/Word/PPT `text_recognition`（只要文字）或 `rich_layout_recognition`（图文混排）；≤1000 页/100MiB；每请求 ≤20 个文档、文本 ≤8MiB。
- **规划 + 监督 + 验证闭环**：官方不知道你的任务，但模型弱项在"长程自主"。用 planning 约束工具、supervisor 抓偏、deterministic gate 防假绿、子 Agent 并行。
- **记忆/知识层**：把"模型不会的参数化知识"沉淀为本地知识（RAG/记忆/文件），减少 Pro 依赖。

### 4.4 1M 上下文工程（别把 1M 当垃圾桶）

- **用真实 tokenizer 计数**（仓库已有纯 TS BPE tokenizer）；1M = 1,048,576，不是 1,000,000。
- **触发线**：~60% 软压缩、~80% 硬压缩、80% 预检；compaction 只丢整轮（tool call + result 必须成对），保留 `reasoning_content` 一致性。
- **放置策略**：指令在尾（用户消息）且关键约束在开头 system 重复一次；待检索长文在中间。
- **检索可靠性**：长文场景用"分段 + 多次询问 + 引用原文"，不要一次问 20 个细节；多跳用 Pro；结果要求带引用。
- **max_tokens 动态化**：`min(393216, 1048576 - prompt_tokens - reserve)`；简单任务可降 `max_tokens` 以加速失败止。
- **压缩摘要要可验证**：压缩摘要保留原始关键数字/路径/文件名，防止摘要幻觉。

### 4.5 成本工程

- **排闲时**：非紧急后台任务（巡检、记忆整理、会话摘要、批量评测）排到闲时（工作日 12-14、18-次日 9 与周末全天）；价格直接减半。
- **缓存优先**：避免 system/工具集频变；缓存命中成本 ≈ 2%（Flash）/3.3%（Pro）。
- **分层路由**：简单→Flash 非思考/low；常规→Flash High；难→Pro High；极难/高价值→Pro Max（监控"Pro 增量收益 / 4.5× 成本"是否值得）。
- **MoA/多模型**：Flash 做草稿、Pro 做裁决；Flash 做评审（其 reasoning 接近 Pro High），Pro 只做最终复杂决策。
- **`title` 免费**：会话首轮开启 `title: {enabled: true}`，免费顺带生成标题（最多等 5 秒）。
- **独立计费项监控**：文件解析页数、OCR、ASR/TTS 单独计；联网工具已不单独计费（结果 token 计费）。

### 4.6 可靠性与错误处理

| 错误 | 处理 |
|---|---|
| 400 格式/参数/缺 reasoning_content | 不重试；修复请求（回传 reasoning_content、检查 tool_choice/图片位置） |
| 401 | 提示鉴权；不重试 |
| 402 余额不足 | 直接提示充值（不重试） |
| 408/413/422 | 408 重试或减小体；413 减文件/图片；422 修参数 |
| 429 | 指数退避 + 抖动；尊重 `Retry-After`；并发池；熔断 60s 切备胎 |
| 500/502/503/504 | 重试 + 熔断；流式已输出则不重放避免重复 |
| SSE 空闲/断流 | keep-alive 注释重置空闲计时；10 分钟无推理服务器关连接；首字/帧间超时略放宽（尤其 max effort） |
| 输出截断（length/384K） | 自动续写（已有）；限制续写次数 |

### 4.7 多模态与 CUA 细则

- 图像：缩放后约 1300×1300，每张 ≤1024 tokens；`detail: low` → 512×512（更省更快）；截图一律走 user/tool 消息，不用 assistant。
- 复用图片：先 Files API 上传拿到 `file_id`（≤64MiB）避免 base64 重复膨胀请求体。
- CUA（Flash 1214）：观察→动作→验证→纠偏；批量连招；重复动作/连续失败检测（已有 guard）；光标动画可提速；Windows 11 x64 原生、非 WSL；锁屏/UAC 会阻断；部分系统应用不支持；官方建议 PTC 模式、精确时机时关动画。
- 视觉桥接：Pro 任务需看图时，用 Flash（非思考或 low）生成**结构化 UI 描述/坐标建议**，再把文本交回 Pro。

### 4.8 请求参数最佳实践（面向官方 API）

```jsonc
// 思考开启（推荐默认）
{
  "model": "deepseek-flash",            // 或 deepseek-v4-pro
  "thinking": { "type": "enabled" },    // 官方字段；不要用 enable_thinking
  "reasoning_effort": "high",           // low | high | max
  "max_tokens": 393216,
  // temperature / top_p 在思考模式不生效（Flash top_p 可取 0.95~1.0）
  "stream": true,
  "stream_options": { "include_usage": true },
  "user_id": "stable-anonymous-id",     // 可选：缓存/安全/调度隔离
  "messages": [
    { "role": "latest_reminder", "content": "2026-12-23,星期三,北京,Web,中文" }, // 必须紧邻 user 之前
    { "role": "user", "content": "..." }
  ]
}

// 非思考（必须显式关闭，否则默认开启思考）
{
  "model": "deepseek-flash",
  "thinking": { "type": "disabled" },   // 或 "reasoning_effort": "none"
  "temperature": 0.3,
  "top_p": 1.0                          // Flash 非思考 top_p 恒为 1.0，传了也被忽略
}
```

---

## 5. 针对 XimoAgent 仓库的落地清单（按 ROI 排序）

### 5.1 高优先级：Bug 与硬编码（建议先修）

| 优先级 | 位置 | 现状 | 问题/证据 | 建议 |
|---|---|---|---|---|
| P0 | `src/main/deepseek/api-request-builder.ts:106-111` | 思考开：`body.enable_thinking = true` + `reasoning_effort`；思考关/off：只写 `temperature` | 官方 Chat Completions 的开关字段是 `thinking: {type:"enabled"/"disabled"}`；`enable_thinking` 不在 V4 规格中（可能被忽略/报错）。更严重：省略 `thinking` 且不给 `reasoning_effort` 时**默认开启思考（high）** → "非思考/off"实际仍思考，`temperature` 被忽略 | 改为：开启 `thinking:{type:'enabled'}` + `reasoning_effort`；关闭 `thinking:{type:'disabled'}`（或 `reasoning_effort:'none'`）；保留第三方 400/422 自动降级（把 `thinking` 也加入剥离特征）；补充请求体单测 |
| P0 | `src/main/deepseek/provider.ts:38`、`src/renderer/src/lib/providers.ts:9` | `DEEPSEEK_CONTEXT_WINDOW = 1_000_000` | 官方 `context_window = 1,048,576`；硬编码少 48,576 tokens | 改 1,048,576；更优：启动时 `GET /models` 读取并缓存 `context_window/max_output_tokens/effort`，失败回退常量 |
| P1 | `src/main/deepseek/api-request-builder.ts:80` | `safeMaxTokens = min(maxTokens, 393216)` | 未考虑上下文剩余：1M 是输入+输出合计，大 prompt 时 384K 无意义或触发 400 | `max_tokens = min(393216, 1048576 - estimatedPromptTokens - reserve)` |
| P1 | `src/main/deepseek/planning-phase.ts:95-105`、其余中途 push `system` 的位置 | 在对话中段插入 `role:'system'`（规划说明、长任务分析等） | Pro `system_prompt_update = leading-only`：中途 system 不更新生效提示词；若被忽略，规划约束失效；Flash `in-history` 则有效 | 验证行为；对 Pro 改为 `role:'user'`（或开头 system 中预置），或规划阶段固定用 Flash；工具集一旦过滤后全程固定，避免再变 |
| P1 | `src/main/deepseek/api-request-builder.ts` | 未发送 `top_p` | Flash 思考模式支持 0.95–1.0；Pro 思考模式忽略 | 可按模型在思考模式下发 `top_p:0.95`（Flash）；非思考按需；不影响默认行为 |
| P2 | `src/shared/defaults.ts:17` | `temperature: 0.7` | 仅非思考生效；修复 P0 后会真正生效 | 确认非思考场景期望值；代码类可考虑更低 |
| P2 | `src/main/deepseek/api.ts` 降级正则 | 含 `enable_thinking` | 改字段后需覆盖 `thinking`、`reasoning_effort`、`stream_options` | 更新特征串并加测试 |

### 5.2 高价值增强（按 ROI）

1. **`latest_reminder` 消息**：在官方 DeepSeek 服务商且 Chat Completions 下，为每条用户消息前置 `latest_reminder`（`YYYY-MM-DD,星期X,<location>,<App|Web>,中文`，location 可空）；历史中回传以保缓存；自定义服务商跳过。可保留 env-info 的日期行做降级。
2. **内置联网工具**：
   - 官方 + Flash：在 `tools` 注入 `deepseek_web_search` / `deepseek_read_url`（替代/补充本地 `web_search`）；解析 `server_tool_use`/`web_search_tool_result`/`usage.server_tool_use`，并在历史回传 `server_tool_calls`。注意不可与延迟加载同用。
   - 官方 + Pro：如已切 Responses API，可声明 `web_search`；否则保持本地搜索。
   - 自定义服务商：保持现有本地工具。
3. **`user_id`**：基于安装的稳定匿名 ID（非隐私、哈希后），在官方请求中带上；利于缓存隔离、内容安全隔离、调度隔离；提额后按 `user_id` 限流。
4. **`title: {enabled:true}`**：新会话首轮附带，使用响应 `message.title` / 流末 `delta.title`，免费且质量更好（最多等 5 秒）。
5. **延迟工具加载（Flash，可选但收益大）**：若引入 Anthropic Messages 或 Responses 适配层，对工具目录设 `defer_loading:true`，用 `tool_search` 客户端加载；可将 ~15K token 前缀压缩并保护缓存；与内置联网工具二选一。
6. **视觉走 Flash**：把 `vision_analyze` 的默认后端改为官方 `deepseek-flash`（图像理解，输入 1 元/M、输出 4 元/M 闲时），`detail:'low'` 用于概览；保留自定义视觉 Key 回退；Pro 不传图，改走"Flash 描述 → Pro 决策"。
7. **峰谷调度器**：新增 `isPeakHours()`（Asia/Shanghai，工作日 9-12/14-18，含法定节假日表）；后台 `AssistWatcher`、定时任务、记忆整理、非紧急子 Agent 在闲时执行；UI 显示当前时段价格。
8. **缓存遥测与成本面板**：`prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` 计算命中率；结合峰谷与 Pro/Flash 单价估算每次/每会话成本；SessionTokenStats 展示。
9. **子 Agent 前缀共享**：子 Agent 复用主 Agent 的 `system + tools + 公共前缀` 结构以命中缓存；避免每个子 Agent 重造 system。
10. **Files API 替代重复 base64**：设计/截图反复引用同一图片时先上传拿 `file_id`；文档/PDF 走 `text_recognition` 或 `rich_layout_recognition`（本地解析不理想时）。
11. **CUA 说明/约束对齐**：Windows 11 x64 原生优先；WSL 自定义路径保留但标注官方 CUA 不支持 WSL；检测锁屏/UAC 并提示；精准场景减小光标动画。
12. **安全拒答 UI**：识别 `finish_reason=content_filter` / `refusal` / 响应 `refusal` 字段；隐藏已流式文本并显示拒答；`safety_check` 作为对外服务开关；`usage.completion_tokens_details.safety_tokens` 计入统计。

### 5.3 评测与监控配方（"压榨"必须可量化）

**指标**：任务成功率；tokens（prompt hit/miss、reasoning、completion）；缓存命中率；成本（按峰谷）；TTFT；tok/s；工具往返轮次；墙钟时间；重试/429 率；拒答率；截断（length）率。

**探针套件**（建议纳入 `tests/` 或离线 eval）：
1. **长上下文干草堆**：100K/500K/1M 处插入 1~10 个唯一事实，问细节 + 位置变换；验证 Pro High vs Flash High；同时验证"关键信息放尾部"是否提升。
2. **回忆/多跳**：CorpusQA 风格多文档汇总。
3. **工具编排**：10~30 步、含并行调用、失败恢复、冲突写。
4. **CUA 任务**：打开软件→操作→验证；记录步数/重试/墙钟。
5. **非思考开关回归**：同一 prompt 下验证 `thinking: disabled` 时无 `reasoning_content` 且请求体正确（修复 P0 的测试）。
6. **A/B 路由**：同任务对 Flash High / Flash Max / Pro High / Pro Max 比"质量-成本"；给出你的业务 ROI 阈值（Pro 增量收益是否 > 4.5× 输入 / 3.4× 输出）。

**验收门**：路由阈值、缓存命中率下限、P95 墙钟、429 率、拒答处理正确性。

---

## 6. 附录

### 6.1 关键参数速查（Chat Completions，官方 V4 规格）

| 参数 | 说明 |
|---|---|
| `thinking` | `{type: "enabled" \| "disabled"}`；省略且无 `reasoning_effort` → 默认思考（high） |
| `reasoning_effort` | `none / low / high / max`；`minimal→low`，`medium/xhigh→high` |
| `max_tokens` | 1–393216；未设置默认 8K / 64K（思考）/ 128K（max） |
| `temperature` | 0–2；思考模式不生效 |
| `top_p` | Flash 思考 0.95–1.0；Flash 非思考恒 1；Pro 思考忽略（有工具 0.95，无工具 1），非思考生效 |
| `stream_options.include_usage` | 末尾块带 usage |
| `thinking` 兼容项 | `presence_penalty`/`frequency_penalty` 思考模式不生效 |
| `response_format` | `{type:"json_object"}`；prompt 需含 "json" 与样例；失败时 content 可能仅空格 |
| `stop` | 最多 16 个，每个 ≤512 字节 |
| `tools` | `function` + `deepseek_web_search` + `deepseek_read_url`（Flash 专属联网工具） |
| `tool_choice` | `none/auto/required` 或指定 function；思考模式不支持 `required`/具体 function；有联网工具时 `required` → auto |
| `safety_check` | `{level:"high"}` 开启基础风控；`low`/不传同默认 |
| `title` | `{enabled:true}` 返回会话标题，免费，最多等 5 秒 |
| `user_id` | 稳定匿名 id；用于安全/KVCache/调度隔离 |
| `prefix`（Beta） | 最后一条 assistant 设 `prefix:true`，需 `base_url=.../beta` |
| `reasoning_content` | 带 tools 时必须回传历史所有 assistant 的思维链；不带 tools 时可忽略 |
| `server_tool_calls` | DeepSeek 扩展；使用联网工具时历史原样回传 |
| `latest_reminder` | `role:"latest_reminder"`，紧邻 user 之前；格式 `<date>,<weekday>,<location>,<platform>,<language>`；Responses API 不支持 |

### 6.2 官方来源

- 模型 & 价格：`https://api-docs.deepseek.com/zh-cn/quick_start/pricing`
- 思考模式：`.../zh-cn/guides/thinking_mode`
- Tool Calls（含延迟加载）：`.../zh-cn/guides/tool_calls`
- 联网工具：`.../zh-cn/guides/web_tools`
- 图像理解：`.../zh-cn/guides/vision`
- 文件解析：`.../zh-cn/guides/document_parsing`
- Files API：`.../zh-cn/guides/files_api`
- Responses API：`.../zh-cn/guides/responses_api`
- Anthropic API：`.../zh-cn/guides/anthropic_api`
- 自动电脑操作：`.../zh-cn/guides/computer_use`
- 上下文硬盘缓存：`.../zh-cn/guides/kv_cache`
- 用户元信息标记：`.../zh-cn/guides/latest_reminder`
- 限速与隔离：`.../zh-cn/quick_start/rate_limit`
- 错误码：`.../zh-cn/quick_start/error_codes`
- 模型列表：`.../zh-cn/api/list-models`
- 会话标题：`.../zh-cn/guides/conversation_title`
- 内容安全：`.../zh-cn/guides/safety`
- Chat Completions API：`.../zh-cn/api/create-chat-completion`
- 发布公告：2026-04-24（V4 预览）、2026-08-13（V4-Pro 正式版）、2026-11-13（全家桶 API）、2026-12-14（V4.1-Flash-1214）
- Hugging Face 模型卡：`deepseek-ai/DeepSeek-V4-Pro`、`deepseek-ai/DeepSeek-V4.1-Flash-1214`

### 6.3 待验证 / 存疑点

1. `enable_thinking` 是否被 API 静默忽略或 400（官方规格仅列 `thinking`）；本报告按规格判定"非思考默认开思考"的 Bug，需用真实请求验证。
2. Pro 的 `leading-only` 在 Chat Completions 中途 system 消息上的确切行为（官方元数据面向 Anthropic；模型层语义大概率一致）。建议 A/B 实测。
3. V4.1-Flash-1214 HF 页面元数据 `Model size 763B params` 与 V4 公开的 284B/13B 激活口径不一致，疑为页面统计口径问题；架构参数以官方 V4 卡/技术报告为准。
4. 峰谷时段"中国法定节假日"未给出程序化清单，应用需自维护节假日表。
5. 基准来自官方模型卡（部分使用 Claude Code / Harness 框架），换 harness/提示会影响分数；需用自家任务分布复测。
