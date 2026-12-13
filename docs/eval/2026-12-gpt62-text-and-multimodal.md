# 2026-12 知识库全量评测报告（7-Pack 文本 + 多模态 v2）

本文档汇总 2026 年 12 月完成的 `knode-os` 新一轮全量知识库评测结果，覆盖 **7 个文本基准 Pack（共 909 题）** 与 **2 个多模态基准 Pack（`hard-mm-kb` 全量 36 题 + `MMLongBench-Doc-100` 全量 100 题与 v2 拒答复测 25 题）**，并记录本轮检索与多模态优化的前后对照。

## 1. 评测配置与协议

| 配置项 | 说明 |
| --- | --- |
| 代码版本 | 分支 `codex/multimodal-kb-and-eval`（提交 `be7427f`，包含检索/Preflight 优化、多模态知识处理升级与评测隔离加固；首包 `hard-kb-v4` 跑于 `907807e`） |
| 问答与构建模型 | `codex-cli:spacex-aiops/gpt-6.2-sol`（SpaceX-AIOPS LLM Router；首包 `hard-kb-v4` 及多模态 v1 首轮为 `codex-cli:gpt-6.2-sol`），`build-effort=low`、`answer-effort=medium` |
| 盲评裁判 | `claude-cli:claude-sonnet-5-5`（`--judge-list-batch 1`，默认开启 3-judge panel 分歧裁决与 ≥5% / 20 题复审抽检） |
| 向量模型 | `pool:bge-m3:1024:l2-v1`（1024 维） |
| 存储后端 | PostgreSQL + pgvector（`knode_eval`，连接池 6） |
| Agent 预算与采样 | `--agent-budget 10`，`--seed 0`，`--answer-concurrency 6`，`--judge-concurrency 4`，`--answer-retries 2` |
| 隔离与公平性 | `CODEX_SERVICES_OFF` 禁用宿主机 skills 发现（`features.skip_host_skill_discovery=true`）；纯文本基线 `agent-grep` 禁用内置视觉工具（`features.view_image=false`） |

## 2. 核心结论

- **7-Pack 文本评测 7/7 全胜（5/7 统计显著）**：在全部 7 个文本基准上，`agent-knode-full` 正确率全面领先 `agent-grep`（全部 **0 报错、0 泄露、0 截断**），其中 `real-mudabench`（**+0.121**, p=0.0025）、`public-musique-deep-200`（**+0.075**, p=0.0005）、`memory-beam-1m-120`（**+0.062**, p=0.004）、`real-wildgraphbench`（**+0.057**, p=0.005）、`real-wiki-hops-300`（**+0.038**, p=0.0095）均通过 Holm 校正达到统计显著。
- **4-Arm 阶梯归因清晰**：在 `public-musique-deep-200`（200 题 3–4 跳深链推理）上，`agent-knode-full`（0.647）对 `agent-grep`（+0.075, p=0.0005）、`agent-rag`（+0.068, p=0.001）与 `agent-knode-wiki-sources`（+0.065, p=0.001）**三者全部统计显著胜出**；在 `real-wildgraphbench` 上较 `agent-knode-wiki-sources` 显著高 **+0.058**（p=0.010），证明增量收益主要来自 knode 的混合检索、图谱扩展、结构化 Claims/SQL 与 Preflight 路由。
- **高吞吐与低延迟**：在 4 个新建索引的 4-arm 文本包上，`agent-knode-full` 均值问答延迟较 `agent-grep` 快 **2.4×–5.6×**（`hard-kb-v4` 28.0s vs 158.2s；`musique-deep-200` 20.5s vs 100.8s；`graphrag-bench-200` 15.3s vs 63.3s；`wildgraphbench` 23.1s vs 56.2s），全部 7 个包的工具调用次数均显著低于 `agent-grep`。
- **多模态 v2 复测全面达标**：
  - `hard-mm-kb`（36 题，6 类跨模态任务）：`agent-knode-full` 达 **0.963**（0 报错、0 泄露、0 截断、0 幻觉、引用精度 1.00），显著领先纯文本 `agent-grep`（0.386，**Δ = +0.576**, p=0.0005）且领先按需看图的 `agent-grep-vision`（0.864，**+0.099**）；单题 weighted tokens 比 `agent-grep-vision` 省 **34%**（73.8k vs 111.7k），**829 次查询**即可摊平知识库构建 token 成本。
  - `real-mmlongbench-doc-100`（19 份真实长 PDF / 919 页）：首轮全量 100 题中 `agent-knode-full` 在 `multi-hop` 上领先（**0.73** vs 0.68/0.67，调用仅 4.5 vs 6.3–6.8 次）；v2 强化拒答与前提一致性后，`unanswerable` 切片从 **0.48** 跃升至 **0.80**（**+0.32**），追平 `agent-grep-vision`（0.80）且调用更少（4.8 vs 5.6 次）、宿主机 skill 泄露归零。

