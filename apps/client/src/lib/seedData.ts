import {
  DEFAULT_USER_ID,
  type CharRange,
  type CommuteFlagRow,
  type DashboardMetricsResponse,
  type DossierRow,
  type LexicalLedgerRow,
  type StudyArticleRow,
  type StudyBundle,
  type ThesisCardRow,
} from "@polyglot-intel/contracts";

export interface KanaCatalogEntry {
  kana: string;
  katakana: string;
  romaji: string;
  row: string;
}

// Complete 92-character Gojuon catalog (46 Hiragana + 46 Katakana = 92)
const GOJUON_BASE: Array<[string, string, string, string]> = [
  ["あ", "ア", "a", "a"],
  ["い", "イ", "i", "a"],
  ["う", "ウ", "u", "a"],
  ["え", "エ", "e", "a"],
  ["お", "オ", "o", "a"],
  ["か", "カ", "ka", "ka"],
  ["き", "キ", "ki", "ka"],
  ["く", "ク", "ku", "ka"],
  ["け", "ケ", "ke", "ka"],
  ["こ", "コ", "ko", "ka"],
  ["さ", "サ", "sa", "sa"],
  ["し", "シ", "shi", "sa"],
  ["す", "ス", "su", "sa"],
  ["せ", "セ", "se", "sa"],
  ["そ", "ソ", "so", "sa"],
  ["た", "タ", "ta", "ta"],
  ["ち", "チ", "chi", "ta"],
  ["つ", "ツ", "tsu", "ta"],
  ["て", "テ", "te", "ta"],
  ["と", "ト", "to", "ta"],
  ["な", "ナ", "na", "na"],
  ["に", "ニ", "ni", "na"],
  ["ぬ", "ヌ", "nu", "na"],
  ["ね", "ネ", "ne", "na"],
  ["の", "ノ", "no", "na"],
  ["は", "ハ", "ha", "ha"],
  ["ひ", "ヒ", "hi", "ha"],
  ["ふ", "フ", "fu", "ha"],
  ["へ", "ヘ", "he", "ha"],
  ["ほ", "ホ", "ho", "ha"],
  ["ま", "マ", "ma", "ma"],
  ["み", "ミ", "mi", "ma"],
  ["む", "ム", "mu", "ma"],
  ["め", "メ", "me", "ma"],
  ["も", "モ", "mo", "ma"],
  ["や", "ヤ", "ya", "ya"],
  ["ゆ", "ユ", "yu", "ya"],
  ["よ", "ヨ", "yo", "ya"],
  ["ら", "ラ", "ra", "ra"],
  ["り", "リ", "ri", "ra"],
  ["る", "ル", "ru", "ra"],
  ["れ", "レ", "re", "ra"],
  ["ろ", "ロ", "ro", "ra"],
  ["わ", "ワ", "wa", "wa"],
  ["を", "ヲ", "wo", "wa"],
  ["ん", "ン", "n", "wa"],
];

export const KANA_92_CATALOG: string[] = [
  ...GOJUON_BASE.map(([h]) => h),
  ...GOJUON_BASE.map(([, k]) => k),
];

export const KANA_92_METADATA: KanaCatalogEntry[] = GOJUON_BASE.map(
  ([kana, katakana, romaji, row]) => ({
    kana,
    katakana,
    romaji,
    row,
  })
);

export const DE_PHONEMES_24_CATALOG: string[] = [
  "ie",
  "ei",
  "eu",
  "äu",
  "ch",
  "sch",
  "sp",
  "st",
  "ä",
  "ö",
  "ü",
  "ß",
  "z",
  "v",
  "w",
  "qu",
  "pf",
  "tz",
  "ck",
  "ng",
  "ig",
  "tion",
  "ung",
  "heit",
];

function spanOf(text: string, substring: string): CharRange {
  const start = text.indexOf(substring);
  if (start < 0) return [0, 0];
  return [start, start + substring.length];
}

const NOW = new Date();
const HOURS_AGO = (h: number) =>
  new Date(NOW.getTime() - h * 3600 * 1000).toISOString();
const HOURS_FROM_NOW = (h: number) =>
  new Date(NOW.getTime() + h * 3600 * 1000).toISOString();

export const SEED_ARTICLE_FINANCE_ID = "11111111-1111-4111-8111-111111111101";
export const SEED_ARTICLE_AI_ID = "11111111-1111-4111-8111-111111111102";
export const SEED_ARTICLE_DIGEST_ID = "11111111-1111-4111-8111-111111111103";
export const SEED_ARTICLE_DE_ID = "11111111-1111-4111-8111-111111111104";

