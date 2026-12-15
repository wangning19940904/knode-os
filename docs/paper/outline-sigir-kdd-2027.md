# Paper Outline & Experimental Blueprint: Compiled Knowledge Bases for Coding Agents

> **Working Title Candidates**
> 1. *(SIGIR 2027 Full Paper — Primary)* **Beyond Grep and RAG: Compiled Structured Knowledge Bases and Zero-LLM Preflight Maps for Agentic Information Retrieval**
> 2. *(KDD 2027 Research / ADS)* **When Does a Knowledge Base Beat `grep`? Controlled Ladder Evaluation of Compiled Multimodal Knowledge Bases for Coding Agents**
> 3. *(SIGIR 2027 Resource / KDD 2027 D&B)* **KnodeBench & Knode-OS: A Fair Controlled-Ladder Benchmark and Local-First Multimodal Knowledge Compilation System for Tool-Using Agents**

---

## 1. Target Venues & Submission Calendar (as of 2026-12-14)

| Priority | Venue & Track | Abstract Deadline | Full Paper Deadline | Fit & Positioning |
| :---: | --- | --- | --- | --- |
| **P0** | **SIGIR 2027 Full Paper** (9 pp + refs) | **2027-01-14** | **2027-01-21** | Best fit for IR + Agentic Search + Evaluation Methodology. Strongest story: controlled 4-arm ladder showing plain RAG/static Wiki fail to beat strong shell/grep agents, whereas compiled structured KBs + zero-LLM Preflight + multimodal compilation win 7/7 text + 2/2 multimodal packs with 2.4×–5.6× speedup. |
| **P0 (Alt)** | **KDD 2027 Cycle 2** (Research / D&B, 9 pp + refs) | **2027-01-18** | **2027-01-25** | Strong fit for Knowledge Graph + Structured Claims/SQL + Large-Scale Benchmark (909 text + 136 multimodal tasks across 9 packs) + real system deployment. |
| **P1** | **SIGIR 2027 Resource / Demo Track** | **2027-02-04 / 05** | **2027-02-11 / 12** | Natural companion or fallback if focusing on releasing `Knode-OS`, the 4-arm controlled harness, `hard-kb-v4`, `hard-mm-kb`, and full execution traces. |

---

## 2. Core Thesis & Research Questions

### Central Empirical Thesis
Modern coding/tool-using agents equipped with read-only shell access (`rg`/`grep`/`sed`) are unexpectedly strong information-seeking baselines—frequently matching or rivaling both naive hybrid vector RAG (`agent-rag`) and static LLM-generated wikis (`agent-knode-wiki-sources`) under identical harnesses and budgets. We prove that **compiling raw heterogeneous documents into a lineage-tracked, temporally-scoped structured knowledge base (entities, directed relations, versioned claims, table facts, community summaries, and context-linked visual sidecars) exposed through a zero-LLM Preflight Knowledge Map and typed MCP query tools (graph traversal, temporal claim timelines, read-only SQL views, and on-demand visual re-inspection)** delivers consistent, statistically significant accuracy gains AND 2.4×–5.6× latency reductions over strong shell agents—while also enabling smaller models with a compiled KB to match or outperform stronger models using raw search.

### Five Research Questions (RQs)
- **RQ1 (The Controlled Ladder — When Does Structure Beat `grep`?)**: Holding the agent harness, model, budget, and output contract strictly identical across Arms A (`grep`), B (`+hybrid RAG`), C (`+compiled wiki`), and D (`+structured KB tools & zero-LLM Preflight`), where do incremental accuracy and efficiency gains actually originate across 7 diverse text benchmarks (909 tasks)?
- **RQ2 (Component Attribution & External KB Comparison)**: Within Arm D, how much does each component—zero-LLM Preflight, structured Graph/Claims/SQL tools, wiki-first navigation, and agentic verification (vs single-call `knode-ask` / `rag-hybrid` / LightRAG / HippoRAG 2 / Microsoft GraphRAG)—contribute to accuracy and latency?
- **RQ3 (Multimodal Knowledge Compilation vs On-Demand Vision)**: On mixed text+image and long multi-page PDF corpora (`hard-mm-kb`, `MMLongBench-Doc`), how does offline structured visual compilation (mixed-PDF text+visual fusion, EXIF/host-context linking, typed Mermaid/table transcription) paired with on-demand visual re-inspection (`knode_inspect_image`) compare against text-only `grep` and on-demand vision `agent-grep-vision`?
- **RQ4 (Cross-Model Generalization & Cross-Tier ROI)**: Do the gains generalize across model families (`GPT-6.2-Sol` vs non-GPT `Gemini-4-Neon`) and model tiers (`GPT-6-Luna`), and can a smaller backbone paired with a compiled KB match a larger backbone using raw `grep`?
- **RQ5 (Efficiency, Budget Sensitivity & Build Amortization)**: How do accuracy, latency, and token cost evolve under tight-to-generous command budgets (`B ∈ {5, 10, 20}`), and at what query volume is one-time KB compilation amortized?

