# 40 — Knowledge Wiki 7 项增强改造方案与实现记录

参考 Anthropic `claude-quickstarts/managed-agents/knowledge-wiki` 的设计思想，结合 `knode-os` 原有的血缘作用域（`scopes`）、双时态图谱与 OKF/Obsidian Wiki 架构，分 4 个阶段落地 7 项核心增强。

## 1. 7 项改进总览

| # | 改进项 | 核心落地文件 | 验证测试 |
|---|--------|-------------|----------|
| 1 | **Open-Questions 闭环与可选 Source-Verify 复核** | `src/store/migrations.ts` (V24 `open_questions`), `src/graph/question-resolver.ts`, `src/graph/verify-pass.ts`, `src/wiki/refine.ts`, `src/cli.ts`, `src/config.ts` | `tests/open-questions-resolver.test.ts`, `tests/verify-pass.test.ts` |
| 2 | **显式统计口径 `basis` 与跨口径不互相覆盖** | `src/store/migrations.ts`, `src/graph/claim-state.ts`, `src/graph/claim-state-store.ts`, `src/graph/claim-dedupe.ts`, `src/tables/parse.ts`, `src/wiki/pages.ts` | `tests/claim-basis.test.ts` |
| 3 | **按行付费阅读布局（Reading Economy）** | `src/wiki/nav-views.ts` (`## Where to start`), `src/wiki/pages.ts` (`## Current picture`), `src/wiki/lint.ts` (`oversized` > 80 KB), `src/mcp/instructions.ts` | `tests/escalations-page.test.ts`, `tests/mcp-instructions.test.ts` |
| 4 | **红旗/升级汇总页 `wiki/escalations.md`** | `src/wiki/corpus-views.ts` (`collectEscalations`, `escalationsPage`), `src/wiki/corpus.ts` (`ensureEscalations`), `src/pack/preflight.ts` | `tests/escalations-page.test.ts` |
| 5 | **Prompt 注入防护、敏感凭据脱敏与本地缺失纪律** | `src/llm/safety.ts`, `src/store/coverage.ts`, `src/graph/llm-extract.ts`, `src/wiki/summary.ts`, `src/search/ask.ts`, `src/pack/preflight.ts`, `src/research/pipeline.ts`, `src/learn/writeback.ts` | `tests/prompt-safety.test.ts`, `tests/absence-discipline.test.ts` |
| 6 | **跨模型档位 ROI 评测臂与 USD 回本分析表** | `src/eval/systems/index.ts` (`roi` track), `src/eval/cli.ts` (`--system-models`), `src/eval/run.ts`, `src/eval/runstore.ts`, `src/eval/report.ts` (`roiSummaryOf`) | `tests/eval-roi-report.test.ts`, `tests/eval-briefs.test.ts` |
| 7 | **受限逐字引用（Bounded Verbatim `quote`）与跨实体对比双落点** | `src/store/migrations.ts`, `src/graph/llm-extract.ts`, `src/lineage/writer.ts`, `src/lineage/fold.ts`, `src/wiki/pages.ts` (`## Comparisons & cross-entity terms`) | `tests/bounded-verbatim.test.ts` |

## 2. 关键架构决策

### 2.1 Schema V24（完全可回放、作用域隔离）
- `claims` 表新增 `basis TEXT`、`quote TEXT`（≤240 字符并经过脱敏）、`related_entities JSONB`。
- `table_facts` 表新增 `basis TEXT`，`src/tables/parse.ts` 自动识别表格标题/行项中的会计或计算口径（如 GAAP / Non-GAAP / Credit Agreement / 合并 vs 母公司）。
- 新增 `open_questions` 表及视图 `v_open_questions`，由 `scope_id` 拥有；原文档重建或删除时自动随作用域清理，避免僵尸问题。
- `v_claims` 与 `v_table_facts` 视图同步暴露新增字段。

### 2.2 跨口径不合并、不覆盖
- `src/graph/claim-state.ts` 新增 `normalizeBasis` / `basisKey` / `detectBasisFromText`。
- `claim-state-store.ts` 的属性时序分组键与 `claim-dedupe.ts` 的 `seriesRelation` 均纳入 `basisKey(basis)`，确保不同口径的指标（如 GAAP EBITDA 与 Credit Agreement EBITDA）并行共存、互不覆盖，并在 `wiki/escalations.md` 与实体页顶部作为 `basis_divergence` 红旗提示。

### 2.3 安全与本地缺失纪律
- `src/llm/safety.ts` 提供 `UNTRUSTED_DATA_GUARD`、`EXTRACTION_ABSENCE_RULE`、`QUERY_ABSENCE_RULE` 及 `redactSecrets()` / `containsSecret()`，在抽取、摘要、问答、研究、写回与缺口解析全链路生效。
- `src/store/coverage.ts` 统计当前语料覆盖规模与时间窗口，自动注入 Ask 与 Preflight 上下文，严格区分“语料未覆盖”与“事实为否/零”。

### 2.4 按行付费阅读体验与 `wiki/escalations.md`
- `wiki/index.md` 顶部新增 `## Where to start`（≤40 行），引导 Agent 优先查看 `wiki/escalations.md`、主题社区与核心实体，再按需下钻。
- 长实体页（正文 ≥ 8 KB 或 claims+relations ≥ 40 条）顶部合成 `## Current picture`（≤30 行），集中展示最新状态、冲突/争议/跨口径分歧与 `Sections below:` 导航目录。
- `wiki/escalations.md` 按严重度排序聚合 4 类红旗：`conflict`、`basis_divergence`、`intra_doc_inconsistency`、`open_gap`（含 `CONFIRMED UNRESOLVABLE` 与 `needed_doc`），顶部提供 Digest、下方提供 Details；`buildPreflightMap` 在匹配实体存在红旗时自动附带精简提示。
- `wiki lint` 新增 `oversized`（> 80 KB）检查项。

### 2.5 Open-Questions 闭环与 Source-Verify 复核
- `resolveOpenQuestions`（CLI `knode-os resolve-gaps`，或在 `review.resolveOpenQuestions: true` 时由 `refineWiki` 调用）：
  1. 优先查现有 `v_claims` 与 `v_table_facts`，再检索本地 `raw/docs/` 切片；
  2. 强制校验模型返回的 `sourcePath` 必须属于实际检索到的本地证据集合，杜绝幻觉引用；
  3. 解析成功的事实通过 `'gap-resolution'` 作用域以默认 `quarantined` 信任级写入图谱（不静默覆盖可信主源），无法解析的标记 `unresolvable` 并记录 `needed_doc`。
- `verifyAgainstSources`（CLI `knode-os verify`，或在 `review.verifyAgainstSource: true` 时由 `refineWiki` 调用）：比对原始文档与已抽取 claims，将 `missing_claim` / `overconfident_claim` / `false_conflict` / `basis_missing` 写入 `suggestions` 表供人工或上层审核，不直接篡改图谱。

### 2.6 跨模型档位 ROI 评测
- 新增 `eval run --systems roi --system-models agent-grep=<large>,agent-knode-full=<small>,knode-ask=<small>`。
- `src/eval/report.ts` 新增 `roiSummaryOf` 与 `### Cross-tier ROI & USD break-even` 报表，量化对比正确率差值（Δ vs baseline）、单次查询成本比（如 `1/15.0×`）、单次节省美元、构建总美元成本、USD 回本查询次数及摊销单次成本。
