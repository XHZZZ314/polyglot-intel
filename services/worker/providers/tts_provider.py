"""TTS provider: gemini-3.8-flash-tts, edge-tts fallback, and FFmpeg 28kbps Opus encoding (F07)."""

from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, field
import math
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from typing import Any, Literal
import wave

import edge_tts
from pydantic import BaseModel, Field, field_validator

from config import WorkerSettings, get_settings
from providers._genai_helpers import (
    ProviderConfigError,
    ProviderError,
    build_genai_client,
    resolve_gemini_api_key,
    resolve_http_proxy_url,
)
from schemas import CoreLang

MAX_GEMINI_TTS_INPUT_TOKENS = 8192
SAFE_TTS_CHUNK_MAX_CHARS = 2400
SAFE_TTS_CHUNK_MAX_TOKENS = 1800

TTSLang = Literal["en", "ja", "de", "zh"]

DEFAULT_GEMINI_VOICES: dict[TTSLang, str] = {
    "en": "Kore",
    "ja": "Aoede",
    "de": "Charon",
    "zh": "Leda",
}

DEFAULT_EDGE_VOICES: dict[TTSLang, str] = {
    "en": "en-US-AndrewMultilingualNeural",
    "ja": "ja-JP-NanamiNeural",
    "de": "de-DE-KatjaNeural",
    "zh": "zh-CN-XiaoxiaoNeural",
}

DEFAULT_EDGE_ALT_VOICES: dict[TTSLang, str] = {
    "en": "en-US-AvaMultilingualNeural",
    "ja": "ja-JP-KeitaNeural",
    "de": "de-DE-ConradNeural",
    "zh": "zh-CN-YunxiNeural",
}


def _resolve_edge_voice(seg: TTSSegmentInput) -> str:
    """Return a valid Edge Neural voice, mapping Gemini voice names (e.g. Kore) safely."""
    if seg.voice and ("Neural" in seg.voice or "-" in seg.voice):
        return seg.voice
    if seg.speaker and seg.speaker.strip().lower() in (
        "hostb",
        "host_b",
        "b",
        "speaker_b",
        "speaker2",
        "2",
    ):
        return DEFAULT_EDGE_ALT_VOICES.get(seg.lang, "en-US-AvaMultilingualNeural")
    return DEFAULT_EDGE_VOICES.get(seg.lang, "en-US-AndrewMultilingualNeural")


class TTSSegmentInput(BaseModel):
    segment_id: str
    text: str = Field(min_length=1)
    speaker: str | None = None
    style: str | None = None
    voice: str | None = None
    lang: TTSLang = "en"

    @field_validator("text")
    @classmethod
    def _validate_non_blank_text(cls, value: str) -> str:
        if not value or not value.strip():
            raise ValueError("text must not be empty or whitespace.")
        return value


class TTSSegmentTiming(BaseModel):
    segment_id: str
    audio_start_sec: float = Field(ge=0.0)
    audio_end_sec: float = Field(ge=0.0)
    duration_sec: float = Field(ge=0.0)


@dataclass
class TTSResult:
    opus_bytes: bytes
    opus_path: Path | None
    duration_sec: float
    segments: list[TTSSegmentTiming] = field(default_factory=list)
    backend_used: Literal["gemini_tts", "edge_tts", "offline_tone"] = "offline_tone"
    backend_counts: dict[str, int] = field(default_factory=dict)
    request_payload: dict[str, Any] = field(default_factory=dict)


def estimate_tts_tokens(text: str) -> int:
    """Conservative token estimator (~1.5 tokens/char for CJK, ~0.35 tokens/char for Latin)."""
    non_ascii = sum(1 for ch in text if ord(ch) > 127)
    ascii_chars = len(text) - non_ascii
    return max(1, int(math.ceil(ascii_chars * 0.35 + non_ascii * 1.5)))


