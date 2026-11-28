/**
 * Shared TypeScript contracts for Global Trilingual Anti-Noise Intelligence Engine.
 * Mirrors SPEC.md §3 & §5, packages/contracts/study-bundle.schema.json,
 * services/worker/schemas.py, and PROJECT.md Interface Contracts 1:1.
 */

export const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001" as const;

// ---------------------------------------------------------------------------
// 1. StudyBundle v1.0 / v1.1 Canonical Types (SPEC.md §5)
// ---------------------------------------------------------------------------

export type BundleVersion = "1.0" | "1.1";
export type CoreLang = "en" | "ja" | "de";
export type BundleLang = CoreLang | "tri_relay";
export type RenderMode =
  | "FULL_ARTICLE"
  | "PULSE_CARD"
  | "DIGLOT_WEAVE"
  | "ATOMIC_HEADLINE";
export type Domain = "finance" | "politics" | "ai";
export type ScaffoldTier = 0 | 1 | 2 | 3;
export type InlineAssetKind = "figure" | "formula" | "table";
export type SyntaxArcKind = "satzklammer" | "particle_predicate" | "modifier";
export type TriageRole =
  | "PRE_TEACH_BLOCKER"
  | "SELF_INFER"
  | "IN_CONTEXT_FSRS"
  | "CROSS_LINGUAL_BRIDGE"
  | "EPHEMERAL_GLOSS";
export type RhetoricRole =
  | "claim"
  | "evidence"
  | "concession"
  | "counterargument"
  | "implication"
  | "background";
export type TranslationStatus = "ready" | "pending" | "fallback";
export type DifficultyBand = "comfort" | "i_plus_1" | "stretch" | "hardcore";
export type AudioChapterKind = "primer" | "narration" | "relay";
export type StudyPlanMode = "COMMUTE_10M" | "FOCUS_20M" | "DEEP_45M";
export type ErrorCategoryTag =
  | "morphology"
  | "synonym_nuance"
  | "syntax_structure";

/** Half-open character span [start, end). */
export type CharRange = [number, number];

export interface SourceMeta {
  publisher: string;
  publishedAt: string;
  originalUrl: string | null;
  hasLocalPdf: boolean;
}

export interface ExecutivePulse {
  coreThesis: string;
  causalChain: string[];
  knownConceptsFolded: string[];
}

export interface AudioTrack {
  r2Key: string;
  durationSec: number;
}

export interface SyntaxArc {
  fromRange: CharRange;
  toRange: CharRange;
  label: string;
  kind?: SyntaxArcKind;
}

export interface SentenceXray {
  subjectRanges: CharRange[];
  verbRanges: CharRange[];
  objectRanges: CharRange[];
  dimClauseRanges: CharRange[];
  syntaxArcs: SyntaxArc[];
}

export interface StudyTarget {
  lemma: string;
  charRange: CharRange;
  scaffoldTier: ScaffoldTier;
  inlineGloss: string;
  /** Yanagisawa 2-choice MCQ (2 items) or empty []. */
  mcqChoices: string[];
  etymologyOrTransfer: string | null;
  falseFriendNote: string | null;
  triageRole?: TriageRole;
  inferHint?: string;
  polysemyWarning?: string;
  baseMeaningZh?: string | null;
  contextMeaningZh?: string | null;
  nuanceBridgeZh?: string | null;
  pos?: string | null;
  ipaOrReading?: string | null;
  collocation?: string | null;
}

export interface SentenceToken {
  surface: string;
  lemma: string;
  pos?: string | null;
  reading?: string | null;
  start?: number | null;
  end?: number | null;
  isPunct?: boolean | null;
}

export interface ClauseChunk {
  text: string;
  roleZh: string;
  glossZh: string;
}

export interface ContextualNote {
  id: string;
  surface: string;
  lemma: string;
  isPhrase?: boolean | null;
  spanStart?: number | null;
  spanEnd?: number | null;
  pos?: string | null;
  ipaOrReading?: string | null;
  contextMeaningZh: string;
  baseMeaningContrastZh?: string | null;
  nuanceBridgeZh?: string | null;
  grammarRoleZh?: string | null;
  collocation?: string | null;
  occurrencePids?: string[] | null;
  isHighlightTarget?: boolean | null;
  isEphemeral?: boolean | null;
}

