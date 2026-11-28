"""Controlled-vocabulary morning micro-digest & dual-speaker radio pipeline (F13)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re
from typing import Literal, Sequence
import uuid

from pydantic import BaseModel, Field

from config import DEFAULT_USER_ID, UserCognitiveProfile, WorkerSettings, get_settings
from db.supabase_client import DatabaseStore, normalize_utc_dt
from pipelines.sla_annotator import build_deterministic_xray, split_into_sentences
from providers.llm_base import LLMProvider
from providers.storage_r2 import (
    R2StorageBackend,
    build_bundle_json_key,
    build_morning_radio_key,
)
from providers.storage_sync import StorageSyncMirror
from providers.tts_provider import TTSProvider, TTSSegmentInput
from schemas import (
    ArticleBundleResponse,
    AudioTrack,
    CoreLang,
    Domain,
    ExecutivePulse,
    LexicalLedgerRow,
    ScaffoldTier,
    SourceMeta,
    StudyArticleRow,
    StudyBundle,
    StudyParagraph,
    StudySentence,
    StudyTarget,
    TranslationStatus,
)

DIGEST_MIN_WORDS = 180
DIGEST_MAX_WORDS = 250
# Backward-compatible aliases (deprecated; use DIGEST_MIN_WORDS / DIGEST_MAX_WORDS)
DIGEST_MIN_CHARS = DIGEST_MIN_WORDS
DIGEST_MAX_CHARS = DIGEST_MAX_WORDS
MAX_DUE_TARGETS = 15

_LANG_DISPLAY_NAMES: dict[CoreLang, str] = {
    "en": "English",
    "ja": "Japanese",
    "de": "German",
}

_DIGEST_SPEAKER_VOICES: dict[CoreLang, dict[str, str]] = {
    "en": {"HostA": "Kore", "HostB": "Puck"},
    "ja": {"HostA": "Aoede", "HostB": "Kore"},
    "de": {"HostA": "Charon", "HostB": "Puck"},
}

_JA_WORD_CHAR_RE = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")
_EN_WORD_RE = re.compile(r"[A-Za-z0-9'-]+")
_DE_WORD_RE = re.compile(r"[A-Za-zÄÖÜäöüß0-9'-]+")


def count_digest_words(text: str, lang: CoreLang = "en") -> int:
    """Count controlled-vocabulary digest words consistently across EN, JA, and DE."""
    cleaned = (text or "").strip()
    if not cleaned:
        return 0
    if lang == "ja":
        cjk_chars = len(_JA_WORD_CHAR_RE.findall(cleaned))
        latin_words = len(_EN_WORD_RE.findall(cleaned))
        return (cjk_chars // 2) + latin_words
    if lang == "de":
        return len(_DE_WORD_RE.findall(cleaned))
    return len(_EN_WORD_RE.findall(cleaned))


class _DigestTargetDraft(BaseModel):
    lemma: str
    surface: str = ""
    inline_gloss: str = ""
    mcq_choices: list[str] = Field(default_factory=list)
    etymology_or_transfer: str | None = None


class _DialogueTurnDraft(BaseModel):
    speaker: Literal["HostA", "HostB"]
    text: str = Field(min_length=1)
    style: str | None = None


class _DigestSentenceTranslations(BaseModel):
    translations: list[str] = Field(default_factory=list)


class _MorningDigestDraft(BaseModel):
    title: str = Field(min_length=1)
    core_thesis: str = Field(min_length=1)
    causal_chain: list[str] = Field(default_factory=list)
    brief_text: str = Field(min_length=1)
    sentence_translations: list[str] = Field(default_factory=list)
    dialogue_turns: list[_DialogueTurnDraft] = Field(default_factory=list)
    target_glosses: list[_DigestTargetDraft] = Field(default_factory=list)


def _filler_sentences_for_lang(lang: CoreLang, anchor_words: Sequence[str]) -> list[str]:
    if lang == "ja":
        known_phrase = "、".join(anchor_words[:4]) if anchor_words else "金融政策と市場流動性"
        return [
            f"朝の主要市場では、{known_phrase}の動向が引き続き注目されています。",
            "各国の金融政策と長期金利の見通しは、為替市場や債券利回りの動きを大きく左右します。",
            "機関投資家は物価指標や雇用統計を確認しながら、慎重にポートフォリオの調整を進めています。",
            "中央銀行の声明文では、インフレの持続性と景気減速リスクのバランスが丁寧に議論されています。",
            "テクノロジー分野では、推論コストの低下と半導体供給の安定性が企業導入の鍵を握っています。",
            "政策当局は急激な市場変動を避けつつ、段階的な正常化に向けた対話を重視しています。",
            "株式市場では業績予想の修正や設備投資計画の規律が改めて評価の対象となっています。",
            "短期金融市場の流動性や国債入札の需要動向は、午前の取引開始前から綿密に点検されます。",
            "馴染みのある経済文脈の中で重要な語彙を復習することで、無理なく読解力を定着させられます。",
            "毎日の要点を簡潔に整理しておくと、複雑な国際情勢と産業動向のつながりが自然に見えてきます。",
            "通勤時間の落ち着いた復習は、雑音の多い速報から本質的な変化を見極める力を養います。",
            "日々のデータと文脈を積み重ねることで、専門記事を原語で速く正確に読み解く基盤が整います。",
            "最後に本日の主要指標と政策日程を確認し、落ち着いた視点で一日の情報収集を始めましょう。",
        ]
    if lang == "de":
        known_phrase = ", ".join(anchor_words[:4]) if anchor_words else "Zinspolitik und Liquidität"
        return [
            f"An den internationalen Märkten beobachten Analysten heute vor allem {known_phrase} sehr aufmerksam.",
            "Institutionelle Anleger vergleichen Staatsanleiherenditen, Finanzierungskosten und neue Wachstumsprognosen vor der Markteröffnung.",
            "Aussagen der Zentralbanken bleiben der wichtigste Anker für Wechselkurse, Kreditmärkte und grenzüberschreitende Kapitalströme.",
            "Portfoliomanager prüfen die nächtliche Liquiditätslage gemeinsam mit aktuellen Inflationsdaten aus den großen Volkswirtschaften.",
            "Im Technologiesektor stehen Inferenzkosten, Halbleiterlieferketten und reale Unternehmensnachfrage im Mittelpunkt der Bewertung.",
            "Wirtschaftspolitiker wägen schrittweise Zinsanpassungen sorgfältig gegen die Stabilität am Arbeitsmarkt und den Konsum ab.",
            "Aktienstrategen achten verstärkt auf Gewinnrevisionen, Margenentwicklung und disziplinierte Investitionspläne führender Branchen.",
            "Anleihehändler verfolgen die Nachfrage bei Auktionen sowie die kurzfristigen Refinanzierungssätze bereits am frühen Morgen.",
            "Das gezielte Wiederholen wichtiger Begriffe in vertrauten Wirtschaftskontexten stärkt das langfristige Sprachgefühl ohne Druck.",
            "Klare tägliche Zusammenfassungen verbinden geldpolitische Signale zuverlässig mit konkreten Entwicklungen in Wirtschaft und Forschung.",
            "Eine ruhige Morgenlektüre trennt wesentliche Strukturtrends wirksam von kurzfristigem Marktrauschen auf dem Arbeitsweg.",
            "Regelmäßiger Kontakt mit Kernvokabular verwandelt passives Erkennen schrittweise in sichere und zügige Lesekompetenz.",
            "Auf dieser Grundlage lassen sich komplexe Fachberichte im Original deutlich entspannter und präziser erfassen.",
            "Damit sind die wichtigsten wirtschaftlichen und technologischen Impulse für den heutigen Morgen übersichtlich zusammengefasst.",
        ]
    known_phrase = ", ".join(anchor_words[:4]) if anchor_words else "policy rates and liquidity"
    return [
        f"Across major trading desks, analysts track {known_phrase} closely throughout the early morning session.",
        "Institutional investors compare sovereign bond yields, funding spreads, and growth forecasts before adjusting risk exposure.",
        "Central bank communications remain the main anchor for currency markets, credit curves, and cross-border capital flows.",
        "Portfolio managers review overnight liquidity conditions alongside fresh inflation readings from major economies.",
        "Technology teams also watch inference costs, chip supply schedules, and enterprise adoption metrics for durable demand signals.",
        "Policy makers weigh gradual rate adjustments against labor market resilience and household spending momentum.",
        "Equity strategists focus on earnings revisions, margin guidance, and capital expenditure discipline across leading sectors.",
        "Regional bond dealers monitor auction demand, balance sheet capacity, and short-term funding rates before market open.",
        "Long-term readers benefit from revisiting key vocabulary inside familiar macroeconomic contexts without unnecessary noise.",
        "Clear daily summaries help connect monetary policy shifts with practical industry developments across global regions.",
        "Calm review keeps essential signals sharp while filtering out speculative headlines during the morning commute.",
        "Steady attention to core data builds lasting intuition for complex policy, market, and technology trends.",
        "Consistent exposure to high-value terms turns passive recognition into reliable reading speed over time.",
        "With the main drivers mapped clearly, you are ready to step into the rest of today's briefing.",
    ]


def _trim_text_to_max_words(text: str, lang: CoreLang, max_words: int) -> str:
    """Trim text cleanly to <= max_words while respecting sentence/word boundaries."""
    joiner = "" if lang == "ja" else " "
    sents = split_into_sentences(text, lang)
    kept = ""
    for sent in sents:
        cand = f"{kept}{joiner}{sent}".strip() if kept else sent
        if count_digest_words(cand, lang) <= max_words:
            kept = cand
        else:
            break
    if kept and count_digest_words(kept, lang) >= DIGEST_MIN_WORDS:
        return kept

    if lang == "ja":
        # Slice CJK characters conservatively to target word count
        target_cjk = max_words * 2
        out_chars: list[str] = []
        cjk_seen = 0
        for ch in text:
            if _JA_WORD_CHAR_RE.match(ch):
                if cjk_seen >= target_cjk:
                    break
                cjk_seen += 1
            out_chars.append(ch)
        trimmed = "".join(out_chars).rstrip(" 、，,;:。") + "。"
        while count_digest_words(trimmed, lang) > max_words and len(trimmed) > 2:
            trimmed = trimmed[:-2].rstrip(" 、，,;:。") + "。"
        return trimmed

    # Space-delimited trimming for EN / DE
    tokens = text.split()
    kept_tokens: list[str] = []
    for tok in tokens:
        cand_tokens = kept_tokens + [tok]
        cand_str = " ".join(cand_tokens)
        if count_digest_words(cand_str, lang) <= max_words:
            kept_tokens = cand_tokens
        else:
            break
    if not kept_tokens:
        # Handle single giant token without spaces
        word_re = _DE_WORD_RE if lang == "de" else _EN_WORD_RE
        words = word_re.findall(text)[:max_words]
        kept_tokens = words
    trimmed = " ".join(kept_tokens).rstrip(" ,;:.") + "."
    return trimmed


def _normalize_brief_length(
    text: str,
    *,
    anchor_words: Sequence[str],
    lang: CoreLang = "en",
) -> str:
    """Guarantee DIGEST_MIN_WORDS (180) <= word_count <= DIGEST_MAX_WORDS (250) cleanly."""
    cleaned = re.sub(r"\s+", " ", text or "").strip()
    if count_digest_words(cleaned, lang) == 0:
        cleaned = ""
    cur_words = count_digest_words(cleaned, lang)
    if DIGEST_MIN_WORDS <= cur_words <= DIGEST_MAX_WORDS:
        return cleaned

    if cur_words > DIGEST_MAX_WORDS:
        cleaned = _trim_text_to_max_words(cleaned, lang, DIGEST_MAX_WORDS)
        cur_words = count_digest_words(cleaned, lang)
        if DIGEST_MIN_WORDS <= cur_words <= DIGEST_MAX_WORDS:
            return cleaned

    joiner = "" if lang == "ja" else " "
    fillers = _filler_sentences_for_lang(lang, anchor_words)
    for filler in fillers:
        cur_words = count_digest_words(cleaned, lang)
        if cur_words >= DIGEST_MIN_WORDS:
            break
        cand = f"{cleaned}{joiner}{filler}".strip() if cleaned else filler
        if count_digest_words(cand, lang) <= DIGEST_MAX_WORDS:
            cleaned = cand
        else:
            break

    # Top up cleanly if still slightly short (e.g. long filler didn't fit remaining budget)
    short_clauses: dict[CoreLang, list[str]] = {
        "en": [
            "Fresh morning data confirms steady market signals across key desks.",
            "Analysts keep reviewing core policy notes before opening bell.",
            "Clear context turns daily terms into lasting reading fluency.",
            "Steady signals guide calm morning decisions.",
        ],
        "ja": [
            "朝の指標が市場の基調を示しています。",
            "主要政策と金利動向を丁寧に確認します。",
            "日々の復習が確かな読解力につながります。",
        ],
        "de": [
            "Frische Daten bestätigen ruhige Signale an den Kernmärkten.",
            "Analysten prüfen wichtige geldpolitische Hinweise am frühen Morgen.",
            "Klare Kontexte stärken sichere Lesekompetenz im Alltag.",
            "Ruhige Daten leiten den heutigen Überblick.",
        ],
    }
    clause_pool = short_clauses[lang]
    guard = 0
    while count_digest_words(cleaned, lang) < DIGEST_MIN_WORDS and guard < 40:
        clause = clause_pool[guard % len(clause_pool)]
        guard += 1
        cand = f"{cleaned}{joiner}{clause}".strip() if cleaned else clause
        if count_digest_words(cand, lang) <= DIGEST_MAX_WORDS:
            cleaned = cand
        else:
            need = DIGEST_MIN_WORDS - count_digest_words(cleaned, lang)
            if lang == "ja":
                snippet = "市場動向を確認します。"[: max(4, need * 2 + 2)]
                if not snippet.endswith("。"):
                    snippet += "。"
                cleaned = f"{cleaned}{snippet}".strip()
            else:
                extra_words = clause.rstrip(".").split()[: max(1, need)]
                cleaned = f"{cleaned} {' '.join(extra_words)}.".strip()
            break

    if count_digest_words(cleaned, lang) > DIGEST_MAX_WORDS:
        cleaned = _trim_text_to_max_words(cleaned, lang, DIGEST_MAX_WORDS)
    return cleaned


def _build_offline_digest_draft(
    *,
    due_entries: Sequence[LexicalLedgerRow],
    tier3_entries: Sequence[LexicalLedgerRow],
    pulses: Sequence[StudyArticleRow],
    domain: Domain,
    lang: CoreLang = "en",
) -> _MorningDigestDraft:
    default_known: dict[CoreLang, list[str]] = {
        "en": ["market", "policy", "growth", "rates"],
        "ja": ["市場", "政策", "金利", "成長"],
        "de": ["Markt", "Politik", "Wachstum", "Zinsen"],
    }
    known_words = [row.lemma for row in tier3_entries[:6]] or default_known[lang]
    pulse_topics = [p.title for p in pulses[:2]]

    due_words: list[str] = []
    target_drafts: list[_DigestTargetDraft] = []
    for row in due_entries[:MAX_DUE_TARGETS]:
        surface = (row.surface_forms[0] if row.surface_forms else row.lemma).strip()
        if not surface:
            continue
        due_words.append(surface)
        tier: ScaffoldTier = 2 if row.scaffold_tier == 2 else 1
        mcq = (
            [row.zh_core_gloss or f"{row.lemma}核心义", "与该语境相反的干扰释义"]
            if tier == 1
            else []
        )
        target_drafts.append(
            _DigestTargetDraft(
                lemma=row.lemma,
                surface=surface,
                inline_gloss=row.zh_core_gloss or f"{row.lemma}（复习词）",
                mcq_choices=mcq,
                etymology_or_transfer=row.spoken_counterpart or "晨间受控词表复现",
            )
        )

    k0 = known_words[0]
    k1 = known_words[1] if len(known_words) > 1 else known_words[0]
    chosen_surfaces = list(due_words[:MAX_DUE_TARGETS])

    if lang == "ja":
        if chosen_surfaces:
            mid_idx = max(1, len(chosen_surfaces) // 2)
            part_a = "、".join(chosen_surfaces[:mid_idx])
            part_b = "、".join(chosen_surfaces[mid_idx:])
            if part_b:
                raw_brief = (
                    f"今朝の{domain}市場では、{k0}の動きに伴い{part_a}への注目が高まっています。"
                    f"さらに{k1}に関する報告では、{part_b}が中期的な見通しを左右する要素として挙げられています。"
                )
            else:
                raw_brief = f"今朝の{domain}市場では、{k0}と{k1}の観点から{part_a}の動向が重要な焦点となっています。"
        else:
            raw_brief = (
                f"今朝の{domain}市場では、{k0}と{k1}の基調が落ち着いて推移しています。"
                "主要機関の最新データが通勤前の状況把握を助けます。"
            )
    elif lang == "de":
        if chosen_surfaces:
            mid_idx = max(1, len(chosen_surfaces) // 2)
            part_a = ", ".join(chosen_surfaces[:mid_idx])
            part_b = ", ".join(chosen_surfaces[mid_idx:])
            if part_b:
                raw_brief = (
                    f"In den heutigen {domain}-Berichten prägen {k0}-Signale die Debatte rund um {part_a}. "
                    f"Gleichzeitig bewerten {k1}-Analysen am Morgen {part_b} als zentrale Einflussfaktoren für die kommenden Sitzungen."
                )
            else:
                raw_brief = (
                    f"In den heutigen {domain}-Berichten beobachten {k0} und {k1} insbesondere {part_a} "
                    "vor dem Start der europäischen Sitzungen."
                )
        else:
            raw_brief = (
                f"In den heutigen {domain}-Berichten bleiben {k0} und {k1} auf einem stabilen Kurs. "
                "Klare Konjunkturdaten erleichtern den schnellen Überblick am Morgen."
            )
    else:
        topic_hint = (
            f"Across {pulses[0].domain} desks"
            if pulses
            else f"Across global {domain} desks"
        )
        if chosen_surfaces:
            if len(chosen_surfaces) >= 4:
                split_idx = len(chosen_surfaces) // 2
                part_a = ", ".join(chosen_surfaces[:split_idx])
                part_b = ", ".join(chosen_surfaces[split_idx:])
                raw_brief = (
                    f"{topic_hint}, {k0} shifts hinge on {part_a}. "
                    f"Meanwhile, {k1} briefings weigh {part_b} as clear daily data guides calm decisions."
                )
            else:
                mid = ", ".join(chosen_surfaces)
                raw_brief = (
                    f"{topic_hint}, {k0} and {k1} watch {mid} "
                    "as clear daily data guides calm decisions."
                )
        else:
            raw_brief = (
                f"{topic_hint}, {k0} and {k1} signals remain steady today. "
                "New data from central banks and technology teams helps readers track clear trends "
                "without noise during the morning commute."
            )

    brief_text = _normalize_brief_length(raw_brief, anchor_words=known_words, lang=lang)
    sents = split_into_sentences(brief_text, lang)
    if len(sents) < 2:
        closing_by_lang: dict[CoreLang, str] = {
            "en": (
                f"Key pulse to watch: {pulse_topics[0][:90]}."
                if pulse_topics
                else "That wraps the key macro and AI signals for your morning commute."
            ),
            "ja": "以上が今朝の主要ポイントです。",
            "de": "Das fasst die wichtigsten Impulse für den heutigen Morgen zusammen.",
        }
        turns = [
            _DialogueTurnDraft(
                speaker="HostA",
                text=brief_text,
                style="crisp morning anchor",
            ),
            _DialogueTurnDraft(
                speaker="HostB",
                text=closing_by_lang[lang],
                style="conversational analyst",
            ),
        ]
    else:
        turns = [
            _DialogueTurnDraft(
                speaker="HostA" if idx % 2 == 0 else "HostB",
                text=sent,
                style="crisp morning anchor" if idx % 2 == 0 else "conversational analyst",
            )
            for idx, sent in enumerate(sents)
        ]

    return _MorningDigestDraft(
        title=f"今日定制晨间微简报 ({datetime.now(timezone.utc).strftime('%Y-%m-%d')})",
        core_thesis=(
            f"融合 {len(chosen_surfaces)} 个今日到期 FSRS 半熟词与最新 {domain} 脉冲，"
            "在 96%+ 熟词受控语境中完成无痛通勤复习。"
        ),
        causal_chain=[
            f"今日到期词：{', '.join(chosen_surfaces[:5]) or '零遗忘词巩固'}",
            f"关联脉冲：{pulse_topics[0][:48] if pulse_topics else '全球政经与 AI 主线'}",
            "无点开顺畅完读即自动结算 FSRS Good",
        ],
        brief_text=brief_text,
        sentence_translations=[],
        dialogue_turns=turns,
        target_glosses=target_drafts,
    )


def _locate_digest_target(sent_text: str, surface: str, lemma: str) -> tuple[int, int] | None:
    for probe in (surface, lemma):
        p = probe.strip()
        if not p:
            continue
        match = re.search(rf"\b{re.escape(p)}\b", sent_text, re.IGNORECASE)
        if match:
            return (match.start(), match.end())
        idx = sent_text.lower().find(p.lower())
        if idx >= 0:
            return (idx, idx + len(p))
    return None


async def run_morning_digest(
    db: DatabaseStore,
    r2: R2StorageBackend,
    *,
    user_id: str = DEFAULT_USER_ID,
    llm: LLMProvider | None = None,
    tts: TTSProvider | None = None,
    settings: WorkerSettings | None = None,
    now: datetime | None = None,
) -> ArticleBundleResponse:
    """Synthesize controlled-vocab 180-250 word Morning Digest + dual-speaker radio .opus."""
    cfg = settings or get_settings()
    now_utc = normalize_utc_dt(now) or datetime.now(timezone.utc)
    due_cutoff = now_utc + timedelta(hours=12)

    profile = db.get_user_profile(user_id)
    if profile is None:
        profile = db.ensure_default_profile(UserCognitiveProfile(user_id=user_id))
    auto_archive_hours = int(profile.commute_prefs.get("auto_archive_hours", 72))

    due_entries = db.list_due_lexical_entries(
        user_id, before=due_cutoff, lang="en", limit=MAX_DUE_TARGETS * 2
    )
    # M3 Leech rehab prioritization: pull up to 3 leech words (lapses >= 4) to front of morning digest
    if due_entries:
        leeches = [r for r in due_entries if r.lapses >= 4][:3]
        leech_ids = {r.id for r in leeches}
        others = [r for r in due_entries if r.id not in leech_ids]
        due_entries = (leeches + others)[:MAX_DUE_TARGETS]
        for leech in leeches:
            try:
                db.upsert_lexical_entry(
                    leech.model_copy(update={"leech_rehab_count": leech.leech_rehab_count + 1})
                )
            except Exception:
                pass
    bundle_lang: Literal["en", "ja", "de", "tri_relay"] = "en"
    if not due_entries:
        non_en_due = db.list_due_lexical_entries(
            user_id, before=due_cutoff, limit=MAX_DUE_TARGETS
        )
        if non_en_due:
            due_entries = non_en_due
            distinct_langs = sorted({row.lang for row in non_en_due})
            bundle_lang = distinct_langs[0] if len(distinct_langs) == 1 else "tri_relay"

    active_lang: CoreLang = bundle_lang if bundle_lang in ("en", "ja", "de") else "en"
    all_entries = db.list_lexical_entries(user_id, lang=active_lang)
    tier3_entries = [row for row in all_entries if row.scaffold_tier == 3]
    if not due_entries:
        tier3_lemmas = {
            row.lemma.strip().lower()
            for row in tier3_entries
            if row.lemma and row.lemma.strip()
        }
        fallback_pool = [
            ("entrench", "使根深蒂固"),
            ("liquidity", "流动性"),
            ("volatility", "波动率"),
        ]
        selected_fallback = [
            (lemma, gloss)
            for lemma, gloss in fallback_pool
            if lemma.lower() not in tier3_lemmas
        ][:2]
        if not selected_fallback:
            selected_fallback = [("tightening", "政策收紧")]
        due_entries = [
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=user_id,
                lang="en",
                lemma=lemma,
                surface_forms=[lemma],
                pos_or_kind="vocab",
                zh_core_gloss=gloss,
                scaffold_tier=1,
                fsrs_state=2,
                fsrs_stability=4.5,
                fsrs_difficulty=5.0,
                next_review_at=now_utc,
            )
            for lemma, gloss in selected_fallback
        ]

    pulses = db.list_articles(user_id, funnel_stage="L1_PULSE", limit=8)
    if not pulses:
        pulses = db.list_articles(user_id, funnel_stage="L2_BUNDLE", limit=5)
    primary_domain: Domain = pulses[0].domain if pulses else "finance"
    lang_display = _LANG_DISPLAY_NAMES[active_lang]

    draft: _MorningDigestDraft | None = None
    if llm is not None and llm.is_available():
        due_desc = ", ".join(f"{e.lemma} ({e.zh_core_gloss})" for e in due_entries) or "none"
        known_desc = ", ".join(e.lemma for e in tier3_entries[:25]) or f"common {lang_display}"
        pulse_desc = " | ".join(p.title for p in pulses[:4]) or "Global macro & AI trends"
        prompt = (
            f"Write a controlled-vocabulary {lang_display} Morning Digest micro-brief strictly "
            f"{DIGEST_MIN_WORDS} to {DIGEST_MAX_WORDS} words long.\n"
            f"Language: {lang_display} ({active_lang})\n"
            f"Due semi-known targets to weave in naturally (10-15 max): {due_desc}\n"
            f"Known Tier 3 words (~96% base): {known_desc}\n"
            f"Latest L1 pulse topics: {pulse_desc}\n"
            "Provide `sentence_translations`: accurate, natural Chinese translations aligned 1-to-1 "
            "with every sentence in `brief_text`.\n"
            f"Also provide alternating HostA / HostB `dialogue_turns` in {lang_display} covering the brief."
        )
        try:
            candidate = await llm.generate_structured(
                prompt,
                _MorningDigestDraft,
                system_instruction=(
                    f"Return valid JSON matching _MorningDigestDraft in {lang_display} with "
                    f"brief_text {DIGEST_MIN_WORDS}..{DIGEST_MAX_WORDS} words and authentic Chinese "
                    "sentence_translations for every sentence."
                ),
            )
            if candidate.brief_text.strip():
                cand_words = count_digest_words(candidate.brief_text.strip(), active_lang)
                if DIGEST_MIN_WORDS <= cand_words <= DIGEST_MAX_WORDS:
                    draft = candidate
                else:
                    candidate.brief_text = _normalize_brief_length(
                        candidate.brief_text,
                        anchor_words=[e.lemma for e in tier3_entries[:4]],
                        lang=active_lang,
                    )
                    draft = candidate
        except Exception:
            draft = None

    if draft is None:
        draft = _build_offline_digest_draft(
            due_entries=due_entries,
            tier3_entries=tier3_entries,
            pulses=pulses,
            domain=primary_domain,
            lang=active_lang,
        )

    # Guarantee strict 180..250 word invariant
    brief_text = _normalize_brief_length(
        draft.brief_text,
        anchor_words=[e.lemma for e in tier3_entries[:4]],
        lang=active_lang,
    )
    sentences_text = split_into_sentences(brief_text, active_lang)

    # Resolve real Chinese translations from LLM draft (or optional batch LLM translation pass);
    # in offline mode NEVER emit fake "【晨间受控复习】..." pseudo-translations.
    sentence_translations_zh: list[str] = [
        (t or "").strip() for t in (draft.sentence_translations or [])
    ]
    if (
        llm is not None
        and llm.is_available()
        and sentences_text
        and sum(1 for t in sentence_translations_zh[: len(sentences_text)] if t)
        < len(sentences_text)
    ):
        try:
            numbered = "\n".join(
                f"{idx + 1}. {s}" for idx, s in enumerate(sentences_text)
            )
            tr_res = await llm.generate_structured(
                (
                    f"Translate each {lang_display} sentence below into natural, accurate Chinese.\n"
                    f"Return `translations` as an array of exactly {len(sentences_text)} Chinese strings.\n\n"
                    f"{numbered}"
                ),
                _DigestSentenceTranslations,
                system_instruction="Return valid JSON matching _DigestSentenceTranslations with natural Chinese translations.",
            )
            if tr_res.translations:
                merged_tr: list[str] = []
                for idx in range(len(sentences_text)):
                    existing_t = (
                        sentence_translations_zh[idx]
                        if idx < len(sentence_translations_zh)
                        else ""
                    )
                    fetched_t = (
                        (tr_res.translations[idx] or "").strip()
                        if idx < len(tr_res.translations)
                        else ""
                    )
                    merged_tr.append(existing_t or fetched_t)
                sentence_translations_zh = merged_tr
        except Exception:
            pass

    # Map due entries by lowercase lemma/surface
    due_by_key: dict[str, LexicalLedgerRow] = {}
    for row in due_entries:
        clean_row_lemma = (row.lemma or "").strip()
        if not clean_row_lemma:
            continue
        due_by_key[clean_row_lemma.lower()] = row
        for sf in row.surface_forms:
            clean_sf = (sf or "").strip()
            if clean_sf:
                due_by_key[clean_sf.lower()] = row
    draft_gloss_by_key = {
        g.lemma.strip().lower(): g
        for g in draft.target_glosses
        if g.lemma and g.lemma.strip()
    }

    # Build StudySentences with Tier 1 / Tier 2 targets embedded
    study_sentences: list[StudySentence] = []
    used_lemmas: set[str] = set()
    for s_idx, raw_sent in enumerate(sentences_text):
        sid = f"p1_s{s_idx + 1}"
        occupied: list[tuple[int, int]] = []
        targets: list[StudyTarget] = []

        for row in due_entries:
            clean_lemma = (row.lemma or "").strip()
            if not clean_lemma:
                continue
            key = clean_lemma.lower()
            if key in used_lemmas:
                continue
            surface = (row.surface_forms[0] if row.surface_forms else clean_lemma).strip() or clean_lemma
            span = _locate_digest_target(raw_sent, surface, clean_lemma)
            if span is None:
                continue
            start, end = span
            if any(not (end <= s0 or start >= e0) for s0, e0 in occupied):
                continue
            occupied.append((start, end))
            used_lemmas.add(key)

            # SPEC.md §6.3: targets appear as Tier 1 / Tier 2
            tier: ScaffoldTier = 2 if row.scaffold_tier == 2 else 1
            gloss_draft = draft_gloss_by_key.get(key)
            draft_inline = (gloss_draft.inline_gloss or "").strip() if gloss_draft else ""
            inline_gloss = (
                draft_inline
                or (row.zh_core_gloss or "").strip()
                or f"{clean_lemma}（晨间复习）"
            )
            if tier == 1:
                cleaned_mcq = [
                    c.strip()
                    for c in (gloss_draft.mcq_choices if gloss_draft else [])
                    if c and c.strip()
                ]
                if len(cleaned_mcq) >= 2:
                    mcq = cleaned_mcq[:2]
                else:
                    mcq = [inline_gloss, "与语境语义相反的干扰项"]
            else:
                mcq = []

            targets.append(
                StudyTarget(
                    lemma=clean_lemma,
                    charRange=(start, end),
                    scaffoldTier=tier,
                    inlineGloss=inline_gloss,
                    mcqChoices=mcq,
                    etymologyOrTransfer=(
                        gloss_draft.etymology_or_transfer
                        if gloss_draft
                        else row.spoken_counterpart
                    ),
                    falseFriendNote=row.false_friend_note,
                )
            )

        targets.sort(key=lambda t: t.charRange[0])
        zh_tr = (
            sentence_translations_zh[s_idx]
            if s_idx < len(sentence_translations_zh)
            else ""
        )
        tr_status: TranslationStatus = "ready" if zh_tr else "pending"
        study_sentences.append(
            StudySentence(
                sid=sid,
                audioStartSec=0.0,
                audioEndSec=0.0,
                rawText=raw_sent,
                zhTranslation=zh_tr,
                translationStatus=tr_status,
                xray=build_deterministic_xray(raw_sent),
                targets=targets,
                jaDeMorphology=None,
            )
        )

    # Dual-speaker HostA / HostB dialogue synthesis (critical for M2 _resolve_edge_voice)
    dialogue_turns = [
        _DialogueTurnDraft(
            speaker=turn.speaker,
            text=turn.text.strip(),
            style=turn.style,
        )
        for turn in draft.dialogue_turns
        if turn.text and turn.text.strip()
    ]
    if not dialogue_turns:
        dialogue_turns = [
            _DialogueTurnDraft(
                speaker="HostA" if idx % 2 == 0 else "HostB",
                text=sent.rawText.strip(),
                style="morning anchor" if idx % 2 == 0 else "analyst",
            )
            for idx, sent in enumerate(study_sentences)
            if sent.rawText and sent.rawText.strip()
        ]
    if len(dialogue_turns) == 1 or len({t.speaker for t in dialogue_turns}) < 2:
        existing_spk = dialogue_turns[0].speaker if dialogue_turns else "HostA"
        other_spk: Literal["HostA", "HostB"] = "HostB" if existing_spk == "HostA" else "HostA"
        existing_texts = {t.text for t in dialogue_turns}
        default_closing: dict[CoreLang, str] = {
            "en": "That wraps the key signals for your morning commute.",
            "ja": "以上が今朝の通勤向け要点まとめです。",
            "de": "Das fasst die wichtigsten Signale für Ihren Arbeitsweg zusammen.",
        }
        extra_text = next(
            (
                sent.rawText.strip()
                for sent in study_sentences
                if sent.rawText and sent.rawText.strip() and sent.rawText.strip() not in existing_texts
            ),
            default_closing[active_lang],
        )
        dialogue_turns.append(
            _DialogueTurnDraft(
                speaker=other_spk,
                text=extra_text,
                style="morning anchor" if other_spk == "HostA" else "analyst",
            )
        )

    tts_inputs = [
        TTSSegmentInput(
            segment_id=study_sentences[idx].sid if idx < len(study_sentences) else f"turn_{idx + 1}",
            text=turn.text,
            speaker=turn.speaker,
            style=turn.style,
            lang=active_lang,
        )
        for idx, turn in enumerate(dialogue_turns)
    ]
    tts_engine = tts or TTSProvider(
        settings=cfg,
        backend="offline" if cfg.is_offline_mode else "auto",
    )
    tts_res = await tts_engine.synthesize_dialogue(
        tts_inputs,
        speaker_voices=_DIGEST_SPEAKER_VOICES[active_lang],
    )

    # Map dialogue segment timings back onto StudySentences sequentially
    if tts_res.segments:
        total_dur = max(tts_res.duration_sec, tts_res.segments[-1].audio_end_sec)
    else:
        total_dur = tts_res.duration_sec

    updated_sentences: list[StudySentence] = []
    n_sents = max(1, len(study_sentences))
    for idx, sent in enumerate(study_sentences):
        if idx < len(tts_res.segments):
            seg_t = tts_res.segments[idx]
            s_start = seg_t.audio_start_sec
            s_end = max(s_start, seg_t.audio_end_sec)
        else:
            s_start = round(total_dur * (idx / n_sents), 4)
            s_end = round(total_dur * ((idx + 1) / n_sents), 4)
        updated_sentences.append(
            sent.model_copy(
                update={
                    "audioStartSec": round(s_start, 4),
                    "audioEndSec": round(max(s_start, s_end), 4),
                }
            )
        )

    p_start = updated_sentences[0].audioStartSec if updated_sentences else 0.0
    p_end = updated_sentences[-1].audioEndSec if updated_sentences else total_dur

    article_id = str(uuid.uuid4())
    day_str = now_utc.strftime("%Y-%m-%d")
    radio_key = build_morning_radio_key(user_id, date_str=day_str)
    bundle_key = build_bundle_json_key(user_id, article_id, date_str=day_str)

    resolved_title = (draft.title or "").strip() or "Morning Commute Digest"
    resolved_thesis = (draft.core_thesis or "").strip() or resolved_title
    resolved_chain = [
        c.strip() for c in (draft.causal_chain or []) if c and c.strip()
    ] or [resolved_thesis]

    bundle = StudyBundle(
        bundleVersion="1.0",
        articleId=article_id,
        lang=bundle_lang,
        renderMode="PULSE_CARD",
        domain=primary_domain,
        title=resolved_title,
        sourceMeta=SourceMeta(
            publisher="Morning Commute Radio",
            publishedAt=now_utc,
            originalUrl=None,
            hasLocalPdf=False,
        ),
        executivePulse=ExecutivePulse(
            coreThesis=resolved_thesis,
            causalChain=resolved_chain,
            knownConceptsFolded=[],
        ),
        audioTrack=AudioTrack(
            r2Key=radio_key,
            durationSec=round(max(0.0, total_dur), 4),
        ),
        paragraphs=[
            StudyParagraph(
                pid="p1",
                isFoldedL1Concept=False,
                foldedSummaryZh=None,
                audioStartSec=round(p_start, 4),
                audioEndSec=round(max(p_start, p_end), 4),
                sentences=updated_sentences,
                inlineAssets=[],
            )
        ],
        triLingualRelayAttach=None,
    )
    validated_bundle = StudyBundle.model_validate(
        bundle.model_dump(mode="json", by_alias=True)
    )

    r2.put_bytes(radio_key, tts_res.opus_bytes, content_type="audio/ogg")
    bundle_dict = validated_bundle.model_dump(mode="json", by_alias=True)
    r2.put_json(bundle_key, bundle_dict)
    try:
        import json as _json_mod

        mirror = StorageSyncMirror(settings=cfg)
        await mirror.mirror_article_active_cache(
            user_id=user_id,
            article_id=article_id,
            bundle_json_bytes=_json_mod.dumps(bundle_dict, ensure_ascii=False).encode("utf-8"),
            narration_opus_bytes=tts_res.opus_bytes,
        )
    except Exception:
        pass

    article_row = db.upsert_article(
        StudyArticleRow(
            id=article_id,
            user_id=user_id,
            funnel_stage="MORNING_DIGEST",
            ingest_origin="auto_feed",
            lang=bundle_lang,
            domain=primary_domain,
            title=validated_bundle.title,
            original_url=None,
            r2_bundle_key=bundle_key,
            r2_audio_key=radio_key,
            audio_duration_sec=validated_bundle.audioTrack.durationSec if validated_bundle.audioTrack else 0.0,
            is_pinned=False,
            read_status="unread",
            published_at=now_utc,
            expires_at=now_utc + timedelta(hours=auto_archive_hours),
            created_at=now_utc,
        )
    )
    return ArticleBundleResponse(article=article_row, bundle=validated_bundle)


__all__ = [
    "DIGEST_MAX_CHARS",
    "DIGEST_MAX_WORDS",
    "DIGEST_MIN_CHARS",
    "DIGEST_MIN_WORDS",
    "MAX_DUE_TARGETS",
    "count_digest_words",
    "run_morning_digest",
]
