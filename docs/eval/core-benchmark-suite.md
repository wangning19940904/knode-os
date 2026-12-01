# 核心评测数据集组合（10-Pack Suite）

本文档记录 `knode-os eval` 推荐使用的 **10 个核心评测 Pack**（**7 个知识库 + 3 个 Agent 记忆**），用于版本迭代回归与横向能力对标。所有 Pack 配方均注册于 `src/eval/packs/recipes.ts`，默认构建产物位于 `~/knode-eval/packs/`（`KNODE_EVAL_HOME`）。

## 选型原则

- **对外可对标**：纳入多跳 RAG、Deep Research、金融知识库与长程记忆领域的权威公开基准，便于与学术界及外部产品横向对比。
- **对内拉开代差**：覆盖整本长文档全库聚合、同名实体歧义/误导、9 万级中文语料检索、多跳链式推理，专门检验知识库结构化能力相对普通分块 RAG 与 `agent-grep` 的增益。
- **零泄题与动态更新**：通过脚本可控生成的中文周报语料，隔离预训练记忆泄露，同时覆盖别名消歧、过期信息、增量更新（`update`）与规模扩展曲线（1× / 10× / 100×）。
- **题库与语料强配套**：优先选择原生自带题库与配套语料（零 Author LLM 出题）的数据集，保证金标准客观稳定。

## 10-Pack 总览

| # | 分组 | Pack 名称（建议目录） | 配方 ID（`recipe`） | 原始出处 | 语言 | 规模（文档 / 题数） | 题库与语料配套方式 | 核心考察能力 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 知识库 · 权威对标 | `public-musique-deep` | `public-musique`（`minHops>=3`） | MuSiQue（Trivedi et al., 2022；HippoRAG 2 版） | en | 448 / 30 | 原生强配套（零模型） | 3–4 跳多跳桥接推理，GraphRAG/多跳 RAG 必跑对标 |
| 2 | 知识库 · 权威对标 | `real-wiki-hops-300` | `real-wiki-hops` | FanOutQA（ACL 2024）+ FRAMES（Google, 2024） | en | 4,025 / 300（全量 1,120） | 原生题 + 对应历史版本维基全文（零模型） | 多篇扇出集合聚合 + 2–15 篇复杂约束链式推理 |
| 3 | 知识库 · 权威对标 | `finance-us` | `finance-us` | FinanceBench（Islam et al., 2023） | en | 168 / 155 | 原生 150 题 + 少量 Author 补拒答题 | 美股财报数值抽取、比率计算、分析判断与拒答 |
| 4 | 知识库 · 高难与规模 | `real-mudabench` | `real-mudabench` | MuDABench（ACL 2026 Findings） | zh / en | 397 / 107 | 原生强配套（零模型，含 `goldCheck` 校验） | 整本 100–300 页 A 股/美股年报跨文档全库统计聚合 |
| 5 | 知识库 · 高难与规模 | `real-crud-news-zh-300` | `real-crud-news-zh` | CRUD-RAG（Lyu et al., 2024） | zh | 92,044 / 300（全量 2,394） | 原生强配套（零模型） | 9.2 万篇中文新闻大规模检索召回与 `grep` 退化边界 |
| 6 | 知识库 · 高难与规模 | `public-ramdocs` | `public-ramdocs` | RAMDocs（Wang et al., 2025） | en | 500 / 100 | 原生强配套（共享池闭世界检验，零模型） | 同名实体歧义、错误文档误导与噪声干扰，严格精确匹配 |
| 7 | 知识库 · 诊断与更新 | `synthetic-reports-zh-v3-x10` | `synthetic-reports-zh`（`version: 3, size: 10`） | 本仓脚本合成（design 33 v3） | zh | 4,730 / 607 | 脚本内生配套（零模型、零预训练泄题） | 别名消歧、过期信息、多跳、结构化统计、增量更新与规模曲线 |
| 8 | Agent 记忆 | `memory-longmemeval-s-120` | `memory-longmemeval` | LongMemEval-S（ICLR 2025） | en | 5,725 / 120 | 原生强配套（每题约 115K token 完整历史，零模型） | 单/多会话召回、跨会话聚合、时间推理、知识更新、拒答 |
| 9 | Agent 记忆 | `memory-beam-1m-120` | `memory-beam`（`tier: "1M"`） | BEAM（ICLR 2026） | en | 3,883 / 120 | 原生强配套（零模型） | 1M token 超长对话下的 10 项记忆能力与长程退化 |
| 10 | Agent 记忆 | `personal-chat-locomo` | `personal-chat-locomo` | LoCoMo（ACL 2024） | en | 按构建结果（10 段长对话） | 原生强配套（零模型） | 长对话跨会话事实/时间/多跳记忆，外部记忆系统主流对标 |