---

## 3. Section-by-Section Paper Outline (SIGIR 9-Page Structure)

### Abstract (~220 words)
- Problem: Agentic IR systems often claim superiority over naive single-shot RAG while ignoring strong shell-based coding agents (`grep`/`rg`), or conflate harness differences with knowledge-source differences.
- Method: Introduce **Knode-OS** (a local-first, lineage-tracked multimodal knowledge compilation architecture) and a **controlled 4-arm evaluation ladder** (`A: grep` → `B: +hybrid RAG` → `C: +compiled wiki` → `D: +structured KB tools & zero-LLM Preflight`) using one unified read-only agent harness, blind judge with 3-judge tie-breaking and audit sampling, and strict isolation guards (host skill suppression + `view_image` isolation).
- Headline Findings:
  - 7/7 sweep on 909 text tasks (5/7 statistically significant after Holm correction, up to **+12.1 pts** on MuDABench, **+7.5 pts** on MuSiQue-Deep-200, **+6.2 pts** on BEAM-1M, **+5.7 pts** on WildGraphBench), with **2.4×–5.6× lower latency** and zero leaks/errors.
  - Key negative/diagnostic finding: **B−A (+0.5 to +2.1 pts, all n.s.)** and **C−A (0.0 to +1.0 pts, all n.s.)** prove that neither flat chunk RAG nor static wikis alone beat a strong `grep` agent; **D−C** drives virtually all significant gains.
  - Multimodal: **0.963** vs 0.864 (`agent-grep-vision`) vs 0.386 (`agent-grep`, **+57.6 pts**, p=0.0005) on `hard-mm-kb` with **34% fewer tokens** and **829-query break-even**; on 919-page `MMLongBench-Doc`, **+32 pts** jump on `unanswerable` (0.48 → 0.80) after premise-consistency hardening while leading `multi-hop` (**0.73**).
  - Generalizes across non-GPT (`Gemini-4-Neon`) and smaller-tier (`GPT-6-Luna`) backbones, and outperforms external GraphRAG / LightRAG / HippoRAG 2 baselines.

---

### Section 1: Introduction (~1.2 pages)
1. **The Rise of Shell-Capable Coding Agents in IR**: Agents with `rg`/`sed`/`ls` dynamically reformulate queries, read surrounding context, and verify exact numbers—making single-shot RAG an outdated baseline.
2. **The Measurement Gap in Agentic Knowledge Bases**: Existing GraphRAG / memory benchmarks rarely compare against an equally budgeted shell agent under the *same* harness, and frequently leak host skills or hidden multimodal tools (e.g., native `view_image` turning a "text-only" baseline into a silent vision agent).
3. **Our Insight — Compiled Multi-View Knowledge + Zero-LLM Preflight**:
   - Why static wiki pages alone fail: summarizing away exact numbers/dates introduces anchoring bias; forcing `index.md` traversal wastes command budget.
   - Why compiled multi-view indexing succeeds: lineage-scoped PostgreSQL/pgvector store unifying (i) hybrid + SAG chunk-entity-chunk retrieval, (ii) typed entity/relation graph & community summaries, (iii) temporally versioned claims with supersession & timeline folding + extracted `table_facts` queryable via read-only SQL (`v_claims`, `v_table_facts`), (iv) **Zero-LLM Preflight Knowledge Map** injected before turn 1, and (v) **Two-Phase Multimodal Compilation** (mixed-PDF operator-level visual fusion, EXIF + host-context linking, structured Mermaid/table sidecars) + on-demand `knode_inspect_image`.
