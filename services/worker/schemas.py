"""Pydantic v2 1:1 contracts for StudyBundle v1.0/v1.1, Supabase rows, and FastAPI DTOs."""

from __future__ import annotations

from datetime import datetime
import re
from typing import Annotated, Any, Literal
from urllib.parse import urlparse
import uuid

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    field_validator,
    model_serializer,
    model_validator,
)

DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001"
_UUID_CANONICAL_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


def _coerce_uuid(value: Any) -> str:
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, str):
        return value.strip()
    raise ValueError("UUID must be a string or uuid.UUID")


def _validate_uuid(value: str) -> str:
    if not _UUID_CANONICAL_RE.match(value):
        raise ValueError(
            f"UUID must be canonical 36-char hyphenated format, got {value!r}"
        )
    try:
        parsed = uuid.UUID(value)
    except ValueError as exc:
        raise ValueError(f"Invalid UUID string: {value!r}") from exc
    return str(parsed)


UUIDStr = Annotated[str, BeforeValidator(_coerce_uuid), AfterValidator(_validate_uuid)]


def _validate_char_range(value: tuple[int, int]) -> tuple[int, int]:
    start, end = value
    if start < 0 or end < 0:
        raise ValueError(f"CharRange offsets must be non-negative, got {value}")
    if start > end:
        raise ValueError(f"CharRange start must be <= end, got {value}")
    return value


CharRange = Annotated[tuple[int, int], AfterValidator(_validate_char_range)]


def _validate_non_blank(value: str) -> str:
    if not value or not value.strip():
        raise ValueError("Value must not be empty or whitespace")
    return value.strip()


NonBlankStr = Annotated[str, AfterValidator(_validate_non_blank)]


def _validate_http_url(value: str) -> str:
    cleaned = value.strip()
    if not cleaned or any(ch.isspace() for ch in cleaned):
        raise ValueError(f"URL must not be empty or contain whitespace: {value!r}")
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"URL must use http/https scheme with a valid host: {value!r}")
    return cleaned


HttpUrlStr = Annotated[str, AfterValidator(_validate_http_url)]

# ---------------------------------------------------------------------------
# 1. StudyBundle v1.0 / v1.1 Canonical Models (SPEC.md §5)
# ---------------------------------------------------------------------------

BundleVersion = Literal["1.0", "1.1"]
CoreLang = Literal["en", "ja", "de"]
BundleLang = Literal["en", "ja", "de", "tri_relay"]
RenderMode = Literal["FULL_ARTICLE", "PULSE_CARD", "DIGLOT_WEAVE", "ATOMIC_HEADLINE"]
Domain = Literal["finance", "politics", "ai"]
ScaffoldTier = Literal[0, 1, 2, 3]
InlineAssetKind = Literal["figure", "formula", "table"]
SyntaxArcKind = Literal["satzklammer", "particle_predicate", "modifier"]
TriageRole = Literal[
    "PRE_TEACH_BLOCKER",
    "SELF_INFER",
    "IN_CONTEXT_FSRS",
    "CROSS_LINGUAL_BRIDGE",
    "EPHEMERAL_GLOSS",
]
RhetoricRole = Literal[
    "claim",
    "evidence",
    "concession",
    "counterargument",
    "implication",
    "background",
]
TranslationStatus = Literal["ready", "pending", "fallback"]
DifficultyBand = Literal["comfort", "i_plus_1", "stretch", "hardcore"]
AudioChapterKind = Literal["primer", "narration", "relay"]
StudyPlanMode = Literal["COMMUTE_10M", "FOCUS_20M", "DEEP_45M"]
ErrorCategoryTag = Literal["morphology", "synonym_nuance", "syntax_structure"]


class _StrictBundleModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class SourceMeta(_StrictBundleModel):
    publisher: str = Field(min_length=1)
    publishedAt: datetime
    originalUrl: str | None = None
    hasLocalPdf: bool


class ExecutivePulse(_StrictBundleModel):
    coreThesis: str = Field(min_length=1)
    causalChain: list[str]
    knownConceptsFolded: list[str]


class AudioTrack(_StrictBundleModel):
    r2Key: str = Field(min_length=1)
    durationSec: float = Field(ge=0.0)


