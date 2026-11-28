import { Capacitor, CapacitorHttp } from "@capacitor/core";
import {
  DEFAULT_USER_ID,
  type BundleLang,
  type BunsetsuToken,
  type CharRange,
  type CompoundSplit,
  type CoreLang,
  type Domain,
  type FalseFriendAlert,
  type IngestOrigin,
  type JaDeMorphology,
  type LexicalLedgerRow,
  type SatzklammerArc,
  type ScaffoldTier,
  type SentenceXray,
  type StudyArticleRow,
  type StudyBundle,
  type StudyParagraph,
  type StudySentence,
  type StudyTarget,
  type SyntaxArc,
  type VerbLego,
} from "@polyglot-intel/contracts";
import {
  loadDictCache,
  putDictCacheEntry,
  type DictCacheEntry,
  type DictLookupSource,
} from "./localPersistence";
import { DE_PHONEMES_24_CATALOG, KANA_92_CATALOG } from "./seedData";
import { USER_ID } from "./supabase";

// ---------------------------------------------------------------------------
// 1. Constants & Linguistic Dictionaries (ported from services/worker/pipelines/sla_annotator.py)
// ---------------------------------------------------------------------------

const KANA_92_SET = new Set<string>(KANA_92_CATALOG);
const DE_PHONEMES_24_SET = new Set<string>(DE_PHONEMES_24_CATALOG);

export const FALSE_FRIENDS_JA: Record<string, FalseFriendAlert> = {
  検討: {
    term: "検討",
    misleadingZh: "检讨 / 认错",
    actualMeaning: "研究、评估、讨论方案（并非自我批评）",
  },
  手当て: {
    term: "手当て",
    misleadingZh: "手动操作 / 治病",
    actualMeaning: "资金拨备、流动性应对措施或津贴",
  },
  手当: {
    term: "手当",
    misleadingZh: "手头事务",
    actualMeaning: "补贴、津贴或资金拨备",
  },
  勉強: {
    term: "勉強",
    misleadingZh: "勉强 / 不情愿",
    actualMeaning: "学习；在商业语境中亦可指降价让利",
  },
  用意: {
    term: "用意",
    misleadingZh: "意图 / 用心",
    actualMeaning: "准备、预备（如资金或方案准备）",
  },
  株: {
    term: "株",
    misleadingZh: "植物株数",
    actualMeaning: "股票、股份（金融语境高频）",
  },
  大丈夫: {
    term: "大丈夫",
    misleadingZh: "男子汉",
    actualMeaning: "没问题、稳妥、可靠",
  },
  不調: {
    term: "不調",
    misleadingZh: "不调和",
    actualMeaning: "拍卖、销售或状态表现低迷",
  },
  金利: {
    term: "金利",
    misleadingZh: "黄金利润",
    actualMeaning: "利率、利息水平（政策金利 = 政策利率）",
  },
};

export const FALSE_FRIENDS_DE: Record<string, FalseFriendAlert> = {
  Billion: {
    term: "Billion",
    misleadingZh: "十亿 (English billion)",
    actualMeaning: "一万亿 (10^12)；德语“十亿”是 Milliarde",
  },
  Milliarde: {
    term: "Milliarde",
    misleadingZh: "百万 / 亿",
    actualMeaning: "十亿 (10^9)",
  },
  aktuell: {
    term: "aktuell",
    misleadingZh: "实际的 (actual)",
    actualMeaning: "当前的、最新的",
  },
  eventuell: {
    term: "eventuell",
    misleadingZh: "最终的 (eventually)",
    actualMeaning: "可能的、或许",
  },
  bekommen: {
    term: "bekommen",
    misleadingZh: "变成 (become)",
    actualMeaning: "得到、收到（“变成”是 werden）",
  },
  Konjunktur: {
    term: "Konjunktur",
    misleadingZh: "猜想 (conjecture)",
    actualMeaning: "经济景气周期、宏观经济形势",
  },
  fordern: {
    term: "fordern",
    misleadingZh: "促进扶持 (fördern)",
    actualMeaning: "要求、呼吁（带变音点 fördern 才是促进/补贴）",
  },
};

interface BuiltinDictEntry {
  zh: string;
  enDef?: string;
  phonetic?: string;
  reading?: string;
  pos?: string;
  etymology?: string;
  falseFriend?: string;
}

const BUILTIN_DICT_EN: Record<string, BuiltinDictEntry> = {
  yield: { zh: "收益率；产出", pos: "n./v.", etymology: "债券价格下跌时收益率反向走高" },
  liquidity: { zh: "流动性；资金充裕度", pos: "n.", etymology: "liquid（液体）→ 资产迅速变现的能力" },
  inflation: { zh: "通货膨胀", pos: "n.", etymology: "in- + flare（吹胀）→ 价格普遍上涨" },
  tightening: { zh: "（货币政策）收紧", pos: "n.", etymology: "加息或缩表以回收市场流动性" },
  easing: { zh: "（货币政策）宽松", pos: "n.", etymology: "降息或扩表以释放流动性" },
  leverage: { zh: "杠杆；借贷放大倍数", pos: "n./v.", etymology: "lever（杠杆）→ 用借入资金放大敞口" },
  treasury: { zh: "美国国债；财政部", pos: "n.", etymology: "常指美国财政部发行的政府债券" },
  auction: { zh: "拍卖；国债招标发行", pos: "n.", etymology: "一级市场国债定价关键节点" },
  tail: { zh: "（国债拍卖）尾部利差", pos: "n.", falseFriend: "金融语境指中标利率高于预期均值，并非字面尾巴" },
  repo: { zh: "回购协议（短期抵押融资）", pos: "n.", etymology: "repurchase agreement 简称" },
  spread: { zh: "利差；买卖价差", pos: "n.", etymology: "不同期限或信用等级债券之间的收益率差" },
  duration: { zh: "久期（利率敏感度）", pos: "n.", etymology: "久期越长，债券价格对利率变动越敏感" },
  collateral: { zh: "抵押品；担保品", pos: "n.", etymology: "回购与借贷交易中的质押资产" },
  volatility: { zh: "波动率；市场剧烈起伏", pos: "n.", etymology: "volatile（易挥发）→ 价格波动剧烈程度" },
  deficit: { zh: "财政赤字；逆差", pos: "n.", etymology: "支出大于收入的缺口" },
  issuance: { zh: "（债券或证券）发行规模", pos: "n.", etymology: "来自 issue（发行）" },
  concession: { zh: "价格折让；让步", pos: "n.", falseFriend: "除“特许经营”外，债市常指发行折让" },
  pare: { zh: "削减；逐步缩减", pos: "v.", falseFriend: "与 pair（一对）同音不同义" },
  anticipate: { zh: "预期；提前预估", pos: "v.", etymology: "ante-（提前）+ capere（抓住）" },
  entrench: { zh: "使根深蒂固；固化", pos: "v.", etymology: "en- + trench（战壕）→ 难以扭转" },
  unwind: { zh: "平仓；解除头寸", pos: "v./n.", etymology: "金融常见搭配 carry trade unwind（套息交易平仓）" },
  benchmark: { zh: "基准；衡量标准", pos: "n.", etymology: "如 benchmark yield（基准收益率）或模型评测基准" },
  tariff: { zh: "关税", pos: "n.", etymology: "跨境贸易政策核心工具" },
  sanction: { zh: "制裁；批准", pos: "n./v.", falseFriend: "可表示“制裁”，也可表示“正式批准”" },
  subsidy: { zh: "财政补贴；资助", pos: "n.", etymology: "政府对特定产业的资金扶持" },
  sovereignty: { zh: "主权；自主权", pos: "n.", etymology: "常用于战略与经济自主语境" },
  coalition: { zh: "执政联盟；联合阵线", pos: "n.", etymology: "议会制政治高频词" },
  deterrence: { zh: "威慑力；震慑机制", pos: "n.", etymology: "deter（阻止）→ 防止对手采取行动" },
  bilateral: { zh: "双边的", pos: "adj.", etymology: "bi-（二）+ lateral（边）" },
  escalation: { zh: "升级；局势加剧", pos: "n.", etymology: "escalate（逐步升级）" },
  inference: { zh: "（模型）推理；推断", pos: "n.", etymology: "模型部署后根据输入生成输出的过程" },
  quantization: { zh: "量化（降低权重精度以提速）", pos: "n.", etymology: "如 FP16 降至 INT8/INT4 减少显存占用" },
  sparsity: { zh: "稀疏性", pos: "n.", etymology: "仅激活部分参数或注意力块以节约算力" },
  routing: { zh: "路由调度；分发选择", pos: "n.", etymology: "MoE 与稀疏注意力中的核心门控机制" },
  throughput: { zh: "吞吐量（单位时间处理量）", pos: "n.", etymology: "常以 tokens/sec 衡量" },
  latency: { zh: "延迟；响应耗时", pos: "n.", etymology: "从发起请求到返回结果的等待时间" },
  distillation: { zh: "知识蒸馏", pos: "n.", etymology: "用大模型输出训练小模型" },
  attention: { zh: "注意力机制", pos: "n.", etymology: "Transformer 架构核心计算模块" },
  embedding: { zh: "向量嵌入表示", pos: "n.", etymology: "把文本/概念映射为高维数值向量" },
  alignment: { zh: "模型对齐", pos: "n.", etymology: "使模型行为符合人类意图与安全规范" },
  bottleneck: { zh: "瓶颈；性能卡点", pos: "n.", etymology: "限制整体吞吐或速度的最窄环节" },
  overhead: { zh: "额外开销；系统成本", pos: "n.", etymology: "除核心任务外额外消耗的算力/内存" },
  prune: { zh: "剪枝；裁去冗余分支", pos: "v.", etymology: "去除低重要性权重或 KV 块" },
  salience: { zh: "显著性；重要度", pos: "n.", etymology: "特征或信息块在当前查询中的突出程度" },
  incur: { zh: "招致；产生（成本/开销）", pos: "v.", etymology: "常搭配 incur costs / overhead" },
  outweigh: { zh: "超过；比……更重", pos: "v.", etymology: "out- + weigh → 在权重或规模上超过" },
  subtle: { zh: "细微的；微妙而关键的", pos: "adj.", etymology: "注意字母 b 不发音" },
  mitigate: { zh: "缓解；减轻风险", pos: "v.", etymology: "正式书面高频动词" },
  retrofit: { zh: "改装适配；向后兼容改造", pos: "v.", etymology: "无需推倒重来，在现有系统上升级" },
  resilient: { zh: "有韧性的；抗冲击能力强的", pos: "adj.", etymology: "常用于供应链或金融体系" },
  fiscal: { zh: "财政的；国库的", pos: "adj.", etymology: "区别于 monetary（货币政策的）" },
  monetary: { zh: "货币的；央行的", pos: "adj.", etymology: "monetary policy = 货币政策" },
  surge: { zh: "激增；飙升", pos: "v./n.", etymology: "短时间快速大幅上涨" },
  plunge: { zh: "骤降；暴跌", pos: "v./n.", etymology: "短时间大幅下挫" },
  consensus: { zh: "市场一致预期；共识", pos: "n.", etymology: "con- + sensus → 多数机构或政党的共同判断" },
  structural: { zh: "结构性的；深层长期的", pos: "adj.", etymology: "区别于 cyclical（周期性的）" },
  cyclical: { zh: "周期性的", pos: "adj.", etymology: "随经济景气循环波动" },
  contraction: { zh: "收缩；萎缩", pos: "n.", etymology: "与 expansion（扩张）相对" },
  stimulus: { zh: "经济刺激政策", pos: "n.", etymology: "财政或货币托底措施" },
  regulatory: { zh: "监管的；法规层面的", pos: "adj.", etymology: "来自 regulate（监管）" },
  // High-frequency general, macro, policy & technical vocabulary (instant offline lookup)
  across: { zh: "跨越；遍及；在……各处", pos: "prep./adv." },
  central: { zh: "中央的；核心的（central bank = 央行）", pos: "adj." },
  bank: { zh: "银行；金融机构", pos: "n." },
  market: { zh: "市场；行情", pos: "n." },
  rate: { zh: "利率；比率；速率", pos: "n." },
  bond: { zh: "债券；纽带", pos: "n." },
  economy: { zh: "经济；经济体", pos: "n." },
  economic: { zh: "经济的；经济学的", pos: "adj." },
  growth: { zh: "增长；增速", pos: "n." },
  policy: { zh: "政策；方针", pos: "n." },
  government: { zh: "政府；当局", pos: "n." },
  model: { zh: "模型；模式", pos: "n." },
  context: { zh: "上下文；语境；背景", pos: "n." },
  token: { zh: "词元（模型处理单元）；代币", pos: "n." },
  memory: { zh: "内存；显存；记忆", pos: "n." },
  compute: { zh: "算力；计算", pos: "n./v." },
  network: { zh: "网络；神经网络", pos: "n." },
  system: { zh: "系统；体系；机制", pos: "n." },
  energy: { zh: "能源；能量", pos: "n." },
  trade: { zh: "贸易；交易", pos: "n./v." },
  global: { zh: "全球的；全局的", pos: "adj." },
  european: { zh: "欧洲的；欧盟的", pos: "adj." },
  dollar: { zh: "美元", pos: "n." },
  investor: { zh: "投资者", pos: "n." },
  debt: { zh: "债务；国债", pos: "n." },
  credit: { zh: "信用；信贷", pos: "n." },
  risk: { zh: "风险", pos: "n." },
  price: { zh: "价格；定价", pos: "n./v." },
  supply: { zh: "供给；供应", pos: "n./v." },
  demand: { zh: "需求；要求", pos: "n./v." },
  capital: { zh: "资本；资金；首都", pos: "n." },
  quarter: { zh: "季度；四分之一", pos: "n." },
  reserve: { zh: "准备金；储备（Federal Reserve = 美联储）", pos: "n." },
  overnight: { zh: "隔夜的（如隔夜回购利率）", pos: "adj./adv." },
  dealer: { zh: "交易商；做市商（primary dealer = 一级交易商）", pos: "n." },
  primary: { zh: "主要的；一级的", pos: "adj." },
  long: { zh: "长期的；多头的", pos: "adj." },
  short: { zh: "短期的；空头的", pos: "adj." },
  high: { zh: "高的；高位的", pos: "adj." },
  low: { zh: "低的；低位的", pos: "adj." },
  sharp: { zh: "急剧的；明显的", pos: "adj." },
  sharply: { zh: "急剧地；大幅地", pos: "adv." },
  decline: { zh: "下降；衰退", pos: "n./v." },
  increase: { zh: "增加；上升", pos: "n./v." },
  pressure: { zh: "压力；施压", pos: "n." },
  signal: { zh: "信号；释放信号", pos: "n./v." },
  focus: { zh: "聚焦；焦点", pos: "n./v." },
  shift: { zh: "转变；转移", pos: "n./v." },
  impact: { zh: "影响；冲击", pos: "n./v." },
  report: { zh: "报告；报道", pos: "n./v." },
  data: { zh: "数据；资料", pos: "n." },
  research: { zh: "研究；调研", pos: "n./v." },
  paper: { zh: "论文；票据（commercial paper = 商业票据）", pos: "n." },
  cost: { zh: "成本；代价", pos: "n./v." },
  scale: { zh: "规模；扩展", pos: "n./v." },
  efficiency: { zh: "效率；效能", pos: "n." },
  balance: { zh: "平衡；余额（balance sheet = 资产负债表）", pos: "n./v." },
  sheet: { zh: "报表；表格", pos: "n." },
  exposure: { zh: "风险敞口；暴露度", pos: "n." },
  tight: { zh: "紧缩的；偏紧的", pos: "adj." },
  tighten: { zh: "收紧；紧缩", pos: "v." },
  ease: { zh: "缓解；放宽；宽松", pos: "v./n." },
  cut: { zh: "削减；降息（rate cut）", pos: "v./n." },
  hike: { zh: "加息；上调（rate hike）", pos: "n./v." },
  raise: { zh: "提高；募集", pos: "v." },
  hold: { zh: "维持不变；持有", pos: "v." },
  steady: { zh: "稳定的；平稳的", pos: "adj." },
  forecast: { zh: "预测；预期", pos: "n./v." },
  outlook: { zh: "前景；展望", pos: "n." },
  sector: { zh: "行业；部门；板块", pos: "n." },
  industry: { zh: "产业；工业", pos: "n." },
  industrial: { zh: "工业的；产业的", pos: "adj." },
  budget: { zh: "预算；财政预算", pos: "n." },
  spending: { zh: "支出；财政开支", pos: "n." },
  tax: { zh: "税收；征税", pos: "n./v." },
  investment: { zh: "投资", pos: "n." },
  fund: { zh: "基金；资金；资助", pos: "n./v." },
  asset: { zh: "资产", pos: "n." },
  currency: { zh: "货币；汇率", pos: "n." },
  exchange: { zh: "交易所；兑换；汇率", pos: "n./v." },
  export: { zh: "出口", pos: "n./v." },
  import: { zh: "进口；导入", pos: "n./v." },
  domestic: { zh: "国内的；本国的", pos: "adj." },
  foreign: { zh: "外国的；外资的", pos: "adj." },
  international: { zh: "国际的", pos: "adj." },
  security: { zh: "安全；证券", pos: "n." },
  defense: { zh: "防务；国防", pos: "n." },
  election: { zh: "选举", pos: "n." },
  reform: { zh: "改革", pos: "n./v." },
  debate: { zh: "辩论；争议", pos: "n./v." },
  crisis: { zh: "危机", pos: "n." },
  recovery: { zh: "复苏；恢复", pos: "n." },
  stability: { zh: "稳定性；金融稳定", pos: "n." },
  financial: { zh: "金融的；财务的", pos: "adj." },
  commercial: { zh: "商业的；商用的", pos: "adj." },
  corporate: { zh: "企业的；公司的", pos: "adj." },
  consumer: { zh: "消费者", pos: "n." },
  labor: { zh: "劳动力；就业市场", pos: "n." },
  wage: { zh: "工资；薪资", pos: "n." },
  employment: { zh: "就业", pos: "n." },
  manufacturing: { zh: "制造业", pos: "n." },
  technology: { zh: "技术；科技", pos: "n." },
  algorithm: { zh: "算法", pos: "n." },
  parameter: { zh: "参数", pos: "n." },
  training: { zh: "训练；培训", pos: "n." },
  layer: { zh: "层；网络层", pos: "n." },
  weight: { zh: "权重；比重", pos: "n." },
  block: { zh: "块；分块；阻断", pos: "n./v." },
  window: { zh: "窗口（context window = 上下文窗口）", pos: "n." },
  cache: { zh: "缓存（KV cache）", pos: "n./v." },
  speed: { zh: "速度", pos: "n." },
  reduce: { zh: "减少；降低", pos: "v." },
  improve: { zh: "提升；改善", pos: "v." },
  performance: { zh: "性能；表现", pos: "n." },
  accuracy: { zh: "准确率；精度", pos: "n." },
  quality: { zh: "质量；品质", pos: "n." },
  standard: { zh: "标准；基准", pos: "n./adj." },
  framework: { zh: "框架；体系", pos: "n." },
  strategy: { zh: "策略；战略", pos: "n." },
  approach: { zh: "方法；路径", pos: "n./v." },
  analysis: { zh: "分析", pos: "n." },
  evidence: { zh: "证据；依据", pos: "n." },
  trend: { zh: "趋势；走势", pos: "n." },
  cycle: { zh: "周期；循环", pos: "n." },
  level: { zh: "水平；层级", pos: "n." },
  share: { zh: "份额；股票", pos: "n./v." },
  value: { zh: "价值；估值", pos: "n." },
  return: { zh: "回报；收益率", pos: "n./v." },
  margin: { zh: "利润率；保证金；边际", pos: "n." },
  profit: { zh: "利润；盈利", pos: "n." },
  revenue: { zh: "营收；财政收入", pos: "n." },
  condition: { zh: "状况；条件（liquidity conditions = 流动性环境）", pos: "n." },
  trim: { zh: "削减；小幅调低", pos: "v." },
  ahead: { zh: "提前；在……之前", pos: "adv." },
  remain: { zh: "保持；仍然是", pos: "v." },
  expect: { zh: "预期；预计", pos: "v." },
  target: { zh: "目标；瞄准", pos: "n./v." },
  support: { zh: "支持；支撑", pos: "n./v." },
  drive: { zh: "推动；驱动", pos: "v./n." },
  amid: { zh: "在……背景下；在……之中", pos: "prep." },
  despite: { zh: "尽管；不顾", pos: "prep." },
  beyond: { zh: "超出；超越", pos: "prep." },
  within: { zh: "在……之内", pos: "prep." },
  through: { zh: "通过；贯穿", pos: "prep." },
  between: { zh: "在……之间", pos: "prep." },
  major: { zh: "主要的；重大的", pos: "adj." },
  recent: { zh: "近期的；最近的", pos: "adj." },
  current: { zh: "当前的；现行的", pos: "adj." },
  future: { zh: "未来的；期货（futures）", pos: "adj./n." },
  potential: { zh: "潜在的；潜力", pos: "adj./n." },
  significant: { zh: "显著的；重大的", pos: "adj." },
  strong: { zh: "强劲的；稳健的", pos: "adj." },
  weak: { zh: "疲软的；薄弱的", pos: "adj." },
  broad: { zh: "广泛的；宽基的", pos: "adj." },
  rapid: { zh: "迅速的；快速的", pos: "adj." },
  gradual: { zh: "渐进的；逐步的", pos: "adj." },
  desk: { zh: "交易台；部门（repo desk = 回购交易台）", pos: "n." },
  funding: { zh: "融资；资金来源", pos: "n." },
  benchmarking: { zh: "基准测试；对标评估", pos: "n." },
  sovereign: { zh: "主权的（sovereign debt = 主权债）", pos: "adj./n." },
};

