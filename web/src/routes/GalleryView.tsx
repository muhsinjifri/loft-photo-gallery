import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { CheckSquare, FolderPlus, Minus, Plus } from "lucide-react";
import type { Photo } from "@loft/shared";
import type { PhotoFilter } from "../filter";
import { PhotoGrid } from "../components/PhotoGrid";
import { Viewer } from "../components/Viewer";
import { UploadButton } from "../components/Upload";
import { EmptyState } from "../components/EmptyState";
import { AlbumPicker } from "../components/AlbumPicker";
import { useUser } from "../user";
import { setGridZoom, useGridZoom, ZOOM_TARGETS } from "../hooks/useGridColumns";

interface Props {
  filter: PhotoFilter;
  title: string;
  /** Extra factual context after the item count — e.g. who an album is shared with. */
  subtitle?: string;
  /** "day" adds Photos-style date headers. Albums and Trash read better as one block. */
  groupBy?: "day" | "none";
  emptyKind?:
    | "photos"
    | "album"
    | "trash"
    | "month"
    | "albums"
    | "offline"
    | "upload";
  emptyTitle?: string;
  emptySub?: string;
  rightSlot?: ReactNode;
  hideUpload?: boolean;
  uploadAlbumId?: string | null;
}

function countLine(rows: Photo[] | null): string | null {
  if (!rows || rows.length === 0) return null;
  const videos = rows.filter((p) => p.mime.startsWith("video/")).length;
  const photos = rows.length - videos;
  const fmt = (n: number, one: string, many: string) =>
    `${n.toLocaleString()} ${n === 1 ? one : many}`;
  return [photos ? fmt(photos, "photo", "photos") : null, videos ? fmt(videos, "video", "videos") : null]
    .filter(Boolean)
    .join(" · ");
}

