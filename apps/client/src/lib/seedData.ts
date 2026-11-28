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
export const SEED_ARTICLE_JA_ID = "11111111-1111-4111-8111-111111111105";

export const SEED_SPARSE_ROUTER_SVG =
  '<svg viewBox="0 0 520 148" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Block-Sparse KV Router Architecture"><rect x="2" y="2" width="516" height="144" rx="10" fill="#faf8f5" stroke="#d6d3cd" stroke-width="1.5"/><rect x="16" y="48" width="92" height="52" rx="8" fill="#eef4fb" stroke="#3b82f6" stroke-width="1.5"/><text x="62" y="70" text-anchor="middle" fill="#1e3a8a" font-family="sans-serif" font-size="11" font-weight="600">Active Query</text><text x="62" y="87" text-anchor="middle" fill="#475569" font-family="monospace" font-size="10">q_t (1 token)</text><line x1="108" y1="74" x2="144" y2="74" stroke="#64748b" stroke-width="1.5"/><polygon points="144,70 152,74 144,78" fill="#64748b"/><rect x="152" y="34" width="122" height="80" rx="8" fill="#fef3c7" stroke="#d97706" stroke-width="1.5"/><text x="213" y="58" text-anchor="middle" fill="#92400e" font-family="sans-serif" font-size="11" font-weight="600">Block Router</text><text x="213" y="75" text-anchor="middle" fill="#78350f" font-family="sans-serif" font-size="10">Score KV Summaries</text><text x="213" y="96" text-anchor="middle" fill="#b45309" font-family="monospace" font-size="10">Top-20% Kept</text><line x1="274" y1="56" x2="314" y2="44" stroke="#16a34a" stroke-width="1.5"/><polygon points="313,40 321,42 315,48" fill="#16a34a"/><line x1="274" y1="92" x2="314" y2="104" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4 3"/><rect x="322" y="20" width="180" height="46" rx="8" fill="#ecfdf5" stroke="#16a34a" stroke-width="1.5"/><text x="412" y="40" text-anchor="middle" fill="#166534" font-family="sans-serif" font-size="11" font-weight="600">Fetch Top-k KV Pages</text><text x="412" y="56" text-anchor="middle" fill="#15803d" font-family="monospace" font-size="10">Sparse Softmax (98% Acc)</text><rect x="322" y="82" width="180" height="46" rx="8" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1.2" stroke-dasharray="4 3"/><text x="412" y="102" text-anchor="middle" fill="#64748b" font-family="sans-serif" font-size="11">Pruned 80% KV Blocks</text><text x="412" y="118" text-anchor="middle" fill="#94a3b8" font-family="sans-serif" font-size="10">Skipped HBM Reads</text></svg>';

export const SEED_FIGURE_SVG_DATA_URIS: Record<string, string> = {
  fig_sparse_router: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    SEED_SPARSE_ROUTER_SVG
  )}`,
};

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
    original_url: "https://www.ft.com/markets",
    pulse_summary_zh: {
      thesis:
        "美债拍卖需求转弱推高长期利率，背后反映的是一级交易商季末承接能力受限，而不只是通胀担忧。",
      causal_chain: [
        "10 年期美债拍卖尾差扩大，市场买盘偏弱",
        "季末监管考核临近，大型银行主动收缩自营仓位",
        "隔夜回购资金趋紧，带动长端收益率同步重估",
      ],
      worth_reading_reason: "清晰拆解美债拍卖与隔夜资金市场的联动逻辑。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_FINANCE_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_FINANCE_ID}/narration.opus`,
    audio_duration_sec: 196,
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
      thesis:
        "分块稀疏路由在推理前先筛选高相关上下文，既保住长文档检索准确率，又大幅降低显存读取开销。",
      causal_chain: [
        "超长文本让标准注意力机制遭遇显存带宽瓶颈",
        "轻量路由模块提前筛掉无关历史文本块",
        "长文档解码速度成倍提升，关键召回几乎不掉点",
      ],
      worth_reading_reason: "附带清晰图解和公式说明，讲透长文本推理加速思路。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_AI_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_AI_ID}/narration.opus`,
    audio_duration_sec: 204,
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
    title: "每日晨读：美债波动如何传导至东京与欧洲市场",
    original_url: null,
    pulse_summary_zh: {
      thesis:
        "3 分钟串联美、日、欧三条财经主线，看懂利率变化如何在全球债市与产业政策之间传导。",
      causal_chain: [
        "美国隔夜资金偏紧，推高长期国债收益率",
        "日本央行温和缩减购债，东京超长端利率顺势上行",
        "欧洲权衡产业补贴与财政规则，资金重新定价各国资产",
      ],
      worth_reading_reason: "篇幅轻快，适合通勤听读热身，同时附带日语原声新闻延伸。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DIGEST_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/briefings/morning_radio.opus`,
    audio_duration_sec: 144,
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
    original_url: "https://www.faz.net/aktuell/wirtschaft/",
    pulse_summary_zh: {
      thesis:
        "德国在半导体产业补贴与“债务刹车”财政纪律之间面临现实权衡，也折射出欧盟内部竞争的新课题。",
      causal_chain: [
        "联邦政府向预算委员会提交新一轮芯片产业补贴方案",
        "宪法债务上限压缩了财政空间，引发议会激烈讨论",
        "欧盟中小成员国呼吁设立统一基金，避免各国单边补贴竞赛",
      ],
      worth_reading_reason: "地道德语时政短文，附带复合词拆分与句型标注。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DE_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DE_ID}/narration.opus`,
    audio_duration_sec: 152,
    is_pinned: false,
    read_status: "unread",
    published_at: HOURS_AGO(8),
    expires_at: HOURS_FROM_NOW(64),
    created_at: HOURS_AGO(8),
  },
  {
    id: SEED_ARTICLE_JA_ID,
    user_id: DEFAULT_USER_ID,
    source_id: null,
    same_event_cluster_id: "cluster-ust-liquidity-01",
    funnel_stage: "L2_BUNDLE",
    ingest_origin: "auto_feed",
    lang: "ja",
    domain: "finance",
    title: "日銀の追加利上げ検討と長期金利・円相場の行方",
    original_url: "https://www.boj.or.jp/",
    pulse_summary_zh: {
      thesis:
        "随着日本春季加薪向服务价格传导，日本央行正审慎评估进一步加息节奏，同时市场也在重新定价国债收益率与日元汇率。",
      causal_chain: [
        "春季劳资谈判带动中小企业跟进加薪，服务类通胀趋于稳固",
        "日本央行逐步缩减国债购买规模，引导利率回归市场化定价",
        "日美利差收窄预期升温，推动套息头寸调整与长期金利上行",
      ],
      worth_reading_reason: "地道日语金融精读样本，内置假名注音、动词拆解与常见易混词提示。",
    },
    r2_bundle_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_JA_ID}/bundle.v1.json`,
    r2_audio_key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_JA_ID}/narration.opus`,
    audio_duration_sec: 144,
    is_pinned: false,
    read_status: "unread",
    published_at: HOURS_AGO(4),
    expires_at: HOURS_FROM_NOW(68),
    created_at: HOURS_AGO(4),
  },
];

// --- Finance Article Sentences (5 paragraphs, ~400 words) ---
const FIN_S1 =
  "Treasury yields climbed sharply after the auction cleared with a wider tail than dealers anticipated.";
const FIN_S3 =
  "Demand from overseas central banks and pension funds cooled just as the Treasury expanded its quarterly issuance calendar.";
const FIN_S4 =
  "Within minutes of the afternoon result, ten-year yields jumped seven basis points and dragged equity futures lower.";

const FIN_S2 =
  "Primary dealers pared balance-sheet risk as overnight repo funding tightened into quarter-end.";
const FIN_S5 =
  "Under post-crisis leverage rules, large banks face steeper capital charges when they warehouse extra government bonds over reporting dates.";
const FIN_S6 =
  "Rather than absorb the surplus supply at thin margins, trading desks demanded a steeper price concession before stepping in.";

const FIN_S7 =
  "In normal weeks, money market funds supply abundant cash to the overnight funding market, keeping borrowing costs anchored near the central bank target.";
const FIN_S8 =
  "When heavy bond settlements coincide with corporate tax payments, however, cash drains abruptly out of bank reserves and strains short-term plumbing.";
const FIN_S9 =
  "Even a modest jump in repo rates ripples quickly into futures and swaps because leveraged funds rely on cheap daily financing.";
const FIN_S14 =
  "When funding desks scramble for cash before the closing bell, overnight rates can briefly jump above the top of the policy corridor.";

const FIN_S10 =
  "Strategists caution against reading every bond sell-off as a sudden revival of inflation expectations.";
const FIN_S11 =
  "Market-based inflation gauges barely budged during the auction afternoon, signaling that the real culprit was a temporary mismatch between bond supply and dealer capacity.";
const FIN_S15 =
  "Foreign official buyers have also shifted part of their reserves toward shorter bills to limit mark-to-market losses during rate volatility.";
const FIN_S16 =
  "That preference leaves longer maturities more dependent on hedge funds and asset managers, who demand clearer compensation for holding duration.";

const FIN_S12 =
  "Looking ahead, investors are watching whether the Federal Reserve slows its balance-sheet runoff or widens access to its standing repo facility.";
const FIN_S13 =
  "Until dealer constraints ease, routine Treasury auctions may continue to trigger outsized swings across global fixed-income markets.";
const FIN_S17 =
  "A smoother Treasury buyback program for older off-the-run bonds could also help dealers recycle scarce balance-sheet capacity between auctions.";
const FIN_S18 =
  "Still, fiscal deficits remain large enough that net government borrowing will stay elevated well into next year.";
const FIN_S19 =
  "For portfolio managers, understanding repo plumbing is no longer an esoteric back-office detail but an essential guide to bond market pricing.";

// --- AI Article Sentences (5 paragraphs, ~375 words) ---
const AI_S1 =
  "Standard scaled dot-product attention incurs quadratic memory overhead across long context windows.";

const AI_S2 =
  "Block-sparse routing prunes low-salience key-value blocks before softmax normalization.";
const AI_S3 =
  "Instead of scoring every historical token individually, the model groups past tokens into fixed-size pages and computes a compact summary vector for each block.";
const AI_S4 =
  "During decoding, a lightweight router compares the active query against those block summaries and fetches only the highest-scoring pages from high-bandwidth memory.";

const AI_S5 =
  "On modern accelerators, generating each new token in a hundred-thousand-word conversation is rarely limited by raw arithmetic speed.";
const AI_S6 =
  "The true bottleneck lies in shuffling gigabytes of cached keys and values from memory into compute cores on every single step.";
const AI_S7 =
  "By skipping eighty percent of irrelevant pages, block-sparse routing cuts memory traffic dramatically and keeps latency steady as prompts grow.";
const AI_S13 =
  "As context lengths stretch from tens of thousands to hundreds of thousands of tokens, the key-value cache quickly outweighs the model weights themselves.";
const AI_S14 =
  "Conventional dense decoding therefore spends most of its wall-clock time waiting for memory transfers while arithmetic units sit largely idle.";

const AI_S8 =
  "Coarse block summaries are not free of risk, especially when a single subtle fact sits buried inside a noisy paragraph.";
const AI_S9 =
  "To prevent important clues from being averaged away, the authors always retain the opening system prompt, the most recent local window, and a small set of anchor blocks.";
const AI_S10 =
  "Across multi-document question answering and code repository benchmarks, this hybrid layout preserves more than ninety-eight percent of dense-model accuracy.";
const AI_S15 =
  "The router mitigates that blind spot by combining mean pooling with max-magnitude features so outlier tokens still stand out inside a page summary.";
const AI_S16 =
  "When uncertainty rises on a complex reasoning step, the scheduler can even dynamically widen its top-k budget for that single layer.";

const AI_S11 =
  "Because the routing head requires only modest post-training adaptation, teams can retrofit existing open-weight models without pretraining from scratch.";
const AI_S12 =
  "For everyday applications such as legal review, technical research, and long-horizon coding assistants, sparse routing turns million-token context from a lab demo into an affordable default.";
const AI_S17 =
  "In production serving clusters, lower memory bandwidth pressure translates directly into higher concurrent batch sizes and sharply reduced cost per million tokens.";
const AI_S18 =
  "As long-context workflows become standard across enterprise software, selective memory routing is rapidly emerging as a core design pattern alongside quantization and speculative decoding.";

// --- Morning Digest Sentences (4 paragraphs, ~245 words) ---
const DIGEST_S1 =
  "Tighter repo liquidity entrenched higher term premia while Tokyo bond desks repriced duration risk.";
const DIGEST_S2 =
  "When benchmark yields climb in New York, borrowing costs across Asia rarely stay insulated for long.";

const DIGEST_S3 =
  "In Tokyo, the Bank of Japan trimmed its monthly government bond purchases at a measured pace to avoid startling domestic insurers.";
const DIGEST_S4 =
  "Still, twenty- and thirty-year Japanese yields edged higher as local institutions rotated back from foreign debt into home-market bonds.";
const DIGEST_S10 =
  "For decades, ultra-low Japanese rates acted as a global anchor that encouraged investors to borrow cheaply in yen and buy higher-yielding assets abroad.";
const DIGEST_S11 =
  "Even incremental steps toward policy normalization in Tokyo therefore reshape cross-border portfolio flows from Sydney to Frankfurt.";

const DIGEST_S5 =
  "Across Europe, finance ministers debated how to support clean-tech and chip factories without breaching national fiscal rules.";
const DIGEST_S6 =
  "Higher global yields leave governments with smaller margins for error whenever they fund ambitious industrial plans through new borrowing.";
const DIGEST_S7 =
  "Currency traders responded by favoring economies with clearer fiscal anchors and steadier current-account surpluses.";
const DIGEST_S12 =
  "Industrial groups warn that prolonged uncertainty over energy subsidies could delay factory decisions across Germany, France, and northern Italy.";

const DIGEST_S8 =
  "Together, these three regions show how closely global capital flows are woven into a single pricing web.";
const DIGEST_S9 =
  "Reading one story across English, Japanese, and German headlines makes those shared market forces far easier to spot.";
const DIGEST_S13 =
  "Keeping an eye on funding stress, central bank balance sheets, and fiscal rules together turns noisy daily headlines into a coherent macro picture.";

// --- German Politics & Economy Sentences (4 paragraphs, ~225 words) ---
const DE_S1 =
  "Die Bundesregierung hat ein neues Subventionsprogramm für die Halbleiterindustrie im Haushaltsausschuss eingebracht.";
const DE_S2 =
  "Mit den zusätzlichen Mitteln will Berlin internationale Chiphersteller anziehen und zentrale Lieferketten in Europa absichern.";
const DE_S3 =
  "Für viele Industrieregionen im Osten des Landes gelten die geplanten Werke als wichtiger Motor für qualifizierte Arbeitsplätze.";

const DE_S4 =
  "Gleichzeitig stößt das Vorhaben im Parlament auf scharfe Kritik, weil die verfassungsrechtliche Schuldenbremse den finanziellen Spielraum eng begrenzt.";
const DE_S5 =
  "Haushaltsexperten warnen davor, dass langfristige Förderzusagen künftige Bundeshaushalte dauerhaft belasten könnten.";
const DE_S11 =
  "Befürworter halten dagegen, dass Deutschland ohne gezielte Anschubfinanzierung im globalen Standortwettbewerb mit den Vereinigten Staaten und Asien zurückfallen würde.";
