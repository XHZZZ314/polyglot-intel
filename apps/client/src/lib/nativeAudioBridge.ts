import { Capacitor, registerPlugin } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import type {
  DoubleTapFlagEvent,
  NativeAudioBridgePlugin,
  PlaybackCompleteEvent,
  PlaybackProgressEvent,
  TtsLang,
  TtsSegment,
  TtsStatusEvent,
} from "@polyglot-intel/contracts";
import { getMagazineBackend } from "./offlineMagazine";

export interface AudioSentenceCue {
  sid: string;
  pid: string;
  startSec: number;
  endSec: number;
}

export interface AbLoopState {
  active: boolean;
  startSec: number | null;
  endSec: number | null;
}

export interface LoadAndPlayOptions {
  articleId: string;
  paragraphId: string;
  filePath: string;
  startSec?: number;
  title?: string;
  lang?: TtsLang;
  playbackRate?: number;
  ttsSegments?: TtsSegment[];
  sentenceCues?: AudioSentenceCue[];
}

export interface ExtendedDoubleTapFlagEvent extends DoubleTapFlagEvent {
  sentenceId?: string;
}

export interface ExtendedPlaybackProgressEvent extends PlaybackProgressEvent {
  abLoopActive?: boolean;
  abLoopStartSec?: number;
  abLoopEndSec?: number;
}

export interface ExtendedNativeAudioBridgePlugin extends NativeAudioBridgePlugin {
  loadAndPlay(options: LoadAndPlayOptions): Promise<void>;
  stop?(): Promise<void>;
  setAbLoop?(options: { startSec: number; endSec: number }): Promise<void>;
  clearAbLoop?(): Promise<void>;
  addListener(
    eventName: "onDoubleTapFlag",
    listenerFunc: (event: ExtendedDoubleTapFlagEvent) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "onPlaybackProgress",
    listenerFunc: (event: ExtendedPlaybackProgressEvent) => void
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

export const NativeAudioBridge =
  registerPlugin<ExtendedNativeAudioBridgePlugin>("NativeAudioBridge");

// Valid ASCII base64 representing a minimal OggS/Opus header stub for offline/jsdom memos.
export const FALLBACK_OPUS_MEMO_BASE64 = "T2dnUwACAAAAAAAAAABPcHVzSGVhZA==";

const AB_LOOP_EPSILON_SEC = 0.05;
const AB_LOOP_GUARD_INTERVAL_MS = 50;
const AB_LOOP_SEEK_DEBOUNCE_MS = 120;

type DoubleTapListener = (event: ExtendedDoubleTapFlagEvent) => void;
type ProgressListener = (event: ExtendedPlaybackProgressEvent) => void;
type CompleteListener = (event: PlaybackCompleteEvent) => void;
type TtsStatusListener = (event: TtsStatusEvent) => void;

type WebPlaybackEngine = "idle" | "media" | "tts" | "synthetic";

function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0;
  return Math.min(2.0, Math.max(0.5, Number(rate.toFixed(2))));
}

function normalizeSentenceCues(raw?: AudioSentenceCue[]): AudioSentenceCue[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: AudioSentenceCue[] = [];
  for (const cue of raw) {
    if (!cue) continue;
    const sid = typeof cue.sid === "string" ? cue.sid.trim() : "";
    const pid = typeof cue.pid === "string" ? cue.pid.trim() : "";
    if (!sid && !pid) continue;
    if (!Number.isFinite(cue.startSec)) continue;
    const startSec = Math.max(0, cue.startSec);
    const endSec =
      Number.isFinite(cue.endSec) && cue.endSec > startSec
        ? cue.endSec
        : startSec + 0.5;
    out.push({ sid, pid, startSec, endSec });
  }
  out.sort((a, b) => a.startSec - b.startSec);
  return out;
}

function resolveCueAtPosition(
  cues: AudioSentenceCue[],
  positionSec: number
): AudioSentenceCue | null {
  if (cues.length === 0) return null;
  // 1. Half-open [startSec, endSec) for crisp boundary transitions
  for (const cue of cues) {
    if (positionSec >= cue.startSec && positionSec < cue.endSec) {
      return cue;
    }
  }
  // 2. Inclusive endSec boundary
  for (const cue of cues) {
    if (positionSec >= cue.startSec && positionSec <= cue.endSec) {
      return cue;
    }
  }
  // 3. Inter-sentence gap or tail silence: keep latest started cue
  let latestStarted: AudioSentenceCue | null = null;
  for (const cue of cues) {
    if (cue.startSec <= positionSec) {
      latestStarted = cue;
    } else {
      break;
    }
  }
  return latestStarted ?? cues[0];
}

function toBcp47Locale(lang: TtsLang): string {
  switch (lang) {
    case "ja":
      return "ja-JP";
    case "de":
      return "de-DE";
    case "zh":
      return "zh-CN";
    case "en":
    default:
      return "en-US";
  }
}

class NativeAudioBridgeService implements ExtendedNativeAudioBridgePlugin {
  private audioEl: HTMLAudioElement | null = null;
  private audioObjectUrl: string | null = null;
  private memoAudioEl: HTMLAudioElement | null = null;
  private memoAudioObjectUrl: string | null = null;

  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private abLoopTimer: ReturnType<typeof setInterval> | null = null;
  private memoAutoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private ttsWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

  private mediaRecorder: MediaRecorder | null = null;
  private mediaStream: MediaStream | null = null;
  private memoChunks: Blob[] = [];
  private memoStartedAtMs = 0;
  private activeMemoFlagId = "";
  private activeMemoMimeType = "audio/ogg";
  private activeMemoMaxSec = 10;

  private engine: WebPlaybackEngine = "idle";
  private articleId = "";
  private paragraphId = "p1";
  private sentenceId = "";
  private positionSec = 0;
  private isPlaying = false;
  private playbackRate = 1.0;
  private currentLang: TtsLang = "en";

