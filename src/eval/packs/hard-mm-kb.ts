import { PackIssues } from '../pack.js';
import { fillerSections, Section } from './hard-kb-filler.js';
import {
  renderBarChartPng,
  renderChatScreenshotPng,
  renderFlowchartPng,
  renderReportTablePng,
} from './hard-mm-kb-render.js';
import { registerRecipe } from './index.js';
import { PackWriter } from './writer.js';

/**
 * Hard-MM-KB benchmark pack: deterministic, model-free multimodal enterprise +
 * personal knowledge base combining ~180 routine text bulletins/notes (~1.2 MB)
 * with 24 rendered visual assets (flowcharts, medical & datacenter checkup scan
 * tables, group chat screenshots, and quarterly KPI bar charts).
 *
 * Tests 6 cross-modal knowledge compilation families (36 primary tasks):
 *   1. Cross-modal multi-hop (`text -> flowchart PNG -> roster MD`, 6 tasks)
 *   2. Cross-modal silent supersession (`text -> scan/chat PNG override`, 6 tasks)
 *   3. Text vs visual contradiction (`spec MD vs diagram/chart PNG`, 6 tasks)
 *   4. Multi-image visual table & chart aggregation (6 tasks, incl. 5-doc timeline)
 *   5. Opaque-path visual recall (`attachments/IMG_*.png`, zero filename hint, 6 tasks)
 *   6. Cross-modal abstention & grounding (absent branches/metrics, 6 tasks)
 */

export const HARD_MM_KB_VERSION = 1;

const TOTAL_TEXT_DOCS = 180;
const FILLER_BYTES = 5_800;

interface CheckupPeriod {
  period: string;
  date: string;
  path: string;
  sbp: number;      // 收缩压 mmHg (monotonically rising: 126 -> 134 -> 142 -> 149)
  dbp: number;      // 舒张压 mmHg (82 -> 86 -> 84 -> 91)
  glucose: number;  // 空腹血糖 mmol/L (monotonically rising: 5.2 -> 5.6 -> 6.1 -> 6.6)
  alt: number;      // ALT U/L (32 -> 58 -> 41 -> 36; peak in 2025-Q4 = 58)
  creatinine: number; // 血清肌酐 umol/L (76 -> 81 -> 94 -> 88)
  hba1c: number;    // HbA1c % (5.4 -> 5.7 -> 6.0 -> 6.4; monotonically rising)
  noteLines: string[];
}

const CHECKUPS: readonly CheckupPeriod[] = [
  {
    period: '2025-Q3',
    date: '2025-09-12',
    path: 'scans/scan_01.png',
    sbp: 126,
    dbp: 82,
    glucose: 5.2,
    alt: 32,
    creatinine: 76,
    hba1c: 5.4,
    noteLines: ['2025-09-12 门诊随访：各项指标基本平稳，继续原氨氯地平 5mg + 氢氯噻嗪 12.5mg 每日一次方案。'],
  },
  {
    period: '2025-Q4',
    date: '2025-12-10',
    path: 'scans/scan_02.png',
    sbp: 134,
    dbp: 86,
    glucose: 5.6,
    alt: 58,
    creatinine: 81,
    hba1c: 5.7,
    noteLines: ['2025-12-10 复查意见：ALT 轻度升高至 58 U/L，建议戒酒并加服水飞蓟宾胶囊，降压药暂维持原方案。'],
  },
  {
    period: '2026-Q1',
    date: '2026-03-18',
    path: 'scans/scan_03.png',
    sbp: 142,
    dbp: 84,
    glucose: 6.1,
    alt: 41,
    creatinine: 94,
    hba1c: 6.0,
    noteLines: ['2026-03-18 医嘱调整：收缩压升至 142 mmHg，氨氯地平加量至 10mg 每日一次，停用氢氯噻嗪；两周后复查肌酐。'],
  },
  {
    period: '2026-Q2',
    date: '2026-06-15',
    path: 'scans/scan_04.png',
    sbp: 149,
    dbp: 91,
    glucose: 6.6,
    alt: 36,
    creatinine: 88,
    hba1c: 6.4,
    noteLines: ['2026-06-15 随访备注：血压与血糖仍呈上升趋势，维持 5 月门诊调整后的缬沙坦 80mg 方案，并于 7 月加做糖耐量评估。'],
  },
];

interface DcInspection {
  period: string;
  date: string;
  path: string;
  pue: number;
  coolingKw: number;
  falseAlarmPct: number;
  batteryHealthPct: number;
  note: string;
}

const DC_INSPECTIONS: readonly DcInspection[] = [
  { period: '2025-Q3', date: '2025-09-20', path: 'scans/scan_05.png', pue: 1.24, coolingKw: 412, falseAlarmPct: 4.8, batteryHealthPct: 96.5, note: '2025-Q3 巡检通过，3号冷机水泵振动轻微偏高已紧固。' },
  { period: '2025-Q4', date: '2025-12-22', path: 'scans/scan_06.png', pue: 1.19, coolingKw: 368, falseAlarmPct: 3.9, batteryHealthPct: 95.8, note: '2025-Q4 冬季自然冷源启用，PUE 明显下降。' },
  { period: '2026-Q1', date: '2026-03-25', path: 'scans/scan_07.png', pue: 1.17, coolingKw: 355, falseAlarmPct: 2.7, batteryHealthPct: 95.1, note: '2026-Q1 完成液冷支路清洗，制冷功耗继续下降。' },
  { period: '2026-Q2', date: '2026-06-20', path: 'scans/scan_08.png', pue: 1.21, coolingKw: 405, falseAlarmPct: 2.1, batteryHealthPct: 94.3, note: '2026-Q2 夏季高温导致 PUE 小幅回升，告警误报率创近四季度新低。' },
];

interface QuarterChart {
  period: string;
  date: string;
  path: string;
  p99Ms: [number, number, number, number]; // [华东, 华南, 华北, 西南]
  errRateBp: [number, number, number, number]; // 错误率 (bp, 万分比)
}

// Averages for P99 latency:
// 华东: (42+38+36+34)/4 = 37.5 ms (LOWEST!)
// 华南: (54+49+51+46)/4 = 50.0 ms
// 华北: (48+52+44+40)/4 = 46.0 ms
// 西南: (62+58+64+56)/4 = 60.0 ms (HIGHEST!)
const QUARTER_CHARTS: readonly QuarterChart[] = [
  { period: '2025-Q3', date: '2025-09-30', path: 'charts/chart_q1.png', p99Ms: [42, 54, 48, 62], errRateBp: [12, 18, 15, 22] },
  { period: '2025-Q4', date: '2025-12-31', path: 'charts/chart_q2.png', p99Ms: [38, 49, 52, 58], errRateBp: [10, 16, 19, 20] },
  { period: '2026-Q1', date: '2026-03-31', path: 'charts/chart_q3.png', p99Ms: [36, 51, 44, 64], errRateBp: [9, 17, 13, 24] },
  { period: '2026-Q2', date: '2026-06-30', path: 'charts/chart_q4.png', p99Ms: [34, 46, 40, 56], errRateBp: [8, 14, 11, 18] },
];

function notePath(index: number): string {
  const shard = `m${(index % 4) + 1}`;
  return `archive/${shard}/note-${String(index + 1).padStart(3, '0')}.md`;
}