const DE_S12 =
  "Vor allem bei kritischen Technologien dürfe Europa seine strategische Handlungsfähigkeit nicht allein kurzfristigen Sparzielen opfern.";

const DE_S6 =
  "Auch in Brüssel verfolgen andere Mitgliedstaaten die deutsche Förderpolitik mit wachsender Skepsis.";
const DE_S7 =
  "Kleinere Volkswirtschaften befürchten, dass finanzstarke Länder den europäischen Binnenmarkt durch nationale Milliardenhilfen verzerren.";
const DE_S8 =
  "Deshalb fordern mehrere Hauptstädte einen gemeinsamen europäischen Investitionsfonds statt isolierter Einzelprogramme.";
const DE_S13 =
  "Die Europäische Kommission sucht deshalb nach klaren Leitplanken, die strategische Projekte ermöglichen und zugleich faire Bedingungen für alle Regionen wahren.";

const DE_S9 =
  "Ökonomen betonen jedoch, dass Geldzahlungen allein die Wettbewerbsfähigkeit der Industrie nicht dauerhaft sichern werden.";
const DE_S10 =
  "Entscheidend bleiben verlässliche Strompreise, schnellere Genehmigungsverfahren und gezielte Investitionen in Forschung und Fachkräfte.";
const DE_S14 =
  "Unternehmensverbände weisen darauf hin, dass hohe Energiekosten und komplexe Auflagen mittelständische Betriebe oft stärker bremsen als fehlende Zuschüsse.";
const DE_S15 =
  "Ob der geplante Kompromiss im Bundestag eine stabile Mehrheit findet, dürfte daher zum Prüfstein für die wirtschaftspolitische Richtung der gesamten Legislaturperiode werden.";

const FIN_DE_HEADLINE =
  "Die Anleiherenditen sind nach der Auktion deutlich gestiegen";

// --- Japanese Finance & Macro Article Sentences (4 paragraphs, 12 sentences) ---
const JA_S1 =
  "日本銀行は物価と賃金の好循環が続いているかを見極めつつ、追加利上げの時期を慎重に検討している。";
const JA_S2 =
  "今年の春闘では大企業だけでなく中小企業にも賃上げが広がり、サービス価格への転嫁が進んだ。";
const JA_S3 =
  "これを受けて債券市場では、政策金利が段階的に引き上げられるとの見方が強まっている。";

const JA_S4 =
  "長期金利の指標となる十年物国債の利回りは、日銀による国債買い入れの減額方針を織り込みながら上昇した。";
const JA_S5 =
  "国内の生命保険会社や銀行は、海外債券から円建て国債へ資金を戻す動きを徐々に増やしている。";
const JA_S6 =
  "一方で急激な金利上昇は住宅ローンや企業の借入コストを押し上げるため、金融機関は慎重な手当てを進めている。";

const JA_S7 =
  "為替市場では日米の金利差縮小が意識され、円安に傾いていた投機筋の持ち高調整が相次いだ。";
const JA_S8 =
  "低金利の円で借りて海外の高利回り資産を買う円キャリー取引は、利上げ観測が強まると急速に巻き戻されやすい。";
const JA_S9 =
  "東京株式市場でも為替の振れ幅が大きくなる局面では、輸出関連株を中心に値動きが不安定になりやすい。";

const JA_S10 =
  "エコノミストの間では、金融政策の正常化を急ぎすぎれば個人消費の回復を冷やすとの懸念も根強い。";
const JA_S11 =
  "それでも物価目標の安定的な達成が視野に入る中、市場との対話を保ちながら金利機能を取り戻す課題が続く。";