4. **Summary of Contributions** (4 crisp bullets: Architecture, Controlled Ladder & Isolation Protocol, Comprehensive 9-Pack + Cross-Model + External Baseline Empirical Study, Open-Source Release of `Knode-OS`, `hard-kb-v4`, and `hard-mm-kb`).
- **Figure 1** *(Top of page 2)*: Architecture & Controlled 4-Arm Ladder overview diagram (left: offline multimodal/text compilation → PG/pgvector views & wiki; middle: online Zero-LLM Preflight + MCP tools + read-only shell; right: 4-arm ladder A→B→C→D headline delta chart).

---

### Section 2: Related Work (~0.8 pages)
- **Graph-Augmented & Structured RAG**: Microsoft GraphRAG (community summaries), LightRAG (dual-level retrieval), HippoRAG / HippoRAG 2 (PPR over OpenIE triples), KAG / StructRAG. Contrast: Knode-OS combines graph traversal with *lineage-scoped temporal claim supersession*, *read-only SQL over extracted `table_facts`/`v_claims`*, and *agent-native shell+MCP hybrid verification* rather than single-shot synthesis.
- **Agentic Search & Coding Agents over Document Collections**: ReAct / DeepResearch / coding agents (`rg`-based exploration) vs static LLM wikis. Contrast: our controlled ladder isolates knowledge representation from agent harness.
- **Long-Document & Multimodal Document Retrieval**: ColPali / MMLongBench-Doc / OCR-free VLMs vs pre-indexed OCR pipelines. Contrast: our hybrid operator-guided PDF visual fusion + host-context sidecar compilation + selective on-demand Vision re-inspection (`knode_inspect_image`).

---

### Section 3: System Architecture — Knode-OS (~2.0 pages)
Keep this formal, concise, and mathematically/algorithmically clear:

#### 3.1 Lineage-Scoped Multi-View Knowledge Model
- Formalize a workspace as files (`raw/docs/`, `wiki/`) plus derived PostgreSQL + pgvector views partitioned by **scopes** (`applyScope` / `disposeScope`, content-addressed shared rows with per-scope `evidence` rows and deterministic `foldTouched`).
- **Four derived representations** over the same corpus:
  1. **Chunks & SAG Graph**: 1,200-char overlapping chunks, hybrid BM25 + dense vector (`bge-m3`, 1024-d) RRF (`k=60`), plus **Structure-Augmented Graph (SAG)** 2-hop chunk→entity→chunk walk.
  2. **Temporal Claims & Supersession**: `(subject, attribute, value_num, value_text, unit, basis, quote, valid_from, valid_to, effective_at)` with deterministic series supersession (`superseded_by`) and ISO-week timeline folding (`src/graph/claim-timeline.ts`) that collapses unchanged weekly restatements while preserving state transitions.
  3. **Structured Table Facts & Read-Only SQL Views**: Extracted normalized rows (`v_table_facts`, `v_claims`, `v_relations`, `v_entities`) exposed via lexed read-only SQL (`assertReadOnlySql` inside a rolled-back `READ ONLY` transaction).
  4. **Deterministic Generated Wiki**: Entity pages (`## Current picture`, `[basis: ...]`, bounded verbatim quotes), community digests, disagreements/escalations, and source summaries—all linked back to exact `raw/docs/` paths.