const BUILTIN_DICT_JA: Record<string, BuiltinDictEntry> = {
  日銀: { zh: "日本银行（日本央行）", reading: "にちぎん", pos: "名词" },
  日本銀行: { zh: "日本银行", reading: "にっぽんぎんこう", pos: "名词" },
  利上げ: { zh: "加息；上调政策利率", reading: "りあげ", pos: "名词/サ变" },
  追加利上げ: { zh: "进一步加息", reading: "ついかりあげ", pos: "名词" },
  金利: { zh: "利率；利息水平", reading: "きんり", pos: "名词" },
  長期金利: { zh: "长期利率（多指10年期国债收益率）", reading: "ちょうききんり", pos: "名词" },
  国債: { zh: "国债；政府债券", reading: "こくさい", pos: "名词" },
  物価: { zh: "物价水平", reading: "ぶっか", pos: "名词" },
  インフレ: { zh: "通货膨胀", reading: "いんふれ", pos: "名词" },
  円安: { zh: "日元贬值", reading: "えんやす", pos: "名词" },
  円高: { zh: "日元升值", reading: "えんだか", pos: "名词" },
  為替: { zh: "外汇；汇率", reading: "かわせ", pos: "名词" },
  金融緩和: { zh: "货币宽松政策", reading: "きんゆうかんわ", pos: "名词" },
  検討: {
    zh: "研究、评估、商讨方案",
    reading: "けんとう",
    pos: "名词/サ变",
    falseFriend: "不是中文“检讨认错”，而是认真研究评估",
  },
  手当て: {
    zh: "资金拨备；流动性安排；津贴",
    reading: "てあて",
    pos: "名词",
    falseFriend: "金融报道中多指筹措资金或拨备",
  },
  不調: {
    zh: "低迷；拍卖或销售不佳",
    reading: "ふちょう",
    pos: "形容动词/名词",
    falseFriend: "并非“不调和”，指表现疲软",
  },
  賃上げ: { zh: "加薪；上调工资", reading: "ちんあげ", pos: "名词" },
  春闘: { zh: "春季劳资谈判（日本薪资风向标）", reading: "しゅんとう", pos: "名词" },
  市場: { zh: "市场", reading: "しじょう", pos: "名词" },
  投資家: { zh: "投资者", reading: "とうしか", pos: "名词" },
  織り込む: { zh: "（市场）提前计入定价", reading: "おりこむ", pos: "动词" },
  半導体: { zh: "半导体；芯片", reading: "はんどうたい", pos: "名词" },
  推論: { zh: "模型推理", reading: "すいろん", pos: "名词" },
  量子化: { zh: "量化压缩", reading: "りょうしか", pos: "名词" },
  安全保障: { zh: "安全保障；国家安全", reading: "あんぜんほしょう", pos: "名词" },
  供給網: { zh: "供应链", reading: "きょうきゅうもう", pos: "名词" },
  関税: { zh: "关税", reading: "かんぜい", pos: "名词" },
  株価: { zh: "股价", reading: "かぶか", pos: "名词" },
  景気: { zh: "经济景气度", reading: "けいき", pos: "名词" },
  見通し: { zh: "前景预测；展望", reading: "みとおし", pos: "名词" },
  影響: { zh: "影响", reading: "えいきょう", pos: "名词" },
  公表: { zh: "正式公布", reading: "こうひょう", pos: "名词/サ变" },
};

const BUILTIN_DICT_DE: Record<string, BuiltinDictEntry> = {
  notenbank: { zh: "中央银行", pos: "n.(f)", etymology: "Noten（纸币）+ Bank（银行）" },
  zentralbank: { zh: "中央银行", pos: "n.(f)" },
  leitzins: { zh: "基准利率；政策利率", pos: "n.(m)", etymology: "Leit（引导）+ Zins（利率）" },
  zinswende: { zh: "利率周期拐点", pos: "n.(f)", etymology: "Zins（利率）+ Wende（转折）" },
  anleihe: { zh: "债券", pos: "n.(f)" },
  anleiherenditen: { zh: "债券收益率", pos: "n.(pl)" },
  rendite: { zh: "收益率；回报率", pos: "n.(f)" },
  inflation: { zh: "通货膨胀", pos: "n.(f)" },
  konjunktur: {
    zh: "宏观经济景气周期",
    pos: "n.(f)",
    falseFriend: "不是英语 conjecture（猜想），指经济景气状况",
  },
  schuldenbremse: { zh: "债务刹车（德国宪法财政上限）", pos: "n.(f)", etymology: "Schulden + Bremse" },
  subvention: { zh: "财政补贴", pos: "n.(f)" },
  subventionsprogramm: { zh: "产业补贴计划", pos: "n.(n)" },
  haushalt: { zh: "政府预算；财政收支", pos: "n.(m)" },
  haushaltsausschuss: { zh: "联邦议院预算委员会", pos: "n.(m)" },
  bundesregierung: { zh: "德国联邦政府", pos: "n.(f)" },
  bundestag: { zh: "德国联邦议院", pos: "n.(m)" },
  halbleiterindustrie: { zh: "半导体产业", pos: "n.(f)" },
  lieferketten: { zh: "供应链", pos: "n.(pl)" },
  binnenmarkt: { zh: "欧盟单一内部市场", pos: "n.(m)" },
  wettbewerbsfähigkeit: { zh: "竞争力", pos: "n.(f)" },
  wirtschaft: { zh: "经济；产业界", pos: "n.(f)" },
  zoll: { zh: "关税", pos: "n.(m)" },
  zölle: { zh: "关税（复数）", pos: "n.(pl)" },
  einbringen: { zh: "向议会提交（法案/提案）", pos: "v." },
  fordern: {
    zh: "要求；呼吁",
    pos: "v.",
    falseFriend: "区别于 fördern（促进、扶持）",
  },
  fördern: { zh: "促进；财政扶持", pos: "v." },
  aktuell: {
    zh: "当前的；最新的",
    pos: "adj.",
    falseFriend: "不是英语 actual（实际的）",
  },
  bekommen: {
    zh: "得到；收到",
    pos: "v.",
    falseFriend: "不是英语 become（变成）",
  },
  billion: {
    zh: "一万亿 (10^12)",
    pos: "n.(f)",
    falseFriend: "长制计数是一万亿，不是英语的十亿",
  },
  milliarde: { zh: "十亿 (10^9)", pos: "n.(f)" },
  rechenleistung: { zh: "算力；计算能力", pos: "n.(f)" },
  speicherbandbreite: { zh: "显存/内存带宽", pos: "n.(f)" },
};

