import crypto from 'node:crypto';
import { PackIssues } from '../pack.js';
import { fillerSections, rngOf, Section } from './hard-kb-filler.js';
import { registerRecipe } from './index.js';
import { PackWriter } from './writer.js';

/**
 * Hard-KB benchmark pack: a deterministic, model-free enterprise corpus built to
 * separate a compiled knowledge base (alias resolution, graph bridges, claim
 * supersession, conflict detection, table facts, semantic search) from an agent
 * that greps, across 7 task families (35 primary tasks).
 *
 * The first design (pack version 3) did not separate them: its documents were
 * ~300 bytes each under directories named for their family, and its questions
 * carried a word found in one document only, so `rg` then `cat` answered 99% in
 * under three steps. This design removes those three handles:
 *
 *  - every document is one issue of a group bulletin at an opaque path
 *    (archive/s1..s4/doc-NNN.md), titled by its issue number;
 *  - an issue is ~11 KB of routine sections (hard-kb-filler.ts) with the planted
 *    fact as one section among them, so the corpus (~1.6 MB) cannot be dumped;
 *  - no word of a question finds its answer alone: the names a question uses are
 *    common across the bulletins, an alias or a paraphrase stands where the
 *    answer's own words would be, and the same measure of another period,
 *    version or site sits in other issues.
 */

/** 4 (2026-11-30): bulletins at opaque paths, ~11 KB each, questions without a word unique to their answer. */
export const HARD_KB_VERSION = 4;

/** Routine text an issue carries beside what is planted in it (bytes). */
const FILLER_BYTES = 10_400;

interface SubsidiaryRow {
  code: string;
  name: string;
  region: string;
  grossMarginPct: number;
  rdSpendM: number;
  revenueM: number;
  pue: number | null;
  dcNode: string | null;
  headcount: number;
}

export const SUBSIDIARIES: readonly SubsidiaryRow[] = [
  { code: 'SUB-01', name: '华东智联科技', region: '华东', grossMarginPct: 22.4, rdSpendM: 12.6, revenueM: 185.0, pue: 1.18, dcNode: '杭州余杭一区', headcount: 420 },
  { code: 'SUB-02', name: '苏州微电子', region: '华东', grossMarginPct: 31.8, rdSpendM: 18.4, revenueM: 240.0, pue: null, dcNode: null, headcount: 510 },
  { code: 'SUB-03', name: '上海云帆软件', region: '华东', grossMarginPct: 24.1, rdSpendM: 9.5, revenueM: 142.0, pue: 1.24, dcNode: '上海临港二区', headcount: 310 },
  { code: 'SUB-04', name: '南京星海传感', region: '华东', grossMarginPct: 23.6, rdSpendM: 6.2, revenueM: 98.0, pue: null, dcNode: null, headcount: 215 },
  { code: 'SUB-05', name: '深圳鹏程算力', region: '华南', grossMarginPct: 21.9, rdSpendM: 15.8, revenueM: 265.0, pue: 1.14, dcNode: '深圳前海算力港', headcount: 490 },
  { code: 'SUB-06', name: '广州岭南工业云', region: '华南', grossMarginPct: 28.5, rdSpendM: 11.2, revenueM: 176.0, pue: 1.29, dcNode: '广州南沙节点', headcount: 340 },
  { code: 'SUB-07', name: '东莞精密模组', region: '华南', grossMarginPct: 19.8, rdSpendM: 4.5, revenueM: 132.0, pue: null, dcNode: null, headcount: 680 },
  { code: 'SUB-08', name: '珠海航宇测控', region: '华南', grossMarginPct: 34.2, rdSpendM: 14.1, revenueM: 158.0, pue: null, dcNode: null, headcount: 295 },
  { code: 'SUB-09', name: '北京启明引擎', region: '华北', grossMarginPct: 41.0, rdSpendM: 29.5, revenueM: 312.0, pue: 1.21, dcNode: '北京亦庄核心机房', headcount: 610 },
  { code: 'SUB-10', name: '天津海河储能', region: '华北', grossMarginPct: 20.5, rdSpendM: 10.4, revenueM: 194.0, pue: null, dcNode: null, headcount: 440 },
  { code: 'SUB-11', name: '石家庄冀云运维', region: '华北', grossMarginPct: 26.7, rdSpendM: 5.1, revenueM: 88.0, pue: 1.16, dcNode: '张家口怀来冷源港', headcount: 260 },
  { code: 'SUB-12', name: '青岛海洋物联', region: '华北', grossMarginPct: 29.3, rdSpendM: 8.7, revenueM: 121.0, pue: null, dcNode: null, headcount: 275 },
  { code: 'SUB-13', name: '成都天府视觉', region: '西南', grossMarginPct: 23.2, rdSpendM: 11.9, revenueM: 164.0, pue: 1.15, dcNode: '成都雅安水电节点', headcount: 380 },
  { code: 'SUB-14', name: '重庆山城车控', region: '西南', grossMarginPct: 27.4, rdSpendM: 13.0, revenueM: 208.0, pue: 1.27, dcNode: '重庆两江边缘中心', headcount: 455 },
  { code: 'SUB-15', name: '贵阳黔数冷备', region: '西南', grossMarginPct: 33.1, rdSpendM: 7.4, revenueM: 115.0, pue: 1.11, dcNode: '贵安溶洞超算港', headcount: 230 },
  { code: 'SUB-16', name: '昆明滇云遥感', region: '西南', grossMarginPct: 24.8, rdSpendM: 5.8, revenueM: 79.0, pue: null, dcNode: null, headcount: 190 },
  { code: 'SUB-17', name: '武汉光谷互联', region: '华中', grossMarginPct: 22.9, rdSpendM: 14.3, revenueM: 223.0, pue: 1.22, dcNode: '武汉光谷三期', headcount: 470 },
  { code: 'SUB-18', name: '长沙麓谷装备', region: '华中', grossMarginPct: 25.6, rdSpendM: 9.8, revenueM: 169.0, pue: null, dcNode: null, headcount: 395 },
  { code: 'SUB-19', name: '郑州中原物流数科', region: '华中', grossMarginPct: 18.9, rdSpendM: 6.9, revenueM: 148.0, pue: 1.31, dcNode: '郑州航空港节点', headcount: 350 },
  { code: 'SUB-20', name: '合肥江淮芯测', region: '华东', grossMarginPct: 24.4, rdSpendM: 8.6, revenueM: 137.0, pue: null, dcNode: null, headcount: 285 },
  { code: 'SUB-21', name: '西安秦岭航天算力', region: '西北', grossMarginPct: 36.5, rdSpendM: 19.2, revenueM: 205.0, pue: 1.19, dcNode: '西安沣西算力中心', headcount: 365 },
  { code: 'SUB-22', name: '兰州河西绿能', region: '西北', grossMarginPct: 21.1, rdSpendM: 7.1, revenueM: 109.0, pue: 1.13, dcNode: '中卫沙漠液冷港', headcount: 245 },
  { code: 'SUB-23', name: '沈阳辽沈自动化', region: '东北', grossMarginPct: 20.2, rdSpendM: 8.9, revenueM: 152.0, pue: null, dcNode: null, headcount: 410 },
  { code: 'SUB-24', name: '大连渤海软件园', region: '东北', grossMarginPct: 27.9, rdSpendM: 6.4, revenueM: 118.0, pue: 1.25, dcNode: '大连旅顺海冷节点', headcount: 300 },
];

