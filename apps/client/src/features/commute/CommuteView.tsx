import { useEffect, useRef, useState, type CSSProperties } from "react";
import { BookOpen, FileText, Headphones, Layers } from "lucide-react";
import { useAppStore, type CommuteSubView } from "@/store/useAppStore";
import { CommuteBlindMode } from "./CommuteBlindMode";
import { CommuteHotzone } from "./CommuteHotzone";
import { FluencyLoopPlayer } from "./FluencyLoopPlayer";
import { FsrsFastDeck } from "./FsrsFastDeck";
import { MorningPulseFeed } from "./MorningPulseFeed";
import { SyntaxXRayReader } from "./SyntaxXRayReader";

export interface CommuteViewProps {
  embeddedMode?: "read" | "standalone";
  onReaderModeChange?: (inReader: boolean) => void;
  onOpenImport?: () => void;
  onNavigateNotes?: () => void;
}

const STANDALONE_TABS: Array<{
  id: CommuteSubView;
  label: string;
  Icon: typeof BookOpen;
}> = [
  { id: "feed", label: "阅读", Icon: BookOpen },
  { id: "reader", label: "正文", Icon: FileText },
  { id: "fast_deck", label: "复习", Icon: Layers },
  { id: "fluency_loop", label: "听读", Icon: Headphones },
];

export function CommuteView({
  embeddedMode = "standalone",
  onReaderModeChange,
  onOpenImport,
  onNavigateNotes,
}: CommuteViewProps = {}) {
  const commuteSubView = useAppStore((s) => s.commuteSubView);
  const setCommuteSubView = useAppStore((s) => s.setCommuteSubView);
  const audioState = useAppStore((s) => s.audioState);
  const isRecordingMemo = useAppStore((s) => s.isRecordingMemo);

  const [audioDockOpen, setAudioDockOpen] = useState(false);
  const [blindModeOpen, setBlindModeOpen] = useState(false);

  const headerRef = useRef<HTMLElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(
    embeddedMode === "read" ? 0 : 48
  );

  const effectiveView: CommuteSubView =
    embeddedMode === "read"
      ? commuteSubView === "reader"
        ? "reader"
        : "feed"
      : commuteSubView;

  // Keep floating player open after starting playback (so pausing doesn't abruptly hide controls)
  useEffect(() => {
    if (audioState.isPlaying || isRecordingMemo) {
      setAudioDockOpen(true);
    }
  }, [audioState.isPlaying, isRecordingMemo]);

  // Close Blind Commute overlay on Android hardware/gesture back before App shell handles it
  useEffect(() => {
    if (typeof window === "undefined" || !blindModeOpen) return;
    const handleAndroidBack = (evt: Event) => {
      evt.preventDefault();
      setBlindModeOpen(false);
    };
    window.addEventListener("yudu:android-back", handleAndroidBack);
    return () => {
      window.removeEventListener("yudu:android-back", handleAndroidBack);
    };
  }, [blindModeOpen]);

  // Inform App shell when entering/exiting full-screen reader
  useEffect(() => {
    onReaderModeChange?.(effectiveView === "reader");
  }, [effectiveView, onReaderModeChange]);

  useEffect(() => {
    return () => {
      onReaderModeChange?.(false);
    };
  }, [onReaderModeChange]);

  useEffect(() => {
    if (embeddedMode === "read") {
      setHeaderHeight(0);
      return;
    }
    const el = headerRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setHeaderHeight(Math.ceil(h));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [embeddedMode, effectiveView]);

  // Show floating 56px audio mini-player ONLY when audio is active/opened or recording
  // Never obstructs the feed at rest, nor the review/fluency tabs
  const showFloatingPlayer =
    (effectiveView === "reader" || effectiveView === "feed") &&
    (audioDockOpen || audioState.isPlaying || isRecordingMemo);

  const bottomOffsetClass =
    embeddedMode === "read" && effectiveView === "feed"
      ? "bottom-[calc(4.25rem+env(safe-area-inset-bottom))]"
      : "bottom-3";

  return (
    <div
      className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]"
      style={
        { "--commute-header-offset": `${headerHeight}px` } as CSSProperties
      }
      data-testid="commute-view"
    >
      {/* Clean compact navigation bar ONLY in standalone mode */}
      {embeddedMode === "standalone" && (
        <header
          ref={headerRef}
          className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/95 backdrop-blur px-4 py-1.5"
        >
          <nav
            className="max-w-[740px] mx-auto grid grid-cols-4 gap-1"
            aria-label="阅读与复习切换"
          >
            {STANDALONE_TABS.map(({ id, label, Icon }) => {
              const active = effectiveView === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setCommuteSubView(id)}
                  data-testid={`commute-tab-${id}`}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center justify-center gap-1.5 h-9 px-2 rounded-xl text-[13px] font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/50"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </header>
      )}

      {/* Main Content */}
      <main>
        {effectiveView === "feed" && (
          <MorningPulseFeed
            onOpenImport={onOpenImport}
            onOpenBlindCommute={() => setBlindModeOpen(true)}
          />
        )}
        {effectiveView === "reader" && (
          <SyntaxXRayReader
            audioDockOpen={audioDockOpen}
            onToggleAudioDock={() => setAudioDockOpen((v) => !v)}
            onOpenAudioDock={() => setAudioDockOpen(true)}
            onNavigateNotes={onNavigateNotes}
          />
        )}
        {effectiveView === "fast_deck" && (
          <div className="max-w-[580px] mx-auto px-5 py-6">
            <FsrsFastDeck />
          </div>
        )}
        {effectiveView === "fluency_loop" && (
          <div className="max-w-[580px] mx-auto px-5 py-6">
            <FluencyLoopPlayer />
          </div>
        )}
      </main>

      {/* Unified Floating 56px Audio Mini-Player + Flag/Memo Capture (hidden when inactive) */}
      <CommuteHotzone
        mode="audio-player"
        hidden={!showFloatingPlayer}
        bottomOffsetClass={bottomOffsetClass}
        onOpenReader={
          effectiveView === "feed"
            ? () => {
                const state = useAppStore.getState();
                if (
                  state.audioState.articleId &&
                  state.audioState.articleId !== state.activeArticleId
                ) {
                  void state.selectArticle(state.audioState.articleId);
                }
                setCommuteSubView("reader");
              }
            : undefined
        }
        onOpenBlindCommute={() => setBlindModeOpen(true)}
        onClose={() => setAudioDockOpen(false)}
      />

      {/* Full-Screen Oversized Blind Commute Listening Mode */}
      <CommuteBlindMode
        open={blindModeOpen}
        onClose={() => setBlindModeOpen(false)}
      />
    </div>
  );
}