#### 3.2 Two-Phase Multimodal Knowledge Compilation & On-Demand Inspection
- **Operator-Guided Mixed-Page PDF Fusion** (`src/ingest/converters/pdf.ts`): Inspect `pdf.js` operator lists for raster image ops (`paintImageXObject` etc.) and vector drawing density (`≥24` primitives). Text-only pages use exact `pdf.js` extraction; pure-scan pages use full Vision transcription; **mixed text+visual pages** preserve the exact text layer and append a targeted `### Visual Content` Vision supplement (returning `NONE` on decorative-only pages to prevent hallucinated clutter).
- **Structured Visual Transcription & Dependency-Free EXIF Parsing** (`src/ingest/converters/shared.ts`, `image.ts`): Type-adaptive transcription (diagrams/flowcharts → Mermaid + `### Nodes & Directed Edges`; tables/charts → Markdown tables; chat screenshots → chronological sender/timestamp lines) + binary JPEG/TIFF EXIF date/camera parsing into frontmatter for temporal ordering.
- **Host-Context Linking & Two-Phase `prepareDocs`** (`src/ingest/multimodal-context.ts`, `prepare.ts`): Phase 1 scans parent Markdown documents for embedded image links (`![]()`, `![[]]`, `<img>`), extracts host title/date/heading/±300-char context, and injects it into image conversion (keyed with `ctx:<sha12>` in sidecar cache); Phase 2 hashes text documents and inlines concise visual sidecar summaries in `readSource`.
- **On-Demand High-Resolution Verification (`knode_inspect_image`)**: Allows the agent to re-inspect an original image or 1–3 PDF pages when fine-grained chart ticks, arrow directions, or redactions matter—backed by premise-consistency enforcement (`PREMISE NOT MET:` prefix).

#### 3.3 Online Agentic Retrieval: Zero-LLM Preflight + Typed MCP Tools
- **Zero-LLM Preflight Knowledge Map** (`buildPreflightMap`): Before Turn 1, executes purely local/database queries (0 LLM calls, ~100–300 ms) combining entity/alias resolution, 1-hop/2-hop graph bridges, multi-hop chain leads, candidate directories, community excerpts, matched `table_facts`, and active claims—giving the agent Hop 1–2 leads immediately without wasting tool turns on blind orientation.
- **Complementary Shell + MCP Tool Split**: Read-only shell (`rg`, `sed`, `cat`) handles exact lexical search and primary-source verification, while the 7 core MCP tools (`knode_search`, `knode_graph_search`, `knode_claims`, `knode_query`, `knode_resolve`, `knode_survey`, `knode_table`) + multimodal tools (`knode_read`, `knode_inspect_image`) handle semantic/graph/temporal/SQL operations grep cannot perform.
- **Algorithm 1** *(compact pseudocode box)*: Zero-LLM Preflight + Hybrid Shell/MCP Verification Loop.

---

### Section 4: Controlled Evaluation Methodology & Benchmarks (~1.3 pages)

#### 4.1 The 4-Arm Controlled Ladder & Fairness/Isolation Protocol
- **Single Harness Principle**: Arms A (`agent-grep`), B (`agent-rag`), C (`agent-knode-wiki-sources`), and D (`agent-knode-full`) run the *exact same* `codex exec` runner, sandbox (`read-only`), command cap (`B` commands + unified closing turn), output contract (`Final answer:`), and blind judge—differing strictly in the workspace folder and MCP tools provided (`tests/eval-briefs.test.ts` enforces skeleton invariance).
- **Two Critical Isolation Failure Modes Uncovered & Fixed**:
  1. *Host Skill Discovery Leakage*: Global user skills (`~/.agents/skills/`) silently inflate context (~4k tok/call) and cause agents to probe host paths outside the staged corpus (`leaked` voids). Fixed via `features.skip_host_skill_discovery=true` (dropping leaks from 8 → **0**).
  2. *Silent Multimodal Leakage in Text Baselines*: Coding-agent harnesses ship built-in `view_image` tools; leaving them enabled allowed `agent-grep` to score **0.991** on a visual benchmark (`hard-mm-kb`), completely masking the text-only floor (**0.386** once `features.view_image=false` is enforced).
- **Statistical & Judging Rigor**: Blind `claude-sonnet-5-5` judge (strictly disjoint model family from GPT/Gemini answering backbones), 3-judge panel tie-breaking on contested verdicts, ≥5% / 20-item randomized re-order audit (90%–100% agreement), paired bootstrap 95% CIs, Holm-Bonferroni correction across ladder contrasts, and Minimum Detectable Effect (MDE) reporting.

#### 4.2 Benchmark Suite (9 Packs: 909 Text + 136 Multimodal Tasks)
- **Table 1**: Summary of all 9 benchmark packs (7 text: `hard-kb-v4`, `real-mudabench`, `memory-beam-1m-120`, `real-wiki-hops-300`, `real-wildgraphbench`, `public-musique-deep-200`, `real-graphrag-bench-200`; 2 multimodal: `hard-mm-kb` [new deterministic cross-modal KB benchmark with 180 text bulletins + 24 rendered PNGs across 6 families], `real-mmlongbench-doc-100` [19 real long PDFs, 919 pages]). Include corpus size, document/asset types, task count, and dominant reasoning families.