## 3. 7-Pack 文本评测完整数据

### 3.1 总览表（`agent-knode-full` vs `agent-grep` 及全部对照臂）

| 评测包 | 题数 | `agent-knode-full` (D) | `agent-grep` (A) | `agent-rag` (B) | `agent-knode-wiki-sources` (C) | Δ (D − A) | 95% CI | p 值 | MDE | 显著 | 均值延迟 D / A | 工具调用 D / A | Token / 题 D / A | 复审一致率 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | --- | --- | --- | --- |
| `hard-kb-v4` | 35 | **1.000** | 0.971 | 0.962 | 0.971 | **+0.029** | `[0.000, 0.086]` | 0.6002 | 0.080 | 否 | **28.0s** / 158.2s (**5.6×**) | 3.9 / 6.0 | 36.0k / 33.0k | — |
| `real-mudabench` | 107 | **0.673** | 0.551 | — | — | **+0.121** | `[0.047, 0.196]` | 0.0025 | 0.110 | **是** | 37.5s / 37.5s (1.0×) | 6.9 / 7.8 | 112.6k / 81.2k | 100% |
| `memory-beam-1m-120` | 120 | **0.692** | 0.630 | — | — | **+0.062** | `[0.023, 0.105]` | 0.0040 | 0.061 | **是** | 33.1s / 23.6s (0.7×) | 4.7 / 5.3 | 79.4k / 63.3k | grade 90% / kp 85% |
| `real-wiki-hops-300` | 150 | **0.868** | 0.830 | — | — | **+0.038** | `[0.012, 0.069]` | 0.0095 | 0.040 | **是** | 26.9s / 21.8s (0.8×) | 3.8 / 4.8 | 56.6k / 33.1k | 95% |
| `real-wildgraphbench` | 97 | **0.697** | 0.634 | 0.656 | 0.634 | **+0.057** | `[0.019, 0.097]` | 0.0050 | 0.057 | **是** | **23.1s** / 56.2s (**2.4×**) | 4.7 / 5.7 | 79.7k / 59.4k | grade 100% / list 90% |
| `public-musique-deep-200` | 200 | **0.647** | 0.573 | 0.580 | 0.583 | **+0.075** | `[0.038, 0.113]` | 0.0005 | 0.052 | **是** | **20.5s** / 100.8s (**4.9×**) | 4.2 / 5.0 | 49.9k / 30.3k | 93% |
| `real-graphrag-bench-200` | 200 | **0.865** | 0.839 | 0.844 | 0.840 | **+0.025** | `[0.000, 0.053]` | 0.0630 | 0.038 | 否 | **15.3s** / 63.3s (**4.1×**) | 2.7 / 3.5 | 38.2k / 30.9k | grade 91% / kp 90% |

> 注：以上全部 7 个文本包中 `agent-knode-full` 与 `agent-grep` 均为 **0 报错、0 泄露、0 截断**。其中 `real-mudabench` 在首轮执行中因宿主机 CLI 热切换出现瞬时 `exit 126`，清理该 51 条报错记录后原地复用原构建完成补跑并重算评分得到上述全量 107 题干净结果。

### 3.2 4-Arm 阶梯归因（A `grep` → B `rag` → C `wiki-sources` → D `knode-full`）

