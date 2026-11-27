"""TranscribeProvider backed by gemini-3.5-transcribe with 30-min chunking and WordInfo alignment (F08)."""

from __future__ import annotations

import math
from pathlib import Path
import re
import subprocess
import tempfile
from typing import Any, Callable, Literal

from pydantic import BaseModel, Field

from config import WorkerSettings, get_settings
from providers._genai_helpers import (
    build_genai_client,
    resolve_gemini_api_key,
)
from providers.tts_provider import check_ffmpeg_available, probe_audio_duration

MAX_TIMESTAMP_CHUNK_SEC = 1800.0  # 30 min Gemini 3.5 Transcribe timestamped chunk limit
MAX_CUSTOM_VOCAB_TERMS = 1000

_SENTENCE_END_RE = re.compile(r"[.!?。！？]+$")
_TOKEN_NORM_RE = re.compile(r"[^\w\u3040-\u30ff\u4e00-\u9fff]+", re.UNICODE)


class WordTiming(BaseModel):
    text: str
    start_sec: float = Field(ge=0.0)
    end_sec: float = Field(ge=0.0)
    speaker: str | None = None
    start_index: int | None = None
    end_index: int | None = None


class AlignedSegment(BaseModel):
    segment_id: str | None = None
    text: str
    speaker: str | None = None
    start_sec: float = Field(ge=0.0)
    end_sec: float = Field(ge=0.0)
    words: list[WordTiming] = Field(default_factory=list)


class TranscriptionResult(BaseModel):
    text: str
    words: list[WordTiming] = Field(default_factory=list)
    segments: list[AlignedSegment] = Field(default_factory=list)
    duration_sec: float = Field(default=0.0, ge=0.0)
    chunks_processed: int = Field(default=1, ge=1)
    request_config: dict[str, Any] = Field(default_factory=dict)


def parse_google_duration(value: str | float | int | None) -> float:
    """Parse Google duration strings like '1.250s' into float seconds."""
    if value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return max(0.0, float(value))
    raw = value.strip()
    if not raw:
        return 0.0
    if raw.endswith("s"):
        raw = raw[:-1]
    return max(0.0, float(raw))


def validate_transcription_options(
    mode: Literal["smart", "verbatim"],
    *,
    diarization: bool,
    word_timestamps: bool,
    custom_vocabulary: list[str] | None,
    chunk_max_sec: float | None = None,
) -> None:
    """Enforce Gemini 3.5 Transcribe API incompatibilities before network call."""
    if mode == "smart" and (diarization or word_timestamps):
        raise ValueError(
            "mode='smart' cannot be combined with diarization or word_timestamps."
        )
    if custom_vocabulary and (diarization or word_timestamps):
        raise ValueError(
            "custom_vocabulary cannot be combined with diarization or word_timestamps."
        )
    if custom_vocabulary is not None and len(custom_vocabulary) > MAX_CUSTOM_VOCAB_TERMS:
        raise ValueError(
            f"custom_vocabulary supports at most {MAX_CUSTOM_VOCAB_TERMS} terms, got {len(custom_vocabulary)}."
        )
    if chunk_max_sec is not None:
        val = float(chunk_max_sec)
        if val <= 0:
            raise ValueError(f"chunk_max_sec must be > 0, got {chunk_max_sec}.")
        if (diarization or word_timestamps) and val > MAX_TIMESTAMP_CHUNK_SEC:
            raise ValueError(
                f"chunk_max_sec cannot exceed {MAX_TIMESTAMP_CHUNK_SEC}s when diarization or word_timestamps is enabled."
            )


