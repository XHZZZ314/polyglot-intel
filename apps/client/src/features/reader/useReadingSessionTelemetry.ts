import { useEffect, useRef } from "react";
import type { CoreLang, StudyBundle } from "@polyglot-intel/contracts";
import * as api from "@/lib/api";
import { isWorkerReachableConfigured } from "@/lib/appSettings";

function countBundleWords(bundle: StudyBundle | null | undefined, lang: CoreLang): number {
  if (!bundle) return 0;
  let total = 0;
  for (const para of bundle.paragraphs) {
    for (const sent of para.sentences) {
      if (lang === "ja") {
        // Approximate Japanese reading units (~2.2 chars per word equivalent)
        const clean = sent.rawText.replace(/\s+/g, "");
        total += Math.max(1, Math.round(clean.length / 2.2));
      } else {
        const words = sent.rawText.trim().split(/\s+/).filter(Boolean);
        total += words.length;
      }
    }
  }
  return total;
}

export function useReadingSessionTelemetry(params: {
  bundle: StudyBundle | null | undefined;
  coreLang: CoreLang;
  audioPlaying: boolean;
  isOffline: boolean;
  completed?: boolean;
}) {
  const { bundle, coreLang, audioPlaying, isOffline, completed = false } = params;
  const activeSecRef = useRef(0);
  const lastInteractionRef = useRef(Date.now());
  const audioPlayingRef = useRef(audioPlaying);
  const flushedRef = useRef(false);

  audioPlayingRef.current = audioPlaying;

  useEffect(() => {
    if (!bundle) return;
    activeSecRef.current = 0;
    lastInteractionRef.current = Date.now();
    flushedRef.current = false;

    const markActive = () => {
      lastInteractionRef.current = Date.now();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("pointerdown", markActive, { passive: true });
      window.addEventListener("keydown", markActive, { passive: true });
      window.addEventListener("scroll", markActive, { passive: true });
    }

    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      if (audioPlayingRef.current) return;
      if (Date.now() - lastInteractionRef.current > 15_000) return;
      activeSecRef.current += 1;
    }, 1000);

    const flush = (isCompleted: boolean) => {
      if (flushedRef.current) return;
      const secs = activeSecRef.current;
      if (secs < 10) return;
      if (isOffline || !isWorkerReachableConfigured()) return;
      const words = countBundleWords(bundle, coreLang);
      if (words <= 0) return;
      flushedRef.current = true;
      void api
        .postReadingSessionTelemetry({
          article_id: bundle.articleId,
          lang: coreLang,
          words_read: words,
          active_reading_sec: secs,
          audio_playing: false,
          completed: isCompleted,
        })
        .catch(() => undefined);
    };

    return () => {
      clearInterval(timer);
      if (typeof window !== "undefined") {
        window.removeEventListener("pointerdown", markActive);
        window.removeEventListener("keydown", markActive);
        window.removeEventListener("scroll", markActive);
      }
      flush(completed);
    };
  }, [bundle?.articleId, coreLang, isOffline, completed]);
}