export interface InlineAsset {
  assetId: string;
  kind: InlineAssetKind;
  label: string;
  r2ImageKey: string | null;
  svgFormula: string | null;
  audioIntuitionZh: string;
}

export interface BunsetsuToken {
  surface: string;
  reading: string | null;
  gloss: string | null;
  hideFurigana: boolean;
}

export interface VerbLego {
  surface: string;
  bricks: string[];
  meaningZh: string;
}

export interface FalseFriendAlert {
  term: string;
  misleadingZh: string;
  actualMeaning: string;
}

export interface CompoundSplit {
  word: string;
  parts: string[];
  meaningZh: string;
}

export interface SatzklammerArc {
  auxRange: CharRange;
  verbEndRange: CharRange;
  label: string;
}

export interface DiglotToken {
  surface: string;
  lang: CoreLang | "zh";
  reading?: string | null;
  gloss?: string | null;
}

export interface JaDeMorphology {
  bunsetsuTokens?: BunsetsuToken[];
  verbLego?: VerbLego[];
  falseFriends?: FalseFriendAlert[];
  activatedKana?: string[];
  compoundSplits?: CompoundSplit[];
  satzklammerArc?: SatzklammerArc | null;
  activatedPhonemes?: string[];
  diglotTokens?: DiglotToken[];
}

export interface StudySentence {
  sid: string;
  audioStartSec: number;
  audioEndSec: number;
  rawText: string;
  zhTranslation: string;
  xray: SentenceXray;
  targets: StudyTarget[];
  jaDeMorphology: JaDeMorphology | null;
  plainL2Paraphrase?: string;
  rhetoricRole?: RhetoricRole;
  hedgingNoteZh?: string;
  translationStatus?: TranslationStatus;
  tokens?: SentenceToken[] | null;
  clauseChunks?: ClauseChunk[] | null;
  literalGlossZh?: string | null;
  discourseNoteZh?: string | null;
  contextualNotes?: ContextualNote[] | null;
}

export interface StudyParagraph {
  pid: string;
  isFoldedL1Concept: boolean;
  foldedSummaryZh: string | null;
  audioStartSec: number;
  audioEndSec: number;
  sentences: StudySentence[];
  inlineAssets: InlineAsset[];
  zhTranslation?: string | null;
  discourseRoleZh?: string | null;
  discourseConnectors?: string[] | null;
}

export interface JaAtomic {
  headline: string;
  audioStartSec: number;
  audioEndSec: number;
  bunsetsuTokens: BunsetsuToken[];
  verbLego: VerbLego[];
  falseFriends: FalseFriendAlert[];
  activatedKana: string[];
}

export interface DeAtomic {
  headline: string;
  audioStartSec: number;
  audioEndSec: number;
  compoundSplits: CompoundSplit[];
  satzklammerArc: SatzklammerArc | null;
  activatedPhonemes: string[];
}

export interface TriLingualRelayAttach {
  jaAtomic?: JaAtomic | null;
  deAtomic?: DeAtomic | null;
}

export interface BundleAIMeta {
  provider: string;
  model: string;
  purpose: string;
  latencyMs: number;
  isFallback: boolean;
  fallbackReason?: string | null;
}

export interface PreTeachBlocker {
  lemma: string;
  zhGloss: string;
  whyBlockerZh: string;
  exampleL2?: string | null;
  pronunciationHint?: string | null;
}

export interface PreReadingPrimer {
  schemaContextZh: string;
  predictionQuestion: string;
  preTeachBlockers: PreTeachBlocker[];
  primerAudioKey?: string | null;
  primerDurationSec?: number | null;
  primerTranscriptZh?: string | null;
}

export interface ContinuityDiff {
  previousArticleId: string;
  previousTitle: string;
  eventClusterId: string;
  whatChangedZh: string;
  isSameEvent: boolean;
}

export interface ComprehensionCheck {
  questionZh: string;
  options: string[];
  answerIndex: number;
  explanationZh: string;
}