  private sentenceCues: AudioSentenceCue[] = [];
  private abLoopActive = false;
  private abLoopStartSec: number | null = null;
  private abLoopEndSec: number | null = null;
  private lastAbLoopSeekAtMs = 0;

  private ttsSegments: TtsSegment[] = [];
  private ttsSegmentIndex = 0;
  private ttsSegmentStartedAtMs = 0;
  private ttsSegmentStartOffsetSec = 0;
  private ttsGeneration = 0;
  private cachedVoices: SpeechSynthesisVoice[] = [];
  private voicesListenerBound = false;

  private doubleTapListeners = new Set<DoubleTapListener>();
  private progressListeners = new Set<ProgressListener>();
  private completeListeners = new Set<CompleteListener>();
  private ttsStatusListeners = new Set<TtsStatusListener>();

  isTtsAvailable(): boolean {
    if (Capacitor.isNativePlatform()) {
      return true;
    }
    return (
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof window.speechSynthesis?.speak === "function" &&
      typeof SpeechSynthesisUtterance !== "undefined"
    );
  }

  private ensureWebVoicesLoaded(): SpeechSynthesisVoice[] {
    if (
      typeof window === "undefined" ||
      !("speechSynthesis" in window) ||
      typeof window.speechSynthesis?.getVoices !== "function"
    ) {
      return [];
    }
    const synth = window.speechSynthesis;
    if (!this.voicesListenerBound && typeof synth.addEventListener === "function") {
      this.voicesListenerBound = true;
      synth.addEventListener("voiceschanged", () => {
        try {
          this.cachedVoices = synth.getVoices() ?? [];
        } catch {
          // Ignore
        }
      });
    }
    try {
      const latest = synth.getVoices();
      if (latest && latest.length > 0) {
        this.cachedVoices = latest;
      }
    } catch {
      // Ignore
    }
    return this.cachedVoices;
  }

  private pickWebVoice(lang: TtsLang): SpeechSynthesisVoice | null {
    const voices = this.ensureWebVoicesLoaded();
    if (voices.length === 0) return null;
    const targetBcp47 = toBcp47Locale(lang).toLowerCase();
    const prefix = targetBcp47.split("-")[0];

    const exactMatches = voices.filter(
      (v) => v.lang && v.lang.toLowerCase() === targetBcp47
    );
    const familyMatches = voices.filter(
      (v) => v.lang && v.lang.toLowerCase().startsWith(prefix)
    );
    const pool = exactMatches.length > 0 ? exactMatches : familyMatches;
    if (pool.length === 0) return null;

    // Prefer natural/neural/Google/Microsoft voices, then local voices
    const preferred =
      pool.find((v) => /natural|neural|google|microsoft|samantha|kyoko|anna/i.test(v.name)) ??
      pool.find((v) => v.localService) ??
      pool[0];
    return preferred ?? null;
  }

  private resolveActiveIds(positionSec: number): {
    paragraphId: string;
    sentenceId: string;
  } {
    if (this.engine === "media") {
      const cue = resolveCueAtPosition(this.sentenceCues, positionSec);
      if (cue) {
        return { paragraphId: cue.pid, sentenceId: cue.sid };
      }
      // Never emit stale initial "p1" when playing media without sentenceCues
      return { paragraphId: "", sentenceId: "" };
    }
    if (this.engine === "tts") {
      return {
        paragraphId: this.paragraphId,
        sentenceId: this.sentenceId,
      };
    }
    if (this.engine === "synthetic") {
      const cue = resolveCueAtPosition(this.sentenceCues, positionSec);
      if (cue) {
        return { paragraphId: cue.pid, sentenceId: cue.sid };
      }
      return {
        paragraphId: this.paragraphId,
        sentenceId: this.sentenceId,
      };
    }
    const cue = resolveCueAtPosition(this.sentenceCues, positionSec);
    if (cue) {
      return { paragraphId: cue.pid, sentenceId: cue.sid };
    }
    return { paragraphId: "", sentenceId: "" };
  }

  private emitProgress(): void {
    const resolved = this.resolveActiveIds(this.positionSec);
    if (
      this.engine === "media" ||
      (this.engine === "synthetic" && this.sentenceCues.length > 0)
    ) {
      this.paragraphId = resolved.paragraphId;
      this.sentenceId = resolved.sentenceId;
    }
    const evt: ExtendedPlaybackProgressEvent = {
      articleId: this.articleId,
      paragraphId: resolved.paragraphId,
      sentenceId: resolved.sentenceId,
      positionSec: Number(this.positionSec.toFixed(2)),
      isPlaying: this.isPlaying,
      engine:
        this.engine === "tts"
          ? "tts"
          : this.engine === "synthetic"
          ? "synthetic"
          : "media",
      abLoopActive: this.abLoopActive,
      ...(this.abLoopActive &&
      this.abLoopStartSec !== null &&
      this.abLoopEndSec !== null
        ? {
            abLoopStartSec: this.abLoopStartSec,
            abLoopEndSec: this.abLoopEndSec,
          }
        : {}),
    };
    for (const cb of this.progressListeners) {
      cb(evt);
    }
  }

  private emitComplete(articleId: string): void {
    if (!articleId) return;
    const evt: PlaybackCompleteEvent = { articleId };
    for (const cb of this.completeListeners) {
      cb(evt);
    }
  }

  private emitTtsStatus(evt: TtsStatusEvent): void {
    for (const cb of this.ttsStatusListeners) {
      cb(evt);
    }
  }

  private clearTtsWatchdog(): void {
    if (this.ttsWatchdogTimer !== null) {
      clearTimeout(this.ttsWatchdogTimer);
      this.ttsWatchdogTimer = null;
    }
  }