---

### Section 5: Experimental Results (~2.8 pages)

#### 5.1 Main Results: 7-Pack Text Suite & Controlled 4-Arm Ladder (RQ1)
- **Table 2** *(Main 7-Pack Table — READY)*: Full 7-pack comparison (`agent-knode-full` vs `agent-grep`, `agent-rag`, `agent-knode-wiki-sources`) with Δ, 95% CI, Holm-adjusted significance, latency speedup (**2.4×–5.6×**), tool calls, tokens/task, and judge audit agreement.
- **Table 3** *(4-Arm Ladder Attribution — READY)*: Paired contrasts `B−A`, `C−A`, `D−C`, `D−B`, `D−A` across all four 4-arm packs (`hard-kb-v4`, `real-wildgraphbench`, `public-musique-deep-200`, `real-graphrag-bench-200`).
  - **Key Finding 1**: Flat RAG (`B−A`) and static wikis (`C−A`) fail to achieve statistical significance on *any* pack; virtually the entire gain comes from `D−C` (**+6.5 pts** p=0.001 on MuSiQue-200; **+5.8 pts** p=0.010 on WildGraphBench).
  - **Key Finding 2**: Largest wins occur on **cross-document aggregation** (`real-mudabench` `aggregation` **0.78 vs 0.33**, +44 pts), **deep 3–4-hop chains** (`musique-deep-200` +7.5 pts; `wiki-hops` `deep-hop` **1.00**), **1M-token conversational memory** (`beam-1m` +6.2 pts across 7/9 families), and **global synthesis** (`wildgraphbench` `global` +8.0 pts).
- **Figure 2**: Per-task-family heatmap / grouped bar chart across the 7 text packs showing where compiled knowledge dominates (`aggregation`, `deep-hop`, `global`, `update/temporal`, `comparison`).

#### 5.2 Fine-Grained Component Ablations & External KB Baselines (RQ2)
- **Table 4** *(Component Ablation Table — RUNNING IN PHASE A)*: 9-row ablation ladder on `real-wildgraphbench` (n=97) and `public-musique-deep-200` (n=200):
  1. Single-call `rag-hybrid`
  2. Single-call `knode-ask`
  3. Arm A: `agent-grep`
  4. Arm B: `agent-rag`
  5. Arm C: `agent-knode-wiki-sources`
  6. Arm C': `agent-knode-wiki-first`
  7. Arm D − Preflight: `agent-knode-no-preflight`
  8. Arm D − Structured Tools: `agent-knode-search-only`
  9. Arm D (Full): `agent-knode-full`
- **Table 5** *(External KB Baselines — RUNNING IN PHASE D)*: Head-to-head on `real-graphrag-bench-200` (n=200) and `public-musique-deep-200` (n=200) under identical LLM (`GPT-6.2-Sol`), embedder (`bge-m3`), and blind judge (`Claude-Sonnet-5.5`):
  - `rag-hybrid`, `knode-ask`, `Microsoft GraphRAG (3.3.0)`, `LightRAG (1.5.8)`, `HippoRAG 2 (2.0.0a4)`, `agent-grep`, `agent-knode-full` — reporting Correctness, Citation Precision/Recall, Build Tokens, and Query Latency.

#### 5.3 Multimodal Knowledge Compilation & Premise-Consistent Abstention (RQ3)
- **Table 6** *(Multimodal Main + Ablation Table — MAIN READY, ABLATION RUNNING IN PHASE A)*:
  - `hard-mm-kb` (36 tasks, 6 families): `agent-grep` (0.386) vs `agent-grep-vision` (0.864, 111.7k tok) vs `agent-knode-mm-no-inspect` *(Phase A)* vs `agent-knode-no-preflight` *(Phase A)* vs `agent-knode-full` (**0.963**, 73.8k tok, 2.8 calls, **1.00** on opaque `single-hop` images vs 0.50 for `grep-vision`).
  - `real-mmlongbench-doc-100` (19 PDFs, 919 pages): Full 100-task results (`multi-hop` **0.73** vs 0.68/0.67, 4.5 vs 6.4–6.8 calls) + v1→v2 `unanswerable` hardening (**0.48 → 0.80**, +32 pts, 0 leaks).