class SyntaxArc(_StrictBundleModel):
    fromRange: CharRange
    toRange: CharRange
    label: str
    kind: SyntaxArcKind | None = None

    @model_validator(mode="before")
    @classmethod
    def _reject_explicit_null_kind(cls, data: Any) -> Any:
        if isinstance(data, dict) and "kind" in data and data["kind"] is None:
            raise ValueError("SyntaxArc.kind cannot be null; omit the field instead")
        return data

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_kind(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        if self.kind is None:
            data.pop("kind", None)
        return data


class SentenceXray(_StrictBundleModel):
    subjectRanges: list[CharRange]
    verbRanges: list[CharRange]
    objectRanges: list[CharRange]
    dimClauseRanges: list[CharRange]
    syntaxArcs: list[SyntaxArc]


_INFER_LEAK_MARKERS: tuple[str, ...] = (
    "意思是",
    "中文：",
    "中文:",
    "译为",
    "翻译：",
    "翻译:",
    "即：",
    "meaning:",
    "translation:",
)


class StudyTarget(_StrictBundleModel):
    lemma: str = Field(min_length=1)
    charRange: CharRange
    scaffoldTier: ScaffoldTier
    inlineGloss: str
    mcqChoices: list[str]
    etymologyOrTransfer: str | None = None
    falseFriendNote: str | None = None
    triageRole: TriageRole | None = None
    inferHint: str | None = None
    polysemyWarning: str | None = None
    baseMeaningZh: str | None = None
    contextMeaningZh: str | None = None
    nuanceBridgeZh: str | None = None
    pos: str | None = None
    ipaOrReading: str | None = None
    collocation: str | None = None

    @model_validator(mode="after")
    def _validate_target_invariants(self) -> StudyTarget:
        start, end = self.charRange
        if start >= end:
            raise ValueError(
                f"Target charRange must have non-zero width (start < end), got {self.charRange}"
            )
        if len(self.mcqChoices) not in (0, 2):
            raise ValueError(
                f"mcqChoices must contain either 0 or 2 items, got {len(self.mcqChoices)}"
            )
        if self.triageRole == "SELF_INFER" and self.inferHint:
            hint_low = self.inferHint.strip().lower()
            for marker in _INFER_LEAK_MARKERS:
                if marker in hint_low:
                    raise ValueError(
                        f"SELF_INFER inferHint must not leak direct translation marker {marker!r}"
                    )
            gloss_clean = (self.inlineGloss or "").strip()
            if len(gloss_clean) >= 2 and gloss_clean.lower() in hint_low:
                raise ValueError(
                    "SELF_INFER inferHint must not leak inlineGloss directly into the hint"
                )
        return self

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_v3_fields(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in (
            "triageRole",
            "inferHint",
            "polysemyWarning",
            "baseMeaningZh",
            "contextMeaningZh",
            "nuanceBridgeZh",
            "pos",
            "ipaOrReading",
            "collocation",
        ):
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


class InlineAsset(_StrictBundleModel):
    assetId: str = Field(min_length=1)
    kind: InlineAssetKind
    label: str
    r2ImageKey: str | None = None
    svgFormula: str | None = None
    audioIntuitionZh: str


class BunsetsuToken(_StrictBundleModel):
    surface: str
    reading: str | None = None
    gloss: str | None = None
    hideFurigana: bool


class VerbLego(_StrictBundleModel):
    surface: str
    bricks: list[str]
    meaningZh: str


class FalseFriendAlert(_StrictBundleModel):
    term: str
    misleadingZh: str
    actualMeaning: str


class CompoundSplit(_StrictBundleModel):
    word: str
    parts: list[str]
    meaningZh: str


class SatzklammerArc(_StrictBundleModel):
    auxRange: CharRange
    verbEndRange: CharRange
    label: str


class DiglotToken(_StrictBundleModel):
    surface: str
    lang: Literal["en", "ja", "de", "zh"]
    reading: str | None = None
    gloss: str | None = None


_JADE_NON_NULLABLE_ARRAY_FIELDS = (
    "bunsetsuTokens",
    "verbLego",
    "falseFriends",
    "activatedKana",
    "compoundSplits",
    "activatedPhonemes",
    "diglotTokens",
)


class JaDeMorphology(_StrictBundleModel):
    bunsetsuTokens: list[BunsetsuToken] | None = None
    verbLego: list[VerbLego] | None = None
    falseFriends: list[FalseFriendAlert] | None = None
    activatedKana: list[str] | None = None
    compoundSplits: list[CompoundSplit] | None = None
    satzklammerArc: SatzklammerArc | None = None
    activatedPhonemes: list[str] | None = None
    diglotTokens: list[DiglotToken] | None = None

    @model_validator(mode="before")
    @classmethod
    def _reject_explicit_null_arrays(cls, data: Any) -> Any:
        if isinstance(data, dict):
            for field_name in _JADE_NON_NULLABLE_ARRAY_FIELDS:
                if field_name in data and data[field_name] is None:
                    raise ValueError(
                        f"JaDeMorphology.{field_name} cannot be null; omit the field instead"
                    )
        return data

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_arrays(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in _JADE_NON_NULLABLE_ARRAY_FIELDS:
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


class SentenceToken(_StrictBundleModel):
    surface: str
    lemma: str
    pos: str | None = None
    reading: str | None = None
    start: int | None = Field(default=None, ge=0)
    end: int | None = Field(default=None, ge=0)
    isPunct: bool | None = None

    @model_validator(mode="after")
    def _validate_span_order(self) -> SentenceToken:
        if self.start is not None and self.end is not None and self.start > self.end:
            raise ValueError(
                f"SentenceToken start ({self.start}) must be <= end ({self.end})"
            )
        return self

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_optional(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in ("pos", "reading", "start", "end", "isPunct"):
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


class ClauseChunk(_StrictBundleModel):
    text: str
    roleZh: str
    glossZh: str


class ContextualNote(_StrictBundleModel):
    id: str = Field(min_length=1)
    surface: str = Field(min_length=1)
    lemma: str = Field(min_length=1)
    isPhrase: bool | None = None
    spanStart: int | None = Field(default=None, ge=0)
    spanEnd: int | None = Field(default=None, ge=0)
    pos: str | None = None
    ipaOrReading: str | None = None
    contextMeaningZh: str
    baseMeaningContrastZh: str | None = None
    nuanceBridgeZh: str | None = None
    grammarRoleZh: str | None = None
    collocation: str | None = None
    occurrencePids: list[str] | None = None
    isHighlightTarget: bool | None = None
    isEphemeral: bool | None = None

    @model_validator(mode="after")
    def _validate_span_order(self) -> ContextualNote:
        if (
            self.spanStart is not None
            and self.spanEnd is not None
            and self.spanStart > self.spanEnd
        ):
            raise ValueError(
                f"ContextualNote spanStart ({self.spanStart}) must be <= spanEnd ({self.spanEnd})"
            )
        return self

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_optional(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in (
            "isPhrase",
            "spanStart",
            "spanEnd",
            "pos",
            "ipaOrReading",
            "baseMeaningContrastZh",
            "nuanceBridgeZh",
            "grammarRoleZh",
            "collocation",
            "occurrencePids",
            "isHighlightTarget",
            "isEphemeral",
        ):
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


class StudySentence(_StrictBundleModel):
    sid: str = Field(min_length=1)
    audioStartSec: float = Field(ge=0.0)
    audioEndSec: float = Field(ge=0.0)
    rawText: str
    zhTranslation: str
    xray: SentenceXray
    targets: list[StudyTarget]
    jaDeMorphology: JaDeMorphology | None = None
    plainL2Paraphrase: str | None = None
    rhetoricRole: RhetoricRole | None = None
    hedgingNoteZh: str | None = None
    translationStatus: TranslationStatus | None = None
    tokens: list[SentenceToken] | None = None
    clauseChunks: list[ClauseChunk] | None = None
    literalGlossZh: str | None = None
    discourseNoteZh: str | None = None
    contextualNotes: list[ContextualNote] | None = None

    @model_validator(mode="after")
    def _validate_sentence_bounds(self) -> StudySentence:
        if self.audioEndSec < self.audioStartSec:
            raise ValueError(
                f"Sentence audioEndSec ({self.audioEndSec}) < audioStartSec ({self.audioStartSec})"
            )
        text_len = len(self.rawText)
        for target in self.targets:
            if target.charRange[1] > text_len:
                raise ValueError(
                    f"Target {target.lemma!r} charRange {target.charRange} exceeds rawText length {text_len}"
                )
        for group_name, ranges in (
            ("subjectRanges", self.xray.subjectRanges),
            ("verbRanges", self.xray.verbRanges),
            ("objectRanges", self.xray.objectRanges),
            ("dimClauseRanges", self.xray.dimClauseRanges),
        ):
            for span in ranges:
                if span[1] > text_len:
                    raise ValueError(
                        f"SentenceXray.{group_name} span {span} exceeds rawText length {text_len}"
                    )
        for arc in self.xray.syntaxArcs:
            if arc.fromRange[1] > text_len or arc.toRange[1] > text_len:
                raise ValueError(
                    f"SyntaxArc ranges ({arc.fromRange}, {arc.toRange}) exceed rawText length {text_len}"
                )
        return self

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_v3_fields(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in (
            "plainL2Paraphrase",
            "rhetoricRole",
            "hedgingNoteZh",
            "translationStatus",
            "tokens",
            "clauseChunks",
            "literalGlossZh",
            "discourseNoteZh",
            "contextualNotes",
        ):
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


class StudyParagraph(_StrictBundleModel):
    pid: str = Field(min_length=1)
    isFoldedL1Concept: bool
    foldedSummaryZh: str | None = None
    audioStartSec: float = Field(ge=0.0)
    audioEndSec: float = Field(ge=0.0)
    sentences: list[StudySentence]
    inlineAssets: list[InlineAsset]
    zhTranslation: str | None = None
    discourseRoleZh: str | None = None
    discourseConnectors: list[str] | None = None

    @model_validator(mode="after")
    def _validate_audio_bounds(self) -> StudyParagraph:
        if self.audioEndSec < self.audioStartSec:
            raise ValueError(
                f"Paragraph audioEndSec ({self.audioEndSec}) < audioStartSec ({self.audioStartSec})"
            )
        return self

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_v3_fields(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in (
            "zhTranslation",
            "discourseRoleZh",
            "discourseConnectors",
        ):
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


class JaAtomic(_StrictBundleModel):
    headline: str
    audioStartSec: float = Field(ge=0.0)
    audioEndSec: float = Field(ge=0.0)
    bunsetsuTokens: list[BunsetsuToken]
    verbLego: list[VerbLego]
    falseFriends: list[FalseFriendAlert]
    activatedKana: list[str]

    @model_validator(mode="after")
    def _validate_audio_bounds(self) -> JaAtomic:
        if self.audioEndSec < self.audioStartSec:
            raise ValueError(
                f"JaAtomic audioEndSec ({self.audioEndSec}) < audioStartSec ({self.audioStartSec})"
            )
        return self


class DeAtomic(_StrictBundleModel):
    headline: str
    audioStartSec: float = Field(ge=0.0)
    audioEndSec: float = Field(ge=0.0)
    compoundSplits: list[CompoundSplit]
    satzklammerArc: SatzklammerArc | None = None
    activatedPhonemes: list[str]

    @model_validator(mode="after")
    def _validate_audio_bounds(self) -> DeAtomic:
        if self.audioEndSec < self.audioStartSec:
            raise ValueError(
                f"DeAtomic audioEndSec ({self.audioEndSec}) < audioStartSec ({self.audioStartSec})"
            )
        return self


class TriLingualRelayAttach(_StrictBundleModel):
    jaAtomic: JaAtomic | None = None
    deAtomic: DeAtomic | None = None


class BundleAIMeta(_StrictBundleModel):
    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)
    purpose: str = Field(min_length=1)
    latencyMs: int = Field(default=0, ge=0)
    isFallback: bool = False
    fallbackReason: str | None = None


class PreTeachBlocker(_StrictBundleModel):
    lemma: str = Field(min_length=1)
    zhGloss: str = Field(min_length=1)
    whyBlockerZh: str = Field(min_length=1)
    exampleL2: str | None = None
    pronunciationHint: str | None = None


class PreReadingPrimer(_StrictBundleModel):
    schemaContextZh: str = Field(min_length=1)
    predictionQuestion: str = Field(min_length=1)
    preTeachBlockers: list[PreTeachBlocker] = Field(default_factory=list)
    primerAudioKey: str | None = None
    primerDurationSec: float | None = Field(default=None, ge=0.0)
    primerTranscriptZh: str | None = None


class ContinuityDiff(_StrictBundleModel):
    previousArticleId: UUIDStr
    previousTitle: str = Field(min_length=1)
    eventClusterId: str = Field(min_length=1)
    whatChangedZh: str = Field(min_length=1)
    isSameEvent: bool = True


class ComprehensionCheck(_StrictBundleModel):
    questionZh: str = Field(min_length=1)
    options: list[str] = Field(min_length=2, max_length=4)
    answerIndex: int = Field(ge=0, le=3)
    explanationZh: str = Field(min_length=1)


class PostReadingLoop(_StrictBundleModel):
    comprehensionChecks: list[ComprehensionCheck] = Field(default_factory=list)
    shadowingSentenceIds: list[str] = Field(default_factory=list)
    transferPromptZh: str = Field(min_length=1)


class AudioChapter(_StrictBundleModel):
    id: str = Field(min_length=1)
    kind: AudioChapterKind
    title: str = Field(min_length=1)
    r2Key: str = Field(min_length=1)
    durationSec: float = Field(ge=0.0)
    startSec: float = Field(default=0.0, ge=0.0)


class EphemeralGlossItem(_StrictBundleModel):
    term: str = Field(min_length=1)
    zhGloss: str = Field(min_length=1)
    category: Literal["proper_noun", "jargon", "one_off"] = "jargon"


class CoverageSummary(_StrictBundleModel):
    estimatedCoveragePct: float = Field(ge=0.0, le=100.0)
    coverageIsEstimated: bool = True
    explicitSampleSize: int = Field(default=0, ge=0)
    difficultyBand: DifficultyBand = "i_plus_1"
    unknownTokenCount: int = Field(default=0, ge=0)
    totalContentTokens: int = Field(default=0, ge=0)


class ArticleOutlineItem(_StrictBundleModel):
    titleZh: str = Field(min_length=1)
    pids: list[str] = Field(default_factory=list)
    roleZh: str | None = None

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_optional(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        if self.roleZh is None:
            data.pop("roleZh", None)
        return data


class ArticleGlossaryItem(_StrictBundleModel):
    term: str = Field(min_length=1)
    baseMeaningZh: str = Field(min_length=1)
    articleTranslationZh: str = Field(min_length=1)
    noteZh: str | None = None

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_optional(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        if self.noteZh is None:
            data.pop("noteZh", None)
        return data


class ArticleOverview(_StrictBundleModel):
    summaryZh: str = Field(min_length=1)
    registerAndToneZh: str | None = None
    outline: list[ArticleOutlineItem] = Field(default_factory=list)
    glossary: list[ArticleGlossaryItem] = Field(default_factory=list)

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_optional(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        if self.registerAndToneZh is None:
            data.pop("registerAndToneZh", None)
        return data


class BaseLexiconEntry(_StrictBundleModel):
    lemma: str = Field(min_length=1)
    pos: str | None = None
    ipaOrReading: str | None = None
    genderOrPlural: str | None = None
    baseMeanings: list[str] = Field(default_factory=list)
    freqBand: str | None = None

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_optional(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in ("pos", "ipaOrReading", "genderOrPlural", "freqBand"):
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


_STUDY_BUNDLE_OPTIONAL_V3_FIELDS = (
    "aiMeta",
    "preReadingPrimer",
    "continuityDiff",
    "postReadingLoop",
    "audioChapters",
    "ephemeralGlossary",
    "coverageSummary",
    "titleZh",
    "fullTranslationZh",
    "articleOverview",
    "articleLexicon",
)


class StudyBundle(_StrictBundleModel):
    bundleVersion: BundleVersion = "1.0"
    articleId: UUIDStr
    lang: BundleLang
    renderMode: RenderMode
    domain: Domain
    title: str = Field(min_length=1)
    titleZh: str | None = None
    fullTranslationZh: str | None = None
    articleOverview: ArticleOverview | None = None
    articleLexicon: dict[str, BaseLexiconEntry] | None = None
    sourceMeta: SourceMeta
    executivePulse: ExecutivePulse
    audioTrack: AudioTrack | None = None
    paragraphs: list[StudyParagraph]
    triLingualRelayAttach: TriLingualRelayAttach | None = None
    aiMeta: BundleAIMeta | None = None
    preReadingPrimer: PreReadingPrimer | None = None
    continuityDiff: ContinuityDiff | None = None
    postReadingLoop: PostReadingLoop | None = None
    audioChapters: list[AudioChapter] | None = None
    ephemeralGlossary: list[EphemeralGlossItem] | None = None
    coverageSummary: CoverageSummary | None = None

    @model_serializer(mode="wrap")
    def _serialize_omit_unset_v3_fields(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        for field_name in _STUDY_BUNDLE_OPTIONAL_V3_FIELDS:
            if getattr(self, field_name) is None:
                data.pop(field_name, None)
        return data


# ---------------------------------------------------------------------------
# 2. Supabase Table Row Models (SPEC.md §3 — snake_case)
# ---------------------------------------------------------------------------

LangStage = Literal["L0_ICEBREAK", "L1_SKELETON", "L2_FULL"]
FunnelStage = Literal["L0_RAW", "L1_PULSE", "L2_BUNDLE", "MORNING_DIGEST", "COLD_ARCHIVE"]
IngestOrigin = Literal["auto_feed", "bookmarklet", "manual_url", "manual_pdf"]
ReadStatus = Literal["unread", "in_progress", "completed", "fluency_loop"]
SourceType = Literal["rss_full", "rss_headline_only", "arxiv_api", "podcast_rss"]
PosOrKind = Literal["vocab", "collocation", "syntax_pattern"]
TrackHint = Literal["track_a_lang", "track_b_domain", "both"]
InboxStatus = Literal["pending", "processing", "prewarmed", "resolved", "failed"]
JobStatus = Literal["queued", "running", "succeeded", "failed", "aborted"]
DeepAnalysisStatus = Literal["queued", "processing", "ready", "failed"]
FsrsRating = Literal[1, 2, 3, 4]


def _coerce_none_to_ready(value: Any) -> Any:
    if value is None:
        return "ready"
    return value


class PulseSummaryZh(BaseModel):
    thesis: str
    causal_chain: list[str]
    worth_reading_reason: str


class UserProfileRow(BaseModel):
    user_id: UUIDStr = DEFAULT_USER_ID
    display_name: str = "Owner"
    lang_profile: dict[str, Any]
    commute_prefs: dict[str, Any]
    byok_settings: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime | None = None
    updated_at: datetime | None = None


class SourceSubscriptionRow(BaseModel):
    id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    name: str
    lang: CoreLang
    domain: Domain
    source_type: SourceType
    feed_url: str
    is_active: bool = True
    created_at: datetime | None = None


class StudyArticleRow(BaseModel):
    id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    source_id: UUIDStr | None = None
    same_event_cluster_id: UUIDStr | None = None
    funnel_stage: FunnelStage
    ingest_origin: IngestOrigin
    lang: BundleLang
    domain: Domain
    title: str
    original_url: str | None = None
    pulse_summary_zh: PulseSummaryZh | dict[str, Any] | None = None
    r2_bundle_key: str | None = None
    r2_audio_key: str | None = None
    audio_duration_sec: float | None = None
    is_pinned: bool = False
    read_status: ReadStatus = "unread"
    published_at: datetime | None = None
    expires_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    user_edited_at: datetime | None = None
    deleted_at: datetime | None = None
    bundle_updated_at: datetime | None = None
    deep_analysis_status: Annotated[
        DeepAnalysisStatus, BeforeValidator(_coerce_none_to_ready)
    ] = "ready"


class LexicalLedgerRow(BaseModel):
    id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    lang: CoreLang
    lemma: str
    surface_forms: list[str] = Field(default_factory=list)
    pos_or_kind: PosOrKind = "vocab"
    zh_core_gloss: str
    spoken_counterpart: str | None = None
    false_friend_note: str | None = None
    scaffold_tier: ScaffoldTier = 0
    fsrs_state: int = Field(default=0, ge=0, le=3)
    fsrs_stability: float = Field(default=0.0, ge=0.0)
    fsrs_difficulty: float = Field(default=5.0, ge=0.0, le=10.0)
    reps: int = Field(default=0, ge=0)
    lapses: int = Field(default=0, ge=0)
    last_review_at: datetime | None = None
    next_review_at: datetime | None = None
    fsrs_card_raw: dict[str, Any] = Field(default_factory=dict)
    explicit_reps: int = Field(default=0, ge=0)
    implicit_reps: int = Field(default=0, ge=0)
    triage_origin: str = "standard"
    bridge_source_lang: str | None = None
    error_category_tag: str | None = None
    leech_rehab_count: int = Field(default=0, ge=0)
    updated_at: datetime | None = None
    context_sentence: str | None = None
    context_translation_zh: str | None = None
    context_meaning_zh: str | None = None
    base_meaning_zh: str | None = None
    nuance_bridge_zh: str | None = None
    source_article_id: UUIDStr | None = None
    audio_r2_key: str | None = None
    audio_clip_start_sec: float | None = Field(default=None, ge=0.0)
    audio_clip_end_sec: float | None = Field(default=None, ge=0.0)


class ConceptLedgerRow(BaseModel):
    id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    canonical_key: str
    domain: Domain
    depth_level: Literal[1, 2, 3] = 1
    trilingual_terms: dict[str, str] = Field(
        default_factory=lambda: {"en": "", "ja": "", "de": ""}
    )
    mastery_notes: str | None = None
    updated_at: datetime | None = None


class CommuteFlagRow(BaseModel):
    id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    article_id: UUIDStr
    paragraph_id: str
    sentence_id: str | None = None
    selected_text: str | None = None
    audio_sec: float | None = None
    track_hint: TrackHint = "both"
    voice_memo_r2_key: str | None = None
    voice_memo_transcript: str | None = None
    prewarmed_blue_card: dict[str, Any] | None = None
    prewarmed_gold_card: dict[str, Any] | None = None
    inbox_status: InboxStatus = "pending"
    created_at: datetime | None = None
    claimed_by: str | None = None
    claim_expires_at: datetime | None = None
    attempt_count: int = Field(default=0, ge=0)
    last_error: str | None = None


class DossierRow(BaseModel):
    id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    slug: str
    title: str
    domain: Domain
    evolving_synthesis: str | None = None
    updated_at: datetime | None = None
    user_edited_at: datetime | None = None
    deleted_at: datetime | None = None


def _coerce_none_to_empty_list(value: Any) -> Any:
    if value is None:
        return []
    return value


class ThesisCardRow(BaseModel):
    id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    dossier_id: UUIDStr
    source_article_id: UUIDStr | None = None
    paragraph_anchor: str | None = None
    core_claim: str
    causal_dominoes: list[str] = Field(default_factory=list)
    counter_steelman: str | None = None
    key_foreign_expressions: Annotated[
        list[str], BeforeValidator(_coerce_none_to_empty_list)
    ] = Field(default_factory=list)
    fsrs_stability: float = Field(default=3.0, ge=0.0)
    next_review_at: datetime | None = None
    fsrs_card_raw: dict[str, Any] = Field(default_factory=dict)
    exported_md_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    user_edited_at: datetime | None = None
    deleted_at: datetime | None = None


class WorkerNodeRow(BaseModel):
    node_id: str = Field(min_length=1)
    user_id: UUIDStr = DEFAULT_USER_ID
    display_name: str
    tailscale_url: str | None = None
    priority: int = Field(default=20, ge=1, le=100)
    last_heartbeat_at: datetime
    status: Literal["online", "busy", "degraded", "offline"] = "online"
    capabilities_json: dict[str, Any] = Field(default_factory=dict)
    updated_at: datetime | None = None


class WorkerJobRunRow(BaseModel):
    job_id: UUIDStr
    user_id: UUIDStr = DEFAULT_USER_ID
    job_key: str
    job_type: str
    owner_run_id: str
    status: JobStatus
    lease_expires_at: datetime
    checkpoint_json: dict[str, Any] = Field(default_factory=dict)
    result_json: dict[str, Any] | None = None
    started_at: datetime
    finished_at: datetime | None = None
    error_text: str | None = None


class JobAcceptedResponse(BaseModel):
    job_id: UUIDStr
    job_key: str
    job_type: str
    status: JobStatus
    owner_run_id: str
    already_running: bool = False


class WorkerStatusResponse(BaseModel):
    node_id: str
    display_name: str
    priority: int
    mode: Literal["offline", "live"]
    timezone: str
    last_scheduler_tick_at: datetime | None = None
    last_prewarmer_run_at: datetime | None = None
    last_fsrs_replay_at: datetime | None = None
    active_jobs: list[WorkerJobRunRow] = Field(default_factory=list)
    nodes: list[WorkerNodeRow] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# 3. FastAPI REST DTOs (PROJECT.md § Interface Contracts §3)
# ---------------------------------------------------------------------------


class UserScopedRequest(BaseModel):
    user_id: UUIDStr | None = None


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    cpu_only: bool = True
    mode: Literal["offline", "live"]
    providers: dict[str, Any] = Field(default_factory=dict)


class ArticleListResponse(BaseModel):
    articles: list[StudyArticleRow]


class ArticleBundleResponse(BaseModel):
    article: StudyArticleRow
    bundle: StudyBundle


class IngestUrlRequest(BaseModel):
    user_id: UUIDStr | None = None
    url: HttpUrlStr
    domain: Domain | None = None
    lang: BundleLang | None = None
    title: str | None = None
    is_pinned: bool = True


class IngestBookmarkletRequest(BaseModel):
    user_id: UUIDStr | None = None
    url: HttpUrlStr
    title: str | None = None
    content_text: str | None = None
    domain: Domain | None = None
    lang: BundleLang | None = None


class IngestPdfMeta(BaseModel):
    user_id: UUIDStr | None = None
    domain: Domain | None = None
    title: str | None = None


class RunIngestRequest(BaseModel):
    user_id: UUIDStr | None = None
    max_l2: int = Field(default=3, ge=0, le=20)


class RunIngestResponse(BaseModel):
    l0_count: int = Field(ge=0)
    l1_count: int = Field(ge=0)
    l2_count: int = Field(ge=0)
    article_ids: list[UUIDStr]


class RunFlagPrewarmerResponse(BaseModel):
    processed_count: int = Field(ge=0)
    flag_ids: list[UUIDStr]


class MetabolizeResponse(BaseModel):
    archived_ids: list[UUIDStr]
    purged_audio_keys: list[str]


class CommuteInboxResponse(BaseModel):
    flags: list[CommuteFlagRow]


class CreateCommuteFlagRequest(BaseModel):
    user_id: UUIDStr | None = None
    event_id: NonBlankStr | None = None
    article_id: UUIDStr
    paragraph_id: NonBlankStr
    sentence_id: str | None = None
    selected_text: str | None = None
    audio_sec: float | None = Field(default=None, ge=0.0)
    track_hint: TrackHint = "both"
    voice_memo_base64: str | None = None
    voice_memo_mime_type: str | None = None


class CreateCommuteFlagResponse(BaseModel):
    flag: CommuteFlagRow


class UpdateCommuteFlagRequest(BaseModel):
    user_id: UUIDStr | None = None
    inbox_status: InboxStatus


class UpdateArticleRequest(BaseModel):
    user_id: UUIDStr | None = None
    read_status: ReadStatus | None = None
    is_pinned: bool | None = None

    @model_validator(mode="after")
    def _require_at_least_one_field(self) -> UpdateArticleRequest:
        if self.read_status is None and self.is_pinned is None:
            raise ValueError("At least one of read_status or is_pinned must be provided.")
        return self


class ArticleResponse(BaseModel):
    article: StudyArticleRow


FsrsEventKind = Literal[
    "lookup",
    "unblur",
    "slash_mastered",
    "paragraph_pass",
    "read_unclicked",
    "card_review",
    "mcq_answer",
    "self_infer_correct",
    "self_infer_wrong",
    "pre_teach_seen",
    "thesis_review",
]


class FsrsEventItem(BaseModel):
    event_id: NonBlankStr
    kind: FsrsEventKind
    lang: CoreLang | None = None
    lemma: str | None = None
    thesis_card_id: UUIDStr | None = None
    rating: FsrsRating | None = None
    surface_form: str | None = None
    is_correct: bool | None = None
    error_category_tag: ErrorCategoryTag | None = None
    bridge_source_lang: CoreLang | None = None
    same_day_pre_taught: bool = False
    created_at: datetime | None = None
    context_sentence: str | None = None
    context_translation_zh: str | None = None
    context_meaning_zh: str | None = None
    base_meaning_zh: str | None = None
    nuance_bridge_zh: str | None = None
    source_article_id: UUIDStr | None = None
    audio_r2_key: str | None = None
    audio_clip_start_sec: float | None = Field(default=None, ge=0.0)
    audio_clip_end_sec: float | None = Field(default=None, ge=0.0)


class FsrsEventsRequest(BaseModel):
    user_id: UUIDStr | None = None
    events: list[FsrsEventItem]


class FsrsEventsResponse(BaseModel):
    applied: int = Field(ge=0)
    skipped_duplicates: int = Field(ge=0)
    updated_items: list[dict[str, Any]] = Field(default_factory=list)


class TrackARequest(BaseModel):
    user_id: UUIDStr | None = None
    article_id: UUIDStr | None = None
    sentence_id: str | None = None
    selected_text: NonBlankStr
    question: str | None = None
    lang: CoreLang | None = None


class TrackAResponse(BaseModel):
    syntax_notes: list[str]
    written_text: str
    spoken_text: str
    false_friends: list[FalseFriendAlert] = Field(default_factory=list)


class TrackBRequest(BaseModel):
    user_id: UUIDStr | None = None
    article_id: UUIDStr | None = None
    dossier_id: UUIDStr | None = None
    domain: Domain
    chip_type: str | None = None
    question: NonBlankStr
    context_text: str | None = None


class TrackBResponse(BaseModel):
    answer_markdown: str
    causal_points: list[str]
    steelman_counter: str
    assumptions: list[str]


class TtsPreviewRequest(BaseModel):
    text: NonBlankStr
    lang: CoreLang
    style: str | None = None
    voice: str | None = None


class TtsPreviewResponse(BaseModel):
    mime_type: str
    audio_base64: str
    duration_sec: float = Field(ge=0.0)


class DossierListResponse(BaseModel):
    dossiers: list[DossierRow]
    thesis_cards: list[ThesisCardRow]


class DossierPurifyRequest(BaseModel):
    user_id: UUIDStr | None = None
    article_id: UUIDStr
    paragraph_anchor: NonBlankStr
    dossier_slug: str | None = None
    dossier_title: str | None = None
    domain: Domain
    core_claim: NonBlankStr
    causal_dominoes: list[str]
    counter_steelman: str | None = None
    key_foreign_expressions: list[str] = Field(default_factory=list)
    lemmas: list[dict[str, Any]] = Field(default_factory=list)

    @field_validator("lemmas")
    @classmethod
    def _validate_lemmas(cls, value: list[dict[str, Any]]) -> list[dict[str, Any]]:
        for item in value:
            if not isinstance(item, dict):
                raise ValueError("Each lemma entry must be an object.")
            raw_lemma = item.get("lemma")
            if not isinstance(raw_lemma, str) or not raw_lemma.strip():
                raise ValueError("Each lemma entry must include a non-empty 'lemma' string.")
            item_lang = item.get("lang")
            if item_lang is not None and item_lang not in ("en", "ja", "de"):
                raise ValueError(
                    f"Invalid lemma lang {item_lang!r}; expected 'en', 'ja', or 'de'."
                )
        return value


class DossierPurifyResponse(BaseModel):
    dossier: DossierRow
    thesis_card: ThesisCardRow
    lexical_updates: list[LexicalLedgerRow] = Field(default_factory=list)


class ExportMarkdownResponse(BaseModel):
    file_path: str
    markdown: str
    exported_md_at: datetime


class EscapeCurvePoint(BaseModel):
    date: str
    coverage_pct: float
    articles_sampled: int
    coverage_is_estimated: bool = True
    target_95: float = 95.0
    target_98: float = 98.0


class ScissorsMetricPoint(BaseModel):
    date: str
    scaffolds_per_1k: float
    reading_wpm: float


class ConceptHeatmapCell(BaseModel):
    lang: CoreLang
    domain: Domain
    depth_level: Literal[1, 2, 3]
    count: int = Field(ge=0)


class TransferAuditSummary(BaseModel):
    total_lemmas: int = Field(ge=0)
    tier3_mastered: int = Field(ge=0)
    median_half_life_days: float = Field(ge=0.0)
    cross_lingual_leverage_pct: float = Field(ge=0.0)


class KanaPhonicsMatrix(BaseModel):
    unlocked_kana: list[str]
    unlocked_phonemes: list[str]
    total_kana: int = 92
    total_phonemes: int = 24


class DashboardMetricsResponse(BaseModel):
    escape_curve: list[EscapeCurvePoint]
    scissors_metrics: list[ScissorsMetricPoint]
    concept_heatmap: list[ConceptHeatmapCell]
    transfer_audit: TransferAuditSummary
    kana_phonics_matrix: KanaPhonicsMatrix
    ai_stats: dict[str, Any] = Field(default_factory=dict)


class DailyStudyPlanRow(BaseModel):
    user_id: UUIDStr = DEFAULT_USER_ID
    plan_date: str
    mode: StudyPlanMode = "FOCUS_20M"
    plan_json: dict[str, Any] = Field(default_factory=dict)
    ai_meta: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime | None = None
    updated_at: datetime | None = None


class DailyMetricsSnapshotRow(BaseModel):
    user_id: UUIDStr = DEFAULT_USER_ID
    snapshot_date: str
    real_coverage_pct: float | None = None
    coverage_is_estimated: bool = True
    scaffolds_per_1k: float | None = None
    reading_wpm: float | None = None
    articles_completed: int = Field(default=0, ge=0)
    focus_minutes: float = Field(default=0.0, ge=0.0)
    ai_stats_json: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime | None = None


class ReadingSessionTelemetryRequest(BaseModel):
    user_id: UUIDStr | None = None
    article_id: UUIDStr
    lang: CoreLang = "en"
    words_read: int = Field(ge=1)
    active_reading_sec: float = Field(gt=0.0)
    audio_playing: bool = False
    completed: bool = False


class TranslateSentenceRequest(BaseModel):
    user_id: UUIDStr | None = None
    sentence_id: NonBlankStr
    raw_text: NonBlankStr | None = None
    mode: Literal["fast", "deep"] = "fast"


class TranslateSentenceResponse(BaseModel):
    article_id: UUIDStr
    sentence_id: str
    zh_translation: str
    plain_l2_paraphrase: str | None = None
    translation_status: TranslationStatus = "ready"
    ai_meta: dict[str, Any] = Field(default_factory=dict)


LookupWordSource = Literal["bundle", "dict", "llm"]


class LookupWordRequest(BaseModel):
    user_id: UUIDStr | None = None
    surface: NonBlankStr
    lemma: str | None = None
    paragraphId: str | None = None
    sentenceId: str | None = None
    sentenceText: str | None = None
    phraseContext: str | None = None


class LookupWordResponse(BaseModel):
    surface: str = Field(min_length=1)
    lemma: str = Field(min_length=1)
    pos: str | None = None
    ipaOrReading: str | None = None
    contextMeaningZh: str
    baseMeanings: list[str] = Field(default_factory=list)
    baseMeaningContrastZh: str | None = None
    nuanceBridgeZh: str | None = None
    grammarRoleZh: str | None = None
    collocation: str | None = None
    source: LookupWordSource


class ErrorProfileAdvisoryResponse(BaseModel):
    eligible: bool
    sample_size: int = Field(ge=0)
    min_sample_threshold: int = 10
    dominant_category: ErrorCategoryTag | None = None
    category_counts: dict[str, int] = Field(default_factory=dict)
    suggestion_zh: str | None = None
    proposed_delta: dict[str, Any] = Field(default_factory=dict)
    applied: bool = False
