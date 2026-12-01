import { memo, useEffect, useMemo, useRef } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Check, Play } from "lucide-react";
import type { Photo } from "@loft/shared";
import { imgUrl, cacheVer } from "../api";
import { useUser } from "../user";
import { queryPhotos, type PhotoFilter } from "../filter";
import { useGridColumns, type GridGeometry } from "../hooks/useGridColumns";
import { GridSkeleton } from "./skeletons";

interface Props {
  filter: PhotoFilter;
  onOpen: (photos: Photo[], index: number) => void;
  empty?: React.ReactNode;
  /** "day" puts a date header above each day's pictures, the way Photos' library does. */
  groupBy?: "day" | "none";
  selectMode?: boolean;
  selected?: Set<string>;
  /** shiftKey lets the grid extend a range from the last tile touched. */
  onToggleSelect?: (id: string, index: number, shiftKey: boolean) => void;
  /** Reports the visible photos so the parent can drive select-all / range logic and the viewer. */
  onPhotosChange?: (photos: Photo[]) => void;
}

interface Section {
  key: string;
  label: string | null;
  /** Index into the flat `photos` array of this section's first photo. */
  start: number;
  photos: Photo[];
}

const warmed = new Set<string>();
function warmPreview(p: Photo) {
  if (warmed.has(p.id)) return;
  warmed.add(p.id);
  const img = new Image();
  img.decoding = "async";
  img.src = imgUrl.preview(p.id, cacheVer(p));
}

/** Roughly one phone screen at the largest density (4 × 9 tiles). */
const EAGER_TILES = 36;

export const photoTime = (p: Photo) => p.taken_at ?? p.uploaded_at;

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

function sectionize(photos: Photo[], groupBy: "day" | "none"): Section[] {
  if (groupBy === "none") return [{ key: "all", label: null, start: 0, photos }];
  const out: Section[] = [];
  photos.forEach((p, i) => {
    const t = photoTime(p);
    const k = dayKey(t);
    const last = out[out.length - 1];
    if (last && last.key === k) last.photos.push(p);
    else out.push({ key: k, label: dayLabel(t), start: i, photos: [p] });
  });
  return out;
}

export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

interface TileProps {
  photo: Photo;
  index: number;
  ownerInitial?: string;
  selectMode: boolean;
  selectable: boolean;
  checked: boolean;
  onOpen: (index: number) => void;
  onToggle: (id: string, index: number, shiftKey: boolean) => void;
}

/**
 * One square, centre-cropped thumbnail. Memoised: a select-mode click changes
 * one tile's `checked`, and re-rendering thousands of siblings for it is waste.
 */
const Tile = memo(function Tile({
  photo,
  index,
  ownerInitial,
  selectMode,
  selectable,
  checked,
  onOpen,
  onToggle,
}: TileProps) {
  const inert = selectMode && !selectable;
  const isVideo = photo.mime.startsWith("video/");
  return (
    <button
      type="button"
      data-photo-id={photo.id}
      onClick={(e) => (selectMode ? onToggle(photo.id, index, e.shiftKey) : onOpen(index))}
      // Start the viewer's full-size image on touch-down, ~100 ms before the
      // click fires and the viewer mounts.
      onPointerDown={() => {
        if (!selectMode && !isVideo) warmPreview(photo);
      }}
      disabled={inert}
      aria-pressed={selectMode ? checked : undefined}
      aria-label={photo.filename}
      title={inert ? "only its owner can file this one" : undefined}
      className={`group relative block aspect-square w-full overflow-hidden p-0 border-0 bg-paper-deep focus-visible:z-10 ${
        inert ? "cursor-default" : "cursor-pointer"
      }`}
      style={{ borderRadius: 0 }}
    >
      <img
        src={imgUrl.thumb(photo.id, cacheVer(photo))}
        alt=""
        // The first screenful skips the lazy-load queue and asks for top
        // network priority; everything below waits until it nears the viewport.
        loading={index < EAGER_TILES ? "eager" : "lazy"}
        {...(index < EAGER_TILES ? { fetchpriority: "high" } : {})}
        decoding="async"
        draggable={false}
        className="absolute inset-0 w-full h-full object-cover select-none transition-[filter,opacity] duration-150 group-hover:brightness-[1.06]"
        style={{ opacity: inert ? 0.35 : 1 }}
      />

      {isVideo && (
        <span
          aria-hidden
          className="absolute inset-x-0 bottom-0 flex items-end justify-end gap-1 px-1.5 pb-1 pt-5 text-[11px] font-semibold text-white tabular-nums"
          style={{ background: "linear-gradient(to top, rgb(0 0 0 / 0.45), transparent)" }}
        >
          <Play className="w-2.5 h-2.5 mb-[2px] fill-white" strokeWidth={0} />
          {photo.duration_ms ? formatDuration(photo.duration_ms) : null}
        </span>
      )}

      {ownerInitial && (
        <span
          aria-label={`added by ${ownerInitial}`}
          className="absolute bottom-1 left-1 flex items-center justify-center w-[18px] h-[18px] rounded-full text-[10px] font-semibold text-white"
          style={{ background: "rgb(0 0 0 / 0.45)", backdropFilter: "blur(6px)", WebkitBackdropFilter: "blur(6px)" }}
        >
          {ownerInitial}
        </span>
      )}

      {selectMode && checked && (
        <span aria-hidden className="absolute inset-0" style={{ background: "rgb(255 255 255 / 0.28)" }} />
      )}
      {selectMode && selectable && (
        <span
          aria-hidden
          className="absolute bottom-1 right-1 w-[22px] h-[22px] rounded-full flex items-center justify-center"
          style={{
            background: checked ? "rgb(var(--accent))" : "rgb(0 0 0 / 0.2)",
            boxShadow: checked
              ? "0 0 0 1.5px #fff"
              : "inset 0 0 0 1.5px rgb(255 255 255 / 0.95)",
          }}
        >
          {checked && <Check className="w-3.5 h-3.5 text-white" strokeWidth={3} />}
        </span>
      )}
    </button>
  );
});