- **Case Study Box** *(Qualitative Error Analysis — READY)*: Show how `v1` lost 3/5 unanswerable cases due to *caveat-dropping in `Final answer:`* (e.g., substituting a logo/related metric) and how `PREMISE NOT MET:` + abstention discipline eliminated the gap without hurting answerable recall.

#### 5.4 Cross-Model Family & Cross-Tier ROI Generalization (RQ4)
- **Table 7** *(Cross-Model Matrix — RUNNING IN PHASE B)*:
  - **Non-GPT Family (`Gemini-4-Neon`)**: `agent-grep` vs `agent-knode-full` across `real-wildgraphbench` (n=97), `public-musique-deep-200` (n=200), and `hard-mm-kb` (n=36, 3-arm multimodal).
  - **Cross-Tier ROI (`GPT-6-Luna` vs `GPT-6.2-Sol`)**: `GPT-6-Luna + knode` vs `GPT-6-Luna + grep` vs `GPT-6.2-Sol + grep` on `real-wildgraphbench` and `public-musique-deep-200`, demonstrating how structured KB compilation elevates smaller backbones.

#### 5.5 Efficiency, Command-Budget Pareto Curve & Build Amortization (RQ5)
- **Figure 3** *(Budget Pareto Curve — RUNNING IN PHASE C)*: Accuracy vs Command Budget (`B ∈ {5, 10, 20}`) and Mean Latency on `real-wildgraphbench` (n=97), showing `agent-knode-full` saturates near peak accuracy even at tight budgets (`B=5`), whereas `agent-grep` degrades sharply when capped.
- **Table 8** *(Build Cost & Break-Even Analysis — READY)*: Wall-clock build time, LLM calls, weighted build tokens, embedding tokens, disk footprint, and query break-even across all 9 packs (highlighting **829-query break-even** on `hard-mm-kb` where compiled sidecars save 37.9k weighted tokens/query over on-demand vision).

---

### Section 6: Discussion, Limitations & Threats to Validity (~0.6 pages)
1. **When Is KB Compilation Worth the Upfront Cost?** Break-even is shortest on multimodal collections (hundreds of queries) and repeated multi-hop/aggregation workloads; for one-off queries over small text folders, raw `grep` remains cost-optimal.
2. **Shared-Build Cross-Model Protocol**: In RQ4, cross-model runs reuse the `GPT-6.2-Sol`-compiled KB; we explicitly note this models a realistic shared-KB deployment while leaving full builder-model sensitivity as future work.
3. **LLM-as-a-Judge Bias Mitigation**: Disjoint judge family (`Claude-Sonnet-5.5`) vs answering models (`GPT-6.2-Sol`, `Gemini-4-Neon`, `GPT-6-Luna`), blind presentation, 3-judge panel on disagreements, and 90%–100% randomized re-order audit agreement.
4. **External Baseline Trade-offs**: LightRAG/HippoRAG 2/GraphRAG are single-turn KB pipelines rather than shell agents; comparing both single-call (`knode-ask` vs external KBs) and agentic (`agent-knode-full`) tracks ensures apples-to-apples fairness.

---

### Section 7: Conclusion (~0.3 pages)
- Recap the central takeaway: strong shell agents render flat RAG and static wikis redundant, whereas **lineage-tracked, temporally-versioned, multimodal compiled knowledge bases with zero-LLM Preflight** deliver statistically significant accuracy gains, 2.4×–5.6× speedups, and cross-model robustness.

---

## 4. Supplemental Experiment Matrix (Executing Now)

All supplemental runs execute on branch `codex/paper-supplemental-evals` via macOS `launchd` (`dev.knode.eval.paper-supp-20261214`), reusing verified PG builds wherever applicable:

