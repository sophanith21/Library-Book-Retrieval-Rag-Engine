import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { useBookReader, useDownloadLink } from "../api/hooks";
import { EmptyState, ErrorNotice, Spinner } from "../components/ui";

const FONT_SIZE_KEY = "libre.readerFontSize";
const MIN_FONT = 0.9;
const MAX_FONT = 1.4;
const FONT_STEP = 0.1;
const SPREAD_BREAKPOINT = 860;
const SLIDE_DURATION_MS = 280;

interface SavedProgress {
  chapter: number;
  page: number;
}

interface TurnShadowState {
  key: number;
  dir: "next" | "prev";
}

function readSavedFontSize(): number {
  try {
    const raw = Number(localStorage.getItem(FONT_SIZE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_FONT && raw <= MAX_FONT) return raw;
  } catch {
    /* ignore */
  }
  return 1.05;
}

function progressKey(bookId: string) {
  return `libre.readerProgress.${bookId}`;
}

function readSavedProgress(bookId: string | undefined): SavedProgress {
  if (!bookId) return { chapter: 1, page: 0 };
  try {
    const raw = localStorage.getItem(progressKey(bookId));
    if (!raw) return { chapter: 1, page: 0 };
    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw) as Partial<SavedProgress>;
      const ch = Math.trunc(Number(parsed.chapter));
      const pg = Math.trunc(Number(parsed.page));
      return {
        chapter: Number.isFinite(ch) && ch >= 1 ? ch : 1,
        page: Number.isFinite(pg) && pg >= 0 ? pg : 0,
      };
    }
    const ch = Math.trunc(Number(raw));
    return { chapter: Number.isFinite(ch) && ch >= 1 ? ch : 1, page: 0 };
  } catch {
    return { chapter: 1, page: 0 };
  }
}

interface LayoutMetrics {
  colWidth: number;
  viewportWidth: number;
  viewportHeight: number;
  gap: number;
  isSpread: boolean;
}

function FullscreenIcon({ exit }: { exit: boolean }) {
  return exit ? (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 3v3a2 2 0 0 1-2 2H3" />
      <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
      <path d="M3 16h3a2 2 0 0 1 2 2v3" />
      <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
    </svg>
  ) : (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8V5a2 2 0 0 1 2-2h3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v3" />
      <path d="M21 16v3a2 2 0 0 1-2 2h-3" />
      <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
    </svg>
  );
}

function ChevronIcon({ dir }: { dir: "prev" | "next" }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {dir === "prev" ? (
        <polyline points="15 18 9 12 15 6" />
      ) : (
        <polyline points="9 18 15 12 9 6" />
      )}
    </svg>
  );
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