  private stopWebProgressTicker(): void {
    if (this.progressTimer !== null) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  private stopWebAbLoopGuard(): void {
    if (this.abLoopTimer !== null) {
      clearInterval(this.abLoopTimer);
      this.abLoopTimer = null;
    }
  }

  private startWebAbLoopGuard(): void {
    this.stopWebAbLoopGuard();
    if (!this.abLoopActive || !this.isPlaying || this.engine !== "media") {
      return;
    }
    this.abLoopTimer = setInterval(() => {
      if (!this.abLoopActive || !this.isPlaying || this.engine !== "media") {
        this.stopWebAbLoopGuard();
        return;
      }
      if (this.enforceWebAbLoopIfNeeded()) {
        this.emitProgress();
      }
    }, AB_LOOP_GUARD_INTERVAL_MS);
  }

  private enforceWebAbLoopIfNeeded(): boolean {
    if (
      !this.abLoopActive ||
      this.abLoopStartSec === null ||
      this.abLoopEndSec === null
    ) {
      return false;
    }
    const triggerSec = this.abLoopEndSec - AB_LOOP_EPSILON_SEC;
    if (triggerSec <= this.abLoopStartSec) {
      return false;
    }
    if (this.engine === "media" && this.audioEl) {
      const pos = Number.isFinite(this.audioEl.currentTime)
        ? this.audioEl.currentTime
        : this.positionSec;
      const now = Date.now();
      if (
        pos >= triggerSec &&
        now - this.lastAbLoopSeekAtMs >= AB_LOOP_SEEK_DEBOUNCE_MS
      ) {
        this.lastAbLoopSeekAtMs = now;
        this.positionSec = this.abLoopStartSec;
        try {
          this.audioEl.currentTime = this.abLoopStartSec;
        } catch {
          // Ignore unseekable media stub
        }
        return true;
      }
    } else if (this.engine === "synthetic") {
      if (this.positionSec >= triggerSec) {
        this.positionSec = this.abLoopStartSec;
        return true;
      }
    }
    return false;
  }

  private startWebProgressTicker(): void {
    this.stopWebProgressTicker();
    this.progressTimer = setInterval(() => {
      if (!this.isPlaying) return;
      if (
        this.engine === "media" &&
        this.audioEl &&
        Number.isFinite(this.audioEl.currentTime) &&
        this.audioEl.currentTime >= 0
      ) {
        this.positionSec = this.audioEl.currentTime;
      } else if (this.engine === "tts") {
        const seg = this.ttsSegments[this.ttsSegmentIndex];
        if (seg) {
          const elapsedSec = Math.max(
            0,
            (Date.now() - this.ttsSegmentStartedAtMs) / 1000
          );
          const scaled = elapsedSec * this.playbackRate;
          const ceiling =
            seg.endSec > seg.startSec + 0.15 ? seg.endSec - 0.1 : seg.endSec;
          this.positionSec = Math.min(
            ceiling,
            Math.max(seg.startSec, this.ttsSegmentStartOffsetSec + scaled)
          );
        }
      } else {
        this.positionSec += 0.25 * this.playbackRate;
      }
      this.enforceWebAbLoopIfNeeded();
      this.emitProgress();
    }, 250);
  }

  private disposeAudioEl(): void {
    if (this.audioEl) {
      try {
        this.audioEl.onended = null;
        this.audioEl.onerror = null;
        this.audioEl.ontimeupdate = null;
        this.audioEl.pause();
      } catch {
        // Ignore
      }
      this.audioEl = null;
    }
    if (this.audioObjectUrl) {
      try {
        URL.revokeObjectURL(this.audioObjectUrl);
      } catch {
        // Ignore
      }
      this.audioObjectUrl = null;
    }
  }

  private cancelWebSpeech(): void {
    this.ttsGeneration += 1;
    this.clearTtsWatchdog();
    if (
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof window.speechSynthesis?.cancel === "function"
    ) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  private findSegmentIndexForPosition(
    segments: TtsSegment[],
    paragraphId: string,
    positionSec: number
  ): number {
    if (segments.length === 0) return 0;
    const exactTimeIdx = segments.findIndex(
      (seg) => positionSec >= seg.startSec && positionSec < seg.endSec
    );
    if (exactTimeIdx >= 0) return exactTimeIdx;

    if (positionSec > 0) {
      let nearest = 0;
      for (let i = 0; i < segments.length; i++) {
        if (segments[i].startSec <= positionSec) {
          nearest = i;
        } else {
          break;
        }
      }
      return nearest;
    }

    if (paragraphId) {
      const pidIdx = segments.findIndex((seg) => seg.paragraphId === paragraphId);
      if (pidIdx >= 0) return pidIdx;
    }
    return 0;
  }

  private startWebTtsPlayback(startParagraphId: string, startSec: number): void {
    this.disposeAudioEl();
    this.cancelWebSpeech();

    if (!this.isTtsAvailable() || this.ttsSegments.length === 0) {
      this.engine = "synthetic";
      this.isPlaying = true;
      this.emitProgress();
      this.startWebProgressTicker();
      return;
    }

    this.engine = "tts";
    this.ttsSegmentIndex = this.findSegmentIndexForPosition(
      this.ttsSegments,
      startParagraphId,
      startSec
    );
    const seg = this.ttsSegments[this.ttsSegmentIndex];
    this.paragraphId = seg.paragraphId || this.paragraphId;
    this.sentenceId = seg.sentenceId ?? "";
    this.positionSec = Math.max(seg.startSec, startSec);
    this.isPlaying = true;
    this.emitProgress();
    this.startWebProgressTicker();
    this.speakCurrentWebTtsSegment();
  }

  private speakCurrentWebTtsSegment(): void {
    if (this.engine !== "tts" || !this.isPlaying) return;
    const seg = this.ttsSegments[this.ttsSegmentIndex];
    if (!seg) {
      this.isPlaying = false;
      this.stopWebProgressTicker();
      this.clearTtsWatchdog();
      this.emitProgress();
      this.emitComplete(this.articleId);
      return;
    }

    this.paragraphId = seg.paragraphId || this.paragraphId;
    this.sentenceId = seg.sentenceId ?? "";
    this.ttsSegmentStartOffsetSec = Math.max(
      seg.startSec,
      Math.min(seg.endSec, this.positionSec)
    );
    this.ttsSegmentStartedAtMs = Date.now();

    const gen = ++this.ttsGeneration;
    this.clearTtsWatchdog();

    const text = seg.text.trim();
    if (!text) {
      this.advanceWebTtsSegment(gen);
      return;
    }

    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      const segLang: TtsLang = seg.lang || this.currentLang;
      utterance.lang = toBcp47Locale(segLang);
      utterance.rate = this.playbackRate;
      const voice = this.pickWebVoice(segLang);
      if (voice) {
        utterance.voice = voice;
      }

      utterance.onend = () => {
        if (this.ttsGeneration !== gen || this.engine !== "tts" || !this.isPlaying) {
          return;
        }
        this.advanceWebTtsSegment(gen);
      };

      utterance.onerror = () => {
        if (this.ttsGeneration !== gen || this.engine !== "tts" || !this.isPlaying) {
          return;
        }
        this.advanceWebTtsSegment(gen);
      };

      // Chrome 15s-stall safety watchdog: ensure long utterances never wedge the queue
      const estSec = Math.max(4, seg.endSec - seg.startSec, text.length / 10);
      const watchdogMs = Math.max(15_000, Math.round((estSec / this.playbackRate) * 2500));
      this.ttsWatchdogTimer = setTimeout(() => {
        if (this.ttsGeneration !== gen || this.engine !== "tts" || !this.isPlaying) {
          return;
        }
        try {
          synth.cancel();
        } catch {
          // Ignore
        }
        this.advanceWebTtsSegment(gen);
      }, watchdogMs);

      synth.speak(utterance);
    } catch {
      this.engine = "synthetic";
      this.emitTtsStatus({ available: false, reason: "init_failed", lang: seg.lang });
    }
  }

  private advanceWebTtsSegment(expectedGen: number): void {
    if (this.ttsGeneration !== expectedGen || this.engine !== "tts" || !this.isPlaying) {
      return;
    }
    this.clearTtsWatchdog();
    const finished = this.ttsSegments[this.ttsSegmentIndex];
    if (finished) {
      this.positionSec = Math.max(this.positionSec, finished.endSec);
    }
    if (
      this.abLoopActive &&
      this.abLoopStartSec !== null &&
      this.abLoopEndSec !== null &&
      this.abLoopEndSec > this.abLoopStartSec + AB_LOOP_EPSILON_SEC
    ) {
      const nextSeg = this.ttsSegments[this.ttsSegmentIndex + 1];
      const reachedLoopEnd =
        !nextSeg ||
        this.positionSec >= this.abLoopEndSec - AB_LOOP_EPSILON_SEC ||
        nextSeg.startSec >= this.abLoopEndSec - AB_LOOP_EPSILON_SEC;
      if (reachedLoopEnd) {
        const loopIdx = this.findSegmentIndexForPosition(
          this.ttsSegments,
          "",
          this.abLoopStartSec
        );
        const loopSeg = this.ttsSegments[loopIdx];
        this.ttsSegmentIndex = loopIdx;
        this.positionSec = Math.max(this.abLoopStartSec, loopSeg.startSec);
        this.paragraphId = loopSeg.paragraphId || this.paragraphId;
        this.sentenceId = loopSeg.sentenceId ?? "";
        this.emitProgress();
        this.speakCurrentWebTtsSegment();
        return;
      }
    }
    const nextIdx = this.ttsSegmentIndex + 1;
    if (nextIdx >= this.ttsSegments.length) {
      this.isPlaying = false;
      this.stopWebProgressTicker();
      this.emitProgress();
      this.emitComplete(this.articleId);
      return;
    }
    this.ttsSegmentIndex = nextIdx;
    this.positionSec = this.ttsSegments[nextIdx].startSec;
    this.emitProgress();
    this.speakCurrentWebTtsSegment();
  }

  private async tryReadCachedAudioUrl(articleId: string): Promise<string | null> {
    if (
      !articleId ||
      typeof Audio === "undefined" ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      return null;
    }
    try {
      const bytes = await getMagazineBackend().readBytes(
        `magazine/${articleId}/narration.opus`
      );
      if (!bytes || bytes.byteLength <= 64) {
        return null;
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: "audio/ogg" });
      return URL.createObjectURL(blob);
    } catch {
      return null;
    }
  }