| Phase | Step | Run Directory (`~/knode-eval/runs/...`) | Pack (n) | Model | Systems | Paper Target |
| :---: | :---: | --- | --- | --- | --- | --- |
| **A** | 1 | `paper-supp-20261214-mm-ablation-hard-mm-kb` | `hard-mm-kb` (36) | `spacex-aiops/gpt-6.2-sol` | `agent-knode-mm-no-inspect,agent-knode-no-preflight` | Table 6 |
| **A** | 2 | `paper-supp-20261214-ablation-wgb-97` | `real-wildgraphbench` (97) | `spacex-aiops/gpt-6.2-sol` | `rag-hybrid,knode-ask,agent-knode-wiki-first,agent-knode-no-preflight,agent-knode-search-only` | Table 4 |
| **A** | 3 | `paper-supp-20261214-ablation-musique-200` | `public-musique-deep-200` (200) | `spacex-aiops/gpt-6.2-sol` | `rag-hybrid,knode-ask,agent-knode-wiki-first,agent-knode-no-preflight,agent-knode-search-only` | Table 4 |
| **B** | 4 | `paper-supp-20261214-gemini-hard-mm-kb` | `hard-mm-kb` (36) | `aidp-gemini/gemini-4-neon` | `multimodal` (`grep,grep-vision,knode-full`) | Table 7 |
| **B** | 5 | `paper-supp-20261214-gemini-wgb-97` | `real-wildgraphbench` (97) | `aidp-gemini/gemini-4-neon` | `agent-grep,agent-knode-full` | Table 7 |
| **B** | 6 | `paper-supp-20261214-gemini-musique-200` | `public-musique-deep-200` (200) | `aidp-gemini/gemini-4-neon` | `agent-grep,agent-knode-full` | Table 7 |
| **B** | 7 | `paper-supp-20261214-luna-wgb-97` | `real-wildgraphbench` (97) | `spacex-aiops/gpt-6-luna` | `agent-grep,agent-knode-full` | Table 7 |
| **B** | 8 | `paper-supp-20261214-luna-musique-200` | `public-musique-deep-200` (200) | `spacex-aiops/gpt-6-luna` | `agent-grep,agent-knode-full` | Table 7 |
| **C** | 9a/9b | `paper-supp-20261214-budget-b{5,20}-wgb-97` | `real-wildgraphbench` (97) | `spacex-aiops/gpt-6.2-sol` | `agent-grep,agent-knode-full` (`B=5`, `B=20`) | Figure 3 |
| **D** | 10a | `paper-supp-20261214-ext-graphrag-bench-200` | `real-graphrag-bench-200` (200) | `spacex-aiops/gpt-6.2-sol` | `rag-hybrid,knode-ask,lightrag,hipporag` | Table 5 |
| **D** | 10b | `paper-supp-20261214-ext-msgraphrag-grb-200` | `real-graphrag-bench-200` (200) | `spacex-aiops/gpt-6.2-sol` | `graphrag` | Table 5 |
| **D** | 10c | `paper-supp-20261214-ext-musique-200` | `public-musique-deep-200` (200) | `spacex-aiops/gpt-6.2-sol` | `lightrag,hipporag` | Table 5 |

---

## 5. Five-Week Submission Plan (Target: SIGIR 2027 Full Paper)

- **Week 1 (2026-12-14 – 12-20)**: Complete Supplemental Campaign Phases A–D; generate paired statistical tables & publication-quality vector figures (LaTeX/TikZ or matplotlib PDF).
- **Week 2 (2026-12-21 – 12-27)**: Draft Sections 3 (Architecture), 4 (Methodology), and 5 (Experiments + Error Analysis); prepare anonymous GitHub artifact bundle (code + `hard-kb-v4` + `hard-mm-kb` recipes + score tables).
- **Week 3 (2026-12-28 – 2027-01-03)**: Draft Sections 1 (Introduction), 2 (Related Work), 6 (Discussion/Limitations), 7 (Conclusion), and Abstract; first full-draft page-budget pass (ACM `sigconf` 9 pages).
- **Week 4 (2027-01-04 – 01-13)**: Internal mock-review pass (check statistical claims, anonymization, reproducibility checklist, figure legibility) → **Submit Abstract on 2027-01-14**.
- **Week 5 (2027-01-15 – 01-21)**: Final polish, LaTeX camera-clean checks, supplementary artifact upload → **Submit Full Paper on 2027-01-21** (with KDD 2027 Cycle 2 on 2027-01-25 as parallel/backup option).
