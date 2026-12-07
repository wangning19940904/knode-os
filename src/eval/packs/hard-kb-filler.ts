import crypto from 'node:crypto';

/**
 * The haystack of the Hard-KB pack (hard-kb.ts): every document is one issue of
 * a group bulletin, a dozen kilobytes of routine sections, and a planted fact is
 * one section among them. The sections are written from templates by a seeded
 * generator, so a build is the same bytes every time.
 *
 * Three rules keep the gold intact:
 *  - a named thing a question is about is only ever mentioned neutrally here
 *    (a reconciliation, a visit), never with the attribute a question asks for;
 *  - a number a decoy thing carries over time (a unit's revenue, a product's
 *    ARR) is fixed per thing and period (`stable`), so the haystack does not
 *    contradict itself;
 *  - the words a question shares with its answer are common here, so no single
 *    word of a question finds its document (tests/hard-kb-pack.test.ts checks).
 */

export type Rng = () => number;

/** A deterministic generator (mulberry32) seeded from a string. */
export function rngOf(seed: string): Rng {
  let a = crypto.createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
export const int = (r: Rng, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
export const dec = (r: Rng, lo: number, hi: number, digits = 1): string => (lo + r() * (hi - lo)).toFixed(digits);

export function sample<T>(r: Rng, xs: readonly T[], n: number): T[] {
  const pool = [...xs];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(n, pool.length));
}

/** A number fixed per key: the same decoy thing never reports two values for one period. */
export function stable(key: string, lo: number, hi: number, digits = 1): string {
  return dec(rngOf(`stable|${key}`), lo, hi, digits);
}

export interface Section {
  heading: string;
  body: string;
}

/** Internal systems: the two a question asks about, among others. */
const SYSTEMS = ['CoreGateway', 'PayBus', 'LogRiver 日志总线', 'OStore 对象存储', 'Kairos 调度器', 'Beacon 监控平台', 'TraceHub 链路追踪', 'ConfigMesh 配置中心'];

/** Partners and named things, mentioned only in passing (a question's chain runs through some of them). */
const PARTNERS = [
  'Atlas Robotics', 'Helios Foundry', '苍穹无人机', '昆仑电驱', '赣州稀土精炼厂', '北极星生物', '柏林临床中心', '莱茵冷链物流',
  '银杏证券', '晨曦新能源', '瀚海电解液', '宏远精密', '捷运国际', 'OptoCore', '星辰智算（StarCompute）', '星辰量子（StarQuantum）',
  '恒泰电子', 'Nordwind Components', '启航物流', '澜沧精工', 'Kestrel Systems', '明川数据',
];

const COMPONENTS = ['电源模组', '光模块', '高速连接器', '液冷快接头', '存储背板', '风扇墙', 'PCB 基板', 'DDR5 内存条', '冷板组件', '机柜 PDU'];
const DEPARTMENTS = ['平台工程部', '采购与供应链部', '财务共享中心', '销售运营部', '客户成功部', '硬件工程部', '信息安全部', '法务合规部', '人力资源部', '基建与能源部', '数据智能部', 'Vertex AI 实验室'];
const UNITS = ['智能终端事业部', '工业互联事业部', '云服务事业部', '车载电子事业部', '能源数字化事业部', '医疗影像事业部', '海外业务事业部', '政企方案事业部'];
const DECOY_PRODUCTS = ['DataLake One', 'EdgeFleet', '灵犀客服云', 'Stratus 备份', 'PulseBI', '织云网关'];
const SOLD_PRODUCTS = ['NovaCloud', '新星云（对外品牌 NovaCloud）', 'OrbitSaaS 企业版', '轨道云企业版（对外品牌 OrbitSaaS 企业版）', 'CloudBridge Pro', 'CloudBridge Lite', 'Titan-X 加速卡', ...DECOY_PRODUCTS];
const DECOY_HARDWARE = ['Vega 推理卡', 'Atlas-M 交换板', 'Lyra 光模块', 'Orion 存储节点', 'Cetus 液冷机柜'];
const DECOY_INFRA = ['Borealis 风冷改造', 'Solaris 液冷一期', 'Zephyr 余热回收', 'Cobalt 机房扩容', 'Tundra 备电升级'];
const PROJECTS = [
  '蓝鲸集群（英文工程代号 Project Meridian）', 'Project Meridian（中文名蓝鲸集群）', '极光存储（英文工程代号 Project Aurora）', 'Project Aurora（中文名极光存储）',
  '青鸾调度（Project Kite）', '磐石网络（Project Bedrock）', '玄武编译器', '灵雀标注平台', 'V3 推理引擎维护线', '星图检索',
];
const COMPANIES = [
  '英伟达（台湾地区研报多称辉达，美股代码 NVDA）', '辉达（即英伟达 NVIDIA，代码 NVDA）', '台积电（TSMC，台股代码 2330）', '阿斯麦（ASML，又称艾司摩尔）',
  '艾司摩尔（即阿斯麦 ASML）', '超微半导体（AMD）', '博通（Broadcom）', '美光（Micron）', 'SK 海力士', '应用材料（AMAT）', '安费诺（Amphenol）',
];
const SITES = ['Hsinchu Park A', 'Hsinchu Park B', '苏州工业园', '东莞松山湖园区', '天津滨海园区', '成都高新西区', '武汉光谷园区', '厦门海沧园区'];
const AUDIT_REGIONS = ['华东', '华南', '华北', '华中'];
const TRAININGS = ['信息安全意识', '数据本地化与跨境传输合规', '勒索攻击防范与应急处置', '专利挖掘与侵权风险识别', '供应商资金链风险识别', '反商业贿赂', '消防与机房安全', '核心技术带头人梯队建设'];
const NAMING = [
  '英伟达：台湾地区及部分研究纪要称“辉达”，美股代码 NVDA，全称 NVIDIA Corporation',
  '台积电：英文简称 TSMC，台股代码 2330',
  '阿斯麦：英文简称 ASML，又称艾司摩尔',
  '超微半导体：英文简称 AMD',
  '蓝鲸集群：英文工程代号 Project Meridian',
  '极光存储：英文工程代号 Project Aurora',
  '核心 API 网关：系统标识 CoreGateway',
  '核心支付总线：系统标识 PayBus',
  '新星云：对外品牌 NovaCloud',
  '轨道云企业版：对外品牌 OrbitSaaS 企业版',
  '顶点实验室：对外名称 Vertex AI 实验室',
];

interface Kind {
  heading: string;
  intro: readonly string[];
  bullets: readonly ((r: Rng) => string)[];
  closing: readonly string[];
  /** A block every section of this kind carries, after its bullets. */
  block?: (r: Rng) => string;
  /** How many bullets a section takes (default 5). */
  take?: number;
}

function unitTable(r: Rng): string {
  const unit = pick(r, UNITS);
  const row = (label: string, lo: number, hi: number, digits: number, suffix: string, unitName: string) =>
    `| ${label} | ${['2024Q4', '2025Q2', '2025Q3'].map((period) => `${stable(`${unit}|${label}|${period}`, lo, hi, digits)}${suffix}`).join(' | ')} | ${unitName} |`;
  return [
    `${unit}经营对照（事业部口径，不含区域子公司数据）：`,
    '',
    '| 指标 | 2024年Q4 | 2025年Q2 | 2025年Q3 | 单位 |',
    '| --- | --- | --- | --- | --- |',
    row('营业收入', 80, 420, 1, '', '百万元'),
    row('毛利率', 17, 42, 1, '%', '%'),
    row('研发投入', 4, 32, 1, '', '百万元'),
    row('期末员工人数', 180, 720, 0, '', '人'),
  ].join('\n');
}

const KINDS: readonly Kind[] = [
  {
    heading: '平台运行与巡检',
    intro: [
      '本期平台稳定性小组完成例行巡检，覆盖网关、存储、调度与监控链路，整体运行平稳。',
      '运维值班组按计划完成周期巡检，各核心组件指标处于正常区间，未发现需要升级处理的问题。',
      '本期巡检结论为正常，以下为各系统摘要，供各事业部对照自查。',
    ],
    bullets: [
      (r) => `${pick(r, SYSTEMS)} 本期可用性 ${dec(r, 99.9, 99.99, 2)}%，P0 故障 0 起，P1 故障 ${int(r, 0, 3)} 起，故障响应均在规定时限内完成。`,
      (r) => `${pick(r, SYSTEMS)} 的 P0 故障响应时长中位数为 ${int(r, 3, 6)} 分钟，单租户默认并发配额使用率峰值 ${int(r, 41, 78)}%，未触发限流。`,
      (r) => `审计日志冷归档任务完成 ${int(r, 12, 60)} 批，校验通过率 ${dec(r, 99.2, 100, 1)}%；各项限流、保留周期与备份策略按现行架构委员会最新决议执行。`,
      (r) => `生产库只读副本延迟峰值 ${int(r, 18, 240)} 毫秒，主备切换演练 ${int(r, 1, 4)} 次，结果均达标，未造成业务中断。`,
      (r) => `主密钥轮换任务按既定周期执行，本期无超期告警；证书到期预警 ${int(r, 0, 9)} 条，已全部续签。`,
      (r) => `容量水位：计算 ${int(r, 48, 81)}%、存储 ${int(r, 52, 79)}%、带宽 ${int(r, 33, 68)}%，均低于扩容阈值。`,
      (r) => `天枢数据库等分布式集群完成例行参数核对 ${int(r, 2, 9)} 项，慢查询数量较上期下降 ${int(r, 3, 28)}%。`,
    ],
    closing: ['下期安排：继续跟踪容量水位，并复核告警分级规则。', '下期安排：组织一次跨团队故障复盘演练，范围另行通知。', '下期安排：完成监控面板迁移，旧面板保留只读两周。'],
  },
  {
    heading: '供应链与采购',
    intro: [
      '采购与供应链部通报本期交付与对账情况，整体节奏正常。',
      '本期供应链例会确认各品类交期与库存水位，未出现断供风险。',
      '以下为本期供应链跟踪摘要，涉及价格与窗口的事项以单独备忘录为准。',
    ],
    bullets: [
      (r) => `${pick(r, COMPONENTS)}交期 ${int(r, 4, 18)} 周，较上期${pick(r, ['持平', '缩短 1 周', '延长 1 周'])}，库存可用天数 ${int(r, 21, 75)} 天。`,
      (r) => `与${sample(r, PARTNERS, 3).join('、')}的月度对账已完成，差异 ${int(r, 0, 6)} 笔，金额合计 ${dec(r, 0.5, 38, 1)} 万元，均已核销。`,
      (r) => `${sample(r, PARTNERS, 2).join('、')}例行回访完成，联系人与结算信息无变更，框架协议商务条款沿用上一周期。`,
      (r) => `本期新增合格供应商 ${int(r, 0, 4)} 家，淘汰 ${int(r, 0, 2)} 家，供应商准入评审平均周期 ${int(r, 9, 24)} 个工作日。`,
      () => '加速卡与整机节点到货节奏正常，NVDA、AMD 相关批次按既定清关计划推进，本期不涉及配额或单价调整。',
      () => '晶圆与先进封装方面，TSMC、ASML 相关排期沿用前期确认结果，本期不涉及报价、定金或安装窗口变更。',
      (r) => `${pick(r, COMPONENTS)}完成第二供应商认证 ${int(r, 1, 3)} 项，预付款账期统一按 ${pick(r, ['30', '45', '60'])} 天执行。`,
    ],
    closing: ['下期安排：复核长交期物料的安全库存参数。', '下期安排：推进年度框架协议续签的法务会签。', '下期安排：对账差异清单归档，并抽查两家供应商的交付记录。'],
  },
  {
    heading: '人力与培训',
    intro: ['人力资源部通报本期编制与培训情况。', '本期人力数据与培训执行情况如下，供各部门负责人核对。', '以下为本期组织与人才发展摘要。'],
    bullets: [
      (r) => `${pick(r, DEPARTMENTS)}本期入职 ${int(r, 0, 9)} 人、离职 ${int(r, 0, 4)} 人，关键岗位到岗率 ${int(r, 86, 99)}%。`,
      (r) => `完成“${pick(r, TRAININGS)}”培训 ${int(r, 1, 4)} 场，参训 ${int(r, 40, 380)} 人次，考核通过率 ${int(r, 88, 100)}%。`,
      (r) => `完成“${pick(r, TRAININGS)}”专题分享 1 场，由${pick(r, DEPARTMENTS)}主讲，课件已归档。`,
      (r) => `校招与社招渠道简历转化率 ${dec(r, 2.1, 8.4, 1)}%，重点岗位平均招聘周期 ${int(r, 28, 71)} 天。`,
      (r) => `${pick(r, DEPARTMENTS)}完成季度绩效沟通 ${int(r, 20, 160)} 人，申诉 ${int(r, 0, 2)} 件，已按流程答复。`,
      (r) => {
        const d = pick(r, ['平台工程部', '硬件工程部', '数据智能部', '信息安全部']);
        return `${d}期末在编全职研发人数为 ${stable(`${d}|rd-headcount`, 60, 320, 0)} 人，编制与薪酬实发口径一致，离职与转岗的工作交接均已完成。`;
      },
      (r) => `内部转岗申请 ${int(r, 2, 14)} 件，通过 ${int(r, 1, 9)} 件，平均审批时长 ${int(r, 4, 11)} 个工作日。`,
    ],
    closing: ['下期安排：启动下一批管理者训练营报名。', '下期安排：更新岗位说明书模板，并同步各部门接口人。', '下期安排：复盘新员工试用期转正数据。'],
  },
  {
    heading: '经营与财务',
    intro: ['财务共享中心通报本期预算执行与例行核对情况。', '本期经营分析例会确认以下数据，口径与上期一致。', '以下为本期经营与财务摘要，历史对照表仅列示已结账期间。'],
    bullets: [
      (r) => `${pick(r, UNITS)}预算执行率 ${int(r, 82, 104)}%，费用偏差主要来自${pick(r, ['差旅节约', '云资源预留实例摊销', '外包人力结算延后', '市场活动前置'])}。`,
      (r) => `集团应收账款周转天数 ${int(r, 52, 76)} 天，经营性现金流保持净流入，银行授信额度使用率 ${int(r, 31, 64)}%，短期偿债指标处于安全区间。`,
      (r) => `本期完成 ${int(r, 3, 12)} 家区域子公司的往来款核对（${pick(r, ['华东', '华南', '华北', '华中', '西南', '西北', '东北'])}大区），未发现需要调整的事项，季度经营数据以各子公司正式报送为准。`,
      (r) => `费用报销平均处理时长 ${dec(r, 1.4, 4.8, 1)} 个工作日，退单率 ${dec(r, 1.2, 6.5, 1)}%。`,
      (r) => `${pick(r, UNITS)}完成成本中心梳理，合并冗余科目 ${int(r, 2, 15)} 个。`,
    ],
    take: 3,
    block: unitTable,
    closing: ['下期安排：启动下半年滚动预测。', '下期安排：复核 2025年上半年跨主体内部交易抵销分录。', '下期安排：发布新版费用标准问答。'],
  },
  {
    heading: '合规与审计',
    intro: ['法务合规部通报本期例行合规检查情况。', '本期内控与合规工作按年度计划推进，摘要如下。', '以下为本期合规与审计摘要，正式审计报告另行印发。'],
    bullets: [
      (r) => `${pick(r, AUDIT_REGIONS)}区例行合规抽查完成 ${int(r, 6, 22)} 项，发现低风险提示 ${int(r, 0, 4)} 项，已下发整改通知。`,
      (r) => `数据出境与本地化存储自查：${int(r, 3, 17)} 个系统完成台账更新，未发现原始数据违规回传。`,
      (r) => `内控测试样本 ${int(r, 40, 260)} 笔，例外事项 ${int(r, 0, 5)} 笔，均已取得补充说明。`,
      (r) => `合规热线本期受理咨询 ${int(r, 4, 31)} 件，举报 ${int(r, 0, 2)} 件，均在时限内答复。`,
      (r) => `第三方尽职调查完成 ${int(r, 2, 11)} 家，高风险结论 0 家，中风险 ${int(r, 0, 2)} 家已要求补充材料。`,
      (r) => `监管报送 ${int(r, 3, 14)} 项全部按期完成，无退回补正。`,
    ],
    closing: ['下期安排：更新合规义务清单并组织宣贯。', '下期安排：对整改项进行回头看。', '下期安排：筹备下一轮内控自评。'],
  },
  {
    heading: '行业与市场观察',
    intro: ['战略研究组摘录本期行业动态，仅供内部参考。', '以下为本期行业与市场观察，信息来自公开渠道。', '本期行业观察聚焦算力基础设施与上游供应链。'],
    bullets: [
      (r) => `${pick(r, COMPANIES)}的公开信息显示其资本开支指引${pick(r, ['上调', '持平', '小幅下调'])}，对我方${pick(r, ['训练集群', '推理服务', '存储', '网络设备'])}业务影响${pick(r, ['有限', '中性', '偏正面'])}。`,
      (r) => `${pick(r, COMPANIES)}与${pick(r, COMPANIES)}在先进封装产能上的协同仍是市场关注点，我方将持续跟踪。`,
      (r) => `全球算力基础设施投资同比增速约 ${int(r, 14, 46)}%，云服务价格整体${pick(r, ['稳定', '小幅下行', '结构性上行'])}。`,
      (r) => `稀土、锂盐（含电池级碳酸锂）等上游原料价格本期波动 ${dec(r, 0.4, 6.8, 1)}%，冶炼分离配额与察尔汗盐湖二期、察尔汗盐湖三期等提锂产线的检修信息以主管部门及企业公告为准。`,
      (r) => `同业动态：${pick(r, ['某头部云厂商', '一家欧洲代工企业', '某北美存储厂商', '一家日本材料企业'])}发布新一代${pick(r, ['液冷机柜', '光互连方案', '检查点存储引擎', '车规驱动芯片'])}，暂不改变我方选型。`,
      (r) => `一级市场方面，算力租赁与存储赛道本期披露新一轮融资 ${int(r, 1, 9)} 起，各公司营业收入与融资金额以其正式披露为准。`,
      (r) => `冷链与跨境物流运价指数环比${pick(r, ['上涨', '下降'])} ${dec(r, 0.3, 4.9, 1)}%，承运商理赔与温控事故情况另见专项通告。`,
    ],
    closing: ['以上信息不构成经营决策依据。', '后续将按月更新重点公司跟踪表。', '如需专题研究，请向战略研究组提交需求。'],
  },
  {
    heading: '项目与里程碑',
    intro: ['项目管理办公室通报本期重点项目进展。', '本期里程碑评审覆盖以下项目，状态均已在看板同步。', '以下为本期项目与里程碑摘要。'],
    bullets: [
      (r) => `${pick(r, PROJECTS)}本期完成${pick(r, ['联调', '压测脚本评审', '灰度方案评审', '容量评估', '文档归档'])}，进度${pick(r, ['按计划推进', '提前 3 天', '因测试资源排期延期一周', '因依赖方接口变更延期两周'])}。`,
      (r) => `${pick(r, PROJECTS)}的风险登记册更新 ${int(r, 1, 6)} 项，无高风险项，功率、带宽等验收指标以专项签核报告为准。`,
      (r) => `跨团队依赖 ${int(r, 3, 19)} 项，其中 ${int(r, 0, 3)} 项需要协调资源，已指定责任人。`,
      (r) => `需求评审通过 ${int(r, 5, 34)} 条，退回 ${int(r, 0, 6)} 条，研发项目发布时间如有调整将另行评审。`,
      (r) => `${pick(r, PROJECTS)}完成阶段复盘，沉淀改进项 ${int(r, 2, 9)} 条。`,
      (r) => `测试环境资源利用率 ${int(r, 44, 87)}%，排队等待时长中位数 ${int(r, 6, 55)} 分钟。`,
    ],
    closing: ['下期安排：召开季度项目组合评审。', '下期安排：更新里程碑基线并冻结变更窗口。', '下期安排：对延期项逐项复核资源承诺。'],
  },
  {
    heading: '安全运营',
    intro: ['信息安全部通报本期安全运营情况。', '本期安全态势总体平稳，摘要如下。', '以下为安全响应中心本期例行通报。'],
    bullets: [
      (r) => `本期拦截钓鱼邮件 ${int(r, 120, 2400)} 封，高危漏洞修复 ${int(r, 0, 7)} 个，平均修复时长 ${int(r, 6, 46)} 小时。`,
      (r) => `完成勒索攻击应急演练 1 次，备份恢复验证耗时 ${int(r, 18, 95)} 分钟，结果达标。`,
      () => '外部接口证书巡检：EDI、支付与物流接口均已启用双向认证，外部合作方的安全事件以专项复盘为准。',
      () => '硬件加密模块（含墨影安全芯片 HSM-900、HSM-800 等卡件）固件版本核对完成，是否需要升级以厂商安全公告为准。',
      (r) => `终端合规率 ${dec(r, 96.1, 99.9, 1)}%，违规外联 ${int(r, 0, 5)} 起，已完成处置。`,
      (r) => `安全评审覆盖上线变更 ${int(r, 14, 88)} 项，退回 ${int(r, 0, 4)} 项。`,
    ],
    closing: ['下期安排：开展一次红蓝对抗演练。', '下期安排：复核特权账号清单。', '下期安排：更新应急联系人名册。'],
  },
  {
    heading: '客户与销售',
    intro: ['销售运营部通报本期客户与管道情况。', '本期销售例会确认以下数据，口径为已签约口径。', '以下为本期客户与销售摘要。'],
    bullets: [
      (r) => `${pick(r, SOLD_PRODUCTS)}本期新签 ${int(r, 1, 14)} 单，续约 ${int(r, 0, 11)} 单，管道金额 ${int(r, 180, 4200)} 万元。`,
      (r) => {
        const p = pick(r, DECOY_PRODUCTS);
        return `${p} 2025年Q1 ARR 约 ${stable(`${p}|arr`, 600, 5200, 0)} 万美元，2025 上半年 NDR 为 ${stable(`${p}|ndr`, 92, 126, 0)}%，两项数据口径无分歧。`;
      },
      (r) => `客户满意度回访 ${int(r, 12, 90)} 家，净推荐值 ${int(r, 31, 68)}。`,
      (r) => `${pick(r, SOLD_PRODUCTS)}完成 ${int(r, 1, 6)} 场客户交流，是否支持双活热切换、单链路等能力差异及标准年费以产品目录为准。`,
      (r) => `银杏证券等金融客户的例行巡检完成 ${int(r, 1, 5)} 次，无新增工单升级。`,
      (r) => `渠道返点结算 ${int(r, 4, 26)} 笔，未结 ${int(r, 0, 5)} 笔，将在下期核定。`,
    ],
    closing: ['下期安排：更新重点客户续约日历。', '下期安排：复核渠道返点政策的执行偏差。', '下期安排：组织一次产品与销售的联合复盘。'],
  },
  {
    heading: '质量与制造',
    intro: ['硬件工程部通报本期质量与制造情况。', '本期质量例会数据如下，统计口径为入库口径。', '以下为本期质量与制造摘要。'],
    bullets: [
      (r) => {
        const p = pick(r, DECOY_HARDWARE);
        return `${p}首批封装良率 ${stable(`${p}|yield`, 84, 97, 1)}%，返修率 ${stable(`${p}|rework`, 0.8, 4.6, 1)}%，工程与成本口径一致。`;
      },
      (r) => `来料检验批次 ${int(r, 60, 420)}，不合格 ${int(r, 0, 7)} 批，已启动供应商纠正措施。`,
      (r) => `产线直通率 ${dec(r, 93.5, 99.2, 1)}%，计划内停线 ${int(r, 1, 3)} 次，累计 ${int(r, 2, 9)} 小时。`,
      (r) => `可靠性试验完成 ${int(r, 3, 15)} 项，失效分析结案 ${int(r, 1, 8)} 项。`,
      (r) => `客户退货 ${int(r, 0, 12)} 件，主要原因为${pick(r, ['运输磕碰', '标签错贴', '固件版本不符', '外观划痕'])}。`,
      (r) => `工艺变更评审 ${int(r, 2, 13)} 项，其中模具与封装结构变更 ${int(r, 0, 3)} 项。`,
    ],
    closing: ['下期安排：复核首件检验记录。', '下期安排：推进供应商纠正措施闭环。', '下期安排：更新关键工序控制计划。'],
  },
  {
    heading: '资本开支与基建',
    intro: ['基建与能源部通报本期资本开支与工程进展。', '本期基建例会确认以下事项，金额口径为批复口径。', '以下为本期资本开支与基建摘要。'],
    bullets: [
      (r) => {
        const p = pick(r, DECOY_INFRA);
        return `${p} 2025 年度 CapEx 批复 ${stable(`${p}|capex`, 0.4, 1.9, 2)} 亿元，累计执行 ${int(r, 22, 91)}%。`;
      },
      (r) => `在建机房土建进度 ${int(r, 35, 96)}%，机电安装进度 ${int(r, 18, 88)}%，无安全事故。`,
      (r) => `液冷改造完成机柜 ${int(r, 12, 180)} 架，满载热测试与电力负载签核以专项报告为准。`,
      (r) => `${pick(r, ['Solaris 液冷二期', 'Solaris 液冷一期', 'Borealis 风冷改造', 'Cobalt 机房扩容'])}本期完成设备到货验收 ${int(r, 4, 37)} 批，质保条款核对无遗漏。`,
      (r) => `能耗监测平台接入新增表计 ${int(r, 20, 160)} 块，数据完整率 ${dec(r, 97.5, 99.9, 1)}%。`,
      (r) => `集团自有数据中心节点（集团口径，不含区域子公司）本期实测 PUE 均值为 ${dec(r, 1.2, 1.36, 2)}，各节点明细以其季度报送为准。`,
      (r) => `工程变更签证 ${int(r, 1, 9)} 份，金额合计 ${dec(r, 12, 260, 1)} 万元。`,
    ],
    closing: ['下期安排：组织一次工程质量联合巡查。', '下期安排：复核年度资本开支滚动计划。', '下期安排：推进竣工资料归档。'],
  },
  {
    heading: '园区与气象',
    intro: ['行政与园区管理组通报本期园区运行与气象提示。', '本期园区运行平稳，气象与设施情况如下。', '以下为本期园区与气象摘要。'],
    bullets: [
      (r) => `${pick(r, SITES)}发布${pick(r, ['台风', '暴雨', '高温', '寒潮'])}预警，园区值班与防汛物资已到位，灾损与抢修情况以专项决算单为准。`,
      (r) => `变电站与柴油发电机例行切换测试完成 ${int(r, 1, 4)} 次，供电抢修预案演练 ${int(r, 1, 2)} 次。`,
      (r) => `冷冻水循环泵、冷却泵与冷却塔例行保养完成 ${int(r, 4, 26)} 台，告警处置情况以专项处置报告为准。`,
      (r) => `${pick(r, SITES)}完成消防联动测试，问题点 ${int(r, 0, 5)} 处，已整改。`,
      (r) => `园区用电负荷峰值 ${dec(r, 6.2, 31.5, 1)} MW，较上期${pick(r, ['上升', '下降'])} ${dec(r, 0.4, 5.2, 1)}%。`,
      (r) => `访客登记 ${int(r, 160, 2100)} 人次，施工作业票 ${int(r, 12, 140)} 张，无违规作业。`,
    ],
    closing: ['下期安排：检查防汛沙袋与排水泵状态。', '下期安排：更新园区应急疏散图。', '下期安排：安排一次备用电源带载测试。'],
  },
  {
    heading: '知识产权与法务',
    intro: ['法务合规部通报本期知识产权与合同事务。', '本期法务工作摘要如下。', '以下为知识产权与法务例行通报。'],
    bullets: [
      (r) => `本期新申请发明专利 ${int(r, 2, 21)} 件，获授权 ${int(r, 0, 9)} 件，除已单独通报的事项外无新增侵权纠纷。`,
      (r) => `合同评审 ${int(r, 30, 240)} 份，平均周期 ${dec(r, 1.8, 5.6, 1)} 个工作日，专利费与授权条款沿用标准模板。`,
      (r) => `商标续展 ${int(r, 1, 8)} 件，软件著作权登记 ${int(r, 2, 15)} 件。`,
      (r) => `开源合规扫描覆盖仓库 ${int(r, 40, 520)} 个，许可证冲突 ${int(r, 0, 4)} 处，已替换。`,
      (r) => `海外出货合规审查完成 ${int(r, 3, 28)} 单，光通信与高速器件类产品按既定清单执行。`,
      (r) => `诉讼与仲裁在办 ${int(r, 0, 3)} 件，本期无新增立案。`,
    ],
    closing: ['下期安排：更新专利布局地图。', '下期安排：组织一次合同范本宣讲。', '下期安排：复核出口管制物项清单。'],
  },
  {
    heading: '数据与算法',
    intro: ['数据智能部通报本期训练与数据平台运行情况。', '本期算法平台运行摘要如下。', '以下为数据与算法例行通报。'],
    bullets: [
      (r) => `本期提交训练任务 ${int(r, 120, 1900)} 个，GPU 利用率 ${int(r, 61, 93)}%，大模型检查点写入失败 ${int(r, 0, 4)} 次，已重试成功。`,
      (r) => `标注与微调任务消耗算力 ${dec(r, 1.2, 28.5, 1)} 万卡时，月度算力成本与预算偏差 ${dec(r, 0.2, 6.1, 1)}%。`,
      (r) => `数据集上新 ${int(r, 2, 19)} 个，下线 ${int(r, 0, 5)} 个，病人与客户等敏感资料的脱敏抽检通过率 ${dec(r, 98.4, 100, 1)}%。`,
      (r) => `推理服务 P99 时延 ${int(r, 38, 210)} 毫秒，持续聚合写带宽等存储压测指标以专项压测报告为准。`,
      (r) => `特征平台任务成功率 ${dec(r, 97.8, 99.9, 1)}%，重跑 ${int(r, 0, 12)} 次。`,
      (r) => `评测基准更新 ${int(r, 1, 6)} 套，回归发现指标回退 ${int(r, 0, 3)} 处，已定位。`,
    ],
    closing: ['下期安排：清理过期检查点与中间产物。', '下期安排：评审下一批训练资源申请。', '下期安排：更新数据分级分类清单。'],
  },
  {
    heading: '行政与后勤',
    intro: ['行政服务组通报本期后勤事项。', '本期行政与后勤安排如下。', '以下为行政后勤例行通知。'],
    bullets: [
      (r) => `${pick(r, DEPARTMENTS)}工位调整涉及 ${int(r, 6, 90)} 人，搬迁窗口为周末两天。`,
      (r) => `班车线路${pick(r, ['新增 1 条', '调整 2 个站点', '维持不变'])}，日均乘坐 ${int(r, 180, 960)} 人次。`,
      (r) => `会议室预约使用率 ${int(r, 52, 91)}%，爽约率 ${dec(r, 2.5, 11.8, 1)}%。`,
      (r) => `办公用品领用 ${int(r, 140, 880)} 件，固定资产盘点差异 ${int(r, 0, 6)} 件。`,
      (r) => `食堂满意度 ${dec(r, 3.9, 4.8, 1)} 分，新增窗口 ${int(r, 0, 2)} 个。`,
      (r) => `差旅预订合规率 ${dec(r, 91.5, 99.4, 1)}%，超标申请 ${int(r, 0, 9)} 件。`,
    ],
    closing: ['下期安排：发布节假日值班表。', '下期安排：开展一次办公区安全检查。', '下期安排：更新访客接待指引。'],
  },
  {
    heading: '用语与称呼备忘',
    intro: ['为统一各事业部简报、英文采购单与中文纪要中的称呼，提示以下对照：', '近期多份材料对同一对象使用了不同称呼，现重申以下对照：', '编辑组提示：以下称呼在各类材料中指同一对象。'],
    bullets: NAMING.map((line) => () => `${line}。`),
    take: 4,
    closing: ['撰写材料时可任选其一，但同一份材料内请保持一致。', '如发现新的别称，请反馈编辑组补充。', '历史材料不作追溯修改。'],
  },
];

function fillerSection(kind: Kind, r: Rng): Section {
  const bullets = sample(r, kind.bullets, kind.take ?? 5).map((b) => `- ${b(r)}`);
  const parts = [pick(r, kind.intro), '', ...bullets];
  if (kind.block) parts.push('', kind.block(r));
  parts.push('', pick(r, kind.closing));
  return { heading: kind.heading, body: parts.join('\n') };
}

/**
 * Routine sections for one bulletin, in a seeded order: each kind once, then
 * again from the start, until `bytes` are covered. `skip` names the headings
 * the bulletin's planted sections already use.
 */
export function fillerSections(seed: string, bytes: number, skip: readonly string[] = []): Section[] {
  const r = rngOf(`filler|${seed}`);
  const kinds = sample(r, KINDS.filter((k) => !skip.includes(k.heading)), KINDS.length);
  const out: Section[] = [];
  let size = 0;
  for (let i = 0; size < bytes; i++) {
    const s = fillerSection(kinds[i % kinds.length], r);
    out.push(s);
    size += Buffer.byteLength(s.heading) + Buffer.byteLength(s.body) + 8;
  }
  return out;
}