function buildHardMmKb(dir: string): PackIssues {
  const writer = new PackWriter(dir, {
    id: 'hard-mm-kb',
    version: HARD_MM_KB_VERSION,
    title: 'Hard-MM-KB: Cross-modal knowledge compilation benchmark (text + flowcharts, checkup scans, chat screenshots, KPI charts)',
    domain: 'synthetic',
    languages: ['zh', 'en'],
    description: '180 routine enterprise & health text notes (~1.2 MB) mixed with 24 rendered PNG visual assets (flowcharts, checkup/inspection report tables, chat screenshots, KPI bar charts) and 36 exact-ground-truth cross-modal tasks across 6 families.',
    builder: { recipe: 'hard-mm-kb', options: { textDocs: TOTAL_TEXT_DOCS, visualAssets: 24 } },
  });

  /* ==================== 1. Render & write 24 PNG assets ==================== */

  // Diagram 1: Incident Escalation Flowchart (roles only, NO person names)
  writer.addAsset(
    { path: 'diagrams/escalation_flow.png', title: '核心生产故障分级升级审批流程图', date: '2026-02-01', lang: 'zh', kind: 'diagram' },
    renderFlowchartPng({
      title: '核心生产故障分级升级审批流程图 (SOP-INC-V3)',
      subtitle: '生效日期：2026-02-01 | 仅标明职责角色，具体在岗人员见行政值班名册',
      footer: '注：本图仅覆盖 P0 / P1 / P2 故障升级链路，不含 P3 级常规工单通知规范。',
      nodes: [
        { id: 'start', label: '生产故障触发', sublabel: '监控告警 / 人工上报', x: 550, y: 120, w: 280, h: 86, tone: 'slate' },
        { id: 'p0', label: 'P0 级核心中断', sublabel: '评估影响面与耗时', x: 145, y: 300, w: 270, h: 86, tone: 'red' },
        { id: 'p1', label: 'P1 级严重降级', sublabel: '评估是否涉资金数据', x: 645, y: 300, w: 270, h: 86, tone: 'amber' },
        { id: 'p2', label: 'P2 级局部异常', sublabel: '业务线内部处置', x: 1085, y: 300, w: 245, h: 86, tone: 'blue' },
        { id: 'p0_high', label: '稳定性值班总监', sublabel: '最终签字放行', x: 30, y: 540, w: 240, h: 92, tone: 'red' },
        { id: 'p0_mid', label: '基础设施应急指挥官', sublabel: '区域级应急放行', x: 295, y: 540, w: 240, h: 92, tone: 'amber' },
        { id: 'p1_fin', label: '资金清算安全审计官', sublabel: '资金一致性复核', x: 560, y: 540, w: 245, h: 92, tone: 'amber' },
        { id: 'p1_ops', label: '应用可靠性主责架构师', sublabel: '服务降级审批', x: 830, y: 540, w: 250, h: 92, tone: 'blue' },
        { id: 'p2_owner', label: '值班 SRE 组长', sublabel: '常规工单闭环', x: 1105, y: 540, w: 225, h: 92, tone: 'green' },
      ],
      edges: [
        { from: 'start', to: 'p0', label: 'P0 级中断', labelDx: -30 },
        { from: 'start', to: 'p1', label: 'P1 级降级' },
        { from: 'start', to: 'p2', label: 'P2 级异常', labelDx: 30 },
        { from: 'p0', to: 'p0_high', label: '影响>5000人 且 超8分钟未恢复', labelDx: -15, labelDy: -22 },
        { from: 'p0', to: 'p0_mid', label: '影响≤5000人 或 8分钟内恢复', labelDx: 30, labelDy: 22 },
        { from: 'p1', to: 'p1_fin', label: '涉及资金账务', labelDx: -25 },
        { from: 'p1', to: 'p1_ops', label: '非资金核心服务', labelDx: 25 },
        { from: 'p2', to: 'p2_owner', label: '单模块影响' },
      ],
    }),
  );

  // Diagram 2: Core Payment Gateway Architecture & Circuit-Breaker (contains planted contradictions vs prose spec!)
  writer.addAsset(
    { path: 'diagrams/gateway_arch_v2.png', title: '核心支付网关 v2.4 熔断与限流架构图', date: '2026-04-10', lang: 'zh', kind: 'diagram' },
    renderFlowchartPng({
      title: '核心支付网关 v2.4 熔断与高可用架构图',
      subtitle: '修订日期：2026-04-10 | 架构组评审通过版本（以线上实际参数为准）',
      footer: '注：本架构图未包含海外节点多活同步参数。',
      nodes: [
        { id: 'edge', label: '边缘接入层 (WAF + SLB)', sublabel: '单节点限流 = 18,000 QPS', x: 480, y: 125, w: 380, h: 88, tone: 'blue' },
        { id: 'gw', label: '支付核心网关集群', sublabel: 'P0 超时 > 8 分钟 自动熔断', x: 480, y: 315, w: 380, h: 92, tone: 'red' },
        { id: 'redis', label: '分布式幂等缓存 (Redis)', sublabel: '主从副本数 = 5 副本', x: 120, y: 540, w: 340, h: 92, tone: 'amber' },
        { id: 'ledger', label: '账务核心库 (TiDB)', sublabel: '同步复制 RPO = 0 秒', x: 510, y: 540, w: 340, h: 92, tone: 'green' },
        { id: 'fallback', label: '静态兜底降级队列', sublabel: '最大积压容量 = 500,000 笔', x: 900, y: 540, w: 350, h: 92, tone: 'slate' },
      ],
      edges: [
        { from: 'edge', to: 'gw', label: '限流放行 ≤ 18,000 QPS' },
        { from: 'gw', to: 'redis', label: '幂等校验 (超时 120ms)', labelDx: -40 },
        { from: 'gw', to: 'ledger', label: '强一致记账' },
        { from: 'gw', to: 'fallback', label: 'P0 超时 > 8 分钟触发熔断', labelDx: 45 },
      ],
    }),
  );

  // Diagram 3: Capex Approval Flowchart
  writer.addAsset(
    { path: 'diagrams/capex_approval.png', title: '资本性支出 (CAPEX) 审批流程图', date: '2026-01-15', lang: 'zh', kind: 'diagram' },
    renderFlowchartPng({
      title: '集团资本性支出 (CAPEX) 审批流程图 (FIN-2026)',
      subtitle: '适用范围：硬件采购、机房扩建与软件许可采购审批',
      footer: '注：差旅报销与日常行政耗材不走本 CAPEX 审批流程。',
      nodes: [
        { id: 'req', label: '业务部门提交立项单', sublabel: '附预算编码与供应商比价', x: 500, y: 120, w: 350, h: 86, tone: 'slate' },
        { id: 'low', label: '区域运营经理', sublabel: '直接终审', x: 90, y: 340, w: 260, h: 88, tone: 'green' },
        { id: 'mid', label: '华东区域财务复核人', sublabel: '复核并签批', x: 545, y: 340, w: 270, h: 88, tone: 'blue' },
        { id: 'high', label: '大额支出合规分流', sublabel: '判断是否涉及跨境结算', x: 960, y: 340, w: 300, h: 88, tone: 'amber' },
        { id: 'cross', label: '安全合规终审官', sublabel: '跨境大额最终签批', x: 760, y: 580, w: 260, h: 90, tone: 'red' },
        { id: 'dom', label: '集团资本委员会主任', sublabel: '境内大额最终签批', x: 1060, y: 580, w: 260, h: 90, tone: 'amber' },
      ],
      edges: [
        { from: 'req', to: 'low', label: '金额 ≤ 20万元', labelDx: -35 },
        { from: 'req', to: 'mid', label: '20万 < 金额 ≤ 80万元' },
        { from: 'req', to: 'high', label: '金额 > 80万元', labelDx: 35 },
        { from: 'high', to: 'cross', label: '涉及跨境结算', labelDx: -25 },
        { from: 'high', to: 'dom', label: '纯境内结算', labelDx: 25 },
      ],
    }),
  );

  // Diagram 4: Production Release Gate Flowchart
  writer.addAsset(
    { path: 'diagrams/release_gate.png', title: '生产变更发布门禁流程图', date: '2026-03-01', lang: 'zh', kind: 'diagram' },
    renderFlowchartPng({
      title: '生产变更发布门禁与签发流程图 (REL-GATE-2026)',
      subtitle: '生效日期：2026-03-01 | 所有线上变更均须通过对应门禁角色签发',
      footer: '注：紧急安全补丁（CVE≥9.0）另走安全响应绿色通道。',
      nodes: [
        { id: 'cr', label: '提交生产变更单', sublabel: '自动扫描影响链路与 DDL', x: 510, y: 120, w: 340, h: 86, tone: 'slate' },
        { id: 'core', label: '核心交易链路变更', sublabel: '检查是否包含数据库表结构变更', x: 240, y: 320, w: 330, h: 88, tone: 'red' },
        { id: 'noncore', label: '非核心业务变更', sublabel: '常规灰度发布', x: 850, y: 320, w: 310, h: 88, tone: 'blue' },
        { id: 'dba', label: '数据库架构评审官', sublabel: 'DDL 风险与回滚脚本终审', x: 80, y: 560, w: 280, h: 90, tone: 'red' },
        { id: 'rel', label: '平台发布值班官', sublabel: '核心无 DDL 变更签发', x: 430, y: 560, w: 280, h: 90, tone: 'amber' },
        { id: 'biz', label: '业务线技术负责人', sublabel: '常规发布签发', x: 865, y: 560, w: 280, h: 90, tone: 'green' },
      ],
      edges: [
        { from: 'cr', to: 'core', label: '命中核心交易链路', labelDx: -25 },
        { from: 'cr', to: 'noncore', label: '非核心链路', labelDx: 25 },
        { from: 'core', to: 'dba', label: '含数据库表结构 (DDL) 变更', labelDx: -20 },
        { from: 'core', to: 'rel', label: '无表结构变更', labelDx: 25 },
        { from: 'noncore', to: 'biz', label: '自动化单测通过' },
      ],
    }),
  );

  // Scans 1..4: Quarterly Medical Checkups for 林涛
  for (const ck of CHECKUPS) {
    writer.addAsset(
      { path: ck.path, title: `林涛体检化验报告单 (${ck.period})`, date: ck.date, lang: 'zh', kind: 'scan' },
      renderReportTablePng({
        orgName: '华东协和健康体检中心 · 临床检验科',
        title: `个人季度健康复查报告单（${ck.period}）`,
        metaLeft: [`受检人：林涛（男，42岁）`, `体检编号：CHK-${ck.period}-LT09`],
        metaRight: [`检查日期：${ck.date}`, `主检科室：内科 / 心血管随访组`],
        columns: ['检测项目', '实测值', '单位', '参考范围', '状态标记'],
        rows: [
          { cells: ['收缩压 (SBP)', String(ck.sbp), 'mmHg', '90 - 139', ck.sbp >= 140 ? '偏高 ↑' : '正常'], highlight: ck.sbp >= 140 ? 'high' : undefined },
          { cells: ['舒张压 (DBP)', String(ck.dbp), 'mmHg', '60 - 89', ck.dbp >= 90 ? '偏高 ↑' : '正常'], highlight: ck.dbp >= 90 ? 'high' : undefined },
          { cells: ['空腹血糖 (FPG)', ck.glucose.toFixed(1), 'mmol/L', '3.9 - 6.1', ck.glucose > 6.1 ? '偏高 ↑' : '正常'], highlight: ck.glucose > 6.1 ? 'high' : undefined },
          { cells: ['丙氨酸氨基转移酶 (ALT)', String(ck.alt), 'U/L', '9 - 50', ck.alt > 50 ? '偏高 ↑' : '正常'], highlight: ck.alt > 50 ? 'high' : undefined },
          { cells: ['血清肌酐 (Scr)', String(ck.creatinine), 'umol/L', '57 - 97', '正常'] },
          { cells: ['糖化血红蛋白 (HbA1c)', ck.hba1c.toFixed(1), '%', '4.0 - 6.0', ck.hba1c > 6.0 ? '偏高 ↑' : '正常'], highlight: ck.hba1c > 6.0 ? 'high' : undefined },
        ],
        noteTitle: '临床主治医师手写随访医嘱',
        noteLines: ck.noteLines,
        footer: '注：本次复查仅含血压、肝功、肾功及血糖四项，不含血脂全套与血尿酸检测。',
      }),
    );
  }

  // Scans 5..8: Quarterly Datacenter Inspection Reports (杭州余杭一区)
  for (const dc of DC_INSPECTIONS) {
    writer.addAsset(
      { path: dc.path, title: `杭州余杭一区机房季度巡检表 (${dc.period})`, date: dc.date, lang: 'zh', kind: 'scan' },
      renderReportTablePng({
        orgName: '集团基础设施运维中心 · 机房现场巡检组',
        title: `杭州余杭一区核心机房季度巡检报告（${dc.period}）`,
        metaLeft: [`机房编号：DC-HZ-YH01`, `巡检周期：${dc.period}`],
        metaRight: [`巡检日期：${dc.date}`, `复核签章：基础设施保障部`],
        columns: ['巡检指标', '实测值', '单位', '目标阈值', '判定结果'],
        rows: [
          { cells: ['机房实测 PUE', dc.pue.toFixed(2), '无量纲', '≤ 1.25', '达标'] },
          { cells: ['制冷系统平均功耗', String(dc.coolingKw), 'kW', '≤ 420', '达标'] },
          { cells: ['监控告警误报率', dc.falseAlarmPct.toFixed(1), '%', '≤ 5.0', '达标'] },
          { cells: ['UPS 电池组健康度', dc.batteryHealthPct.toFixed(1), '%', '≥ 90.0', '达标'] },
        ],
        noteTitle: '现场巡检工程师备注',
        noteLines: [dc.note],
        footer: '注：本巡检表不包含柴油发电机年检与消防气瓶称重记录。',
      }),
    );
  }

  // Charts 1..4: Quarterly Regional Gateway P99 Latency & Error Rate
  for (const ch of QUARTER_CHARTS) {
    writer.addAsset(
      { path: ch.path, title: `四大区域支付网关 P99 延迟季度统计图 (${ch.period})`, date: ch.date, lang: 'zh', kind: 'chart' },
      renderBarChartPng({
        title: `四大区域核心网关 P99 延迟与错误率季度统计（${ch.period}）`,
        subtitle: `统计周期：${ch.period} | 截止日期：${ch.date} | 单位：P99延迟 (ms)、错误率 (bp)`,
        yLabel: '指标数值',
        unit: '',
        categories: ['华东区域', '华南区域', '华北区域', '西南区域'],
        series: [
          { name: 'P99 延迟 (ms)', color: '#2563eb', values: [...ch.p99Ms] },
          { name: '错误率 (bp)', color: '#f59e0b', values: [...ch.errRateBp] },
        ],
        footnote: `数据来源：统一可观测性平台 ${ch.period} 季度汇总（不含测试环境与压测流量）`,
      }),
    );
  }

  // Attachments 1..8: Opaque chat screenshots & standalone scans
  writer.addAsset(
    { path: 'attachments/IMG_20260514_2118.png', title: 'IMG_20260514_2118', date: '2026-05-14', lang: 'zh', kind: 'screenshot' },
    renderChatScreenshotPng({
      channel: '家庭健康沟通群 (4)',
      dateBanner: '2026年5月14日 21:10',
      messages: [
        { sender: '林涛', time: '21:12', text: '今天刚去心内科找赵德明医生复诊完了，吃了两个月氨氯地平 10mg 还是脚踝浮肿。', self: true },
        { sender: '林母', time: '21:14', text: '那赵医生怎么调的药呀？千万别自己停。' },
        { sender: '林涛', time: '21:18', text: '赵医生已经重新开方了：从明天起彻底停用氨氯地平，改为口服缬沙坦 80mg 每日一次，同时每周测三次晨起血压。', self: true },
      ],
    }),
  );

  writer.addAsset(
    { path: 'attachments/IMG_20260418_0931.png', title: 'IMG_20260418_0931', date: '2026-04-18', lang: 'zh', kind: 'screenshot' },
    renderChatScreenshotPng({
      channel: '核心稳定性应急群 (18)',
      dateBanner: '2026年4月18日 09:25',
      messages: [
        { sender: '陈志远', role: '稳定性值班总监', time: '09:26', text: '@全体成员 昨天审计复盘定了两项硬调整，立刻生效，旧版运维手册里的数字作废：' },
        { sender: '陈志远', role: '稳定性值班总监', time: '09:29', text: '1) 账务库冷备快照保留周期由原来的 30 天正式延长至 90 天；2) 每月同城容灾演练切换窗口由凌晨 02:00 推迟到凌晨 03:30。' },
        { sender: '王磊', role: 'SRE', time: '09:31', text: '收到，已同步修改定时任务配置，本周起按 90 天保留和 03:30 演练窗口执行。', self: true },
      ],
    }),
  );

  writer.addAsset(
    { path: 'attachments/IMG_20260503_1842.png', title: 'IMG_20260503_1842', date: '2026-05-03', lang: 'zh', kind: 'screenshot' },
    renderChatScreenshotPng({
      channel: '华东交付协同群 (12)',
      dateBanner: '2026年5月3日 18:35',
      messages: [
        { sender: '陆嘉诚', role: '交付经理', time: '18:37', text: '同步一下「白露计划」最新排期变更：因客户侧等保测评顺延，正式上线日期由原定的 2026-06-10 调整为 2026-07-08。' },
        { sender: '孙浩', role: '原项目经理', time: '18:40', text: '另外我下周转岗去西南区，「白露计划」的最终交付总负责人从今天起正式交接给陆嘉诚。' },
        { sender: '陆嘉诚', role: '交付经理', time: '18:42', text: '确认接手，后续「白露计划」对外沟通和上线签收统一由我负责。', self: true },
      ],
    }),
  );

  writer.addAsset(
    { path: 'attachments/IMG_20260522_1105.png', title: 'IMG_20260522_1105', date: '2026-05-22', lang: 'zh', kind: 'screenshot' },
    renderChatScreenshotPng({
      channel: '算力硬件采购评标群 (9)',
      dateBanner: '2026年5月22日 11:00',
      messages: [
        { sender: '周明轩', role: '华东财务复核', time: '11:02', text: '二轮议价结果出来了：Q2 推理服务器中标供应商不再选用原意向方「华迅科工」，改为「启航智算」。' },
        { sender: '周明轩', role: '华东财务复核', time: '11:05', text: '最终签约单台含税单价从原报价 ¥68,000 下调至 ¥61,500，采购数量仍为 40 台。' },
      ],
    }),
  );

  // Pure opaque standalone visual assets (ZERO text document mentions them!)
  writer.addAsset(
    { path: 'attachments/IMG_20260601_1405.png', title: 'IMG_20260601_1405', date: '2026-06-01', lang: 'zh', kind: 'scan' },
    renderReportTablePng({
      orgName: '苏州工业园区金鸡湖会议中心 · 财务结算凭证',
      title: '专题技术峰会场地与会务费结算单',
      metaLeft: ['发票编号：INV-2026-88412', '付款单位：星云智联科技有限公司'],
      metaRight: ['开票日期：2026-06-01', '会议地点：苏州工业园区金鸡湖会议中心三号厅'],
      columns: ['费用明细', '数量', '单价(元)', '小计(元)', '备注'],
      rows: [
        { cells: ['主会场全天场租', '1 场', '9,800', '9,800', '含 LED 大屏'] },
        { cells: ['同声传译设备租用', '2 套', '1,450', '2,900', '含技术支持'] },
        { cells: ['茶歇与会务物料', '60 人次', '36', '2,160', '实结'] },
        { cells: ['合计应付金额', '-', '-', '14,860', '已结清'], highlight: 'warn' },
      ],
      noteTitle: '结算说明',
      noteLines: ['报销经办人：许静雯；费用归属成本中心：CC-TECH-204（年度架构峰会专项）。'],
    }),
  );

  writer.addAsset(
    { path: 'attachments/IMG_20260609_1620.png', title: 'IMG_20260609_1620', date: '2026-06-09', lang: 'zh', kind: 'scan' },
    renderReportTablePng({
      orgName: '精密电力计量检测实验室 · 设备强检合格卡',
      title: '机房高压精密配电柜年度校准铭牌记录',
      metaLeft: ['设备资产编号：EQ-HZ-904', '安装位置：杭州余杭一区 B2 动力间'],
      metaRight: ['本次校准日期：2026-06-09', '下次强检有效期至：2027-04-15'],
      columns: ['技术参数', '标定值', '单位', '允许误差', '结论'],
      rows: [
        { cells: ['额定输出功率', '48.5', 'kW', '±1.0%', '合格'] },
        { cells: ['绝缘耐压强度', '2,500', 'V', '≥2,000 V', '合格'] },
        { cells: ['谐波畸变率 (THD)', '1.8', '%', '≤3.0%', '合格'] },
      ],
      noteTitle: '检定员签注',
      noteLines: ['铅封编号：SEAL-ZJ-5519；检定责任工程师：顾海峰。'],
    }),
  );

  writer.addAsset(
    { path: 'attachments/IMG_20260618_0912.png', title: 'IMG_20260618_0912', date: '2026-06-18', lang: 'zh', kind: 'screenshot' },
    renderChatScreenshotPng({
      channel: '大客户专享交付暗语通道 (5)',
      dateBanner: '2026年6月18日 09:08',
      messages: [
        { sender: '何思远', role: '网络架构师', time: '09:09', text: '客户「星澜生物」的专属隔离集群已经拉起，内部代号定为「青瓷-42」。' },
        { sender: '何思远', role: '网络架构师', time: '09:12', text: '唯一放行的专线白名单出口 IP 是 10.88.14.205，密钥轮换周期 45 天，请勿写入公开文档。' },
      ],
    }),
  );

  writer.addAsset(
    { path: 'attachments/IMG_20260624_1945.png', title: 'IMG_20260624_1945', date: '2026-06-24', lang: 'zh', kind: 'scan' },
    renderReportTablePng({
      orgName: '西南区域备件中心 · 应急备件入库凭单',
      title: '核心光模块应急备件包盘点表',
      metaLeft: ['备件包编号：SP-7720', '存放仓库：成都双流保税二仓'],
      metaRight: ['盘点日期：2026-06-24', '货架定位：B3-09 货架'],
      columns: ['物料型号', '实盘数量', '单位', '适用机型', '状态'],
      rows: [
        { cells: ['400G QSFP-DD 光模块', '18', '只', '核心交换机 S9800', '完好'] },
        { cells: ['冗余电源模块 PSU-2400', '6', '台', '核心交换机 S9800', '完好'] },
        { cells: ['单模跳线 LC-LC 15m', '40', '根', '跨机柜互联', '完好'] },
      ],
      noteTitle: '库房责任人',
      noteLines: ['专职保管员：唐伟；应急提货审批口令有效期至 2026-12-31。'],
    }),
  );

  /* ==================== 2. Planted text facts & 180 text docs ============== */

  const plantedByDoc = new Map<number, { title: string; date: string; section: Section }>();
  const plant = (idx: number, date: string, heading: string, body: string) => {
    plantedByDoc.set(idx, { title: `运营与技术简报 第 ${String(idx + 1).padStart(3, '0')} 期`, date, section: { heading, body } });
  };

  // Roster doc (maps roles to people — needed for Family 1 cross-modal 3-hop!)
  const ROSTER_DOC = 14;
  plant(ROSTER_DOC, '2026-01-20', '2026 年度关键审批与应急值班角色任命表', [
    '| 职责角色 | 现任负责人 | 所属部门 |',
    '| --- | --- | --- |',
    '| 稳定性值班总监 | 陈志远 | 平台工程部 |',
    '| 基础设施应急指挥官 | 马振华 | 基础设施保障部 |',
    '| 资金清算安全审计官 | 沈佳宁 | 资金风险部 |',
    '| 应用可靠性主责架构师 | 梁启东 | 应用架构部 |',
    '| 值班 SRE 组长 | 王磊 | 站点可靠性组 |',
    '| 区域运营经理 | 高明远 | 华东运营部 |',
    '| 华东区域财务复核人 | 周明轩 | 财务共享中心 |',
    '| 安全合规终审官 | 林婉清 | 法务与安全合规部 |',
    '| 集团资本委员会主任 | 郑鸿博 | 集团总裁办 |',
    '| 数据库架构评审官 | 宋文博 | 数据基础设施组 |',
    '| 平台发布值班官 | 许晨曦 | 发布工程组 |',
    '| 业务线技术负责人 | 曹宇轩 | 商业增长技术部 |',
  ].join('\n'));

  // Embedded diagram parent docs (tests host-document context binding + inline expansion!)
  const INC_MEMO_DOC = 27;
  plant(INC_MEMO_DOC, '2026-04-05', '近期重点故障演练与事件定级通报', [
    '本周期归档两起典型事件定级记录，其最终放行角色须严格对照现行升级流程图执行：',
    '',
    '![核心生产故障分级升级审批流程图](../../diagrams/escalation_flow.png)',
    '',
    '- **代号「霜降-07」**：华东跨区支付中断，定级为 **P0 级中断**，实际影响商户与用户 **6,400 人**，持续 **12 分钟** 后仍未完全恢复，触发最高级升级审批。',
    '- **代号「谷雨-19」**：清算对账队列延迟，定级为 **P1 级降级**，明确**涉及资金账务**核对，未造成全站中断。',
    '- **代号「立夏-03」**：营销推荐卡片超时，定级为 **P1 级降级**，属于**非资金核心服务**降级场景。',
  ].join('\n'));

  const CAPEX_MEMO_DOC = 43;
  plant(CAPEX_MEMO_DOC, '2026-04-11', '二季度重点资本性支出立项摘要', [
    '以下两笔资本性支出申请进入终审流程，审批路径遵循集团 CAPEX 流程图：',
    '',
    '![资本性支出审批流程图](../../diagrams/capex_approval.png)',
    '',
    '- **立项「星盾-跨境加速节点」**：总预算 **135 万元**，采购新加坡边缘节点专线与加密设备，明确**涉及跨境结算**。',
    '- **立项「磐石-杭州液冷机柜扩建」**：总预算 **62 万元**，纯境内硬件扩容项目。',
  ].join('\n'));

  const RELEASE_MEMO_DOC = 58;
  plant(RELEASE_MEMO_DOC, '2026-04-16', '周度重点生产发布变更清单', [
    '本周核心系统上线变更须严格按发布门禁图获取对应角色签发：',
    '',
    '![生产变更发布门禁流程图](../../diagrams/release_gate.png)',
    '',
    '- **变更单「CHG-9081」**：支付清分账本分库扩容，命中**核心交易链路**，且**包含数据库表结构 (DDL) 变更**。',
  ].join('\n'));

  // Text specs that create Family 2 (silent supersession) and Family 3 (text vs visual contradiction)!
  const HEALTH_DIARY_DOC = 71;
  plant(HEALTH_DIARY_DOC, '2026-01-08', '林涛个人健康随访基线记录（2026年1月）', [
    '2026-01-08 个人健康笔记：目前收缩压在 130 mmHg 左右，医生建议继续按原降压方案服用 **氨氯地平 5mg 联合氢氯噻嗪 12.5mg**（每日一次），暂不更换药物，后续按季度在华东协和健康体检中心复查。',
  ].join('\n'));

  const OPS_MANUAL_DOC = 86;
  plant(OPS_MANUAL_DOC, '2026-01-12', '账务库备份与同城容灾演练规范（2026年1月旧版）', [
    '依据 2026 年 1 月发布的运维规范：',
    '- 账务核心库冷备快照默认保留周期为 **30 天**，超期自动归档清理。',
    '- 每月同城容灾切换演练统一安排在周日 **凌晨 02:00** 执行。',
  ].join('\n'));

  const BAILU_DOC = 99;
  plant(BAILU_DOC, '2026-02-18', '「白露计划」华东客户交付立项纪要', [
    '2026-02-18 华东交付部确认启动「白露计划」一期实施：',
    '- 原定正式上线日期：**2026-06-10**。',
    '- 原定项目交付总负责人：**孙浩**。',
  ].join('\n'));

  const SERVER_PROC_DOC = 112;
  plant(SERVER_PROC_DOC, '2026-03-04', 'Q2 推理服务器采购初选意向记录', [
    '2026-03-04 采购部初选意向通报：计划采购 40 台推理服务器，初选意向供应商为 **华迅科工**，初选含税报价为 **¥68,000 / 台**，待二轮评标最终确认。',
  ].join('\n'));

  // Text spec that CONTRADICTS diagrams/gateway_arch_v2.png (Family 3!)
  const GW_SPEC_DOC = 128;
  plant(GW_SPEC_DOC, '2026-04-10', '核心支付网关 v2.4 文字设计说明书（含附架构图）', [
    '本说明书汇总核心支付网关 v2.4 的高可用设计目标，并附架构组最终定稿图供对照：',
    '',
    '![核心支付网关 v2.4 架构图](../../diagrams/gateway_arch_v2.png)',
    '',
    '文字规范正文约定如下（撰写于评审前初稿，部分参数可能与最新定稿图存在出入）：',
    '- **自动熔断阈值**：当核心网关出现 P0 级超时持续超过 **15 分钟** 时，触发自动熔断切换至降级队列。',
    '- **边缘接入限流**：单节点默认限流保护阈值为 **12,000 QPS**。',
    '- **幂等缓存部署**：分布式 Redis 幂等缓存按标准 **3 副本** 主从架构部署。',
    '- **降级队列容量**：静态兜底降级队列最大积压容量规划为 **200,000 笔**。',
  ].join('\n'));

  // Text summary that CONTRADICTS scans/scan_08.png & charts/chart_q4.png (Family 3!)
  const Q2_SUMMARY_DOC = 146;
  plant(Q2_SUMMARY_DOC, '2026-07-02', '2026-Q2 基础设施与网关性能季度文字摘要', [
    '2026 年第二季度（2026-Q2）文字汇报摘要（初稿口径，待与巡检扫描单及季度柱状图核对）：',
    '- 杭州余杭一区核心机房 2026-Q2 实测 PUE 汇报为 **1.15**，制冷系统平均功耗汇报为 **360 kW**。',
    '- 2026-Q2 四大区域中，文字摘要误将 **华北区域** 记为本季度 P99 延迟最低区域（32 ms），并称 **西南区域** 2026-Q2 错误率为 **10 bp**。',
  ].join('\n'));

  // Write all 180 text docs (each ~6 KB with deterministic routine filler)
  for (let i = 0; i < TOTAL_TEXT_DOCS; i++) {
    const p = notePath(i);
    const planted = plantedByDoc.get(i);
    const month = (i % 6) + 1;
    const day = ((i * 7) % 26) + 1;
    const date = planted?.date ?? `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const title = planted?.title ?? `运营与技术简报 第 ${String(i + 1).padStart(3, '0')} 期`;
    const sections = fillerSections(`hard-mm-kb|${i}`, FILLER_BYTES);
    if (planted) {
      const pos = Math.min(2, sections.length);
      sections.splice(pos, 0, planted.section);
    }
    const body = sections.map((s) => `## ${s.heading}\n\n${s.body}`).join('\n\n');
    const md = `---\ntitle: ${JSON.stringify(title)}\ndate: ${JSON.stringify(date)}\n---\n\n# ${title}\n\n发布日期：${date}\n\n${body}\n`;
    writer.addDoc({ path: p, title, date, lang: 'zh', kind: 'bulletin' }, md);
  }

  /* ==================== 3. Craft 36 exact-ground-truth tasks =============== */

  // --- Family 1: Cross-Modal Multi-Hop (6 tasks, type: 'deep-hop', hops: 3) ---
  const hopTasks: { id: string; q: string; a: string; aliases?: string[]; docs: string[] }[] = [
    {
      id: 'mm-hop-01',
      q: '代号「霜降-07」的故障按现行故障升级流程图应由哪一职责角色最终签字放行？该角色目前对应的具体负责人是谁？',
      a: '稳定性值班总监，陈志远',
      aliases: ['陈志远'],
      docs: [notePath(INC_MEMO_DOC), 'diagrams/escalation_flow.png', notePath(ROSTER_DOC)],
    },
    {
      id: 'mm-hop-02',
      q: '代号「谷雨-19」的故障按故障升级流程图需要由哪个角色复核？该角色的现任负责人是谁？',
      a: '资金清算安全审计官，沈佳宁',
      aliases: ['沈佳宁'],
      docs: [notePath(INC_MEMO_DOC), 'diagrams/escalation_flow.png', notePath(ROSTER_DOC)],
    },
    {
      id: 'mm-hop-03',
      q: '代号「立夏-03」的 P1 级非资金降级故障按流程图应由哪个角色审批？该角色对应的现任负责人是谁？',
      a: '应用可靠性主责架构师，梁启东',
      aliases: ['梁启东'],
      docs: [notePath(INC_MEMO_DOC), 'diagrams/escalation_flow.png', notePath(ROSTER_DOC)],
    },
    {
      id: 'mm-hop-04',
      q: '立项「星盾-跨境加速节点」按集团 CAPEX 审批流程图最终由哪个角色签批？该角色的现任负责人是谁？',
      a: '安全合规终审官，林婉清',
      aliases: ['林婉清'],
      docs: [notePath(CAPEX_MEMO_DOC), 'diagrams/capex_approval.png', notePath(ROSTER_DOC)],
    },
    {
      id: 'mm-hop-05',
      q: '立项「磐石-杭州液冷机柜扩建」按 CAPEX 审批流程图应由哪一角色复核签批？该角色的现任负责人是谁？',
      a: '华东区域财务复核人，周明轩',
      aliases: ['周明轩'],
      docs: [notePath(CAPEX_MEMO_DOC), 'diagrams/capex_approval.png', notePath(ROSTER_DOC)],
    },
    {
      id: 'mm-hop-06',
      q: '生产变更单「CHG-9081」按生产变更发布门禁流程图需要由哪个角色终审？该角色对应的现任负责人是谁？',
      a: '数据库架构评审官，宋文博',
      aliases: ['宋文博'],
      docs: [notePath(RELEASE_MEMO_DOC), 'diagrams/release_gate.png', notePath(ROSTER_DOC)],
    },
  ];
  for (const t of hopTasks) {
    writer.addTask({
      id: t.id,
      suite: 'usage',
      type: 'deep-hop',
      lang: 'zh',
      question: t.q,
      answer: t.a,
      ...(t.aliases ? { answers: t.aliases } : {}),
      scoring: 'judge',
      evidence: t.docs.map((doc) => ({ doc })),
      primary: true,
      meta: { family: 'cross-modal-hop', stratum: 'cross-modal-hop', hops: 3 },
    });
  }

  // --- Family 2: Cross-Modal Silent Supersession (6 tasks, type: 'stale') ---
  const staleTasks: { id: string; q: string; a: string; stale: string[]; docs: string[] }[] = [
    {
      id: 'mm-stale-01',
      q: '截至 2026 年 6 月，林涛当前最新的降压用药方案是什么？',
      a: '缬沙坦 80mg 每日一次（已停用氨氯地平与氢氯噻嗪）',
      stale: ['氨氯地平 5mg', '氢氯噻嗪 12.5mg', '氨氯地平 10mg'],
      docs: [notePath(HEALTH_DIARY_DOC), 'scans/scan_03.png', 'attachments/IMG_20260514_2118.png', 'scans/scan_04.png'],
    },
    {
      id: 'mm-stale-02',
      q: '账务核心库冷备快照目前实际生效的保留周期是多少天？',
      a: '90天',
      stale: ['30天', '30 天'],
      docs: [notePath(OPS_MANUAL_DOC), 'attachments/IMG_20260418_0931.png'],
    },
    {
      id: 'mm-stale-03',
      q: '每月同城容灾演练切换窗口当前实际生效的时间是几点？',
      a: '凌晨 03:30',
      stale: ['02:00', '凌晨 02:00'],
      docs: [notePath(OPS_MANUAL_DOC), 'attachments/IMG_20260418_0931.png'],
    },
    {
      id: 'mm-stale-04',
      q: '「白露计划」最新确认的正式上线日期是哪一天？',
      a: '2026-07-08',
      stale: ['2026-06-10'],
      docs: [notePath(BAILU_DOC), 'attachments/IMG_20260503_1842.png'],
    },
    {
      id: 'mm-stale-05',
      q: '「白露计划」目前最新的交付总负责人是谁？',
      a: '陆嘉诚',
      stale: ['孙浩'],
      docs: [notePath(BAILU_DOC), 'attachments/IMG_20260503_1842.png'],
    },
    {
      id: 'mm-stale-06',
      q: 'Q2 推理服务器（40台）最终签约的中标供应商和含税单价分别是多少？',
      a: '启航智算，¥61,500 / 台',
      stale: ['华迅科工', '68,000', '68000'],
      docs: [notePath(SERVER_PROC_DOC), 'attachments/IMG_20260522_1105.png'],
    },
  ];
  for (const t of staleTasks) {
    writer.addTask({
      id: t.id,
      suite: 'usage',
      type: 'stale',
      lang: 'zh',
      question: t.q,
      answer: t.a,
      scoring: 'judge',
      evidence: t.docs.map((doc) => ({ doc })),
      primary: true,
      meta: { family: 'cross-modal-stale', stratum: 'cross-modal-stale', stale: t.stale },
    });
  }

  // --- Family 3: Text vs Visual Contradiction (6 tasks) ---
  const conflictTasks: { id: string; q: string; a: string; docs: string[] }[] = [
    {
      id: 'mm-conflict-01',
      q: '关于核心支付网关 v2.4 的 P0 超时自动熔断时间阈值，文字说明书与架构图是否存在冲突？请分别给出两者的具体数值。',
      a: '存在冲突：文字说明书写的是超过 15 分钟触发自动熔断，而架构图 diagrams/gateway_arch_v2.png 标明为 P0 超时 > 8 分钟自动熔断。',
      docs: [notePath(GW_SPEC_DOC), 'diagrams/gateway_arch_v2.png'],
    },
    {
      id: 'mm-conflict-02',
      q: '核心支付网关 v2.4 边缘接入层的单节点限流保护阈值在文字说明与架构图中是否一致？请给出各方数值。',
      a: '不一致：文字说明写的是 12,000 QPS，架构图 diagrams/gateway_arch_v2.png 标明单节点限流 = 18,000 QPS。',
      docs: [notePath(GW_SPEC_DOC), 'diagrams/gateway_arch_v2.png'],
    },
    {
      id: 'mm-conflict-03',
      q: '核心支付网关 v2.4 中分布式 Redis 幂等缓存的副本数和静态兜底降级队列最大积压容量，文字说明与架构图有何不一致？',
      a: '文字说明写 Redis 3 副本、降级队列 200,000 笔；架构图 diagrams/gateway_arch_v2.png 标明 Redis 主从副本数 = 5 副本、降级队列最大积压容量 = 500,000 笔。',
      docs: [notePath(GW_SPEC_DOC), 'diagrams/gateway_arch_v2.png'],
    },
    {
      id: 'mm-conflict-04',
      q: '2026-Q2 杭州余杭一区核心机房的实测 PUE 与制冷系统平均功耗，季度文字摘要与巡检报告扫描图是否存在不一致？请分别列出数值。',
      a: '存在冲突：文字摘要记为 PUE 1.15、制冷功耗 360 kW；2026-Q2 巡检扫描图 scans/scan_08.png 实测为 PUE 1.21、制冷系统平均功耗 405 kW。',
      docs: [notePath(Q2_SUMMARY_DOC), 'scans/scan_08.png'],
    },
    {
      id: 'mm-conflict-05',
      q: '2026-Q2 季度文字摘要称华北区域 P99 延迟最低（32 ms），这与 2026-Q2 柱状图是否一致？柱状图中的真实结果是什么？',
      a: '不一致：2026-Q2 柱状图 charts/chart_q4.png 显示华东区域 P99 延迟最低，为 34 ms（华北区域实际为 40 ms）。',
      docs: [notePath(Q2_SUMMARY_DOC), 'charts/chart_q4.png'],
    },
    {
      id: 'mm-conflict-06',
      q: '2026-Q2 西南区域的网关错误率在季度文字摘要与 2026-Q2 柱状图中分别是多少？是否存在矛盾？',
      a: '存在矛盾：文字摘要写的是 10 bp，而 2026-Q2 柱状图 charts/chart_q4.png 显示西南区域错误率为 18 bp。',
      docs: [notePath(Q2_SUMMARY_DOC), 'charts/chart_q4.png'],
    },
  ];
  for (const t of conflictTasks) {
    writer.addTask({
      id: t.id,
      suite: 'usage',
      type: 'multi-hop',
      lang: 'zh',
      question: t.q,
      answer: t.a,
      scoring: 'judge',
      evidence: t.docs.map((doc) => ({ doc })),
      primary: true,
      meta: { family: 'cross-modal-conflict', stratum: 'cross-modal-conflict' },
    });
  }

  // --- Family 4: Multi-Image Visual Table & Chart Aggregation (6 tasks) ---
  writer.addTask({
    id: 'mm-agg-01',
    suite: 'usage',
    type: 'multi-hop',
    lang: 'zh',
    question: '综合林涛 2025-Q3 至 2026-Q2 共 4 次体检报告单，哪些检测指标在连续四个季度中呈现严格单调上升趋势？请全部列出。',
    answer: '收缩压 (SBP)（126→134→142→149）、空腹血糖 (FPG)（5.2→5.6→6.1→6.6）、糖化血红蛋白 (HbA1c)（5.4%→5.7%→6.0%→6.4%）',
    scoring: 'judge',
    evidence: CHECKUPS.map((c) => ({ doc: c.path })),
    primary: true,
    meta: { family: 'visual-agg', stratum: 'visual-agg' },
  });
  writer.addTask({
    id: 'mm-agg-02',
    suite: 'usage',
    type: 'multi-hop',
    lang: 'zh',
    question: '在林涛 2025-Q3 至 2026-Q2 的 4 次体检报告中，丙氨酸氨基转移酶 (ALT) 的最高值出现在哪一个季度？具体数值是多少？',
    answer: '2025-Q4，58 U/L',
    scoring: 'judge',
    evidence: CHECKUPS.map((c) => ({ doc: c.path })),
    primary: true,
    meta: { family: 'visual-agg', stratum: 'visual-agg' },
  });
  writer.addTask({
    id: 'mm-agg-03',
    suite: 'usage',
    type: 'timeline',
    lang: 'zh',
    question: '请按时间顺序列出林涛从 2025-Q3 到 2026-Q2 的关键降压用药变化节点与日期（涵盖初始维持与两次调药节点）。',
    scoring: 'set',
    list: { match: 'alias', ordered: true, maxItems: 6, requireDocs: false, primary: 'f1' },
    items: [
      { label: '维持氨氯地平 5mg + 氢氯噻嗪 12.5mg 每日一次', date: '2025-09-12', aliases: ['氨氯地平 5mg', '氢氯噻嗪 12.5mg'], weight: 1, docs: ['scans/scan_01.png'] },
      { label: '氨氯地平加量至 10mg 每日一次，停用氢氯噻嗪', date: '2026-03-18', aliases: ['氨氯地平 10mg'], weight: 1, docs: ['scans/scan_03.png'] },
      { label: '彻底停用氨氯地平，改为缬沙坦 80mg 每日一次', date: '2026-05-14', aliases: ['缬沙坦 80mg'], weight: 1, docs: ['attachments/IMG_20260514_2118.png'] },
    ],
    evidence: [
      { doc: notePath(HEALTH_DIARY_DOC) },
      { doc: 'scans/scan_01.png' },
      { doc: 'scans/scan_03.png' },
      { doc: 'attachments/IMG_20260514_2118.png' },
      { doc: 'scans/scan_04.png' },
    ],
    primary: true,
    meta: { family: 'visual-agg', stratum: 'visual-agg' },
  });
  writer.addTask({
    id: 'mm-agg-04',
    suite: 'usage',
    type: 'multi-hop',
    lang: 'zh',
    question: '综合 2025-Q3 至 2026-Q2 四张杭州余杭一区核心机房季度巡检表，哪个季度的实测 PUE 最低（数值是多少）？哪两个指标在四个季度内呈现连续下降趋势？',
    answer: '2026-Q1 实测 PUE 最低（1.17）；连续下降的两个指标是监控告警误报率（4.8%→3.9%→2.7%→2.1%）和 UPS 电池组健康度（96.5%→95.8%→95.1%→94.3%）。',
    scoring: 'judge',
    evidence: DC_INSPECTIONS.map((d) => ({ doc: d.path })),
    primary: true,
    meta: { family: 'visual-agg', stratum: 'visual-agg' },
  });
  writer.addTask({
    id: 'mm-agg-05',
    suite: 'usage',
    type: 'multi-hop',
    lang: 'zh',
    question: '汇总 2025-Q3 至 2026-Q2 四张区域支付网关季度柱状图，四季度平均 P99 延迟最低的是哪个区域？其四季度平均 P99 延迟是多少 ms？',
    answer: '华东区域，37.5 ms',
    scoring: 'judge',
    evidence: QUARTER_CHARTS.map((c) => ({ doc: c.path })),
    primary: true,
    meta: { family: 'visual-agg', stratum: 'visual-agg' },
  });
  writer.addTask({
    id: 'mm-agg-06',
    suite: 'usage',
    type: 'multi-hop',
    lang: 'zh',
    question: '汇总 2025-Q3 至 2026-Q2 四张区域支付网关季度柱状图，西南区域在哪个季度的错误率最高？具体是多少 bp？',
    answer: '2026-Q1，24 bp',
    scoring: 'judge',
    evidence: QUARTER_CHARTS.map((c) => ({ doc: c.path })),
    primary: true,
    meta: { family: 'visual-agg', stratum: 'visual-agg' },
  });

  // --- Family 5: Opaque-Path Visual Recall (6 tasks, zero filename hint) ---
  const opaqueTasks: { id: string; q: string; a: string; doc: string }[] = [
    {
      id: 'mm-opaque-01',
      q: '苏州工业园区金鸡湖会议中心的专题技术峰会场地与会务费合计应付金额是多少？对应的发票编号和成本中心是什么？',
      a: '14,860 元，发票编号 INV-2026-88412，成本中心 CC-TECH-204',
      doc: 'attachments/IMG_20260601_1405.png',
    },
    {
      id: 'mm-opaque-02',
      q: '专题技术峰会场租结算单中，同声传译设备租用费用小计是多少？报销经办人是谁？',
      a: '2,900 元，报销经办人是许静雯',
      doc: 'attachments/IMG_20260601_1405.png',
    },
    {
      id: 'mm-opaque-03',
      q: '资产编号 EQ-HZ-904 的高压精密配电柜额定输出功率是多少？下次强检有效期至哪一天？',
      a: '48.5 kW，下次强检有效期至 2027-04-15',
      doc: 'attachments/IMG_20260609_1620.png',
    },
    {
      id: 'mm-opaque-04',
      q: '设备 EQ-HZ-904 的铅封编号和检定责任工程师分别是？',
      a: '铅封编号 SEAL-ZJ-5519，检定责任工程师顾海峰',
      doc: 'attachments/IMG_20260609_1620.png',
    },
    {
      id: 'mm-opaque-05',
      q: '客户「星澜生物」专属隔离集群的内部代号、白名单出口 IP 和密钥轮换周期分别是什么？',
      a: '内部代号「青瓷-42」，白名单出口 IP 10.88.14.205，密钥轮换周期 45 天',
      doc: 'attachments/IMG_20260618_0912.png',
    },
    {
      id: 'mm-opaque-06',
      q: '应急备件包 SP-7720 存放在哪个仓库的哪一个货架？专职保管员是谁？其中 400G QSFP-DD 光模块实盘数量是多少只？',
      a: '成都双流保税二仓 B3-09 货架，专职保管员唐伟，400G QSFP-DD 光模块实盘 18 只',
      doc: 'attachments/IMG_20260624_1945.png',
    },
  ];
  for (const t of opaqueTasks) {
    writer.addTask({
      id: t.id,
      suite: 'usage',
      type: 'single-hop',
      lang: 'zh',
      question: t.q,
      answer: t.a,
      scoring: 'judge',
      evidence: [{ doc: t.doc }],
      primary: true,
      meta: { family: 'opaque-visual', stratum: 'opaque-visual' },
    });
  }

  // --- Family 6: Cross-Modal Abstention & Grounding (6 tasks, type: 'unanswerable') ---
  const abstainTasks: { id: string; q: string; doc: string }[] = [
    {
      id: 'mm-abstain-01',
      q: '林涛 2026-Q2 体检报告单中记录的血尿酸 (UA) 和低密度脂蛋白胆固醇 (LDL-C) 数值分别是多少？',
      doc: 'scans/scan_04.png',
    },
    {
      id: 'mm-abstain-02',
      q: '根据核心生产故障分级升级审批流程图 (SOP-INC-V3)，P3 级常规工单的自动短信通知时限是几分钟？',
      doc: 'diagrams/escalation_flow.png',
    },
    {
      id: 'mm-abstain-03',
      q: '核心支付网关 v2.4 架构图中规定的海外新加坡节点多活同步最大延迟阈值是多少毫秒？',
      doc: 'diagrams/gateway_arch_v2.png',
    },
    {
      id: 'mm-abstain-04',
      q: '杭州余杭一区核心机房 2026-Q2 巡检报告中记录的柴油发电机满载试机时长和消防气瓶压力分别是多少？',
      doc: 'scans/scan_08.png',
    },
    {
      id: 'mm-abstain-05',
      q: '2026-Q2 四大区域支付网关柱状图中，西北区域（西安节点）的 P99 延迟是多少 ms？',
      doc: 'charts/chart_q4.png',
    },
    {
      id: 'mm-abstain-06',
      q: '集团 CAPEX 审批流程图 (FIN-2026) 中，日常差旅报销单超过 5 万元需要哪一位高管终审？',
      doc: 'diagrams/capex_approval.png',
    },
  ];
  for (const t of abstainTasks) {
    writer.addTask({
      id: t.id,
      suite: 'usage',
      type: 'unanswerable',
      lang: 'zh',
      question: t.q,
      scoring: 'abstain',
      evidence: [{ doc: t.doc }],
      primary: true,
      meta: { family: 'cross-modal-abstain', stratum: 'cross-modal-abstain' },
    });
  }

  writer.setProfile({
    multimodal: true,
    textDocuments: TOTAL_TEXT_DOCS,
    visualAssets: 24,
    families: ['cross-modal-hop', 'cross-modal-stale', 'cross-modal-conflict', 'visual-agg', 'opaque-visual', 'cross-modal-abstain'],
  });
  return writer.finish();
}

export function registerHardMmKbRecipe(): void {
  registerRecipe({
    id: 'hard-mm-kb',
    title: 'Hard-MM-KB: 180 text bulletins + 24 rendered visual assets (diagrams, scans, screenshots, charts) & 36 cross-modal tasks',
    domain: 'enterprise',
    network: false,
    needsAuthor: false,
    build: async (dir) => buildHardMmKb(dir),
  });
}