export interface PostReadingLoop {
  comprehensionChecks: ComprehensionCheck[];
  shadowingSentenceIds: string[];
  transferPromptZh: string;
}

export interface AudioChapter {
  id: string;
  kind: AudioChapterKind;
  title: string;
  r2Key: string;
  durationSec: number;
  startSec: number;
}

export interface EphemeralGlossItem {
  term: string;
  zhGloss: string;
  category: "proper_noun" | "jargon" | "one_off";
}

export interface CoverageSummary {
  estimatedCoveragePct: number;
  coverageIsEstimated: boolean;
  explicitSampleSize: number;
  difficultyBand: DifficultyBand;
  unknownTokenCount: number;
  totalContentTokens: number;
}

export interface ArticleOutlineItem {
  titleZh: string;
  pids: string[];
  roleZh?: string | null;
}

export interface ArticleGlossaryItem {
  term: string;
  baseMeaningZh: string;
  articleTranslationZh: string;
  noteZh?: string | null;
}

export interface ArticleOverview {
  summaryZh: string;
  registerAndToneZh?: string | null;
  outline: ArticleOutlineItem[];
  glossary: ArticleGlossaryItem[];
}

export interface BaseLexiconEntry {
  lemma: string;
  pos?: string | null;
  ipaOrReading?: string | null;
  genderOrPlural?: string | null;
  baseMeanings: string[];
  freqBand?: string | null;
}

export interface StudyBundle {
  bundleVersion: BundleVersion;
  articleId: string;
  lang: BundleLang;
  renderMode: RenderMode;
  domain: Domain;
  title: string;
  titleZh?: string | null;
  fullTranslationZh?: string | null;
  articleOverview?: ArticleOverview | null;
  articleLexicon?: Record<string, BaseLexiconEntry> | null;
  sourceMeta: SourceMeta;
  executivePulse: ExecutivePulse;
  audioTrack?: AudioTrack | null;
  paragraphs: StudyParagraph[];
  triLingualRelayAttach?: TriLingualRelayAttach | null;
  aiMeta?: BundleAIMeta;
  preReadingPrimer?: PreReadingPrimer;
  continuityDiff?: ContinuityDiff;
  postReadingLoop?: PostReadingLoop;
  audioChapters?: AudioChapter[];
  ephemeralGlossary?: EphemeralGlossItem[];
  coverageSummary?: CoverageSummary;
}

// ---------------------------------------------------------------------------
// 2. Supabase Database Row Contracts (SPEC.md §3 — snake_case)
// ---------------------------------------------------------------------------

export type LangStage = "L0_ICEBREAK" | "L1_SKELETON" | "L2_FULL";
export type FunnelStage =
  | "L0_RAW"
  | "L1_PULSE"
  | "L2_BUNDLE"
  | "MORNING_DIGEST"
  | "COLD_ARCHIVE";
export type IngestOrigin =
  | "auto_feed"
  | "bookmarklet"
  | "manual_url"
  | "manual_pdf";
export type ReadStatus =
  | "unread"
  | "in_progress"
  | "completed"
  | "fluency_loop";
export type SourceType =
  | "rss_full"
  | "rss_headline_only"
  | "arxiv_api"
  | "podcast_rss";
export type PosOrKind = "vocab" | "collocation" | "syntax_pattern";
export type TrackHint = "track_a_lang" | "track_b_domain" | "both";
export type InboxStatus =
  | "pending"
  | "processing"
  | "prewarmed"
  | "resolved"
  | "failed";
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "aborted";
export type DeepAnalysisStatus = "queued" | "processing" | "ready" | "failed";
export type FsrsRating = 1 | 2 | 3 | 4;

export interface LangProfileConfig {
  en: {
    stage: LangStage;
    target_budget_per_1k: number;
  };
  ja: {
    stage: LangStage;
    unlocked_kana: string[];
    vocab_mastered: number;
  };
  de: {
    stage: LangStage;
    unlocked_phonemes: string[];
    vocab_mastered: number;
  };
}

export interface CommutePrefsConfig {
  one_way_minutes: number;
  daily_l2_quota: number;
  daily_pulse_quota: number;
  magazine_rolling_days: number;
  auto_archive_hours: number;
}