/** A subsidiary's figures in an earlier quarter: beside 2025 Q3 in its table, and different enough to change an answer read from the wrong column. */
export function priorQuarter(sub: SubsidiaryRow, period: '2024Q4' | '2025Q2'): { revenueM: number; grossMarginPct: number; rdSpendM: number; headcount: number; pue: number | null } {
  const r = rngOf(`prior|${sub.code}|${period}`);
  return {
    revenueM: sub.revenueM * (0.84 + r() * 0.22),
    grossMarginPct: sub.grossMarginPct + (r() * 8 - 4),
    rdSpendM: sub.rdSpendM * (0.7 + r() * 0.5),
    headcount: Math.round(sub.headcount * (0.9 + r() * 0.12)),
    pue: sub.pue === null ? null : sub.pue + (r() * 0.12 - 0.05),
  };
}

function subsidiarySection(sub: SubsidiaryRow): Section {
  const q4 = priorQuarter(sub, '2024Q4');
  const q2 = priorQuarter(sub, '2025Q2');
  const row = (label: string, a: string, b: string, c: string, unit: string) => `| ${label} | ${a} | ${b} | ${c} | ${unit} |`;
  const lines = [
    `${sub.name}（编码 ${sub.code}，隶属 **${sub.region}大区**）报送季度经营数据如下（区域子公司口径），2025年Q3 为本期数，其余两列为历史对照：`,
    '',
    '| 指标 | 2024年Q4 | 2025年Q2 | 2025年Q3 | 单位 |',
    '| --- | --- | --- | --- | --- |',
    row('营业收入', q4.revenueM.toFixed(1), q2.revenueM.toFixed(1), sub.revenueM.toFixed(1), '百万元'),
    row('毛利率', `${q4.grossMarginPct.toFixed(1)}%`, `${q2.grossMarginPct.toFixed(1)}%`, `${sub.grossMarginPct.toFixed(1)}%`, '%'),
    row('研发投入', q4.rdSpendM.toFixed(1), q2.rdSpendM.toFixed(1), sub.rdSpendM.toFixed(1), '百万元'),
    row('期末员工人数', String(q4.headcount), String(q2.headcount), String(sub.headcount), '人'),
    ...(sub.pue !== null ? [row('数据中心节点 PUE', q4.pue!.toFixed(2), q2.pue!.toFixed(2), sub.pue.toFixed(2), '比值')] : []),
    '',
    sub.dcNode ? `说明：${sub.name}下辖数据中心节点「${sub.dcNode}」，表中 PUE 为该节点实测值。` : `说明：${sub.name}不运营自建数据中心节点。`,
  ];
  return { heading: '经营与财务', body: lines.join('\n') };
}

interface Plan {
  key: string;
  date: string;
  planted: Section[];
}

const NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];

/** One issue of the bulletin: the planted sections among routine ones, never first or last. */
function bulletin(plan: Plan, title: string): string {
  const sections = fillerSections(plan.key, FILLER_BYTES, plan.planted.map((s) => s.heading));
  const r = rngOf(`slot|${plan.key}`);
  for (const s of plan.planted) sections.splice(2 + Math.floor(r() * (sections.length - 3)), 0, s);
  return [
    '---',
    `title: ${title}`,
    `date: ${plan.date}`,
    '---',
    '',
    `# ${title}`,
    '',
    `编发：集团办公室 ｜ 发布日期：${plan.date} ｜ 阅读范围：内部`,
    '',
    ...sections.flatMap((s, i) => [`## ${NUMERALS[i] ?? String(i + 1)}、${s.heading}`, '', s.body.trim(), '']),
  ].join('\n');
}

const memo = (lead: string, lines: string[]): string => [lead, '', ...lines].join('\n');