def split_text_for_tts(
    text: str,
    *,
    max_chars: int = SAFE_TTS_CHUNK_MAX_CHARS,
    max_tokens: int = SAFE_TTS_CHUNK_MAX_TOKENS,
) -> list[str]:
    """Split long text on sentence boundaries so each TTS request stays well below 8,192 tokens."""
    stripped = text.strip()
    if not stripped:
        return []
    if len(stripped) <= max_chars and estimate_tts_tokens(stripped) <= max_tokens:
        return [stripped]

    import re

    sentences = [
        s.strip()
        for s in re.split(r"(?<=[.!?。！？\n])\s*", stripped)
        if s and s.strip()
    ]
    if not sentences:
        sentences = [stripped]

    chunks: list[str] = []
    current = ""
    for sent in sentences:
        candidate = f"{current} {sent}".strip() if current else sent
        if (
            current
            and (
                len(candidate) > max_chars
                or estimate_tts_tokens(candidate) > max_tokens
            )
        ):
            chunks.append(current)
            current = sent
        else:
            current = candidate

        while len(current) > max_chars or estimate_tts_tokens(current) > max_tokens:
            # Hard split oversized single sentence
            cut = min(len(current), max(120, max_chars // 2))
            space_idx = current.rfind(" ", 0, cut)
            if space_idx > cut // 2:
                cut = space_idx
            chunks.append(current[:cut].strip())
            current = current[cut:].strip()

    if current:
        chunks.append(current)
    return chunks


def check_ffmpeg_available() -> tuple[str, str]:
    """Locate ffmpeg and ffprobe binaries on PATH."""
    ffmpeg_bin = shutil.which("ffmpeg")
    ffprobe_bin = shutil.which("ffprobe")
    if not ffmpeg_bin or not ffprobe_bin:
        raise ProviderConfigError(
            "Both 'ffmpeg' and 'ffprobe' (with libopus support) must be installed on PATH."
        )
    return ffmpeg_bin, ffprobe_bin


def probe_audio_duration(audio_path: Path) -> float:
    """Measure exact audio duration in seconds via ffprobe (with WAV header fallback)."""
    path = Path(audio_path)
    _, ffprobe_bin = check_ffmpeg_available()
    proc = subprocess.run(
        [
            ffprobe_bin,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode == 0:
        out = proc.stdout.strip()
        if out and out.upper() != "N/A":
            try:
                val = float(out)
                if math.isfinite(val) and val >= 0.0:
                    return val
            except ValueError:
                pass
    if path.suffix.lower() == ".wav":
        try:
            with wave.open(str(path), "rb") as wf:
                frames = wf.getnframes()
                rate = wf.getframerate()
                return round(frames / float(rate), 6) if rate > 0 else 0.0
        except Exception as exc:
            raise ProviderError(f"Invalid WAV stream in {path}: {exc}") from exc
    raise ProviderError(
        f"ffprobe failed to measure duration for {path}: {proc.stderr.strip()}"
    )


def generate_synthetic_wav(
    path: Path,
    *,
    duration_sec: float = 0.5,
    freq_hz: float = 440.0,
    sample_rate: int = 24000,
    amplitude: float = 0.03,
) -> Path:
    """Generate a valid 24kHz mono 16-bit PCM RIFF WAV file for deterministic offline tests."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    num_frames = max(1, int(round(duration_sec * sample_rate)))
    peak = int(32767 * max(0.0, min(1.0, amplitude)))
    frames = bytearray()
    for i in range(num_frames):
        sample = int(peak * math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)))
        frames.extend(struct.pack("<h", sample))

    with wave.open(str(target), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(frames))
    return target


def _concat_uniform_wavs(wav_paths: list[Path], out_wav: Path) -> bool:
    """Concatenate PCM frames if all inputs are WAV files with matching parameters."""
    if not wav_paths or any(Path(p).suffix.lower() != ".wav" for p in wav_paths):
        return False
    params: tuple[int, int, int] | None = None
    try:
        with wave.open(str(out_wav), "wb") as out_wf:
            for idx, p in enumerate(wav_paths):
                with wave.open(str(p), "rb") as in_wf:
                    cur_params = (in_wf.getnchannels(), in_wf.getsampwidth(), in_wf.getframerate())
                    if params is None:
                        params = cur_params
                        out_wf.setnchannels(cur_params[0])
                        out_wf.setsampwidth(cur_params[1])
                        out_wf.setframerate(cur_params[2])
                    elif cur_params != params:
                        return False
                    out_wf.writeframes(in_wf.readframes(in_wf.getnframes()))
        return True
    except Exception:
        return False


def _run_ffmpeg_opus_from_single(
    ffmpeg_bin: str,
    src_path: Path,
    output_path: Path,
    *,
    bitrate: str,
) -> None:
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-i",
            str(src_path),
            "-c:a",
            "libopus",
            "-b:a",
            bitrate,
            "-ac",
            "1",
            "-ar",
            "24000",
            "-application",
            "voip",
            "-f",
            "opus",
            str(output_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        output_path.unlink(missing_ok=True)
        raise ProviderError(f"FFmpeg libopus encoding failed: {proc.stderr.strip()}")


def encode_audio_segments_to_opus(
    input_paths: list[Path],
    output_opus_path: Path,
    *,
    bitrate: str = "28k",
) -> tuple[float, list[tuple[float, float]]]:
    """Concatenate WAV/MP3 segment files and encode a 24kHz mono libopus .opus file."""
    if not input_paths:
        raise ValueError("encode_audio_segments_to_opus requires at least one input file.")
    ffmpeg_bin, _ = check_ffmpeg_available()
    output_path = Path(output_opus_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    durations = [probe_audio_duration(p) for p in input_paths]
    ranges: list[tuple[float, float]] = []
    cursor = 0.0
    for dur in durations:
        start = round(cursor, 4)
        cursor += dur
        end = round(cursor, 4)
        ranges.append((start, end))

    if len(input_paths) == 1:
        _run_ffmpeg_opus_from_single(ffmpeg_bin, Path(input_paths[0]), output_path, bitrate=bitrate)
    else:
        with tempfile.TemporaryDirectory(dir=output_path.parent) as tmp_str:
            tmp_dir = Path(tmp_str)
            combined_wav = tmp_dir / "combined.wav"
            if not _concat_uniform_wavs([Path(p) for p in input_paths], combined_wav):
                # Bounded batching (<=16 inputs per ffmpeg call) prevents Windows WinError 206 CLI overflow
                batch_wavs: list[Path] = []
                batch_size = 16
                for b_idx in range(0, len(input_paths), batch_size):
                    batch = input_paths[b_idx : b_idx + batch_size]
                    batch_wav = tmp_dir / f"batch_{b_idx // batch_size:04d}.wav"
                    cmd: list[str] = [ffmpeg_bin, "-y"]
                    for p in batch:
                        cmd.extend(["-i", str(p)])
                    if len(batch) > 1:
                        inputs_tag = "".join(f"[{idx}:a]" for idx in range(len(batch)))
                        cmd.extend(
                            [
                                "-filter_complex",
                                f"{inputs_tag}concat=n={len(batch)}:v=0:a=1[outa]",
                                "-map",
                                "[outa]",
                            ]
                        )
                    cmd.extend(
                        [
                            "-c:a",
                            "pcm_s16le",
                            "-ac",
                            "1",
                            "-ar",
                            "24000",
                            str(batch_wav),
                        ]
                    )
                    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
                    if proc.returncode != 0:
                        raise ProviderError(
                            f"FFmpeg batch concatenation failed: {proc.stderr.strip()}"
                        )
                    batch_wavs.append(batch_wav)

                if len(batch_wavs) == 1:
                    combined_wav = batch_wavs[0]
                elif not _concat_uniform_wavs(batch_wavs, combined_wav):
                    raise ProviderError("Failed to concatenate uniform intermediate WAV batches.")

            _run_ffmpeg_opus_from_single(ffmpeg_bin, combined_wav, output_path, bitrate=bitrate)

    try:
        total_dur = probe_audio_duration(output_path)
    except ProviderError:
        total_dur = round(cursor, 4)
    return round(total_dur, 4), ranges


def _extract_wav_bytes_from_interaction(interaction: Any) -> bytes:
    output_audio = getattr(interaction, "output_audio", None)
    if output_audio is None:
        raise ProviderError("Gemini TTS interaction returned no output_audio.")
    raw_data = getattr(output_audio, "data", None)
    if not raw_data:
        raise ProviderError("Gemini TTS output_audio.data is empty.")
    if isinstance(raw_data, bytes):
        wav_bytes = raw_data
    elif isinstance(raw_data, str):
        wav_bytes = base64.b64decode(raw_data)
    else:
        raise ProviderError(f"Unsupported output_audio.data type: {type(raw_data)!r}")

    if len(wav_bytes) < 12 or wav_bytes[:4] != b"RIFF":
        raise ProviderError(
            "Gemini TTS unary output must already be a complete RIFF WAV payload."
        )
    return wav_bytes


class TTSProvider:
    """Speech synthesizer using gemini-3.8-flash-tts + edge-tts fallback + FFmpeg Opus 28kbps."""

    def __init__(
        self,
        *,
        settings: WorkerSettings | None = None,
        api_key: str | None = None,
        model: str | None = None,
        backend: Literal["auto", "gemini", "edge", "offline"] = "auto",
        genai_client: Any | None = None,
        edge_communicator_cls: Any | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        if api_key is not None and not api_key.strip() and genai_client is None:
            raise ValueError("api_key must not be empty when explicitly provided.")
        self._explicit_api_key = api_key
        self.model = model or self._settings.gemini_tts_model
        self.backend = backend
        self._genai_client = genai_client
        self._edge_communicator_cls = edge_communicator_cls or edge_tts.Communicate
        self.last_request_payload: dict[str, Any] = {}

    def _build_single_request_payload(self, segments: list[TTSSegmentInput]) -> dict[str, Any]:
        first = segments[0]
        voice = first.voice or DEFAULT_GEMINI_VOICES.get(first.lang, "Kore")
        return {
            "model": self.model,
            "response_format": {"type": "audio"},
            "generation_config": {"speech_config": [{"voice": voice}]},
        }

    def _build_dialogue_request_payload(
        self, speaker_voices: dict[str, str]
    ) -> dict[str, Any]:
        speakers_cfg = [
            {"speaker": spk, "voice": v} for spk, v in speaker_voices.items()
        ]
        return {
            "model": self.model,
            "response_format": {"type": "audio"},
            "generation_config": {"speech_config": {"speakers": speakers_cfg}},
        }

    def is_gemini_available(self) -> bool:
        return bool(
            self._genai_client is not None
            or resolve_gemini_api_key(self._explicit_api_key, self._settings)
        )

    def _get_genai_client(self) -> Any:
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

    async def _synthesize_gemini_single_chunk(
        self,
        text: str,
        *,
        voice: str,
        style: str | None,
        out_wav_path: Path,
    ) -> Path:
        client = self._get_genai_client()
        annotation: dict[str, Any] = {"type": "speech_metadata"}
        if style:
            annotation["style"] = style
        interaction = await client.aio.interactions.create(
            model=self.model,
            input=[
                {
                    "type": "user_input",
                    "content": [
                        {
                            "type": "text",
                            "text": text,
                            "annotations": [annotation],
                        }
                    ],
                }
            ],
            response_format={"type": "audio"},
            generation_config={"speech_config": [{"voice": voice}]},
        )
        wav_bytes = _extract_wav_bytes_from_interaction(interaction)
        out_wav_path.write_bytes(wav_bytes)
        return out_wav_path

    async def _synthesize_gemini_dialogue_batch(
        self,
        turns: list[TTSSegmentInput],
        *,
        speaker_voices: dict[str, str],
        out_wav_path: Path,
    ) -> Path:
        client = self._get_genai_client()
        content_items: list[dict[str, Any]] = []
        for turn in turns:
            ann: dict[str, Any] = {
                "type": "speech_metadata",
                "speaker": turn.speaker or "HostA",
            }
            if turn.style:
                ann["style"] = turn.style
            content_items.append(
                {"type": "text", "text": turn.text, "annotations": [ann]}
            )
        speakers_cfg = [
            {"speaker": spk, "voice": v} for spk, v in speaker_voices.items()
        ]
        interaction = await client.aio.interactions.create(
            model=self.model,
            input=[{"type": "user_input", "content": content_items}],
            response_format={"type": "audio"},
            generation_config={"speech_config": {"speakers": speakers_cfg}},
        )
        wav_bytes = _extract_wav_bytes_from_interaction(interaction)
        out_wav_path.write_bytes(wav_bytes)
        return out_wav_path

    async def _synthesize_edge_chunk(
        self,
        text: str,
        *,
        voice: str,
        out_mp3_path: Path,
    ) -> Path:
        proxy = resolve_http_proxy_url()
        comm = self._edge_communicator_cls(text, voice=voice, proxy=proxy)
        audio_chunks = bytearray()
        async for chunk in comm.stream():
            if isinstance(chunk, dict) and chunk.get("type") == "audio":
                data = chunk.get("data")
                if data:
                    audio_chunks.extend(data)
        if not audio_chunks:
            raise ProviderError("edge-tts returned no audio chunks.")
        out_mp3_path.write_bytes(bytes(audio_chunks))
        return out_mp3_path

    def _synthesize_offline_chunk(self, text: str, *, out_wav_path: Path) -> Path:
        dur = max(0.3, min(3.0, len(text.strip()) / 40.0))
        return generate_synthetic_wav(out_wav_path, duration_sec=dur)

    def _choose_backend(
        self, backend_override: Literal["auto", "gemini", "edge", "offline"] | None = None
    ) -> Literal["gemini_tts", "edge_tts", "offline_tone"]:
        effective = backend_override if backend_override is not None else self.backend
        if effective == "gemini":
            return "gemini_tts"
        if effective == "edge":
            return "edge_tts"
        if effective == "offline":
            return "offline_tone"
        # auto mode
        if self.is_gemini_available():
            return "gemini_tts"
        if self._settings.is_offline_mode:
            return "offline_tone"
        if self._settings.tts_fallback_enabled:
            return "edge_tts"
        return "offline_tone"

    async def _render_single_segment(
        self,
        seg: TTSSegmentInput,
        *,
        chosen_backend: Literal["gemini_tts", "edge_tts", "offline_tone"],
        work_dir: Path,
        seg_index: int,
    ) -> tuple[list[Path], Literal["gemini_tts", "edge_tts", "offline_tone"]]:
        chunks = split_text_for_tts(seg.text)
        if not chunks:
            chunks = [seg.text]
        files: list[Path] = []
        active_backend: Literal["gemini_tts", "edge_tts", "offline_tone"] = chosen_backend

        for sub_idx, chunk_text in enumerate(chunks):
            stem = f"seg_{seg_index:04d}_{sub_idx:02d}"
            if active_backend == "gemini_tts":
                voice = seg.voice or DEFAULT_GEMINI_VOICES.get(seg.lang, "Kore")
                gemini_ok = False
                last_exc: Exception | None = None
                for attempt in range(3):
                    try:
                        wav_path = await self._synthesize_gemini_single_chunk(
                            chunk_text,
                            voice=voice,
                            style=seg.style,
                            out_wav_path=work_dir / f"{stem}.wav",
                        )
                        files.append(wav_path)
                        gemini_ok = True
                        break
                    except Exception as exc:
                        last_exc = exc
                        status_code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
                        is_rate_limit = status_code == 429 or "429" in str(exc) or "rate" in str(exc).lower()
                        if is_rate_limit and attempt < 2:
                            await asyncio.sleep(0.3 * (2**attempt))
                            continue
                        break
                if gemini_ok:
                    continue
                if not self._settings.tts_fallback_enabled:
                    assert last_exc is not None
                    raise last_exc
                active_backend = "edge_tts"

            if active_backend == "edge_tts":
                edge_voice = _resolve_edge_voice(seg)
                try:
                    mp3_path = await self._synthesize_edge_chunk(
                        chunk_text,
                        voice=edge_voice,
                        out_mp3_path=work_dir / f"{stem}.mp3",
                    )
                    files.append(mp3_path)
                    continue
                except Exception:
                    if not self._settings.is_offline_mode:
                        raise
                    active_backend = "offline_tone"

            wav_path = self._synthesize_offline_chunk(
                chunk_text, out_wav_path=work_dir / f"{stem}.wav"
            )
            files.append(wav_path)
            active_backend = "offline_tone"

        return files, active_backend

    async def synthesize_segments(
        self,
        segments: list[TTSSegmentInput],
        output_path: Path | None = None,
        *,
        backend_override: Literal["auto", "gemini", "edge", "offline"] | None = None,
        max_concurrency: int = 3,
        _request_payload_override: dict[str, Any] | None = None,
    ) -> TTSResult:
        """Synthesize segments with bounded concurrency + per-segment fallback, encode 28kbps Opus & exact timings."""
        if not segments:
            raise ValueError("synthesize_segments requires at least one TTSSegmentInput.")
        chosen_backend = self._choose_backend(backend_override)
        request_payload = (
            _request_payload_override
            if _request_payload_override is not None
            else self._build_single_request_payload(segments)
        )
        self.last_request_payload = request_payload

        with tempfile.TemporaryDirectory(dir=self._scratch_base_dir()) as tmp_str:
            tmp_dir = Path(tmp_str)
            sem = asyncio.Semaphore(max(1, int(max_concurrency)))

            async def _render_indexed(
                idx: int, seg: TTSSegmentInput
            ) -> tuple[list[Path], Literal["gemini_tts", "edge_tts", "offline_tone"]]:
                async with sem:
                    return await self._render_single_segment(
                        seg,
                        chosen_backend=chosen_backend,
                        work_dir=tmp_dir,
                        seg_index=idx,
                    )

            rendered = await asyncio.gather(
                *(_render_indexed(idx, seg) for idx, seg in enumerate(segments))
            )

            all_files: list[Path] = []
            seg_file_counts: list[int] = []
            backend_counts: dict[str, int] = {}

            for seg_files, used in rendered:
                backend_counts[used] = backend_counts.get(used, 0) + 1
                all_files.extend(seg_files)
                seg_file_counts.append(len(seg_files))

            priority_order: tuple[Literal["gemini_tts", "edge_tts", "offline_tone"], ...] = (
                "gemini_tts",
                "edge_tts",
                "offline_tone",
            )
            actual_backend: Literal["gemini_tts", "edge_tts", "offline_tone"] = max(
                priority_order,
                key=lambda b: (
                    backend_counts.get(b, 0),
                    1 if b == chosen_backend else 0,
                ),
            )

            target_opus = (
                Path(output_path)
                if output_path is not None
                else (tmp_dir / "synthesized.opus")
            )
            total_dur, chunk_ranges = encode_audio_segments_to_opus(
                all_files, target_opus
            )

            timings: list[TTSSegmentTiming] = []
            cursor_idx = 0
            for seg, count in zip(segments, seg_file_counts):
                seg_chunks = chunk_ranges[cursor_idx : cursor_idx + count]
                cursor_idx += count
                start_sec = seg_chunks[0][0]
                end_sec = seg_chunks[-1][1]
                timings.append(
                    TTSSegmentTiming(
                        segment_id=seg.segment_id,
                        audio_start_sec=start_sec,
                        audio_end_sec=end_sec,
                        duration_sec=round(max(0.0, end_sec - start_sec), 4),
                    )
                )

            opus_bytes = target_opus.read_bytes()
            return TTSResult(
                opus_bytes=opus_bytes,
                opus_path=Path(output_path) if output_path is not None else None,
                duration_sec=total_dur,
                segments=timings,
                backend_used=actual_backend,
                backend_counts=backend_counts,
                request_payload=request_payload,
            )

    async def synthesize_dialogue(
        self,
        turns: list[TTSSegmentInput],
        speaker_voices: dict[str, str],
        output_path: Path | None = None,
    ) -> TTSResult:
        """Synthesize multi-speaker radio dialogue (morning_digest.py) into 28kbps Opus."""
        if len(turns) < 2:
            raise ValueError("synthesize_dialogue requires at least 2 turns.")
        if any(not t.speaker or not t.speaker.strip() for t in turns):
            raise ValueError("Every dialogue turn must specify a non-empty speaker.")
        distinct_speakers = {
            t.speaker.strip() for t in turns if t.speaker and t.speaker.strip()
        }
        if len(distinct_speakers) < 2:
            raise ValueError("synthesize_dialogue requires at least 2 distinct speakers.")
        chosen_backend = self._choose_backend()
        dialogue_payload = self._build_dialogue_request_payload(speaker_voices)
        self.last_request_payload = dialogue_payload
        enriched = [
            turn.model_copy(
                update={"voice": speaker_voices.get(turn.speaker or "", turn.voice)}
            )
            for turn in turns
        ]

        if chosen_backend != "gemini_tts":
            return await self.synthesize_segments(
                enriched,
                output_path=output_path,
                _request_payload_override=dialogue_payload,
            )

        # Group turns under the 8,192 token cap for multi-speaker Gemini TTS calls
        batches: list[list[TTSSegmentInput]] = []
        current_batch: list[TTSSegmentInput] = []
        current_tokens = 0
        for turn in turns:
            t_tokens = estimate_tts_tokens(turn.text)
            if current_batch and current_tokens + t_tokens > SAFE_TTS_CHUNK_MAX_TOKENS:
                batches.append(current_batch)
                current_batch = [turn]
                current_tokens = t_tokens
            else:
                current_batch.append(turn)
                current_tokens += t_tokens
        if current_batch:
            batches.append(current_batch)

        with tempfile.TemporaryDirectory(dir=self._scratch_base_dir()) as tmp_str:
            tmp_dir = Path(tmp_str)
            batch_files: list[Path] = []
            try:
                for b_idx, batch in enumerate(batches):
                    wav_path = await self._synthesize_gemini_dialogue_batch(
                        batch,
                        speaker_voices=speaker_voices,
                        out_wav_path=tmp_dir / f"dialogue_{b_idx:03d}.wav",
                    )
                    batch_files.append(wav_path)
            except Exception:
                if not self._settings.tts_fallback_enabled:
                    raise
                fallback_arg: Literal["offline", "edge"] = (
                    "offline" if self._settings.is_offline_mode else "edge"
                )
                return await self.synthesize_segments(
                    enriched,
                    output_path=output_path,
                    backend_override=fallback_arg,
                    _request_payload_override=dialogue_payload,
                )

            target_opus = (
                Path(output_path)
                if output_path is not None
                else (tmp_dir / "morning_radio.opus")
            )
            total_dur, batch_ranges = encode_audio_segments_to_opus(
                batch_files, target_opus
            )

            # Distribute each batch's measured audio range proportionally across turns in that batch
            timings: list[TTSSegmentTiming] = []
            for batch, (b_start, b_end) in zip(batches, batch_ranges):
                b_dur = max(0.0, b_end - b_start)
                total_chars = max(1, sum(len(t.text) for t in batch))
                cursor = b_start
                for idx, turn in enumerate(batch):
                    if idx == len(batch) - 1:
                        t_end = b_end
                    else:
                        share = b_dur * (len(turn.text) / total_chars)
                        t_end = round(cursor + share, 4)
                    timings.append(
                        TTSSegmentTiming(
                            segment_id=turn.segment_id,
                            audio_start_sec=round(cursor, 4),
                            audio_end_sec=t_end,
                            duration_sec=round(max(0.0, t_end - cursor), 4),
                        )
                    )
                    cursor = t_end

            return TTSResult(
                opus_bytes=target_opus.read_bytes(),
                opus_path=Path(output_path) if output_path is not None else None,
                duration_sec=total_dur,
                segments=timings,
                backend_used="gemini_tts",
                request_payload=dialogue_payload,
            )

    async def synthesize_preview(
        self,
        text: str,
        *,
        lang: TTSLang = "en",
        style: str | None = None,
        voice: str | None = None,
    ) -> tuple[bytes, float]:
        """On-demand preview synthesis returning (opus_bytes, duration_sec)."""
        if not isinstance(text, str) or not text.strip():
            raise ValueError("text must not be empty or whitespace.")
        result = await self.synthesize_segments(
            [
                TTSSegmentInput(
                    segment_id="preview",
                    text=text,
                    lang=lang,
                    style=style,
                    voice=voice,
                )
            ]
        )
        return result.opus_bytes, result.duration_sec


__all__ = [
    "DEFAULT_EDGE_ALT_VOICES",
    "DEFAULT_EDGE_VOICES",
    "DEFAULT_GEMINI_VOICES",
    "MAX_GEMINI_TTS_INPUT_TOKENS",
    "TTSLang",
    "TTSProvider",
    "TTSResult",
    "TTSSegmentInput",
    "TTSSegmentTiming",
    "check_ffmpeg_available",
    "encode_audio_segments_to_opus",
    "estimate_tts_tokens",
    "generate_synthetic_wav",
    "probe_audio_duration",
    "split_text_for_tts",
]