function ZoomControl() {
  const level = useGridZoom();
  return (
    <div className="segmented" role="group" aria-label="Thumbnail size">
      <button
        type="button"
        aria-label="Smaller thumbnails"
        disabled={level === 0}
        onClick={() => setGridZoom(level - 1)}
        className="!px-2 disabled:opacity-30"
      >
        <Minus className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        aria-label="Larger thumbnails"
        disabled={level === ZOOM_TARGETS.length - 1}
        onClick={() => setGridZoom(level + 1)}
        className="!px-2 disabled:opacity-30"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export function GalleryView({
  filter,
  title,
  subtitle,
  groupBy = "none",
  emptyKind = "photos",
  emptyTitle,
  emptySub,
  rightSlot,
  hideUpload = false,
  uploadAlbumId = null,
}: Props) {
  const { me } = useUser();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [rows, setRows] = useState<Photo[] | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  // Read inside callbacks, so a ref spares them from re-binding on every sync.
  const visibleRef = useRef<Photo[]>([]);
  const lastIndexRef = useRef<number | null>(null);

  const onPhotosChange = useCallback((r: Photo[]) => {
    visibleRef.current = r;
    setRows(r);
  }, []);

  /* ---------- viewer state lives in the URL (?p=<id>) ---------- */
  // That is what makes the phone's Back gesture close the viewer instead of
  // leaving the app, and lets a refresh land back on the same picture.
  const openId = params.get("p");
  const openIndex = openId && rows ? rows.findIndex((p) => p.id === openId) : -1;
  const pushedViewer = (location.state as { viewer?: boolean } | null)?.viewer === true;

  const withPhoto = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(params);
      if (id) next.set("p", id);
      else next.delete("p");
      return next;
    },
    [params],
  );

  const openPhoto = useCallback(
    (_photos: Photo[], index: number) => {
      const p = visibleRef.current[index];
      if (p) setParams(withPhoto(p.id), { state: { viewer: true } });
    },
    [setParams, withPhoto],
  );

  const changePhoto = useCallback(
    (index: number) => {
      const p = visibleRef.current[index];
      if (p) setParams(withPhoto(p.id), { replace: true, state: location.state });
    },
    [setParams, withPhoto, location.state],
  );

  const closeViewer = useCallback(() => {
    if (pushedViewer) {
      // Going back restores the scroll position saved with the grid's history
      // entry — where you were when you opened the viewer — and would yank the
      // grid away from the tile the viewer just closed onto. Keep it where it is.
      const y = window.scrollY;
      history.scrollRestoration = "manual";
      window.addEventListener(
        "popstate",
        () =>
          requestAnimationFrame(() => {
            window.scrollTo(0, y);
            history.scrollRestoration = "auto";
          }),
        { once: true },
      );
      navigate(-1);
    } else setParams(withPhoto(null), { replace: true });
  }, [pushedViewer, navigate, setParams, withPhoto]);

  // The open picture left this view (deleted elsewhere, album un-shared…).
  useEffect(() => {
    if (openId && rows && openIndex === -1) setParams(withPhoto(null), { replace: true });
  }, [openId, rows, openIndex, setParams, withPhoto]);

  /* ---------- header ---------- */
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  /* ---------- selection ---------- */
  const exitSelect = useCallback(() => {
    setSelectMode(false);
    setSelected(new Set());
    lastIndexRef.current = null;
  }, []);

  useEffect(() => {
    if (!selectMode) return;
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === "Escape") exitSelect();
      if ((e.key === "a" || e.key === "A") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSelected(
          new Set(visibleRef.current.filter((p) => p.owner_id === me?.id).map((p) => p.id)),
        );
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectMode, exitSelect, me?.id]);

  const toggleSelect = useCallback(
    (id: string, index: number, shiftKey: boolean) => {
      // Read the anchor BEFORE queueing the update and capture it in the closure.
      // setSelected's updater runs at render time, not synchronously, so if the
      // ref were read inside it we'd have already overwritten it below and every
      // shift-click would collapse to `last === index` — i.e. a plain toggle.
      const last = lastIndexRef.current;
      lastIndexRef.current = index;
      setSelected((prev) => {
        const next = new Set(prev);
        if (shiftKey && last !== null && last !== index) {
          // Range select: everything between the two tiles that is actually mine.
          const [lo, hi] = last < index ? [last, index] : [index, last];
          for (let i = lo; i <= hi; i++) {
            const p = visibleRef.current[i];
            if (p && p.owner_id === me?.id) next.add(p.id);
          }
        } else if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
    },
    [me?.id],
  );

  // Offer "remove from album" only when everything selected already shares one.
  const selectedIds = Array.from(selected);
  const commonAlbumId = (() => {
    const sel = visibleRef.current.filter((p) => selected.has(p.id));
    if (sel.length === 0) return null;
    const first = sel[0].album_id;
    return sel.every((p) => p.album_id === first) ? first : null;
  })();

  const canSelect = !filter.trash && !!rows?.length;
  const meta = [countLine(rows), subtitle].filter(Boolean).join(" · ");

  return (
    <>
      <header
        className={`
          relative z-20 pb-3
          md:sticky md:top-0 md:-mx-7 lg:-mx-9 md:px-7 lg:px-9 md:-mt-6 md:pt-4
          transition-shadow duration-200
          ${scrolled ? "md:material md:hairline-b" : ""}
        `}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-title1 font-bold m-0 text-ink truncate">
              {selectMode
                ? selected.size
                  ? `${selected.size} selected`
                  : "Select items"
                : title}
            </h2>
            <p className="m-0 mt-0.5 text-footnote text-ink-fade truncate min-h-[18px]">{meta}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!selectMode && (
              <div className="hidden md:flex items-center gap-2">
                {rightSlot}
                {!!rows?.length && <ZoomControl />}
              </div>
            )}
            {canSelect &&
              (selectMode ? (
                <button type="button" className="btn" onClick={exitSelect}>
                  Cancel
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn hidden md:inline-flex"
                    onClick={() => setSelectMode(true)}
                  >
                    <CheckSquare className="w-4 h-4" /> Select
                  </button>
                  <button
                    type="button"
                    className="md:hidden text-[16px] text-accent px-1 active:opacity-50"
                    onClick={() => setSelectMode(true)}
                  >
                    Select
                  </button>
                </>
              ))}
            {!hideUpload && !selectMode && (
              <>
                <span className="hidden md:inline-flex">
                  <UploadButton albumId={uploadAlbumId} />
                </span>
                <span className="md:hidden inline-flex">
                  <UploadButton albumId={uploadAlbumId} iconOnly />
                </span>
              </>
            )}
          </div>
        </div>
        {rightSlot && !selectMode && <div className="md:hidden mt-2.5 flex items-center gap-2">{rightSlot}</div>}
      </header>

      <PhotoGrid
        filter={filter}
        groupBy={groupBy}
        selectMode={selectMode}
        selected={selected}
        onToggleSelect={toggleSelect}
        onPhotosChange={onPhotosChange}
        onOpen={openPhoto}
        empty={
          <EmptyState kind={emptyKind} title={emptyTitle ?? "nothing here yet"} sub={emptySub} />
        }
      />

      <AnimatePresence>
        {selectMode && (
          // Centred by a flex wrapper, not translate-x: framer writes its own
          // inline transform for `y`, which would wipe out a Tailwind translate.
          <div
            key="selectbar"
            className="fixed z-[90] inset-x-0 flex justify-center pointer-events-none bottom-[calc(env(safe-area-inset-bottom,0px)_+_64px)] md:bottom-6"
          >
          <motion.div
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 24, opacity: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 36 }}
            className="material pointer-events-auto flex items-center gap-3 rounded-xl border border-line px-2.5 py-2 shadow-lift"
          >
            <span className="text-footnote text-ink-soft pl-1.5 whitespace-nowrap tabular-nums">
              {selected.size === 0 ? "Tap to select" : `${selected.size} selected`}
            </span>
            <button
              type="button"
              className="btn btn-primary inline-flex items-center gap-1.5"
              disabled={selected.size === 0}
              onClick={() => setPickerOpen(true)}
            >
              <FolderPlus className="w-4 h-4" /> Add to album
            </button>
          </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AlbumPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        photoIds={selectedIds}
        currentAlbumId={commonAlbumId}
        onDone={exitSelect}
      />

      <AnimatePresence>
        {rows && openIndex >= 0 && (
          <Viewer
            key="viewer"
            photos={rows}
            index={openIndex}
            onIndexChange={changePhoto}
            onClose={closeViewer}
          />
        )}
      </AnimatePresence>
    </>
  );
}
