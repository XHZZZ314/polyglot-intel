import { Capacitor, registerPlugin } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import type {
  DoubleTapFlagEvent,
  NativeAudioBridgePlugin,
  PlaybackProgressEvent,
} from "@polyglot-intel/contracts";

export const NativeAudioBridge =
  registerPlugin<NativeAudioBridgePlugin>("NativeAudioBridge");

// Valid ASCII base64 representing a minimal OggS/Opus header stub for offline/jsdom memos.
export const FALLBACK_OPUS_MEMO_BASE64 = "T2dnUwACAAAAAAAAAABPcHVzSGVhZA==";

type DoubleTapListener = (event: DoubleTapFlagEvent) => void;
type ProgressListener = (event: PlaybackProgressEvent) => void;

class NativeAudioBridgeService implements NativeAudioBridgePlugin {
  private audioEl: HTMLAudioElement | null = null;
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private memoAutoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private mediaStream: MediaStream | null = null;
  private memoChunks: Blob[] = [];
  private memoStartedAtMs = 0;
  private activeMemoFlagId = "";
  private activeMemoMaxSec = 10;

  private articleId = "";
  private paragraphId = "p1";
  private positionSec = 0;
  private isPlaying = false;

  private doubleTapListeners = new Set<DoubleTapListener>();
  private progressListeners = new Set<ProgressListener>();

  private emitProgress(): void {
    const evt: PlaybackProgressEvent = {
      articleId: this.articleId,
      positionSec: Number(this.positionSec.toFixed(2)),
      isPlaying: this.isPlaying,
    };
    for (const cb of this.progressListeners) {
      cb(evt);
    }
  }

  private stopWebProgressTicker(): void {
    if (this.progressTimer !== null) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  private startWebProgressTicker(): void {
    this.stopWebProgressTicker();
    this.progressTimer = setInterval(() => {
      if (!this.isPlaying) return;
      if (this.audioEl && Number.isFinite(this.audioEl.currentTime) && this.audioEl.currentTime > 0) {
        this.positionSec = this.audioEl.currentTime;
      } else {
        this.positionSec += 0.25;
      }
      this.emitProgress();
    }, 250);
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

  async loadAndPlay(options: {
    articleId: string;
    paragraphId: string;
    filePath: string;
    startSec?: number;
    title?: string;
  }): Promise<void> {
    this.articleId = options.articleId;
    this.paragraphId = options.paragraphId;
    this.positionSec = Math.max(0, options.startSec ?? 0);

    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.loadAndPlay(options);
      this.isPlaying = true;
      return;
    }

    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl = null;
    }

    if (
      typeof Audio !== "undefined" &&
      options.filePath &&
      !options.filePath.startsWith("seed://")
    ) {
      try {
        const audio = new Audio(options.filePath);
        audio.currentTime = this.positionSec;
        this.audioEl = audio;
        const playPromise = audio.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            // Fall back cleanly to synthetic clock when codec/autoplay is unavailable.
          });
        }
      } catch {
        this.audioEl = null;
      }
    }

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
    this.stopWebProgressTicker();
    this.emitProgress();
  }

  async resume(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.resume();
      this.isPlaying = true;
      return;
    }
    this.isPlaying = true;
    if (this.audioEl) {
      const p = this.audioEl.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => undefined);
      }
    }
    this.emitProgress();
    this.startWebProgressTicker();
  }

  async seekTo(options: { positionSec: number }): Promise<void> {
    const clamped = Math.max(0, options.positionSec);
    this.positionSec = clamped;
    if (Capacitor.isNativePlatform()) {
      await NativeAudioBridge.seekTo({ positionSec: clamped });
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

  async getPosition(): Promise<{ positionSec: number; isPlaying: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return NativeAudioBridge.getPosition();
    }
    if (this.audioEl && Number.isFinite(this.audioEl.currentTime) && this.audioEl.currentTime > 0) {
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
  }): Promise<{ started: boolean }> {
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

    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.mediaStream = stream;
        const mimeType = MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")
          ? "audio/ogg;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : "";
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            this.memoChunks.push(ev.data);
          }
        };
        recorder.start(250);
        this.mediaRecorder = recorder;
      } catch {
        this.mediaRecorder = null;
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
            Math.max(0.5, Number(((Date.now() - this.memoStartedAtMs) / 1000).toFixed(2)))
          )
        : 1.0;

    let base64Data = FALLBACK_OPUS_MEMO_BASE64;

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
      if (this.memoChunks.length > 0) {
        try {
          const blob = new Blob(this.memoChunks, { type: "audio/ogg" });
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
    this.memoStartedAtMs = 0;
    this.memoChunks = [];

    return {
      filePath: `memos/${flagId}.opus`,
      base64Data,
      durationSec: elapsedSec,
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
  async addListener(
    eventName: "onDoubleTapFlag" | "onPlaybackProgress",
    listenerFunc: DoubleTapListener | ProgressListener
  ): Promise<{ remove: () => Promise<void> }> {
    if (Capacitor.isNativePlatform()) {
      if (eventName === "onDoubleTapFlag") {
        return NativeAudioBridge.addListener(
          "onDoubleTapFlag",
          listenerFunc as DoubleTapListener
        );
      }
      return NativeAudioBridge.addListener(
        "onPlaybackProgress",
        listenerFunc as ProgressListener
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

    const cb = listenerFunc as ProgressListener;
    this.progressListeners.add(cb);
    return {
      remove: async () => {
        this.progressListeners.delete(cb);
      },
    };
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

  emitSimulatedDoubleTapFlag(partial?: Partial<DoubleTapFlagEvent>): void {
    const evt: DoubleTapFlagEvent = {
      articleId: partial?.articleId ?? this.articleId,
      paragraphId: partial?.paragraphId ?? this.paragraphId,
      currentPositionSec: partial?.currentPositionSec ?? this.positionSec,
      timestampMs: partial?.timestampMs ?? Date.now(),
    };
    for (const cb of this.doubleTapListeners) {
      cb(evt);
    }
  }

  resetForTesting(): void {
    this.stopWebProgressTicker();
    if (this.memoAutoStopTimer !== null) {
      clearTimeout(this.memoAutoStopTimer);
      this.memoAutoStopTimer = null;
    }
    this.audioEl?.pause();
    this.audioEl = null;
    this.mediaRecorder = null;
    this.mediaStream = null;
    this.memoChunks = [];
    this.articleId = "";
    this.paragraphId = "p1";
    this.positionSec = 0;
    this.isPlaying = false;
    this.doubleTapListeners.clear();
    this.progressListeners.clear();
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

export const nativeAudioBridge = new NativeAudioBridgeService();