const STOPWORDS_EN = new Set<string>([
  "the", "and", "for", "that", "with", "this", "from", "are", "was", "were",
  "been", "have", "has", "had", "not", "but", "what", "all", "when", "who",
  "which", "will", "more", "their", "there", "about", "into", "than", "other",
  "they", "them", "some", "could", "would", "should", "these", "those", "after",
  "over", "also", "such", "only", "most", "very", "just", "while", "where",
  "because", "between", "being", "under", "across", "through", "during", "before",
  "each", "said", "says", "may", "can", "our", "its", "her", "his", "you", "your",
  "then", "now", "how", "why", "many", "much", "still", "even", "well", "back",
]);

const STOPWORDS_DE = new Set<string>([
  "der", "die", "das", "und", "den", "dem", "des", "ein", "eine", "einer",
  "eines", "einem", "einen", "mit", "für", "auf", "aus", "bei", "von", "vom",
  "zum", "zur", "über", "unter", "nach", "vor", "nicht", "auch", "noch", "sich",
  "sind", "wird", "werden", "wurde", "haben", "hat", "ist", "war", "als", "wie",
  "aber", "oder", "dass", "wenn", "weil", "durch", "gegen", "mehr", "kann",
  "muss", "soll", "diese", "dieser", "dieses", "seine", "ihre", "einen", "einem",
]);

const DE_AUX_WORDS = new Set<string>([
  "hat", "haben", "hätte", "ist", "sind", "wäre", "wird", "werden", "wurde",
  "wurden", "würde", "kann", "können", "könnte", "muss", "müssen", "soll",
  "sollen", "sollte", "will", "wollen", "möchte", "dürfen", "darf", "dürfte",
]);

const DE_COMPOUND_PARTS: Array<[string, string]> = [
  ["bundes", "联邦"],
  ["regierung", "政府"],
  ["subventions", "补贴"],
  ["programm", "计划"],
  ["halbleiter", "半导体"],
  ["industrie", "工业/产业"],
  ["haushalts", "预算"],
  ["ausschuss", "委员会"],
  ["schulden", "债务"],
  ["bremse", "刹车/上限"],
  ["noten", "纸币"],
  ["zentral", "中央"],
  ["bank", "银行"],
  ["anleihe", "债券"],
  ["renditen", "收益率"],
  ["rendite", "收益率"],
  ["leitzins", "基准利率"],
  ["zins", "利率"],
  ["wende", "拐点"],
  ["wirtschafts", "经济"],
  ["wirtschaft", "经济"],
  ["finanz", "金融/财政"],
  ["binnen", "内部"],
  ["markt", "市场"],
  ["liefer", "供应"],
  ["ketten", "链条"],
  ["strom", "电力"],
  ["preise", "价格"],
  ["energie", "能源"],
  ["kosten", "成本"],
  ["speicher", "存储/显存"],
  ["bandbreite", "带宽"],
  ["rechen", "计算"],
  ["leistung", "能力/算力"],
  ["wettbewerbs", "竞争"],
  ["fähigkeit", "能力"],
  ["politik", "政策"],
  ["sicherheit", "安全"],
  ["investitions", "投资"],
  ["fonds", "基金"],
  ["fach", "专业"],
  ["kräfte", "人才/力量"],
];

// ---------------------------------------------------------------------------
// 2. Unicode Codepoint Utilities (strictly matches sentenceSegmentation.ts)
// ---------------------------------------------------------------------------

function makeUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const hex = () =>
    Math.floor((1 + Math.random()) * 0x10000)
      .toString(16)
      .substring(1);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

function utf16OffsetToCodePointOffset(text: string, utf16Idx: number): number {
  let cp = 0;
  for (let i = 0; i < utf16Idx && i < text.length; ) {
    const code = text.codePointAt(i) ?? 0;
    i += code > 0xffff ? 2 : 1;
    cp += 1;
  }
  return cp;
}

function codePointSpanFromUtf16(
  text: string,
  utf16Start: number,
  utf16End: number
): CharRange {
  return [
    utf16OffsetToCodePointOffset(text, utf16Start),
    utf16OffsetToCodePointOffset(text, utf16End),
  ];
}

// ---------------------------------------------------------------------------
// 3. Cross-Origin Native/Web HTTP Helpers
// ---------------------------------------------------------------------------

export interface SimpleHttpResponse {
  status: number;
  text: string;
  json: unknown;
  url: string;
}