const JA_S12 =
  "投資家にとって日銀の会合声明と国債入札の結果を併せて読み解くことが、日本市場の転換点を見抜く鍵となる。";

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
      originalUrl: "https://www.ft.com/markets",
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis:
        "美债拍卖尾差扩大反映的是交易商季末承接能力受限，并不仅仅意味着通胀预期重新升温。",
      causalChain: [
        "美债拍卖尾差扩大，海外与长线买盘降温",
        "季末资本考核趋严，一级交易商主动控制库存",
        "隔夜回购利率走高，推动长端收益率上行",
      ],
      knownConceptsFolded: ["yield_curve", "primary_dealer"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_FINANCE_ID}/narration.opus`,
      durationSec: 196,
    },
    aiMeta: {
      provider: "gemini",
      model: "gemini-3.5-flash",
      purpose: "batch",
      latencyMs: 1420,
      isFallback: false,
      fallbackReason: null,
    },
    coverageSummary: {
      estimatedCoveragePct: 95.4,
      coverageIsEstimated: true,
      explicitSampleSize: 12,
      difficultyBand: "i_plus_1",
      unknownTokenCount: 14,
      totalContentTokens: 304,
    },
    continuityDiff: {
      previousArticleId: SEED_ARTICLE_DIGEST_ID,
      previousTitle: "每日晨读：美债波动如何传导至东京与欧洲市场",
      eventClusterId: "cluster-ust-liquidity-01",
      whatChangedZh: "相比早间速览，本文进一步拆解了一级交易商季末资产负债表约束如何放大美债拍卖尾差。",
      isSameEvent: true,
    },
    preReadingPrimer: {
      schemaContextZh:
        "美债收益率突然走高未必代表通胀失控，季末监管考核与隔夜回购资金趋紧常常是背后的结构性推手。",
      predictionQuestion:
        "为什么大型银行宁可要求更深的价格折让，也不愿在季末多接一级拍卖的国债库存？",
      preTeachBlockers: [
        {
          lemma: "tail",
          zhGloss: "（国债拍卖）尾部利差",
          whyBlockerZh: "全文主线的触发词：指最高中标利率高于发行前市场预期的幅度。",
          exampleL2: "The auction cleared with a wider tail than dealers anticipated.",
          pronunciationHint: "/teɪl/",
        },
        {
          lemma: "repo",
          zhGloss: "隔夜回购融资",
          whyBlockerZh: "机构用国债作抵押借入短期现金的核心通道，决定杠杆资金成本。",
          exampleL2: "Overnight repo funding tightened into quarter-end.",
          pronunciationHint: "/ˈriːpoʊ/",
        },
      ],
      primerAudioKey: null,
      primerDurationSec: 38,
      primerTranscriptZh:
        "欢迎来到 40 秒读前导听。这篇文章讲的是美债拍卖遇冷背后的市场管道问题。阅读前先记住两个词：tail 在债市指拍卖尾差，repo 指隔夜回购融资。读的时候留意银行在季末为什么收缩仓位。",
    },
    postReadingLoop: {
      comprehensionChecks: [
        {
          questionZh: "根据文章分析，此次美债拍卖引发收益率跳升的最直接结构性原因是什么？",
          options: [
            "市场通胀预期在午后突然失控",
            "季末资本考核限制了一级交易商承接新债的能力",
          ],
          answerIndex: 1,
          explanationZh:
            "文中指出市场隐含通胀指标几乎未动，真正推高收益率的是供给扩容与交易商季末仓位受限之间的错配。",
        },
      ],
      shadowingSentenceIds: ["s1", "s2"],
      transferPromptZh:
        "如果下次看到某国长债收益率在季末或缴税日大幅跳升，你会先核对哪两个指标来区分通胀预期与流动性挤压？",
    },
    ephemeralGlossary: [
      {
        term: "off-the-run",
        zhGloss: "非活跃老券（较早期发行的国债）",
        category: "jargon",
      },
      {
        term: "standing repo facility",
        zhGloss: "美联储常备回购便利工具",
        category: "proper_noun",
      },
    ],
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
            audioEndSec: 8,
            rawText: FIN_S1,
            zhTranslation:
              "在美债拍卖以大于交易商预期的尾部利差成交后，美债收益率大幅攀升。",
            xray: {
              subjectRanges: [spanOf(FIN_S1, "Treasury yields")],
              verbRanges: [spanOf(FIN_S1, "climbed")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  FIN_S1,
                  "after the auction cleared with a wider tail than dealers anticipated"
                ),
              ],
              syntaxArcs: [
                {
                  fromRange: spanOf(FIN_S1, "climbed"),
                  toRange: spanOf(FIN_S1, "after the auction cleared"),
                  label: "时间状语从句，说明收益率飙升的触发时机",
                  kind: "modifier",
                },
              ],
            },
            targets: [
              {
                lemma: "tail",
                charRange: spanOf(FIN_S1, "tail"),
                scaffoldTier: 0,
                inlineGloss: "（国债拍卖）尾部利差，指最高中标利率高出市场预期的幅度",
                mcqChoices: [],
                etymologyOrTransfer: "债券市场常见说法：尾差越大，说明拍卖需求越弱",
                falseFriendNote: "这里不是字面的“尾巴”，金融语境特指拍卖尾差",
              },
              {
                lemma: "anticipate",
                charRange: spanOf(FIN_S1, "anticipated"),
                scaffoldTier: 2,
                inlineGloss: "预期；提前预估",
                mcqChoices: ["预期定价", "事后追偿"],
                etymologyOrTransfer: "ante-（提前）+ capere（抓取）→ 提前预料",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
            plainL2Paraphrase:
              "Government bond yields rose quickly because buyers demanded higher rates at the auction than banks expected.",
            rhetoricRole: "claim",
            translationStatus: "ready",
          },
          {
            sid: "s3",
            audioStartSec: 8,
            audioEndSec: 16,
            rawText: FIN_S3,
            zhTranslation:
              "正当美国财政部扩大季度发债安排之际，海外央行与养老基金的认购需求却有所降温。",
            xray: {
              subjectRanges: [
                spanOf(
                  FIN_S3,
                  "Demand from overseas central banks and pension funds"
                ),
              ],
              verbRanges: [spanOf(FIN_S3, "cooled")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  FIN_S3,
                  "just as the Treasury expanded its quarterly issuance calendar"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "issuance",
                charRange: spanOf(FIN_S3, "issuance"),
                scaffoldTier: 1,
                inlineGloss: "（债券、股票等）发行；发行规模",
                mcqChoices: ["债券发行", "争议条款"],
                etymologyOrTransfer: "来自动词 issue（发行），常见搭配 debt issuance",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s4",
            audioStartSec: 16,
            audioEndSec: 24,
            rawText: FIN_S4,
            zhTranslation:
              "午后拍卖结果公布后短短几分钟内，十年期美债收益率便跳升 7 个基点，并拖累股指期货走低。",
            xray: {
              subjectRanges: [spanOf(FIN_S4, "ten-year yields")],
              verbRanges: [spanOf(FIN_S4, "jumped")],
              objectRanges: [spanOf(FIN_S4, "seven basis points")],
              dimClauseRanges: [
                spanOf(FIN_S4, "Within minutes of the afternoon result"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "basis point",
                charRange: spanOf(FIN_S4, "basis points"),
                scaffoldTier: 2,
                inlineGloss: "基点（0.01 个百分点，常简写为 bp）",
                mcqChoices: [],
                etymologyOrTransfer: "100 个基点等于 1%，利率报道高频词",
                falseFriendNote: null,
                triageRole: "SELF_INFER",
                inferHint: "Context clue: small unit used to measure tiny jumps in ten-year bond yields (100 = 1%).",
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
            audioEndSec: 32,
            rawText: FIN_S2,
            zhTranslation:
              "随着隔夜回购融资在季末趋紧，一级交易商削减了资产负债表风险敞口。",
            xray: {
              subjectRanges: [spanOf(FIN_S2, "Primary dealers")],
              verbRanges: [spanOf(FIN_S2, "pared")],
              objectRanges: [spanOf(FIN_S2, "balance-sheet risk")],
              dimClauseRanges: [
                spanOf(
                  FIN_S2,
                  "as overnight repo funding tightened into quarter-end"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "pare",
                charRange: spanOf(FIN_S2, "pared"),
                scaffoldTier: 1,
                inlineGloss: "削减；逐步缩减",
                mcqChoices: ["削减仓位", "成对匹配"],
                etymologyOrTransfer: "原义“削皮”，金融报道中常指缩减持仓或预算",
                falseFriendNote: "pare（削减）与 pair（成对）读音相同但含义不同",
              },
              {
                lemma: "repo",
                charRange: spanOf(FIN_S2, "repo"),
                scaffoldTier: 3,
                inlineGloss: "回购协议（短期抵押融资）",
                mcqChoices: [],
                etymologyOrTransfer: "repurchase agreement 的简称",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s5",
            audioStartSec: 32,
            audioEndSec: 40,
            rawText: FIN_S5,
            zhTranslation:
              "在金融危机后的杠杆监管规则下，大型银行如果在季末报表日代持过多国债，就需要承担更高的资本占用成本。",
            xray: {
              subjectRanges: [spanOf(FIN_S5, "large banks")],
              verbRanges: [spanOf(FIN_S5, "face")],
              objectRanges: [spanOf(FIN_S5, "steeper capital charges")],
              dimClauseRanges: [
                spanOf(FIN_S5, "Under post-crisis leverage rules"),
                spanOf(
                  FIN_S5,
                  "when they warehouse extra government bonds over reporting dates"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "warehouse",
                charRange: spanOf(FIN_S5, "warehouse"),
                scaffoldTier: 0,
                inlineGloss: "（做市商）暂时囤积、代持库存",
                mcqChoices: [],
                etymologyOrTransfer: "名词“仓库”作动词用，形象比喻银行把债券先存在账上",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s6",
            audioStartSec: 40,
            audioEndSec: 48,
            rawText: FIN_S6,
            zhTranslation:
              "与其以微薄利润硬接多余供给，交易台更倾向于在出手前要求更大幅度的价格折让。",
            xray: {
              subjectRanges: [spanOf(FIN_S6, "trading desks")],
              verbRanges: [spanOf(FIN_S6, "demanded")],
              objectRanges: [spanOf(FIN_S6, "a steeper price concession")],
              dimClauseRanges: [
                spanOf(
                  FIN_S6,
                  "Rather than absorb the surplus supply at thin margins"
                ),
                spanOf(FIN_S6, "before stepping in"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "concession",
                charRange: spanOf(FIN_S6, "concession"),
                scaffoldTier: 1,
                inlineGloss: "价格让步；发行折让",
                mcqChoices: ["价格折让", "特许经营"],
                etymologyOrTransfer: "con- + cedere（退让）→ 价格上的让步",
                falseFriendNote: "常见义还有“特许经营权”，此处指债市定价折让",
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p3",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 48,
        audioEndSec: 94,
        sentences: [
          {
            sid: "s7",
            audioStartSec: 48,
            audioEndSec: 60,
            rawText: FIN_S7,
            zhTranslation:
              "在寻常交易周里，货币市场基金会向隔夜资金市场提供充裕现金，把借贷利率稳稳锚定在央行目标区间附近。",
            xray: {
              subjectRanges: [spanOf(FIN_S7, "money market funds")],
              verbRanges: [spanOf(FIN_S7, "supply")],
              objectRanges: [spanOf(FIN_S7, "abundant cash")],
              dimClauseRanges: [
                spanOf(FIN_S7, "In normal weeks"),
                spanOf(
                  FIN_S7,
                  "keeping borrowing costs anchored near the central bank target"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "anchor",
                charRange: spanOf(FIN_S7, "anchored"),
                scaffoldTier: 2,
                inlineGloss: "锚定；稳固在某一水平",
                mcqChoices: [],
                etymologyOrTransfer: "原义“船锚”，宏观经济中常指稳住利率或通胀预期",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s8",
            audioStartSec: 60,
            audioEndSec: 71,
            rawText: FIN_S8,
            zhTranslation:
              "然而一旦巨额国债交割恰好撞上企业缴税日，现金就会迅速从银行准备金中抽离，令短期资金通道承压。",
            xray: {
              subjectRanges: [spanOf(FIN_S8, "cash")],
              verbRanges: [spanOf(FIN_S8, "drains")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  FIN_S8,
                  "When heavy bond settlements coincide with corporate tax payments"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "abruptly",
                charRange: spanOf(FIN_S8, "abruptly"),
                scaffoldTier: 1,
                inlineGloss: "突然地；骤然",
                mcqChoices: ["突然地", "缓慢地"],
                etymologyOrTransfer: "ab- + rumpere（断裂）→ 骤然中断或转变",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s9",
            audioStartSec: 71,
            audioEndSec: 82,
            rawText: FIN_S9,
            zhTranslation:
              "哪怕回购利率只是小幅跳升，也会迅速波及期货和互换市场，因为高杠杆基金高度依赖低成本的日常融资。",
            xray: {
              subjectRanges: [spanOf(FIN_S9, "Even a modest jump in repo rates")],
              verbRanges: [spanOf(FIN_S9, "ripples")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  FIN_S9,
                  "because leveraged funds rely on cheap daily financing"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "ripple",
                charRange: spanOf(FIN_S9, "ripples"),
                scaffoldTier: 1,
                inlineGloss: "像涟漪般波及、扩散",
                mcqChoices: ["波及扩散", "彻底平息"],
                etymologyOrTransfer: "原义“水波纹”，常搭配 ripple through / into",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s14",
            audioStartSec: 82,
            audioEndSec: 94,
            rawText: FIN_S14,
            zhTranslation:
              "当资金交易台在收盘前匆忙筹措现金时，隔夜利率甚至可能短时冲破央行政策利率走廊的上限。",
            xray: {
              subjectRanges: [spanOf(FIN_S14, "overnight rates")],
              verbRanges: [spanOf(FIN_S14, "jump")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  FIN_S14,
                  "When funding desks scramble for cash before the closing bell"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "scramble",
                charRange: spanOf(FIN_S14, "scramble"),
                scaffoldTier: 1,
                inlineGloss: "争相寻找；仓促筹措",
                mcqChoices: ["匆忙筹措", "主动放弃"],
                etymologyOrTransfer: "常搭配 scramble for cash / scramble to cover，画面感强",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p4",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 94,
        audioEndSec: 142,
        sentences: [
          {
            sid: "s10",
            audioStartSec: 94,
            audioEndSec: 106,
            rawText: FIN_S10,
            zhTranslation:
              "策略师提醒投资者，不要把每一次债市抛售都简单解读为通胀预期突然卷土重来。",
            xray: {
              subjectRanges: [spanOf(FIN_S10, "Strategists")],
              verbRanges: [spanOf(FIN_S10, "caution")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  FIN_S10,
                  "against reading every bond sell-off as a sudden revival of inflation expectations"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "revival",
                charRange: spanOf(FIN_S10, "revival"),
                scaffoldTier: 2,
                inlineGloss: "重新抬头；复苏",
                mcqChoices: [],
                etymologyOrTransfer: "re-（再次）+ viv-（生命）→ 复活、重现",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s11",
            audioStartSec: 106,
            audioEndSec: 118,
            rawText: FIN_S11,
            zhTranslation:
              "拍卖当天下午，市场隐含的通胀预期指标几乎纹丝不动，说明真正的主因是债券供给与交易商承接能力之间的暂时错配。",
            xray: {
              subjectRanges: [spanOf(FIN_S11, "Market-based inflation gauges")],
              verbRanges: [spanOf(FIN_S11, "budged")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(FIN_S11, "during the auction afternoon"),
                spanOf(
                  FIN_S11,
                  "signaling that the real culprit was a temporary mismatch between bond supply and dealer capacity"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "budge",
                charRange: spanOf(FIN_S11, "budged"),
                scaffoldTier: 0,
                inlineGloss: "松动；稍微移动（常用于否定句 barely budge）",
                mcqChoices: [],
                etymologyOrTransfer: "常用于 barely budge / refuse to budge，表示“纹丝不动”",
                falseFriendNote: null,
              },
              {
                lemma: "culprit",
                charRange: spanOf(FIN_S11, "culprit"),
                scaffoldTier: 1,
                inlineGloss: "主要诱因；罪魁祸首",
                mcqChoices: ["主因/罪魁", "受益者"],
                etymologyOrTransfer: "原指法律上的“嫌疑人”，外刊常用来指代问题根源",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s15",
            audioStartSec: 118,
            audioEndSec: 130,
            rawText: FIN_S15,
            zhTranslation:
              "海外官方买家也将部分外汇储备转向更短期限的国库券，以控制利率剧烈波动期间的账面浮亏。",
            xray: {
              subjectRanges: [spanOf(FIN_S15, "Foreign official buyers")],
              verbRanges: [spanOf(FIN_S15, "shifted")],
              objectRanges: [spanOf(FIN_S15, "part of their reserves")],
              dimClauseRanges: [
                spanOf(
                  FIN_S15,
                  "to limit mark-to-market losses during rate volatility"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "volatility",
                charRange: spanOf(FIN_S15, "volatility"),
                scaffoldTier: 2,
                inlineGloss: "波动性；剧烈起伏",
                mcqChoices: [],
                etymologyOrTransfer: "原义“易挥发”，金融语境指价格或利率大幅波动",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s16",
            audioStartSec: 130,
            audioEndSec: 142,
            rawText: FIN_S16,
            zhTranslation:
              "这种偏好让较长期限的国债更依赖对冲基金与资管机构来承接，而后者会为承担久期风险索要更明确的收益补偿。",
            xray: {
              subjectRanges: [spanOf(FIN_S16, "That preference")],
              verbRanges: [spanOf(FIN_S16, "leaves")],
              objectRanges: [spanOf(FIN_S16, "longer maturities")],
              dimClauseRanges: [
                spanOf(
                  FIN_S16,
                  "who demand clearer compensation for holding duration"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "maturity",
                charRange: spanOf(FIN_S16, "maturities"),
                scaffoldTier: 1,
                inlineGloss: "（债券）到期期限",
                mcqChoices: ["到期期限", "发行主体"],
                etymologyOrTransfer: "债市常见词，longer maturities 指十年、三十年等长期债券",
                falseFriendNote: "这里不是“成熟度”，金融报道里指债券的剩余期限",
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p5",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 142,
        audioEndSec: 196,
        sentences: [
          {
            sid: "s12",
            audioStartSec: 142,
            audioEndSec: 153,
            rawText: FIN_S12,
            zhTranslation:
              "展望后市，投资者正密切关注美联储是否会放缓资产负债表缩减步伐，或放宽常备回购便利工具的使用门槛。",
            xray: {
              subjectRanges: [spanOf(FIN_S12, "investors")],
              verbRanges: [spanOf(FIN_S12, "are watching")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(FIN_S12, "Looking ahead"),
                spanOf(
                  FIN_S12,
                  "whether the Federal Reserve slows its balance-sheet runoff or widens access to its standing repo facility"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "runoff",
                charRange: spanOf(FIN_S12, "runoff"),
                scaffoldTier: 0,
                inlineGloss: "（债券）到期不再续作而自然缩减",
                mcqChoices: [],
                etymologyOrTransfer: "央行缩表新闻常用词 balance-sheet runoff",
                falseFriendNote: "选举语境中 runoff 指“决选”，债市语境指资产自然到期缩减",
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s13",
            audioStartSec: 153,
            audioEndSec: 164,
            rawText: FIN_S13,
            zhTranslation:
              "在交易商的资产负债表约束缓解之前，原本例行的美债拍卖可能仍会持续引发全球固收市场的剧烈波动。",
            xray: {
              subjectRanges: [spanOf(FIN_S13, "routine Treasury auctions")],
              verbRanges: [spanOf(FIN_S13, "trigger")],
              objectRanges: [spanOf(FIN_S13, "outsized swings")],
              dimClauseRanges: [
                spanOf(FIN_S13, "Until dealer constraints ease"),
                spanOf(FIN_S13, "across global fixed-income markets"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "outsized",
                charRange: spanOf(FIN_S13, "outsized"),
                scaffoldTier: 1,
                inlineGloss: "超常的；不成比例地大",
                mcqChoices: ["不成比例地大", "被严重低估"],
                etymologyOrTransfer: "out-（超出）+ sized（尺寸）→ 远超常规规模",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s17",
            audioStartSec: 164,
            audioEndSec: 175,
            rawText: FIN_S17,
            zhTranslation:
              "更顺畅的老券回购计划也有助于交易商在两轮拍卖之间腾挪稀缺的资产负债表额度。",
            xray: {
              subjectRanges: [
                spanOf(
                  FIN_S17,
                  "A smoother Treasury buyback program for older off-the-run bonds"
                ),
              ],
              verbRanges: [spanOf(FIN_S17, "help")],
              objectRanges: [spanOf(FIN_S17, "scarce balance-sheet capacity")],
              dimClauseRanges: [spanOf(FIN_S17, "between auctions")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "scarce",
                charRange: spanOf(FIN_S17, "scarce"),
                scaffoldTier: 2,
                inlineGloss: "稀缺的；紧俏的",
                mcqChoices: [],
                etymologyOrTransfer: "常搭配 scarce capital / scarce resources",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s18",
            audioStartSec: 175,
            audioEndSec: 185,
            rawText: FIN_S18,
            zhTranslation:
              "不过，财政赤字规模依然庞大，意味着政府净发债量在明年相当长时间内仍将维持高位。",
            xray: {
              subjectRanges: [spanOf(FIN_S18, "fiscal deficits")],
              verbRanges: [spanOf(FIN_S18, "remain")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  FIN_S18,
                  "that net government borrowing will stay elevated well into next year"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "elevated",
                charRange: spanOf(FIN_S18, "elevated"),
                scaffoldTier: 2,
                inlineGloss: "处于高位的；偏高的",
                mcqChoices: [],
                etymologyOrTransfer: "外刊高频词，比 high 更委婉专业（如 elevated inflation）",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s19",
            audioStartSec: 185,
            audioEndSec: 196,
            rawText: FIN_S19,
            zhTranslation:
              "对投资组合经理而言，理解回购市场管道机制早已不再是冷门的后台细节，而是读懂债市定价的必备指南。",
            xray: {
              subjectRanges: [spanOf(FIN_S19, "understanding repo plumbing")],
              verbRanges: [spanOf(FIN_S19, "is")],
              objectRanges: [
                spanOf(FIN_S19, "an essential guide to bond market pricing"),
              ],
              dimClauseRanges: [spanOf(FIN_S19, "For portfolio managers")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "esoteric",
                charRange: spanOf(FIN_S19, "esoteric"),
                scaffoldTier: 0,
                inlineGloss: "冷门晦涩的；只有少数内行才懂的",
                mcqChoices: [],
                etymologyOrTransfer: "希腊语 eso-（内部）→ 圈内人才懂的专业细节",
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
        audioStartSec: 196,
        audioEndSec: 204,
        bunsetsuTokens: [
          {
            surface: "米長期金利",
            reading: "べいちょうききんり",
            gloss: "美债长期利率",
            hideFurigana: false,
          },
          { surface: "が", reading: null, gloss: "主语助词", hideFurigana: true },
          {
            surface: "急上昇",
            reading: "きゅうじょうしょう",
            gloss: "急剧上升",
            hideFurigana: false,
          },
          { surface: "した", reading: null, gloss: "过去式", hideFurigana: true },
        ],
        verbLego: [
          {
            surface: "意識された",
            bricks: ["意識", "する", "れる(被动)", "た(过去)"],
            meaningZh: "被市场注意到、引发关注",
          },
        ],
        falseFriends: [
          {
            term: "不調",
            misleadingZh: "不调和",
            actualMeaning: "拍卖或销售表现低迷",
          },
        ],
        activatedKana: ["き", "ゆ", "う"],
      },
      deAtomic: {
        headline: FIN_DE_HEADLINE,
        audioStartSec: 156,
        audioEndSec: 164,
        compoundSplits: [
          {
            word: "Anleiherenditen",
            parts: ["Anleihe (债券)", "Renditen (收益率)"],
            meaningZh: "债券收益率",
          },
        ],
        satzklammerArc: {
          auxRange: spanOf(FIN_DE_HEADLINE, "sind"),
          verbEndRange: spanOf(FIN_DE_HEADLINE, "gestiegen"),
          label: "动词框架：sind ... gestiegen（已经上升）",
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
      coreThesis:
        "借助轻量分块路由提前筛掉不重要的历史文本块，长上下文推理延迟大幅降低且几乎不损失准确率。",
      causalChain: [
        "传统稠密注意力在长文档下面临显存带宽瓶颈",
        "路由模块先对分块摘要打分，只读取最相关的 KV 块",
        "模型吞吐量成倍提升，且无需从零重训即可适配现有模型",
      ],
      knownConceptsFolded: ["scaled_dot_product_attention", "kv_cache"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_AI_ID}/narration.opus`,
      durationSec: 204,
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: true,
        foldedSummaryZh: "背景知识：标准注意力机制与长文本显存开销",
        audioStartSec: 0,
        audioEndSec: 22,
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 22,
            rawText: AI_S1,
            zhTranslation:
              "标准缩放点积注意力在长上下文窗口中会产生二次方级别的内存开销。",
            xray: {
              subjectRanges: [
                spanOf(AI_S1, "Standard scaled dot-product attention"),
              ],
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
                inlineGloss: "带来；产生（成本或开销）",
                mcqChoices: ["招致开销", "治愈修复"],
                etymologyOrTransfer: "in-（向内）+ currere（跑）→ 撞上、招致",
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
            audioEndSec: 32,
            rawText: AI_S2,
            zhTranslation:
              "分块稀疏路由在 Softmax 归一化之前剪枝低显著性的键值块。",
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
                etymologyOrTransfer: "原义修剪树枝，机器学习中指去掉冗余参数或计算",
                falseFriendNote: null,
              },
              {
                lemma: "salience",
                charRange: spanOf(AI_S2, "low-salience"),
                scaffoldTier: 0,
                inlineGloss: "显著性；重要程度",
                mcqChoices: [],
                etymologyOrTransfer: "来自拉丁语 salire（跃出）→ 最突出的特征",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s3",
            audioStartSec: 32,
            audioEndSec: 43,
            rawText: AI_S3,
            zhTranslation:
              "模型不再逐个给历史词元打分，而是把过去的文本划分成固定大小的块，并为每一块生成一个紧凑的摘要向量。",
            xray: {
              subjectRanges: [spanOf(AI_S3, "the model")],
              verbRanges: [spanOf(AI_S3, "groups")],
              objectRanges: [spanOf(AI_S3, "past tokens")],
              dimClauseRanges: [
                spanOf(
                  AI_S3,
                  "Instead of scoring every historical token individually"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "compact",
                charRange: spanOf(AI_S3, "compact"),
                scaffoldTier: 2,
                inlineGloss: "紧凑的；精简高效的",
                mcqChoices: [],
                etymologyOrTransfer: "com-（共同）+ pact（压紧）→ 紧密精炼",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s4",
            audioStartSec: 43,
            audioEndSec: 54,
            rawText: AI_S4,
            zhTranslation:
              "在逐字生成阶段，轻量路由模块将当前查询与这些分块摘要比对，只从高带宽显存中调取相关性最高的数据页。",
            xray: {
              subjectRanges: [spanOf(AI_S4, "a lightweight router")],
              verbRanges: [spanOf(AI_S4, "compares")],
              objectRanges: [spanOf(AI_S4, "the active query")],
              dimClauseRanges: [spanOf(AI_S4, "During decoding")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "fetch",
                charRange: spanOf(AI_S4, "fetches"),
                scaffoldTier: 2,
                inlineGloss: "读取；从存储中取回",
                mcqChoices: [],
                etymologyOrTransfer: "计算机体系结构高频词，表示从内存或网络拉取数据",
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
            svgFormula: SEED_SPARSE_ROUTER_SVG,
            audioIntuitionZh:
              "图1展示路由头先对KV块做粗粒度打分，只把前20%高相关块送入精算，从而绕过显存墙。",
          },
          {
            assetId: "eq_sparse_attn",
            kind: "formula",
            label: "Equation (2): Sparse Block Score",
            r2ImageKey: null,
            svgFormula:
              '<svg viewBox="0 0 320 48" xmlns="http://www.w3.org/2000/svg"><text x="12" y="30" fill="#38bdf8" font-family="monospace" font-size="14">Attn_sparse(Q, K_B, V_B) = softmax(Q·K_B^T / √d) · V_B</text></svg>',
            audioIntuitionZh:
              "该公式用筛选后的子集 K_B 替代全量序列 K，保持缩放因子不变但把计算复杂度降到线性可控范围。",
          },
        ],
      },
      {
        pid: "p3",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 54,
        audioEndSec: 112,
        sentences: [
          {
            sid: "s5",
            audioStartSec: 54,
            audioEndSec: 65,
            rawText: AI_S5,
            zhTranslation:
              "在现代加速芯片上，十万字长对话里每生成一个新词，很少真正卡在纯粹的算术计算速度上。",
            xray: {
              subjectRanges: [
                spanOf(
                  AI_S5,
                  "generating each new token in a hundred-thousand-word conversation"
                ),
              ],
              verbRanges: [spanOf(AI_S5, "is rarely limited")],
              objectRanges: [],
              dimClauseRanges: [spanOf(AI_S5, "On modern accelerators")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "arithmetic",
                charRange: spanOf(AI_S5, "arithmetic"),
                scaffoldTier: 2,
                inlineGloss: "算术的；数值计算的",
                mcqChoices: [],
                etymologyOrTransfer: "常指底层加减乘除算力，区别于数据读写带宽",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s6",
            audioStartSec: 65,
            audioEndSec: 76,
            rawText: AI_S6,
            zhTranslation:
              "真正的瓶颈在于每一步推理都要把数 GB 的历史键值缓存，从显存反复搬运进计算核心。",
            xray: {
              subjectRanges: [spanOf(AI_S6, "The true bottleneck")],
              verbRanges: [spanOf(AI_S6, "lies")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  AI_S6,
                  "in shuffling gigabytes of cached keys and values from memory into compute cores on every single step"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "bottleneck",
                charRange: spanOf(AI_S6, "bottleneck"),
                scaffoldTier: 2,
                inlineGloss: "瓶颈；限制整体速度的关键环节",
                mcqChoices: [],
                etymologyOrTransfer: "bottle（瓶）+ neck（瓶颈）→ 流通最窄的地方",
                falseFriendNote: null,
              },
              {
                lemma: "shuffle",
                charRange: spanOf(AI_S6, "shuffling"),
                scaffoldTier: 1,
                inlineGloss: "来回搬运；反复调度",
                mcqChoices: ["反复搬运", "永久删除"],
                etymologyOrTransfer: "原义“洗牌、拖着脚走”，工程语境常指低效地来回拷贝数据",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s7",
            audioStartSec: 76,
            audioEndSec: 88,
            rawText: AI_S7,
            zhTranslation:
              "通过跳过八成无关页面，分块稀疏路由大幅削减了显存读写流量，让提示词变长时响应延迟依然平稳。",
            xray: {
              subjectRanges: [spanOf(AI_S7, "block-sparse routing")],
              verbRanges: [spanOf(AI_S7, "cuts")],
              objectRanges: [spanOf(AI_S7, "memory traffic")],
              dimClauseRanges: [
                spanOf(AI_S7, "By skipping eighty percent of irrelevant pages"),
                spanOf(AI_S7, "as prompts grow"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "latency",
                charRange: spanOf(AI_S7, "latency"),
                scaffoldTier: 1,
                inlineGloss: "延迟；响应耗时",
                mcqChoices: ["响应延迟", "参数规模"],
                etymologyOrTransfer: "latent（潜伏的）→ 请求发出到收到回复的等待时间",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s13",
            audioStartSec: 88,
            audioEndSec: 100,
            rawText: AI_S13,
            zhTranslation:
              "当上下文长度从数万词拉长到数十万词时，键值缓存所占的体积很快就会超过模型参数本身。",
            xray: {
              subjectRanges: [spanOf(AI_S13, "the key-value cache")],
              verbRanges: [spanOf(AI_S13, "outweighs")],
              objectRanges: [spanOf(AI_S13, "the model weights themselves")],
              dimClauseRanges: [
                spanOf(
                  AI_S13,
                  "As context lengths stretch from tens of thousands to hundreds of thousands of tokens"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "outweigh",
                charRange: spanOf(AI_S13, "outweighs"),
                scaffoldTier: 1,
                inlineGloss: "超过；在份量或体量上大于",
                mcqChoices: ["超过/重于", "等同于"],
                etymologyOrTransfer: "out-（超出）+ weigh（称重）→ 超过……的比重",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s14",
            audioStartSec: 100,
            audioEndSec: 112,
            rawText: AI_S14,
            zhTranslation:
              "因此，传统的全量解码把绝大部分时间都花在等待显存搬运上，而算术计算单元大多数时候只能闲置空转。",
            xray: {
              subjectRanges: [spanOf(AI_S14, "Conventional dense decoding")],
              verbRanges: [spanOf(AI_S14, "spends")],
              objectRanges: [spanOf(AI_S14, "most of its wall-clock time")],
              dimClauseRanges: [
                spanOf(AI_S14, "while arithmetic units sit largely idle"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "idle",
                charRange: spanOf(AI_S14, "idle"),
                scaffoldTier: 1,
                inlineGloss: "闲置的；空转未利用的",
                mcqChoices: ["闲置空转的", "满载运行的"],
                etymologyOrTransfer: "系统性能分析常见词，指芯片算力处于等待空转状态",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p4",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 112,
        audioEndSec: 162,
        sentences: [
          {
            sid: "s8",
            audioStartSec: 112,
            audioEndSec: 122,
            rawText: AI_S8,
            zhTranslation:
              "粗粒度的分块摘要并非毫无风险，尤其当某条细微却关键的事实埋在满是噪音的段落里时。",
            xray: {
              subjectRanges: [spanOf(AI_S8, "Coarse block summaries")],
              verbRanges: [spanOf(AI_S8, "are not free")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  AI_S8,
                  "especially when a single subtle fact sits buried inside a noisy paragraph"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "subtle",
                charRange: spanOf(AI_S8, "subtle"),
                scaffoldTier: 1,
                inlineGloss: "细微的；不易察觉但很关键的",
                mcqChoices: ["细微不易察觉的", "显而易见的"],
                etymologyOrTransfer: "注意字母 b 不发音，读作 /ˈsʌt.əl/",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s9",
            audioStartSec: 122,
            audioEndSec: 132,
            rawText: AI_S9,
            zhTranslation:
              "为了避免重要线索在均值压缩中被稀释，作者始终固定保留开头的系统指令、最近的局部窗口以及少量全局锚点块。",
            xray: {
              subjectRanges: [spanOf(AI_S9, "the authors")],
              verbRanges: [spanOf(AI_S9, "retain")],
              objectRanges: [
                spanOf(
                  AI_S9,
                  "the opening system prompt, the most recent local window, and a small set of anchor blocks"
                ),
              ],
              dimClauseRanges: [
                spanOf(
                  AI_S9,
                  "To prevent important clues from being averaged away"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "retain",
                charRange: spanOf(AI_S9, "retain"),
                scaffoldTier: 2,
                inlineGloss: "保留；维持不变",
                mcqChoices: [],
                etymologyOrTransfer: "re-（回）+ tain（握住）→ 牢牢保留下来",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s10",
            audioStartSec: 132,
            audioEndSec: 142,
            rawText: AI_S10,
            zhTranslation:
              "在多文档问答和代码仓库理解基准测试中，这种混合方案保住了超过 98% 的全量注意力模型准确率。",
            xray: {
              subjectRanges: [spanOf(AI_S10, "this hybrid layout")],
              verbRanges: [spanOf(AI_S10, "preserves")],
              objectRanges: [
                spanOf(
                  AI_S10,
                  "more than ninety-eight percent of dense-model accuracy"
                ),
              ],
              dimClauseRanges: [
                spanOf(
                  AI_S10,
                  "Across multi-document question answering and code repository benchmarks"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "hybrid",
                charRange: spanOf(AI_S10, "hybrid"),
                scaffoldTier: 2,
                inlineGloss: "混合的；结合多种机制的",
                mcqChoices: [],
                etymologyOrTransfer: "常见于混合架构（hybrid architecture）或混动汽车",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s15",
            audioStartSec: 142,
            audioEndSec: 152,
            rawText: AI_S15,
            zhTranslation:
              "路由模块将均值池化与最大幅值特征结合，从而缓解这种盲区，让异常关键的词元在整页摘要里依然醒目。",
            xray: {
              subjectRanges: [spanOf(AI_S15, "The router")],
              verbRanges: [spanOf(AI_S15, "mitigates")],
              objectRanges: [spanOf(AI_S15, "that blind spot")],
              dimClauseRanges: [
                spanOf(
                  AI_S15,
                  "so outlier tokens still stand out inside a page summary"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "mitigate",
                charRange: spanOf(AI_S15, "mitigates"),
                scaffoldTier: 1,
                inlineGloss: "缓解；减轻（风险或缺陷）",
                mcqChoices: ["缓解/减轻", "加剧恶化"],
                etymologyOrTransfer: "外刊与论文高频词，常搭配 mitigate risk / mitigate bias",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s16",
            audioStartSec: 152,
            audioEndSec: 162,
            rawText: AI_S16,
            zhTranslation:
              "当遇到复杂推理步骤、模型不确定性升高时，调度器甚至可以为当前这一层动态放宽召回块数量预算。",
            xray: {
              subjectRanges: [spanOf(AI_S16, "the scheduler")],
              verbRanges: [spanOf(AI_S16, "widen")],
              objectRanges: [spanOf(AI_S16, "its top-k budget")],
              dimClauseRanges: [
                spanOf(
                  AI_S16,
                  "When uncertainty rises on a complex reasoning step"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "dynamically",
                charRange: spanOf(AI_S16, "dynamically"),
                scaffoldTier: 2,
                inlineGloss: "动态地；按实时情况灵活调整地",
                mcqChoices: [],
                etymologyOrTransfer: "相对 statically（静态固定），工程文档高频词",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p5",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 162,
        audioEndSec: 204,
        sentences: [
          {
            sid: "s11",
            audioStartSec: 162,
            audioEndSec: 173,
            rawText: AI_S11,
            zhTranslation:
              "由于路由模块只需少量后训练适配，工程团队可以直接升级现有的开源权重模型，无需从头预训练。",
            xray: {
              subjectRanges: [spanOf(AI_S11, "teams")],
              verbRanges: [spanOf(AI_S11, "can retrofit")],
              objectRanges: [spanOf(AI_S11, "existing open-weight models")],
              dimClauseRanges: [
                spanOf(
                  AI_S11,
                  "Because the routing head requires only modest post-training adaptation"
                ),
                spanOf(AI_S11, "without pretraining from scratch"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "retrofit",
                charRange: spanOf(AI_S11, "retrofit"),
                scaffoldTier: 0,
                inlineGloss: "改造升级（为旧设备或已有模型加装新组件）",
                mcqChoices: [],
                etymologyOrTransfer: "retro-（向后/旧物）+ fit（装配）→ 旧物新装",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s12",
            audioStartSec: 173,
            audioEndSec: 184,
            rawText: AI_S12,
            zhTranslation:
              "对于合同审阅、文献调研和长程编程助手等日常场景而言，稀疏路由正把百万词上下文从实验室演示变成人人用得起的默认配置。",
            xray: {
              subjectRanges: [spanOf(AI_S12, "sparse routing")],
              verbRanges: [spanOf(AI_S12, "turns")],
              objectRanges: [spanOf(AI_S12, "million-token context")],
              dimClauseRanges: [
                spanOf(
                  AI_S12,
                  "For everyday applications such as legal review, technical research, and long-horizon coding assistants"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "affordable",
                charRange: spanOf(AI_S12, "affordable"),
                scaffoldTier: 2,
                inlineGloss: "负担得起的；成本可控的",
                mcqChoices: [],
                etymologyOrTransfer: "afford（承担得起）+ -able → 价格亲民、算力可控",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s17",
            audioStartSec: 184,
            audioEndSec: 194,
            rawText: AI_S17,
            zhTranslation:
              "在生产推理集群中，显存带宽压力下降会直接转化为更高的并发批处理规模，并显著压低每百万词元的推理成本。",
            xray: {
              subjectRanges: [spanOf(AI_S17, "lower memory bandwidth pressure")],
              verbRanges: [spanOf(AI_S17, "translates")],
              objectRanges: [spanOf(AI_S17, "higher concurrent batch sizes")],
              dimClauseRanges: [spanOf(AI_S17, "In production serving clusters")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "concurrent",
                charRange: spanOf(AI_S17, "concurrent"),
                scaffoldTier: 2,
                inlineGloss: "并发的；同时进行的",
                mcqChoices: [],
                etymologyOrTransfer: "con-（共同）+ currere（跑）→ 并行同跑",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s18",
            audioStartSec: 194,
            audioEndSec: 204,
            rawText: AI_S18,
            zhTranslation:
              "随着长上下文工作流在企业软件中成为标配，选择性记忆路由正与量化和投机解码一道，迅速演变为核心架构范式。",
            xray: {
              subjectRanges: [spanOf(AI_S18, "selective memory routing")],
              verbRanges: [spanOf(AI_S18, "is rapidly emerging")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  AI_S18,
                  "As long-context workflows become standard across enterprise software"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "selective",
                charRange: spanOf(AI_S18, "selective"),
                scaffoldTier: 2,
                inlineGloss: "选择性的；有针对性筛选的",
                mcqChoices: [],
                etymologyOrTransfer: "select（挑选）+ -ive → 精准挑出最需要的部分",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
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
    title: "每日晨读：美债波动如何传导至东京与欧洲市场",
    sourceMeta: {
      publisher: "每日晨读",
      publishedAt: HOURS_AGO(1),
      originalUrl: null,
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis:
        "美债利率、日银购债步伐与欧洲产业预算彼此牵动，构成今日全球金融市场的同一条主线。",
      causalChain: [
        "美国隔夜资金偏紧，抬升长期国债收益率",
        "东京债市顺势上调超长期利率预期",
        "欧洲高借贷成本压缩各国财政补贴空间",
      ],
      knownConceptsFolded: ["duration_risk"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/briefings/morning_radio.opus`,
      durationSec: 144,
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
            audioEndSec: 14,
            rawText: DIGEST_S1,
            zhTranslation:
              "趋紧的回购流动性固化了更高的期限溢价，同时东京债市交易台重新评估了久期风险。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S1, "Tighter repo liquidity")],
              verbRanges: [spanOf(DIGEST_S1, "entrenched")],
              objectRanges: [spanOf(DIGEST_S1, "higher term premia")],
              dimClauseRanges: [
                spanOf(
                  DIGEST_S1,
                  "while Tokyo bond desks repriced duration risk"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "entrench",
                charRange: spanOf(DIGEST_S1, "entrenched"),
                scaffoldTier: 1,
                inlineGloss: "使根深蒂固；牢牢确立",
                mcqChoices: ["固化确立", "临时撤退"],
                etymologyOrTransfer: "en- + trench（战壕）→ 挖壕固守、难以撼动",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              diglotTokens: [
                { surface: "Tighter", lang: "en", reading: null, gloss: "更紧的" },
                { surface: "repo", lang: "en", reading: null, gloss: "回购" },
                { surface: "流动性", lang: "zh", reading: null, gloss: null },
                {
                  surface: "entrenched",
                  lang: "en",
                  reading: null,
                  gloss: "固化了",
                },
                { surface: "高期限溢价", lang: "zh", reading: null, gloss: null },
              ],
            },
          },
          {
            sid: "s2",
            audioStartSec: 14,
            audioEndSec: 28,
            rawText: DIGEST_S2,
            zhTranslation:
              "当纽约基准收益率攀升时，亚洲各主要市场的借贷成本很少能独善其身太久。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S2, "borrowing costs across Asia")],
              verbRanges: [spanOf(DIGEST_S2, "stay insulated")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(DIGEST_S2, "When benchmark yields climb in New York"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "insulate",
                charRange: spanOf(DIGEST_S2, "insulated"),
                scaffoldTier: 1,
                inlineGloss: "隔绝；使免受外部冲击",
                mcqChoices: ["不受影响/隔绝", "迅速放大"],
                etymologyOrTransfer: "来自拉丁语 insula（岛屿）→ 像孤岛一样隔离开",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              diglotTokens: [
                { surface: "当纽约", lang: "zh", reading: null, gloss: null },
                {
                  surface: "benchmark yields",
                  lang: "en",
                  reading: null,
                  gloss: "基准收益率",
                },
                { surface: "走高时，亚洲融资成本很难长期", lang: "zh", reading: null, gloss: null },
                {
                  surface: "insulated",
                  lang: "en",
                  reading: null,
                  gloss: "免受波及",
                },
              ],
            },
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p2",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 28,
        audioEndSec: 78,
        sentences: [
          {
            sid: "s3",
            audioStartSec: 28,
            audioEndSec: 42,
            rawText: DIGEST_S3,
            zhTranslation:
              "在东京，日本央行以审慎温和的节奏削减了月度国债购买规模，以免惊动本土保险机构。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S3, "the Bank of Japan")],
              verbRanges: [spanOf(DIGEST_S3, "trimmed")],
              objectRanges: [
                spanOf(DIGEST_S3, "its monthly government bond purchases"),
              ],
              dimClauseRanges: [
                spanOf(DIGEST_S3, "In Tokyo"),
                spanOf(DIGEST_S3, "to avoid startling domestic insurers"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "measured",
                charRange: spanOf(DIGEST_S3, "measured"),
                scaffoldTier: 1,
                inlineGloss: "审慎的；有节制分寸的",
                mcqChoices: ["审慎有节制的", "仓促激进的"],
                etymologyOrTransfer: "measure（度量）→ 经过权衡、把握好尺度的",
                falseFriendNote: "这里不是“测量过的”，形容政策步调稳健克制",
              },
            ],
            jaDeMorphology: {
              diglotTokens: [
                { surface: "日本央行以", lang: "zh", reading: null, gloss: null },
                {
                  surface: "measured pace",
                  lang: "en",
                  reading: null,
                  gloss: "温和节奏",
                },
                { surface: "缩减购债，避免惊动本土保险机构", lang: "zh", reading: null, gloss: null },
              ],
            },
          },
          {
            sid: "s4",
            audioStartSec: 42,
            audioEndSec: 54,
            rawText: DIGEST_S4,
            zhTranslation:
              "尽管如此，随着本土机构将资金从海外债券回流至国内市场，日本 20 年和 30 年期国债收益率仍小幅走高。",
            xray: {
              subjectRanges: [
                spanOf(DIGEST_S4, "twenty- and thirty-year Japanese yields"),
              ],
              verbRanges: [spanOf(DIGEST_S4, "edged higher")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DIGEST_S4,
                  "as local institutions rotated back from foreign debt into home-market bonds"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "rotate",
                charRange: spanOf(DIGEST_S4, "rotated"),
                scaffoldTier: 2,
                inlineGloss: "（资金）轮动、调仓切换",
                mcqChoices: [],
                etymologyOrTransfer: "金融市场常用 rotate into / out of 表示资金切换方向",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s10",
            audioStartSec: 54,
            audioEndSec: 66,
            rawText: DIGEST_S10,
            zhTranslation:
              "数十年来，超低日元利率一直扮演着全球资金锚的角色，吸引投资者借入低息日元去配置海外高息资产。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S10, "ultra-low Japanese rates")],
              verbRanges: [spanOf(DIGEST_S10, "acted")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(DIGEST_S10, "For decades"),
                spanOf(
                  DIGEST_S10,
                  "that encouraged investors to borrow cheaply in yen and buy higher-yielding assets abroad"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "encourage",
                charRange: spanOf(DIGEST_S10, "encouraged"),
                scaffoldTier: 2,
                inlineGloss: "促使；鼓励",
                mcqChoices: [],
                etymologyOrTransfer: "en- + courage → 激励、推动某种行为",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s11",
            audioStartSec: 66,
            audioEndSec: 78,
            rawText: DIGEST_S11,
            zhTranslation:
              "因此，东京迈向政策正常化的哪怕一小步，也会重塑从悉尼到法兰克福的跨境资金流向。",
            xray: {
              subjectRanges: [
                spanOf(
                  DIGEST_S11,
                  "Even incremental steps toward policy normalization in Tokyo"
                ),
              ],
              verbRanges: [spanOf(DIGEST_S11, "reshape")],
              objectRanges: [spanOf(DIGEST_S11, "cross-border portfolio flows")],
              dimClauseRanges: [spanOf(DIGEST_S11, "from Sydney to Frankfurt")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "incremental",
                charRange: spanOf(DIGEST_S11, "incremental"),
                scaffoldTier: 1,
                inlineGloss: "循序渐进的；小步递增的",
                mcqChoices: ["循序渐进的", "一步到位的"],
                etymologyOrTransfer: "increment（增量）+ -al → 一步步小幅推进",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p3",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 78,
        audioEndSec: 114,
        sentences: [
          {
            sid: "s5",
            audioStartSec: 78,
            audioEndSec: 87,
            rawText: DIGEST_S5,
            zhTranslation:
              "在欧洲，各国财政部长正争论如何在不突破本国财政纪律的前提下，扶持清洁能源与芯片工厂建设。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S5, "finance ministers")],
              verbRanges: [spanOf(DIGEST_S5, "debated")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(DIGEST_S5, "Across Europe"),
                spanOf(DIGEST_S5, "without breaching national fiscal rules"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "breach",
                charRange: spanOf(DIGEST_S5, "breaching"),
                scaffoldTier: 1,
                inlineGloss: "违反；突破（规则或上限）",
                mcqChoices: ["违反/突破", "巩固维护"],
                etymologyOrTransfer: "常搭配 breach a rule / breach a contract",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s6",
            audioStartSec: 87,
            audioEndSec: 96,
            rawText: DIGEST_S6,
            zhTranslation:
              "全球利率居高不下，意味着政府一旦靠举债推进雄心勃勃的产业计划，所能承受的容错空间就会更小。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S6, "Higher global yields")],
              verbRanges: [spanOf(DIGEST_S6, "leave")],
              objectRanges: [spanOf(DIGEST_S6, "smaller margins for error")],
              dimClauseRanges: [
                spanOf(
                  DIGEST_S6,
                  "whenever they fund ambitious industrial plans through new borrowing"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "ambitious",
                charRange: spanOf(DIGEST_S6, "ambitious"),
                scaffoldTier: 2,
                inlineGloss: "宏大的；雄心勃勃的",
                mcqChoices: [],
                etymologyOrTransfer: "常见于政策报道，形容目标高远、投入巨大的计划",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s7",
            audioStartSec: 96,
            audioEndSec: 105,
            rawText: DIGEST_S7,
            zhTranslation:
              "外汇交易员对此作出的反应很直接：更青睐那些财政锚点清晰、经常项目顺差稳健的经济体。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S7, "Currency traders")],
              verbRanges: [spanOf(DIGEST_S7, "responded")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DIGEST_S7,
                  "by favoring economies with clearer fiscal anchors and steadier current-account surpluses"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "surplus",
                charRange: spanOf(DIGEST_S7, "surpluses"),
                scaffoldTier: 1,
                inlineGloss: "顺差；盈余",
                mcqChoices: ["顺差/盈余", "赤字/缺口"],
                etymologyOrTransfer: "sur-（超出）+ plus（多）→ 收大于支，反义词 deficit",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s12",
            audioStartSec: 105,
            audioEndSec: 114,
            rawText: DIGEST_S12,
            zhTranslation:
              "行业协会警告说，能源补贴政策长期悬而未决，可能会推迟德国、法国和意大利北部的建厂决策。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S12, "Industrial groups")],
              verbRanges: [spanOf(DIGEST_S12, "warn")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DIGEST_S12,
                  "that prolonged uncertainty over energy subsidies could delay factory decisions across Germany, France, and northern Italy"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "prolonged",
                charRange: spanOf(DIGEST_S12, "prolonged"),
                scaffoldTier: 1,
                inlineGloss: "持续漫长的；拖延已久的",
                mcqChoices: ["持续漫长的", "短暂轻微的"],
                etymologyOrTransfer: "pro-（向前）+ long（拉长）→ 持续很久",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p4",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 114,
        audioEndSec: 144,
        sentences: [
          {
            sid: "s8",
            audioStartSec: 114,
            audioEndSec: 124,
            rawText: DIGEST_S8,
            zhTranslation:
              "把这三个地区放在一起看，就能发现全球资本流动如何紧密地交织成同一张定价网络。",
            xray: {
              subjectRanges: [spanOf(DIGEST_S8, "these three regions")],
              verbRanges: [spanOf(DIGEST_S8, "show")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DIGEST_S8,
                  "how closely global capital flows are woven into a single pricing web"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "weave",
                charRange: spanOf(DIGEST_S8, "woven"),
                scaffoldTier: 2,
                inlineGloss: "交织；编织在一起",
                mcqChoices: [],
                etymologyOrTransfer: "不规则变化 weave – wove – woven",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s9",
            audioStartSec: 124,
            audioEndSec: 134,
            rawText: DIGEST_S9,
            zhTranslation:
              "对照阅读英、日、德三语关于同一事件的报道，会让你更容易看清背后共同的市场力量。",
            xray: {
              subjectRanges: [
                spanOf(
                  DIGEST_S9,
                  "Reading one story across English, Japanese, and German headlines"
                ),
              ],
              verbRanges: [spanOf(DIGEST_S9, "makes")],
              objectRanges: [spanOf(DIGEST_S9, "those shared market forces")],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "spot",
                charRange: spanOf(DIGEST_S9, "spot"),
                scaffoldTier: 2,
                inlineGloss: "发现；敏锐看出",
                mcqChoices: [],
                etymologyOrTransfer: "比 notice 更地道口语，常用于 spot a trend / spot a pattern",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: null,
          },
          {
            sid: "s13",
            audioStartSec: 134,
            audioEndSec: 144,
            rawText: DIGEST_S13,
            zhTranslation:
              "把资金面压力、央行资产负债表与各国财政规则放在一起观察，就能把零散杂乱的每日新闻拼成一幅连贯的宏观图景。",
            xray: {
              subjectRanges: [
                spanOf(
                  DIGEST_S13,
                  "Keeping an eye on funding stress, central bank balance sheets, and fiscal rules together"
                ),
              ],
              verbRanges: [spanOf(DIGEST_S13, "turns")],
              objectRanges: [spanOf(DIGEST_S13, "noisy daily headlines")],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "coherent",
                charRange: spanOf(DIGEST_S13, "coherent"),
                scaffoldTier: 1,
                inlineGloss: "条理清晰的；连贯自洽的",
                mcqChoices: ["清晰连贯的", "支离破碎的"],
                etymologyOrTransfer: "co-（共同）+ here（粘连）→ 前后贯通、逻辑顺畅",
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
        headline: "日銀の国債買入減額が超長期ゾーンの利回りを押し上げた",
        audioStartSec: 144,
        audioEndSec: 152,
        bunsetsuTokens: [
          {
            surface: "日銀",
            reading: "にちぎん",
            gloss: "日本央行",
            hideFurigana: true,
          },
          { surface: "の", reading: null, gloss: "的", hideFurigana: true },
          {
            surface: "国債買入減額",
            reading: "こくさいかいいれげんがく",
            gloss: "缩减购债规模",
            hideFurigana: false,
          },
          { surface: "が", reading: null, gloss: "主语助词", hideFurigana: true },
        ],
        verbLego: [
          {
            surface: "押し上げた",
            bricks: ["押す", "上げる", "た"],
            meaningZh: "推高（收益率）",
          },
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
      originalUrl: "https://www.faz.net/aktuell/wirtschaft/",
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis:
        "德国联邦政府力推半导体产业补贴，但在预算委员会面临宪法债务上限和欧盟单一市场公平竞争的双重考验。",
      causalChain: [
        "政府提交新的半导体补贴方案以吸引芯片建厂",
        "宪法“债务刹车”限制了财政空间，议会质疑长期负担",
        "欧盟其他成员国担心各国单边补贴扭曲统一市场",
      ],
      knownConceptsFolded: ["schuldenbremse"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_DE_ID}/narration.opus`,
      durationSec: 152,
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
            audioEndSec: 10,
            rawText: DE_S1,
            zhTranslation:
              "德国联邦政府已向预算委员会提交了一项新的半导体产业补贴计划。",
            xray: {
              subjectRanges: [spanOf(DE_S1, "Die Bundesregierung")],
              verbRanges: [
                spanOf(DE_S1, "hat"),
                spanOf(DE_S1, "eingebracht"),
              ],
              objectRanges: [spanOf(DE_S1, "ein neues Subventionsprogramm")],
              dimClauseRanges: [spanOf(DE_S1, "im Haushaltsausschuss")],
              syntaxArcs: [
                {
                  fromRange: spanOf(DE_S1, "hat"),
                  toRange: spanOf(DE_S1, "eingebracht"),
                  label: "动词框架：hat ... eingebracht（已提交）",
                  kind: "satzklammer",
                },
              ],
            },
            targets: [
              {
                lemma: "einbringen",
                charRange: spanOf(DE_S1, "eingebracht"),
                scaffoldTier: 0,
                inlineGloss: "提交（议案）；引入",
                mcqChoices: [],
                etymologyOrTransfer: "可分动词 ein-（入）+ bringen（带来）",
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
          {
            sid: "s2",
            audioStartSec: 10,
            audioEndSec: 19,
            rawText: DE_S2,
            zhTranslation:
              "柏林希望凭借这笔新增资金吸引国际芯片制造商落户，并保障欧洲关键供应链的安全。",
            xray: {
              subjectRanges: [spanOf(DE_S2, "Berlin")],
              verbRanges: [
                spanOf(DE_S2, "will"),
                spanOf(DE_S2, "anziehen"),
                spanOf(DE_S2, "absichern"),
              ],
              objectRanges: [spanOf(DE_S2, "internationale Chiphersteller")],
              dimClauseRanges: [spanOf(DE_S2, "Mit den zusätzlichen Mitteln")],
              syntaxArcs: [
                {
                  fromRange: spanOf(DE_S2, "will"),
                  toRange: spanOf(DE_S2, "absichern"),
                  label: "情态动词框架：will ... absichern（希望保障）",
                  kind: "satzklammer",
                },
              ],
            },
            targets: [
              {
                lemma: "anziehen",
                charRange: spanOf(DE_S2, "anziehen"),
                scaffoldTier: 1,
                inlineGloss: "吸引（企业、投资等）",
                mcqChoices: ["吸引（投资）", "推迟取消"],
                etymologyOrTransfer: "an-（朝向）+ ziehen（拉）→ 吸引过来",
                falseFriendNote: "日常也表示“穿衣服”，经济报道中常指吸引投资",
              },
              {
                lemma: "absichern",
                charRange: spanOf(DE_S2, "absichern"),
                scaffoldTier: 0,
                inlineGloss: "保障安全；稳固",
                mcqChoices: [],
                etymologyOrTransfer: "ab- + sichern（确保安全）",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Chiphersteller",
                  parts: ["Chip (芯片)", "Hersteller (制造商)"],
                  meaningZh: "芯片制造商",
                },
                {
                  word: "Lieferketten",
                  parts: ["Liefer (供应)", "Ketten (链条)"],
                  meaningZh: "供应链",
                },
              ],
              satzklammerArc: {
                auxRange: spanOf(DE_S2, "will"),
                verbEndRange: spanOf(DE_S2, "absichern"),
                label: "will ... absichern",
              },
              activatedPhonemes: ["ie", "ch", "st"],
            },
          },
          {
            sid: "s3",
            audioStartSec: 19,
            audioEndSec: 28,
            rawText: DE_S3,
            zhTranslation:
              "对于德国东部的许多工业地区来说，规划中的芯片工厂被视为创造高技能就业岗位的重要引擎。",
            xray: {
              subjectRanges: [spanOf(DE_S3, "die geplanten Werke")],
              verbRanges: [spanOf(DE_S3, "gelten")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(DE_S3, "Für viele Industrieregionen im Osten des Landes"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "gelten",
                charRange: spanOf(DE_S3, "gelten"),
                scaffoldTier: 2,
                inlineGloss: "被视为……（常搭配 gelten als）",
                mcqChoices: [],
                etymologyOrTransfer: "德语新闻高频固定搭配 gelten als + 名词",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Industrieregionen",
                  parts: ["Industrie (工业)", "Regionen (地区)"],
                  meaningZh: "工业地区",
                },
                {
                  word: "Arbeitsplätze",
                  parts: ["Arbeit (工作)", "Plätze (岗位)"],
                  meaningZh: "就业岗位",
                },
              ],
              activatedPhonemes: ["ä", "tz", "ig"],
            },
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p2",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 28,
        audioEndSec: 70,
        sentences: [
          {
            sid: "s4",
            audioStartSec: 28,
            audioEndSec: 40,
            rawText: DE_S4,
            zhTranslation:
              "与此同时，该方案在议会遭到强烈批评，因为写入宪法的“债务刹车”规则把财政回旋空间卡得很紧。",
            xray: {
              subjectRanges: [spanOf(DE_S4, "das Vorhaben")],
              verbRanges: [spanOf(DE_S4, "stößt")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DE_S4,
                  "weil die verfassungsrechtliche Schuldenbremse den finanziellen Spielraum eng begrenzt"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "Vorhaben",
                charRange: spanOf(DE_S4, "Vorhaben"),
                scaffoldTier: 0,
                inlineGloss: "计划；立法提案",
                mcqChoices: [],
                etymologyOrTransfer: "由动词 vorhaben（打算）名词化而来",
                falseFriendNote: null,
              },
              {
                lemma: "Spielraum",
                charRange: spanOf(DE_S4, "Spielraum"),
                scaffoldTier: 1,
                inlineGloss: "回旋余地；政策空间",
                mcqChoices: ["回旋空间", "支出清单"],
                etymologyOrTransfer: "Spiel（活动）+ Raum（空间）→ 可操作空间",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Schuldenbremse",
                  parts: ["Schulden (债务)", "Bremse (刹车)"],
                  meaningZh: "债务刹车（德国宪法举债上限）",
                },
                {
                  word: "Spielraum",
                  parts: ["Spiel (活动)", "Raum (空间)"],
                  meaningZh: "回旋空间",
                },
              ],
              activatedPhonemes: ["sp", "ö", "ß", "sch"],
            },
          },
          {
            sid: "s5",
            audioStartSec: 40,
            audioEndSec: 50,
            rawText: DE_S5,
            zhTranslation:
              "预算专家警告称，多年期的补贴承诺可能会给未来的联邦财政预算带来长期负担。",
            xray: {
              subjectRanges: [spanOf(DE_S5, "Haushaltsexperten")],
              verbRanges: [spanOf(DE_S5, "warnen")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DE_S5,
                  "dass langfristige Förderzusagen künftige Bundeshaushalte dauerhaft belasten könnten"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "belasten",
                charRange: spanOf(DE_S5, "belasten"),
                scaffoldTier: 1,
                inlineGloss: "加重负担；使承压",
                mcqChoices: ["加重负担", "彻底消除"],
                etymologyOrTransfer: "be- + Last（重担）→ 施加压力或财政负担",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Haushaltsexperten",
                  parts: ["Haushalt (预算)", "Experten (专家)"],
                  meaningZh: "预算专家",
                },
                {
                  word: "Förderzusagen",
                  parts: ["Förder (扶持)", "Zusagen (承诺)"],
                  meaningZh: "补贴承诺",
                },
              ],
              activatedPhonemes: ["ö", "ü", "ng"],
            },
          },
          {
            sid: "s11",
            audioStartSec: 50,
            audioEndSec: 60,
            rawText: DE_S11,
            zhTranslation:
              "支持者则反驳称，如果缺少有针对性的启动资金，德国在与美国和亚洲的全球产业区位竞争中就会掉队。",
            xray: {
              subjectRanges: [spanOf(DE_S11, "Befürworter")],
              verbRanges: [spanOf(DE_S11, "halten")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DE_S11,
                  "dass Deutschland ohne gezielte Anschubfinanzierung im globalen Standortwettbewerb mit den Vereinigten Staaten und Asien zurückfallen würde"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "zurückfallen",
                charRange: spanOf(DE_S11, "zurückfallen"),
                scaffoldTier: 1,
                inlineGloss: "落后；掉队",
                mcqChoices: ["落后掉队", "领先超越"],
                etymologyOrTransfer: "zurück（向后）+ fallen（跌落）→ 落到后面",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Anschubfinanzierung",
                  parts: ["Anschub (启动推动)", "Finanzierung (融资拨款)"],
                  meaningZh: "启动资金",
                },
                {
                  word: "Standortwettbewerb",
                  parts: ["Standort (区位)", "Wettbewerb (竞争)"],
                  meaningZh: "产业区位竞争",
                },
              ],
              activatedPhonemes: ["ü", "sch", "ie"],
            },
          },
          {
            sid: "s12",
            audioStartSec: 60,
            audioEndSec: 70,
            rawText: DE_S12,
            zhTranslation:
              "尤其是在关键技术领域，欧洲绝不能为了短期的财政紧缩目标而牺牲自身的战略行动力。",
            xray: {
              subjectRanges: [spanOf(DE_S12, "Europa")],
              verbRanges: [spanOf(DE_S12, "dürfe"), spanOf(DE_S12, "opfern")],
              objectRanges: [spanOf(DE_S12, "seine strategische Handlungsfähigkeit")],
              dimClauseRanges: [spanOf(DE_S12, "Vor allem bei kritischen Technologien")],
              syntaxArcs: [
                {
                  fromRange: spanOf(DE_S12, "dürfe"),
                  toRange: spanOf(DE_S12, "opfern"),
                  label: "情态动词框架：dürfe ... opfern（不应牺牲）",
                  kind: "satzklammer",
                },
              ],
            },
            targets: [
              {
                lemma: "opfern",
                charRange: spanOf(DE_S12, "opfern"),
                scaffoldTier: 1,
                inlineGloss: "牺牲；放弃",
                mcqChoices: ["牺牲放弃", "优先保障"],
                etymologyOrTransfer: "来自名词 Opfer（牺牲品），政经报道常用词",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Handlungsfähigkeit",
                  parts: ["Handlung (行动)", "Fähigkeit (能力)"],
                  meaningZh: "行动能力",
                },
                {
                  word: "Sparzielen",
                  parts: ["Spar (紧缩节省)", "Zielen (目标)"],
                  meaningZh: "节支目标",
                },
              ],
              satzklammerArc: {
                auxRange: spanOf(DE_S12, "dürfe"),
                verbEndRange: spanOf(DE_S12, "opfern"),
                label: "dürfe ... opfern",
              },
              activatedPhonemes: ["ü", "pf", "heit"],
            },
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p3",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 70,
        audioEndSec: 110,
        sentences: [
          {
            sid: "s6",
            audioStartSec: 70,
            audioEndSec: 80,
            rawText: DE_S6,
            zhTranslation:
              "在布鲁塞尔，其他欧盟成员国同样带着越来越多的怀疑审视德国的产业扶持政策。",
            xray: {
              subjectRanges: [spanOf(DE_S6, "andere Mitgliedstaaten")],
              verbRanges: [spanOf(DE_S6, "verfolgen")],
              objectRanges: [spanOf(DE_S6, "die deutsche Förderpolitik")],
              dimClauseRanges: [
                spanOf(DE_S6, "Auch in Brüssel"),
                spanOf(DE_S6, "mit wachsender Skepsis"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "verfolgen",
                charRange: spanOf(DE_S6, "verfolgen"),
                scaffoldTier: 2,
                inlineGloss: "密切关注；追踪（动态）",
                mcqChoices: [],
                etymologyOrTransfer: "ver- + folgen（跟随）→ 持续关注事态进展",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Mitgliedstaaten",
                  parts: ["Mitglied (成员)", "Staaten (国家)"],
                  meaningZh: "成员国",
                },
                {
                  word: "Förderpolitik",
                  parts: ["Förder (扶持)", "Politik (政策)"],
                  meaningZh: "扶持政策",
                },
              ],
              activatedPhonemes: ["eu", "v", "ch"],
            },
          },
          {
            sid: "s7",
            audioStartSec: 80,
            audioEndSec: 90,
            rawText: DE_S7,
            zhTranslation:
              "规模较小的经济体担心，财力雄厚的国家通过本国数十亿欧元的补贴扭曲欧洲统一大市场。",
            xray: {
              subjectRanges: [spanOf(DE_S7, "Kleinere Volkswirtschaften")],
              verbRanges: [spanOf(DE_S7, "befürchten")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DE_S7,
                  "dass finanzstarke Länder den europäischen Binnenmarkt durch nationale Milliardenhilfen verzerren"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "verzerren",
                charRange: spanOf(DE_S7, "verzerren"),
                scaffoldTier: 0,
                inlineGloss: "扭曲（市场或竞争秩序）",
                mcqChoices: [],
                etymologyOrTransfer: "常用于 den Wettbewerb / Binnenmarkt verzerren",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Volkswirtschaften",
                  parts: ["Volk (国民)", "Wirtschaften (经济体)"],
                  meaningZh: "国民经济体",
                },
                {
                  word: "Binnenmarkt",
                  parts: ["Binnen (内部)", "Markt (市场)"],
                  meaningZh: "单一内部市场",
                },
              ],
              activatedPhonemes: ["z", "ä", "ü"],
            },
          },
          {
            sid: "s8",
            audioStartSec: 90,
            audioEndSec: 100,
            rawText: DE_S8,
            zhTranslation:
              "因此，多个欧洲国家首都呼吁设立共同的欧洲投资基金，以取代各自为战的单边计划。",
            xray: {
              subjectRanges: [spanOf(DE_S8, "mehrere Hauptstädte")],
              verbRanges: [spanOf(DE_S8, "fordern")],
              objectRanges: [
                spanOf(DE_S8, "einen gemeinsamen europäischen Investitionsfonds"),
              ],
              dimClauseRanges: [spanOf(DE_S8, "statt isolierter Einzelprogramme")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "fordern",
                charRange: spanOf(DE_S8, "fordern"),
                scaffoldTier: 2,
                inlineGloss: "要求；呼吁",
                mcqChoices: [],
                etymologyOrTransfer: "注意区别 fordern（要求）与 fördern（促进、补贴）",
                falseFriendNote: "少两个变音点：fordern 是“要求”，fördern 是“扶持”",
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Investitionsfonds",
                  parts: ["Investition (投资)", "Fonds (基金)"],
                  meaningZh: "投资基金",
                },
                {
                  word: "Einzelprogramme",
                  parts: ["Einzel (单独)", "Programme (计划)"],
                  meaningZh: "单边计划",
                },
              ],
              activatedPhonemes: ["tion", "ei", "st"],
            },
          },
          {
            sid: "s13",
            audioStartSec: 100,
            audioEndSec: 110,
            rawText: DE_S13,
            zhTranslation:
              "欧盟委员会因此正在寻找清晰的规则护栏，既支持战略项目落地，又为所有地区守住公平竞争条件。",
            xray: {
              subjectRanges: [spanOf(DE_S13, "Die Europäische Kommission")],
              verbRanges: [spanOf(DE_S13, "sucht")],
              objectRanges: [spanOf(DE_S13, "klaren Leitplanken")],
              dimClauseRanges: [
                spanOf(
                  DE_S13,
                  "die strategische Projekte ermöglichen und zugleich faire Bedingungen für alle Regionen wahren"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "wahren",
                charRange: spanOf(DE_S13, "wahren"),
                scaffoldTier: 0,
                inlineGloss: "维护；守住（公平条件或利益）",
                mcqChoices: [],
                etymologyOrTransfer: "正式书面语，常搭配 faire Bedingungen / Interessen wahren",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Leitplanken",
                  parts: ["Leit (引导)", "Planken (护栏)"],
                  meaningZh: "规则护栏；政策边界",
                },
              ],
              activatedPhonemes: ["ei", "ch", "ung"],
            },
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p4",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 110,
        audioEndSec: 152,
        sentences: [
          {
            sid: "s9",
            audioStartSec: 110,
            audioEndSec: 120,
            rawText: DE_S9,
            zhTranslation:
              "不过经济学家强调，单靠财政拨款本身并不能长久稳固德国工业的竞争力。",
            xray: {
              subjectRanges: [spanOf(DE_S9, "Ökonomen")],
              verbRanges: [spanOf(DE_S9, "betonen")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DE_S9,
                  "dass Geldzahlungen allein die Wettbewerbsfähigkeit der Industrie nicht dauerhaft sichern werden"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "betonen",
                charRange: spanOf(DE_S9, "betonen"),
                scaffoldTier: 2,
                inlineGloss: "强调；着重指出",
                mcqChoices: [],
                etymologyOrTransfer: "be- + Ton（音调）→ 加重语气、强调",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Wettbewerbsfähigkeit",
                  parts: ["Wettbewerb (竞争)", "Fähigkeit (能力)"],
                  meaningZh: "竞争力",
                },
              ],
              activatedPhonemes: ["heit", "w", "ä"],
            },
          },
          {
            sid: "s10",
            audioStartSec: 120,
            audioEndSec: 130,
            rawText: DE_S10,
            zhTranslation:
              "真正起决定作用的，依然是稳定可预期的电价、更高效的审批流程，以及对科研和专业人才的定向投入。",
            xray: {
              subjectRanges: [
                spanOf(
                  DE_S10,
                  "verlässliche Strompreise, schnellere Genehmigungsverfahren und gezielte Investitionen in Forschung und Fachkräfte"
                ),
              ],
              verbRanges: [spanOf(DE_S10, "bleiben")],
              objectRanges: [],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "verlässlich",
                charRange: spanOf(DE_S10, "verlässliche"),
                scaffoldTier: 1,
                inlineGloss: "稳定可靠的；可信赖的",
                mcqChoices: ["稳定可靠的", "临时的"],
                etymologyOrTransfer: "来自 sich verlassen auf（信赖）",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Strompreise",
                  parts: ["Strom (电力)", "Preise (价格)"],
                  meaningZh: "电价",
                },
                {
                  word: "Genehmigungsverfahren",
                  parts: ["Genehmigung (审批)", "Verfahren (流程)"],
                  meaningZh: "审批流程",
                },
                {
                  word: "Fachkräfte",
                  parts: ["Fach (专业)", "Kräfte (人才/力量)"],
                  meaningZh: "专业技术人才",
                },
              ],
              activatedPhonemes: ["ung", "sch", "ä", "ei"],
            },
          },
          {
            sid: "s14",
            audioStartSec: 130,
            audioEndSec: 141,
            rawText: DE_S14,
            zhTranslation:
              "企业联合会指出，相比缺少补贴，高企的能源成本和繁琐的监管规定往往更严重地拖累了中小企业发展。",
            xray: {
              subjectRanges: [spanOf(DE_S14, "Unternehmensverbände")],
              verbRanges: [spanOf(DE_S14, "weisen")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DE_S14,
                  "dass hohe Energiekosten und komplexe Auflagen mittelständische Betriebe oft stärker bremsen als fehlende Zuschüsse"
                ),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "bremsen",
                charRange: spanOf(DE_S14, "bremsen"),
                scaffoldTier: 2,
                inlineGloss: "拖累；放慢速度（原义刹车）",
                mcqChoices: [],
                etymologyOrTransfer: "与前文 Schuldenbremse 中的 Bremse 同源",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Unternehmensverbände",
                  parts: ["Unternehmen (企业)", "Verbände (联合会)"],
                  meaningZh: "企业联合会",
                },
                {
                  word: "Energiekosten",
                  parts: ["Energie (能源)", "Kosten (成本)"],
                  meaningZh: "能源成本",
                },
              ],
              activatedPhonemes: ["ie", "ä", "sch"],
            },
          },
          {
            sid: "s15",
            audioStartSec: 141,
            audioEndSec: 152,
            rawText: DE_S15,
            zhTranslation:
              "因此，这项妥协方案能否在联邦议院获得稳定多数支持，很可能成为检验整个任期经济政策走向的试金石。",
            xray: {
              subjectRanges: [
                spanOf(
                  DE_S15,
                  "Ob der geplante Kompromiss im Bundestag eine stabile Mehrheit findet"
                ),
              ],
              verbRanges: [spanOf(DE_S15, "dürfte"), spanOf(DE_S15, "werden")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(
                  DE_S15,
                  "für die wirtschaftspolitische Richtung der gesamten Legislaturperiode"
                ),
              ],
              syntaxArcs: [
                {
                  fromRange: spanOf(DE_S15, "dürfte"),
                  toRange: spanOf(DE_S15, "werden"),
                  label: "推测情态框架：dürfte ... werden（很可能成为）",
                  kind: "satzklammer",
                },
              ],
            },
            targets: [
              {
                lemma: "Prüfstein",
                charRange: spanOf(DE_S15, "Prüfstein"),
                scaffoldTier: 0,
                inlineGloss: "试金石；关键考验",
                mcqChoices: [],
                etymologyOrTransfer: "prüfen（检验）+ Stein（石头）→ 检验成色的试金石",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                {
                  word: "Prüfstein",
                  parts: ["Prüf (检验)", "Stein (石)"],
                  meaningZh: "试金石",
                },
                {
                  word: "Legislaturperiode",
                  parts: ["Legislatur (立法)", "Periode (周期/任期)"],
                  meaningZh: "议会任期",
                },
              ],
              satzklammerArc: {
                auxRange: spanOf(DE_S15, "dürfte"),
                verbEndRange: spanOf(DE_S15, "werden"),
                label: "dürfte ... werden",
              },
              activatedPhonemes: ["ü", "ei", "st"],
            },
          },
        ],
        inlineAssets: [],
      },
    ],
    triLingualRelayAttach: null,
  },
  [SEED_ARTICLE_JA_ID]: {
    bundleVersion: "1.0",
    articleId: SEED_ARTICLE_JA_ID,
    lang: "ja",
    renderMode: "FULL_ARTICLE",
    domain: "finance",
    title: "日銀の追加利上げ検討と長期金利・円相場の行方",
    sourceMeta: {
      publisher: "日本銀行・東京市場解説",
      publishedAt: HOURS_AGO(4),
      originalUrl: "https://www.boj.or.jp/",
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis:
        "日本春季加薪向服务价格传导增强了加息预期，推动日本长期国债收益率走高，并引发日元套息交易头寸调整。",
      causalChain: [
        "中小企业跟进加薪，服务类通胀粘性抬升",
        "日本央行审慎评估追加加息并缩减购债规模",
        "日美利差收窄预期带动债市重估与日元波动",
      ],
      knownConceptsFolded: ["boj_policy", "yen_carry"],
    },
    audioTrack: {
      r2Key: `users/${DEFAULT_USER_ID}/bundles/${SEED_ARTICLE_JA_ID}/narration.opus`,
      durationSec: 144,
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
            audioEndSec: 12,
            rawText: JA_S1,
            zhTranslation:
              "日本央行一边观察物价与薪资的良性循环是否持续，一边审慎评估进一步加息的时机。",
            xray: {
              subjectRanges: [spanOf(JA_S1, "日本銀行")],
              verbRanges: [spanOf(JA_S1, "検討している")],
              objectRanges: [spanOf(JA_S1, "追加利上げの時期")],
              dimClauseRanges: [
                spanOf(JA_S1, "物価と賃金の好循環が続いているかを見極めつつ"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "追加利上げ",
                charRange: spanOf(JA_S1, "追加利上げ"),
                scaffoldTier: 1,
                inlineGloss: "进一步加息；再次上调利率",
                mcqChoices: ["进一步加息", "维持零利率"],
                etymologyOrTransfer: "利（利息）+ 上げ（上调），日本宏观新闻超高频词",
                falseFriendNote: null,
              },
              {
                lemma: "検討",
                charRange: spanOf(JA_S1, "検討"),
                scaffoldTier: 0,
                inlineGloss: "研究、评估、商讨方案",
                mcqChoices: [],
                etymologyOrTransfer: "政策声明中常见，表示正在认真研判而非认错",
                falseFriendNote: "不是中文“检讨认错”，而是研究讨论方案",
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "日本銀行", reading: "にっぽんぎんこう", gloss: "日本央行", hideFurigana: false },
                { surface: "は", reading: null, gloss: "主题助词", hideFurigana: true },
                { surface: "追加利上げ", reading: "ついかりあげ", gloss: "进一步加息", hideFurigana: false },
                { surface: "検討している", reading: "けんとうしている", gloss: "正在评估", hideFurigana: false },
              ],
              verbLego: [
                {
                  surface: "検討している",
                  bricks: ["検討", "する", "て(连接)", "いる(进行)"],
                  meaningZh: "正在持续研究评估",
                },
              ],
              falseFriends: [
                {
                  term: "検討",
                  misleadingZh: "检讨 / 认错",
                  actualMeaning: "研究、评估、讨论方案",
                },
              ],
              activatedKana: ["け", "ん", "と", "う", "り", "あ"],
            },
          },
          {
            sid: "s2",
            audioStartSec: 12,
            audioEndSec: 24,
            rawText: JA_S2,
            zhTranslation:
              "今年的春季劳资谈判中，加薪不仅覆盖大企业，也扩散至中小企业，并进一步向服务价格传导。",
            xray: {
              subjectRanges: [spanOf(JA_S2, "賃上げ")],
              verbRanges: [spanOf(JA_S2, "広がり"), spanOf(JA_S2, "進んだ")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S2, "今年の春闘では")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "春闘",
                charRange: spanOf(JA_S2, "春闘"),
                scaffoldTier: 0,
                inlineGloss: "春季劳资谈判（决定日本年度加薪幅度）",
                mcqChoices: [],
                etymologyOrTransfer: "春季生活闘争的简称，每年 3 月公布关键涨幅",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "春闘", reading: "しゅんとう", gloss: "春季劳资谈判", hideFurigana: false },
                { surface: "賃上げ", reading: "ちんあげ", gloss: "加薪", hideFurigana: false },
                { surface: "転嫁", reading: "てんか", gloss: "成本向价格传导", hideFurigana: false },
              ],
              activatedKana: ["し", "ん", "と", "う", "ち"],
            },
          },
          {
            sid: "s3",
            audioStartSec: 24,
            audioEndSec: 36,
            rawText: JA_S3,
            zhTranslation:
              "受此影响，债券市场认为政策利率将分阶段上调的预期正在升温。",
            xray: {
              subjectRanges: [spanOf(JA_S3, "見方")],
              verbRanges: [spanOf(JA_S3, "強まっている")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S3, "これを受けて債券市場では")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "政策金利",
                charRange: spanOf(JA_S3, "政策金利"),
                scaffoldTier: 2,
                inlineGloss: "政策利率；基准利率",
                mcqChoices: [],
                etymologyOrTransfer: "金利即利率，并非字面“黄金利润”",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "債券市場", reading: "さいけんしじょう", gloss: "债券市场", hideFurigana: false },
                { surface: "政策金利", reading: "せいさくきんり", gloss: "政策利率", hideFurigana: false },
              ],
              activatedKana: ["さ", "い", "け", "き"],
            },
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p2",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 36,
        audioEndSec: 72,
        sentences: [
          {
            sid: "s4",
            audioStartSec: 36,
            audioEndSec: 48,
            rawText: JA_S4,
            zhTranslation:
              "作为长期利率风向标的十年期国债收益率，在消化日本央行缩减购债计划的同时逐步走高。",
            xray: {
              subjectRanges: [spanOf(JA_S4, "十年物国債の利回り")],
              verbRanges: [spanOf(JA_S4, "上昇した")],
              objectRanges: [],
              dimClauseRanges: [
                spanOf(JA_S4, "日銀による国債買い入れの減額方針を織り込みながら"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "織り込む",
                charRange: spanOf(JA_S4, "織り込み"),
                scaffoldTier: 1,
                inlineGloss: "（市场）提前消化并计入价格",
                mcqChoices: ["提前计入定价", "完全忽略"],
                etymologyOrTransfer: "对应英文 price in，财经报道高频动词",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "利回り", reading: "りまわり", gloss: "收益率", hideFurigana: false },
                { surface: "織り込み", reading: "おりこみ", gloss: "计入定价", hideFurigana: false },
              ],
              activatedKana: ["り", "ま", "わ", "お", "こ"],
            },
          },
          {
            sid: "s5",
            audioStartSec: 48,
            audioEndSec: 60,
            rawText: JA_S5,
            zhTranslation:
              "日本国内的人寿保险公司与商业银行正逐步增加将资金从海外债券回流至日元国债的配置。",
            xray: {
              subjectRanges: [spanOf(JA_S5, "国内の生命保険会社や銀行")],
              verbRanges: [spanOf(JA_S5, "増やしている")],
              objectRanges: [spanOf(JA_S5, "動き")],
              dimClauseRanges: [spanOf(JA_S5, "海外債券から円建て国債へ資金を戻す")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "円建て",
                charRange: spanOf(JA_S5, "円建て"),
                scaffoldTier: 1,
                inlineGloss: "以日元计价的",
                mcqChoices: ["日元计价", "美元结算"],
                etymologyOrTransfer: "～建て 表示计价货币，如 ドル建て（美元计价）",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "円建て", reading: "えんだて", gloss: "日元计价", hideFurigana: false },
                { surface: "国債", reading: "こくさい", gloss: "国债", hideFurigana: false },
              ],
              activatedKana: ["え", "ん", "こ", "く", "さ", "い"],
            },
          },
          {
            sid: "s6",
            audioStartSec: 60,
            audioEndSec: 72,
            rawText: JA_S6,
            zhTranslation:
              "另一方面，利率过快抬升会推高房贷与企业融资成本，因此金融机构正审慎做好资金拨备安排。",
            xray: {
              subjectRanges: [spanOf(JA_S6, "金融機関")],
              verbRanges: [spanOf(JA_S6, "進めている")],
              objectRanges: [spanOf(JA_S6, "慎重な手当て")],
              dimClauseRanges: [
                spanOf(JA_S6, "一方で急激な金利上昇は住宅ローンや企業の借入コストを押し上げるため"),
              ],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "手当て",
                charRange: spanOf(JA_S6, "手当て"),
                scaffoldTier: 0,
                inlineGloss: "资金筹措、拨备或应对安排",
                mcqChoices: [],
                etymologyOrTransfer: "商业与银行语境常指资金拨备或流动性应对",
                falseFriendNote: "此处并非“治疗包扎”，而是资金与风险拨备",
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "金融機関", reading: "きんゆうきかん", gloss: "金融机构", hideFurigana: false },
                { surface: "手当て", reading: "てあて", gloss: "资金拨备安排", hideFurigana: false },
              ],
              falseFriends: [
                {
                  term: "手当て",
                  misleadingZh: "手动操作 / 治病",
                  actualMeaning: "资金拨备、流动性应对措施",
                },
              ],
              activatedKana: ["て", "あ", "き", "ん", "ゆ"],
            },
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p3",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 72,
        audioEndSec: 108,
        sentences: [
          {
            sid: "s7",
            audioStartSec: 72,
            audioEndSec: 84,
            rawText: JA_S7,
            zhTranslation:
              "外汇市场开始聚焦日美利差收窄，此前押注日元贬值的投机头寸接连平仓调整。",
            xray: {
              subjectRanges: [spanOf(JA_S7, "投機筋の持ち高調整")],
              verbRanges: [spanOf(JA_S7, "相次いだ")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S7, "為替市場では日米の金利差縮小が意識され")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "持ち高",
                charRange: spanOf(JA_S7, "持ち高"),
                scaffoldTier: 1,
                inlineGloss: "头寸；持仓规模",
                mcqChoices: ["交易持仓头寸", "最高股价"],
                etymologyOrTransfer: "对应英文 position，常见 持ち高調整（调仓平仓）",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "為替市場", reading: "かわせしじょう", gloss: "外汇市场", hideFurigana: false },
                { surface: "持ち高", reading: "もちだか", gloss: "持仓头寸", hideFurigana: false },
              ],
              activatedKana: ["か", "わ", "せ", "も", "ち"],
            },
          },
          {
            sid: "s8",
            audioStartSec: 84,
            audioEndSec: 96,
            rawText: JA_S8,
            zhTranslation:
              "借入低息日元买入海外高收益资产的日元套息交易，一旦加息预期升温就极易迅速平仓反转。",
            xray: {
              subjectRanges: [spanOf(JA_S8, "円キャリー取引")],
              verbRanges: [spanOf(JA_S8, "巻き戻されやすい")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S8, "利上げ観測が強まると")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "巻き戻す",
                charRange: spanOf(JA_S8, "巻き戻され"),
                scaffoldTier: 0,
                inlineGloss: "（套息或杠杆头寸）平仓反转、回吐",
                mcqChoices: [],
                etymologyOrTransfer: "对应英文 unwind，原义把磁带倒带卷回",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              verbLego: [
                {
                  surface: "巻き戻されやすい",
                  bricks: ["巻き戻す", "れる(被动)", "やすい(容易)"],
                  meaningZh: "容易被迫平仓反转",
                },
              ],
              activatedKana: ["ま", "き", "も", "や", "す", "い"],
            },
          },
          {
            sid: "s9",
            audioStartSec: 96,
            audioEndSec: 108,
            rawText: JA_S9,
            zhTranslation:
              "在东京股市中，每当汇率波动放大时，以出口板块为核心的股价走势也容易陷入震荡。",
            xray: {
              subjectRanges: [spanOf(JA_S9, "値動き")],
              verbRanges: [spanOf(JA_S9, "不安定になりやすい")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S9, "為替の振れ幅が大きくなる局面では")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "振れ幅",
                charRange: spanOf(JA_S9, "振れ幅"),
                scaffoldTier: 2,
                inlineGloss: "波动幅度；震荡区间",
                mcqChoices: [],
                etymologyOrTransfer: "来自 振れる（摆动）+ 幅（幅度）",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "輸出関連株", reading: "ゆしゅつかんれんかぶ", gloss: "出口概念股", hideFurigana: false },
                { surface: "値動き", reading: "ねうごき", gloss: "价格波动", hideFurigana: false },
              ],
              activatedKana: ["ゆ", "し", "つ", "ね", "う"],
            },
          },
        ],
        inlineAssets: [],
      },
      {
        pid: "p4",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 108,
        audioEndSec: 144,
        sentences: [
          {
            sid: "s10",
            audioStartSec: 108,
            audioEndSec: 120,
            rawText: JA_S10,
            zhTranslation:
              "经济学界中依然普遍担忧，若货币政策正常化操之过急，可能会冷却居民消费的复苏势头。",
            xray: {
              subjectRanges: [spanOf(JA_S10, "懸念")],
              verbRanges: [spanOf(JA_S10, "根強い")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S10, "金融政策の正常化を急ぎすぎれば個人消費の回復を冷やすとの")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "根強い",
                charRange: spanOf(JA_S10, "根強い"),
                scaffoldTier: 1,
                inlineGloss: "根深蒂固的；依然普遍存在的",
                mcqChoices: ["根深蒂固的", "转瞬即逝的"],
                etymologyOrTransfer: "根（根基）+ 強い（强），常搭配 懸念が根強い",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "個人消費", reading: "こじんしょうひ", gloss: "居民消费", hideFurigana: false },
                { surface: "懸念", reading: "けねん", gloss: "担忧", hideFurigana: false },
              ],
              activatedKana: ["こ", "し", "け", "ね", "ん"],
            },
          },
          {
            sid: "s11",
            audioStartSec: 120,
            audioEndSec: 132,
            rawText: JA_S11,
            zhTranslation:
              "即便如此，在稳定实现通胀目标逐步进入视野之际，如何在与市场保持沟通的同时恢复利率调节功能仍是持续课题。",
            xray: {
              subjectRanges: [spanOf(JA_S11, "課題")],
              verbRanges: [spanOf(JA_S11, "続く")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S11, "物価目標の安定的な達成が視野に入る中")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "視野に入る",
                charRange: spanOf(JA_S11, "視野に入る"),
                scaffoldTier: 2,
                inlineGloss: "进入视野；变得触手可及",
                mcqChoices: [],
                etymologyOrTransfer: "日语新闻常用表达，指政策目标开始具备实现条件",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "物価目標", reading: "ぶっかもくひょう", gloss: "通胀目标", hideFurigana: false },
                { surface: "対話", reading: "たいわ", gloss: "沟通对话", hideFurigana: false },
              ],
              activatedKana: ["た", "い", "わ", "し", "や"],
            },
          },
          {
            sid: "s12",
            audioStartSec: 132,
            audioEndSec: 144,
            rawText: JA_S12,
            zhTranslation:
              "对投资者而言，将日本央行会议声明与国债拍卖结果结合起来研读，正是看清日本市场拐点的关键。",
            xray: {
              subjectRanges: [
                spanOf(JA_S12, "日銀の会合声明と国債入札の結果を併せて読み解くこと"),
              ],
              verbRanges: [spanOf(JA_S12, "鍵となる")],
              objectRanges: [],
              dimClauseRanges: [spanOf(JA_S12, "投資家にとって")],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "読み解く",
                charRange: spanOf(JA_S12, "読み解く"),
                scaffoldTier: 1,
                inlineGloss: "深入解读；读懂背后的逻辑",
                mcqChoices: ["深入解读", "草草浏览"],
                etymologyOrTransfer: "読む（阅读）+ 解く（解开），适合精读语境",
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "投資家", reading: "とうしか", gloss: "投资者", hideFurigana: false },
                { surface: "読み解く", reading: "よみとく", gloss: "深入解读", hideFurigana: false },
              ],
              activatedKana: ["と", "う", "し", "か", "よ", "み"],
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
    false_friend_note: "不是字面的“尾巴”，债券语境指拍卖尾差",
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
    zh_core_gloss: "削减（仓位或风险敞口）",
    spoken_counterpart: "trim back",
    false_friend_note: "pare（削减）与 pair（配对）读音相同但含义不同",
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
    zh_core_gloss: "预期；提前预估",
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
    zh_core_gloss: "（投标或销量）低迷、表现不佳",
    spoken_counterpart: "いまいちだった",
    false_friend_note: "不是中文的“不调和”，而是市场需求疲软",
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
    zh_core_gloss: "向议会或委员会提交议案",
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
      syntax_notes: [
        "cleared = 拍卖最终成交结算",
        "wider tail = 最高中标利率高出预期均值的幅度偏大",
      ],
      written_text: "The 10-year auction cleared with a 2.8bp tail.",
      spoken_text:
        "The 10-year sale tailed badly—dealers wouldn't step up without a concession.",
      false_friends: [
        {
          term: "tail",
          misleadingZh: "尾巴",
          actualMeaning: "拍卖尾部利差（说明买盘偏弱）",
        },
      ],
    },
    prewarmed_gold_card: {
      answer_markdown:
        "一级交易商受 SLR 与季末资产负债表约束，必须要求更大价格折让 (concession) 才愿接盘。",
      causal_points: [
        "季末合规窗口压缩了银行自营库存额度",
        "拍卖尾差扩大随即带动二级市场重新定价",
      ],
      steelman_counter:
        "若后续非农走弱，长端买盘回流会迅速抹平此次拍卖折让。",
      assumptions: ["二级市场流动性深度未发生长期恶化"],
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
    title: "美债流动性与交易商承接机制",
    domain: "finance",
    evolving_synthesis:
      "国债供给扩大与银行资本约束叠加，使拍卖尾差和隔夜回购利率成为观察长端美债走势的关键先行信号。",
    updated_at: HOURS_AGO(2),
  },
  {
    id: "44444444-4444-4444-8444-444444444402",
    user_id: DEFAULT_USER_ID,
    slug: "long-context-sparse-attention",
    title: "长文本稀疏注意力与显存优化",
    domain: "ai",
    evolving_synthesis:
      "用动态分块路由替代全量 KV 缓存扫描，在保住长文检索精度的同时大幅降低推理延迟。",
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
    core_claim:
      "美债拍卖尾差走阔更多反映交易商承接空间不足，而不只是通胀预期回升。",
    causal_dominoes: [
      "财政部持续发行长端附息国债",
      "一级交易商杠杆率临近季末监管上限",
      "拍卖需给出更大折让才能吸引长线买盘入场",
    ],
    counter_steelman:
      "若货币基金从逆回购工具回流并直接承接短期国债，交易商的库存压力会明显减轻。",
    key_foreign_expressions: [
      "wider tail",
      "balance-sheet risk",
      "overnight repo",
    ],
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
    core_claim:
      "分块稀疏路由可在 Softmax 前剔除低相关 KV 块，显著缓解长文本推理的显存带宽压力。",
    causal_dominoes: [
      "长序列逐字生成的真正瓶颈在显存带宽而非纯算力",
      "轻量路由模块只保留最相关的少数上下文块",
      "随着输入长度增加，端到端响应延迟仍能保持平稳",
    ],
    counter_steelman:
      "面对需要多跳细节串联的极端检索任务，粗粒度块摘要可能漏掉弱信号，仍需保留少量全局锚点块。",
    key_foreign_expressions: [
      "block-sparse routing",
      "low-salience",
      "quadratic memory overhead",
    ],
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

export interface DynamicDashboardInput {
  articles: StudyArticleRow[];
  lexicalLedger: LexicalLedgerRow[];
  dossiers: DossierRow[];
  thesisCards: ThesisCardRow[];
  unlockedKana: string[];
  unlockedPhonemes: string[];
  baseline?: DashboardMetricsResponse;
}

const SEED_BASELINE_TIER3 = SEED_LEXICAL_LEDGER.filter(
  (l) => l.scaffold_tier === 3
).length;
const SEED_BASELINE_REPS = SEED_LEXICAL_LEDGER.reduce(
  (acc, l) => acc + l.reps,
  0
);
const SEED_BASELINE_LAPSES = SEED_LEXICAL_LEDGER.reduce(
  (acc, l) => acc + l.lapses,
  0
);
const SEED_BASELINE_COMPLETED = SEED_ARTICLES.filter(
  (a) => a.read_status === "completed" || a.read_status === "fluency_loop"
).length;
const SEED_ARTICLE_IDS = new Set(SEED_ARTICLES.map((a) => a.id));
const SEED_CARD_IDS = new Set(SEED_THESIS_CARDS.map((c) => c.id));

/**
 * Dynamically recomputes Dashboard metrics from live app state.
 * Preserves exact baseline values (`96.1%`, `7.4/千词`, `212 词/分`, and heatmap counts)
 * on initial seed state, then evolves smoothly as the user reads articles, reviews FSRS cards,
 * masters words, unlocks kana/phonemes, and purifies notes.
 */
export function computeDynamicDashboardMetrics(
  input: DynamicDashboardInput
): DashboardMetricsResponse {
  const base = input.baseline ?? SEED_DASHBOARD_METRICS;
  const audit = computeTransferAudit(input.lexicalLedger, base.transfer_audit);

  const curTier3 = input.lexicalLedger.filter((l) => l.scaffold_tier === 3).length;
  const curReps = input.lexicalLedger.reduce((acc, l) => acc + Math.max(0, l.reps), 0);
  const curLapses = input.lexicalLedger.reduce(
    (acc, l) => acc + Math.max(0, l.lapses),
    0
  );
  const curCompleted = input.articles.filter(
    (a) => a.read_status === "completed" || a.read_status === "fluency_loop"
  ).length;
  const extraArticles = input.articles.filter((a) => !SEED_ARTICLE_IDS.has(a.id));
  const extraCards = input.thesisCards.filter((c) => !SEED_CARD_IDS.has(c.id));

  const masteredDelta = curTier3 - SEED_BASELINE_TIER3;
  const repsDelta = Math.max(0, curReps - SEED_BASELINE_REPS);
  const lapsesDelta = Math.max(0, curLapses - SEED_BASELINE_LAPSES);
  const completedDelta = curCompleted - SEED_BASELINE_COMPLETED;

  const baseEscape = base.escape_curve.map((pt) => ({ ...pt }));
  if (baseEscape.length > 0) {
    const last = baseEscape[baseEscape.length - 1];
    const covShift =
      masteredDelta * 0.45 +
      completedDelta * 0.3 +
      repsDelta * 0.08 -
      lapsesDelta * 0.15;
    last.coverage_pct = Number(
      Math.max(50, Math.min(99.8, last.coverage_pct + covShift)).toFixed(1)
    );
    last.articles_sampled = Math.max(
      1,
      last.articles_sampled + Math.max(0, completedDelta) + extraArticles.length
    );
  }

  const baseScissors = base.scissors_metrics.map((pt) => ({ ...pt }));
  if (baseScissors.length > 0) {
    const last = baseScissors[baseScissors.length - 1];
    const scaffoldShift =
      -masteredDelta * 0.35 - repsDelta * 0.05 + lapsesDelta * 0.12;
    const wpmShift =
      completedDelta * 3 + masteredDelta * 2 + Math.floor(repsDelta * 0.8);
    last.scaffolds_per_1k = Number(
      Math.max(1.0, Math.min(25.0, last.scaffolds_per_1k + scaffoldShift)).toFixed(1)
    );
    last.reading_wpm = Math.max(80, Math.min(420, Math.round(last.reading_wpm + wpmShift)));
  }

  // Clone heatmap & increment dynamically for new user articles / thesis cards / completed reading
  const cellMap = new Map<string, DashboardMetricsResponse["concept_heatmap"][number]>();
  for (const cell of base.concept_heatmap) {
    const k = `${cell.lang}:${cell.domain}:${cell.depth_level}`;
    cellMap.set(k, { ...cell });
  }

  const bumpCell = (
    lang: "en" | "ja" | "de",
    domain: "finance" | "politics" | "ai",
    depth: 1 | 2 | 3,
    delta = 1
  ) => {
    const k = `${lang}:${domain}:${depth}`;
    const existing = cellMap.get(k);
    if (existing) {
      existing.count = Math.max(0, existing.count + delta);
    } else {
      cellMap.set(k, { lang, domain, depth_level: depth, count: Math.max(0, delta) });
    }
  };

  for (const art of extraArticles) {
    const lg = art.lang === "ja" || art.lang === "de" ? art.lang : "en";
    const depth: 1 | 2 | 3 = art.read_status === "completed" ? 2 : 1;
    bumpCell(lg, art.domain, depth, 1);
  }

  const articlesById = new Map(input.articles.map((a) => [a.id, a]));
  const dossiersById = new Map(input.dossiers.map((d) => [d.id, d]));
  for (const card of extraCards) {
    const srcArt = card.source_article_id
      ? articlesById.get(card.source_article_id)
      : undefined;
    const srcDossier = dossiersById.get(card.dossier_id);
    const lg =
      srcArt?.lang === "ja" || srcArt?.lang === "de" ? srcArt.lang : "en";
    const dom = srcDossier?.domain ?? srcArt?.domain ?? "finance";
    bumpCell(lg, dom, 3, 1);
  }

  return {
    escape_curve: baseEscape,
    scissors_metrics: baseScissors,
    concept_heatmap: Array.from(cellMap.values()),
    transfer_audit: audit,
    kana_phonics_matrix: {
      unlocked_kana: Array.from(new Set(input.unlockedKana)),
      unlocked_phonemes: Array.from(new Set(input.unlockedPhonemes)),
      total_kana: 92,
      total_phonemes: 24,
    },
  };
}