def _attr_or_key(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def extract_word_timings(
    interaction: Any, time_offset_sec: float = 0.0
) -> list[WordTiming]:
    """Extract WordInfo annotations from Interaction.steps[].content[].annotations."""
    timings: list[WordTiming] = []
    steps = _attr_or_key(interaction, "steps", []) or []
    for step in steps:
        step_type = _attr_or_key(step, "type")
        if step_type and step_type != "model_output":
            continue
        contents = _attr_or_key(step, "content", []) or []
        for item in contents:
            if _attr_or_key(item, "type") not in (None, "text"):
                continue
            annotations = _attr_or_key(item, "annotations", []) or []
            for ann in annotations:
                if _attr_or_key(ann, "type") != "word_info":
                    continue
                text = str(_attr_or_key(ann, "text", "") or "")
                start_sec = round(
                    parse_google_duration(_attr_or_key(ann, "start_offset"))
                    + time_offset_sec,
                    4,
                )
                end_sec = round(
                    parse_google_duration(_attr_or_key(ann, "end_offset"))
                    + time_offset_sec,
                    4,
                )
                if end_sec < start_sec:
                    end_sec = start_sec
                timings.append(
                    WordTiming(
                        text=text,
                        start_sec=start_sec,
                        end_sec=end_sec,
                        speaker=_attr_or_key(ann, "speaker"),
                        start_index=_attr_or_key(ann, "start_index"),
                        end_index=_attr_or_key(ann, "end_index"),
                    )
                )
    return timings


def _norm_token(text: str) -> str:
    return _TOKEN_NORM_RE.sub("", text).lower()


def align_words_to_sentences(
    words: list[WordTiming],
    sentences: list[str] | None = None,
) -> list[AlignedSegment]:
    """Group WordTiming items into sentence/speaker AlignedSegments."""
    if not words:
        return []

    if sentences:
        aligned: list[AlignedSegment] = []
        cursor = 0
        total_words = len(words)
        for idx, sent in enumerate(sentences):
            tokens = [t for t in (_norm_token(w) for w in sent.split()) if t]
            if not tokens or cursor >= total_words:
                fallback_t = words[min(cursor, total_words - 1)].end_sec
                aligned.append(
                    AlignedSegment(
                        segment_id=f"s{idx + 1}",
                        text=sent,
                        speaker=words[min(cursor, total_words - 1)].speaker,
                        start_sec=fallback_t,
                        end_sec=fallback_t,
                        words=[],
                    )
                )
                continue

            matched_words: list[WordTiming] = []
            target_idx = 0
            remaining = tokens[0]
            scan = cursor
            while scan < total_words and target_idx < len(tokens):
                w_norm = _norm_token(words[scan].text)
                if not w_norm:
                    matched_words.append(words[scan])
                    scan += 1
                    continue

                if remaining.startswith(w_norm):
                    matched_words.append(words[scan])
                    scan += 1
                    remaining = remaining[len(w_norm) :]
                    if not remaining:
                        target_idx += 1
                        remaining = (
                            tokens[target_idx] if target_idx < len(tokens) else ""
                        )
                elif w_norm.startswith(remaining):
                    # WordTiming spans across the boundary of the current target token
                    matched_words.append(words[scan])
                    w_rest = w_norm[len(remaining) :]
                    target_idx += 1
                    while target_idx < len(tokens) and w_rest:
                        next_tok = tokens[target_idx]
                        if w_rest.startswith(next_tok):
                            w_rest = w_rest[len(next_tok) :]
                            target_idx += 1
                        elif next_tok.startswith(w_rest):
                            remaining = next_tok[len(w_rest) :]
                            w_rest = ""
                            break
                        else:
                            remaining = next_tok
                            break
                    else:
                        remaining = (
                            tokens[target_idx] if target_idx < len(tokens) else ""
                        )
                    scan += 1
                else:
                    if target_idx + 1 < len(tokens) and (
                        tokens[target_idx + 1].startswith(w_norm)
                        or w_norm.startswith(tokens[target_idx + 1])
                    ):
                        target_idx += 1
                        remaining = tokens[target_idx]
                        continue

                    # Look ahead slightly in case of minor transcription insertion/mismatch
                    lookahead = next(
                        (
                            k
                            for k in range(scan + 1, min(total_words, scan + 4))
                            if (
                                (wk := _norm_token(words[k].text))
                                and (remaining.startswith(wk) or wk.startswith(remaining))
                            )
                        ),
                        None,
                    )
                    if lookahead is not None:
                        matched_words.extend(words[scan:lookahead])
                        scan = lookahead
                        continue

                    # Unspaced CJK paraphrase/mismatch recovery: resync on next morpheme in remaining
                    cjk_resync: tuple[int, int] | None = None
                    for k in range(scan + 1, min(total_words, scan + 3)):
                        wk = _norm_token(words[k].text)
                        if not wk:
                            continue
                        pos = remaining.find(wk, 1)
                        if 1 <= pos <= 12:
                            cjk_resync = (k, pos)
                            break
                    if cjk_resync is not None:
                        next_scan, pos = cjk_resync
                        matched_words.extend(words[scan:next_scan])
                        scan = next_scan
                        remaining = remaining[pos:]
                        continue

                    matched_words.append(words[scan])
                    scan += 1
                    target_idx += 1
                    remaining = tokens[target_idx] if target_idx < len(tokens) else ""
            cursor = scan
            if not matched_words:
                fallback_t = words[min(cursor, total_words - 1)].end_sec
                aligned.append(
                    AlignedSegment(
                        segment_id=f"s{idx + 1}",
                        text=sent,
                        speaker=words[min(cursor, total_words - 1)].speaker,
                        start_sec=fallback_t,
                        end_sec=fallback_t,
                        words=[],
                    )
                )
                continue
            start_sec = matched_words[0].start_sec
            end_sec = matched_words[-1].end_sec
            speaker = next((w.speaker for w in matched_words if w.speaker), None)
            aligned.append(
                AlignedSegment(
                    segment_id=f"s{idx + 1}",
                    text=sent,
                    speaker=speaker,
                    start_sec=start_sec,
                    end_sec=end_sec,
                    words=matched_words,
                )
            )
        return aligned

    # Group naturally by speaker change or sentence-ending punctuation
    segments: list[AlignedSegment] = []
    bucket: list[WordTiming] = []
    for word in words:
        if bucket and word.speaker and bucket[-1].speaker and word.speaker != bucket[-1].speaker:
            segments.append(
                AlignedSegment(
                    segment_id=f"seg_{len(segments) + 1}",
                    text=" ".join(w.text for w in bucket).strip(),
                    speaker=bucket[0].speaker,
                    start_sec=bucket[0].start_sec,
                    end_sec=bucket[-1].end_sec,
                    words=list(bucket),
                )
            )
            bucket.clear()
        bucket.append(word)
        if _SENTENCE_END_RE.search(word.text.strip()):
            segments.append(
                AlignedSegment(
                    segment_id=f"seg_{len(segments) + 1}",
                    text=" ".join(w.text for w in bucket).strip(),
                    speaker=bucket[0].speaker,
                    start_sec=bucket[0].start_sec,
                    end_sec=bucket[-1].end_sec,
                    words=list(bucket),
                )
            )
            bucket.clear()
    if bucket:
        segments.append(
            AlignedSegment(
                segment_id=f"seg_{len(segments) + 1}",
                text=" ".join(w.text for w in bucket).strip(),
                speaker=bucket[0].speaker,
                start_sec=bucket[0].start_sec,
                end_sec=bucket[-1].end_sec,
                words=list(bucket),
            )
        )
    return segments


class TranscribeProvider:
    """Audio transcription & podcast alignment via gemini-3.5-transcribe (with offline stub)."""

    def __init__(
        self,
        *,
        settings: WorkerSettings | None = None,
        api_key: str | None = None,
        model: str | None = None,
        offline_stub: Callable[..., TranscriptionResult] | None = None,
        genai_client: Any | None = None,
        max_chunk_sec: float = MAX_TIMESTAMP_CHUNK_SEC,
    ) -> None:
        self._settings = settings or get_settings()
        if api_key is not None and not api_key.strip() and genai_client is None:
            raise ValueError("api_key must not be empty when explicitly provided.")
        self._explicit_api_key = api_key
        self.model = model or self._settings.gemini_transcribe_model
        self._offline_stub = offline_stub
        self._genai_client = genai_client
        chunk_val = float(max_chunk_sec)
        if chunk_val <= 0:
            raise ValueError(f"max_chunk_sec must be > 0, got {max_chunk_sec}.")
        self.max_chunk_sec = chunk_val

    def is_available(self) -> bool:
        return bool(
            self._genai_client is not None
            or resolve_gemini_api_key(self._explicit_api_key, self._settings)
        )

    def _get_client(self) -> Any:
        if self._genai_client is not None:
            return self._genai_client
        return build_genai_client(
            self._explicit_api_key,
            api_version="v1beta",
            settings=self._settings,
        )

    def _scratch_base_dir(self) -> Path:
        base = self._settings.resolved_local_data_dir / "tmp"
        base.mkdir(parents=True, exist_ok=True)
        return base

    def _split_audio_chunks(
        self, audio_path: Path, total_duration: float, work_dir: Path
    ) -> list[tuple[Path, float]]:
        if total_duration <= self.max_chunk_sec:
            return [(audio_path, 0.0)]
        ffmpeg_bin, _ = check_ffmpeg_available()
        num_chunks = max(1, int(math.ceil(total_duration / self.max_chunk_sec)))
        chunks: list[tuple[Path, float]] = []
        ext = audio_path.suffix or ".opus"
        for idx in range(num_chunks):
            offset = round(idx * self.max_chunk_sec, 4)
            length = min(self.max_chunk_sec, max(0.1, total_duration - offset))
            chunk_path = work_dir / f"chunk_{idx:03d}{ext}"
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-i",
                    str(audio_path),
                    "-ss",
                    str(offset),
                    "-t",
                    str(length),
                    "-c",
                    "copy",
                    str(chunk_path),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode != 0:
                chunk_path = work_dir / f"chunk_{idx:03d}.opus"
                subprocess.run(
                    [
                        ffmpeg_bin,
                        "-y",
                        "-i",
                        str(audio_path),
                        "-ss",
                        str(offset),
                        "-t",
                        str(length),
                        "-c:a",
                        "libopus",
                        "-b:a",
                        "28k",
                        str(chunk_path),
                    ],
                    capture_output=True,
                    text=True,
                    check=True,
                )
            chunks.append((chunk_path, offset))
        return chunks

    @staticmethod
    def _offline_result(
        audio_path: Path,
        *,
        mode: Literal["smart", "verbatim"],
        duration_sec: float,
        sentences: list[str] | None = None,
        diarization: bool = True,
        word_timestamps: bool = True,
        max_chunk_sec: float = MAX_TIMESTAMP_CHUNK_SEC,
        request_config: dict[str, Any] | None = None,
    ) -> TranscriptionResult:
        req_cfg = dict(request_config or {})
        if mode == "smart":
            return TranscriptionResult(
                text=f"[Offline memo transcript for {audio_path.name}]",
                duration_sec=round(duration_sec, 4),
                chunks_processed=1,
                request_config=req_cfg,
            )
        target_sentences = sentences or [
            "Central banks held policy rates steady.",
            "Markets priced slower liquidity expansion.",
        ]
        safe_chunk_sec = max(1.0, float(max_chunk_sec))
        num_chunks = (
            max(1, int(math.ceil(duration_sec / safe_chunk_sec)))
            if (diarization or word_timestamps) and duration_sec > safe_chunk_sec
            else 1
        )
        all_words: list[WordTiming] = []
        all_segments: list[AlignedSegment] = []
        all_texts: list[str] = []
        seg_counter = 1

        for chunk_idx in range(num_chunks):
            chunk_offset = round(chunk_idx * safe_chunk_sec, 4)
            remaining = max(1.0, duration_sec - chunk_offset)
            chunk_dur = min(safe_chunk_sec, remaining)
            total_tokens = max(1, sum(len(s.split()) for s in target_sentences))
            step = max(0.05, min(1.0, (chunk_dur * 0.8) / total_tokens))
            cursor = chunk_offset
            chunk_words: list[WordTiming] = []

            for s_idx, sent in enumerate(target_sentences):
                speaker = f"spk_{(s_idx % 2) + 1}" if diarization else None
                for tok in sent.split():
                    start = round(cursor, 4)
                    end = round(cursor + step, 4)
                    chunk_words.append(
                        WordTiming(
                            text=tok,
                            start_sec=start,
                            end_sec=end,
                            speaker=speaker,
                        )
                    )
                    cursor = end

            chunk_segments = align_words_to_sentences(chunk_words, sentences=target_sentences)
            for seg in chunk_segments:
                all_segments.append(
                    seg.model_copy(update={"segment_id": f"s{seg_counter}"})
                )
                seg_counter += 1
            all_words.extend(chunk_words)
            all_texts.append(" ".join(target_sentences))

        return TranscriptionResult(
            text=" ".join(all_texts).strip(),
            words=all_words,
            segments=all_segments,
            duration_sec=round(duration_sec, 4),
            chunks_processed=num_chunks,
            request_config=req_cfg,
        )

    async def transcribe_voice_memo(
        self,
        audio_path: Path | str,
        *,
        language_codes: list[str] | None = None,
    ) -> TranscriptionResult:
        """Transcribe a short (~10s) commute voice memo using mode='smart'."""
        path = Path(audio_path)
        if self._offline_stub is not None:
            return self._offline_stub(path, mode="smart")

        if not path.is_file():
            raise FileNotFoundError(f"Audio file not found: {path}")
        if path.stat().st_size == 0:
            raise ValueError(f"Audio file is empty: {path}")

        t_cfg: dict[str, Any] = {"mode": "smart"}
        if language_codes:
            t_cfg["language_codes"] = list(language_codes)
        req_cfg = {"transcription_config": t_cfg}

        try:
            duration_sec = probe_audio_duration(path)
        except Exception:
            duration_sec = 0.0

        if not self.is_available():
            if self._settings.is_offline_mode:
                return self._offline_result(
                    path,
                    mode="smart",
                    duration_sec=duration_sec,
                    request_config=req_cfg,
                )
            # Will raise ProviderConfigError inside _get_client()
        client = self._get_client()
        uploaded = client.files.upload(file=str(path))
        interaction = await client.aio.interactions.create(
            model=self.model,
            input=[uploaded],
            generation_config=req_cfg,
        )
        text = (getattr(interaction, "output_text", None) or "").strip()
        return TranscriptionResult(
            text=text,
            duration_sec=round(duration_sec, 4),
            chunks_processed=1,
            request_config=req_cfg,
        )

    async def transcribe_podcast(
        self,
        audio_path: Path | str,
        *,
        sentences: list[str] | None = None,
        diarization: bool = True,
        word_timestamps: bool = True,
        language_codes: list[str] | None = None,
        custom_vocabulary: list[str] | None = None,
        duration_override_sec: float | None = None,
    ) -> TranscriptionResult:
        """Transcribe and align a podcast audio track with 30-min chunking and WordInfo extraction."""
        validate_transcription_options(
            "verbatim",
            diarization=diarization,
            word_timestamps=word_timestamps,
            custom_vocabulary=custom_vocabulary,
            chunk_max_sec=self.max_chunk_sec,
        )
        path = Path(audio_path)
        if self._offline_stub is not None:
            return self._offline_stub(
                path,
                mode="verbatim",
                sentences=sentences,
                diarization=diarization,
                word_timestamps=word_timestamps,
            )

        if not path.is_file():
            raise FileNotFoundError(f"Audio file not found: {path}")
        if path.stat().st_size == 0:
            raise ValueError(f"Audio file is empty: {path}")

        mode_cfg: dict[str, Any] = {"type": "verbatim"}
        if diarization:
            mode_cfg["diarization_mode"] = "speaker"
        if word_timestamps:
            mode_cfg["timestamp_granularities"] = ["word"]
        t_cfg: dict[str, Any] = {"mode": mode_cfg}
        if language_codes:
            t_cfg["language_codes"] = list(language_codes)
        if custom_vocabulary:
            t_cfg["custom_vocabulary"] = list(custom_vocabulary)
        req_cfg = {"transcription_config": t_cfg}

        if duration_override_sec is not None:
            duration_sec = float(duration_override_sec)
        else:
            try:
                duration_sec = probe_audio_duration(path)
            except Exception:
                if not self.is_available() and self._settings.is_offline_mode:
                    duration_sec = max(12.0, round(path.stat().st_size / 3500.0, 2))
                else:
                    raise

        if not self.is_available() and self._settings.is_offline_mode:
            return self._offline_result(
                path,
                mode="verbatim",
                duration_sec=duration_sec,
                sentences=sentences,
                diarization=diarization,
                word_timestamps=word_timestamps,
                max_chunk_sec=self.max_chunk_sec,
                request_config=req_cfg,
            )

        client = self._get_client()

        with tempfile.TemporaryDirectory(dir=self._scratch_base_dir()) as tmp_str:
            work_dir = Path(tmp_str)
            if (diarization or word_timestamps) and duration_sec > self.max_chunk_sec:
                chunks = self._split_audio_chunks(path, duration_sec, work_dir)
            else:
                chunks = [(path, 0.0)]

            all_texts: list[str] = []
            all_words: list[WordTiming] = []
            for chunk_path, offset_sec in chunks:
                uploaded = client.files.upload(file=str(chunk_path))
                interaction = await client.aio.interactions.create(
                    model=self.model,
                    input=[uploaded],
                    generation_config=req_cfg,
                )
                chunk_text = (getattr(interaction, "output_text", None) or "").strip()
                if chunk_text:
                    all_texts.append(chunk_text)
                all_words.extend(
                    extract_word_timings(interaction, time_offset_sec=offset_sec)
                )

        segments = align_words_to_sentences(all_words, sentences=sentences)
        return TranscriptionResult(
            text=" ".join(all_texts).strip(),
            words=all_words,
            segments=segments,
            duration_sec=round(duration_sec, 4),
            chunks_processed=len(chunks),
            request_config=req_cfg,
        )


__all__ = [
    "MAX_CUSTOM_VOCAB_TERMS",
    "MAX_TIMESTAMP_CHUNK_SEC",
    "AlignedSegment",
    "TranscribeProvider",
    "TranscriptionResult",
    "WordTiming",
    "align_words_to_sentences",
    "extract_word_timings",
    "parse_google_duration",
    "validate_transcription_options",
]