export async function crossOriginHttpGet(
  url: string,
  options?: { headers?: Record<string, string>; timeoutMs?: number }
): Promise<SimpleHttpResponse> {
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const headers: Record<string, string> = {
    Accept: "text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8",
    ...(options?.headers ?? {}),
  };

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36",
        ...headers,
      },
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      responseType: "text",
    });
    const text =
      typeof res.data === "string"
        ? res.data
        : res.data != null
        ? JSON.stringify(res.data)
        : "";
    let parsedJson: unknown = null;
    if (res.data && typeof res.data === "object") {
      parsedJson = res.data;
    } else if (text.trim().startsWith("{") || text.trim().startsWith("[")) {
      try {
        parsedJson = JSON.parse(text);
      } catch {
        parsedJson = null;
      }
    }
    return { status: res.status, text, json: parsedJson, url: res.url || url };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsedJson: unknown = null;
    if (text.trim().startsWith("{") || text.trim().startsWith("[")) {
      try {
        parsedJson = JSON.parse(text);
      } catch {
        parsedJson = null;
      }
    }
    return { status: res.status, text, json: parsedJson, url: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

export async function crossOriginHttpPostJson(
  url: string,
  body: Record<string, unknown>,
  options?: { headers?: Record<string, string>; timeoutMs?: number }
): Promise<SimpleHttpResponse> {
  const timeoutMs = options?.timeoutMs ?? 20_000;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(options?.headers ?? {}),
  };

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({
      url,
      headers,
      data: body,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    const text =
      typeof res.data === "string"
        ? res.data
        : res.data != null
        ? JSON.stringify(res.data)
        : "";
    let parsedJson: unknown = null;
    if (res.data && typeof res.data === "object") {
      parsedJson = res.data;
    } else if (text.trim().startsWith("{") || text.trim().startsWith("[")) {
      try {
        parsedJson = JSON.parse(text);
      } catch {
        parsedJson = null;
      }
    }
    return { status: res.status, text, json: parsedJson, url: res.url || url };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsedJson: unknown = null;
    if (text.trim().startsWith("{") || text.trim().startsWith("[")) {
      try {
        parsedJson = JSON.parse(text);
      } catch {
        parsedJson = null;
      }
    }
    return { status: res.status, text, json: parsedJson, url: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 4. Language & Domain Detection + Lemma Normalization
// ---------------------------------------------------------------------------

export function detectLanguage(text: string): CoreLang {
  const sample = text.slice(0, 2000);
  const kanaCount = (sample.match(/[\u3040-\u30ff]/g) ?? []).length;
  if (kanaCount >= 3) return "ja";

  const umlautCount = (sample.match(/[äöüÄÖÜß]/g) ?? []).length;
  const deHints = (
    sample.match(
      /\b(der|die|das|und|nicht|wird|werden|wurde|für|mit|über|durch|dass|auch|sind|haben|eine|einer|einem|einen|Bundesregierung|Wirtschaft|Notenbank)\b/gi
    ) ?? []
  ).length;
  if (umlautCount >= 2 || deHints >= 4) return "de";

  return "en";
}

export function detectDomain(title: string, text: string): Domain {
  const sample = `${title} ${text.slice(0, 1500)}`.toLowerCase();
  const scores: Record<Domain, number> = { finance: 0, politics: 0, ai: 0 };

  const financePatterns = [
    /\b(yield|bond|treasury|repo|fed|boj|ecb|inflation|rate|bank|liquidity|equity|stock|currency|gdp|market|debt|credit|central bank|investor|fund)\b/g,
    /(利上げ|金利|国債|日銀|円安|円高|物価|金融|市場|株価|投資|債券)/g,
    /(notenbank|leitzins|anleihe|rendite|konjunktur|haushalt|schuldenbremse|zinswende|wirtschaft)/g,
  ];
  const aiPatterns = [
    /\b(ai|llm|model|transformer|attention|inference|quantization|gpu|token|neural|benchmark|training|dataset|agent|reasoning|arxiv|algorithm|compute|router|sparse)\b/g,
    /(人工知能|生成ai|推論|量子化|基盤モデル|半導体|モデル)/g,
    /(künstliche intelligenz|ki-modell|inferenz|rechenleistung|speicherbandbreite|halbleiter)/g,
  ];
  const politicsPatterns = [
    /\b(tariff|sanction|election|parliament|treaty|diplomacy|coalition|minister|government|policy|geopolit|sovereign|subsidy|senate|congress|eu|nato)\b/g,
    /(政府|安全保障|外交|選挙|関税|制裁|規制|国会|首相)/g,
    /(bundesregierung|bundestag|parlament|subvention|außenpolitik|europäische|kommission|gesetz)/g,
  ];

  for (const re of financePatterns) scores.finance += (sample.match(re) ?? []).length;
  for (const re of aiPatterns) scores.ai += (sample.match(re) ?? []).length;
  for (const re of politicsPatterns) scores.politics += (sample.match(re) ?? []).length;

  if (scores.ai >= scores.finance && scores.ai >= scores.politics && scores.ai > 0) {
    return "ai";
  }
  if (scores.politics > scores.finance && scores.politics > 0) {
    return "politics";
  }
  return "finance";
}

export function normalizeLemma(word: string, lang: CoreLang): string {
  const cleaned = word.trim().replace(/^["'“”‘’([{【「『]+|["'“”‘’)\]}】」』.,;:!?。！？、]+$/g, "");
  if (!cleaned) return "";
  if (lang === "ja") return cleaned;
  const low = cleaned.toLowerCase();
  if (lang === "en") {
    if (BUILTIN_DICT_EN[low]) return low;
    if (low.length > 4 && low.endsWith("ies")) {
      const cand = `${low.slice(0, -3)}y`;
      if (BUILTIN_DICT_EN[cand] || cand.length >= 3) return cand;
    }
    if (low.length > 4 && low.endsWith("ing")) {
      const stem = low.slice(0, -3);
      if (BUILTIN_DICT_EN[stem]) return stem;
      if (BUILTIN_DICT_EN[`${stem}e`]) return `${stem}e`;
      if (stem.length >= 4) return stem;
    }
    if (low.length > 4 && low.endsWith("ed")) {
      const stem = low.slice(0, -2);
      if (BUILTIN_DICT_EN[stem]) return stem;
      if (BUILTIN_DICT_EN[`${stem}e`]) return `${stem}e`;
      if (low.endsWith("ied")) return `${low.slice(0, -3)}y`;
      if (stem.length >= 4) return stem;
    }
    if (low.length > 4 && low.endsWith("s") && !low.endsWith("ss")) {
      const stem = low.slice(0, -1);
      if (BUILTIN_DICT_EN[stem] || !low.endsWith("us")) return stem;
    }
  }
  return low;
}

// ---------------------------------------------------------------------------
// 5. Paragraph & Sentence Splitting + Deterministic X-Ray + JA/DE Morphology
// ---------------------------------------------------------------------------

export function splitParagraphs(rawText: string): string[] {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  let blocks = normalized
    .split(/\n\s*\n+/)
    .map((b) => b.replace(/\s+/g, " ").trim())
    .filter((b) => b.length > 0);

  if (blocks.length === 1 && normalized.includes("\n")) {
    const lineBlocks = normalized
      .split(/\n+/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lineBlocks.length > 1) {
      blocks = lineBlocks;
    }
  }

  // If a single block is huge (> 650 chars), split nicely into ~3-sentence paragraphs
  const refined: string[] = [];
  for (const blk of blocks) {
    if (blk.length <= 650) {
      refined.push(blk);
      continue;
    }
    const lang = detectLanguage(blk);
    const sents = splitSentences(blk, lang);
    if (sents.length <= 3) {
      refined.push(blk);
      continue;
    }
    const sep = lang === "ja" ? "" : " ";
    for (let i = 0; i < sents.length; i += 3) {
      refined.push(sents.slice(i, i + 3).join(sep));
    }
  }
  return refined;
}

export function splitSentences(paragraph: string, lang: CoreLang): string[] {
  const cleaned = paragraph.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  if (lang === "ja") {
    const parts = cleaned
      .split(/(?<=[。！？])\s*/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return parts.length > 0 ? parts : [cleaned];
  }

  // Protect common abbreviations before splitting
  const protectedText = cleaned.replace(
    /\b(Mr|Mrs|Ms|Dr|Prof|Inc|Ltd|Corp|vs|etc|Fig|No|U\.S|U\.K|E\.U|e\.g|i\.e)\./gi,
    "$1\uE000"
  );
  const parts = protectedText
    .split(/(?<=[.!?]["”’']?)\s+(?=[A-ZÄÖÜ0-9"“‘'(\[「『])/)
    .map((s) => s.replace(/\uE000/g, ".").trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts : [cleaned];
}

function buildDeterministicXrayAndMorphology(
  rawText: string,
  lang: CoreLang
): { xray: SentenceXray; jaDeMorphology: JaDeMorphology | null } {
  const subjectRanges: CharRange[] = [];
  const verbRanges: CharRange[] = [];
  const objectRanges: CharRange[] = [];
  const dimClauseRanges: CharRange[] = [];
  const syntaxArcs: SyntaxArc[] = [];

  if (lang === "ja") {
    // Japanese particle-based clause & morphology extraction
    const topicMatch = /^([^、。]{1,22}?)(?:は|が)/.exec(rawText);
    if (topicMatch && topicMatch[1].trim().length > 0) {
      subjectRanges.push(
        codePointSpanFromUtf16(rawText, 0, topicMatch[1].length)
      );
    }
    const objMatch = /([^、。はがをにで]{1,18})を/.exec(rawText);
    if (objMatch && objMatch.index !== undefined) {
      objectRanges.push(
        codePointSpanFromUtf16(
          rawText,
          objMatch.index,
          objMatch.index + objMatch[1].length
        )
      );
    }
    const predMatch =
      /([\u4e00-\u9fff\u3040-\u30ff]{2,12}(?:した|している|された|される|できる|検討している|示した|発表した|なった|いる|ある))[。！？]?$/.exec(
        rawText
      );
    if (predMatch && predMatch.index !== undefined) {
      verbRanges.push(
        codePointSpanFromUtf16(
          rawText,
          predMatch.index,
          predMatch.index + predMatch[1].length
        )
      );
    }
    const commaIdx = rawText.indexOf("、");
    if (commaIdx >= 6 && commaIdx < rawText.length - 8) {
      dimClauseRanges.push(codePointSpanFromUtf16(rawText, 0, commaIdx));
    }

    const bunsetsuTokens: BunsetsuToken[] = [];
    const tokenRe =
      /([\u4e00-\u9fff]+[\u3041-\u3096]*|[\u30a1-\u30f6ー]+|[はがをにでとへものやからまでより]+|[\u3041-\u3096]+)/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(rawText)) !== null && bunsetsuTokens.length < 18) {
      const surface = m[0];
      const dictHit =
        BUILTIN_DICT_JA[surface] ??
        BUILTIN_DICT_JA[surface.replace(/[\u3041-\u3096]+$/, "")];
      const isParticle = /^[はがをにでとへものやからまでより]+$/.test(surface);
      bunsetsuTokens.push({
        surface,
        reading: dictHit?.reading ?? null,
        gloss: dictHit?.zh ?? (isParticle ? "语法助词" : null),
        hideFurigana: !dictHit?.reading,
      });
    }

    const verbLego: VerbLego[] = [];
    const legoRe =
      /([\u4e00-\u9fff]{2,4})(された|される|している|していた|できる|示した|公表した|発表した|検討した)/g;
    let vm: RegExpExecArray | null;
    while ((vm = legoRe.exec(rawText)) !== null && verbLego.length < 3) {
      const stem = vm[1];
      const tail = vm[2];
      const bricks =
        tail === "された"
          ? [stem, "する", "れる(被动)", "た(过去)"]
          : tail === "している"
          ? [stem, "する", "て(连接)", "いる(进行/状态)"]
          : tail === "できる"
          ? [stem, "できる(可能)"]
          : [stem, tail];
      verbLego.push({
        surface: vm[0],
        bricks,
        meaningZh: BUILTIN_DICT_JA[stem]?.zh ?? `${stem}（谓语动作）`,
      });
    }

    const falseFriends: FalseFriendAlert[] = [];
    for (const [term, alert] of Object.entries(FALSE_FRIENDS_JA)) {
      if (rawText.includes(term)) {
        falseFriends.push(alert);
      }
    }

    const activatedKana = Array.from(
      new Set(
        Array.from(rawText).filter((ch) => KANA_92_SET.has(ch))
      )
    ).slice(0, 8);

    const morph: JaDeMorphology = {};
    if (bunsetsuTokens.length > 0) morph.bunsetsuTokens = bunsetsuTokens;
    if (verbLego.length > 0) morph.verbLego = verbLego;
    if (falseFriends.length > 0) morph.falseFriends = falseFriends;
    if (activatedKana.length > 0) morph.activatedKana = activatedKana;

    return {
      xray: { subjectRanges, verbRanges, objectRanges, dimClauseRanges, syntaxArcs },
      jaDeMorphology: Object.keys(morph).length > 0 ? morph : null,
    };
  }

  if (lang === "de") {
    // German Satzklammer, compound splits & subordinate clauses
    const subClauseRe =
      /,\s*(?:weil|dass|obwohl|während|indem|sodass|die|der|das|welche|wenn)\b[^.!?]+/gi;
    let cm: RegExpExecArray | null;
    while ((cm = subClauseRe.exec(rawText)) !== null) {
      dimClauseRanges.push(
        codePointSpanFromUtf16(rawText, cm.index, cm.index + cm[0].length)
      );
    }

    let satzklammerArc: SatzklammerArc | null = null;
    const wordMatches = Array.from(
      rawText.matchAll(/[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß-]*/g)
    );
    const auxMatch = wordMatches.find(
      (wm, idx) => idx > 0 && idx < wordMatches.length - 1 && DE_AUX_WORDS.has(wm[0].toLowerCase())
    );
    const lastWord = wordMatches[wordMatches.length - 1];

    if (auxMatch && auxMatch.index !== undefined) {
      const auxSpan = codePointSpanFromUtf16(
        rawText,
        auxMatch.index,
        auxMatch.index + auxMatch[0].length
      );
      verbRanges.push(auxSpan);
      if (auxMatch.index > 2) {
        const subjText = rawText.slice(0, auxMatch.index).trim();
        if (subjText.length >= 2) {
          const subjStart = rawText.indexOf(subjText);
          subjectRanges.push(
            codePointSpanFromUtf16(rawText, subjStart, subjStart + subjText.length)
          );
        }
      }
      if (
        lastWord &&
        lastWord.index !== undefined &&
        lastWord.index > auxMatch.index + auxMatch[0].length + 4 &&
        /^(?:ge[a-zäöüß]+(?:t|en)|[a-zäöüß]+(?:en|ieren|bracht|nommen|stellt|zogen|setzen|halten|sichern|werden))$/i.test(
          lastWord[0]
        )
      ) {
        const endSpan = codePointSpanFromUtf16(
          rawText,
          lastWord.index,
          lastWord.index + lastWord[0].length
        );
        verbRanges.push(endSpan);
        satzklammerArc = {
          auxRange: auxSpan,
          verbEndRange: endSpan,
          label: `动词框架：${auxMatch[0]} ... ${lastWord[0]}`,
        };
        syntaxArcs.push({
          fromRange: auxSpan,
          toRange: endSpan,
          label: satzklammerArc.label,
          kind: "satzklammer",
        });
      }
    } else if (wordMatches.length >= 3) {
      const firstTwo = wordMatches.slice(0, 2);
      const sStart = firstTwo[0].index ?? 0;
      const sEnd = (firstTwo[1].index ?? sStart) + firstTwo[1][0].length;
      subjectRanges.push(codePointSpanFromUtf16(rawText, sStart, sEnd));
      const vWord = wordMatches[2];
      if (vWord.index !== undefined) {
        verbRanges.push(
          codePointSpanFromUtf16(rawText, vWord.index, vWord.index + vWord[0].length)
        );
      }
    }

    const compoundSplits: CompoundSplit[] = [];
    const seenCompounds = new Set<string>();
    for (const wm of wordMatches) {
      const word = wm[0];
      if (word.length < 10 || seenCompounds.has(word.toLowerCase())) continue;
      const low = word.toLowerCase();
      const matchedParts: string[] = [];
      for (const [stem, meaning] of DE_COMPOUND_PARTS) {
        if (low.includes(stem)) {
          matchedParts.push(`${stem} (${meaning})`);
        }
      }
      if (matchedParts.length >= 2) {
        seenCompounds.add(low);
        compoundSplits.push({
          word,
          parts: matchedParts.slice(0, 3),
          meaningZh:
            BUILTIN_DICT_DE[low]?.zh ??
            matchedParts.map((p) => p.replace(/^.*\((.+)\)$/, "$1")).join("·"),
        });
      }
      if (compoundSplits.length >= 3) break;
    }

    const falseFriends: FalseFriendAlert[] = [];
    for (const [term, alert] of Object.entries(FALSE_FRIENDS_DE)) {
      if (new RegExp(`\\b${term}\\b`, "i").test(rawText)) {
        falseFriends.push(alert);
      }
    }

    const lowSent = rawText.toLowerCase();
    const activatedPhonemes = DE_PHONEMES_24_CATALOG.filter(
      (ph) => DE_PHONEMES_24_SET.has(ph) && lowSent.includes(ph)
    ).slice(0, 6);

    const morph: JaDeMorphology = {};
    if (compoundSplits.length > 0) morph.compoundSplits = compoundSplits;
    if (satzklammerArc) morph.satzklammerArc = satzklammerArc;
    if (falseFriends.length > 0) morph.falseFriends = falseFriends;
    if (activatedPhonemes.length > 0) morph.activatedPhonemes = activatedPhonemes;

    return {
      xray: { subjectRanges, verbRanges, objectRanges, dimClauseRanges, syntaxArcs },
      jaDeMorphology: Object.keys(morph).length > 0 ? morph : null,
    };
  }

  // English deterministic clause & SVO extraction
  const leadClause =
    /^(?:While|Although|Though|Because|Since|When|After|Before|Unless|If|Despite|In\s+[a-z\s-]{2,26}|Under\s+[a-z\s-]{2,26}|During\s+[a-z\s-]{2,26}|Within\s+[a-z\s-]{2,26}|Rather than\s+[^,]{4,48}|Instead of\s+[^,]{4,48})[^,]{2,72}(?=,)/i.exec(
      rawText
    );
  let mainClauseOffset = 0;
  if (leadClause) {
    dimClauseRanges.push(
      codePointSpanFromUtf16(rawText, 0, leadClause[0].length)
    );
    mainClauseOffset = leadClause[0].length + 1;
  }

  const trailClause =
    /\b(?:because|while|although|whereas|after|before|when|as|which|that|who)\s+[^.!?]{8,}$/i.exec(
      rawText.slice(mainClauseOffset)
    );
  let mainClauseEnd = rawText.length;
  if (trailClause && trailClause.index !== undefined && trailClause.index > 10) {
    const absStart = mainClauseOffset + trailClause.index;
    dimClauseRanges.push(
      codePointSpanFromUtf16(rawText, absStart, absStart + trailClause[0].length)
    );
    mainClauseEnd = absStart;
  }

  const mainSlice = rawText.slice(mainClauseOffset, mainClauseEnd);
  const verbHintRe =
    /\b(?:is|are|was|were|has|have|had|will|would|could|should|may|might|can|must|climbed|jumped|fell|rose|surged|dropped|pared|prunes|cuts|shows|signals|warns|cautions|remains|triggers|drives|reduces|increases|supports|requires|limits|creates|keeps|faces|spends|demands|expects|[a-z]{3,}(?:ed|es|izes|ises|ates))\b/i;
  const vm = verbHintRe.exec(mainSlice);
  if (vm && vm.index !== undefined) {
    const verbStart = mainClauseOffset + vm.index;
    const verbEnd = verbStart + vm[0].length;
    verbRanges.push(codePointSpanFromUtf16(rawText, verbStart, verbEnd));

    const subjRaw = rawText.slice(mainClauseOffset, verbStart).replace(/^[\s,]+|[\s,]+$/g, "");
    if (subjRaw.length >= 2) {
      const sStart = rawText.indexOf(subjRaw, mainClauseOffset);
      if (sStart >= 0) {
        subjectRanges.push(
          codePointSpanFromUtf16(rawText, sStart, sStart + subjRaw.length)
        );
      }
    }

    const objRaw = rawText
      .slice(verbEnd, mainClauseEnd)
      .replace(/^[\s,]+|[\s.,;!?]+$/g, "");
    if (objRaw.length >= 3 && objRaw.length <= 64) {
      const oStart = rawText.indexOf(objRaw, verbEnd);
      if (oStart >= 0) {
        objectRanges.push(
          codePointSpanFromUtf16(rawText, oStart, oStart + objRaw.length)
        );
      }
    }

    if (dimClauseRanges.length > 0) {
      syntaxArcs.push({
        fromRange: codePointSpanFromUtf16(rawText, verbStart, verbEnd),
        toRange: dimClauseRanges[0],
        label: "主句谓语与修饰从句的逻辑关联",
        kind: "modifier",
      });
    }
  }

  return {
    xray: { subjectRanges, verbRanges, objectRanges, dimClauseRanges, syntaxArcs },
    jaDeMorphology: null,
  };
}

function buildSentenceTargets(
  rawText: string,
  lang: CoreLang,
  ledgerByLemma: Map<string, LexicalLedgerRow>,
  maxTargets = 3
): StudyTarget[] {
  const candidates: Array<{
    lemma: string;
    surface: string;
    startCp: number;
    endCp: number;
    score: number;
    tier: ScaffoldTier;
    gloss: string;
    etymology: string | null;
    falseFriend: string | null;
  }> = [];

  const tokenRe =
    lang === "ja"
      ? /[\u4e00-\u9fff]{2,6}|[\u30a1-\u30f6ー]{3,8}/g
      : lang === "de"
      ? /[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß-]{3,}/g
      : /[A-Za-z][A-Za-z'-]{3,}/g;

  const stopwords = lang === "de" ? STOPWORDS_DE : STOPWORDS_EN;
  const builtinMap =
    lang === "ja"
      ? BUILTIN_DICT_JA
      : lang === "de"
      ? BUILTIN_DICT_DE
      : BUILTIN_DICT_EN;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(rawText)) !== null) {
    const surface = m[0];
    const lemma = normalizeLemma(surface, lang);
    if (!lemma) continue;
    if (lang !== "ja" && stopwords.has(lemma.toLowerCase())) continue;

    const lookupKey = lang === "ja" ? lemma : lemma.toLowerCase();
    const ledgerRow = ledgerByLemma.get(lookupKey) ?? ledgerByLemma.get(surface.toLowerCase());
    const builtin = builtinMap[lookupKey] ?? builtinMap[surface];
    const ffAlert =
      lang === "ja"
        ? FALSE_FRIENDS_JA[surface] ?? FALSE_FRIENDS_JA[lemma]
        : lang === "de"
        ? FALSE_FRIENDS_DE[surface] ?? FALSE_FRIENDS_DE[lemma]
        : undefined;

    if (!ledgerRow && !builtin && !ffAlert && surface.length < (lang === "ja" ? 2 : 7)) {
      continue;
    }

    let score = surface.length * 0.6;
    if (ledgerRow && ledgerRow.scaffold_tier < 3) score += 50;
    if (ffAlert) score += 45;
    if (builtin) score += 35;

    const [startCp, endCp] = codePointSpanFromUtf16(
      rawText,
      m.index,
      m.index + surface.length
    );
    if (endCp <= startCp) continue;

    candidates.push({
      lemma: ledgerRow?.lemma ?? lemma,
      surface,
      startCp,
      endCp,
      score,
      tier: ledgerRow ? ledgerRow.scaffold_tier : builtin || ffAlert ? 1 : 0,
      gloss:
        ledgerRow?.zh_core_gloss ||
        builtin?.zh ||
        ffAlert?.actualMeaning ||
        `点击查词：${surface}`,
      etymology:
        ledgerRow?.spoken_counterpart ??
        builtin?.etymology ??
        (builtin?.reading ? `读音：${builtin.reading}` : null),
      falseFriend:
        ledgerRow?.false_friend_note ??
        builtin?.falseFriend ??
        ffAlert?.actualMeaning ??
        null,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const chosen: StudyTarget[] = [];
  const usedLemmas = new Set<string>();
  const occupied: CharRange[] = [];

  for (const cand of candidates) {
    if (chosen.length >= maxTargets) break;
    const key = cand.lemma.toLowerCase();
    if (usedLemmas.has(key)) continue;
    if (
      occupied.some(
        ([s, e]) => !(cand.endCp <= s || cand.startCp >= e)
      )
    ) {
      continue;
    }
    usedLemmas.add(key);
    occupied.push([cand.startCp, cand.endCp]);
    chosen.push({
      lemma: cand.lemma,
      charRange: [cand.startCp, cand.endCp],
      scaffoldTier: cand.tier,
      inlineGloss: cand.gloss,
      mcqChoices: [],
      etymologyOrTransfer: cand.etymology,
      falseFriendNote: cand.falseFriend,
    });
  }

  chosen.sort((a, b) => a.charRange[0] - b.charRange[0]);
  return chosen;
}

function estimateSentenceDurationSec(text: string, lang: CoreLang): number {
  const trimmed = text.trim();
  if (!trimmed) return 2.5;
  if (lang === "ja") {
    return Number(Math.max(2.5, Math.min(18, trimmed.length / 5.2)).toFixed(1));
  }
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  return Number(Math.max(2.5, Math.min(20, words / 2.4)).toFixed(1));
}

function buildLocalPulseSummary(
  title: string,
  paragraphs: string[],
  lang: CoreLang,
  domain: Domain,
  targets: StudyTarget[]
): { coreThesis: string; causalChain: string[]; worthReadingReason: string } {
  const langLabel = lang === "ja" ? "日语" : lang === "de" ? "德语" : "英语";
  const domainLabel =
    domain === "ai" ? "AI 前沿" : domain === "politics" ? "国际政经" : "金融宏观";
  const keyTerms = Array.from(new Set(targets.map((t) => t.lemma))).slice(0, 4);
  const firstSnippet = (paragraphs[0] ?? title).slice(0, 110);
  const coreThesis = `${langLabel}${domainLabel}精读《${title}》：共 ${paragraphs.length} 段${
    keyTerms.length > 0 ? `，聚焦 ${keyTerms.join(" / ")} 等核心概念` : ""
  }。`;
  const causalChain = [
    `首段切入：${firstSnippet}${firstSnippet.length >= 110 ? "…" : ""}`,
    paragraphs.length > 1
      ? `正文展开：共 ${paragraphs.length} 段结构化论述，已生成句法标注与点词释义`
      : "单段精读：支持逐句句法拆解、点词查词与语音朗读",
    keyTerms.length > 0
      ? `核心词汇：${keyTerms.join("、")}`
      : "支持任意点词查询与实时中文翻译",
  ];
  return {
    coreThesis,
    causalChain,
    worthReadingReason: `已于本地完成结构化分段与句法分析，适合离线精读与听读练习。`,
  };
}

// ---------------------------------------------------------------------------
// 6. Main Local Article Parser -> StudyArticleRow + StudyBundle
// ---------------------------------------------------------------------------

export interface ParseLocalArticleInput {
  articleId?: string;
  userId?: string;
  title?: string;
  rawText: string;
  originalUrl?: string | null;
  publisher?: string;
  lang?: BundleLang | "auto";
  domain?: Domain | "auto";
  ingestOrigin?: IngestOrigin;
  hasLocalPdf?: boolean;
  isPinned?: boolean;
  lexicalLedger?: LexicalLedgerRow[];
  publishedAt?: string;
}

export function parseLocalArticleToBundle(input: ParseLocalArticleInput): {
  article: StudyArticleRow;
  bundle: StudyBundle;
} {
  const articleId = input.articleId ?? makeUuid();
  const userId = input.userId ?? USER_ID ?? DEFAULT_USER_ID;
  const nowIso = input.publishedAt ?? new Date().toISOString();

  const rawParagraphs = splitParagraphs(input.rawText);
  const safeParagraphs =
    rawParagraphs.length > 0
      ? rawParagraphs
      : [input.title?.trim() || "Imported reading passage."];

  const fullBody = safeParagraphs.join("\n\n");
  const resolvedCoreLang: CoreLang =
    input.lang && input.lang !== "auto" && input.lang !== "tri_relay"
      ? input.lang
      : detectLanguage(fullBody);
  const bundleLang: BundleLang =
    input.lang === "tri_relay" ? "tri_relay" : resolvedCoreLang;

  const title =
    input.title?.trim() ||
    safeParagraphs[0].slice(0, 72).replace(/\s+$/, "") ||
    "导入文章";
  const domain: Domain =
    input.domain && input.domain !== "auto"
      ? input.domain
      : detectDomain(title, fullBody);

  const ledgerByLemma = new Map<string, LexicalLedgerRow>();
  for (const row of input.lexicalLedger ?? []) {
    if (row.lang !== resolvedCoreLang) continue;
    ledgerByLemma.set(row.lemma.toLowerCase(), row);
    for (const sf of row.surface_forms) {
      ledgerByLemma.set(sf.toLowerCase(), row);
    }
  }

  let audioCursor = 0;
  let sentenceCounter = 0;
  const allTargets: StudyTarget[] = [];

  const paragraphs: StudyParagraph[] = safeParagraphs.map((paraText, pIdx) => {
    const pid = `p${pIdx + 1}`;
    const paraStart = Number(audioCursor.toFixed(1));
    const rawSentences = splitSentences(paraText, resolvedCoreLang);
    const sentences: StudySentence[] = rawSentences.map((sentText) => {
      sentenceCounter += 1;
      const sid = `s${sentenceCounter}`;
      const dur = estimateSentenceDurationSec(sentText, resolvedCoreLang);
      const sStart = Number(audioCursor.toFixed(1));
      audioCursor += dur;
      const sEnd = Number(audioCursor.toFixed(1));

      const { xray, jaDeMorphology } = buildDeterministicXrayAndMorphology(
        sentText,
        resolvedCoreLang
      );
      const targets = buildSentenceTargets(
        sentText,
        resolvedCoreLang,
        ledgerByLemma,
        3
      );
      allTargets.push(...targets);

      const glossHint = targets
        .filter((t) => !t.inlineGloss.startsWith("点击查词："))
        .slice(0, 3)
        .map((t) => `${t.lemma}（${t.inlineGloss}）`)
        .join("；");

      return {
        sid,
        audioStartSec: sStart,
        audioEndSec: sEnd,
        rawText: sentText,
        zhTranslation: glossHint
          ? `关键词参考：${glossHint}`
          : "点击句子下方「译文」可联网翻译此句，或点击任意单词查看释义。",
        xray,
        targets,
        jaDeMorphology,
      };
    });

    const paraEnd = Number(Math.max(paraStart + 1, audioCursor).toFixed(1));
    return {
      pid,
      isFoldedL1Concept: false,
      foldedSummaryZh: null,
      audioStartSec: paraStart,
      audioEndSec: paraEnd,
      sentences,
      inlineAssets: [],
    };
  });

  const totalDurationSec = Number(Math.max(5, audioCursor).toFixed(1));
  const pulse = buildLocalPulseSummary(
    title,
    safeParagraphs,
    resolvedCoreLang,
    domain,
    allTargets
  );

  let publisher = input.publisher?.trim() || "";
  if (!publisher && input.originalUrl && /^https?:\/\//i.test(input.originalUrl)) {
    try {
      publisher = new URL(input.originalUrl).hostname.replace(/^www\./i, "");
    } catch {
      publisher = "手动导入";
    }
  }
  if (!publisher) {
    publisher = input.hasLocalPdf ? "本地 PDF 文档" : "本地导入";
  }

  const isPinned = input.isPinned ?? true;

  const article: StudyArticleRow = {
    id: articleId,
    user_id: userId,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "L2_BUNDLE",
    ingest_origin: input.ingestOrigin ?? "bookmarklet",
    lang: bundleLang,
    domain,
    title,
    original_url: input.originalUrl ?? null,
    pulse_summary_zh: {
      thesis: pulse.coreThesis,
      causal_chain: pulse.causalChain,
      worth_reading_reason: pulse.worthReadingReason,
    },
    r2_bundle_key: `users/${userId}/bundles/${articleId}/bundle.v1.json`,
    r2_audio_key: null,
    audio_duration_sec: totalDurationSec,
    is_pinned: isPinned,
    read_status: "unread",
    published_at: nowIso,
    expires_at: isPinned
      ? null
      : new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    created_at: nowIso,
  };

  const bundle: StudyBundle = {
    bundleVersion: "1.0",
    articleId,
    lang: bundleLang,
    renderMode: "FULL_ARTICLE",
    domain,
    title,
    sourceMeta: {
      publisher,
      publishedAt: nowIso,
      originalUrl: input.originalUrl ?? null,
      hasLocalPdf: Boolean(input.hasLocalPdf),
    },
    executivePulse: {
      coreThesis: pulse.coreThesis,
      causalChain: pulse.causalChain,
      knownConceptsFolded: [],
    },
    audioTrack: null,
    paragraphs,
    triLingualRelayAttach: null,
  };

  return { article, bundle };
}

export interface QueuedPcCaptureInput {
  articleId?: string;
  userId?: string;
  url?: string;
  title?: string;
  text?: string;
  lang?: CoreLang | "auto";
  domain?: Domain | "auto";
  publishedAt?: string;
}

/**
 * Builds a clean, lightweight queued capture (`deep_analysis_status: "queued"`)
 * for PC Pass 0 + 2-Pass LLM + TTS recomputation.
 * Deliberately omits MyMemory fake sentence translations and synthetic MCQ distractors.
 */
export function buildQueuedCaptureArticleAndBundle(
  input: QueuedPcCaptureInput
): {
  article: StudyArticleRow;
  bundle: StudyBundle;
} {
  const articleId = input.articleId ?? makeUuid();
  const userId = input.userId ?? USER_ID ?? DEFAULT_USER_ID;
  const nowIso = input.publishedAt ?? new Date().toISOString();
  const cleanUrl = input.url?.trim() || null;
  const cleanText = input.text?.trim() || "";

  let hostname = "移动端采集";
  if (cleanUrl && /^https?:\/\//i.test(cleanUrl)) {
    try {
      hostname = new URL(cleanUrl).hostname.replace(/^www\./i, "");
    } catch {
      hostname = "移动端采集";
    }
  }

  const rawParagraphs = cleanText ? splitParagraphs(cleanText) : [];
  const safeParagraphs =
    rawParagraphs.length > 0
      ? rawParagraphs
      : [
          cleanUrl
            ? `Queued URL for PC deep analysis: ${cleanUrl}`
            : input.title?.trim() || "Queued capture for PC deep analysis.",
        ];

  const fullBody = safeParagraphs.join("\n\n");
  const resolvedLang: CoreLang =
    input.lang && input.lang !== "auto"
      ? input.lang
      : detectLanguage(cleanText || input.title || "");
  const title =
    input.title?.trim() ||
    (rawParagraphs[0]
      ? rawParagraphs[0].slice(0, 72).replace(/\s+$/, "")
      : cleanUrl
      ? `${hostname} 待解析文章`
      : "待深度解析文章");
  const domain: Domain =
    input.domain && input.domain !== "auto"
      ? input.domain
      : detectDomain(title, fullBody);

  let audioCursor = 0;
  let sentenceCounter = 0;

  const paragraphs: StudyParagraph[] = safeParagraphs.map((paraText, pIdx) => {
    const pid = `p${pIdx + 1}`;
    const paraStart = Number(audioCursor.toFixed(1));
    const rawSentences = splitSentences(paraText, resolvedLang);
    const sentences: StudySentence[] = rawSentences.map((sentText) => {
      sentenceCounter += 1;
      const sid = `s${sentenceCounter}`;
      const dur = estimateSentenceDurationSec(sentText, resolvedLang);
      const sStart = Number(audioCursor.toFixed(1));
      audioCursor += dur;
      const sEnd = Number(audioCursor.toFixed(1));

      return {
        sid,
        audioStartSec: sStart,
        audioEndSec: sEnd,
        rawText: sentText,
        zhTranslation: "",
        translationStatus: "pending",
        xray: {
          subjectRanges: [],
          verbRanges: [],
          objectRanges: [],
          dimClauseRanges: [],
          syntaxArcs: [],
        },
        targets: [],
        jaDeMorphology: null,
        contextualNotes: [],
      };
    });
    const paraEnd = Number(Math.max(paraStart + 1, audioCursor).toFixed(1));
    return {
      pid,
      isFoldedL1Concept: false,
      foldedSummaryZh: null,
      audioStartSec: paraStart,
      audioEndSec: paraEnd,
      sentences,
      inlineAssets: [],
    };
  });

  const totalDurationSec = Number(Math.max(5, audioCursor).toFixed(1));
  const queuedThesis =
    "已加入电脑端深度解析队列（Pass 0 词典预注 + 双通道精讲 + 原声配音），完成后将自动热更新。";

  const article: StudyArticleRow = {
    id: articleId,
    user_id: userId,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "L2_BUNDLE",
    ingest_origin: cleanUrl && !cleanText ? "manual_url" : "bookmarklet",
    lang: resolvedLang,
    domain,
    title,
    original_url: cleanUrl,
    pulse_summary_zh: {
      thesis: queuedThesis,
      causal_chain: [],
      worth_reading_reason: "等待电脑端深度解析完成后自动同步 v1.1 精读包。",
    },
    r2_bundle_key: null,
    r2_audio_key: null,
    audio_duration_sec: totalDurationSec,
    is_pinned: true,
    read_status: "unread",
    published_at: nowIso,
    expires_at: null,
    created_at: nowIso,
    bundle_updated_at: null,
    deep_analysis_status: "queued",
  };

  const bundle: StudyBundle = {
    bundleVersion: "1.0",
    articleId,
    lang: resolvedLang,
    renderMode: "FULL_ARTICLE",
    domain,
    title,
    sourceMeta: {
      publisher: hostname,
      publishedAt: nowIso,
      originalUrl: cleanUrl,
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis: queuedThesis,
      causalChain: [],
      knownConceptsFolded: [],
    },
    audioTrack: null,
    paragraphs,
    triLingualRelayAttach: null,
  };

  return { article, bundle };
}

// ---------------------------------------------------------------------------
// 7. Real Web Article URL Fetcher (CapacitorHttp on Android, r.jina.ai fallback on Web)
// ---------------------------------------------------------------------------

export interface ExtractedWebArticle {
  ok: boolean;
  url: string;
  title: string;
  text: string;
  paragraphs: string[];
  lang: CoreLang;
  domain: Domain;
  sourceName: string;
  error?: string;
}

function extractArxivId(url: string): string | null {
  const m =
    /(?:arxiv\.org\/(?:abs|pdf|html)\/|ar5iv(?:\.labs\.arxiv\.org)?\/html\/)(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(
      url
    );
  return m ? m[1] : null;
}

function extractReadableFromHtml(
  html: string,
  url: string
): { title: string; paragraphs: string[]; sourceName: string } {
  let hostname = "网页文章";
  try {
    hostname = new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    // Ignore
  }

  if (typeof DOMParser === "undefined") {
    const stripped = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, "\n");
    const paras = splitParagraphs(stripped).filter((p) => p.length >= 24);
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    return {
      title: titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : hostname,
      paragraphs: paras.slice(0, 60),
      sourceName: hostname,
    };
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  const ogTitle =
    doc
      .querySelector('meta[property="og:title"], meta[name="twitter:title"]')
      ?.getAttribute("content")
      ?.trim() ?? "";
  const h1Title = doc.querySelector("h1.ltx_title, article h1, main h1, h1")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  const docTitle = doc.title?.replace(/\s+/g, " ").trim() ?? "";
  const title = h1Title || ogTitle || docTitle || hostname;

  const ogSite =
    doc
      .querySelector('meta[property="og:site_name"]')
      ?.getAttribute("content")
      ?.trim() ?? "";
  const sourceName = ogSite || hostname;

  // Strip non-content elements
  for (const el of Array.from(
    doc.querySelectorAll(
      "script, style, noscript, iframe, svg, nav, footer, header, aside, form, button, .advertisement, .ad, [role='navigation'], [role='banner'], [role='complementary']"
    )
  )) {
    el.remove();
  }

  const candidateSelectors = [
    "article",
    ".ltx_document",
    "main",
    '[role="main"]',
    ".article-body",
    ".post-content",
    ".entry-content",
    "#content",
  ];
  let root: Element | null = null;
  let bestLen = 0;
  for (const sel of candidateSelectors) {
    const found = doc.querySelector(sel);
    if (found) {
      const len = (found.textContent ?? "").trim().length;
      if (len > bestLen) {
        bestLen = len;
        root = found;
      }
    }
  }
  const container = root ?? doc.body;
  const paragraphs: string[] = [];
  const seen = new Set<string>();

  if (container) {
    for (const pEl of Array.from(container.querySelectorAll("p, .ltx_p, blockquote"))) {
      if (pEl.closest("figcaption")) continue;
      const text = (pEl.textContent ?? "").replace(/\s+/g, " ").trim();
      const minLen = /[\u3040-\u30ff\u4e00-\u9fff]/.test(text) ? 14 : 28;
      if (text.length >= minLen && !seen.has(text)) {
        seen.add(text);
        paragraphs.push(text);
      }
      if (paragraphs.length >= 60) break;
    }
  }

  return { title, paragraphs, sourceName };
}

function extractReadableFromJinaMarkdown(
  md: string,
  url: string
): { title: string; paragraphs: string[]; sourceName: string } {
  let hostname = "网页文章";
  try {
    hostname = new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    // Ignore
  }
  const titleMatch = /^Title:\s*(.+)$/m.exec(md);
  const title = titleMatch ? titleMatch[1].trim() : hostname;
  const contentIdx = md.indexOf("Markdown Content:");
  const body = contentIdx >= 0 ? md.slice(contentIdx + "Markdown Content:".length) : md;
  const paragraphs = body
    .split(/\n\s*\n+/)
    .map((blk) =>
      blk
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/^#+\s*/gm, "")
        .replace(/[*_`>]/g, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter((p) => {
      const minLen = /[\u3040-\u30ff\u4e00-\u9fff]/.test(p) ? 14 : 32;
      return p.length >= minLen && !/^https?:\/\//.test(p);
    })
    .slice(0, 50);

  return { title, paragraphs, sourceName: hostname };
}

export async function fetchAndExtractWebArticle(
  rawUrl: string
): Promise<ExtractedWebArticle> {
  const url = rawUrl.trim();
  let sourceName = "网页文章";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        url,
        title: url,
        text: "",
        paragraphs: [],
        lang: "en",
        domain: "finance",
        sourceName,
        error: "请输入以 https:// 或 http:// 开头的有效网页链接。",
      };
    }
    sourceName = parsed.hostname.replace(/^www\./i, "");
  } catch {
    return {
      ok: false,
      url,
      title: url,
      text: "",
      paragraphs: [],
      lang: "en",
      domain: "finance",
      sourceName,
      error: "网页链接格式无效，请检查后重试。",
    };
  }

  const arxivId = extractArxivId(url);
  const candidateUrls: string[] = arxivId
    ? [
        `https://arxiv.org/html/${arxivId}`,
        `https://ar5iv.labs.arxiv.org/html/${arxivId}`,
        url,
      ]
    : [url];

  // 1. Direct fetch (CapacitorHttp on native Android = zero CORS; fetch on web)
  for (const targetUrl of candidateUrls) {
    try {
      const res = await crossOriginHttpGet(targetUrl, { timeoutMs: 12_000 });
      if (res.status >= 200 && res.status < 300 && res.text.length > 200) {
        const extracted = extractReadableFromHtml(res.text, targetUrl);
        if (extracted.paragraphs.length > 0) {
          const joined = extracted.paragraphs.join("\n\n");
          return {
            ok: true,
            url,
            title: extracted.title,
            text: joined,
            paragraphs: extracted.paragraphs,
            lang: detectLanguage(joined),
            domain: arxivId ? "ai" : detectDomain(extracted.title, joined),
            sourceName: arxivId ? "arXiv" : extracted.sourceName,
          };
        }
      }
    } catch {
      // Try next URL or Jina Reader fallback
    }
  }

  // 2. Fallback via CORS-friendly readable extractor (Jina Reader)
  try {
    const jinaTarget = arxivId ? `https://arxiv.org/abs/${arxivId}` : url;
    const jinaRes = await crossOriginHttpGet(`https://r.jina.ai/${jinaTarget}`, {
      headers: { Accept: "text/plain" },
      timeoutMs: 14_000,
    });
    if (jinaRes.status >= 200 && jinaRes.status < 300 && jinaRes.text.length > 150) {
      const extracted = extractReadableFromJinaMarkdown(jinaRes.text, url);
      if (extracted.paragraphs.length > 0) {
        const joined = extracted.paragraphs.join("\n\n");
        return {
          ok: true,
          url,
          title: extracted.title,
          text: joined,
          paragraphs: extracted.paragraphs,
          lang: detectLanguage(joined),
          domain: arxivId ? "ai" : detectDomain(extracted.title, joined),
          sourceName: arxivId ? "arXiv" : extracted.sourceName,
        };
      }
    }
  } catch {
    // Handled gracefully below
  }

  return {
    ok: false,
    url,
    title: sourceName,
    text: "",
    paragraphs: [],
    lang: "en",
    domain: arxivId ? "ai" : "finance",
    sourceName,
    error:
      "该网页受付费墙、防爬虫或跨域限制，暂无法直接抓取正文；建议复制全文后切换「粘贴正文」导入。",
  };
}

// ---------------------------------------------------------------------------
// 8. Real Live RSS Feed Puller (EN / JA / DE)
// ---------------------------------------------------------------------------

export interface CuratedRssFeed {
  name: string;
  lang: CoreLang;
  domain: Domain;
  url: string;
}

export const CURATED_LIVE_RSS_FEEDS: CuratedRssFeed[] = [
  // English
  {
    name: "BBC Business",
    lang: "en",
    domain: "finance",
    url: "https://feeds.bbci.co.uk/news/business/rss.xml",
  },
  {
    name: "Federal Reserve FEDS Notes",
    lang: "en",
    domain: "finance",
    url: "https://www.federalreserve.gov/feeds/feds_notes.xml",
  },
  {
    name: "IMF Blog",
    lang: "en",
    domain: "finance",
    url: "https://www.imf.org/en/News/RSS",
  },
  {
    name: "arXiv cs.AI & cs.CL",
    lang: "en",
    domain: "ai",
    url: "https://rss.arxiv.org/rss/cs.AI+cs.CL",
  },
  // Japanese
  {
    name: "NHK ニュース",
    lang: "ja",
    domain: "politics",
    url: "https://www.nhk.or.jp/rss/news/cat0.xml",
  },
  {
    name: "日本銀行 What's New",
    lang: "ja",
    domain: "finance",
    url: "https://www.boj.or.jp/rss/whatsnew.xml",
  },
  {
    name: "Zenn AI",
    lang: "ja",
    domain: "ai",
    url: "https://zenn.dev/topics/ai/feed",
  },
  // German
  {
    name: "Tagesschau ARD",
    lang: "de",
    domain: "politics",
    url: "https://www.tagesschau.de/infoservices/alle-meldungen-100~rss2.xml",
  },
  {
    name: "Heise Online",
    lang: "de",
    domain: "ai",
    url: "https://www.heise.de/rss/heise-atom.xml",
  },
  {
    name: "DW Nachrichten",
    lang: "de",
    domain: "politics",
    url: "https://rss.dw.com/xml/rss-de-all",
  },
];

export interface LiveRssPullResult {
  items: Array<{ article: StudyArticleRow; bundle: StudyBundle }>;
  fetchedFeeds: number;
  failedFeeds: number;
  error?: string;
}

interface ParsedFeedEntry {
  title: string;
  link: string;
  description: string;
  publishedAt: string;
}

function stripHtmlTags(raw: string): string {
  if (!raw) return "";
  if (typeof DOMParser !== "undefined" && raw.includes("<")) {
    try {
      const doc = new DOMParser().parseFromString(raw, "text/html");
      return (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim();
    } catch {
      // Fallback regex
    }
  }
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function parseRssXmlEntries(xmlText: string, maxPerFeed = 2): ParsedFeedEntry[] {
  const entries: ParsedFeedEntry[] = [];
  if (!xmlText.trim()) return entries;

  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(xmlText, "text/xml");
      const nodes = Array.from(doc.querySelectorAll("item, entry"));
      for (const node of nodes.slice(0, maxPerFeed)) {
        const title = stripHtmlTags(
          node.querySelector("title")?.textContent ?? ""
        );
        const linkEl = node.querySelector("link");
        const link =
          (linkEl?.getAttribute("href") || linkEl?.textContent || "").trim();
        const descRaw =
          node.querySelector("content\\:encoded, content, description, summary")
            ?.textContent ?? "";
        const description = stripHtmlTags(descRaw);
        const pubRaw =
          node.querySelector("pubDate, published, updated, dc\\:date")
            ?.textContent ?? "";
        const parsedMs = Date.parse(pubRaw);
        const publishedAt = Number.isFinite(parsedMs)
          ? new Date(parsedMs).toISOString()
          : new Date().toISOString();
        if (title) {
          entries.push({ title, link, description, publishedAt });
        }
      }
      if (entries.length > 0) return entries;
    } catch {
      // Fall through to regex parser
    }
  }

  // Regex fallback for non-XML-compliant feeds
  const itemRe = /<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi;
  const blocks = xmlText.match(itemRe) ?? [];
  for (const blk of blocks.slice(0, maxPerFeed)) {
    const title = stripHtmlTags(
      /<title[^>]*>([\s\S]*?)<\/title>/i.exec(blk)?.[1] ?? ""
    );
    const link =
      /<link[^>]*href=["']([^"']+)["']/i.exec(blk)?.[1] ??
      /<link[^>]*>([\s\S]*?)<\/link>/i.exec(blk)?.[1]?.trim() ??
      "";
    const desc = stripHtmlTags(
      /<(?:description|summary|content)[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i.exec(
        blk
      )?.[1] ?? ""
    );
    if (title) {
      entries.push({
        title,
        link,
        description: desc,
        publishedAt: new Date().toISOString(),
      });
    }
  }
  return entries;
}

async function fetchSingleRssFeed(
  feed: CuratedRssFeed
): Promise<ParsedFeedEntry[]> {
  // On native Android, CapacitorHttp fetches XML directly with zero CORS.
  try {
    const res = await crossOriginHttpGet(feed.url, {
      headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
      timeoutMs: 8000,
    });
    if (res.status >= 200 && res.status < 300 && res.text.length > 80) {
      const parsed = parseRssXmlEntries(res.text, 2);
      if (parsed.length > 0) return parsed;
    }
  } catch {
    // On desktop browsers CORS may block XML; try rss2json bridge
  }

  if (!Capacitor.isNativePlatform()) {
    const bridgeUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(
      feed.url
    )}`;
    const res = await crossOriginHttpGet(bridgeUrl, { timeoutMs: 8000 });
    const data = res.json as {
      status?: string;
      items?: Array<{
        title?: string;
        link?: string;
        description?: string;
        content?: string;
        pubDate?: string;
      }>;
    } | null;
    if (data?.status === "ok" && Array.isArray(data.items)) {
      return data.items.slice(0, 2).map((it) => {
        const ms = it.pubDate ? Date.parse(it.pubDate) : NaN;
        return {
          title: stripHtmlTags(it.title ?? ""),
          link: (it.link ?? "").trim(),
          description: stripHtmlTags(it.content || it.description || ""),
          publishedAt: Number.isFinite(ms)
            ? new Date(ms).toISOString()
            : new Date().toISOString(),
        };
      }).filter((e) => e.title.length > 0);
    }
  }

  throw new Error(`Feed fetch failed: ${feed.name}`);
}

export async function pullLiveRssArticles(options?: {
  langFilter?: CoreLang | "all";
  maxItems?: number;
  lexicalLedger?: LexicalLedgerRow[];
  existingUrls?: Set<string>;
}): Promise<LiveRssPullResult> {
  const langFilter = options?.langFilter ?? "all";
  const maxItems = options?.maxItems ?? 6;
  const existingUrls = options?.existingUrls ?? new Set<string>();

  const selectedFeeds =
    langFilter === "all"
      ? CURATED_LIVE_RSS_FEEDS.filter((_, idx) =>
          [0, 3, 4, 6, 7, 8].includes(idx)
        )
      : CURATED_LIVE_RSS_FEEDS.filter((f) => f.lang === langFilter);

  const settled = await Promise.allSettled(
    selectedFeeds.map(async (feed) => ({
      feed,
      entries: await fetchSingleRssFeed(feed),
    }))
  );

  let fetchedFeeds = 0;
  let failedFeeds = 0;
  const items: Array<{ article: StudyArticleRow; bundle: StudyBundle }> = [];
  const seenLinks = new Set<string>(existingUrls);

  for (const res of settled) {
    if (res.status === "rejected") {
      failedFeeds += 1;
      continue;
    }
    fetchedFeeds += 1;
    const { feed, entries } = res.value;
    for (const entry of entries) {
      if (items.length >= maxItems) break;
      const dedupKey = entry.link || `${feed.lang}:${entry.title}`;
      if (seenLinks.has(dedupKey)) continue;
      seenLinks.add(dedupKey);

      const bodyText =
        entry.description && entry.description.length >= 30
          ? `${entry.title}\n\n${entry.description}`
          : entry.title;

      const parsed = parseLocalArticleToBundle({
        title: entry.title,
        rawText: bodyText,
        originalUrl: entry.link || null,
        publisher: feed.name,
        lang: feed.lang,
        domain: feed.domain,
        ingestOrigin: "auto_feed",
        isPinned: false,
        lexicalLedger: options?.lexicalLedger,
        publishedAt: entry.publishedAt,
      });
      items.push(parsed);
    }
  }

  return {
    items,
    fetchedFeeds,
    failedFeeds,
    error:
      items.length === 0 && fetchedFeeds === 0
        ? "当前网络无法拉取实时订阅源，已保留本地离线文章。"
        : undefined,
  };
}

// ---------------------------------------------------------------------------
// 9. Real Client-Side PDF Text Extraction (pdfjs-dist + pure-TS stream fallback)
// ---------------------------------------------------------------------------

export interface ExtractedPdfResult {
  ok: boolean;
  title: string;
  text: string;
  paragraphs: string[];
  pageCount: number;
  lang: CoreLang;
  domain: Domain;
  error?: string;
}

async function readBlobToUint8Array(file: File | Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        resolve(new Uint8Array());
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed reading PDF"));
    reader.readAsArrayBuffer(file);
  });
}

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\")
    .replace(/\\([0-7]{1,3})/g, (_, oct: string) =>
      String.fromCharCode(parseInt(oct, 8))
    );
}

async function inflateBytesBestEffort(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined") return null;
  for (const format of ["deflate", "deflate-raw"] as const) {
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      void writer.write(copy);
      void writer.close();
      const reader = ds.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      if (out.byteLength > 0) return out;
    } catch {
      // Try next format
    }
  }
  return null;
}

async function extractPdfTextPureTsFallback(
  bytes: Uint8Array
): Promise<string[]> {
  const latin1 = new TextDecoder("latin1").decode(bytes);
  const textChunks: string[] = [latin1];

  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm: RegExpExecArray | null;
  let streamCount = 0;
  while ((sm = streamRe.exec(latin1)) !== null && streamCount < 60) {
    streamCount += 1;
    const rawStr = sm[1];
    const rawBytes = new Uint8Array(rawStr.length);
    for (let i = 0; i < rawStr.length; i++) {
      rawBytes[i] = rawStr.charCodeAt(i) & 0xff;
    }
    const inflated = await inflateBytesBestEffort(rawBytes);
    if (inflated) {
      textChunks.push(new TextDecoder("latin1").decode(inflated));
    }
  }

  const lines: string[] = [];
  for (const chunk of textChunks) {
    const tjRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
    let tm: RegExpExecArray | null;
    while ((tm = tjRe.exec(chunk)) !== null) {
      const s = decodePdfLiteralString(tm[1]).trim();
      if (s.length >= 2) lines.push(s);
    }
    const arrRe = /\[([^\]]+)\]\s*TJ/g;
    let am: RegExpExecArray | null;
    while ((am = arrRe.exec(chunk)) !== null) {
      const parts: string[] = [];
      const litRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let lm: RegExpExecArray | null;
      while ((lm = litRe.exec(am[1])) !== null) {
        parts.push(decodePdfLiteralString(lm[1]));
      }
      const joined = parts.join("").trim();
      if (joined.length >= 2) lines.push(joined);
    }
  }

  if (lines.length === 0) return [];
  const combined = lines.join(" ").replace(/\s+/g, " ").trim();
  return splitParagraphs(combined);
}

export async function extractTextFromPdf(
  file: File | Blob,
  explicitFilename?: string
): Promise<ExtractedPdfResult> {
  const fileName =
    explicitFilename ||
    (typeof File !== "undefined" && file instanceof File
      ? file.name
      : "document.pdf");
  const baseTitle = fileName.replace(/\.pdf$/i, "").trim() || "PDF 文档";

  let bytes: Uint8Array;
  try {
    bytes = await readBlobToUint8Array(file);
  } catch {
    return {
      ok: false,
      title: baseTitle,
      text: "",
      paragraphs: [],
      pageCount: 0,
      lang: "en",
      domain: "ai",
      error: "读取 PDF 文件失败，请重新选择文件。",
    };
  }

  const header = new TextDecoder("latin1").decode(bytes.subarray(0, 16)).trimStart();
  if (!header.startsWith("%PDF")) {
    return {
      ok: false,
      title: baseTitle,
      text: "",
      paragraphs: [],
      pageCount: 0,
      lang: "en",
      domain: "ai",
      error: "文件不是有效的 PDF 格式（缺少 %PDF 文件头）。",
    };
  }

  // Path A: Real multi-page extraction via pdfjs-dist (code-split dynamic import)
  let pageCount = 0;
  let extractedTitle = baseTitle;
  const paragraphs: string[] = [];

  if (bytes.byteLength >= 64) {
    try {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (
        pdfjs.GlobalWorkerOptions &&
        !pdfjs.GlobalWorkerOptions.workerSrc &&
        typeof Worker !== "undefined"
      ) {
        try {
          pdfjs.GlobalWorkerOptions.workerSrc = new URL(
            "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
            import.meta.url
          ).toString();
        } catch {
          // Worker URL optional in legacy build
        }
      }

      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        useSystemFonts: true,
        disableFontFace: true,
      });
      const pdfDoc = await loadingTask.promise;
      pageCount = pdfDoc.numPages;

      try {
        const meta = await pdfDoc.getMetadata();
        const infoTitle =
          meta?.info && typeof meta.info === "object" && "Title" in meta.info
            ? String((meta.info as { Title?: unknown }).Title ?? "").trim()
            : "";
        if (infoTitle && infoTitle.length >= 3) {
          extractedTitle = infoTitle;
        }
      } catch {
        // Metadata optional
      }

      const maxPages = Math.min(pageCount, 40);
      for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
        const page = await pdfDoc.getPage(pageNo);
        const content = await page.getTextContent();
        let currentPara = "";
        let lastY: number | null = null;

        for (const item of content.items) {
          if (!("str" in item)) continue;
          const str = item.str;
          const transform = "transform" in item ? item.transform : null;
          const curY = Array.isArray(transform) && typeof transform[5] === "number"
            ? transform[5]
            : null;
          const lineJump =
            lastY !== null && curY !== null && Math.abs(lastY - curY) > 18;

          if (lineJump && currentPara.trim().length >= 24) {
            paragraphs.push(currentPara.replace(/\s+/g, " ").trim());
            currentPara = "";
          }

          currentPara += str;
          if ("hasEOL" in item && item.hasEOL) {
            currentPara += " ";
          }
          if (curY !== null) {
            lastY = curY;
          }
        }
        const tail = currentPara.replace(/\s+/g, " ").trim();
        if (tail.length >= 16) {
          paragraphs.push(tail);
        }
      }

      await pdfDoc.cleanup().catch(() => undefined);
      await loadingTask.destroy().catch(() => undefined);
    } catch {
      // Fall through to pure-TS PDF stream parser
    }
  }

  // Path B: Pure-TS PDF stream extractor fallback
  if (paragraphs.length === 0) {
    const fallbackParas = await extractPdfTextPureTsFallback(bytes);
    paragraphs.push(...fallbackParas);
    if (pageCount === 0 && paragraphs.length > 0) {
      pageCount = 1;
    }
  }

  const cleanedParagraphs = splitParagraphs(paragraphs.join("\n\n")).filter(
    (p) => p.length >= 12
  );

  if (cleanedParagraphs.length === 0) {
    return {
      ok: false,
      title: extractedTitle,
      text: "",
      paragraphs: [],
      pageCount,
      lang: "en",
      domain: "ai",
      error:
        "未能从该 PDF 提取到可选中文字（可能是纯图片扫描件或受保护文档），建议复制文本后使用「粘贴正文」导入。",
    };
  }

  const joined = cleanedParagraphs.join("\n\n");
  return {
    ok: true,
    title: extractedTitle,
    text: joined,
    paragraphs: cleanedParagraphs,
    pageCount: Math.max(1, pageCount),
    lang: detectLanguage(joined),
    domain: detectDomain(extractedTitle, joined),
  };
}

// ---------------------------------------------------------------------------
// 10. Real Any-Word Dictionary Lookup & Online Translation
// ---------------------------------------------------------------------------

export interface WordLookupResult {
  word: string;
  lemma: string;
  lang: CoreLang;
  phonetic?: string;
  reading?: string;
  partOfSpeech?: string;
  zhGloss: string;
  enDef?: string;
  example?: string;
  audioUrl?: string;
  jlpt?: string;
  falseFriendNote?: string | null;
  etymologyOrTransfer?: string | null;
  scaffoldTier?: ScaffoldTier;
  inLedger: boolean;
  source: DictLookupSource;
}

/**
 * v3.1: MyMemory sentence translation is deprecated for new captures;
 * PC Worker LLM 2-pass bundles and `/api/articles/{id}/translate-sentence` replace it.
 */
export const MYMEMORY_SENTENCE_TRANSLATION_DEPRECATED = true;

/**
 * @deprecated Use Worker LLM translation (`api.postTranslateSentence`) or PC-computed StudyBundle v1.1 translations.
 * Kept for legacy fallback compatibility; pass `{ allowLegacyMyMemory: false }` to disable MyMemory network calls.
 */
export async function translateTextOnline(
  text: string,
  lang: CoreLang,
  options?: { allowLegacyMyMemory?: boolean }
): Promise<string | null> {
  if (options?.allowLegacyMyMemory === false) {
    return null;
  }
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  const clipped = cleaned.slice(0, 450);
  const isSingleWord = !/\s/.test(clipped);

  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
      clipped
    )}&langpair=${encodeURIComponent(lang)}|zh-CN`;
    const res = await crossOriginHttpGet(url, { timeoutMs: 7000 });
    if (res.status < 200 || res.status >= 300) return null;
    const data = res.json as {
      responseData?: { translatedText?: string };
      responseStatus?: number;
      matches?: Array<{
        segment?: string;
        translation?: string;
        match?: number;
      }>;
    } | null;

    const isCleanCandidate = (cand: string): boolean => {
      if (!cand) return false;
      if (cand.toUpperCase().includes("MYMEMORY WARNING")) return false;
      if (cand.toLowerCase() === clipped.toLowerCase()) return false;
      return true;
    };

    if (isSingleWord && Array.isArray(data?.matches)) {
      const exactMatch = data.matches.find((m) => {
        const seg = (m.segment ?? "").trim().toLowerCase();
        const tr = (m.translation ?? "").trim();
        return (
          seg === clipped.toLowerCase() &&
          isCleanCandidate(tr) &&
          tr.length <= 18
        );
      });
      if (exactMatch?.translation) {
        return exactMatch.translation.trim();
      }
    }

    const translated = data?.responseData?.translatedText?.trim() ?? "";
    if (!isCleanCandidate(translated)) {
      return null;
    }

    // Guard against MyMemory returning noisy multi-word community TM segments for a single word
    if (isSingleWord) {
      const topSeg = data?.matches?.[0]?.segment?.trim() ?? "";
      const topSegWordCount = topSeg ? topSeg.split(/\s+/).length : 1;
      if (
        translated.length > 14 ||
        /[。！？!?]/.test(translated) ||
        (topSegWordCount >= 3 && (data?.matches?.[0]?.match ?? 0) < 0.9)
      ) {
        return null;
      }
    }

    return translated;
  } catch {
    return null;
  }
}

export async function lookupWordDefinition(
  rawWord: string,
  lang: CoreLang,
  lexicalLedger?: LexicalLedgerRow[],
  options?: { isOffline?: boolean }
): Promise<WordLookupResult> {
  const cleanedWord = rawWord
    .trim()
    .replace(/^["'“”‘’([{【「『]+|["'“”‘’)\]}】」』.,;:!?。！？、]+$/g, "");
  const lemma = normalizeLemma(cleanedWord, lang) || cleanedWord;
  const lowerKey = lang === "ja" ? lemma : lemma.toLowerCase();
  const cacheKey = `${lang}:${lowerKey}`;

  // 1. Check user's personal lexicalLedger first
  const ledgerHit = (lexicalLedger ?? []).find(
    (row) =>
      row.lang === lang &&
      (row.lemma.toLowerCase() === lemma.toLowerCase() ||
        row.surface_forms.some(
          (sf) => sf.toLowerCase() === cleanedWord.toLowerCase()
        ))
  );
  if (ledgerHit) {
    return {
      word: cleanedWord,
      lemma: ledgerHit.lemma,
      lang,
      zhGloss: ledgerHit.zh_core_gloss,
      etymologyOrTransfer: ledgerHit.spoken_counterpart,
      falseFriendNote: ledgerHit.false_friend_note,
      scaffoldTier: ledgerHit.scaffold_tier,
      inLedger: true,
      source: "ledger",
    };
  }

  // 2. Check built-in compact offline dictionary
  const builtin =
    lang === "ja"
      ? BUILTIN_DICT_JA[cleanedWord] ?? BUILTIN_DICT_JA[lemma]
      : lang === "de"
      ? BUILTIN_DICT_DE[cleanedWord.toLowerCase()] ?? BUILTIN_DICT_DE[lowerKey]
      : BUILTIN_DICT_EN[cleanedWord.toLowerCase()] ?? BUILTIN_DICT_EN[lowerKey];
  if (builtin) {
    return {
      word: cleanedWord,
      lemma,
      lang,
      phonetic: builtin.phonetic,
      reading: builtin.reading,
      partOfSpeech: builtin.pos,
      zhGloss: builtin.zh,
      enDef: builtin.enDef,
      etymologyOrTransfer: builtin.etymology ?? null,
      falseFriendNote: builtin.falseFriend ?? null,
      inLedger: false,
      source: "builtin",
    };
  }

  // 3. Check persistent local dict cache
  const cache = await loadDictCache();
  const cached = cache[cacheKey];
  if (cached) {
    return {
      ...cached,
      word: cleanedWord,
      inLedger: false,
    };
  }

  // 4. Live free HTTPS dictionary + translation APIs
  //    On native Android (CapacitorHttp = zero CORS), use dictionaryapi.dev / jisho.org directly.
  //    On desktop/mobile Web browser, use CORS-enabled Wiktionary REST + MyMemory to avoid CORS console errors.
  if (!options?.isOffline) {
    const isNative = Capacitor.isNativePlatform();

    if (lang === "en") {
      const dictPromise = isNative
        ? crossOriginHttpGet(
            `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(
              lowerKey
            )}`,
            { timeoutMs: 6500 }
          )
        : crossOriginHttpGet(
            `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(
              lowerKey
            )}`,
            { timeoutMs: 6500 }
          );

      const [dictSettled, zhSettled] = await Promise.allSettled([
        dictPromise,
        translateTextOnline(lemma, "en"),
      ]);

      let phonetic: string | undefined;
      let audioUrl: string | undefined;
      let partOfSpeech: string | undefined;
      let enDef: string | undefined;
      let example: string | undefined;

      if (
        dictSettled.status === "fulfilled" &&
        dictSettled.value.status >= 200 &&
        dictSettled.value.status < 300
      ) {
        if (isNative && Array.isArray(dictSettled.value.json)) {
          const entry = dictSettled.value.json[0] as {
            phonetic?: string;
            phonetics?: Array<{ text?: string; audio?: string }>;
            meanings?: Array<{
              partOfSpeech?: string;
              definitions?: Array<{ definition?: string; example?: string }>;
            }>;
          } | undefined;
          if (entry) {
            phonetic =
              entry.phonetic ||
              entry.phonetics?.find((p) => p.text)?.text ||
              undefined;
            audioUrl =
              entry.phonetics?.find((p) => p.audio && p.audio.startsWith("http"))
                ?.audio || undefined;
            const firstMeaning = entry.meanings?.[0];
            partOfSpeech = firstMeaning?.partOfSpeech;
            enDef = firstMeaning?.definitions?.[0]?.definition;
            example = firstMeaning?.definitions?.[0]?.example;
          }
        } else if (!isNative && dictSettled.value.json) {
          const payload = dictSettled.value.json as {
            en?: Array<{
              partOfSpeech?: string;
              definitions?: Array<{ definition?: string }>;
            }>;
          };
          const enSection = payload.en?.[0];
          if (enSection) {
            partOfSpeech = enSection.partOfSpeech;
            const rawDef = enSection.definitions?.[0]?.definition ?? "";
            enDef = stripHtmlTags(rawDef).slice(0, 140) || undefined;
          }
        }
      }

      const zhGloss =
        zhSettled.status === "fulfilled" && zhSettled.value
          ? zhSettled.value
          : enDef
          ? enDef.slice(0, 90)
          : "";

      if (zhGloss || enDef) {
        const entry: DictCacheEntry = {
          word: cleanedWord,
          lemma,
          lang,
          phonetic,
          partOfSpeech,
          zhGloss: zhGloss || enDef || cleanedWord,
          enDef,
          example,
          audioUrl,
          falseFriendNote: null,
          etymologyOrTransfer: enDef ? `英英释义：${enDef}` : null,
          source: enDef
            ? isNative
              ? "dictionaryapi"
              : "wiktionary"
            : "mymemory",
          cachedAt: new Date().toISOString(),
        };
        await putDictCacheEntry(cacheKey, entry);
        return { ...entry, inLedger: false };
      }
    } else if (lang === "ja") {
      const jaDictPromise = isNative
        ? crossOriginHttpGet(
            `https://jisho.org/api/v1/search/words?keyword=${encodeURIComponent(
              cleanedWord
            )}`,
            { timeoutMs: 7000 }
          )
        : crossOriginHttpGet(
            `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(
              cleanedWord
            )}`,
            { timeoutMs: 6500 }
          );

      const [jishoSettled, zhSettled] = await Promise.allSettled([
        jaDictPromise,
        translateTextOnline(cleanedWord, "ja"),
      ]);

      let reading: string | undefined;
      let jlpt: string | undefined;
      let partOfSpeech: string | undefined;
      let enDef: string | undefined;

      if (
        jishoSettled.status === "fulfilled" &&
        jishoSettled.value.status >= 200 &&
        jishoSettled.value.status < 300
      ) {
        if (isNative) {
          const payload = jishoSettled.value.json as {
            data?: Array<{
              jlpt?: string[];
              japanese?: Array<{ word?: string; reading?: string }>;
              senses?: Array<{
                english_definitions?: string[];
                parts_of_speech?: string[];
              }>;
            }>;
          } | null;
          const top = payload?.data?.[0];
          if (top) {
            reading = top.japanese?.[0]?.reading;
            jlpt = top.jlpt?.[0]?.toUpperCase();
            partOfSpeech = top.senses?.[0]?.parts_of_speech?.[0];
            enDef = top.senses?.[0]?.english_definitions?.slice(0, 4).join("; ");
          }
        } else if (jishoSettled.value.json) {
          const payload = jishoSettled.value.json as {
            ja?: Array<{
              partOfSpeech?: string;
              definitions?: Array<{ definition?: string }>;
            }>;
          };
          const jaSection = payload.ja?.[0];
          if (jaSection) {
            partOfSpeech = jaSection.partOfSpeech;
            const rawDef = jaSection.definitions?.[0]?.definition ?? "";
            enDef = stripHtmlTags(rawDef).slice(0, 140) || undefined;
          }
        }
      }

      const zhGloss =
        zhSettled.status === "fulfilled" && zhSettled.value
          ? zhSettled.value
          : enDef || "";

      if (zhGloss || enDef || reading) {
        const ff = FALSE_FRIENDS_JA[cleanedWord]?.actualMeaning ?? null;
        const entry: DictCacheEntry = {
          word: cleanedWord,
          lemma,
          lang,
          reading,
          jlpt,
          partOfSpeech,
          zhGloss: zhGloss || enDef || cleanedWord,
          enDef,
          falseFriendNote: ff,
          etymologyOrTransfer: reading
            ? `读音：${reading}${jlpt ? ` · ${jlpt}` : ""}`
            : null,
          source: reading || enDef ? (isNative ? "jisho" : "wiktionary") : "mymemory",
          cachedAt: new Date().toISOString(),
        };
        await putDictCacheEntry(cacheKey, entry);
        return { ...entry, inLedger: false };
      }
    } else if (lang === "de") {
      const [wiktSettled, zhSettled] = await Promise.allSettled([
        crossOriginHttpGet(
          `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(
            cleanedWord
          )}`,
          { timeoutMs: 7000 }
        ),
        translateTextOnline(cleanedWord, "de"),
      ]);

      let partOfSpeech: string | undefined;
      let enDef: string | undefined;

      if (
        wiktSettled.status === "fulfilled" &&
        wiktSettled.value.status >= 200 &&
        wiktSettled.value.status < 300
      ) {
        const payload = wiktSettled.value.json as {
          de?: Array<{
            partOfSpeech?: string;
            definitions?: Array<{ definition?: string }>;
          }>;
        } | null;
        const deSection = payload?.de?.[0];
        if (deSection) {
          partOfSpeech = deSection.partOfSpeech;
          const rawDef = deSection.definitions?.[0]?.definition ?? "";
          enDef = stripHtmlTags(rawDef).slice(0, 140) || undefined;
        }
      }

      const zhGloss =
        zhSettled.status === "fulfilled" && zhSettled.value
          ? zhSettled.value
          : enDef || "";

      if (zhGloss || enDef) {
        const ff = FALSE_FRIENDS_DE[cleanedWord]?.actualMeaning ?? null;
        const entry: DictCacheEntry = {
          word: cleanedWord,
          lemma,
          lang,
          partOfSpeech,
          zhGloss: zhGloss || enDef || cleanedWord,
          enDef,
          falseFriendNote: ff,
          etymologyOrTransfer: enDef ? `释义参考：${enDef}` : null,
          source: enDef ? "wiktionary" : "mymemory",
          cachedAt: new Date().toISOString(),
        };
        await putDictCacheEntry(cacheKey, entry);
        return { ...entry, inLedger: false };
      }
    }
  }

  // 5. Offline heuristic fallback (compound splits / false-friend hints)
  const ffFallback =
    lang === "ja"
      ? FALSE_FRIENDS_JA[cleanedWord]?.actualMeaning ?? null
      : lang === "de"
      ? FALSE_FRIENDS_DE[cleanedWord]?.actualMeaning ?? null
      : null;

  let compoundHint: string | null = null;
  if (lang === "de" && cleanedWord.length >= 8) {
    const low = cleanedWord.toLowerCase();
    const parts = DE_COMPOUND_PARTS.filter(([stem]) => low.includes(stem)).map(
      ([stem, zh]) => `${stem}(${zh})`
    );
    if (parts.length > 0) {
      compoundHint = `复合词构词：${parts.slice(0, 3).join(" + ")}`;
    }
  }

  return {
    word: cleanedWord,
    lemma,
    lang,
    zhGloss:
      ffFallback ||
      compoundHint ||
      (options?.isOffline
        ? "当前处于离线模式，联网后点击可自动获取词典释义"
        : `暂未查到「${cleanedWord}」的词典释义，可加入生词本稍后复习`),
    falseFriendNote: ffFallback,
    etymologyOrTransfer: compoundHint,
    inLedger: false,
    source: "heuristic",
  };
}