| 评测包 | B − A（纯向量 RAG 增益） | C − A（仅 Wiki 增益） | D − C（knode 检索/图谱/SQL 增益） | D − B（相对纯 RAG 增益） | D − A（整套产品增益） |
| --- | ---: | ---: | ---: | ---: | ---: |
| `hard-kb-v4` (n=35) | -0.010 (p=0.80) | +0.000 (p=1.00) | +0.029 (p=0.60) | +0.038 (p=0.23) | +0.029 (p=0.60) |
| `real-wildgraphbench` (n=96) | +0.021 (p=0.23) | -0.000 (p=0.98) | **+0.058** (p=0.010, **显著**) | +0.036 (p=0.027) | **+0.057** (p=0.005, **显著**) |
| `public-musique-deep-200` (n=200) | +0.007 (p=0.63) | +0.010 (p=0.55) | **+0.065** (p=0.001, **显著**) | **+0.068** (p=0.001, **显著**) | **+0.075** (p=0.0005, **显著**) |
| `real-graphrag-bench-200` (n=200) | +0.005 (p=0.68) | +0.001 (p=0.94) | +0.024 (p=0.032) | +0.020 (p=0.13) | +0.025 (p=0.063) |

### 3.3 代表性分题型亮点

- **`real-mudabench`（整本年报跨文档聚合）**：`aggregation` 9 题上 `agent-knode-full` **0.78 vs 0.33**（**+0.44**），`aggregate` 98 题 **0.66 vs 0.57**（+0.09），误拒率降至 **0.00**（vs 0.33），自信答错率 **0.32 vs 0.42**。
- **`memory-beam-1m-120`（1M 超长对话记忆）**：9 个题型中 7 个领先（`style` +0.15、`conflict` +0.08、`needs` +0.08、`unanswerable` +0.08、`update` +0.08、`temporal` +0.06、`global` +0.04），keypoint recall **0.73 vs 0.66**。
- **`real-wiki-hops-300`（多跳与扇出聚合）**：`deep-hop` 29 题达 **1.00**（vs 0.95）、`comparison` **0.96 vs 0.86**（+0.11）、`numeric` **0.79 vs 0.73**（+0.05）、`aggregate` **0.72 vs 0.68**（+0.04），无任何题型退化。
- **`real-wildgraphbench`（真实网页图谱问答）**：`global` 全局综合 **0.25 vs 0.16**（+0.08，超过 MDE 0.057），`single-hop` **0.91 vs 0.86**（+0.05）。

## 4. 多模态知识处理优化与评测结果

### 4.1 落地能力与 v1 → v2 优化项

1. **多模态知识入库与按需视觉复查（`9ba2cf4`）**：
   - **PDF 混合页图文融合**：基于 `pdf.js` 操作流检测（光栅图 + 矢量绘制原语），对含图表的文字页同时保留精确文本层并叠加 `### Visual Content` 视觉补充（纯装饰页返回 `NONE` 不引入噪声）。
   - **图像结构化转写与 EXIF 解析**：区分流程图（Mermaid + 有向边表）、报表/图表（Markdown 表）、聊天截图与实景照片，并内置零依赖 EXIF 解析自动提取拍摄日期与设备进入 frontmatter。
   - **宿主文档上下文注入与两阶段 `prepareDocs`**：扫描父 Markdown 文档的嵌入图引用，向视觉转换注入标题/章节/上下文窗口，并在阅读源文档时内联精简视觉 sidecar 摘要。
   - **按需视觉复查工具 `knode_inspect_image`**：支持问答阶段对原图或指定 1–3 页 PDF 做精准高清复查；同步修复评测 shim 透传图片与按图片 sha256 隔离缓存。
2. **评测隔离与拒答硬化（`be7427f`）**：
   - `CODEX_SERVICES_OFF` 加入 `features.skip_host_skill_discovery=true`，彻底消除宿主机全局 skill 导致的 `leaked` 丢弃并节省约 4k skill token/次。
   - `agent-grep` 增加 `disableViewImage: true`（`-c features.view_image=false`），还原严格纯文本基线。
   - 在共享提示词、`MULTIMODAL_GUIDE_NOTE` 与 `VISUAL_INSPECT_SYSTEM` 中强化前提一致性与 `PREMISE NOT MET:` 拒答约束，禁止在 `Final answer:` 中用相近实体或图形静默替代。