  private bindMediaSession(): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler("play", () => {
        void this.resume();
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        void this.pause();
      });
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number") {
          void this.seekTo({ positionSec: details.seekTime });
        }
      });
    } catch {
      // Ignore partial MediaSession implementations in tests/older webviews.
    }
  }

  async loadAndPlay(options: LoadAndPlayOptions): Promise<void> {
    // Automatically clear A-B loop when switching to a different article
    if (this.articleId && this.articleId !== options.articleId) {
      this.clearAbLoopInternal(false);
    }
    this.articleId = options.articleId;
    this.paragraphId = options.paragraphId;
    this.sentenceId = "";
    this.positionSec = Math.max(0, options.startSec ?? 0);
    if (options.lang) {
      this.currentLang = options.lang;
    }
    if (typeof options.playbackRate === "number") {
      this.playbackRate = clampPlaybackRate(options.playbackRate);
    }
    this.ttsSegments = Array.isArray(options.ttsSegments)
      ? options.ttsSegments
      : [];
    this.sentenceCues = normalizeSentenceCues(options.sentenceCues);

    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.loadAndPlay({
        ...options,
        lang: this.currentLang,
        playbackRate: this.playbackRate,
        ttsSegments: this.ttsSegments,
        sentenceCues: this.sentenceCues,
      });
      this.isPlaying = true;
      return;
    }

    this.disposeAudioEl();
    this.cancelWebSpeech();
    this.stopWebAbLoopGuard();

    if (
      typeof navigator !== "undefined" &&
      "mediaSession" in navigator &&
      typeof MediaMetadata !== "undefined" &&
      options.title
    ) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: options.title,
          artist: "Polyglot Intel",
        });
      } catch {
        // Ignore
      }
    }

    this.bindMediaSession();

    const loadGeneration = ++this.ttsGeneration;
    let mediaSrc: string | null = null;
    const cachedUrl = await this.tryReadCachedAudioUrl(options.articleId);
    if (this.ttsGeneration !== loadGeneration) {
      if (cachedUrl) {
        try {
          URL.revokeObjectURL(cachedUrl);
        } catch {
          // Ignore
        }
      }
      return;
    }

    if (cachedUrl) {
      mediaSrc = cachedUrl;
      this.audioObjectUrl = cachedUrl;
    } else if (
      typeof Audio !== "undefined" &&
      options.filePath &&
      !options.filePath.startsWith("seed://")
    ) {
      mediaSrc = options.filePath;
    }

    if (mediaSrc && typeof Audio !== "undefined") {
      try {
        const audio = new Audio(mediaSrc);
        audio.playbackRate = this.playbackRate;
        try {
          audio.currentTime = this.positionSec;
        } catch {
          // Ignore before metadata load
        }
        this.audioEl = audio;
        this.engine = "media";
        if (this.sentenceCues.length === 0) {
          this.paragraphId = "";
          this.sentenceId = "";
        }

        const fallbackToTtsIfCurrent = () => {
          if (this.audioEl !== audio || !this.isPlaying) return;
          this.stopWebAbLoopGuard();
          if (this.isTtsAvailable() && this.ttsSegments.length > 0) {
            this.startWebTtsPlayback(options.paragraphId, this.positionSec);
          } else {
            this.disposeAudioEl();
            this.engine = "synthetic";
          }
        };

        audio.onerror = () => {
          fallbackToTtsIfCurrent();
        };
        audio.ontimeupdate = () => {
          if (this.audioEl !== audio || !this.isPlaying) return;
          if (Number.isFinite(audio.currentTime) && audio.currentTime >= 0) {
            this.positionSec = audio.currentTime;
          }
          if (this.enforceWebAbLoopIfNeeded()) {
            this.emitProgress();
          }
        };
        audio.onended = () => {
          if (this.audioEl !== audio) return;
          if (this.abLoopActive && this.abLoopStartSec !== null) {
            this.lastAbLoopSeekAtMs = Date.now();
            this.positionSec = this.abLoopStartSec;
            try {
              audio.currentTime = this.abLoopStartSec;
            } catch {
              // Ignore
            }
            const loopPlay = audio.play();
            if (loopPlay && typeof loopPlay.catch === "function") {
              loopPlay.catch(() => {
                fallbackToTtsIfCurrent();
              });
            }
            this.emitProgress();
            return;
          }
          this.isPlaying = false;
          this.stopWebProgressTicker();
          this.stopWebAbLoopGuard();
          this.emitProgress();
          this.emitComplete(this.articleId);
        };

        this.isPlaying = true;
        this.emitProgress();
        this.startWebProgressTicker();
        if (this.abLoopActive) {
          this.startWebAbLoopGuard();
        }

        const playPromise = audio.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            fallbackToTtsIfCurrent();
          });
        }
        return;
      } catch {
        this.disposeAudioEl();
      }
    }

    // Direct Web speechSynthesis fallback when filePath is seed://, empty, or Audio unavailable
    if (this.isTtsAvailable() && this.ttsSegments.length > 0) {
      this.startWebTtsPlayback(options.paragraphId, this.positionSec);
      return;
    }

    // Deterministic synthetic clock fallback for Node/jsdom tests without Web TTS
    this.engine = "synthetic";
    this.isPlaying = true;
    this.emitProgress();
    this.startWebProgressTicker();
  }

  async pause(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.pause();
      this.isPlaying = false;
      return;
    }
    this.isPlaying = false;
    this.audioEl?.pause();
    if (this.engine === "tts") {
      this.cancelWebSpeech();
    }
    this.stopWebProgressTicker();
    this.stopWebAbLoopGuard();
    this.emitProgress();
  }

  async stop(): Promise<void> {
    this.clearAbLoopInternal(false);
    if (Capacitor.isNativePlatform()) {
      if (typeof NativeAudioBridge.stop === "function") {
        await NativeAudioBridge.stop();
      } else {
        await NativeAudioBridge.clearAbLoop?.();
        await NativeAudioBridge.pause();
      }
      this.isPlaying = false;
      return;
    }
    this.isPlaying = false;
    this.stopWebProgressTicker();
    this.stopWebAbLoopGuard();
    this.cancelWebSpeech();
    this.disposeAudioEl();
    this.engine = "idle";
    this.positionSec = 0;
    this.paragraphId = "";
    this.sentenceId = "";
    this.emitProgress();
  }

  async resume(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.resume();
      this.isPlaying = true;
      return;
    }
    if (
      this.abLoopActive &&
      this.abLoopStartSec !== null &&
      this.abLoopEndSec !== null &&
      this.abLoopEndSec > this.abLoopStartSec + AB_LOOP_EPSILON_SEC
    ) {
      if (
        this.positionSec < this.abLoopStartSec ||
        this.positionSec >= this.abLoopEndSec - AB_LOOP_EPSILON_SEC
      ) {
        this.positionSec = this.abLoopStartSec;
        if (this.audioEl) {
          try {
            this.audioEl.currentTime = this.abLoopStartSec;
          } catch {
            // Ignore
          }
        } else if (this.engine === "tts" && this.ttsSegments.length > 0) {
          this.ttsSegmentIndex = this.findSegmentIndexForPosition(
            this.ttsSegments,
            "",
            this.abLoopStartSec
          );
        }
      }
    }
    this.isPlaying = true;
    if (this.engine === "tts" && this.ttsSegments.length > 0) {
      if (this.ttsSegmentIndex >= this.ttsSegments.length) {
        this.ttsSegmentIndex = 0;
        this.positionSec = this.ttsSegments[0].startSec;
      }
      this.emitProgress();
      this.startWebProgressTicker();
      this.speakCurrentWebTtsSegment();
      return;
    }
    if (this.audioEl) {
      this.audioEl.playbackRate = this.playbackRate;
      const p = this.audioEl.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (this.isTtsAvailable() && this.ttsSegments.length > 0) {
            this.startWebTtsPlayback(this.paragraphId, this.positionSec);
          }
        });
      }
    }
    this.emitProgress();
    this.startWebProgressTicker();
    if (this.abLoopActive) {
      this.startWebAbLoopGuard();
    }
  }

  setAbLoop(startSec: number, endSec: number): Promise<void>;
  setAbLoop(options: { startSec: number; endSec: number }): Promise<void>;
  async setAbLoop(
    startOrOptions: number | { startSec: number; endSec: number },
    maybeEndSec?: number
  ): Promise<void> {
    const rawStart =
      typeof startOrOptions === "number"
        ? startOrOptions
        : startOrOptions?.startSec;
    const rawEnd =
      typeof startOrOptions === "number"
        ? maybeEndSec
        : startOrOptions?.endSec;

    if (
      typeof rawStart !== "number" ||
      typeof rawEnd !== "number" ||
      !Number.isFinite(rawStart) ||
      !Number.isFinite(rawEnd)
    ) {
      throw new Error("startSec and endSec must be finite numbers");
    }

    const clampedStart = Number(Math.max(0, rawStart).toFixed(3));
    const clampedEnd = Number(rawEnd.toFixed(3));
    if (clampedEnd <= clampedStart + AB_LOOP_EPSILON_SEC) {
      throw new Error("endSec must be greater than startSec by more than 0.05s");
    }

    this.abLoopActive = true;
    this.abLoopStartSec = clampedStart;
    this.abLoopEndSec = clampedEnd;
    this.lastAbLoopSeekAtMs = 0;

    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.setAbLoop?.({
        startSec: clampedStart,
        endSec: clampedEnd,
      });
      return;
    }

    const currentPos =
      this.engine === "media" &&
      this.audioEl &&
      Number.isFinite(this.audioEl.currentTime)
        ? this.audioEl.currentTime
        : this.positionSec;
    if (
      currentPos < clampedStart ||
      currentPos >= clampedEnd - AB_LOOP_EPSILON_SEC
    ) {
      this.positionSec = clampedStart;
      if (this.engine === "media" && this.audioEl) {
        try {
          this.audioEl.currentTime = clampedStart;
        } catch {
          // Ignore unseekable media stub
        }
      } else if (this.engine === "tts" && this.ttsSegments.length > 0) {
        const targetIdx = this.findSegmentIndexForPosition(
          this.ttsSegments,
          "",
          clampedStart
        );
        this.ttsSegmentIndex = targetIdx;
        const seg = this.ttsSegments[targetIdx];
        this.paragraphId = seg.paragraphId || this.paragraphId;
        this.sentenceId = seg.sentenceId ?? "";
        if (this.isPlaying) {
          this.cancelWebSpeech();
          this.speakCurrentWebTtsSegment();
        }
      }
    }
    if (this.isPlaying && this.engine === "media") {
      this.startWebAbLoopGuard();
    }
    this.emitProgress();
  }

  async clearAbLoop(): Promise<void> {
    this.clearAbLoopInternal(false);
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.clearAbLoop?.();
      return;
    }
    this.emitProgress();
  }

  private clearAbLoopInternal(emit: boolean): void {
    this.abLoopActive = false;
    this.abLoopStartSec = null;
    this.abLoopEndSec = null;
    this.lastAbLoopSeekAtMs = 0;
    this.stopWebAbLoopGuard();
    if (emit) {
      this.emitProgress();
    }
  }

  getAbLoopState(): AbLoopState {
    return {
      active: this.abLoopActive,
      startSec: this.abLoopStartSec,
      endSec: this.abLoopEndSec,
    };
  }

  async seekTo(options: { positionSec: number }): Promise<void> {
    const clamped = Math.max(0, options.positionSec);
    this.positionSec = clamped;
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.seekTo({ positionSec: clamped });
      return;
    }
    if (this.engine === "tts" && this.ttsSegments.length > 0) {
      const targetIdx = this.findSegmentIndexForPosition(
        this.ttsSegments,
        "",
        clamped
      );
      this.ttsSegmentIndex = targetIdx;
      const seg = this.ttsSegments[targetIdx];
      this.paragraphId = seg.paragraphId || this.paragraphId;
      this.sentenceId = seg.sentenceId ?? "";
      this.emitProgress();
      if (this.isPlaying) {
        this.cancelWebSpeech();
        this.speakCurrentWebTtsSegment();
      }
      return;
    }
    if (this.audioEl) {
      try {
        this.audioEl.currentTime = clamped;
      } catch {
        // Ignore unseekable stub media
      }
    }
    this.emitProgress();
  }

  async setPlaybackRate(options: { rate: number }): Promise<void> {
    const clamped = clampPlaybackRate(options.rate);
    this.playbackRate = clamped;
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.setPlaybackRate?.({ rate: clamped });
      return;
    }
    if (this.audioEl) {
      try {
        this.audioEl.playbackRate = clamped;
      } catch {
        // Ignore
      }
    }
    if (this.engine === "tts" && this.isPlaying) {
      this.cancelWebSpeech();
      this.speakCurrentWebTtsSegment();
    }
  }

  async speakText(options: {
    text: string;
    lang: TtsLang;
    rate?: number;
  }): Promise<{ spoken: boolean; reason?: string }> {
    const text = options.text?.trim() ?? "";
    if (!text) {
      return { spoken: false, reason: "empty" };
    }
    const rate = clampPlaybackRate(options.rate ?? this.playbackRate);

    if (Capacitor.isNativePlatform()) {
      if (typeof NativeAudioBridge.speakText === "function") {
        return NativeAudioBridge.speakText({
          text,
          lang: options.lang,
          rate,
        });
      }
      return { spoken: false, reason: "unsupported" };
    }

    if (!this.isTtsAvailable()) {
      return { spoken: false, reason: "unsupported" };
    }

    // Pause active article narration so single-word/sentence speech stays clear
    if (this.isPlaying) {
      await this.pause();
    }

    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = toBcp47Locale(options.lang);
      utterance.rate = rate;
      const voice = this.pickWebVoice(options.lang);
      if (voice) {
        utterance.voice = voice;
      }
      synth.speak(utterance);
      return { spoken: true };
    } catch {
      return { spoken: false, reason: "init_failed" };
    }
  }

  async stopSpeech(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.stopSpeech?.();
      return;
    }
    this.cancelWebSpeech();
  }

  async playAudioBase64(
    base64Data: string,
    mimeType = "audio/ogg"
  ): Promise<boolean> {
    this.stopAudioBase64();
    const cleaned = base64Data?.trim() ?? "";
    if (!cleaned || cleaned === FALLBACK_OPUS_MEMO_BASE64) {
      return false;
    }
    if (typeof Audio === "undefined") {
      return false;
    }
    try {
      let src: string;
      if (
        typeof Blob !== "undefined" &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
      ) {
        const bytes = base64ToUint8(cleaned);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy.buffer], {
          type: mimeType || "audio/ogg",
        });
        src = URL.createObjectURL(blob);
        this.memoAudioObjectUrl = src;
      } else {
        src = `data:${mimeType || "audio/ogg"};base64,${cleaned}`;
      }

      const audio = new Audio(src);
      this.memoAudioEl = audio;
      audio.onended = () => {
        if (this.memoAudioEl === audio) {
          this.stopAudioBase64();
        }
      };
      audio.onerror = () => {
        if (this.memoAudioEl === audio) {
          this.stopAudioBase64();
        }
      };
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === "function") {
        await playPromise;
      }
      return true;
    } catch {
      this.stopAudioBase64();
      return false;
    }
  }

  stopAudioBase64(): void {
    if (this.memoAudioEl) {
      try {
        this.memoAudioEl.onended = null;
        this.memoAudioEl.onerror = null;
        this.memoAudioEl.pause();
      } catch {
        // Ignore
      }
      this.memoAudioEl = null;
    }
    if (this.memoAudioObjectUrl) {
      try {
        URL.revokeObjectURL(this.memoAudioObjectUrl);
      } catch {
        // Ignore
      }
      this.memoAudioObjectUrl = null;
    }
  }

  async getPosition(): Promise<{ positionSec: number; isPlaying: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return NativeAudioBridge.getPosition();
    }
    if (
      this.engine === "media" &&
      this.audioEl &&
      Number.isFinite(this.audioEl.currentTime) &&
      this.audioEl.currentTime > 0
    ) {
      this.positionSec = this.audioEl.currentTime;
    }
    return {
      positionSec: Number(this.positionSec.toFixed(2)),
      isPlaying: this.isPlaying,
    };
  }

  async startVoiceMemo(options: {
    flagId: string;
    maxDurationSec: number;
  }): Promise<{ started: boolean; error?: string }> {
    if (Capacitor.isNativePlatform()) {
      return NativeAudioBridge.startVoiceMemo(options);
    }

    if (this.memoAutoStopTimer !== null) {
      clearTimeout(this.memoAutoStopTimer);
      this.memoAutoStopTimer = null;
    }

    this.activeMemoFlagId = options.flagId;
    this.activeMemoMaxSec = Math.min(10, Math.max(1, options.maxDurationSec || 10));
    this.memoStartedAtMs = Date.now();
    this.memoChunks = [];
    this.activeMemoMimeType = "audio/ogg";

    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    ) {
      // Pause playback so browser mic records cleanly without speaker bleed
      if (this.isPlaying) {
        await this.pause();
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.mediaStream = stream;
        const chosenMime = MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")
          ? "audio/ogg;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
        this.activeMemoMimeType = chosenMime
          ? chosenMime.split(";")[0]
          : "audio/webm";
        const recorder = chosenMime
          ? new MediaRecorder(stream, { mimeType: chosenMime })
          : new MediaRecorder(stream);
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            this.memoChunks.push(ev.data);
          }
        };
        recorder.start(250);
        this.mediaRecorder = recorder;
      } catch (err) {
        this.mediaRecorder = null;
        this.memoStartedAtMs = 0;
        const msg =
          err instanceof Error && err.message
            ? err.message
            : "需要麦克风权限才能录制语音笔记。";
        return { started: false, error: msg };
      }
    }

    this.memoAutoStopTimer = setTimeout(() => {
      if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
        try {
          this.mediaRecorder.stop();
        } catch {
          // Ignore
        }
      }
    }, this.activeMemoMaxSec * 1000);

    return { started: true };
  }

  async stopVoiceMemo(): Promise<{
    filePath: string;
    base64Data: string;
    durationSec: number;
    mimeType?: string;
  }> {
    if (Capacitor.isNativePlatform()) {
      return NativeAudioBridge.stopVoiceMemo();
    }

    if (this.memoAutoStopTimer !== null) {
      clearTimeout(this.memoAutoStopTimer);
      this.memoAutoStopTimer = null;
    }

    const elapsedSec =
      this.memoStartedAtMs > 0
        ? Math.min(
            this.activeMemoMaxSec,
            Math.max(
              0.5,
              Number(((Date.now() - this.memoStartedAtMs) / 1000).toFixed(2))
            )
          )
        : 1.0;

    let base64Data = FALLBACK_OPUS_MEMO_BASE64;
    let mimeType = this.activeMemoMimeType || "audio/ogg";

    if (this.mediaRecorder) {
      const rec = this.mediaRecorder;
      this.mediaRecorder = null;
      if (rec.state === "recording") {
        await new Promise<void>((resolve) => {
          rec.onstop = () => resolve();
          try {
            rec.stop();
          } catch {
            resolve();
          }
        });
      }
      if (rec.mimeType) {
        mimeType = rec.mimeType.split(";")[0] || mimeType;
      }
      if (this.memoChunks.length > 0) {
        try {
          const blob = new Blob(this.memoChunks, { type: mimeType });
          const bytes = new Uint8Array(await blob.arrayBuffer());
          if (bytes.length > 0) {
            base64Data = uint8ToBase64(bytes);
          }
        } catch {
          base64Data = FALLBACK_OPUS_MEMO_BASE64;
        }
      }
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }

    const flagId = this.activeMemoFlagId || `memo-${Date.now()}`;
    const ext = mimeType.includes("mp4")
      ? "m4a"
      : mimeType.includes("webm")
      ? "webm"
      : "opus";
    this.memoStartedAtMs = 0;
    this.memoChunks = [];

    return {
      filePath: `memos/${flagId}.${ext}`,
      base64Data,
      durationSec: elapsedSec,
      mimeType,
    };
  }

  addListener(
    eventName: "onDoubleTapFlag",
    listenerFunc: DoubleTapListener
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "onPlaybackProgress",
    listenerFunc: ProgressListener
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "onPlaybackComplete",
    listenerFunc: CompleteListener
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "onTtsStatus",
    listenerFunc: TtsStatusListener
  ): Promise<{ remove: () => Promise<void> }>;
  async addListener(
    eventName:
      | "onDoubleTapFlag"
      | "onPlaybackProgress"
      | "onPlaybackComplete"
      | "onTtsStatus",
    listenerFunc:
      | DoubleTapListener
      | ProgressListener
      | CompleteListener
      | TtsStatusListener
  ): Promise<{ remove: () => Promise<void> }> {
    if (Capacitor.isNativePlatform()) {
      if (eventName === "onDoubleTapFlag") {
        return NativeAudioBridge.addListener(
          "onDoubleTapFlag",
          listenerFunc as DoubleTapListener
        );
      }
      if (eventName === "onPlaybackProgress") {
        return NativeAudioBridge.addListener(
          "onPlaybackProgress",
          listenerFunc as ProgressListener
        );
      }
      if (eventName === "onPlaybackComplete") {
        return NativeAudioBridge.addListener(
          "onPlaybackComplete",
          listenerFunc as CompleteListener
        );
      }
      return NativeAudioBridge.addListener(
        "onTtsStatus",
        listenerFunc as TtsStatusListener
      );
    }

    if (eventName === "onDoubleTapFlag") {
      const cb = listenerFunc as DoubleTapListener;
      this.doubleTapListeners.add(cb);
      return {
        remove: async () => {
          this.doubleTapListeners.delete(cb);
        },
      };
    }

    if (eventName === "onPlaybackProgress") {
      const cb = listenerFunc as ProgressListener;
      this.progressListeners.add(cb);
      return {
        remove: async () => {
          this.progressListeners.delete(cb);
        },
      };
    }

    if (eventName === "onPlaybackComplete") {
      const cb = listenerFunc as CompleteListener;
      this.completeListeners.add(cb);
      return {
        remove: async () => {
          this.completeListeners.delete(cb);
        },
      };
    }

    const cb = listenerFunc as TtsStatusListener;
    this.ttsStatusListeners.add(cb);
    return {
      remove: async () => {
        this.ttsStatusListeners.delete(cb);
      },
    };
  }

  async setSystemBarTheme(options: {
    theme: "paper" | "ink" | "night";
  }): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      await NativeAudioBridge.setSystemBarTheme?.(options);
    } catch {
      // Best-effort native bar sync
    }
  }

  async moveTaskToBack(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      await NativeAudioBridge.moveTaskToBack?.();
    } catch {
      // Ignore
    }
  }

  async triggerHapticFlagFeedback(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      try {
        await Haptics.impact({ style: ImpactStyle.Light });
        return;
      } catch {
        // Fallback below
      }
    }
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(40);
    }
  }

  emitSimulatedDoubleTapFlag(
    partial?: Partial<ExtendedDoubleTapFlagEvent>
  ): void {
    const pos = partial?.currentPositionSec ?? this.positionSec;
    const resolved = this.resolveActiveIds(pos);
    const evt: ExtendedDoubleTapFlagEvent = {
      articleId: partial?.articleId ?? this.articleId,
      paragraphId:
        partial?.paragraphId !== undefined
          ? partial.paragraphId
          : resolved.paragraphId,
      sentenceId:
        partial?.sentenceId !== undefined
          ? partial.sentenceId
          : resolved.sentenceId,
      currentPositionSec: pos,
      timestampMs: partial?.timestampMs ?? Date.now(),
    };
    for (const cb of this.doubleTapListeners) {
      cb(evt);
    }
  }

  resetForTesting(): void {
    this.stopWebProgressTicker();
    this.stopWebAbLoopGuard();
    this.clearTtsWatchdog();
    this.cancelWebSpeech();
    if (this.memoAutoStopTimer !== null) {
      clearTimeout(this.memoAutoStopTimer);
      this.memoAutoStopTimer = null;
    }
    this.disposeAudioEl();
    this.stopAudioBase64();
    this.mediaRecorder = null;
    this.mediaStream = null;
    this.memoChunks = [];
    this.activeMemoFlagId = "";
    this.activeMemoMimeType = "audio/ogg";
    this.engine = "idle";
    this.articleId = "";
    this.paragraphId = "p1";
    this.sentenceId = "";
    this.positionSec = 0;
    this.isPlaying = false;
    this.playbackRate = 1.0;
    this.currentLang = "en";
    this.sentenceCues = [];
    this.abLoopActive = false;
    this.abLoopStartSec = null;
    this.abLoopEndSec = null;
    this.lastAbLoopSeekAtMs = 0;
    this.ttsSegments = [];
    this.ttsSegmentIndex = 0;
    this.ttsSegmentStartedAtMs = 0;
    this.ttsSegmentStartOffsetSec = 0;
    this.doubleTapListeners.clear();
    this.progressListeners.clear();
    this.completeListeners.clear();
    this.ttsStatusListeners.clear();
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export const nativeAudioBridge = new NativeAudioBridgeService();
