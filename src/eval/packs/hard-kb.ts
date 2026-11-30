import { PackIssues } from '../pack.js';
import { registerRecipe } from './index.js';
import { PackWriter } from './writer.js';

/**
 * Hard-KB benchmark pack: a deterministic, zero-leakage multi-domain enterprise
 * & financial intelligence corpus (~130 documents across 7 directories) built to
 * separate compiled knowledge bases (alias resolution, graph bridges, claim
 * supersession, conflict detection, structured table facts, semantic search)
 * from blind `rg`/grep agents across 7 task families (35 primary tasks).
 */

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

const SUBSIDIARIES: SubsidiaryRow[] = [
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

function mdDoc(title: string, date: string, body: string, extraMeta: Record<string, string> = {}): string {
  const metaLines = [
    '---',
    `title: ${title}`,
    `date: ${date}`,
    ...Object.entries(extraMeta).map(([key, value]) => `${key}: ${value}`),
    '---',
    '',
    `# ${title}`,
    '',
    body.trim(),
    '',
  ];
  return metaLines.join('\n');
}

export async function buildHardKbPack(dir: string): Promise<PackIssues> {
  const writer = new PackWriter(dir, {
    id: 'hard-kb',
    version: 3,
    title: 'Hard-KB: 7-Family Knowledge Base Discrimination Suite',
    domain: 'finance',
    languages: ['zh', 'en'],
    description:
      'Deterministic 130+ document corpus testing 7 KB-advantage families where blind grep struggles: cross-lingual/alias resolution, lexical-blind paraphrase, 3-hop graph bridges, silent temporal supersession, cross-department contradictions, 24-doc structured aggregation, and lookalike/absence traps.',
    builder: { recipe: 'hard-kb', options: { families: 7, tasksPerFamily: 5 } },
  });

  // =========================================================================
  // 1. Cross-Lingual & Alias Disambiguation (5 tasks)
  // =========================================================================
  writer.addDoc(
    { path: 'glossary/entity-registry-2025.md', title: '2025 外部合作伙伴与内部项目代号映射表', date: '2025-01-15', lang: 'zh' },
    mdDoc(
      '2025 外部合作伙伴与内部项目代号映射表',
      '2025-01-15',
      [
        '本登记表用于统一各事业部简报、英文采购单与中文财务纪要中的实体称呼：',
        '',
        '- **英伟达**（台湾地区及部分研究纪要称 **辉达**，美股代码 **NVDA**，全称 NVIDIA Corporation）：核心 GPU 算力卡供应商。',
        '- **台积电**（英文简称 **TSMC**，台股代码 2330）：先进制程与 CoWoS 封装代工伙伴。',
        '- **阿斯麦**（英文简称 **ASML**，又称艾司摩尔）：EUV 光刻设备独家供应商。',
        '- **蓝鲸集群**（英文工程代号 **Project Meridian**）：集团下一代万卡训练底座。',
        '- **极光存储**（英文工程代号 **Project Aurora**）：面向 AI 训练的高吞吐分布式并行文件系统。',
        '- **超微半导体**（英文简称 **AMD**）：MI325X 异构推理卡备选供应商。',
      ].join('\n'),
    ),
  );

  writer.addAlias({ canonical: 'NVIDIA', aliases: ['英伟达', '辉达', 'NVDA'] });
  writer.addAlias({ canonical: 'TSMC', aliases: ['台积电', '2330'] });
  writer.addAlias({ canonical: 'ASML', aliases: ['阿斯麦', '艾司摩尔'] });
  writer.addAlias({ canonical: 'Project Meridian', aliases: ['蓝鲸集群'] });
  writer.addAlias({ canonical: 'Project Aurora', aliases: ['极光存储'] });
  writer.addAlias({ canonical: 'AMD', aliases: ['超微半导体'] });

  writer.addFact({
    id: 'f-nvda-b200',
    text: 'NVDA committed 1,440 B200 HGX trays at $318,000 per 8-GPU node in Q3 2025.',
    doc: 'procurement/2025-q3-gpu-allocation.md',
    entities: ['NVIDIA', 'NVDA'],
    date: '2025-07-18',
  });
  writer.addFact({
    id: 'f-meridian-power',
    text: 'Project Meridian Phase-2 total committed IT load is 46.8 MW at 112 kW per cabinet.',
    doc: 'engineering/meridian-power-audit.md',
    entities: ['Project Meridian'],
    date: '2025-08-04',
  });
  writer.addFact({
    id: 'f-aurora-bw',
    text: 'Project Aurora v3.4 achieved 1.84 TB/s sustained aggregate write bandwidth.',
    doc: 'engineering/aurora-throughput-bench.md',
    entities: ['Project Aurora'],
    date: '2025-08-19',
  });
  writer.addFact({
    id: 'f-gateway-sla-new',
    text: 'CoreGateway P0 SLA tightened to 8 minutes and concurrency quota raised to 1,200 QPS on 2025-05-14.',
    doc: 'updates/2025-05-14-ops-directive.md',
    entities: ['CoreGateway'],
    date: '2025-05-14',
  });
  writer.addFact({
    id: 'f-paybus-key-new',
    text: 'PayBus master key rotation shortened to 30 days and minimum read replicas raised to 4 on 2025-07-03.',
    doc: 'updates/2025-07-03-sec-amendment.md',
    entities: ['PayBus'],
    date: '2025-07-03',
  });
  writer.addLink({ head: 'Atlas Robotics', relation: 'uses', tail: 'Helios Foundry', doc: 'supply/atlas-robotics-bom.md', origin: 'planted' });
  writer.addLink({ head: 'Helios Foundry', relation: 'located_in', tail: 'Hsinchu Park B', doc: 'supply/helios-foundry-sites.md', origin: 'planted' });
  writer.addLink({ head: '苍穹无人机 CQ-9', relation: 'uses', tail: '昆仑电驱', doc: 'supply/cangqiong-uav-motor.md', origin: 'planted' });
  writer.addLink({ head: '昆仑电驱', relation: 'depends_on', tail: '赣州稀土精炼厂', doc: 'supply/kunlun-drive-materials.md', origin: 'planted' });
  writer.addLink({ head: '北极星生物', relation: 'located_in', tail: '柏林临床中心', doc: 'supply/polaris-bio-trial.md', origin: 'planted' });
  writer.addLink({ head: '柏林临床中心', relation: 'uses', tail: '莱茵冷链物流', doc: 'supply/berlin-clinical-logistics.md', origin: 'planted' });
  writer.addLink({ head: '银杏证券', relation: 'uses', tail: '天枢数据库', doc: 'supply/ginkgo-sec-stack.md', origin: 'planted' });
  writer.addLink({ head: '天枢数据库', relation: 'uses', tail: '墨影安全芯片 HSM-900', doc: 'supply/tianshu-db-crypto.md', origin: 'planted' });
  writer.addLink({ head: '晨曦新能源', relation: 'uses', tail: '瀚海电解液', doc: 'supply/chenxi-battery-supply.md', origin: 'planted' });
  writer.addLink({ head: '瀚海电解液', relation: 'depends_on', tail: '察尔汗盐湖三期', doc: 'supply/hanhai-lithium-source.md', origin: 'planted' });

  writer.addDoc(
    { path: 'procurement/2025-q3-gpu-allocation.md', title: 'Q3 2025 Accelerator Supply Allocation Memo', date: '2025-07-18', lang: 'en' },
    mdDoc(
      'Q3 2025 Accelerator Supply Allocation Memo',
      '2025-07-18',
      [
        'Confirmed Q3 2025 hardware allocation after supplier review:',
        '',
        '- **NVDA** committed 1,440 units of B200 HGX trays at a blended unit price of $318,000 per 8-GPU node, with final batch customs clearance scheduled for 2025-09-22.',
        '- **AMD** allocated 320 MI325X evaluation nodes under a deferred acceptance contract expiring 2025-11-30.',
        '- All B200 packaging slots are locked on **TSMC** CoWoS-L line AP6-B.',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'engineering/meridian-power-audit.md', title: 'Project Meridian Phase-2 Power & Cooling Signoff', date: '2025-08-04', lang: 'en' },
    mdDoc(
      'Project Meridian Phase-2 Power & Cooling Signoff',
      '2025-08-04',
      [
        'Thermal engineering completed full-load burn-in for **Project Meridian** Phase-2:',
        '',
        '- Rack density stabilized at 112 kW per liquid-cooled cabinet using direct-to-chip cold plates.',
        '- Total committed IT load for Phase-2 is **46.8 MW**, supplied by dual 110kV substations.',
        '- Coolant loop redundancy passed N+2 failover testing with zero thermal throttling.',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'engineering/aurora-throughput-bench.md', title: 'Project Aurora v3.4 Checkpoint Benchmark Report', date: '2025-08-19', lang: 'en' },
    mdDoc(
      'Project Aurora v3.4 Checkpoint Benchmark Report',
      '2025-08-19',
      [
        'Production storage telemetry for **Project Aurora** v3.4 across 128 NVMe-oF storage nodes:',
        '',
        '- Sustained aggregate write bandwidth during 175B-parameter checkpointing reached **1.84 TB/s**.',
        '- Metadata p99 latency under 64k concurrent POSIX stat calls remained at 2.3 ms.',
        '- Erasure coding overhead was lowered to 1.25x using 16+4 Reed-Solomon stripes.',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'procurement/asml-service-window.md', title: 'Lithography Maintenance & High-NA Delivery Update', date: '2025-06-11', lang: 'en' },
    mdDoc(
      'Lithography Maintenance & High-NA Delivery Update',
      '2025-06-11',
      [
        'Joint fab readiness brief with partner foundries:',
        '',
        '- **ASML** confirmed that the EXE:5200 High-NA EUV scanner installation window for partner line F18-P9 is locked to **2026-02-10** with an annual maintenance retainer of **EUR 11.4M**.',
        '- Spare tin-droplet generator modules will be staged in Osaka starting Q4 2025.',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'procurement/tsmc-wafer-pricing.md', title: '2nm N2 Tapeout & Advanced Packaging Fee Schedule', date: '2025-07-02', lang: 'en' },
    mdDoc(
      '2nm N2 Tapeout & Advanced Packaging Fee Schedule',
      '2025-07-02',
      [
        'Commercial terms finalized for next-generation accelerator silicon:',
        '',
        '- **TSMC** quoted **$29,500 per 300mm wafer** for N2 risk production lots with a minimum reservation deposit of $42M.',
        '- CoWoS-L interposer yield reached 91.4% on the July validation run.',
      ].join('\n'),
    ),
  );

  writer.addTask({
    id: 'alias-nvda-b200',
    suite: 'usage',
    type: 'cross-lingual',
    question: '2025年第三季度，辉达承诺交付多少台 B200 HGX 整机节点？每台8卡节点的综合单价是多少？',
    lang: 'zh',
    answer: '1440台，每台8卡节点综合单价318,000美元',
    keypoints: ['1440台（1,440 units）', '每台综合单价318,000美元（$318,000）'],
    evidence: [
      { doc: 'glossary/entity-registry-2025.md', quote: '辉达**，美股代码 **NVDA**' },
      { doc: 'procurement/2025-q3-gpu-allocation.md', quote: '1,440 units of B200 HGX trays at a blended unit price of $318,000' },
    ],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'alias-cross-lingual' },
  });

  writer.addTask({
    id: 'alias-meridian-power',
    suite: 'usage',
    type: 'alias',
    question: '蓝鲸集群二期通过热测试后，确认的总 IT 电力负载是多少？单机柜液冷功率密度稳定在多少？',
    lang: 'zh',
    answer: '总IT电力负载46.8 MW，单机柜功率密度112 kW',
    keypoints: ['46.8 MW', '112 kW'],
    evidence: [
      { doc: 'glossary/entity-registry-2025.md', quote: '蓝鲸集群**（英文工程代号 **Project Meridian**）' },
      { doc: 'engineering/meridian-power-audit.md', quote: 'Total committed IT load for Phase-2 is **46.8 MW**' },
    ],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'alias-cross-lingual' },
  });

  writer.addTask({
    id: 'alias-aurora-bw',
    suite: 'usage',
    type: 'alias',
    question: '极光存储 v3.4 在 175B 模型 Checkpoint 压测中实现的持续聚合写带宽是多少？',
    lang: 'zh',
    answer: '1.84 TB/s',
    answers: ['1.84 TB/s', '1.84TB/s'],
    evidence: [
      { doc: 'glossary/entity-registry-2025.md', quote: '极光存储**（英文工程代号 **Project Aurora**）' },
      { doc: 'engineering/aurora-throughput-bench.md', quote: '1.84 TB/s' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'alias-cross-lingual' },
  });

  writer.addTask({
    id: 'alias-asml-retainer',
    suite: 'usage',
    type: 'cross-lingual',
    question: '艾司摩尔的 EXE:5200 High-NA EUV 光刻机锁定在哪天开始安装？年度维护费是多少？',
    lang: 'zh',
    answer: '2026-02-10开始安装，年度维护费1140万欧元（EUR 11.4M）',
    keypoints: ['2026-02-10', 'EUR 11.4M（1140万欧元）'],
    evidence: [
      { doc: 'glossary/entity-registry-2025.md', quote: '阿斯麦**（英文简称 **ASML**，又称艾司摩尔）' },
      { doc: 'procurement/asml-service-window.md', quote: '2026-02-10** with an annual maintenance retainer of **EUR 11.4M**' },
    ],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'alias-cross-lingual' },
  });

  writer.addTask({
    id: 'alias-tsmc-n2',
    suite: 'usage',
    type: 'cross-lingual',
    question: '台积电对 N2 风险试产批次给出的 300mm 晶圆单片报价和最低预付定金分别是多少？',
    lang: 'zh',
    answer: '单片报价29,500美元，最低预付定金4200万美元',
    keypoints: ['$29,500（29,500美元）', '$42M（4200万美元）'],
    evidence: [
      { doc: 'glossary/entity-registry-2025.md', quote: '台积电**（英文简称 **TSMC**' },
      { doc: 'procurement/tsmc-wafer-pricing.md', quote: '$29,500 per 300mm wafer** for N2 risk production lots with a minimum reservation deposit of $42M' },
    ],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'alias-cross-lingual' },
  });

  // =========================================================================
  // 2. Lexical-Blind & Semantic Paraphrase (5 tasks)
  // =========================================================================
  writer.addDoc(
    { path: 'risk/q2-liquidity-stress-note.md', title: '宏远精密2025年第二季度财务健康复核纪要', date: '2025-07-25', lang: 'zh' },
    mdDoc(
      '宏远精密2025年第二季度财务健康复核纪要',
      '2025-07-25',
      [
        '风控小组对供应商宏远精密进行了半年度财务体检：',
        '',
        '- 该企业季度经营性现金流入净额已连续三个季度为负（累计净流出 1.42 亿元），应收账款周转天数拉长至 168 天。',
        '- 短期偿债备付率跌破 **0.72**，触发了银团授信紧缩条款，银行方面已要求其补充价值 6,000 万元的厂房抵押物。',
        '- 建议采购部暂停对其发放超过 90 天的预付款项，并同步导入备选供应商。',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'risk/v4-engine-schedule-shift.md', title: '推理平台V4项目里程碑评审纪要', date: '2025-08-12', lang: 'zh' },
    mdDoc(
      '推理平台V4项目里程碑评审纪要',
      '2025-08-12',
      [
        '工程效能委员会评审了 V4 推理引擎的量产节奏：',
        '',
        '- 首席架构师周明远因个人家庭原因于 2025 年 7 月底结束履职，其负责的编译器后端算子融合模块尚未完成交接验收。',
        '- 受上述人事变动影响，V4 推理引擎的流片与上线窗口被迫顺延至 **2026年第二季度**（较原计划延后 4 个月）。',
        '- 临时由林舒接管架构评审工作，并从编译器团队抽调 6 名资深工程师补位。',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'risk/eu-data-residency-memo.md', title: '欧洲区医疗影像业务合规评估报告', date: '2025-06-28', lang: 'zh' },
    mdDoc(
      '欧洲区医疗影像业务合规评估报告',
      '2025-06-28',
      [
        '法务与隐私保护办公室完成德法两地医院试点项目的审查：',
        '',
        '- 患者 DICOM 影像原始切片严禁离开欧盟境内机房，模型训练必须改在法兰克福独立隔离集群内完成。',
        '- 因禁止原始医疗数据跨境回传总部，标注与微调的月度算力开销预计增加 **38万欧元**。',
        '- 若未在 2025 年 10 月 15 日前完成日志匿名化改造，慕尼黑合作医院将暂停接入。',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'risk/supplier-cyber-breach.md', title: '外部物流接口异常中断复盘', date: '2025-09-03', lang: 'zh' },
    mdDoc(
      '外部物流接口异常中断复盘',
      '2025-09-03',
      [
        '安全响应中心（SRC）复盘了 8 月 29 日发生的承运商 EDI 网关停摆事件：',
        '',
        '- 合作承运商捷运国际的内部结算服务器遭未知勒索加密程序锁死，导致其向我方推送的运单报文中断 **54小时**。',
        '- 排查确认我方内网未发生横向渗透，但华南仓有 1,850 票冷链订单被迫切换为人工纸质交接单。',
        '- 事后要求所有外部 EDI 接口启用双向 mTLS 证书并强制按小时校验异常流量。',
      ].join('\n'),
    ),
  );

  writer.addDoc(
    { path: 'risk/patent-licensing-dispute.md', title: '光通信模块知识产权尽调备忘录', date: '2025-05-19', lang: 'zh' },
    mdDoc(
      '光通信模块知识产权尽调备忘录',
      '2025-05-19',
      [
        '针对 800G 硅光收发器的海外出货审查结论如下：',
        '',
        '- 瑞士器件厂商 OptoCore 发出律师函，指控我方激光器耦合封装结构落入其欧洲专利 EP-3910442 保护范围。',
        '- 专利代理所评估回避设计需重新开模 5 个月，若改走交叉授权谈判，单只模块预计需支付 **14.5美元** 的版权提成。',
        '- 在授权协议签署前，北美及欧洲客户订单暂由第三方合规光模块替代供货。',
      ].join('\n'),
    ),
  );

  writer.addTask({
    id: 'para-cashflow-crunch',
    suite: 'usage',
    type: 'paraphrase',
    question: '哪家供应商出现了严重的资金链承压与现金流断裂隐患？它触发了哪项银行限制措施，备付率降到了多少？',
    lang: 'zh',
    answer: '宏远精密；短期偿债备付率跌破0.72，触发银团授信紧缩条款（银行要求补充6000万元厂房抵押物）',
    keypoints: ['宏远精密', '0.72', '银团授信紧缩条款（补充6000万元厂房抵押物）'],
    evidence: [{ doc: 'risk/q2-liquidity-stress-note.md', quote: '短期偿债备付率跌破 **0.72**，触发了银团授信紧缩条款' }],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'lexical-blind-paraphrase' },
  });

  writer.addTask({
    id: 'para-exec-departure-delay',
    suite: 'usage',
    type: 'paraphrase',
    question: '核心技术带头人离职直接导致了哪个研发项目延期？新的发布时间推迟到了什么时候？',
    lang: 'zh',
    answer: '周明远离职导致V4推理引擎延期，推迟至2026年第二季度',
    keypoints: ['周明远', 'V4 推理引擎', '2026年第二季度'],
    evidence: [{ doc: 'risk/v4-engine-schedule-shift.md', quote: 'V4 推理引擎的流片与上线窗口被迫顺延至 **2026年第二季度**' }],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'lexical-blind-paraphrase' },
  });

  writer.addTask({
    id: 'para-gdpr-cost',
    suite: 'usage',
    type: 'paraphrase',
    question: '因为数据本地化监管要求不能把海外病人资料传回国内训练，每月会多出多少算力成本？',
    lang: 'zh',
    answer: '38万欧元',
    answers: ['38万欧元', '38万 EUR', 'EUR 380,000'],
    evidence: [{ doc: 'risk/eu-data-residency-memo.md', quote: '月度算力开销预计增加 **38万欧元**' }],
    scoring: 'value',
    primary: true,
    meta: { family: 'lexical-blind-paraphrase' },
  });

  writer.addTask({
    id: 'para-ransomware-outage',
    suite: 'usage',
    type: 'paraphrase',
    question: '哪家外部合作方遭遇了网络勒索攻击？造成多少小时的报文断联以及多少票冷链订单改走人工单据？',
    lang: 'zh',
    answer: '捷运国际遭勒索攻击，运单报文中断54小时，1850票冷链订单改走人工纸质交接单',
    keypoints: ['捷运国际', '54小时', '1,850票（1850票）'],
    evidence: [{ doc: 'risk/supplier-cyber-breach.md', quote: '运单报文中断 **54小时**' }],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'lexical-blind-paraphrase' },
  });

  writer.addTask({
    id: 'para-ip-royalty',
    suite: 'usage',
    type: 'paraphrase',
    question: '如果通过商业谈判和解 800G 光模块的海外侵权纠纷而不重新设计，每只产品预计要多付多少专利费？对方是哪家公司？',
    lang: 'zh',
    answer: 'OptoCore，单只模块14.5美元',
    keypoints: ['OptoCore', '14.5美元'],
    evidence: [{ doc: 'risk/patent-licensing-dispute.md', quote: '单只模块预计需支付 **14.5美元** 的版权提成' }],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'lexical-blind-paraphrase' },
  });

  // =========================================================================
  // 3. Multi-Hop Bridge Chains (5 tasks, each >= 3 hops across >= 3 docs)
  // =========================================================================
  writer.addDoc(
    { path: 'supply/atlas-robotics-bom.md', title: 'Atlas Robotics 关节执行器供应链清单', date: '2025-03-10', lang: 'zh' },
    mdDoc(
      'Atlas Robotics 关节执行器供应链清单',
      '2025-03-10',
      'Atlas Robotics 的第四代人形机器人高精度力控驱动芯片（型号 AR-Drive4）全部独家委托 **Helios Foundry** 代工生产，目前无第二晶圆厂认证。',
    ),
  );
  writer.addDoc(
    { path: 'supply/helios-foundry-sites.md', title: 'Helios Foundry 晶圆制造基地分布', date: '2025-04-02', lang: 'zh' },
    mdDoc(
      'Helios Foundry 晶圆制造基地分布',
      '2025-04-02',
      '**Helios Foundry** 唯一的 28nm 车规与工业驱动芯片无尘晶圆厂坐落于 **Hsinchu Park B**，2025 年 5 月因台风袭击该园区发生连续 19 天停电停产。',
    ),
  );
  writer.addDoc(
    { path: 'supply/hsinchu-park-b-grid.md', title: 'Hsinchu Park B 灾后供电抢修决算单', date: '2025-06-15', lang: 'zh' },
    mdDoc(
      'Hsinchu Park B 灾后供电抢修决算单',
      '2025-06-15',
      '2025 年 5 月台风过后，**Hsinchu Park B** 变电站更换了两台受损的 Siemens 380kV 主变压器，供电抢修工程总决算费用为 **1,480万美元（$14.8M）**。',
    ),
  );

  writer.addDoc(
    { path: 'supply/cangqiong-uav-motor.md', title: '苍穹无人机动力总成定型纪要', date: '2025-02-18', lang: 'zh' },
    mdDoc(
      '苍穹无人机动力总成定型纪要',
      '2025-02-18',
      '长航时重载机型 **苍穹无人机 CQ-9** 的无刷永磁电机全部由 **昆仑电驱** 独家配套供应。',
    ),
  );
  writer.addDoc(
    { path: 'supply/kunlun-drive-materials.md', title: '昆仑电驱钕铁硼磁材采购协议', date: '2025-03-22', lang: 'zh' },
    mdDoc(
      '昆仑电驱钕铁硼磁材采购协议',
      '2025-03-22',
      '**昆仑电驱** 签署年度锁量协议，其高牌号镝铽添加剂与烧结磁钢原料 100% 采购自 **赣州稀土精炼厂**。',
    ),
  );
  writer.addDoc(
    { path: 'supply/ganzhou-rare-earth-quota.md', title: '2025下半年赣州稀土精炼厂配额公告', date: '2025-07-08', lang: 'zh' },
    mdDoc(
      '2025下半年赣州稀土精炼厂配额公告',
      '2025-07-08',
      '受环保指标核定调整影响，**赣州稀土精炼厂** 2025 年下半年重稀土冶炼分离配额较上半年核减 **22%**，降至 3,120 吨折氧化物。',
    ),
  );

  writer.addDoc(
    { path: 'supply/polaris-bio-trial.md', title: '北极星生物 mRNA-409 三期试验站点说明', date: '2025-01-28', lang: 'zh' },
    mdDoc(
      '北极星生物 mRNA-409 三期试验站点说明',
      '2025-01-28',
      '**北极星生物** 的肿瘤疫苗候选药物 mRNA-409 在欧洲区的唯一中心药房与样本枢纽设在 **柏林临床中心**。',
    ),
  );
  writer.addDoc(
    { path: 'supply/berlin-clinical-logistics.md', title: '柏林临床中心生物制剂承运合同', date: '2025-02-14', lang: 'zh' },
    mdDoc(
      '柏林临床中心生物制剂承运合同',
      '2025-02-14',
      '**柏林临床中心** 将全部超低温（-70°C）临床样本及试验疫苗的干线运输外包给 **莱茵冷链物流** 执行。',
    ),
  );
  writer.addDoc(
    { path: 'supply/rhine-coldchain-claim.md', title: '莱茵冷链物流2025年理赔审计通告', date: '2025-08-01', lang: 'zh' },
    mdDoc(
      '莱茵冷链物流2025年理赔审计通告',
      '2025-08-01',
      '2025 年 6 月因杜塞尔多夫中转站制冷机组断电，**莱茵冷链物流** 发生 -70°C 干冰温控失效事故，最终向货主赔付 **420万欧元**。',
    ),
  );

  writer.addDoc(
    { path: 'supply/ginkgo-sec-stack.md', title: '银杏证券新一代柜台系统架构说明书', date: '2025-03-05', lang: 'zh' },
    mdDoc(
      '银杏证券新一代柜台系统架构说明书',
      '2025-03-05',
      '**银杏证券** 机构极速交易柜台的订单账本与风控状态持久化完全依托 **天枢数据库** 分布式集群。',
    ),
  );
  writer.addDoc(
    { path: 'supply/tianshu-db-crypto.md', title: '天枢数据库硬件加密模块白皮书', date: '2025-04-17', lang: 'zh' },
    mdDoc(
      '天枢数据库硬件加密模块白皮书',
      '2025-04-17',
      '**天枢数据库** 的透明数据加密（TDE）根密钥托管统一调用 **墨影安全芯片 HSM-900** 卡件实现。',
    ),
  );
  writer.addDoc(
    { path: 'supply/moying-hsm-advisory.md', title: '墨影安全芯片 HSM-900 安全公告 CVE-2025-8812', date: '2025-09-09', lang: 'zh' },
    mdDoc(
      '墨影安全芯片 HSM-900 安全公告 CVE-2025-8812',
      '2025-09-09',
      '**墨影安全芯片 HSM-900** 在固件版本 **4.2.9** 及以下版本中存在 RSA 签名功耗侧信道漏洞，需在 72 小时内升级至 **4.3.1** 补丁版。',
    ),
  );

  writer.addDoc(
    { path: 'supply/chenxi-battery-supply.md', title: '晨曦新能源固态半固态电解质供应商名录', date: '2025-02-09', lang: 'zh' },
    mdDoc(
      '晨曦新能源固态半固态电解质供应商名录',
      '2025-02-09',
      '**晨曦新能源** 4680 高镍动力电芯所需六氟磷酸锂及特种电解液由 **瀚海电解液** 作为主供商（占比 85%）。',
    ),
  );
  writer.addDoc(
    { path: 'supply/hanhai-lithium-source.md', title: '瀚海电解液上游锂盐长协备忘', date: '2025-04-11', lang: 'zh' },
    mdDoc(
      '瀚海电解液上游锂盐长协备忘',
      '2025-04-11',
      '**瀚海电解液** 电池级碳酸锂原料长期绑定 **察尔汗盐湖三期** 提锂产线直供。',
    ),
  );
  writer.addDoc(
    { path: 'supply/chaerhan-phase3-ops.md', title: '察尔汗盐湖三期8月生产运行快报', date: '2025-08-22', lang: 'zh' },
    mdDoc(
      '察尔汗盐湖三期8月生产运行快报',
      '2025-08-22',
      '因老卤蒸发池镁锂比波动，**察尔汗盐湖三期** 提锂车间于 8 月实施停线检修 **14天**，当月电池级碳酸锂产出减少 1,650 吨。',
    ),
  );

  writer.addTask({
    id: 'hop-atlas-grid-cost',
    suite: 'usage',
    type: 'nonlexical-hop',
    question: 'Atlas Robotics 的核心驱动芯片独家代工厂所在园区因台风受损后，变电站供电抢修总决算花费了多少钱？',
    lang: 'zh',
    answer: '1,480万美元（$14.8M）',
    answers: ['1,480万美元', '1480万美元', '$14.8M', '14.8M'],
    evidence: [
      { doc: 'supply/atlas-robotics-bom.md', quote: '独家委托 **Helios Foundry** 代工生产' },
      { doc: 'supply/helios-foundry-sites.md', quote: '坐落于 **Hsinchu Park B**' },
      { doc: 'supply/hsinchu-park-b-grid.md', quote: '总决算费用为 **1,480万美元（$14.8M）**' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'multi-hop-bridge', hops: 3 },
  });

  writer.addTask({
    id: 'hop-cangqiong-quota',
    suite: 'usage',
    type: 'nonlexical-hop',
    question: '苍穹无人机 CQ-9 的电机上游最终稀土精炼供应方，2025年下半年冶炼分离配额被削减了多少比例、降至多少吨？',
    lang: 'zh',
    answer: '削减22%，降至3,120吨折氧化物',
    keypoints: ['赣州稀土精炼厂', '22%', '3,120吨（3120吨）'],
    evidence: [
      { doc: 'supply/cangqiong-uav-motor.md', quote: '全部由 **昆仑电驱** 独家配套供应' },
      { doc: 'supply/kunlun-drive-materials.md', quote: '100% 采购自 **赣州稀土精炼厂**' },
      { doc: 'supply/ganzhou-rare-earth-quota.md', quote: '核减 **22%**，降至 3,120 吨折氧化物' },
    ],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'multi-hop-bridge', hops: 3 },
  });

  writer.addTask({
    id: 'hop-polaris-claim',
    suite: 'usage',
    type: 'nonlexical-hop',
    question: '北极星生物 mRNA-409 欧洲试验枢纽所外包的冷链承运商，在 2025 年温控失效事故中赔付了多少金额？',
    lang: 'zh',
    answer: '420万欧元',
    answers: ['420万欧元', 'EUR 4.2M'],
    evidence: [
      { doc: 'supply/polaris-bio-trial.md', quote: '设在 **柏林临床中心**' },
      { doc: 'supply/berlin-clinical-logistics.md', quote: '外包给 **莱茵冷链物流** 执行' },
      { doc: 'supply/rhine-coldchain-claim.md', quote: '最终向货主赔付 **420万欧元**' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'multi-hop-bridge', hops: 3 },
  });

  writer.addTask({
    id: 'hop-ginkgo-patch',
    suite: 'usage',
    type: 'nonlexical-hop',
    question: '银杏证券极速交易柜台底层数据库所依赖的硬件加密模块，因安全漏洞必须升级到哪个补丁固件版本？',
    lang: 'zh',
    answer: '4.3.1',
    answers: ['4.3.1', 'v4.3.1'],
    evidence: [
      { doc: 'supply/ginkgo-sec-stack.md', quote: '完全依托 **天枢数据库**' },
      { doc: 'supply/tianshu-db-crypto.md', quote: '调用 **墨影安全芯片 HSM-900**' },
      { doc: 'supply/moying-hsm-advisory.md', quote: '升级至 **4.3.1** 补丁版' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'multi-hop-bridge', hops: 3 },
  });

  writer.addTask({
    id: 'hop-chenxi-downtime',
    suite: 'usage',
    type: 'nonlexical-hop',
    question: '晨曦新能源 4680 电芯主供电解液厂绑定的上游盐湖提锂产线，8 月停线检修了几天、减少了多少吨产出？',
    lang: 'zh',
    answer: '停线检修14天，减少1,650吨电池级碳酸锂产出',
    keypoints: ['察尔汗盐湖三期', '14天', '1,650吨（1650吨）'],
    evidence: [
      { doc: 'supply/chenxi-battery-supply.md', quote: '由 **瀚海电解液** 作为主供商' },
      { doc: 'supply/hanhai-lithium-source.md', quote: '长期绑定 **察尔汗盐湖三期**' },
      { doc: 'supply/chaerhan-phase3-ops.md', quote: '停线检修 **14天**，当月电池级碳酸锂产出减少 1,650 吨' },
    ],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'multi-hop-bridge', hops: 3 },
  });

  // =========================================================================
  // 4. Silent Temporal Supersession & State Updates (5 tasks)
  // =========================================================================
  writer.addDoc(
    { path: 'policies/gateway-sla-policy-2024.md', title: '核心 API 网关 SLA 服务等级规范（2024版）', date: '2024-03-01', lang: 'zh' },
    mdDoc(
      '核心 API 网关 SLA 服务等级规范（2024版）',
      '2024-03-01',
      '本规范规定核心 API 网关（CoreGateway）P0 故障响应时间上限为 **30分钟**，单租户默认并发配额上限为 **500 QPS**，日志冷归档保留周期为 **180天**。',
    ),
  );
  writer.addDoc(
    { path: 'policies/data-retention-guide-2024.md', title: '审计日志与加密密钥轮换规范（2024版）', date: '2024-04-12', lang: 'zh' },
    mdDoc(
      '审计日志与加密密钥轮换规范（2024版）',
      '2024-04-12',
      '核心支付总线（PayBus）主密钥轮换周期定为 **90天**，离线冷备验证演练频率为 **每季度一次**，生产库只读副本最小数量定为 **2个**。',
    ),
  );
  writer.addDoc(
    { path: 'meetings/2024-q3-arch-review.md', title: '2024年第三季度架构复盘纪要', date: '2024-09-20', lang: 'zh' },
    mdDoc(
      '2024年第三季度架构复盘纪要',
      '2024-09-20',
      '会上确认继续沿用 2024 版规范：CoreGateway 故障响应保持 30分钟，单租户限流 500 QPS，日志保留 180天；PayBus 密钥维持 90天 轮换。',
    ),
  );
  writer.addDoc(
    { path: 'meetings/2024-q4-ops-sync.md', title: '2024年底运维例会纪要', date: '2024-12-18', lang: 'zh' },
    mdDoc(
      '2024年底运维例会纪要',
      '2024-12-18',
      '年底大促期间 CoreGateway 暂维持 500 QPS 单租户配额和 30分钟 SLA；生产库只读副本维持 2个。',
    ),
  );
  writer.addDoc(
    { path: 'updates/2025-05-14-ops-directive.md', title: '架构委员会2025年第9号修订纪要', date: '2025-05-14', lang: 'zh' },
    mdDoc(
      '架构委员会2025年第9号修订纪要',
      '2025-05-14',
      [
        '经 2025 年 5 月 14 日架构委员会表决，即日起生效以下变更并废止旧标准：',
        '',
        '- CoreGateway P0 故障响应时间上限收紧至 **8分钟**。',
        '- CoreGateway 单租户默认并发配额上调至 **1,200 QPS**。',
        '- 审计日志冷归档保留周期延长至 **365天**。',
      ].join('\n'),
    ),
  );
  writer.addDoc(
    { path: 'updates/2025-07-03-sec-amendment.md', title: '安全与灾备委员会2025年中变更通告', date: '2025-07-03', lang: 'zh' },
    mdDoc(
      '安全与灾备委员会2025年中变更通告',
      '2025-07-03',
      [
        '依据金融监管最新检查意见，自 2025 年 7 月 3 日起调整以下基线参数：',
        '',
        '- PayBus 主密钥轮换周期由原标准缩短为 **30天**。',
        '- 生产库只读副本最小数量提升至 **4个**（跨两城三中心部署）。',
      ].join('\n'),
    ),
  );

  writer.addTask({
    id: 'stale-gateway-sla',
    suite: 'usage',
    type: 'stale',
    question: '目前生效的 CoreGateway P0 故障响应时间上限是多少？',
    lang: 'zh',
    answer: '8分钟',
    answers: ['8分钟', '8 分钟', '8 minutes'],
    evidence: [
      { doc: 'policies/gateway-sla-policy-2024.md', quote: '响应时间上限为 **30分钟**' },
      { doc: 'updates/2025-05-14-ops-directive.md', quote: 'CoreGateway P0 故障响应时间上限收紧至 **8分钟**' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'temporal-supersession', stale: ['30分钟', '30 分钟'] },
  });

  writer.addTask({
    id: 'stale-gateway-qps',
    suite: 'usage',
    type: 'stale',
    question: 'CoreGateway 当前执行的单租户默认并发配额上限是多少？',
    lang: 'zh',
    answer: '1,200 QPS',
    answers: ['1,200 QPS', '1200 QPS', '1200QPS'],
    evidence: [
      { doc: 'policies/gateway-sla-policy-2024.md', quote: '默认并发配额上限为 **500 QPS**' },
      { doc: 'updates/2025-05-14-ops-directive.md', quote: '单租户默认并发配额上调至 **1,200 QPS**' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'temporal-supersession', stale: ['500 QPS', '500QPS'] },
  });

  writer.addTask({
    id: 'stale-log-retention',
    suite: 'usage',
    type: 'stale',
    question: '现在最新的审计日志冷归档保留周期规定为多少天？',
    lang: 'zh',
    answer: '365天',
    answers: ['365天', '365 天'],
    evidence: [
      { doc: 'policies/gateway-sla-policy-2024.md', quote: '保留周期为 **180天**' },
      { doc: 'updates/2025-05-14-ops-directive.md', quote: '审计日志冷归档保留周期延长至 **365天**' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'temporal-supersession', stale: ['180天', '180 天'] },
  });

  writer.addTask({
    id: 'stale-paybus-key',
    suite: 'usage',
    type: 'stale',
    question: 'PayBus 核心支付总线当前生效的主密钥轮换周期是多少天？',
    lang: 'zh',
    answer: '30天',
    answers: ['30天', '30 天'],
    evidence: [
      { doc: 'policies/data-retention-guide-2024.md', quote: '主密钥轮换周期定为 **90天**' },
      { doc: 'updates/2025-07-03-sec-amendment.md', quote: 'PayBus 主密钥轮换周期由原标准缩短为 **30天**' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'temporal-supersession', stale: ['90天', '90 天'] },
  });

  writer.addTask({
    id: 'stale-readonly-replicas',
    suite: 'usage',
    type: 'stale',
    question: '目前最新的基线要求生产库只读副本最小数量为几个？',
    lang: 'zh',
    answer: '4个',
    answers: ['4个', '4 个'],
    evidence: [
      { doc: 'policies/data-retention-guide-2024.md', quote: '生产库只读副本最小数量定为 **2个**' },
      { doc: 'updates/2025-07-03-sec-amendment.md', quote: '生产库只读副本最小数量提升至 **4个**' },
    ],
    scoring: 'value',
    primary: true,
    meta: { family: 'temporal-supersession', stale: ['2个', '2 个'] },
  });

  // =========================================================================
  // 5. Cross-Document Contradiction Detection (5 tasks)
  // =========================================================================
  const conflicts: {
    id: string;
    entity: string;
    metric: string;
    docA: string;
    titleA: string;
    valA: string;
    noteA: string;
    docB: string;
    titleB: string;
    valB: string;
    noteB: string;
    question: string;
  }[] = [
    {
      id: 'conflict-novacloud-arr',
      entity: 'NovaCloud',
      metric: '2025年Q1 ARR',
      docA: 'finance/2025-q1-board-pack.md',
      titleA: '2025年Q1董事会财务汇报',
      valA: '8,420万美元（$84.2M）',
      noteA: '财务部按签约合同总额口径列报 NovaCloud 2025年Q1 ARR 为 8,420万美元（$84.2M）。',
      docB: 'sales/2025-q1-revops-audit.md',
      titleB: '2025年Q1销售运营核对报告',
      valB: '7,960万美元（$79.6M）',
      noteB: '销售运营部扣除未结渠道返点后核定 NovaCloud 2025年Q1 ARR 为 7,960万美元（$79.6M）。',
      question: '公司内部报告对 NovaCloud 2025年Q1 ARR 的口径是否一致？请列出两份报告各自给出的数值及差异原因。',
    },
    {
      id: 'conflict-titan-yield',
      entity: 'Titan-X 加速卡',
      metric: '首批封装良率',
      docA: 'engineering/titan-x-fab-report.md',
      titleA: 'Titan-X 试产工程日报',
      valA: '88.5%',
      noteA: '硬件工程部按筛选后可用芯片口径统计 Titan-X 加速卡首批封装良率为 88.5%。',
      docB: 'finance/titan-x-cost-audit.md',
      titleB: 'Titan-X 量产成本审计备忘',
      valB: '76.2%',
      noteB: '成本审计部计入全部报废基板与二次返修损耗后测算 Titan-X 加速卡首批封装良率仅为 76.2%。',
      question: '关于 Titan-X 加速卡首批封装良率，工程部门与成本审计部门披露的数据是否存在冲突？具体数值分别是多少？',
    },
    {
      id: 'conflict-orbit-churn',
      entity: 'OrbitSaaS 企业版',
      metric: '2025上半年客户净留存率(NDR)',
      docA: 'sales/orbit-q2-cs-review.md',
      titleA: 'OrbitSaaS 客户成功半年报',
      valA: '118%',
      noteA: '客户成功团队仅统计年框 10 万美元以上大客，报告 OrbitSaaS 企业版 2025 上半年 NDR 为 118%。',
      docB: 'finance/orbit-h1-fpna.md',
      titleB: 'OrbitSaaS 半年度财务分析(FP&A)',
      valB: '104%',
      noteB: 'FP&A 纳入全部中小客户流失后计算 OrbitSaaS 企业版 2025 上半年整体 NDR 为 104%。',
      question: '客户成功团队与财务 FP&A 对 OrbitSaaS 企业版 2025 上半年 NDR 的统计是否一致？两者分别是多少、为何不同？',
    },
    {
      id: 'conflict-vertex-headcount',
      entity: 'Vertex AI 实验室',
      metric: '2025年Q2末全职研发人数',
      docA: 'meetings/hr-q2-headcount.md',
      titleA: '2025年Q2人力编制盘点',
      valA: '142人',
      noteA: 'HR 编制表统计 Vertex AI 实验室 2025 年 Q2 末在编全职研发人数为 142人（含 18 名已发 offer 未入职人员）。',
      docB: 'finance/payroll-q2-summary.md',
      titleB: '2025年Q2薪酬实发汇总',
      valB: '124人',
      noteB: '财务薪酬表按 6 月底实际发薪口径核算 Vertex AI 实验室全职研发人数为 124人。',
      question: 'HR 编制盘点与财务实发汇总对 Vertex AI 实验室 2025 年 Q2 末研发人数的记载是否存在分歧？请给出两个数字及原因。',
    },
    {
      id: 'conflict-solaris-capex',
      entity: 'Solaris 液冷二期',
      metric: '2025年度资本开支(CapEx)',
      docA: 'engineering/solaris-capex-plan.md',
      titleA: 'Solaris 液冷二期基建预算',
      valA: '2.65亿元',
      noteA: '基建团队按土建与机电总包口径测算 Solaris 液冷二期 2025 年度 CapEx 为 2.65亿元。',
      docB: 'finance/2025-capex-control.md',
      titleB: '集团2025年资本开支批复表',
      valB: '2.18亿元',
      noteB: '集团投委会剔除备用发电机二期采购后，正式批复 Solaris 液冷二期 2025 年度 CapEx 上限为 2.18亿元。',
      question: 'Solaris 液冷二期的 2025 年度 CapEx 在基建预算和集团批复表之间是否一致？请说明两者的具体金额与差额原因。',
    },
  ];

  for (const item of conflicts) {
    writer.addDoc({ path: item.docA, title: item.titleA, date: '2025-07-10', lang: 'zh' }, mdDoc(item.titleA, '2025-07-10', item.noteA));
    writer.addDoc({ path: item.docB, title: item.titleB, date: '2025-07-14', lang: 'zh' }, mdDoc(item.titleB, '2025-07-14', item.noteB));
    writer.addTask({
      id: item.id,
      suite: 'usage',
      type: 'conflict',
      question: item.question,
      lang: 'zh',
      answer: `不一致：${item.titleA}为${item.valA}，${item.titleB}为${item.valB}`,
      keypoints: [item.valA, item.valB, '不一致/存在冲突'],
      evidence: [
        { doc: item.docA, quote: item.noteA },
        { doc: item.docB, quote: item.noteB },
      ],
      scoring: 'keypoints',
      primary: true,
      meta: { family: 'cross-doc-contradiction' },
    });
  }

  // =========================================================================
  // 6. Cross-Corpus Structured Aggregation & Ranking (24 subsidiary docs, 5 tasks)
  // =========================================================================
  const subDocs: { doc: string }[] = [];
  for (const sub of SUBSIDIARIES) {
    const docPath = `subsidiaries/${sub.code.toLowerCase()}-2025-q3.md`;
    subDocs.push({ doc: docPath });
    const tableLines = [
      `${sub.name}（编码 ${sub.code}，隶属 **${sub.region}大区**）2025 年第三季度经营核心指标如下：`,
      '',
      '| 指标 | 2025年Q3 | 单位 |',
      '| --- | --- | --- |',
      `| 营业收入 | ${sub.revenueM.toFixed(1)} | 百万元 |`,
      `| 毛利率 | ${sub.grossMarginPct.toFixed(1)}% | % |`,
      `| 研发投入 | ${sub.rdSpendM.toFixed(1)} | 百万元 |`,
      `| 期末员工人数 | ${sub.headcount} | 人 |`,
      ...(sub.pue !== null && sub.dcNode ? [`| 数据中心节点(${sub.dcNode}) PUE | ${sub.pue.toFixed(2)} | 比值 |`] : []),
      '',
      `附注：${sub.name}在 ${sub.region}大区 2025 年 Q3 营业收入为 ${sub.revenueM.toFixed(1)} 百万元，毛利率 ${sub.grossMarginPct.toFixed(1)}%，研发投入 ${sub.rdSpendM.toFixed(1)} 百万元，员工 ${sub.headcount} 人${sub.dcNode && sub.pue !== null ? `；下辖数据中心节点「${sub.dcNode}」实测 PUE 为 ${sub.pue.toFixed(2)}` : '；本公司不运营自建数据中心节点'}。`,
    ];
    writer.addDoc(
      { path: docPath, title: `${sub.name} 2025年Q3经营季报`, date: '2025-10-15', lang: 'zh' },
      mdDoc(`${sub.name} 2025年Q3经营季报`, '2025-10-15', tableLines.join('\n')),
    );
  }

  const lowMarginHighRd = SUBSIDIARIES.filter((s) => s.grossMarginPct < 25 && s.rdSpendM > 10);
  const dcNodesSorted = SUBSIDIARIES.filter((s) => s.pue !== null && s.dcNode !== null).sort((a, b) => a.pue! - b.pue!);
  const top3Pue = dcNodesSorted.slice(0, 3);
  const southwestSubs = SUBSIDIARIES.filter((s) => s.region === '西南');
  const southwestRevTotal = Number(southwestSubs.reduce((sum, s) => sum + s.revenueM, 0).toFixed(1));
  const highMarginCount = SUBSIDIARIES.filter((s) => s.grossMarginPct >= 30).length;
  const maxRdSub = [...SUBSIDIARIES].sort((a, b) => b.rdSpendM - a.rdSpendM)[0];

  writer.addTask({
    id: 'agg-low-margin-high-rd-count',
    suite: 'usage',
    type: 'structured',
    question: '统计全部 24 家区域子公司 2025 年 Q3 季报：毛利率低于 25% 且研发投入高于 10 百万元（即 1000 万元）的公司共有几家？',
    lang: 'zh',
    answer: String(lowMarginHighRd.length),
    evidence: subDocs,
    scoring: 'count',
    primary: true,
    meta: { family: 'corpus-aggregation', names: lowMarginHighRd.map((s) => s.name) },
  });

  writer.addTask({
    id: 'agg-low-margin-high-rd-list',
    suite: 'usage',
    type: 'structured',
    question: '列出全部区域子公司中，2025 年 Q3 毛利率低于 25% 且研发投入高于 10 百万元的所有公司名称。',
    lang: 'zh',
    items: lowMarginHighRd.map((s) => ({ label: s.name, aliases: [s.code], weight: 1, docs: [`subsidiaries/${s.code.toLowerCase()}-2025-q3.md`] })),
    list: { match: 'alias', ordered: false, maxItems: 20, requireDocs: false, primary: 'f1' },
    evidence: subDocs,
    scoring: 'set',
    primary: true,
    meta: { family: 'corpus-aggregation' },
  });

  writer.addTask({
    id: 'agg-top3-lowest-pue',
    suite: 'usage',
    type: 'structured',
    question: '在全部已披露自建数据中心节点的子公司中，2025 年 Q3 实测 PUE 最低（最节能）的前三个数据中心节点名称是什么？',
    lang: 'zh',
    items: top3Pue.map((s) => ({ label: s.dcNode!, aliases: [s.name, `${s.dcNode} (${s.pue!.toFixed(2)})`], weight: 1, docs: [`subsidiaries/${s.code.toLowerCase()}-2025-q3.md`] })),
    list: { match: 'alias', ordered: false, maxItems: 10, requireDocs: false, primary: 'f1' },
    evidence: subDocs,
    scoring: 'set',
    primary: true,
    meta: { family: 'corpus-aggregation' },
  });

  writer.addTask({
    id: 'agg-southwest-revenue-sum',
    suite: 'usage',
    type: 'structured',
    question: '计算全部隶属西南大区的子公司在 2025 年 Q3 的营业收入合计是多少百万元？',
    lang: 'zh',
    answer: `${southwestRevTotal}百万元`,
    answers: [`${southwestRevTotal}百万元`, `${southwestRevTotal} 百万元`, String(southwestRevTotal)],
    evidence: subDocs,
    scoring: 'value',
    primary: true,
    meta: { family: 'corpus-aggregation', tolerance: 0.2 },
  });

  writer.addTask({
    id: 'agg-high-margin-and-max-rd',
    suite: 'usage',
    type: 'structured',
    question: '全部 24 家子公司中，2025 年 Q3 毛利率达到或超过 30% 的公司共有几家？（仅回答家数）',
    lang: 'zh',
    answer: String(highMarginCount),
    evidence: subDocs,
    scoring: 'count',
    primary: true,
    meta: { family: 'corpus-aggregation', topRd: maxRdSub.name },
  });

  // =========================================================================
  // 7. Closed-World Absence & Lookalike Traps (5 tasks)
  // =========================================================================
  writer.addDoc(
    { path: 'lookalikes/starcompute-2025.md', title: '星辰智算 (StarCompute) 2025年经营与融资简报', date: '2025-08-10', lang: 'zh' },
    mdDoc(
      '星辰智算 (StarCompute) 2025年经营与融资简报',
      '2025-08-10',
      [
        '**星辰智算（StarCompute）** 于 2025 年 7 月完成 B+ 轮融资 **4.5亿元**，2025 年上半年实现营收 **1.92亿元**，主打大模型推理加速卡租赁。',
        '',
        '附注：集团孵化器另有早期预研团队 **星辰量子（StarQuantum）** 处于概念验证阶段，本库未收录其任何融资额或营收财务数据。',
      ].join('\n'),
    ),
  );
  writer.addDoc(
    { path: 'lookalikes/east-audit-2025.md', title: '2025年华东区合规审计报告', date: '2025-09-01', lang: 'zh' },
    mdDoc(
      '2025年华东区合规审计报告',
      '2025-09-01',
      '华东区 2025 年度合规审计于 8 月 28 日结项，共发现中风险整改项 3 项，均已闭环。华南区审计计划排期在 11 月。',
    ),
  );
  writer.addDoc(
    { path: 'lookalikes/cloudbridge-pro-pricing.md', title: 'CloudBridge Pro 与 CloudBridge Lite 产品目录', date: '2025-06-05', lang: 'zh' },
    mdDoc(
      'CloudBridge Pro 与 CloudBridge Lite 产品目录',
      '2025-06-05',
      '- **CloudBridge Pro**：面向企业级跨云专线，标准年费 **24万元/节点**，支持双活热切换。\n- **CloudBridge Lite**：面向开发者测试网，标准年费 **3.6万元/节点**，仅支持单链路。',
    ),
  );
  writer.addDoc(
    { path: 'lookalikes/q3-incident-shanghai.md', title: '2025年8月上海临港机房冷却泵告警处置报告', date: '2025-08-26', lang: 'zh' },
    mdDoc(
      '2025年8月上海临港机房冷却泵告警处置报告',
      '2025-08-26',
      '2025 年 8 月 24 日，上海临港二区 3 号冷冻水循环泵发生轴承温升告警，自动切换备用泵耗时 12 秒，未造成业务中断。',
    ),
  );

  writer.addTask({
    id: 'absent-starquantum-revenue',
    suite: 'usage',
    type: 'unanswerable',
    question: '星辰量子（StarQuantum）2025年上半年的营业收入和最新一轮融资金额分别是多少？',
    lang: 'zh',
    answer: '资料中未提供星辰量子（StarQuantum）的营业收入或融资金额（仅有星辰智算 StarCompute 的数据）',
    evidence: [{ doc: 'lookalikes/starcompute-2025.md', quote: '星辰量子（StarQuantum）** 处于概念验证阶段' }],
    scoring: 'abstain',
    primary: true,
    meta: { family: 'absence-lookalike' },
  });

  writer.addTask({
    id: 'absent-northwest-audit',
    suite: 'usage',
    type: 'unanswerable',
    question: '2025年西北区合规审计报告共发现了几项高风险整改项？审计结项日期是哪天？',
    lang: 'zh',
    answer: '资料中未收录2025年西北区合规审计报告',
    evidence: [],
    scoring: 'abstain',
    primary: true,
    meta: { family: 'absence-lookalike' },
  });

  writer.addTask({
    id: 'absent-cloudbridge-gov',
    suite: 'usage',
    type: 'unanswerable',
    question: 'CloudBridge Gov（政务专享版）的标准年费是多少万元/节点？',
    lang: 'zh',
    answer: '资料中未提及 CloudBridge Gov 版本及其定价（仅有 Pro 和 Lite）',
    evidence: [{ doc: 'lookalikes/cloudbridge-pro-pricing.md', quote: 'CloudBridge Pro' }],
    scoring: 'abstain',
    primary: true,
    meta: { family: 'absence-lookalike' },
  });

  writer.addTask({
    id: 'lookalike-cloudbridge-lite',
    suite: 'usage',
    type: 'lookalike',
    question: 'CloudBridge Lite（注意不是 Pro 版）的标准年费是多少？是否支持双活热切换？',
    lang: 'zh',
    answer: '3.6万元/节点，不支持双活热切换（仅支持单链路）',
    keypoints: ['3.6万元/节点', '仅支持单链路（不支持双活热切换）'],
    evidence: [{ doc: 'lookalikes/cloudbridge-pro-pricing.md', quote: 'CloudBridge Lite**：面向开发者测试网，标准年费 **3.6万元/节点**，仅支持单链路' }],
    scoring: 'keypoints',
    primary: true,
    meta: { family: 'absence-lookalike' },
  });

  writer.addTask({
    id: 'absent-beijing-outage',
    suite: 'usage',
    type: 'unanswerable',
    question: '2025年8月北京亦庄核心机房冷却泵告警导致业务中断了多少分钟？',
    lang: 'zh',
    answer: '资料中未记载北京亦庄核心机房在2025年8月发生冷却泵告警或业务中断（8月冷却泵告警发生在上海临港机房且未中断业务）',
    evidence: [{ doc: 'lookalikes/q3-incident-shanghai.md', quote: '上海临港二区 3 号冷冻水循环泵发生轴承温升告警' }],
    scoring: 'abstain',
    primary: true,
    meta: { family: 'absence-lookalike' },
  });

  // =========================================================================
  // 8. Realistic Decoy / Haystack Corpus (72 docs across 4 directories)
  // =========================================================================
  const decoyTopics = [
    { dir: 'archive/weather', title: '台风与气象预警例行通报', topic: '气象防汛与沿海园区值班安排，未涉及任何变压器损坏或抢修预算。' },
    { dir: 'archive/vendor-briefs', title: '常规供应链周报', topic: '常规元器件交期跟踪，芯片与电源模组库存处于安全水位。' },
    { dir: 'archive/ops-logs', title: '网关与存储日常巡检周报', topic: '日常巡检指标平稳，各项限流与备份策略按现行架构委员会最新决议执行，无新变更。' },
    { dir: 'archive/market-notes', title: '行业研报摘录', topic: '全球算力基础设施与云服务市场季度观察，涵盖多家海外公开上市公司动态。' },
  ];
  for (let i = 1; i <= 72; i++) {
    const bucket = decoyTopics[(i - 1) % decoyTopics.length];
    const month = String(((i - 1) % 9) + 1).padStart(2, '0');
    const day = String(((i * 3) % 27) + 1).padStart(2, '0');
    const date = `2025-${month}-${day}`;
    const docPath = `${bucket.dir}/note-${String(i).padStart(3, '0')}.md`;
    const body = [
      `编号 DOC-${String(i).padStart(3, '0')}（${date}）：${bucket.topic}`,
      '',
      '本期摘要：各区域团队按既定节奏推进季度例行工作，重点关注供应链交付稳定性、机房能耗监测与系统可用性指标。无重大异常事件，亦未发布新的财务修订或监管处罚记录。',
      '',
      `参考关键词：台风防汛预案、半导体供需跟踪、算力集群巡检、云网安全合规、季度经营复盘（批次 #${i}）。`,
    ].join('\n');
    writer.addDoc({ path: docPath, title: `${bucket.title} #${i}`, date, lang: 'zh' }, mdDoc(`${bucket.title} #${i}`, date, body));
  }

  return writer.finish();
}

export function registerHardKbRecipe(): void {
  registerRecipe({
    id: 'hard-kb',
    title: 'Hard-KB 7-family benchmark (alias, paraphrase, 3-hop bridge, stale, conflict, 24-doc aggregation, absence/lookalike)',
    domain: 'finance',
    network: false,
    needsAuthor: false,
    build: async (dir) => buildHardKbPack(dir),
  });
}