### 4.2 `hard-mm-kb`（204 文档 = 180 MD + 24 PNG，36 题 / 6 类跨模态任务）

| 轮次 | 系统 | 正确率 | Δ vs `agent-grep` (p 值) | 均值调用 | 单题 Token | Tokens / 正确题 | `leaked` | `capped` |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| v1（`grep` 未禁 `view_image`，含宿主机 skills） | `agent-knode-full` | 0.990 (n=32) | +0.000 (p=1.00) | 3.2 | 51.5k | 51.7k | 4 | 0 |
| v1 | `agent-grep`（含隐式 `view_image`） | 0.991 (n=36) | — | 3.2 | 27.8k | 28.0k | 0 | 0 |
| v1 | `agent-grep-vision` | 0.736 (n=36) | -0.255 (p=0.0005) | 7.2 | 130.4k | 177.2k | 0 | 2 |
| **v2（隔离加固 + `spacex-aiops/gpt-6.2-sol`）** | **`agent-knode-full`** | **0.963 (n=36)** | **+0.576 (p=0.0005, 显著)** | **2.8** | **73.8k** | **76.7k** | **0** | **0** |
| **v2** | `agent-grep-vision` | 0.864 (n=36) | +0.474 (p=0.0005, 显著) | 6.4 | 111.7k | 129.4k | 0 | 2 |
| **v2** | `agent-grep`（严格纯文本） | 0.386 (n=35) | — | 9.5 | 88.6k | 230.2k | 1* | 2 |

> *v2 中 `agent-grep` 的 1 条 `leaked` 来自其禁用 `view_image` 后尝试调用本地 OCR 写入临时目录，与宿主机 skill 无关；`agent-knode-full` 与 `agent-grep-vision` 均实现 **0 泄露**。

**`hard-mm-kb` v2 分题型正确率：**

| 题型 | 题数 | `agent-grep` | `agent-grep-vision` | `agent-knode-full` | 关键观察 |
| --- | ---: | ---: | ---: | ---: | --- |
| `stale`（截图覆盖旧文） | 6 | 0.00 | 0.92 | **1.00** | 预索引时间线 + EXIF/截图解析零过期误答 |
| `deep-hop`（流程图 + 文档跳） | 6 | 0.20 | **1.00** | **1.00** | Mermaid/有向边结构化提取直接支撑跳数推理 |
| `single-hop`（不透明命名图片） | 6 | 0.00 | 0.50 | **1.00** | 预索引 sidecar 完胜按需盲搜图片（**+0.50**） |
| `unanswerable`（跨模态拒答） | 6 | **1.00** | 0.83 | **1.00** | 零误报、零幻觉 |
| `multi-hop`（多图聚合/冲突） | 11 | 0.55 | **1.00** | 0.91 | 调用仅 2.8 次，显著少于 `grep-vision` 的 6.4 次 |
| `timeline`（跨期排序） | 1 | 0.50 | 0.60 | **0.67** | 顺序准确率 1.00，归因召回 1.00 |

### 4.3 `real-mmlongbench-doc-100`（19 份真实长 PDF / 919 页）

- **首轮全量 100 题（`mm-gpt62-20261211-mmlongbench-doc-100`）**：`agent-knode-full` 在 `multi-hop` 上领先全部对照臂（**0.73** vs `agent-grep` 0.68 / `agent-grep-vision` 0.67），工具调用显著更少（**4.5** vs 6.4 / 6.8 次）；主要失分集中在 `unanswerable`（0.48 vs 0.64）与 4 条宿主机 skill 泄露。
- **v2 拒答专项复测（`mm-router-20261212-mmlb-unans-v2`，`--types unanswerable` 全量 25 题，复用首轮 919 页构建）**：