function SectionGrid({
  section,
  geo,
  tileProps,
}: {
  section: Section;
  geo: GridGeometry;
  tileProps: (p: Photo, index: number) => TileProps;
}) {
  const rows = Math.ceil(section.photos.length / geo.cols);
  const height = rows * geo.tile + (rows - 1) * geo.gap;
  return (
    <section
      // Off-screen days skip layout and paint entirely, which is what keeps a
      // few thousand tiles cheap without a virtualiser. The intrinsic size is
      // exact, so the scrollbar doesn't jump as sections come into view.
      style={{
        contentVisibility: "auto",
        containIntrinsicSize: `auto ${height + (section.label ? 40 : 0)}px`,
      }}
    >
      {section.label && (
        <h3 className="m-0 px-4 md:px-0 pt-4 pb-2 text-[15px] font-semibold text-ink -tracking-[0.01em]">
          {section.label}
        </h3>
      )}
      <div
        className="grid"
        style={{ gridTemplateColumns: `repeat(${geo.cols}, minmax(0, 1fr))`, gap: geo.gap }}
      >
        {section.photos.map((p, i) => {
          const props = tileProps(p, section.start + i);
          return <Tile key={p.id} {...props} />;
        })}
      </div>
    </section>
  );
}

export function PhotoGrid({
  filter,
  onOpen,
  empty,
  groupBy = "none",
  selectMode = false,
  selected,
  onToggleSelect,
  onPhotosChange,
}: Props) {
  const { me, displayNameFor } = useUser();
  const meId = me?.id ?? "";
  const photos = useLiveQuery(
    async () => (meId ? queryPhotos(filter, meId) : []),
    [filter.album_id, filter.year_month, filter.trash, filter.scope, meId],
  );

  const ref = useRef<HTMLDivElement>(null);
  const geo = useGridColumns(ref);

  useEffect(() => {
    if (photos) onPhotosChange?.(photos);
  }, [photos, onPhotosChange]);

  const sections = useMemo(() => (photos ? sectionize(photos, groupBy) : []), [photos, groupBy]);

  // Stable across renders so memoised tiles only re-render when their own data changes.
  const photosRef = useRef<Photo[]>([]);
  photosRef.current = photos ?? [];
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const toggleRef = useRef(onToggleSelect);
  toggleRef.current = onToggleSelect;
  const stableOpen = useMemo(() => (i: number) => openRef.current(photosRef.current, i), []);
  const stableToggle = useMemo(
    () => (id: string, i: number, shift: boolean) => toggleRef.current?.(id, i, shift),
    [],
  );

  const initials = useMemo(() => {
    const m = new Map<string, string>();
    return (ownerId: string) => {
      let v = m.get(ownerId);
      if (!v) {
        v = (displayNameFor(ownerId)[0] ?? "?").toUpperCase();
        m.set(ownerId, v);
      }
      return v;
    };
  }, [displayNameFor]);

  const tileProps = (p: Photo, index: number): TileProps => ({
    photo: p,
    index,
    ownerInitial: p.owner_id && p.owner_id !== meId ? initials(p.owner_id) : undefined,
    selectMode,
    selectable: p.owner_id === meId,
    checked: !!selected?.has(p.id),
    onOpen: stableOpen,
    onToggle: stableToggle,
  });

  let body: React.ReactNode;
  if (!photos || !geo) body = <GridSkeleton cols={geo?.cols ?? 4} gap={geo?.gap ?? 2} />;
  else if (photos.length === 0) body = <div className="px-4 md:px-0">{empty}</div>;
  else
    body = sections.map((s) => (
      <SectionGrid key={s.key} section={s} geo={geo} tileProps={tileProps} />
    ));

  return (
    // Full-bleed on a phone: cancel the shell's 16px gutter so the grid meets
    // the screen edges, the way Photos does.
    <div ref={ref} className="-mx-4 md:mx-0">
      {body}
    </div>
  );
}