export function BookReader() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const saved = readSavedProgress(id);
  const paramChapter = Number(params.get("chapter"));
  const hasExplicitChapter = Number.isFinite(paramChapter) && paramChapter >= 1;
  const chapter = hasExplicitChapter ? Math.trunc(paramChapter) : saved.chapter;

  const [fontSize, setFontSize] = useState<number>(() => readSavedFontSize());
  const [spreadIndex, setSpreadIndex] = useState<number>(() =>
    hasExplicitChapter ? 0 : saved.page,
  );
  const [totalSpreads, setTotalSpreads] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [animateSlide, setAnimateSlide] = useState(false);
  const [turnShadow, setTurnShadow] = useState<TurnShadowState | null>(null);
  const [metrics, setMetrics] = useState<LayoutMetrics>({
    colWidth: 520,
    viewportWidth: 520,
    viewportHeight: 540,
    gap: 32,
    isSpread: false,
  });

  // When turning back from page 1 of a chapter, jump to the last page of the previous chapter.
  const pendingPageTarget = useRef<"first" | "last" | null>(null);
  const shadowKeyRef = useRef(0);
  const shadowTimerRef = useRef<number | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const reader = useBookReader(id, chapter);
  const download = useDownloadLink();

  const hasData = Boolean(reader.data);
  const activeChapter = reader.data?.chapter.chapterNo;
  const totalChapters = reader.data?.totalChapters ?? 0;

  const clearTurnShadow = useCallback(() => {
    if (shadowTimerRef.current !== null) {
      window.clearTimeout(shadowTimerRef.current);
      shadowTimerRef.current = null;
    }
    setTurnShadow(null);
  }, []);

  useEffect(() => clearTurnShadow, [clearTurnShadow]);

  // Sync fullscreen state with native browser Fullscreen API (e.g. Esc key).
  useEffect(() => {
    const onFsChange = () => {
      const nativeFs = document.fullscreenElement === shellRef.current;
      if (!nativeFs) {
        setIsFullscreen((prev) =>
          document.fullscreenEnabled === false ? prev : false,
        );
      } else {
        setIsFullscreen(true);
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const shell = shellRef.current;
    if (!shell) return;

    setAnimateSlide(false);
    clearTurnShadow();
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        setIsFullscreen(false);
      }
      return;
    }

    if (isFullscreen) {
      setIsFullscreen(false);
      return;
    }

    if (shell.requestFullscreen) {
      try {
        await shell.requestFullscreen();
        setIsFullscreen(true);
        return;
      } catch {
        // Fallback to CSS full-viewport overlay if blocked
      }
    }
    setIsFullscreen(true);
  }, [isFullscreen, clearTurnShadow]);

  // Measure the available book stage so columns fit exact integer pixel widths.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const measure = () => {
      const rect = stage.getBoundingClientRect();
      const availW = Math.floor(rect.width);
      const availH = Math.floor(rect.height);
      if (availW < 100 || availH < 100) return;

      const isSpread = availW >= SPREAD_BREAKPOINT;
      const gap = isSpread ? 64 : 32;
      const colWidth = isSpread ? Math.floor((availW - gap) / 2) : availW;
      const viewportWidth = isSpread ? colWidth * 2 + gap : colWidth;

      setMetrics((prev) => {
        if (
          prev.colWidth === colWidth &&
          prev.viewportWidth === viewportWidth &&
          prev.viewportHeight === availH &&
          prev.gap === gap &&
          prev.isSpread === isSpread
        ) {
          return prev;
        }
        setAnimateSlide(false);
        clearTurnShadow();
        return { colWidth, viewportWidth, viewportHeight: availH, gap, isSpread };
      });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [hasData, isFullscreen, clearTurnShadow]);

  // Recalculate total paginated spreads whenever chapter text, font size, or stage size changes.
  useLayoutEffect(() => {
    const el = columnsRef.current;
    if (!el || !reader.data) return;

    const step = metrics.viewportWidth + metrics.gap;
    if (step <= 0) return;

    const total = Math.max(1, Math.ceil((el.scrollWidth - 4) / step));
    setTotalSpreads(total);

    if (pendingPageTarget.current === "last") {
      pendingPageTarget.current = null;
      setSpreadIndex(total - 1);
    } else if (pendingPageTarget.current === "first") {
      pendingPageTarget.current = null;
      setSpreadIndex(0);
    } else {
      setSpreadIndex((prev) => Math.min(prev, total - 1));
    }
  }, [reader.data, fontSize, metrics]);

  const triggerSlideTurn = useCallback(
    (dir: "next" | "prev", to: number) => {
      window.getSelection()?.removeAllRanges();
      setSpreadIndex(to);

      if (prefersReducedMotion()) {
        setAnimateSlide(false);
        clearTurnShadow();
        return;
      }

      setAnimateSlide(true);
      if (shadowTimerRef.current !== null) {
        window.clearTimeout(shadowTimerRef.current);
      }
      shadowKeyRef.current += 1;
      setTurnShadow({ key: shadowKeyRef.current, dir });
      shadowTimerRef.current = window.setTimeout(() => {
        shadowTimerRef.current = null;
        setTurnShadow(null);
      }, SLIDE_DURATION_MS + 60);
    },
    [clearTurnShadow],
  );

  const goToChapter = useCallback(
    (next: number, target: "first" | "last" = "first") => {
      setAnimateSlide(false);
      clearTurnShadow();
      const clamped = Math.max(1, next);
      pendingPageTarget.current = target;
      if (target === "first") setSpreadIndex(0);
      setParams(
        (prev) => {
          const updated = new URLSearchParams(prev);
          if (clamped === 1) updated.delete("chapter");
          else updated.set("chapter", String(clamped));
          return updated;
        },
        { replace: true },
      );
    },
    [setParams, clearTurnShadow],
  );

  const turnNext = useCallback(() => {
    if (!activeChapter) return;
    if (spreadIndex < totalSpreads - 1) {
      triggerSlideTurn("next", spreadIndex + 1);
    } else if (activeChapter < totalChapters) {
      goToChapter(activeChapter + 1, "first");
    }
  }, [activeChapter, spreadIndex, totalSpreads, totalChapters, triggerSlideTurn, goToChapter]);

  const turnPrev = useCallback(() => {
    if (!activeChapter) return;
    if (spreadIndex > 0) {
      triggerSlideTurn("prev", spreadIndex - 1);
    } else if (activeChapter > 1) {
      goToChapter(activeChapter - 1, "last");
    }
  }, [activeChapter, spreadIndex, triggerSlideTurn, goToChapter]);

  // Persist reading progress (chapter + page) per book.
  useEffect(() => {
    if (!id || !activeChapter) return;
    try {
      localStorage.setItem(
        progressKey(id),
        JSON.stringify({ chapter: activeChapter, page: spreadIndex }),
      );
    } catch {
      /* ignore */
    }
  }, [id, activeChapter, spreadIndex]);

  const changeFontSize = (delta: number) => {
    setAnimateSlide(false);
    clearTurnShadow();
    setFontSize((prev) => {
      const next =
        Math.round(Math.min(MAX_FONT, Math.max(MIN_FONT, prev + delta)) * 100) /
        100;
      try {
        localStorage.setItem(FONT_SIZE_KEY, String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // Keyboard shortcuts: Arrows / PageUp / PageDown / Space flip pages; F toggles fullscreen; Esc exits fallback fullscreen.
  useEffect(() => {
    if (!activeChapter) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        turnPrev();
      } else if (
        e.key === "ArrowRight" ||
        e.key === "PageDown" ||
        e.key === " "
      ) {
        e.preventDefault();
        turnNext();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        void toggleFullscreen();
      } else if (
        e.key === "Escape" &&
        isFullscreen &&
        !document.fullscreenElement
      ) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeChapter, turnNext, turnPrev, toggleFullscreen, isFullscreen]);

  const chapterContent = useMemo(() => {
    if (!reader.data) return null;
    const { title, author, chapter: ch } = reader.data;
    return (
      <>
        <header className="reader-chapter-head">
          <p className="muted small">
            {title} · {author}
          </p>
          <h1>{ch.title}</h1>
        </header>
        {ch.paragraphs.map((p, idx) => (
          <p key={idx}>{p}</p>
        ))}
      </>
    );
  }, [reader.data]);

  if (reader.isPending) {
    return (
      <div className="page page-narrow">
        <Spinner label="Opening book" />
      </div>
    );
  }

  if (reader.isError) {
    return (
      <div className="page page-narrow">
        {id && (
          <Link to={`/books/${encodeURIComponent(id)}`} className="back-link">
            ← Back to book
          </Link>
        )}
        {reader.error instanceof ApiError && reader.error.status === 404 ? (
          <EmptyState title="Book not available to read">
            {reader.error.message}. <Link to="/">Back to the catalogue</Link>
          </EmptyState>
        ) : (
          <ErrorNotice
            error={reader.error}
            onRetry={() => void reader.refetch()}
          />
        )}
      </div>
    );
  }

  const data = reader.data;
  const current = data.chapter;
  const canPrev = spreadIndex > 0 || current.chapterNo > 1;
  const canNext =
    spreadIndex < totalSpreads - 1 || current.chapterNo < data.totalChapters;
  const step = metrics.viewportWidth + metrics.gap;
  const pageOffset = spreadIndex * step;
  const totalPagesInChapter = metrics.isSpread
    ? totalSpreads * 2
    : totalSpreads;
  const pageLabel = metrics.isSpread
    ? `Pages ${spreadIndex * 2 + 1}–${spreadIndex * 2 + 2} of ${totalPagesInChapter}`
    : `Page ${spreadIndex + 1} of ${totalSpreads}`;

  const onDownload = () => {
    download.mutate(data.bookId, {
      onSuccess: (link) => {
        window.location.href = link.url;
      },
    });
  };

  return (
    <div
      ref={shellRef}
      className={`reader-shell${isFullscreen ? " is-fullscreen" : ""}`}
    >
      {isFullscreen ? (
        <button
          type="button"
          className="reader-fs-exit"
          onClick={() => void toggleFullscreen()}
          aria-label="Exit fullscreen"
          title="Exit fullscreen (Esc or F)"
        >
          <FullscreenIcon exit />
        </button>
      ) : (
        <div className="reader-topbar">
          <Link
            to={`/books/${encodeURIComponent(data.bookId)}`}
            className="back-link"
          >
            ← {data.title}
          </Link>
          <div className="reader-controls">
            <button
              type="button"
              className="btn btn-ghost btn-small reader-fs-btn"
              onClick={() => void toggleFullscreen()}
              aria-label="Enter fullscreen"
              title="Fullscreen (F)"
            >
              <FullscreenIcon exit={false} />
            </button>
            <select
              className="input reader-chapter-select"
              aria-label="Jump to chapter"
              value={current.chapterNo}
              onChange={(e) => goToChapter(Number(e.target.value), "first")}
            >
              {data.chapters.map((c) => (
                <option key={c.chapterNo} value={c.chapterNo}>
                  {c.chapterNo}. {c.title}
                </option>
              ))}
            </select>
            <div className="reader-font-controls" aria-label="Text size">
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => changeFontSize(-FONT_STEP)}
                disabled={fontSize <= MIN_FONT}
                title="Smaller text"
                aria-label="Smaller text"
              >
                A−
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => changeFontSize(FONT_STEP)}
                disabled={fontSize >= MAX_FONT}
                title="Larger text"
                aria-label="Larger text"
              >
                A+
              </button>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={onDownload}
              disabled={download.isPending}
            >
              {download.isPending ? "Preparing…" : "Download EPUB"}
            </button>
          </div>
        </div>
      )}

      {download.isError && !isFullscreen && (
        <ErrorNotice error={download.error} />
      )}

      <div
        className={`reader-book${metrics.isSpread ? " is-spread" : ""}${
          reader.isPlaceholderData ? " stale" : ""
        }`}
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            touchStartRef.current = {
              x: e.touches[0].clientX,
              y: e.touches[0].clientY,
            };
          }
        }}
        onTouchEnd={(e) => {
          const start = touchStartRef.current;
          touchStartRef.current = null;
          if (!start || e.changedTouches.length !== 1) return;
          if (window.getSelection()?.toString()) return;
          const dx = e.changedTouches[0].clientX - start.x;
          const dy = e.changedTouches[0].clientY - start.y;
          if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) {
            if (dx < 0) turnNext();
            else turnPrev();
          }
        }}
      >
        {canPrev && (
          <button
            type="button"
            className="reader-chevron reader-chevron-prev"
            onClick={turnPrev}
            aria-label="Previous page"
            title="Previous page (←)"
          >
            <ChevronIcon dir="prev" />
          </button>
        )}

        <div ref={stageRef} className="reader-stage">
          <div
            className="reader-viewport-wrap"
            style={{
              width: `${metrics.viewportWidth}px`,
              height: `${metrics.viewportHeight}px`,
            }}
          >
            <div
              className="reader-viewport"
              style={{
                width: `${metrics.viewportWidth}px`,
                height: `${metrics.viewportHeight}px`,
              }}
            >
              <div
                ref={columnsRef}
                className={`reader-columns${animateSlide ? " is-sliding" : ""}`}
                style={{
                  width: `${metrics.viewportWidth}px`,
                  height: `${metrics.viewportHeight}px`,
                  columnWidth: `${metrics.colWidth}px`,
                  columnGap: `${metrics.gap}px`,
                  fontSize: `${fontSize}rem`,
                  transform: `translate3d(-${pageOffset}px, 0, 0)`,
                }}
              >
                {chapterContent}
              </div>
            </div>

            {turnShadow && (
              <div
                key={turnShadow.key}
                className={`reader-turn-shadow shadow-${turnShadow.dir}`}
                aria-hidden="true"
                onAnimationEnd={(e) => {
                  if (e.target === e.currentTarget) clearTurnShadow();
                }}
              />
            )}
          </div>
        </div>

        {canNext && (
          <button
            type="button"
            className="reader-chevron reader-chevron-next"
            onClick={turnNext}
            aria-label="Next page"
            title="Next page (→)"
          >
            <ChevronIcon dir="next" />
          </button>
        )}
      </div>

      <footer className="reader-bottombar" aria-label="Reading progress">
        <span className="muted small reader-status">
          {pageLabel} · Section {current.chapterNo} of {data.totalChapters}
        </span>
      </footer>
    </div>
  );
}
