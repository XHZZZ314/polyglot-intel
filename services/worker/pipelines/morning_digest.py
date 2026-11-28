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
)

DIGEST_MIN_CHARS = 220
DIGEST_MAX_CHARS = 280
MAX_DUE_TARGETS = 15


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


class _MorningDigestDraft(BaseModel):
    title: str = Field(min_length=1)
    core_thesis: str = Field(min_length=1)
    causal_chain: list[str] = Field(default_factory=list)
    brief_text: str = Field(min_length=1)
    dialogue_turns: list[_DialogueTurnDraft] = Field(default_factory=list)
    target_glosses: list[_DigestTargetDraft] = Field(default_factory=list)


def _normalize_brief_length(text: str, *, anchor_words: Sequence[str]) -> str:
    """Guarantee 220 <= len(text) <= 280 cleanly at word/sentence boundaries."""
    cleaned = re.sub(r"\s+", " ", text).strip()
    if DIGEST_MIN_CHARS <= len(cleaned) <= DIGEST_MAX_CHARS:
        return cleaned

    if len(cleaned) > DIGEST_MAX_CHARS:
        # Try keeping whole sentences up to 280 chars
        sents = split_into_sentences(cleaned, "en")
        kept = ""
        for sent in sents:
            cand = f"{kept} {sent}".strip() if kept else sent
            if len(cand) <= DIGEST_MAX_CHARS:
                kept = cand
            else:
                break
        if len(kept) >= DIGEST_MIN_CHARS:
            return kept
        cut = cleaned[: DIGEST_MAX_CHARS - 1]
        space_idx = cut.rfind(" ")
        if space_idx >= DIGEST_MIN_CHARS - 10:
            cut = cut[:space_idx]
        cleaned = cut.rstrip(" ,;:.") + "."
        if DIGEST_MIN_CHARS <= len(cleaned) <= DIGEST_MAX_CHARS:
            return cleaned

    # Pad cleanly up to >= 220 chars using known controlled-vocab clauses
    known_phrase = ", ".join(anchor_words[:4]) if anchor_words else "policy rates and liquidity"
    fillers = [
        f" Markets track {known_phrase} closely across key sessions.",
        " Investors compare bond yields, funding costs, and growth data before making new bets.",
        " Calm review keeps every signal clear for your morning commute.",
    ]
    for filler in fillers:
        if len(cleaned) >= DIGEST_MIN_CHARS:
            break
        remaining = DIGEST_MAX_CHARS - len(cleaned)
        if len(filler) <= remaining:
            cleaned = (cleaned + filler).strip()
        else:
            snippet = filler[: max(0, remaining - 1)]
            space_idx = snippet.rfind(" ")
            if space_idx > 12:
                snippet = snippet[:space_idx]
            cleaned = (cleaned + snippet.rstrip(" ,;:") + ".").strip()
            break

    while len(cleaned) < DIGEST_MIN_CHARS:
        extra = " Steady data guides the morning outlook."
        need = DIGEST_MIN_CHARS - len(cleaned)
        if len(cleaned) + len(extra) <= DIGEST_MAX_CHARS:
            cleaned = cleaned + extra
        else:
            pad_len = min(need + 8, DIGEST_MAX_CHARS - len(cleaned))
            cleaned = (cleaned + " " + "clear signals guide the day."[: max(1, pad_len - 1)]).strip()
            if len(cleaned) < DIGEST_MIN_CHARS:
                cleaned = cleaned.ljust(DIGEST_MIN_CHARS, ".")
            break

    if len(cleaned) > DIGEST_MAX_CHARS:
        cleaned = cleaned[: DIGEST_MAX_CHARS - 1].rstrip() + "."
    return cleaned