export interface UserProfileRow {
  user_id: string;
  display_name: string;
  lang_profile: LangProfileConfig;
  commute_prefs: CommutePrefsConfig;
  byok_settings: Record<string, unknown>;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface SourceSubscriptionRow {
  id: string;
  user_id: string;
  name: string;
  lang: CoreLang;
  domain: Domain;
  source_type: SourceType;
  feed_url: string;
  is_active: boolean;
  created_at?: string | null;
}

export interface PulseSummaryZh {
  thesis: string;
  causal_chain: string[];
  worth_reading_reason: string;
}

export interface StudyArticleRow {
  id: string;
  user_id: string;
  source_id: string | null;
  same_event_cluster_id: string | null;
  funnel_stage: FunnelStage;
  ingest_origin: IngestOrigin;
  lang: BundleLang;
  domain: Domain;
  title: string;
  original_url: string | null;
  pulse_summary_zh: PulseSummaryZh | Record<string, unknown> | null;
  r2_bundle_key: string | null;
  r2_audio_key: string | null;
  audio_duration_sec: number | null;
  is_pinned: boolean;
  read_status: ReadStatus;
  published_at: string | null;
  expires_at: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  user_edited_at?: string | null;
  deleted_at?: string | null;
  bundle_updated_at?: string | null;
  deep_analysis_status?: DeepAnalysisStatus | null;
}

export interface LexicalLedgerRow {
  id: string;
  user_id: string;
  lang: CoreLang;
  lemma: string;
  surface_forms: string[];
  pos_or_kind: PosOrKind;
  zh_core_gloss: string;
  spoken_counterpart: string | null;
  false_friend_note: string | null;
  scaffold_tier: ScaffoldTier;
  fsrs_state: number;
  fsrs_stability: number;
  fsrs_difficulty: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  next_review_at: string | null;
  fsrs_card_raw: Record<string, unknown>;
  explicit_reps?: number;
  implicit_reps?: number;
  triage_origin?: string;
  bridge_source_lang?: string | null;
  error_category_tag?: string | null;
  leech_rehab_count?: number;
  updated_at?: string | null;
  context_sentence?: string | null;
  context_translation_zh?: string | null;
  context_meaning_zh?: string | null;
  base_meaning_zh?: string | null;
  nuance_bridge_zh?: string | null;
  source_article_id?: string | null;
  audio_r2_key?: string | null;
  audio_clip_start_sec?: number | null;
  audio_clip_end_sec?: number | null;
}

export interface ConceptLedgerRow {
  id: string;
  user_id: string;
  canonical_key: string;
  domain: Domain;
  depth_level: 1 | 2 | 3;
  trilingual_terms: Record<string, string>;
  mastery_notes: string | null;
  updated_at?: string | null;
}

export interface CommuteFlagRow {
  id: string;
  user_id: string;
  article_id: string;
  paragraph_id: string;
  sentence_id: string | null;
  selected_text: string | null;
  audio_sec: number | null;
  track_hint: TrackHint;
  voice_memo_r2_key: string | null;
  voice_memo_transcript: string | null;
  prewarmed_blue_card: Record<string, unknown> | null;
  prewarmed_gold_card: Record<string, unknown> | null;
  inbox_status: InboxStatus;
  created_at?: string | null;
  claimed_by?: string | null;
  claim_expires_at?: string | null;
  attempt_count?: number;
  last_error?: string | null;
}

export interface DossierRow {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  domain: Domain;
  evolving_synthesis: string | null;
  updated_at?: string | null;
  user_edited_at?: string | null;
  deleted_at?: string | null;
}

export interface ThesisCardRow {
  id: string;
  user_id: string;
  dossier_id: string;
  source_article_id: string | null;
  paragraph_anchor: string | null;
  core_claim: string;
  causal_dominoes: string[];
  counter_steelman: string | null;
  key_foreign_expressions: string[];
  fsrs_stability: number;
  next_review_at: string | null;
  fsrs_card_raw: Record<string, unknown>;
  exported_md_at: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  user_edited_at?: string | null;
  deleted_at?: string | null;
}

export interface WorkerNodeRow {
  node_id: string;
  user_id: string;
  display_name: string;
  tailscale_url: string | null;
  priority: number;
  last_heartbeat_at: string;
  status: "online" | "busy" | "degraded" | "offline";
  capabilities_json: Record<string, unknown>;
  updated_at?: string | null;
}

export interface WorkerJobRunRow {
  job_id: string;
  user_id: string;
  job_key: string;
  job_type: string;
  owner_run_id: string;
  status: JobStatus;
  lease_expires_at: string;
  checkpoint_json: Record<string, unknown>;
  result_json?: Record<string, unknown> | null;
  started_at: string;
  finished_at?: string | null;
  error_text?: string | null;
}

export interface JobAcceptedResponse {
  job_id: string;
  job_key: string;
  job_type: string;
  status: JobStatus;
  owner_run_id: string;
  already_running?: boolean;
}

export interface WorkerStatusResponse {
  node_id: string;
  display_name: string;
  priority: number;
  mode: "offline" | "live";
  timezone: string;
  last_scheduler_tick_at: string | null;
  last_prewarmer_run_at: string | null;
  last_fsrs_replay_at: string | null;
  active_jobs: WorkerJobRunRow[];
  nodes: WorkerNodeRow[];
}

// ---------------------------------------------------------------------------
// 3. Offline Outbox & FastAPI Worker DTOs (PROJECT.md §3)
// ---------------------------------------------------------------------------

export type FsrsEventKind =
  | "lookup"
  | "unblur"
  | "slash_mastered"
  | "paragraph_pass"
  | "read_unclicked"
  | "card_review"
  | "mcq_answer"
  | "self_infer_correct"
  | "self_infer_wrong"
  | "pre_teach_seen"
  | "thesis_review";

export interface FsrsEventItem {
  event_id: string;
  kind: FsrsEventKind;
  lang?: CoreLang | null;
  lemma?: string | null;
  thesis_card_id?: string | null;
  rating?: FsrsRating | null;
  surface_form?: string | null;
  is_correct?: boolean | null;
  error_category_tag?: ErrorCategoryTag | null;
  bridge_source_lang?: CoreLang | null;
  same_day_pre_taught?: boolean;
  created_at?: string | null;
  context_sentence?: string | null;
  context_translation_zh?: string | null;
  context_meaning_zh?: string | null;
  base_meaning_zh?: string | null;
  nuance_bridge_zh?: string | null;
  source_article_id?: string | null;
  audio_r2_key?: string | null;
  audio_clip_start_sec?: number | null;
  audio_clip_end_sec?: number | null;
}

export interface OutboxFlagPayload {
  event_id: string;
  article_id: string;
  paragraph_id: string;
  sentence_id?: string | null;
  selected_text?: string | null;
  audio_sec?: number | null;
  track_hint: TrackHint;
  voice_memo_base64?: string | null;
  voice_memo_mime_type?: string | null;
}

export type OutboxEvent =
  | {
      id: string;
      type: "fsrs_event";
      createdAt: string;
      payload: FsrsEventItem;
    }
  | {
      id: string;
      type: "commute_flag";
      createdAt: string;
      payload: OutboxFlagPayload;
    };

export interface UserScopedRequest {
  user_id?: string | null;
}

export interface HealthResponse {
  status: "ok";
  cpu_only: boolean;
  mode: "offline" | "live";
  providers: Record<string, unknown>;
}

export interface ArticleListResponse {
  articles: StudyArticleRow[];
}

export interface ArticleBundleResponse {
  article: StudyArticleRow;
  bundle: StudyBundle;
}

export interface IngestUrlRequest {
  user_id?: string | null;
  url: string;
  domain?: Domain | null;
  lang?: BundleLang | null;
  title?: string | null;
  is_pinned?: boolean;
}

export interface IngestBookmarkletRequest {
  user_id?: string | null;
  url: string;
  title?: string | null;
  content_text?: string | null;
  domain?: Domain | null;
  lang?: BundleLang | null;
}

export interface IngestPdfMeta {
  user_id?: string | null;
  domain?: Domain | null;
  title?: string | null;
}

export interface RunIngestRequest {
  user_id?: string | null;
  max_l2?: number;
}

export interface RunIngestResponse {
  l0_count: number;
  l1_count: number;
  l2_count: number;
  article_ids: string[];
}

export interface RunFlagPrewarmerResponse {
  processed_count: number;
  flag_ids: string[];
}

export interface MetabolizeResponse {
  archived_ids: string[];
  purged_audio_keys: string[];
}

export interface CommuteInboxResponse {
  flags: CommuteFlagRow[];
}

export interface CreateCommuteFlagRequest {
  user_id?: string | null;
  event_id?: string | null;
  article_id: string;
  paragraph_id: string;
  sentence_id?: string | null;
  selected_text?: string | null;
  audio_sec?: number | null;
  track_hint?: TrackHint;
  voice_memo_base64?: string | null;
  voice_memo_mime_type?: string | null;
}

export interface CreateCommuteFlagResponse {
  flag: CommuteFlagRow;
}

export interface UpdateCommuteFlagRequest {
  user_id?: string | null;
  inbox_status: InboxStatus;
}

export interface UpdateArticleRequest {
  user_id?: string | null;
  read_status?: ReadStatus | null;
  is_pinned?: boolean | null;
}

export interface ArticleResponse {
  article: StudyArticleRow;
}

export interface FsrsEventsRequest {
  user_id?: string | null;
  events: FsrsEventItem[];
}

export interface FsrsEventsResponse {
  applied: number;
  skipped_duplicates: number;
  updated_items: Record<string, unknown>[];
}

export interface TrackARequest {
  user_id?: string | null;
  article_id?: string | null;
  sentence_id?: string | null;
  selected_text: string;
  question?: string | null;
  lang?: CoreLang | null;
}

export interface TrackAResponse {
  syntax_notes: string[];
  written_text: string;
  spoken_text: string;
  false_friends: FalseFriendAlert[];
}

export interface TrackBRequest {
  user_id?: string | null;
  article_id?: string | null;
  dossier_id?: string | null;
  domain: Domain;
  chip_type?: string | null;
  question: string;
  context_text?: string | null;
}

export interface TrackBResponse {
  answer_markdown: string;
  causal_points: string[];
  steelman_counter: string;
  assumptions: string[];
}

export interface TtsPreviewRequest {
  text: string;
  lang: CoreLang;
  style?: string | null;
  voice?: string | null;
}

export interface TtsPreviewResponse {
  mime_type: string;
  audio_base64: string;
  duration_sec: number;
}

export interface DossierListResponse {
  dossiers: DossierRow[];
  thesis_cards: ThesisCardRow[];
}

export interface DossierPurifyRequest {
  user_id?: string | null;
  article_id: string;
  paragraph_anchor: string;
  dossier_slug?: string | null;
  dossier_title?: string | null;
  domain: Domain;
  core_claim: string;
  causal_dominoes: string[];
  counter_steelman?: string | null;
  key_foreign_expressions?: string[];
  lemmas?: Record<string, unknown>[];
}

export interface DossierPurifyResponse {
  dossier: DossierRow;
  thesis_card: ThesisCardRow;
  lexical_updates: LexicalLedgerRow[];
}

export interface ExportMarkdownResponse {
  file_path: string;
  markdown: string;
  exported_md_at: string;
}

export interface EscapeCurvePoint {
  date: string;
  coverage_pct: number;
  articles_sampled: number;
  coverage_is_estimated?: boolean;
  target_95: number;
  target_98: number;
}

export interface ScissorsMetricPoint {
  date: string;
  scaffolds_per_1k: number;
  reading_wpm: number;
}

export interface ConceptHeatmapCell {
  lang: CoreLang;
  domain: Domain;
  depth_level: 1 | 2 | 3;
  count: number;
}

export interface TransferAuditSummary {
  total_lemmas: number;
  tier3_mastered: number;
  median_half_life_days: number;
  cross_lingual_leverage_pct: number;
}

export interface KanaPhonicsMatrix {
  unlocked_kana: string[];
  unlocked_phonemes: string[];
  total_kana: number;
  total_phonemes: number;
}

export interface DashboardMetricsResponse {
  escape_curve: EscapeCurvePoint[];
  scissors_metrics: ScissorsMetricPoint[];
  concept_heatmap: ConceptHeatmapCell[];
  transfer_audit: TransferAuditSummary;
  kana_phonics_matrix: KanaPhonicsMatrix;
  ai_stats?: Record<string, unknown>;
}

export interface DailyStudyPlanRow {
  user_id: string;
  plan_date: string;
  mode: StudyPlanMode;
  plan_json: Record<string, unknown>;
  ai_meta?: Record<string, unknown>;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface TranslateSentenceRequest {
  user_id?: string | null;
  sentence_id: string;
  raw_text?: string | null;
  mode?: "fast" | "deep";
}

export interface TranslateSentenceResponse {
  article_id: string;
  sentence_id: string;
  zh_translation: string;
  plain_l2_paraphrase?: string | null;
  translation_status: TranslationStatus;
  ai_meta?: Record<string, unknown>;
}

export type LookupWordSource = "bundle" | "dict" | "llm";

export interface LookupWordRequest {
  user_id?: string | null;
  surface: string;
  lemma?: string | null;
  paragraphId?: string | null;
  sentenceId?: string | null;
  sentenceText?: string | null;
  phraseContext?: string | null;
}

export interface LookupWordResponse {
  surface: string;
  lemma: string;
  pos?: string | null;
  ipaOrReading?: string | null;
  contextMeaningZh: string;
  baseMeanings: string[];
  baseMeaningContrastZh?: string | null;
  nuanceBridgeZh?: string | null;
  grammarRoleZh?: string | null;
  collocation?: string | null;
  source: LookupWordSource;
}

// ---------------------------------------------------------------------------
// 4. Capacitor NativeAudioBridge Plugin Contract (PROJECT.md §4)
// ---------------------------------------------------------------------------

export type TtsLang = CoreLang | "zh";

export interface TtsSegment {
  paragraphId: string;
  sentenceId?: string;
  text: string;
  lang: TtsLang;
  startSec: number;
  endSec: number;
}

export interface DoubleTapFlagEvent {
  articleId: string;
  paragraphId: string;
  currentPositionSec: number;
  timestampMs: number;
}

export interface PlaybackProgressEvent {
  articleId: string;
  paragraphId?: string;
  sentenceId?: string;
  positionSec: number;
  isPlaying: boolean;
  engine?: "media" | "tts" | "synthetic";
}

export interface PlaybackCompleteEvent {
  articleId: string;
}

export interface TtsStatusEvent {
  available: boolean;
  reason?: "ready" | "missing_language_data" | "init_failed" | "unsupported";
  lang?: TtsLang;
}

export interface NativeAudioBridgePlugin {
  loadAndPlay(options: {
    articleId: string;
    paragraphId: string;
    filePath: string;
    startSec?: number;
    title?: string;
    lang?: TtsLang;
    playbackRate?: number;
    ttsSegments?: TtsSegment[];
  }): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seekTo(options: { positionSec: number }): Promise<void>;
  getPosition(): Promise<{ positionSec: number; isPlaying: boolean }>;
  setPlaybackRate?(options: { rate: number }): Promise<void>;
  speakText?(options: {
    text: string;
    lang: TtsLang;
    rate?: number;
  }): Promise<{ spoken: boolean; reason?: string }>;
  stopSpeech?(): Promise<void>;
  startVoiceMemo(options: {
    flagId: string;
    maxDurationSec: number;
  }): Promise<{ started: boolean; error?: string }>;
  stopVoiceMemo(): Promise<{
    filePath: string;
    base64Data: string;
    durationSec: number;
    mimeType?: string;
  }>;
  setSystemBarTheme?(options: { theme: "paper" | "ink" | "night" }): Promise<void>;
  moveTaskToBack?(): Promise<void>;
  addListener(
    eventName: "onDoubleTapFlag",
    listenerFunc: (event: DoubleTapFlagEvent) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "onPlaybackProgress",
    listenerFunc: (event: PlaybackProgressEvent) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "onPlaybackComplete",
    listenerFunc: (event: PlaybackCompleteEvent) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "onTtsStatus",
    listenerFunc: (event: TtsStatusEvent) => void
  ): Promise<{ remove: () => Promise<void> }>;
}