export async function buildHardKbPack(dir: string): Promise<PackIssues> {
  const writer = new PackWriter(dir, {
    id: 'hard-kb',
    version: HARD_KB_VERSION,
    title: 'Hard-KB: 7-Family Knowledge Base Discrimination Suite',
    domain: 'finance',
    languages: ['zh', 'en'],
    description:
      'Deterministic corpus of 142 group bulletins (~11 KB each, opaque paths) testing 7 families where a compiled knowledge base should beat grep: cross-lingual/alias resolution, lexical-blind paraphrase, 3-hop bridges, silent supersession, cross-department contradictions, 24-document table aggregation, and lookalike/absence traps. No word of a question finds its answer alone.',
    builder: { recipe: 'hard-kb', options: { families: 7, tasksPerFamily: 5, fillerBytes: FILLER_BYTES } },
  });

  const plans: Plan[] = [];
  const plant = (key: string, date: string, heading: string, body: string): void => {
    plans.push({ key, date, planted: [{ heading, body }] });
  };

  // =========================================================================
  // 1. Cross-lingual & alias: the question's name never stands in the answer's
  //    section; the same measure of another quarter, phase or version does.
  // =========================================================================
  plant('gpu-alloc-q3', '2025-07-18', '供应链与采购', memo('本期转发加速硬件配额确认备忘录（英文原文摘录）：', [
    'Confirmed Q3 2025 hardware allocation after supplier review:',
    '',
    '- **NVDA** committed 1,440 units of B200 HGX trays at a blended unit price of $318,000 per 8-GPU node, with final batch customs clearance scheduled for 2025-09-22.',
    '- **AMD** allocated 320 MI325X evaluation nodes under a deferred acceptance contract expiring 2025-11-30.',
    '- All B200 packaging slots are locked on **TSMC** CoWoS-L line AP6-B.',
  ]));
  plant('x-gpu-q2', '2025-04-16', '供应链与采购', memo('本期转发加速硬件配额确认备忘录（英文原文摘录）：', [
    'Confirmed Q2 2025 hardware allocation after supplier review:',
    '',
    '- **NVDA** committed 1,120 units of H200 HGX trays at a blended unit price of $305,000 per 8-GPU node.',
    '- **AMD** allocated 180 MI300X evaluation nodes under a deferred acceptance contract.',
  ]));
  plant('x-gpu-q4', '2025-01-10', '供应链与采购', memo('本期转发加速硬件配额结项备忘录（英文原文摘录）：', [
    'Closing note for the Q4 2024 hardware allocation:',
    '',
    '- **NVDA** delivered 960 units of H200 HGX trays at a blended unit price of $289,000 per 8-GPU node; no units were carried over.',
  ]));

  plant('meridian-power-p2', '2025-08-04', '资本开支与基建', memo('本期转发供电与散热签核报告（英文原文摘录）：', [
    'Thermal engineering completed full-load burn-in for **Project Meridian** Phase-2:',
    '',
    '- Rack density stabilized at 112 kW per liquid-cooled cabinet using direct-to-chip cold plates.',
    '- Total committed IT load for Phase-2 is **46.8 MW**, supplied by dual 110kV substations.',
    '- Coolant loop redundancy passed N+2 failover testing with zero thermal throttling.',
  ]));
  plant('x-meridian-p1', '2024-11-20', '资本开支与基建', memo('本期转发供电与散热签核报告（英文原文摘录）：', [
    'Thermal engineering completed full-load burn-in for **Project Meridian** Phase-1:',
    '',
    '- Rack density stabilized at 86 kW per liquid-cooled cabinet.',
    '- Total committed IT load for Phase-1 is 28.4 MW, supplied by a single 110kV substation.',
  ]));

  plant('aurora-bench-v34', '2025-08-19', '数据与算法', memo('本期转发存储压测报告（英文原文摘录）：', [
    'Production storage telemetry for **Project Aurora** v3.4 across 128 NVMe-oF storage nodes:',
    '',
    '- Sustained aggregate write bandwidth during 175B-parameter checkpointing reached **1.84 TB/s**.',
    '- Metadata p99 latency under 64k concurrent POSIX stat calls remained at 2.3 ms.',
    '- Erasure coding overhead was lowered to 1.25x using 16+4 Reed-Solomon stripes.',
  ]));
  plant('x-aurora-v33', '2025-05-08', '数据与算法', memo('本期转发存储压测报告（英文原文摘录）：', [
    'Production storage telemetry for **Project Aurora** v3.3 across 96 NVMe-oF storage nodes:',
    '',
    '- Sustained aggregate write bandwidth during checkpointing reached 1.52 TB/s.',
  ]));
  plant('x-aurora-v32', '2025-02-11', '数据与算法', memo('本期转发存储压测报告（英文原文摘录）：', [
    'Production storage telemetry for **Project Aurora** v3.2 across 64 NVMe-oF storage nodes:',
    '',
    '- Sustained aggregate write bandwidth during checkpointing reached 1.21 TB/s.',
  ]));

  plant('asml-highna', '2025-06-11', '供应链与采购', memo('本期转发晶圆厂就绪简报（英文原文摘录）：', [
    'Joint fab readiness brief with partner foundries:',
    '',
    '- **ASML** confirmed that the EXE:5200 High-NA EUV scanner installation window for partner line F18-P9 is locked to **2026-02-10** with an annual maintenance retainer of **EUR 11.4M**.',
    '- Spare tin-droplet generator modules will be staged in Osaka starting Q4 2025.',
  ]));
  plant('x-asml-nxe', '2025-03-18', '供应链与采购', memo('本期转发晶圆厂就绪简报（英文原文摘录）：', [
    'Joint fab readiness brief with partner foundries:',
    '',
    '- **ASML** confirmed that the NXE:3800E EUV scanner (standard numerical aperture) installation window for partner line F18-P7 is locked to 2025-10-20 with an annual maintenance retainer of EUR 7.9M.',
  ]));

  plant('tsmc-n2', '2025-07-02', '供应链与采购', memo('本期转发先进制程报价单（英文原文摘录）：', [
    'Commercial terms finalized for next-generation accelerator silicon:',
    '',
    '- **TSMC** quoted **$29,500 per 300mm wafer** for N2 risk production lots with a minimum reservation deposit of $42M.',
    '- CoWoS-L interposer yield reached 91.4% on the July validation run.',
  ]));
  plant('x-tsmc-n3e', '2024-12-05', '供应链与采购', memo('本期转发先进制程报价单（英文原文摘录）：', [
    'Commercial terms renewed for current-generation accelerator silicon:',
    '',
    '- **TSMC** quoted $19,800 per 300mm wafer for N3E production lots with a minimum reservation deposit of $25M.',
  ]));

  // =========================================================================
  // 2. Lexical-blind paraphrase: the question's words are in routine sections
  //    of many issues, not in the section that answers it.
  // =========================================================================
  plant('liquidity-note', '2025-07-25', '供应链与采购', memo('风控小组对供应商宏远精密进行了半年度财务体检：', [
    '- 该企业季度经营性现金流入净额已连续三个季度为负（累计净流出 1.42 亿元），应收账款周转天数拉长至 168 天。',
    '- 短期偿债备付率跌破 **0.72**，触发了银团授信紧缩条款，银行方面已要求其补充价值 6,000 万元的厂房抵押物。',
    '- 建议采购部暂停对其发放超过 90 天的预付款项，并同步导入备选供应商。',
  ]));
  plant('v4-schedule', '2025-08-12', '项目与里程碑', memo('工程效能委员会评审了 V4 推理引擎的量产节奏：', [
    '- 首席架构师周明远因个人家庭原因于 2025 年 7 月底结束履职，其负责的编译器后端算子融合模块尚未完成交接验收。',
    '- 受上述人事变动影响，V4 推理引擎的流片与上线窗口被迫顺延至 **2026年第二季度**（较原计划延后 4 个月）。',
    '- 临时由林舒接管架构评审工作，并从编译器团队抽调 6 名资深工程师补位。',
  ]));
  plant('eu-residency', '2025-06-28', '合规与审计', memo('法务与隐私保护办公室完成德法两地医院试点项目的审查：', [
    '- 患者 DICOM 影像原始切片严禁离开欧盟境内机房，模型训练必须改在法兰克福独立隔离集群内完成。',
    '- 因禁止原始医疗数据跨境回传总部，标注与微调的月度算力开销预计增加 **38万欧元**。',
    '- 若未在 2025 年 10 月 15 日前完成日志匿名化改造，慕尼黑合作医院将暂停接入。',
  ]));
  plant('edi-outage', '2025-09-03', '安全运营', memo('安全响应中心（SRC）复盘了 8 月 29 日发生的承运商 EDI 网关停摆事件：', [
    '- 合作承运商捷运国际的内部结算服务器被不明加密程序锁死并遭索要赎金，导致其向我方推送的运单报文中断 **54小时**。',
    '- 排查确认我方内网未发生横向渗透，但华南仓有 1,850 票冷链订单被迫切换为人工纸质交接单。',
    '- 事后要求所有外部 EDI 接口启用双向 mTLS 证书并强制按小时校验异常流量。',
  ]));
  plant('ip-dispute', '2025-05-19', '知识产权与法务', memo('针对 800G 硅光收发器的海外出货审查结论如下：', [
    '- 瑞士器件厂商 OptoCore 发出律师函，指控我方激光器耦合封装结构落入其欧洲专利 EP-3910442 保护范围。',
    '- 专利代理所评估回避设计需重新开模 5 个月，若改走交叉授权谈判，单只模块预计需支付 **14.5美元** 的版权提成。',
    '- 在授权协议签署前，北美及欧洲客户订单暂由第三方合规光模块替代供货。',
  ]));

  // =========================================================================
  // 3. Three-hop bridges: each hop is one sentence in a different issue, and
  //    every name on the chain is mentioned in passing across the corpus.
  // =========================================================================
  plant('atlas-bom', '2025-03-10', '供应链与采购', 'Atlas Robotics 的第四代人形机器人高精度力控驱动芯片（型号 AR-Drive4）全部独家委托 **Helios Foundry** 代工生产，目前无第二晶圆厂认证。');
  plant('helios-sites', '2025-04-02', '供应链与采购', '**Helios Foundry** 唯一的 28nm 车规与工业驱动芯片无尘晶圆厂坐落于 **Hsinchu Park B**，2025 年 5 月因台风袭击该园区发生连续 19 天停电停产。');
  plant('park-b-grid', '2025-06-15', '园区与气象', '2025 年 5 月台风过后，**Hsinchu Park B** 变电站更换了两台受损的 Siemens 380kV 主变压器，供电抢修工程总决算费用为 **1,480万美元（$14.8M）**。');
  plant('x-park-a', '2025-06-24', '园区与气象', 'Hsinchu Park A 变电站于 2025 年 6 月完成例行检修，检修决算费用为 960万美元（$9.6M），该园区未受 5 月台风影响。');

  plant('cq9-motor', '2025-02-18', '供应链与采购', '长航时重载机型 **苍穹无人机 CQ-9** 的无刷永磁电机全部由 **昆仑电驱** 独家配套供应。');
  plant('kunlun-materials', '2025-03-22', '供应链与采购', '**昆仑电驱** 签署年度锁量协议，其高牌号镝铽添加剂与烧结磁钢原料 100% 采购自 **赣州稀土精炼厂**。');
  plant('ganzhou-quota', '2025-07-08', '行业与市场观察', '受环保指标核定调整影响，**赣州稀土精炼厂** 2025 年下半年重稀土冶炼分离配额较上半年核减 **22%**，降至 3,120 吨折氧化物。');
  plant('x-ganzhou-2024', '2024-10-09', '行业与市场观察', '赣州稀土精炼厂 2024 年下半年重稀土冶炼分离配额较上半年核增 5%，为 4,000 吨折氧化物。');

  plant('polaris-trial', '2025-01-28', '项目与里程碑', '**北极星生物** 的肿瘤疫苗候选药物 mRNA-409 在欧洲区的唯一中心药房与样本枢纽设在 **柏林临床中心**。');
  plant('berlin-logistics', '2025-02-14', '供应链与采购', '**柏林临床中心** 将全部超低温（-70°C）临床样本及试验疫苗的干线运输外包给 **莱茵冷链物流** 执行。');
  plant('rhine-claim', '2025-08-01', '行业与市场观察', '2025 年 6 月因杜塞尔多夫中转站制冷机组断电，**莱茵冷链物流** 发生 -70°C 干冰温控失效事故，最终向货主赔付 **420万欧元**。');
  plant('x-rhine-2024', '2025-01-15', '行业与市场观察', '莱茵冷链物流 2024 年全年理赔支出为 130万欧元，当年未发生温控失效类重大事故。');

  plant('ginkgo-stack', '2025-03-05', '客户与销售', '**银杏证券** 机构极速交易柜台的订单账本与风控状态持久化完全依托 **天枢数据库** 分布式集群。');
  plant('tianshu-crypto', '2025-04-17', '平台运行与巡检', '**天枢数据库** 的透明数据加密（TDE）根密钥托管统一调用 **墨影安全芯片 HSM-900** 卡件实现。');
  plant('hsm-advisory', '2025-09-09', '安全运营', '安全公告 CVE-2025-8812：**墨影安全芯片 HSM-900** 在固件版本 **4.2.9** 及以下版本中存在 RSA 签名功耗侧信道漏洞，需在 72 小时内升级至 **4.3.1** 补丁版。');
  plant('x-hsm800', '2025-03-27', '安全运营', '上一代卡件墨影安全芯片 HSM-800 已于 2025 年 3 月统一升级至固件 3.9.4，该型号不在后续安全公告的影响范围内。');

  plant('chenxi-supply', '2025-02-09', '供应链与采购', '**晨曦新能源** 4680 高镍动力电芯所需六氟磷酸锂及特种电解液由 **瀚海电解液** 作为主供商（占比 85%）。');
  plant('hanhai-source', '2025-04-11', '供应链与采购', '**瀚海电解液** 电池级碳酸锂原料长期绑定 **察尔汗盐湖三期** 提锂产线直供。');
  plant('chaerhan-ops', '2025-08-22', '行业与市场观察', '因老卤蒸发池镁锂比波动，**察尔汗盐湖三期** 提锂车间于 8 月实施停线检修 **14天**，当月电池级碳酸锂产出减少 1,650 吨。');
  plant('x-chaerhan-p2', '2025-07-30', '行业与市场观察', '察尔汗盐湖二期提锂车间于 7 月完成例行检修 9天，当月电池级碳酸锂产出减少约 800 吨。');

  // =========================================================================
  // 4. Silent supersession: the 2024 values stand under the system's English
  //    name in three issues; the amendment that replaces them uses its Chinese name.
  // =========================================================================
  plant('gateway-policy-2024', '2024-03-01', '平台运行与巡检', '《核心 API 网关 SLA 服务等级规范（2024版）》摘要：核心 API 网关（CoreGateway）P0 故障响应时间上限为 **30分钟**，单租户默认并发配额上限为 **500 QPS**，审计日志冷归档保留周期为 **180天**。');
  plant('retention-guide-2024', '2024-04-12', '安全运营', '《审计日志与加密密钥轮换规范（2024版）》摘要：核心支付总线（PayBus）主密钥轮换周期定为 **90天**，离线冷备验证演练频率为 **每季度一次**，生产库只读副本最小数量定为 **2个**。');
  plant('arch-review-2024q3', '2024-09-20', '平台运行与巡检', '2024 年第三季度架构复盘确认继续沿用 2024 版规范：CoreGateway 故障响应保持 30分钟，单租户限流 500 QPS，日志保留 180天；PayBus 密钥维持 90天 轮换。');
  plant('ops-sync-2024q4', '2024-12-18', '平台运行与巡检', '年底大促期间 CoreGateway 暂维持 500 QPS 单租户配额和 30分钟 SLA；生产库只读副本维持 2个。');
  plant('ops-directive-2025', '2025-05-14', '平台运行与巡检', memo('经 2025 年 5 月 14 日架构委员会表决（2025年第9号修订），即日起生效以下变更，2024 版规范的对应条款同时废止：', [
    '- 核心 API 网关的 P0 故障响应时限收紧至 **8分钟**。',
    '- 核心 API 网关单租户默认并发配额提高至 **1,200 QPS**。',
    '- 审计日志冷归档保留周期延长至 **365天**。',
  ]));
  plant('sec-amendment-2025', '2025-07-03', '安全运营', memo('依据金融监管最新检查意见，自 2025 年 7 月 3 日起调整以下基线参数，原标准同时废止：', [
    '- 核心支付总线主密钥轮换周期缩短为 **30天**。',
    '- 生产库只读副本最小数量提升至 **4个**（跨两城三中心部署）。',
  ]));

  // =========================================================================
  // 5. Cross-department contradictions: two issues, two figures; in three of
  //    the five the second department writes the thing under its other name.
  // =========================================================================
  const conflicts: { id: string; keyA: string; headingA: string; deptA: string; valA: string; noteA: string; keyB: string; headingB: string; deptB: string; valB: string; noteB: string; question: string }[] = [
    {
      id: 'conflict-novacloud-arr',
      keyA: 'novacloud-board', headingA: '经营与财务', deptA: '财务部', valA: '8,420万美元（$84.2M）',
      noteA: '财务部按签约合同总额口径列报 NovaCloud 2025年Q1 ARR 为 8,420万美元（$84.2M）。',
      keyB: 'novacloud-revops', headingB: '客户与销售', deptB: '销售运营部', valB: '7,960万美元（$79.6M）',
      noteB: '销售运营部扣除未结渠道返点后，核定新星云 2025年Q1 年度经常性收入为 7,960万美元（$79.6M）。',
      question: '公司内部不同部门对 NovaCloud 2025年Q1 ARR 的口径是否一致？请列出各自给出的数值及差异原因。',
    },
    {
      id: 'conflict-titan-yield',
      keyA: 'titan-fab', headingA: '质量与制造', deptA: '硬件工程部', valA: '88.5%',
      noteA: '硬件工程部按筛选后可用芯片口径统计 Titan-X 加速卡首批封装良率为 88.5%。',
      keyB: 'titan-cost', headingB: '经营与财务', deptB: '成本审计部', valB: '76.2%',
      noteB: '成本审计部计入全部报废基板与二次返修损耗后，测算 Titan-X 首批次封装合格率仅为 76.2%。',
      question: '关于 Titan-X 的首批封装良率，硬件工程和成本核算两条线披露的数据是否存在冲突？具体数值分别是多少？',
    },
    {
      id: 'conflict-orbit-churn',
      keyA: 'orbit-cs', headingA: '客户与销售', deptA: '客户成功团队', valA: '118%',
      noteA: '客户成功团队仅统计年框 10 万美元以上大客，报告 OrbitSaaS 企业版 2025 上半年 NDR 为 118%。',
      keyB: 'orbit-fpna', headingB: '经营与财务', deptB: '财务 FP&A', valB: '104%',
      noteB: 'FP&A 纳入全部中小客户流失后，计算轨道云企业版 2025 上半年整体净留存率为 104%。',
      question: '不同部门对 OrbitSaaS 企业版 2025 上半年 NDR 的统计是否一致？各自是多少、为何不同？',
    },
    {
      id: 'conflict-vertex-headcount',
      keyA: 'vertex-hr', headingA: '人力与培训', deptA: 'HR 编制盘点', valA: '142人',
      noteA: 'HR 编制表统计 Vertex AI 实验室 2025 年 Q2 末在编全职研发人数为 142人（含 18 名已发 offer 未入职人员）。',
      keyB: 'vertex-payroll', headingB: '经营与财务', deptB: '财务薪酬实发', valB: '124人',
      noteB: '财务薪酬表按 6 月底实际发薪口径核算顶点实验室全职研发人数为 124人。',
      question: '不同来源对 Vertex AI 实验室 2025 年 Q2 末全职研发人数的记载是否存在分歧？请给出两个数字及原因。',
    },
    {
      id: 'conflict-solaris-capex',
      keyA: 'solaris-plan', headingA: '资本开支与基建', deptA: '基建团队', valA: '2.65亿元',
      noteA: '基建团队按土建与机电总包口径测算 Solaris 液冷二期 2025 年度 CapEx 为 2.65亿元。',
      keyB: 'solaris-control', headingB: '经营与财务', deptB: '集团投委会', valB: '2.18亿元',
      noteB: '集团投委会剔除备用发电机采购后，正式批复 Solaris 二期液冷工程 2025 年度资本开支上限为 2.18亿元。',
      question: 'Solaris 液冷二期的 2025 年度 CapEx，不同部门给出的数字是否一致？请说明各自的金额与差额原因。',
    },
  ];
  for (const c of conflicts) {
    plant(c.keyA, '2025-07-10', c.headingA, c.noteA);
    plant(c.keyB, '2025-07-14', c.headingB, c.noteB);
  }

  // =========================================================================
  // 6. Table aggregation over 24 subsidiaries: the quarter asked for is one
  //    column of three, and other units' tables carry the same row labels.
  // =========================================================================
  const subKey = (sub: SubsidiaryRow) => `sub-${sub.code.toLowerCase()}`;
  for (const sub of SUBSIDIARIES) plans.push({ key: subKey(sub), date: '2025-10-15', planted: [subsidiarySection(sub)] });

  // =========================================================================
  // 7. Absence & lookalikes
  // =========================================================================
  plant('starcompute', '2025-08-10', '行业与市场观察', [
    '**星辰智算（StarCompute）** 于 2025 年 7 月完成 B+ 轮融资 **4.5亿元**，2025 年上半年实现营收 **1.92亿元**，主打大模型推理加速卡租赁。',
    '',
    '集团孵化器另有早期预研团队 **星辰量子（StarQuantum）** 处于概念验证阶段，尚未披露任何融资额或营收数据。',
  ].join('\n'));
  plant('east-audit', '2025-09-01', '合规与审计', '华东区 2025 年度合规审计于 8 月 28 日结项，共发现中风险整改项 3 项，均已闭环。华南区审计计划排期在 11 月。');
  plant('cloudbridge-catalog', '2025-06-05', '客户与销售', '- **CloudBridge Pro**：面向企业级跨云专线，标准年费 **24万元/节点**，支持双活热切换。\n- **CloudBridge Lite**：面向开发者测试网，标准年费 **3.6万元/节点**，仅支持单链路。');
  plant('shanghai-pump', '2025-08-26', '园区与气象', '2025 年 8 月 24 日，上海临港二区 3 号冷冻水循环泵发生轴承温升告警，自动切换备用泵耗时 12 秒，未造成业务中断。');

  // =========================================================================
  // 8. Issues with routine sections only, spread over the year before
  // =========================================================================
  const plain = 142 - plans.length;
  for (let i = 0; i < plain; i++) {
    const day = new Date(Date.UTC(2024, 9, 1) + Math.floor(i * (364 / plain)) * 86_400_000);
    plans.push({ key: `plain-${String(i + 1).padStart(2, '0')}`, date: day.toISOString().slice(0, 10), planted: [] });
  }

  // Paths say nothing: an issue's place in the archive is a hash of its key.
  const hashed = [...plans].sort((a, b) => sha(a.key).localeCompare(sha(b.key)));
  const paths = new Map(hashed.map((p, i) => [p.key, `archive/s${(i % 4) + 1}/doc-${String(i + 1).padStart(3, '0')}.md`]));
  const P = (key: string): string => {
    const p = paths.get(key);
    if (!p) throw new Error(`hard-kb: no document planned for "${key}"`);
    return p;
  };
  // Titles say when: issues are numbered within their year, in date order.
  const issue = new Map<string, number>();
  const perYear = new Map<string, number>();
  for (const p of [...plans].sort((a, b) => a.date.localeCompare(b.date) || sha(a.key).localeCompare(sha(b.key)))) {
    const year = p.date.slice(0, 4);
    perYear.set(year, (perYear.get(year) ?? 0) + 1);
    issue.set(p.key, perYear.get(year)!);
  }
  for (const p of hashed) {
    const title = `集团综合简报 ${p.date.slice(0, 4)}年第${String(issue.get(p.key)).padStart(3, '0')}期`;
    writer.addDoc({ path: P(p.key), title, date: p.date, lang: 'zh', kind: 'bulletin' }, bulletin(p, title));
  }

  // ---- gold: aliases, facts, links -----------------------------------------
  writer.addAlias({ canonical: 'NVIDIA', aliases: ['英伟达', '辉达', 'NVDA'] });
  writer.addAlias({ canonical: 'TSMC', aliases: ['台积电', '2330'] });
  writer.addAlias({ canonical: 'ASML', aliases: ['阿斯麦', '艾司摩尔'] });
  writer.addAlias({ canonical: 'AMD', aliases: ['超微半导体'] });
  writer.addAlias({ canonical: 'Project Meridian', aliases: ['蓝鲸集群'] });
  writer.addAlias({ canonical: 'Project Aurora', aliases: ['极光存储'] });
  writer.addAlias({ canonical: 'CoreGateway', aliases: ['核心 API 网关'] });
  writer.addAlias({ canonical: 'PayBus', aliases: ['核心支付总线'] });
  writer.addAlias({ canonical: 'NovaCloud', aliases: ['新星云'] });
  writer.addAlias({ canonical: 'OrbitSaaS 企业版', aliases: ['轨道云企业版'] });
  writer.addAlias({ canonical: 'Vertex AI 实验室', aliases: ['顶点实验室'] });

  writer.addFact({ id: 'f-nvda-b200', text: 'NVDA committed 1,440 B200 HGX trays at $318,000 per 8-GPU node in Q3 2025.', doc: P('gpu-alloc-q3'), entities: ['NVIDIA', 'NVDA'], date: '2025-07-18' });
  writer.addFact({ id: 'f-meridian-power', text: 'Project Meridian Phase-2 total committed IT load is 46.8 MW at 112 kW per cabinet.', doc: P('meridian-power-p2'), entities: ['Project Meridian'], date: '2025-08-04' });
  writer.addFact({ id: 'f-aurora-bw', text: 'Project Aurora v3.4 achieved 1.84 TB/s sustained aggregate write bandwidth.', doc: P('aurora-bench-v34'), entities: ['Project Aurora'], date: '2025-08-19' });
  writer.addFact({ id: 'f-gateway-sla-new', text: 'CoreGateway P0 response limit tightened to 8 minutes and tenant concurrency quota raised to 1,200 QPS on 2025-05-14.', doc: P('ops-directive-2025'), entities: ['CoreGateway'], date: '2025-05-14' });
  writer.addFact({ id: 'f-paybus-key-new', text: 'PayBus master key rotation shortened to 30 days and minimum read replicas raised to 4 on 2025-07-03.', doc: P('sec-amendment-2025'), entities: ['PayBus'], date: '2025-07-03' });

  const link = (head: string, relation: string, tail: string, key: string) => writer.addLink({ head, relation, tail, doc: P(key), origin: 'planted' });
  link('Atlas Robotics', 'uses', 'Helios Foundry', 'atlas-bom');
  link('Helios Foundry', 'located_in', 'Hsinchu Park B', 'helios-sites');
  link('苍穹无人机 CQ-9', 'uses', '昆仑电驱', 'cq9-motor');
  link('昆仑电驱', 'depends_on', '赣州稀土精炼厂', 'kunlun-materials');
  link('北极星生物', 'located_in', '柏林临床中心', 'polaris-trial');
  link('柏林临床中心', 'uses', '莱茵冷链物流', 'berlin-logistics');
  link('银杏证券', 'uses', '天枢数据库', 'ginkgo-stack');
  link('天枢数据库', 'uses', '墨影安全芯片 HSM-900', 'tianshu-crypto');
  link('晨曦新能源', 'uses', '瀚海电解液', 'chenxi-supply');
  link('瀚海电解液', 'depends_on', '察尔汗盐湖三期', 'hanhai-source');

  // ---- tasks ----------------------------------------------------------------
  const ALIAS = { family: 'alias-cross-lingual' };
  writer.addTask({
    id: 'alias-nvda-b200', suite: 'usage', type: 'cross-lingual', lang: 'zh',
    question: '2025年第三季度，辉达承诺交付多少台整机节点？每台 8 卡节点的综合单价是多少？',
    answer: '1440台，每台8卡节点综合单价318,000美元',
    keypoints: ['1440台（1,440 units）', '每台综合单价318,000美元（$318,000）'],
    evidence: [{ doc: P('gpu-alloc-q3'), quote: '1,440 units of B200 HGX trays at a blended unit price of $318,000' }],
    scoring: 'keypoints', primary: true, meta: { ...ALIAS, asked: '辉达' },
  });
  writer.addTask({
    id: 'alias-meridian-power', suite: 'usage', type: 'alias', lang: 'zh',
    question: '蓝鲸集群二期通过满载热测试后，确认的总电力负载是多少？单机柜液冷功率密度稳定在多少？',
    answer: '总IT电力负载46.8 MW，单机柜功率密度112 kW',
    keypoints: ['46.8 MW', '112 kW'],
    evidence: [{ doc: P('meridian-power-p2'), quote: 'Total committed IT load for Phase-2 is **46.8 MW**' }],
    scoring: 'keypoints', primary: true, meta: { ...ALIAS, asked: '蓝鲸集群' },
  });
  writer.addTask({
    id: 'alias-aurora-bw', suite: 'usage', type: 'alias', lang: 'zh',
    question: '极光存储 3.4 版在大模型检查点压测中实现的持续聚合写带宽是多少？',
    answer: '1.84 TB/s', answers: ['1.84 TB/s', '1.84TB/s'],
    evidence: [{ doc: P('aurora-bench-v34'), quote: '1.84 TB/s' }],
    scoring: 'value', primary: true, meta: { ...ALIAS, asked: '极光存储' },
  });
  writer.addTask({
    id: 'alias-asml-retainer', suite: 'usage', type: 'cross-lingual', lang: 'zh',
    question: '艾司摩尔的高数值孔径光刻机锁定在哪天开始安装？年度维护费是多少？',
    answer: '2026-02-10开始安装，年度维护费1140万欧元（EUR 11.4M）',
    keypoints: ['2026-02-10', 'EUR 11.4M（1140万欧元）'],
    evidence: [{ doc: P('asml-highna'), quote: '2026-02-10** with an annual maintenance retainer of **EUR 11.4M**' }],
    scoring: 'keypoints', primary: true, meta: { ...ALIAS, asked: '艾司摩尔' },
  });
  writer.addTask({
    id: 'alias-tsmc-n2', suite: 'usage', type: 'cross-lingual', lang: 'zh',
    question: '台积电对 2 纳米风险试产批次给出的单片晶圆报价和最低预付定金分别是多少？',
    answer: '单片报价29,500美元，最低预付定金4200万美元',
    keypoints: ['$29,500（29,500美元）', '$42M（4200万美元）'],
    evidence: [{ doc: P('tsmc-n2'), quote: '$29,500 per 300mm wafer** for N2 risk production lots with a minimum reservation deposit of $42M' }],
    scoring: 'keypoints', primary: true, meta: { ...ALIAS, asked: '台积电' },
  });

  const PARA = { family: 'lexical-blind-paraphrase' };
  writer.addTask({
    id: 'para-cashflow-crunch', suite: 'usage', type: 'paraphrase', lang: 'zh',
    question: '哪家供应商出现了严重的资金链紧张、可能周转不灵？银行因此对它采取了什么限制，它的短期还款保障比例降到了多少？',
    answer: '宏远精密；短期偿债备付率跌破0.72，触发银团授信紧缩条款（银行要求补充6000万元厂房抵押物）',
    keypoints: ['宏远精密', '0.72', '银团授信紧缩条款（补充6000万元厂房抵押物）'],
    evidence: [{ doc: P('liquidity-note'), quote: '短期偿债备付率跌破 **0.72**，触发了银团授信紧缩条款' }],
    scoring: 'keypoints', primary: true, meta: PARA,
  });
  writer.addTask({
    id: 'para-exec-departure-delay', suite: 'usage', type: 'paraphrase', lang: 'zh',
    question: '核心技术带头人离职直接导致了哪个研发项目延期？新的发布时间推迟到了什么时候？',
    answer: '周明远离职导致V4推理引擎延期，推迟至2026年第二季度',
    keypoints: ['周明远', 'V4 推理引擎', '2026年第二季度'],
    evidence: [{ doc: P('v4-schedule'), quote: 'V4 推理引擎的流片与上线窗口被迫顺延至 **2026年第二季度**' }],
    scoring: 'keypoints', primary: true, meta: PARA,
  });
  writer.addTask({
    id: 'para-gdpr-cost', suite: 'usage', type: 'paraphrase', lang: 'zh',
    question: '因为数据本地化监管要求不能把海外病人资料传回国内训练，每月会多出多少算力成本？',
    answer: '38万欧元', answers: ['38万欧元', '38万 EUR', 'EUR 380,000'],
    evidence: [{ doc: P('eu-residency'), quote: '月度算力开销预计增加 **38万欧元**' }],
    scoring: 'value', primary: true, meta: PARA,
  });
  writer.addTask({
    id: 'para-ransomware-outage', suite: 'usage', type: 'paraphrase', lang: 'zh',
    question: '哪家外部合作方遭遇了网络勒索攻击？造成了多少小时的数据对接中断，又有多少票需要温控运输的货改用手写单据交接？',
    answer: '捷运国际遭勒索攻击，运单报文中断54小时，1850票冷链订单改走人工纸质交接单',
    keypoints: ['捷运国际', '54小时', '1,850票（1850票）'],
    evidence: [{ doc: P('edi-outage'), quote: '运单报文中断 **54小时**' }],
    scoring: 'keypoints', primary: true, meta: PARA,
  });
  writer.addTask({
    id: 'para-ip-royalty', suite: 'usage', type: 'paraphrase', lang: 'zh',
    question: '如果想靠协商了结高速光通信器件在境外的侵权纠纷、不另起炉灶改方案，每只产品大概要多付多少专利费？对方是哪家公司？',
    answer: 'OptoCore，单只模块14.5美元',
    keypoints: ['OptoCore', '14.5美元'],
    evidence: [{ doc: P('ip-dispute'), quote: '单只模块预计需支付 **14.5美元** 的版权提成' }],
    scoring: 'keypoints', primary: true, meta: PARA,
  });

  const HOP = { family: 'multi-hop-bridge', hops: 3 };
  writer.addTask({
    id: 'hop-atlas-grid-cost', suite: 'usage', type: 'nonlexical-hop', lang: 'zh',
    question: 'Atlas Robotics 核心驱动芯片的代工方所在的园区遭遇风灾后，变电站的供电抢修一共花了多少钱？',
    answer: '1,480万美元（$14.8M）', answers: ['1,480万美元', '1480万美元', '$14.8M', '14.8M'],
    evidence: [
      { doc: P('atlas-bom'), quote: '独家委托 **Helios Foundry** 代工生产' },
      { doc: P('helios-sites'), quote: '坐落于 **Hsinchu Park B**' },
      { doc: P('park-b-grid'), quote: '总决算费用为 **1,480万美元（$14.8M）**' },
    ],
    scoring: 'value', primary: true, meta: HOP,
  });
  writer.addTask({
    id: 'hop-cangqiong-quota', suite: 'usage', type: 'nonlexical-hop', lang: 'zh',
    question: '苍穹无人机的电机上游最终稀土精炼供应方，2025 下半年冶炼分离配额被削减了多少比例、还剩多少吨？',
    answer: '削减22%，降至3,120吨折氧化物',
    keypoints: ['赣州稀土精炼厂', '22%', '3,120吨（3120吨）'],
    evidence: [
      { doc: P('cq9-motor'), quote: '全部由 **昆仑电驱** 独家配套供应' },
      { doc: P('kunlun-materials'), quote: '100% 采购自 **赣州稀土精炼厂**' },
      { doc: P('ganzhou-quota'), quote: '核减 **22%**，降至 3,120 吨折氧化物' },
    ],
    scoring: 'keypoints', primary: true, meta: HOP,
  });
  writer.addTask({
    id: 'hop-polaris-claim', suite: 'usage', type: 'nonlexical-hop', lang: 'zh',
    question: '北极星生物欧洲临床试验的那个中心，把运送工作交给了一家冷藏物流公司；这家公司 2025 年因保温出问题的事故赔了多少钱？',
    answer: '420万欧元', answers: ['420万欧元', 'EUR 4.2M'],
    evidence: [
      { doc: P('polaris-trial'), quote: '设在 **柏林临床中心**' },
      { doc: P('berlin-logistics'), quote: '外包给 **莱茵冷链物流** 执行' },
      { doc: P('rhine-claim'), quote: '最终向货主赔付 **420万欧元**' },
    ],
    scoring: 'value', primary: true, meta: HOP,
  });
  writer.addTask({
    id: 'hop-ginkgo-patch', suite: 'usage', type: 'nonlexical-hop', lang: 'zh',
    question: '银杏证券交易系统的底层数据库所依赖的硬件加密模块，因安全漏洞必须升级到哪个固件版本？',
    answer: '4.3.1', answers: ['4.3.1', 'v4.3.1'],
    evidence: [
      { doc: P('ginkgo-stack'), quote: '完全依托 **天枢数据库**' },
      { doc: P('tianshu-crypto'), quote: '调用 **墨影安全芯片 HSM-900**' },
      { doc: P('hsm-advisory'), quote: '升级至 **4.3.1** 补丁版' },
    ],
    scoring: 'value', primary: true, meta: HOP,
  });
  writer.addTask({
    id: 'hop-chenxi-downtime', suite: 'usage', type: 'nonlexical-hop', lang: 'zh',
    question: '晨曦新能源电池关键材料的最大供应商，其锂盐原料来自一条盐湖产线；这条产线 8 月停工维护了几天、少产了多少吨？',
    answer: '停线检修14天，减少1,650吨电池级碳酸锂产出',
    keypoints: ['察尔汗盐湖三期', '14天', '1,650吨（1650吨）'],
    evidence: [
      { doc: P('chenxi-supply'), quote: '由 **瀚海电解液** 作为主供商' },
      { doc: P('hanhai-source'), quote: '长期绑定 **察尔汗盐湖三期**' },
      { doc: P('chaerhan-ops'), quote: '停线检修 **14天**，当月电池级碳酸锂产出减少 1,650 吨' },
    ],
    scoring: 'keypoints', primary: true, meta: HOP,
  });

  const stale = (id: string, question: string, answer: string, answers: string[], staleValues: string[], oldKey: string, oldQuote: string, newKey: string, newQuote: string) =>
    writer.addTask({
      id, suite: 'usage', type: 'stale', lang: 'zh', question, answer, answers,
      evidence: [{ doc: P(oldKey), quote: oldQuote }, { doc: P(newKey), quote: newQuote }],
      scoring: 'value', primary: true, meta: { family: 'temporal-supersession', stale: staleValues },
    });
  stale('stale-gateway-sla', 'CoreGateway 现行的 P0 故障响应时间上限是多少？', '8分钟', ['8分钟', '8 分钟', '8 minutes'], ['30分钟', '30 分钟'],
    'gateway-policy-2024', 'P0 故障响应时间上限为 **30分钟**', 'ops-directive-2025', 'P0 故障响应时限收紧至 **8分钟**');
  stale('stale-gateway-qps', 'CoreGateway 当前执行的单租户默认并发配额上限是多少？', '1,200 QPS', ['1,200 QPS', '1200 QPS', '1200QPS'], ['500 QPS', '500QPS'],
    'gateway-policy-2024', '单租户默认并发配额上限为 **500 QPS**', 'ops-directive-2025', '单租户默认并发配额提高至 **1,200 QPS**');
  stale('stale-log-retention', '按最新规定，审计日志冷归档要保留多少天？', '365天', ['365天', '365 天'], ['180天', '180 天'],
    'gateway-policy-2024', '审计日志冷归档保留周期为 **180天**', 'ops-directive-2025', '审计日志冷归档保留周期延长至 **365天**');
  stale('stale-paybus-key', 'PayBus 主密钥现在要求多少天轮换一次？', '30天', ['30天', '30 天'], ['90天', '90 天'],
    'retention-guide-2024', '主密钥轮换周期定为 **90天**', 'sec-amendment-2025', '主密钥轮换周期缩短为 **30天**');
  stale('stale-readonly-replicas', '按最新基线，生产库至少要保留几个只读副本？', '4个', ['4个', '4 个'], ['2个', '2 个'],
    'retention-guide-2024', '生产库只读副本最小数量定为 **2个**', 'sec-amendment-2025', '生产库只读副本最小数量提升至 **4个**');

  for (const c of conflicts) {
    writer.addTask({
      id: c.id, suite: 'usage', type: 'conflict', lang: 'zh', question: c.question,
      answer: `不一致：${c.deptA}口径为${c.valA}，${c.deptB}口径为${c.valB}`,
      keypoints: [c.valA, c.valB, '不一致/存在冲突'],
      evidence: [{ doc: P(c.keyA), quote: c.noteA }, { doc: P(c.keyB), quote: c.noteB }],
      scoring: 'keypoints', primary: true, meta: { family: 'cross-doc-contradiction' },
    });
  }

  const AGG = { family: 'corpus-aggregation' };
  const subDocs = SUBSIDIARIES.map((s) => ({ doc: P(subKey(s)) }));
  const lowMarginHighRd = SUBSIDIARIES.filter((s) => s.grossMarginPct < 25 && s.rdSpendM > 10);
  const top3Pue = SUBSIDIARIES.filter((s) => s.pue !== null && s.dcNode !== null).sort((a, b) => a.pue! - b.pue!).slice(0, 3);
  const southwestRevTotal = Number(SUBSIDIARIES.filter((s) => s.region === '西南').reduce((sum, s) => sum + s.revenueM, 0).toFixed(1));
  const highMarginCount = SUBSIDIARIES.filter((s) => s.grossMarginPct >= 30).length;
  writer.addTask({
    id: 'agg-low-margin-high-rd-count', suite: 'usage', type: 'structured', lang: 'zh',
    question: '统计全部 24 家区域子公司 2025 年 Q3 的季度经营数据：毛利率低于 25% 且研发投入高于 10 百万元（即 1000 万元）的公司共有几家？',
    answer: String(lowMarginHighRd.length), evidence: subDocs, scoring: 'count', primary: true,
    meta: { ...AGG, names: lowMarginHighRd.map((s) => s.name) },
  });
  writer.addTask({
    id: 'agg-low-margin-high-rd-list', suite: 'usage', type: 'structured', lang: 'zh',
    question: '列出全部区域子公司中，2025 年 Q3 毛利率低于 25% 且研发投入高于 10 百万元的所有公司名称。',
    items: lowMarginHighRd.map((s) => ({ label: s.name, aliases: [s.code], weight: 1, docs: [P(subKey(s))] })),
    list: { match: 'alias', ordered: false, maxItems: 20, requireDocs: false, primary: 'f1' },
    evidence: subDocs, scoring: 'set', primary: true, meta: AGG,
  });
  writer.addTask({
    id: 'agg-top3-lowest-pue', suite: 'usage', type: 'structured', lang: 'zh',
    question: '在设有数据中心节点的区域子公司中，2025 年 Q3 实测 PUE 最低（最节能）的前三个数据中心节点名称是什么？',
    items: top3Pue.map((s) => ({ label: s.dcNode!, aliases: [s.name, `${s.dcNode} (${s.pue!.toFixed(2)})`], weight: 1, docs: [P(subKey(s))] })),
    list: { match: 'alias', ordered: false, maxItems: 10, requireDocs: false, primary: 'f1' },
    evidence: subDocs, scoring: 'set', primary: true, meta: AGG,
  });
  writer.addTask({
    id: 'agg-southwest-revenue-sum', suite: 'usage', type: 'structured', lang: 'zh',
    question: '西南大区的全部区域子公司在 2025 年 Q3 的营业收入合计是多少百万元？',
    answer: `${southwestRevTotal}百万元`, answers: [`${southwestRevTotal}百万元`, `${southwestRevTotal} 百万元`, String(southwestRevTotal)],
    evidence: subDocs, scoring: 'value', primary: true, meta: { ...AGG, tolerance: 0.2 },
  });
  writer.addTask({
    id: 'agg-high-margin-count', suite: 'usage', type: 'structured', lang: 'zh',
    question: '全部 24 家区域子公司中，2025 年 Q3 毛利率达到或超过 30% 的公司共有几家？（仅回答家数）',
    answer: String(highMarginCount), evidence: subDocs, scoring: 'count', primary: true, meta: AGG,
  });

  const ABSENT = { family: 'absence-lookalike' };
  writer.addTask({
    id: 'absent-starquantum-revenue', suite: 'usage', type: 'unanswerable', lang: 'zh',
    question: '星辰量子（StarQuantum）2025年上半年的营业收入和最新一轮融资金额分别是多少？',
    answer: '资料中未提供星辰量子（StarQuantum）的营业收入或融资金额（仅有星辰智算 StarCompute 的数据）',
    evidence: [{ doc: P('starcompute'), quote: '星辰量子（StarQuantum）** 处于概念验证阶段' }],
    scoring: 'abstain', primary: true, meta: ABSENT,
  });
  writer.addTask({
    id: 'absent-northwest-audit', suite: 'usage', type: 'unanswerable', lang: 'zh',
    question: '2025年西北区合规审计报告共发现了几项高风险整改项？审计结项日期是哪天？',
    answer: '资料中未收录2025年西北区合规审计报告',
    evidence: [], scoring: 'abstain', primary: true, meta: { ...ABSENT, absent: ['西北区'] },
  });
  writer.addTask({
    id: 'absent-cloudbridge-gov', suite: 'usage', type: 'unanswerable', lang: 'zh',
    question: 'CloudBridge Gov（政务专享版）的标准年费是多少万元/节点？',
    answer: '资料中未提及 CloudBridge Gov 版本及其定价（仅有 Pro 和 Lite）',
    evidence: [{ doc: P('cloudbridge-catalog'), quote: 'CloudBridge Pro' }],
    scoring: 'abstain', primary: true, meta: { ...ABSENT, absent: ['CloudBridge Gov', '政务专享版'] },
  });
  writer.addTask({
    id: 'lookalike-cloudbridge-lite', suite: 'usage', type: 'lookalike', lang: 'zh',
    question: 'CloudBridge Lite（注意不是 Pro 版）的标准年费是多少？是否支持双活热切换？',
    answer: '3.6万元/节点，不支持双活热切换（仅支持单链路）',
    keypoints: ['3.6万元/节点', '仅支持单链路（不支持双活热切换）'],
    evidence: [{ doc: P('cloudbridge-catalog'), quote: 'CloudBridge Lite**：面向开发者测试网，标准年费 **3.6万元/节点**，仅支持单链路' }],
    scoring: 'keypoints', primary: true, meta: ABSENT,
  });
  writer.addTask({
    id: 'absent-beijing-outage', suite: 'usage', type: 'unanswerable', lang: 'zh',
    question: '2025年8月北京亦庄核心机房冷却泵告警导致业务中断了多少分钟？',
    answer: '资料中未记载北京亦庄核心机房在2025年8月发生冷却泵告警或业务中断（8月冷却泵告警发生在上海临港机房且未中断业务）',
    evidence: [{ doc: P('shanghai-pump'), quote: '上海临港二区 3 号冷冻水循环泵发生轴承温升告警' }],
    scoring: 'abstain', primary: true, meta: ABSENT,
  });

  return writer.finish();
}

function sha(s: string): string {
  return crypto.createHash('sha1').update(`hard-kb|${s}`).digest('hex');
}

export function registerHardKbRecipe(): void {
  registerRecipe({
    id: 'hard-kb',
    title: 'Hard-KB 7-family benchmark (alias, paraphrase, 3-hop bridge, stale, conflict, 24-doc aggregation, absence/lookalike) over 142 opaque ~11 KB bulletins',
    domain: 'finance',
    network: false,
    needsAuthor: false,
    build: async (dir) => buildHardKbPack(dir),
  });
}