def _build_offline_digest_draft(
    *,
    due_entries: Sequence[LexicalLedgerRow],
    tier3_entries: Sequence[LexicalLedgerRow],
    pulses: Sequence[StudyArticleRow],
    domain: Domain,
) -> _MorningDigestDraft:
    known_words = [row.lemma for row in tier3_entries[:6]] or [
        "market",
        "policy",
        "growth",
        "rates",
    ]
    pulse_topics = [p.title for p in pulses[:2]]
    topic_hint = (
        f"Across {pulses[0].domain} desks"
        if pulses
        else f"Across global {domain} desks"
    )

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

    # Pack as many due targets as comfortably fit within 220..280 characters
    k0 = known_words[0] if known_words else "market"
    k1 = known_words[1] if len(known_words) > 1 else "policy"
    base_prefix = f"{topic_hint}, {k0} and {k1} watch "
    base_suffix = " as clear daily data guides calm decisions."

    chosen_surfaces: list[str] = []
    for word in due_words:
        candidate_list = chosen_surfaces + [word]
        mid = ", ".join(candidate_list)
        if len(base_prefix) + len(mid) + len(base_suffix) <= DIGEST_MAX_CHARS - 20:
            chosen_surfaces = candidate_list
        else:
            break

    if chosen_surfaces:
        if len(chosen_surfaces) >= 4:
            split_idx = len(chosen_surfaces) // 2
            part_a = ", ".join(chosen_surfaces[:split_idx])
            part_b = ", ".join(chosen_surfaces[split_idx:])
            raw_brief = (
                f"{topic_hint}, {k0} shifts hinge on {part_a}. "
                f"Meanwhile, {k1} briefings weigh {part_b}{base_suffix}"
            )
        else:
            mid = ", ".join(chosen_surfaces)
            raw_brief = f"{base_prefix}{mid}{base_suffix}"
    else:
        raw_brief = (
            f"{topic_hint}, {k0} and {k1} signals remain steady today. "
            "New data from central banks and technology teams helps readers track clear trends "
            "without noise during the morning commute."
        )

    brief_text = _normalize_brief_length(raw_brief, anchor_words=known_words)
    sents = split_into_sentences(brief_text, "en")
    if len(sents) < 2:
        # Ensure clean multi-turn dialogue splits
        turns = [
            _DialogueTurnDraft(
                speaker="HostA",
                text=brief_text,
                style="crisp morning anchor",
            ),
            _DialogueTurnDraft(
                speaker="HostB",
                text=(
                    f"Key pulse to watch: {pulse_topics[0][:90]}."
                    if pulse_topics
                    else "That wraps the key macro and AI signals for your morning commute."
                ),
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
    """Synthesize controlled-vocab 220-280 char Morning Digest + dual-speaker radio .opus."""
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

    all_entries = db.list_lexical_entries(user_id, lang="en")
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

    draft: _MorningDigestDraft | None = None
    if llm is not None and llm.is_available():
        due_desc = ", ".join(f"{e.lemma} ({e.zh_core_gloss})" for e in due_entries) or "none"
        known_desc = ", ".join(e.lemma for e in tier3_entries[:25]) or "common English"
        pulse_desc = " | ".join(p.title for p in pulses[:4]) or "Global macro & AI trends"
        prompt = (
            "Write a controlled-vocabulary English Morning Digest micro-brief strictly 220 to 280 characters long.\n"
            f"Due semi-known targets to weave in naturally (10-15 max): {due_desc}\n"
            f"Known Tier 3 words (~96% base): {known_desc}\n"
            f"Latest L1 pulse topics: {pulse_desc}\n"
            "Also provide alternating HostA / HostB dialogue_turns covering the brief."
        )
        try:
            candidate = await llm.generate_structured(
                prompt,
                _MorningDigestDraft,
                system_instruction="Return valid JSON matching _MorningDigestDraft with brief_text 220..280 chars.",
            )
            if DIGEST_MIN_CHARS <= len(candidate.brief_text.strip()) <= DIGEST_MAX_CHARS:
                draft = candidate
            else:
                # Normalize length if slightly off, or fall back if empty
                if candidate.brief_text.strip():
                    candidate.brief_text = _normalize_brief_length(
                        candidate.brief_text,
                        anchor_words=[e.lemma for e in tier3_entries[:4]],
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
        )

    # Guarantee strict 220..280 char invariant
    brief_text = _normalize_brief_length(
        draft.brief_text, anchor_words=[e.lemma for e in tier3_entries[:4]]
    )
    sentences_text = split_into_sentences(brief_text, "en")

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
        study_sentences.append(
            StudySentence(
                sid=sid,
                audioStartSec=0.0,
                audioEndSec=0.0,
                rawText=raw_sent,
                zhTranslation=f"【晨间受控复习】{raw_sent}",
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
        extra_text = next(
            (
                sent.rawText.strip()
                for sent in study_sentences
                if sent.rawText and sent.rawText.strip() and sent.rawText.strip() not in existing_texts
            ),
            "That wraps the key signals for your morning commute.",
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
            lang="en",
        )
        for idx, turn in enumerate(dialogue_turns)
    ]
    tts_engine = tts or TTSProvider(
        settings=cfg,
        backend="offline" if cfg.is_offline_mode else "auto",
    )
    tts_res = await tts_engine.synthesize_dialogue(
        tts_inputs,
        speaker_voices={"HostA": "Kore", "HostB": "Puck"},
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
    "DIGEST_MIN_CHARS",
    "MAX_DUE_TARGETS",
    "run_morning_digest",
]