## 分层说明

### 1. 知识库 · 权威对标（3 个）

- **`public-musique-deep`**：多跳检索经典基准，适合与 HippoRAG 2、GraphRAG 等学术结果直接对照。
- **`real-wiki-hops-300`**：把 FanOutQA 与 FRAMES 的维基百科原文统一放进共享语料池，同时覆盖“扇出集合”和“深跳推理”。需注意维基语料存在一定模型预训练记忆暴露风险，适合作为公开横向基线而非唯一判据。
- **`finance-us`**：金融/企业文档问答领域知名度最高的公开集，适合检验数值计算与来源定位。

### 2. 知识库 · 真实高难与规模压测（3 个）

- **`real-mudabench`**：每道题需要从 5–38 份整本年报中提取同口径指标并汇总排序，最能区分结构化知识库（含表格/声明抽取）与普通分块 RAG 的真实差距。
- **`real-crud-news-zh-300`**：9.2 万篇中文新闻的大体量检索测试，用来验证关键词泛滥、文件数过多时 `agent-grep` 与检索索引的表现差异。
- **`public-ramdocs`**：严格要求答全所有合法实体答案且不能混入被篡改的错误文档内容，专门压测检索准确度与抗幻觉能力。

### 3. 知识库 · 可控诊断与更新（1 个）

- **`synthetic-reports-zh-v3-x10`**：完全无模型泄题的中文周报语料，覆盖 `alias / stale / deep-hop / structured / lookalike / update` 等题型。日常轻量跑可用 1× 版 `synthetic-reports-zh-v3`（473 文档 / 564 题），极限规模压测可切到 100× 版 `synthetic-reports-zh-v3-x100`（47,300 文档 / 607 题）。

### 4. Agent 记忆评估（3 个）

- **`memory-longmemeval-s-120`**：当前 Agent 记忆最核心的权威基准（LongMemEval-S 完整干扰历史版，而非 oracle 精简版）。
- **`memory-beam-1m-120`**：面向超长上下文（1M token）的多维记忆能力评测；如需极限压测可升级为 `memory-beam-10m-120`（10,868 文档 / 120 题）。
- **`personal-chat-locomo`**：与 LongMemEval 并列最常用的长对话记忆横向对标集（联网拉取、无需 Author LLM）。

## 构建与校验

如本地尚未构建其中某个 Pack，可通过 `knode-os eval pack build` 构建并在开跑前执行 `lint` 校验：

```bash
# 构建尚未生成的记忆对标包（联网、无需 Author LLM）
knode-os eval pack build personal-chat-locomo

# 如需单独重构建带参数的 Pack 示例
knode-os eval pack build public-musique --out ~/knode-eval/packs/public-musique-deep --options '{"minHops":3,"questions":30}'
knode-os eval pack build synthetic-reports-zh --out ~/knode-eval/packs/synthetic-reports-zh-v3-x10 --options '{"version":3,"size":10}'
knode-os eval pack build memory-beam --out ~/knode-eval/packs/memory-beam-1m-120 --options '{"tier":"1M","questions":120}'

# 跑前静态质量检查（eval run 默认也会先执行）
knode-os eval pack lint ~/knode-eval/packs/public-musique-deep ~/knode-eval/packs/real-mudabench
```

## 分层跑法与可选替换

- **日常迭代轻量 4 件套**（低成本快速回归）：
  - `hard-kb`（`~/knode-eval/packs-next/hard-kb`，142 文档 / 35 题，中英高难 7 维体检）
  - `public-musique-deep`（30 题）
  - `public-ramdocs`（100 题）
  - `memory-longmemeval-s-120`（120 题）
- **大版本发版全量 10-Pack**：运行上表全部 10 个 Pack，配合 `--systems ladder`（`agent-grep,agent-rag,agent-knode-wiki-sources,agent-knode-full,knode-ask,rag-hybrid`）输出完整阶梯报告。
- **按需替换**：
  - 侧重财报分级多文档推理时，可增补或替换接入 `real-loong-finance-300`（574 文档 / 300 题，zh/en）。
  - 侧重真实杂乱网页 GraphRAG 时，可增补 `real-wildgraphbench`（193 文档 / 97 题，en）。
  - 侧重代码库变更定位时，可增补 `code-localization`（如 `code-localization-openai-codex`，8,194 文件 / 126 题）。