export const SEED_ARTICLES: StudyArticleRow[] = [
  {
    id: SEED_ARTICLE_FINANCE_ID,
    user_id: DEFAULT_USER_ID,
    source_id: null,
    same_event_cluster_id: "cluster-ust-liquidity-01",
    funnel_stage: "L2_BUNDLE",
    ingest_origin: "auto_feed",
    lang: "en",
    domain: "finance",
    title: "Treasury Yield Repricing and Overnight Repo Plumbing",
    original_url: "https://example.com/finance/treasury-repricing",
    pulse_summary_zh: {
      thesis: "美债拍卖尾部走阔反映一级交易商资产负债表承压，并非单纯通胀预期反弹。",
      causal_chain: [
        "拍卖出现明显尾部走阔 (wider tail)",
        "一级交易商缩减资产负债表承接空间",
        "季末隔夜回购利率边际收紧",
      ],
      worth_reading_reason: "揭示流动性管道摩擦与长端收益率溢价的微观机制。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_FINANCE_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_FINANCE_ID}/narration.opus`,
    audio_duration_sec: 48,
    is_pinned: false,
    read_status: "unread",
    published_at: HOURS_AGO(2),
    expires_at: HOURS_FROM_NOW(70),
    created_at: HOURS_AGO(2),
  },
  {
    id: SEED_ARTICLE_AI_ID,
    user_id: DEFAULT_USER_ID,
    source_id: null,
    same_event_cluster_id: "cluster-sparse-attn-02",
    funnel_stage: "L2_BUNDLE",
    ingest_origin: "manual_pdf",
    lang: "en",
    domain: "ai",
    title: "Block-Sparse Attention Routing for Long-Context Inference",
    original_url: "https://arxiv.org/abs/2601.04192",
    pulse_summary_zh: {
      thesis: "分块稀疏路由在保留关键上下文召回的同时将 KV 显存访问降低至亚线性级别。",
      causal_chain: [
        "标准自注意力在超长窗口面临二次方内存带宽瓶颈",
        "轻量路由头筛选高显著性 KV 块",
        "长程推理吞吐提升且端到端延迟显著下降",
      ],
      worth_reading_reason: "附带无 CUDA 依赖的直觉公式与结构图解析。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_AI_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_AI_ID}/narration.opus`,
    audio_duration_sec: 54,
    is_pinned: true,
    read_status: "in_progress",
    published_at: HOURS_AGO(5),
    expires_at: null,
    created_at: HOURS_AGO(5),
  },
  {
    id: SEED_ARTICLE_DIGEST_ID,
    user_id: DEFAULT_USER_ID,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "MORNING_DIGEST",
    ingest_origin: "auto_feed",
    lang: "tri_relay",
    domain: "finance",
    title: "晨间受控词表电台：美联储缩表与东京长端利率联动",
    original_url: null,
    pulse_summary_zh: {
      thesis: "96% 已知词汇基底叠加 12 个半熟词循环复现，串联美日欧宏观脉络。",
      causal_chain: [
        "美国长端期限溢价外溢至亚洲债市",
        "日银国债购买缩减引发收益率曲线重定价",
        "欧洲工业补贴框架重塑能源密集型资本支出",
      ],
      worth_reading_reason: "每日通勤 3 分钟受控词表无痛听读闭环。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DIGEST_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/briefings/morning_radio.opus`,
    audio_duration_sec: 36,
    is_pinned: false,
    read_status: "fluency_loop",
    published_at: HOURS_AGO(1),
    expires_at: HOURS_FROM_NOW(71),
    created_at: HOURS_AGO(1),
  },
  {
    id: SEED_ARTICLE_DE_ID,
    user_id: DEFAULT_USER_ID,
    source_id: null,
    same_event_cluster_id: "cluster-eu-industrial-04",
    funnel_stage: "L1_PULSE",
    ingest_origin: "auto_feed",
    lang: "de",
    domain: "politics",
    title: "Europäische Industriepolitik zwischen Subvention und Haushaltsdisziplin",
    original_url: "https://example.com/politics/eu-industriepolitik",
    pulse_summary_zh: {
      thesis: "德国在欧盟产业补贴与债务刹车之间面临结构性两难。",
      causal_chain: [
        "成员国财政空间分化加剧单边补贴竞争",
        "联合工业基金议案受限于财政纪律框架",
      ],
      worth_reading_reason: "德语框架结构 (Satzklammer) 与复合词高密度训练样本。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DE_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DE_ID}/narration.opus`,
    audio_duration_sec: 28,
    is_pinned: false,
    read_status: "unread",
    published_at: HOURS_AGO(8),
    expires_at: HOURS_FROM_NOW(64),
    created_at: HOURS_AGO(8),
  },
];

const FIN_S1 =
  "Treasury yields climbed sharply after the auction cleared with a wider tail than dealers anticipated.";
const FIN_S2 =
  "Primary dealers pared balance-sheet risk as overnight repo funding tightened into quarter-end.";

const AI_S1 =
  "Standard scaled dot-product attention incurs quadratic memory overhead across long context windows.";
const AI_S2 =
  "Block-sparse routing prunes low-salience key-value blocks before softmax normalization.";

const DIGEST_S1 =
  "Tighter repo liquidity entrenched higher term premia while Tokyo bond desks repriced duration risk.";

const DE_S1 =
  "Die Bundesregierung hat ein neues Subventionsprogramm für die Halbleiterindustrie im Haushaltsausschuss eingebracht.";

const FIN_DE_HEADLINE =
  "Die Anleiherenditen sind nach der Auktion deutlich gestiegen";

export const SEED_BUNDLES_BY_ID: Record<string, StudyBundle> = {
  [SEED_ARTICLE_FINANCE_ID]: {
    bundleVersion: "1.0",
    articleId: SEED_ARTICLE_FINANCE_ID,
    lang: "en",
    renderMode: "FULL_ARTICLE",
    domain: "finance",
    title: "Treasury Yield Repricing and Overnight Repo Plumbing",
    sourceMeta: {
      publisher: "Financial Times",
      publishedAt: HOURS_AGO(2),
      originalUrl: "https://example.com/finance/treasury-repricing",
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis: "美债拍卖尾部走阔表明做市商资产负债表承压，从而推高期限溢价。",
      causalChain: [
        "国债拍卖尾部走阔 (wider tail)",
        "一级交易商削减资产负债表风险敞口",
        "季末隔夜回购融资收紧",
      ],
      knownConceptsFolded: ["yield_curve", "primary_dealer"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_FINANCE_ID}/narration.opus`,
      durationSec: 48,
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 0,
        audioEndSec: 24,
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 24,
            rawText: FIN_S1,
            zhTranslation: "在美债拍卖以大于交易商预期的尾部利差成交后，美债收益率大幅攀升。",
            xray: {
              subjectRanges: [spanOf(FIN_S1, "Treasury yields")],
              verbRanges: [spanOf(FIN_S1, "climbed")],
              objectRanges: [],
              dimClauseRanges: [spanOf(FIN_S1, "after the auction cleared with a wider tail than dealers anticipated")],
              syntaxArcs: [
                {
                  fromRange: spanOf(FIN_S1, "climbed"),
                  toRange: spanOf(FIN_S1, "after the auction cleared"),
                  label: "时间状语从句修饰攀升时机",
                  kind: "modifier",
                },
              ],
            },
            targets: [
              {
                lemma: "tail",
                charRange: spanOf(FIN_S1, "tail"),
                scaffoldTier: 0,
                inlineGloss: "（拍卖）尾部利差：最高中标收益率与预期发行前收益率之差",
                mcqChoices: [],
                etymologyOrTransfer: "美债拍卖微观结构术语：尾差越大说明承接需求越弱",
                falseFriendNote: "非字面“尾巴”，金融语境特指 Auction Tail",
              },
              {
                lemma: "anticipate",
                charRange: spanOf(FIN_S1, "anticipated"),
                scaffoldTier: 2,
                inlineGloss: "预期；抢跑定价",
                mcqChoices: ["预期定价", "事后追偿"],
                etymologyOrTransfer: "ante- (提前) + capere (抓取) -> 提前计价",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p2",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 24,
        audioEndSec: 48,
        sentences: [
          {
            sid: "s2",
            audioStartSec: 24,
            audioEndSec: 48,
            rawText: FIN_S2,
            zhTranslation: "随着隔夜回购融资在季末趋紧，一级交易商削减了资产负债表风险敞口。",
            xray: {
              subjectRanges: [spanOf(FIN_S2, "Primary dealers")],
              verbRanges: [spanOf(FIN_S2, "pared")],
              objectRanges: [spanOf(FIN_S2, "balance-sheet risk")],
              dimClauseRanges: [spanOf(FIN_S2, "as overnight repo funding tightened into quarter-end")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "pare",
                charRange: spanOf(FIN_S2, "pared"),
                scaffoldTier: 1,
                inlineGloss: "削减；逐步剥离",
                mcqChoices: ["削减仓位", "成对匹配"],
                etymologyOrTransfer: "勿与 pair（配对）混淆",
                falseFriendNote: "pare（削减）与 pair（成对）同音不同义",
              },
              {
                lemma: "repo",
                charRange: spanOf(FIN_S2, "repo"),
                scaffoldTier: 3,
                inlineGloss: "回购协议（短期抵押融资）",
                mcqChoices: [],
                etymologyOrTransfer: "repurchase agreement 缩写",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
    ],
    triLingualRelayAttach: {
      jaAtomic: {
        headline: "米長期金利が急上昇し、国債入札の不調が意識された",
        audioStartSec: 48,
        audioEndSec: 56,
        bunsetsuTokens: [
          { surface: "米長期金利", reading: "べいちょうききんり", gloss: "美债长端利率", hideFurigana: false },
          { surface: "が", reading: null, gloss: "主格助词", hideFurigana: true },
          { surface: "急上昇", reading: "きゅうじょうしょう", gloss: "急剧上升", hideFurigana: false },
          { surface: "した", reading: null, gloss: "过去助动词", hideFurigana: true },
        ],
        verbLego: [
          { surface: "意識された", bricks: ["意識", "する", "れる(被动)", "た(过去)"], meaningZh: "被市场意识到/计价" },
        ],
        falseFriends: [
          { term: "不調", misleadingZh: "不调和", actualMeaning: "拍卖/销售表现疲软" },
        ],
        activatedKana: ["き", "ゆ", "う"],
      },
      deAtomic: {
        headline: FIN_DE_HEADLINE,
        audioStartSec: 56,
        audioEndSec: 64,
        compoundSplits: [
          { word: "Anleiherenditen", parts: ["Anleihe (债券)", "Renditen (收益率)"], meaningZh: "债券收益率" },
        ],
        satzklammerArc: {
          auxRange: spanOf(FIN_DE_HEADLINE, "sind"),
          verbEndRange: spanOf(FIN_DE_HEADLINE, "gestiegen"),
          label: "Satzklammer: sind ... gestiegen (完成时框架)",
        },
        activatedPhonemes: ["ei", "ie", "st"],
      },
    },
  },
  [SEED_ARTICLE_AI_ID]: {
    bundleVersion: "1.0",
    articleId: SEED_ARTICLE_AI_ID,
    lang: "en",
    renderMode: "FULL_ARTICLE",
    domain: "ai",
    title: "Block-Sparse Attention Routing for Long-Context Inference",
    sourceMeta: {
      publisher: "arXiv cs.LG",
      publishedAt: HOURS_AGO(5),
      originalUrl: "https://arxiv.org/abs/2601.04192",
      hasLocalPdf: true,
    },
    executivePulse: {
      coreThesis: "通过轻量分块路由过滤低权重 KV 块，长上下文推理延迟大幅降低。",
      causalChain: [
        "传统稠密注意力受限于 O(N²) 显存带宽",
        "路由头在 Softmax 前剪枝低显著性块",
        "长文档推理解码速度成倍提升",
      ],
      knownConceptsFolded: ["scaled_dot_product_attention", "kv_cache"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_AI_ID}/narration.opus`,
      durationSec: 54,
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: true,
        foldedSummaryZh: "已折叠熟知前置概念：标准缩放点积注意力与 KV Cache O(N²) 开销",
        audioStartSec: 0,
        audioEndSec: 22,
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 22,
            rawText: AI_S1,
            zhTranslation: "标准缩放点积注意力在长上下文窗口中会产生二次方级别的内存开销。",
            xray: {
              subjectRanges: [spanOf(AI_S1, "Standard scaled dot-product attention")],
              verbRanges: [spanOf(AI_S1, "incurs")],
              objectRanges: [spanOf(AI_S1, "quadratic memory overhead")],
              dimClauseRanges: [spanOf(AI_S1, "across long context windows")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "incur",
                charRange: spanOf(AI_S1, "incurs"),
                scaffoldTier: 1,
                inlineGloss: "招致；产生（成本/开销）",
                mcqChoices: ["招致开销", "治愈修复"],
                etymologyOrTransfer: "in- (向内) + currere (跑) -> 撞上/招致",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p2",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 22,
        audioEndSec: 54,
        sentences: [
          {
            sid: "s2",
            audioStartSec: 22,
            audioEndSec: 54,
            rawText: AI_S2,
            zhTranslation: "分块稀疏路由在 Softmax 归一化之前剪枝低显著性的键值块。",
            xray: {
              subjectRanges: [spanOf(AI_S2, "Block-sparse routing")],
              verbRanges: [spanOf(AI_S2, "prunes")],
              objectRanges: [spanOf(AI_S2, "low-salience key-value blocks")],
              dimClauseRanges: [spanOf(AI_S2, "before softmax normalization")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "prune",
                charRange: spanOf(AI_S2, "prunes"),
                scaffoldTier: 1,
                inlineGloss: "剪枝；裁剪冗余计算分支",
                mcqChoices: ["剪枝裁剪", "预先填充"],
                etymologyOrTransfer: "原义修剪果树枝叶，ML 中特指参数/通道剪枝",
                falseFriendNote: null,
              },
              {
                lemma: "salience",
                charRange: spanOf(AI_S2, "low-salience"),
                scaffoldTier: 0,
                inlineGloss: "显著性；注意力权重重要性",
                mcqChoices: [],
                etymologyOrTransfer: "salire (跳跃) -> 跳出来的特征 -> 显著性",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [
          {
            assetId: "fig_sparse_router",
            kind: "figure",
            label: "Figure 1: Block-Sparse KV Router Architecture",
            r2ImageKey: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_AI_ID}/figures/fig_sparse_router.webp`,
            svgFormula: null,
            audioIntuitionZh: "图1展示路由头先对KV块做粗粒度打分，只把前20%高相关块送入精算，从而绕过显存墙。",
          },
          {
            assetId: "eq_sparse_attn",
            kind: "formula",
            label: "Equation (2): Sparse Block Score",
            r2ImageKey: null,
            svgFormula:
              '<svg viewBox="0 0 320 48" xmlns="http://www.w3.org/2000/svg"><text x="12" y="30" fill="#38bdf8" font-family="monospace" font-size="14">Attn_sparse(Q, K_B, V_B) = softmax(Q·K_B^T / √d) · V_B</text></svg>',
            audioIntuitionZh: "该公式用筛选后的子集 K_B 替代全量序列 K，保持缩放因子不变但把计算复杂度降到线性可控范围。",
          },
        ],
      },
    ],
    triLingualRelayAttach: null,
  },
  [SEED_ARTICLE_DIGEST_ID]: {
    bundleVersion: "1.0",
    articleId: SEED_ARTICLE_DIGEST_ID,
    lang: "tri_relay",
    renderMode: "DIGLOT_WEAVE",
    domain: "finance",
    title: "晨间受控词表电台：美联储缩表与东京长端利率联动",
    sourceMeta: {
      publisher: "Polyglot Morning Radio",
      publishedAt: HOURS_AGO(1),
      originalUrl: null,
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis: "以 96% 已知基底词串联美日宏观利率传导，复现半熟词 entrenched 与 repriced。",
      causalChain: [
        "隔夜回购收紧固化高期限溢价",
        "东京债市同步重定价久期风险",
      ],
      knownConceptsFolded: ["duration_risk"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/briefings/morning_radio.opus`,
      durationSec: 36,
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 0,
        audioEndSec: 36,
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 36,
            rawText: DIGEST_S1,
            zhTranslation: "趋紧的回购流动性固化了更高的期限溢价，同时东京债市交易台重定价久期风险。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S1, "Tighter repo liquidity")],
              verbRanges: [spanOf(DIGEST_S1, "entrenched")],
              objectRanges: [spanOf(DIGEST_S1, "higher term premia")],
              dimClauseRanges: [spanOf(DIGEST_S1, "while Tokyo bond desks repriced duration risk")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "entrench",
                charRange: spanOf(DIGEST_S1, "entrenched"),
                scaffoldTier: 1,
                inlineGloss: "使固化；深深确立",
                mcqChoices: ["固化确立", "临时撤退"],
                etymologyOrTransfer: "en- + trench (战壕) -> 筑壕固守",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              diglotTokens: [
                { surface: "Tighter", lang: "en", reading: null, gloss: "更紧的" },
                { surface: "repo", lang: "en", reading: null, gloss: "回购" },
                { surface: "流动性", lang: "zh", reading: null, gloss: null },
                { surface: "entrenched", lang: "en", reading: null, gloss: "固化了" },
                { surface: "高期限溢价", lang: "zh", reading: null, gloss: null },
              ],
            },
          },
        ],
        inlineAssets: [],
      },
    ],
    triLingualRelayAttach: {
      jaAtomic: {
        headline: "日銀の国債買入減額が超長期ゾーンの利回りを押し上げた",
        audioStartSec: 20,
        audioEndSec: 28,
        bunsetsuTokens: [
          { surface: "日銀", reading: "にちぎん", gloss: "日本央行", hideFurigana: true },
          { surface: "の", reading: null, gloss: "属格", hideFurigana: true },
          { surface: "国債買入減額", reading: "こくさいかいいれげんがく", gloss: "缩减购债规模", hideFurigana: false },
          { surface: "が", reading: null, gloss: "主格", hideFurigana: true },
        ],
        verbLego: [
          { surface: "押し上げた", bricks: ["押す", "上げる", "た"], meaningZh: "推高（收益率）" },
        ],
        falseFriends: [],
        activatedKana: ["こ", "く", "さ", "い"],
      },
      deAtomic: null,
    },
  },
  [SEED_ARTICLE_DE_ID]: {
    bundleVersion: "1.0",
    articleId: SEED_ARTICLE_DE_ID,
    lang: "de",
    renderMode: "PULSE_CARD",
    domain: "politics",
    title: "Europäische Industriepolitik zwischen Subvention und Haushaltsdisziplin",
    sourceMeta: {
      publisher: "FAZ",
      publishedAt: HOURS_AGO(8),
      originalUrl: "https://example.com/politics/eu-industriepolitik",
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis: "德国联邦政府在预算委员会提出新的半导体产业补贴方案。",
      causalChain: ["半导体补贴提案进入预算审议", "财政纪律约束引发执政联盟博弈"],
      knownConceptsFolded: ["schuldenbremse"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DE_ID}/narration.opus`,
      durationSec: 28,
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 0,
        audioEndSec: 28,
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 28,
            rawText: DE_S1,
            zhTranslation: "德国联邦政府已向预算委员会提交了一项新的半导体产业补贴计划。",
            xray: {
              subjectRanges: [spanOf(DE_S1, "Die Bundesregierung")],
              verbRanges: [spanOf(DE_S1, "hat"), spanOf(DE_S1, "eingebracht")],
              objectRanges: [spanOf(DE_S1, "ein neues Subventionsprogramm")],
              dimClauseRanges: [spanOf(DE_S1, "im Haushaltsausschuss")],
              syntaxArcs: [
                {
                  fromRange: spanOf(DE_S1, "hat"),
                  toRange: spanOf(DE_S1, "eingebracht"),
                  label: "Satzklammer 框架动词：hat ... eingebracht (提交)",
                  kind: "satzklammer",
                },
              ],
            },
            targets: [
              {
                lemma: "einbringen",
                charRange: spanOf(DE_S1, "eingebracht"),
                scaffoldTier: 0,
                inlineGloss: "提交（议案）；带来",
                mcqChoices: [],
                etymologyOrTransfer: "ein- (入) + bringen (带来)",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Subventionsprogramm",
                  parts: ["Subvention (补贴)", "Programm (计划)"],
                  meaningZh: "补贴计划",
                },
                {
                  word: "Haushaltsausschuss",
                  parts: ["Haushalt (预算)", "Ausschuss (委员会)"],
                  meaningZh: "预算委员会",
                },
              ],
              satzklammerArc: {
                auxRange: spanOf(DE_S1, "hat"),
                verbEndRange: spanOf(DE_S1, "eingebracht"),
                label: "hat ... eingebracht",
              },
              activatedPhonemes: ["sch", "ei", "ung", "tion"],
            },
          },
        ],
        inlineAssets: [],
      },
    ],
    triLingualRelayAttach: null,
  },
};

export const SEED_LEXICAL_LEDGER: LexicalLedgerRow[] = [
  {
    id: "22222222-2222-4222-8222-222222222201",
    user_id: DEFAULT_USER_ID,
    lang: "en",
    lemma: "tail",
    surface_forms: ["tail", "tails"],
    pos_or_kind: "vocab",
    zh_core_gloss: "（美债拍卖）尾部利差",
    spoken_counterpart: "missed by a couple basis points",
    false_friend_note: "非字面“尾巴”，特指 Auction Tail",
    scaffold_tier: 0,
    fsrs_state: 1,
    fsrs_stability: 1.2,
    fsrs_difficulty: 6.2,
    reps: 1,
    lapses: 0,
    last_review_at: HOURS_AGO(10),
    next_review_at: HOURS_FROM_NOW(4),
    fsrs_card_raw: {},
  },
  {
    id: "22222222-2222-4222-8222-222222222202",
    user_id: DEFAULT_USER_ID,
    lang: "en",
    lemma: "pare",
    surface_forms: ["pare", "pared"],
    pos_or_kind: "vocab",
    zh_core_gloss: "削减（仓位/风险敞口）",
    spoken_counterpart: "trim back",
    false_friend_note: "pare（削减）与 pair（配对）同音不同义",
    scaffold_tier: 1,
    fsrs_state: 2,
    fsrs_stability: 4.8,
    fsrs_difficulty: 5.1,
    reps: 3,
    lapses: 0,
    last_review_at: HOURS_AGO(24),
    next_review_at: HOURS_FROM_NOW(12),
    fsrs_card_raw: {},
  },
  {
    id: "22222222-2222-4222-8222-222222222203",
    user_id: DEFAULT_USER_ID,
    lang: "en",
    lemma: "anticipate",
    surface_forms: ["anticipate", "anticipated"],
    pos_or_kind: "vocab",
    zh_core_gloss: "预期；提前定价",
    spoken_counterpart: "price in / expect",
    false_friend_note: null,
    scaffold_tier: 2,
    fsrs_state: 2,
    fsrs_stability: 14.5,
    fsrs_difficulty: 4.0,
    reps: 5,
    lapses: 0,
    last_review_at: HOURS_AGO(48),
    next_review_at: HOURS_FROM_NOW(72),
    fsrs_card_raw: {},
  },
  {
    id: "22222222-2222-4222-8222-222222222204",
    user_id: DEFAULT_USER_ID,
    lang: "en",
    lemma: "repo",
    surface_forms: ["repo"],
    pos_or_kind: "vocab",
    zh_core_gloss: "隔夜回购融资协议",
    spoken_counterpart: "overnight funding",
    false_friend_note: null,
    scaffold_tier: 3,
    fsrs_state: 2,
    fsrs_stability: 38.0,
    fsrs_difficulty: 3.1,
    reps: 8,
    lapses: 0,
    last_review_at: HOURS_AGO(96),
    next_review_at: HOURS_FROM_NOW(240),
    fsrs_card_raw: {},
  },
  {
    id: "22222222-2222-4222-8222-222222222205",
    user_id: DEFAULT_USER_ID,
    lang: "ja",
    lemma: "不調",
    surface_forms: ["不調"],
    pos_or_kind: "vocab",
    zh_core_gloss: "（投标/销量）低迷、不振",
    spoken_counterpart: "いまいちだった",
    false_friend_note: "并非中文“不调和”，而是市场需求疲软",
    scaffold_tier: 1,
    fsrs_state: 2,
    fsrs_stability: 3.6,
    fsrs_difficulty: 5.5,
    reps: 2,
    lapses: 0,
    last_review_at: HOURS_AGO(18),
    next_review_at: HOURS_FROM_NOW(6),
    fsrs_card_raw: {},
  },
  {
    id: "22222222-2222-4222-8222-222222222206",
    user_id: DEFAULT_USER_ID,
    lang: "de",
    lemma: "einbringen",
    surface_forms: ["eingebracht", "einbringen"],
    pos_or_kind: "vocab",
    zh_core_gloss: "向议会/委员会提交议案",
    spoken_counterpart: "auf den Tisch legen",
    false_friend_note: null,
    scaffold_tier: 0,
    fsrs_state: 1,
    fsrs_stability: 1.4,
    fsrs_difficulty: 5.8,
    reps: 1,
    lapses: 0,
    last_review_at: HOURS_AGO(12),
    next_review_at: HOURS_FROM_NOW(3),
    fsrs_card_raw: {},
  },
];

export const SEED_COMMUTE_FLAGS: CommuteFlagRow[] = [
  {
    id: "33333333-3333-4333-8333-333333333301",
    user_id: DEFAULT_USER_ID,
    article_id: SEED_ARTICLE_FINANCE_ID,
    paragraph_id: "p1",
    sentence_id: "s1",
    selected_text: "cleared with a wider tail than dealers anticipated",
    audio_sec: 12.5,
    track_hint: "both",
    voice_memo_r2_key: null,
    voice_memo_transcript: "这里 wider tail 是供给过剩还是交易商故意压价？",
    prewarmed_blue_card: {
      syntax_notes: ["cleared = 拍卖结算成交", "wider tail = 最高中标利率高于预期均值"],
      written_text: "The 10-year auction cleared with a 2.8bp tail.",
      spoken_text: "The 10-year sale tailed badly—dealers wouldn't step up without a concession.",
      false_friends: [
        {
          term: "tail",
          misleadingZh: "尾巴",
          actualMeaning: "拍卖尾部利差（需求偏弱信号）",
        },
      ],
    },
    prewarmed_gold_card: {
      answer_markdown: "一级交易商受 SLR 与季末资产负债表约束，必须要求更大价格折让 (concession) 才愿接盘。",
      causal_points: ["季末合规窗口压缩自营库存额度", "尾部走阔引发二级市场同步重定价"],
      steelman_counter: "若后续非农走弱，长端买盘回流会迅速抹平此次拍卖折让。",
      assumptions: ["二级市场流动性深度未发生永久性恶化"],
    },
    inbox_status: "prewarmed",
    created_at: HOURS_AGO(1),
  },
];

export const SEED_DOSSIERS: DossierRow[] = [
  {
    id: "44444444-4444-4444-8444-444444444401",
    user_id: DEFAULT_USER_ID,
    slug: "us-treasury-liquidity-plumbing",
    title: "美债流动性管道与一级交易商约束",
    domain: "finance",
    evolving_synthesis:
      "国债供给扩张与监管资本约束交织，使拍卖尾部利差与隔夜回购成为长端定价的核心领先指标。",
    updated_at: HOURS_AGO(2),
  },
  {
    id: "44444444-4444-4444-8444-444444444402",
    user_id: DEFAULT_USER_ID,
    slug: "long-context-sparse-attention",
    title: "长上下文稀疏注意力与 KV 显存墙",
    domain: "ai",
    evolving_synthesis:
      "通过动态分块稀疏路由替代全量 KV 扫描，在保留长程检索精度的前提下突破显存带宽瓶颈。",
    updated_at: HOURS_AGO(4),
  },
];

export const SEED_THESIS_CARDS: ThesisCardRow[] = [
  {
    id: "55555555-5555-4555-8555-555555555501",
    user_id: DEFAULT_USER_ID,
    dossier_id: "44444444-4444-4444-8444-444444444401",
    source_article_id: SEED_ARTICLE_FINANCE_ID,
    paragraph_anchor: "p1",
    core_claim: "美债拍卖尾部走阔本质上反映交易商资产负债表容量不足，而非单纯通胀预期抬头。",
    causal_dominoes: [
      "财政部持续发行长端附息国债",
      "一级交易商杠杆率接近季末监管上限",
      "拍卖需更大折让与尾差以吸引真实货币买盘",
    ],
    counter_steelman: "若货币基金从逆回购工具大规模迁出并直接承接短久期国库券，交易商压力可显著缓解。",
    key_foreign_expressions: ["wider tail", "balance-sheet risk", "overnight repo"],
    fsrs_stability: 12.4,
    next_review_at: HOURS_FROM_NOW(36),
    fsrs_card_raw: {},
    exported_md_at: null,
    created_at: HOURS_AGO(2),
  },
  {
    id: "55555555-5555-4555-8555-555555555502",
    user_id: DEFAULT_USER_ID,
    dossier_id: "44444444-4444-4444-8444-444444444402",
    source_article_id: SEED_ARTICLE_AI_ID,
    paragraph_anchor: "p2",
    core_claim: "分块稀疏路由可在 Softmax 前剔除低显著性 KV 块，实现亚线性显存读取延迟。",
    causal_dominoes: [
      "长序列解码的瓶颈在于 HBM 带宽而非算力",
      "轻量路由头保留 top-k 高权重 KV 块",
      "端到端吞吐随上下文增长保持稳定",
    ],
    counter_steelman: "极端多跳检索任务可能被粗粒度块均值稀释信号，需保留少量稠密全局锚点。",
    key_foreign_expressions: ["block-sparse routing", "low-salience", "quadratic memory overhead"],
    fsrs_stability: 8.5,
    next_review_at: HOURS_FROM_NOW(18),
    fsrs_card_raw: {},
    exported_md_at: null,
    created_at: HOURS_AGO(4),
  },
];

export function computeTransferAudit(
  ledger: LexicalLedgerRow[],
  fallback?: DashboardMetricsResponse["transfer_audit"]
): DashboardMetricsResponse["transfer_audit"] {
  const total = ledger.length;
  if (total === 0) {
    return {
      total_lemmas: 0,
      tier3_mastered: 0,
      median_half_life_days: 0,
      cross_lingual_leverage_pct: 0,
    };
  }
  const tier3 = ledger.filter((l) => l.scaffold_tier === 3).length;
  const sortedStab = [...ledger]
    .map((l) => l.fsrs_stability)
    .sort((a, b) => a - b);
  const mid = Math.floor(sortedStab.length / 2);
  const median =
    sortedStab.length % 2 === 0
      ? (sortedStab[mid - 1] + sortedStab[mid]) / 2
      : sortedStab[mid];
  const nonEn = ledger.filter((l) => l.lang !== "en").length;
  const leveragePct = Number(
    ((nonEn / Math.max(1, total)) * 100).toFixed(1)
  );
  return {
    total_lemmas: total,
    tier3_mastered: tier3,
    median_half_life_days: Number(
      (Number.isFinite(median) ? median : fallback?.median_half_life_days ?? 0).toFixed(2)
    ),
    cross_lingual_leverage_pct: leveragePct,
  };
}

export const SEED_DASHBOARD_METRICS: DashboardMetricsResponse = {
  escape_curve: [
    { date: "W-3", coverage_pct: 91.4, articles_sampled: 12, target_95: 95, target_98: 98 },
    { date: "W-2", coverage_pct: 93.2, articles_sampled: 15, target_95: 95, target_98: 98 },
    { date: "W-1", coverage_pct: 94.8, articles_sampled: 18, target_95: 95, target_98: 98 },
    { date: "Now", coverage_pct: 96.1, articles_sampled: 21, target_95: 95, target_98: 98 },
  ],
  scissors_metrics: [
    { date: "W-3", scaffolds_per_1k: 11.8, reading_wpm: 162 },
    { date: "W-2", scaffolds_per_1k: 10.4, reading_wpm: 178 },
    { date: "W-1", scaffolds_per_1k: 8.9, reading_wpm: 194 },
    { date: "Now", scaffolds_per_1k: 7.4, reading_wpm: 212 },
  ],
  concept_heatmap: [
    { lang: "en", domain: "finance", depth_level: 3, count: 14 },
    { lang: "en", domain: "ai", depth_level: 2, count: 11 },
    { lang: "en", domain: "politics", depth_level: 1, count: 6 },
    { lang: "ja", domain: "finance", depth_level: 2, count: 8 },
    { lang: "ja", domain: "ai", depth_level: 1, count: 4 },
    { lang: "ja", domain: "politics", depth_level: 1, count: 3 },
    { lang: "de", domain: "finance", depth_level: 2, count: 5 },
    { lang: "de", domain: "ai", depth_level: 1, count: 2 },
    { lang: "de", domain: "politics", depth_level: 2, count: 7 },
  ],
  transfer_audit: computeTransferAudit(SEED_LEXICAL_LEDGER),
  kana_phonics_matrix: {
    unlocked_kana: ["あ", "い", "う", "え", "お", "か", "き", "く", "さ", "し", "ア", "イ"],
    unlocked_phonemes: ["ei", "ie", "sch", "ch", "st", "ung"],
    total_kana: 92,
    total_phonemes: 24,
  },
};