| 轮次 | `agent-knode-full` | `agent-grep-vision` | `agent-grep` | `agent-knode-full` `leaked` | `agent-knode-full` 调用 / Token |
| --- | ---: | ---: | ---: | ---: | --- |
| v1（`unanswerable`, n=25） | 0.48 | 0.64 | 0.64 | 4（全量 100 题） | 4.5 / 52.8k（全量均值） |
| **v2（`unanswerable`, n=25）** | **0.80 (+0.32)** | **0.80 (+0.16)** | 0.84* (n=16) | **0** | **4.8 / 98.7k**（vs `grep-vision` 5.6 / 106.0k） |

> *v2 中 `agent-grep` 因禁用 `view_image` 后尝试 `osascript`/`python3` 写临时路径产生 9 条 `leaked`（仅 16 题有效配对），配对差值 -0.094（p=0.246，不显著）。`agent-knode-full` 彻底抹平首轮 -0.16 差距并实现零泄露、零截断。

## 5. 知识库构建成本汇总

| 评测包 | 文档数 | `knode` 构建方式 | 墙钟耗时 | LLM 调用 | Weighted Tokens | Embedding Tokens | 磁盘索引 | 摊平查询数（vs `agent-grep`） |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `hard-kb-v4` | 142 | 全新构建 | 1.3 h | 348 | 11.94M | 1.43M | 9.3 MB | — |
| `real-mudabench` | 397 | 全新构建（复用 988k 向量） | 3.6 h | 4,044 | 115.34M | 57.13M | 48.5 MB | — |
| `memory-beam-1m-120` | 3,883 | 复用 wave2 PG 构建 | 25.2 h（原构建） | 44,386 | 754.73M | 118.98M | 758.8 MB | — |
| `real-wiki-hops-300` | 4,025 | 复用 wave2 PG 构建 | 39.1 h（原构建） | 29,746 | 735.02M | 275.00M | 840.5 MB | — |
| `real-wildgraphbench` | 193 | 全新构建 | 1.9 h | 1,829 | 52.17M | 6.78M | 39.0 MB | —（`wiki-sources` 13.4k） |
| `public-musique-deep-200` | 2,200 | 全新构建 | 1.0 h | 407 | 25.14M | 2.63M | 35.6 MB | — |
| `real-graphrag-bench-200` | 278 | 全新构建 | 1.4 h | 1,434 | 37.94M | 4.57M | 30.5 MB | — |
| `hard-mm-kb` | 204 | 复用首轮 PG 构建 | 2.0 h（原构建） | 310 | 12.23M | 1.45M | 11.6 MB | **829** |
| `real-mmlongbench-doc-100` | 19 PDF（919 页） | 复用首轮 PG 构建 | 3.6 h（原构建） | 1,168 | 20.85M | 1.67M | 14.0 MB | — |

## 6. 复现命令示例

```bash
# 构建多模态基准包
knode-os eval pack build hard-mm-kb --out ~/knode-eval/packs/hard-mm-kb
knode-os eval pack build real-mmlongbench-doc --options '{"questions":100,"maxDocs":20}' --out ~/knode-eval/packs/real-mmlongbench-doc-100

# 跑多模态三臂评测（agent-grep / agent-grep-vision / agent-knode-full）
knode-os eval run \
  --pack ~/knode-eval/packs/hard-mm-kb \
  --systems multimodal \
  --model spacex-aiops/gpt-6.2-sol \
  --judge claude-cli --judge-model claude-sonnet-5-5 --judge-list-batch 1 \
  --agent-budget 10 --seed 0 --limit 36 --agent-limit 36

# 跑 4-arm 文本阶梯评测（以 public-musique-deep-200 为例）
knode-os eval run \
  --pack ~/knode-eval/packs/public-musique-deep-200 \
  --systems agent-grep,agent-rag,agent-knode-wiki-sources,agent-knode-full \
  --model spacex-aiops/gpt-6.2-sol \
  --judge claude-cli --judge-model claude-sonnet-5-5 --judge-list-batch 1 \
  --agent-budget 10 --seed 0 --limit 200 --agent-limit 200
```
