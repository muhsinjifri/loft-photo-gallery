import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useGesture } from "@use-gesture/react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  X,
  ChevronLeft,
  ChevronRight,
  Download,
  Trash2,
  Info,
  Undo2,
  FolderPlus,
  Share,
  Loader2,
} from "lucide-react";
import type { Photo } from "@loft/shared";
import { api, imgUrl, cacheVer } from "../api";
import { db } from "../db";
import { useUser } from "../user";
import { AlbumPicker } from "./AlbumPicker";

/*
 * The lightbox. Deliberately dark in both themes — a photograph is judged
 * against black — so colours here are fixed white-on-black, not theme tokens.
 *
 * Layout: one horizontal track holds the previous, current and next slides side
 * by side. A swipe moves the track under the finger and settles on a neighbour,
 * the way Photos pages; zoom and pan apply only to the current slide.
 */

interface Props {
  photos: Photo[];
  index: number;
  onIndexChange: (i: number) => void;
  onClose: () => void;
}

const MAX_ZOOM = 6;
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_MS = 280;
const SPRING = { type: "spring", stiffness: 320, damping: 36, restDelta: 0.5 } as const;
const HERO_SPRING = { type: "spring", stiffness: 420, damping: 40, restDelta: 0.5 } as const;
/**
 * Same spring for scale values. restDelta is in the value's own units: 0.5 is
 * half a pixel for a translate but half the whole range for a scale, and would
 * make the animation snap to its end on the first frame.
 */
const HERO_SCALE_SPRING = { ...HERO_SPRING, restDelta: 0.001, restSpeed: 0.001 } as const;
const SCALE_SPRING = { ...SPRING, restDelta: 0.001, restSpeed: 0.001 } as const;

/** The grid tile a photo was opened from (PhotoGrid marks each with data-photo-id). */
function findTile(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-photo-id="${CSS.escape(id)}"]`);
}

/* ---------------------------------------------------------------- helpers */

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const photoTime = (p: Photo) => p.taken_at ?? p.uploaded_at;

function formatDay(ts: number): string {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function formatFull(ts: number | null): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** The picture's on-screen box at scale 1: fitted inside the stage, aspect kept. */
function fitBox(p: Photo, W: number, H: number): { w: number; h: number } | null {
  if (!p.width || !p.height || p.width <= 0 || p.height <= 0 || !W || !H) return null;
  const s = Math.min(W / p.width, H / p.height);
  return { w: p.width * s, h: p.height * s };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Takes the element itself (from a callback ref), not a RefObject: Radix's
 * Portal mounts its children after the first commit, so a ref read in an
 * effect is still null and would never be observed.
 */
function useElementSize(el: HTMLElement | null) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!el) return;
    const set = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return size;
}

/* ------------------------------------------------------------------ slide */

/**
 * The thumbnail the grid already downloaded paints instantly; the 2048px
 * preview fades in over it once decoded, so opening a picture never shows a
 * blank frame.
 */
function PhotoImage({ photo, W, H }: { photo: Photo; W: number; H: number }) {
  const [loaded, setLoaded] = useState(false);
  const box = fitBox(photo, W, H);
  const v = cacheVer(photo);
  return (
    <div
      className="relative"
      style={box ? { width: box.w, height: box.h } : { width: "100%", height: "100%" }}
    >
      <img
        src={imgUrl.thumb(photo.id, v)}
        alt=""
        aria-hidden
        draggable={false}
        className="absolute inset-0 w-full h-full object-contain select-none pointer-events-none"
      />
      <img
        src={imgUrl.preview(photo.id, v)}
        alt={photo.filename}
        draggable={false}
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={(e) => {
          const el = e.currentTarget;
          const fallback = imgUrl.orig(photo.id);
          if (!el.src.endsWith(fallback)) el.src = fallback;
        }}
        className="absolute inset-0 w-full h-full object-contain select-none pointer-events-none transition-opacity duration-200"
        style={{ opacity: loaded ? 1 : 0 }}
      />
    </div>
  );
}

interface SlideProps {
  photo: Photo;
  /** Position on the track, in slide widths from `base`. */
  pos: number;
  W: number;
  H: number;
  active: boolean;
  /** Only the current slide gets the live zoom/pan/dismiss values. */
  motionValues?: {
    x: MotionValue<number>;
    y: MotionValue<number>;
    scale: MotionValue<number>;
    dismissY: MotionValue<number>;
    dismissScale: MotionValue<number>;
    heroX: MotionValue<number>;
    heroY: MotionValue<number>;
    heroScale: MotionValue<number>;
    heroClip: MotionValue<string>;
  };
}

function Slide({ photo, pos, W, H, active, motionValues }: SlideProps) {
  const isVideo = photo.mime.startsWith("video/");
  const mv = motionValues;
  return (
    <div
      className="absolute top-0 flex items-center justify-center overflow-hidden"
      style={{ left: pos * W, width: W, height: H }}
      aria-hidden={!active}
    >
      <motion.div
        className="w-full h-full flex items-center justify-center"
        style={mv ? { y: mv.dismissY, scale: mv.dismissScale } : undefined}
      >
        {/* Hero layer: grows the picture out of its grid tile on open, and back into it on close. */}
        <motion.div
          className="w-full h-full flex items-center justify-center"
          style={
            mv ? { x: mv.heroX, y: mv.heroY, scale: mv.heroScale, clipPath: mv.heroClip } : undefined
          }
        >
        <motion.div
          className="w-full h-full flex items-center justify-center will-change-transform"
          style={mv ? { x: mv.x, y: mv.y, scale: mv.scale } : undefined}
        >
          {isVideo && active ? (
            // Inset on a phone so the native controls clear the top bar and toolbar.
            <div className="w-full h-full flex items-center justify-center pt-14 pb-[calc(56px+env(safe-area-inset-bottom,0px))] md:p-0">
            <video
              key={photo.id}
              src={imgUrl.orig(photo.id)}
              // The grid thumbnail is already on the device; the 1 MB preview
              // would compete with the video's own first bytes.
              poster={imgUrl.thumb(photo.id, cacheVer(photo))}
              controls
              autoPlay
              playsInline
              preload="auto"
              className="max-w-full max-h-full"
            />
            </div>
          ) : (
            <PhotoImage photo={photo} W={W} H={H} />
          )}
        </motion.div>
        </motion.div>
      </motion.div>
    </div>
  );
}

/* -------------------------------------------------------------- filmstrip */

function Filmstrip({
  photos,
  index,
  onPick,
}: {
  photos: Photo[];
  index: number;
  onPick: (i: number) => void;
}) {
  const activeRef = useRef<HTMLButtonElement>(null);
  // Windowed: a library of thousands would otherwise mount thousands of <img>s.
  const lo = Math.max(0, index - 40);
  const hi = Math.min(photos.length, index + 41);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [index]);

  if (photos.length < 2) return null;
  return (
    <div className="flex justify-center">
      <div
        className="flex items-center gap-[2px] overflow-x-auto max-w-full md:max-w-[min(720px,90%)] px-[50%] md:px-0 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {photos.slice(lo, hi).map((p, k) => {
          const i = lo + k;
          const active = i === index;
          return (
            <button
              key={p.id}
              ref={active ? activeRef : undefined}
              type="button"
              onClick={() => onPick(i)}
              aria-label={`Show ${p.filename}`}
              aria-current={active || undefined}
              className="shrink-0 overflow-hidden transition-[width,opacity,margin] duration-200"
              style={{
                width: active ? 44 : 30,
                height: 44,
                margin: active ? "0 4px" : 0,
                opacity: active ? 1 : 0.7,
                borderRadius: 3,
              }}
            >
              <img
                src={imgUrl.thumb(p.id, cacheVer(p))}
                alt=""
                loading="lazy"
                draggable={false}
                className="w-full h-full object-cover"
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- info */

function InfoList({ photo }: { photo: Photo }) {
  const { partner, displayNameFor } = useUser();
  const album = useLiveQuery(
    async () => (photo.album_id ? (await db.albums.get(photo.album_id)) ?? null : null),
    [photo.album_id],
  );
  const exif = useMemo(() => {
    if (!photo.exif_json) return null;
    try {
      return JSON.parse(photo.exif_json) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, [photo.exif_json]);

  const camera = exif
    ? [exif.Make, exif.Model].filter((x) => typeof x === "string" && x).join(" ")
    : "";
  const lens = exif && typeof exif.LensModel === "string" ? exif.LensModel : "";
  const exposure = (() => {
    if (!exif) return "";
    const parts: string[] = [];
    const f = Number(exif.FNumber);
    if (f) parts.push(`ƒ${f % 1 ? f.toFixed(1) : f}`);
    const t = Number(exif.ExposureTime);
    if (t) parts.push(t >= 1 ? `${t}s` : `1/${Math.round(1 / t)}s`);
    const iso = Number(exif.ISO);
    if (iso) parts.push(`ISO ${iso}`);
    const fl = Number(exif.FocalLengthIn35mmFormat ?? exif.FocalLength);
    if (fl) parts.push(`${Math.round(fl)}mm`);
    return parts.join("  ·  ");
  })();

  const rows: [string, ReactNode][] = [
    ["Taken", formatFull(photo.taken_at)],
    ["Added", formatFull(photo.uploaded_at)],
    ["File", photo.filename],
    [
      "Size",
      `${photo.width && photo.height ? `${photo.width} × ${photo.height}  ·  ` : ""}${formatBytes(photo.size)}`,
    ],
  ];
  if (camera) rows.push(["Camera", camera]);
  if (lens) rows.push(["Lens", lens]);
  if (exposure) rows.push(["Exposure", exposure]);
  if (album) rows.push(["Album", album.name]);
  if (partner) rows.push(["Added by", displayNameFor(photo.owner_id)]);

  return (
    <dl className="m-0 flex flex-col gap-3 text-[13px]">
      {rows.map(([k, v]) => (
        <div key={k} className="flex flex-col gap-0.5 min-w-0">
          <dt style={{ color: "rgb(255 255 255 / 0.5)" }}>{k}</dt>
          <dd className="m-0 break-words" style={{ color: "rgb(255 255 255 / 0.92)" }}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/* --------------------------------------------------------------- controls */

function ChromeButton({
  label,
  onClick,
  children,
  active,
  disabled,
}: {
  label: string;
  onClick?: () => void;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center justify-center w-10 h-10 md:w-9 md:h-9 rounded-full transition-colors disabled:opacity-35 hover:bg-white/15 active:bg-white/25"
      style={{
        color: active ? "rgb(10 132 255)" : "#fff",
      }}
    >
      {children}
    </button>
  );
}

/* ----------------------------------------------------------------- viewer */

export function Viewer({ photos, index, onIndexChange, onClose }: Props) {
  const photo = photos[index];
  const isVideo = photo?.mime.startsWith("video/") ?? false;
  const { me, displayNameFor } = useUser();
  // Only the uploader may delete or restore, even inside a shared album. The
  // server enforces this too — what follows is affordance, not security.
  const mine = !!photo && !!me && photo.owner_id === me.id;

  const [chrome, setChrome] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [albumPickerOpen, setAlbumPickerOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [shareState, setShareState] = useState<"idle" | "loading" | "ready">("idle");

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const attachStage = useCallback((el: HTMLDivElement | null) => {
    stageRef.current = el;
    setStageEl(el);
  }, []);
  const { w: W, h: H } = useElementSize(stageEl);

  /* ----- track: slides sit at (i - base) * W; the track slides under them ----- */
  // `base` keeps translate values small. It only moves on a long jump (filmstrip),
  // where an instant cut is expected anyway.
  const [base, setBase] = useState(index);
  const trackX = useMotionValue(0);
  const animatingRef = useRef(false);

  useLayoutEffect(() => {
    if (!W) return;
    if (Math.abs(index - base) > 20) {
      setBase(index);
      return;
    }
    if (!animatingRef.current) trackX.set(-(index - base) * W);
  }, [index, base, W, trackX]);

  /* ----- zoom / pan / dismiss for the current slide ----- */
  const scale = useMotionValue(1);
  const panX = useMotionValue(0);
  const panY = useMotionValue(0);
  const dismissY = useMotionValue(0);
  const dismissScale = useTransform(dismissY, [0, 600], [1, 0.7]);
  /** 0 → 1 as the viewer opens, 1 → 0 as it closes into a tile. */
  const intro = useMotionValue(0);
  const backdrop = useTransform([dismissY, intro], ([d, i]: number[]) =>
    Math.max(0, 1 - d / 350) * i,
  );
  const chromeFade = useTransform([dismissY, intro], ([d, i]: number[]) =>
    Math.max(0, 1 - d / 60) * i,
  );
  const heroX = useMotionValue(0);
  const heroY = useMotionValue(0);
  const heroScale = useMotionValue(1);
  // Crops the picture to the tile's square while it is tile-sized, so it
  // grows out of (and shrinks into) exactly the thumbnail's shape. In the
  // hero layer's own, unscaled px; 0 = no crop.
  const clipX = useMotionValue(0);
  const clipY = useMotionValue(0);
  const heroClip = useTransform([clipX, clipY], ([x, y]: number[]) =>
    x > 0.5 || y > 0.5 ? `inset(${Math.max(0, y)}px ${Math.max(0, x)}px)` : "none",
  );
  /** Whole-viewer opacity: only used when there's no tile to zoom from or to. */
  const rootOpacity = useMotionValue(1);

  const box = photo ? (fitBox(photo, W, H) ?? { w: W, h: H }) : { w: W, h: H };
  const clampPan = useCallback(
    (x: number, y: number, s: number) => {
      const mx = Math.max(0, (box.w * s - W) / 2);
      const my = Math.max(0, (box.h * s - H) / 2);
      return [clamp(x, -mx, mx), clamp(y, -my, my)] as const;
    },
    [box.w, box.h, W, H],
  );

  const resetZoom = useCallback(
    (instant = false) => {
      if (instant) {
        scale.set(1);
        panX.set(0);
        panY.set(0);
      } else {
        animate(scale, 1, SCALE_SPRING);
        animate(panX, 0, SPRING);
        animate(panY, 0, SPRING);
      }
      setZoomed(false);
    },
    [scale, panX, panY],
  );

  /** Zoom so the point under (cx, cy) — relative to the stage centre — stays put. */
  const zoomAt = useCallback(
    (cx: number, cy: number, s: number) => {
      const [x, y] = clampPan(cx * (1 - s), cy * (1 - s), s);
      animate(scale, s, SCALE_SPRING);
      animate(panX, x, SPRING);
      animate(panY, y, SPRING);
      setZoomed(true);
    },
    [clampPan, scale, panX, panY],
  );

  useEffect(() => {
    resetZoom(true);
    dismissY.set(0);
    setShareState("idle");
  }, [photo?.id, resetZoom, dismissY]);

  /* ----- hero: zoom out of the grid tile on open, back into it on close ----- */
  /** Transform that makes the current slide's picture cover `rect` (a tile). */
  const heroFrom = (rect: DOMRect) => {
    const st = stageRef.current?.getBoundingClientRect();
    if (!st || !W || !photo) return null;
    const b = fitBox(photo, W, H) ?? { w: W, h: H };
    const s = Math.max(rect.width / b.w, rect.height / b.h);
    return {
      x: rect.left + rect.width / 2 - (st.left + st.width / 2),
      y: rect.top + rect.height / 2 - (st.top + st.height / 2),
      s,
      // The layer is W×H; keep only the tile-sized middle of it visible.
      cx: Math.max(0, (W - rect.width / s) / 2),
      cy: Math.max(0, (H - rect.height / s) / 2),
    };
  };

  // Seeded during render, not in an effect: framer writes motion values to the
  // DOM on the next frame, so values set after mount would paint one frame of
  // the full-size picture before it jumped down to the tile.
  const introSeeded = useRef(false);
  const heroOpened = useRef(false);
  if (!introSeeded.current && W > 0 && photo) {
    introSeeded.current = true;
    const tile = findTile(photo.id);
    const from = tile ? heroFrom(tile.getBoundingClientRect()) : null;
    if (from) {
      heroX.set(from.x);
      heroY.set(from.y);
      heroScale.set(from.s);
      clipX.set(from.cx);
      clipY.set(from.cy);
      heroOpened.current = true;
    } else {
      rootOpacity.set(0);
    }
  }
  useEffect(() => {
    if (!W || !introSeeded.current) return;
    animate(intro, 1, { duration: 0.25, ease: [0.32, 0.72, 0, 1] });
    if (heroOpened.current) {
      animate(heroX, 0, HERO_SPRING);
      animate(heroY, 0, HERO_SPRING);
      animate(heroScale, 1, HERO_SCALE_SPRING);
      animate(clipX, 0, HERO_SPRING);
      animate(clipY, 0, HERO_SPRING);
    } else {
      animate(rootOpacity, 1, { duration: 0.2 });
    }
    // Once: the intro runs when the stage is first measured.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [W > 0]);

  const closingRef = useRef(false);
  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const tile = photo ? findTile(photo.id) : null;
    if (!tile || !stageRef.current) {
      onClose();
      return;
    }
    // Paged far from where it was opened: bring that tile on screen first,
    // behind the viewer, so there's somewhere to land.
    let r = tile.getBoundingClientRect();
    // Fully clear of the sticky header and the phone's tab bar, or it lands
    // half-hidden.
    if (r.top < 72 || r.bottom > window.innerHeight - 90) {
      tile.scrollIntoView({ block: "center" });
      r = tile.getBoundingClientRect();
    }
    const to = heroFrom(r);
    if (!to) {
      onClose();
      return;
    }
    // A swipe-down may already have moved and shrunk the picture.
    const d = dismissY.get();
    const ds = dismissScale.get() || 1;
    resetZoom();
    setChrome(false);
    animate(intro, 0, { duration: 0.22 });
    // Wait for all three: position settles sooner than scale (different rest
    // thresholds), and closing on the first would cut the shrink short.
    Promise.all([
      animate(heroX, to.x / ds, HERO_SPRING),
      animate(heroScale, to.s / ds, HERO_SCALE_SPRING),
      animate(heroY, (to.y - d) / ds, HERO_SPRING),
      animate(clipX, to.cx, HERO_SPRING),
      animate(clipY, to.cy, HERO_SPRING),
    ]).then(() => {
      rootOpacity.set(0);
      onClose();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo, onClose, W, H]);

  /* ----- navigation ----- */
  // The slide being animated towards, before the parent has committed it. A
  // second press mid-animation commits that step immediately and carries on
  // from it, so holding an arrow key pages briskly instead of dropping presses.
  const pendingRef = useRef<number | null>(null);
  const slideAnimRef = useRef<{ stop: () => void } | null>(null);
  const slideTo = useCallback(
    (i: number, viaSwipe = false) => {
      if (!W) return;
      const from = pendingRef.current ?? index;
      if (i < 0 || i >= photos.length || i === from) {
        if (pendingRef.current === null) animate(trackX, -(index - base) * W, SPRING);
        return;
      }
      if (pendingRef.current !== null) {
        slideAnimRef.current?.stop();
        onIndexChange(pendingRef.current);
      }
      pendingRef.current = i;
      animatingRef.current = true;
      if (scale.get() > 1.01) resetZoom();
      // A swipe hands over momentum, so it settles on a spring; a key or arrow
      // press is a short, decisive tween.
      const ctrl = animate(
        trackX,
        -(i - base) * W,
        viaSwipe ? { ...SPRING, stiffness: 380 } : { duration: 0.26, ease: [0.32, 0.72, 0, 1] },
      );
      slideAnimRef.current = ctrl;
      ctrl.then(() => {
        if (pendingRef.current !== i) return; // superseded by a later press
        pendingRef.current = null;
        animatingRef.current = false;
        onIndexChange(i);
      });
    },
    [W, photos.length, index, base, trackX, scale, resetZoom, onIndexChange],
  );
  /** A direct jump (filmstrip): drop any slide in flight, then cut to `i`. */
  const jumpTo = useCallback(
    (i: number) => {
      slideAnimRef.current?.stop();
      pendingRef.current = null;
      animatingRef.current = false;
      // Settle the track now; the index effect only runs if `i` is a change.
      if (W && Math.abs(i - base) <= 20) trackX.set(-(i - base) * W);
      onIndexChange(i);
    },
    [onIndexChange, W, base, trackX],
  );
  const goPrev = useCallback(() => slideTo((pendingRef.current ?? index) - 1), [slideTo, index]);
  const goNext = useCallback(() => slideTo((pendingRef.current ?? index) + 1), [slideTo, index]);

  // Warm the cache for the neighbours, so paging never waits on the network.
  useEffect(() => {
    for (const d of [1, -1, 2, -2]) {
      const p = photos[index + d];
      if (p && !p.mime.startsWith("video/")) {
        const img = new Image();
        img.decoding = "async";
        img.src = imgUrl.preview(p.id, cacheVer(p));
      }
    }
  }, [index, photos]);

  /* ----- keyboard ----- */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // The album picker puts a text input above the viewer, and this listener is
      // on window — without this guard, typing a name would page through photos
      // and "a"/Delete would fire mid-word.
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (albumPickerOpen || confirmDelete) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "i" || e.key === "I") {
        setInfoOpen((v) => !v);
      } else if (e.key === "a" || e.key === "A") {
        if (mine && !photo?.deleted_at) setAlbumPickerOpen(true);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        // `mine` must be in the dep array below, or the partner's photo stays
        // deletable by keyboard even with the button hidden.
        if (mine && !photo?.deleted_at) setConfirmDelete(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goPrev, goNext, photo?.deleted_at, mine, albumPickerOpen, confirmDelete]);

  /* ----- gestures ----- */
  const lastTapRef = useRef(0);
  const tapTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
  }, []);

  const centreOffset = (clientX: number, clientY: number) => {
    const r = stageRef.current!.getBoundingClientRect();
    return [clientX - r.left - r.width / 2, clientY - r.top - r.height / 2] as const;
  };

  const toggleZoomAt = (clientX: number, clientY: number) => {
    if (isVideo) return;
    if (scale.get() > 1.01) resetZoom();
    else {
      const [cx, cy] = centreOffset(clientX, clientY);
      zoomAt(cx, cy, DOUBLE_TAP_ZOOM);
    }
  };

  type DragMemo = { axis: "x" | "y" | null; px: number; py: number; zoomed: boolean; skip: boolean };

  useGesture(
    {
      onDrag: ({ first, last, tap, movement: [mx, my], velocity: [vx, vy], direction: [dx, dy], event, xy, pinching, cancel, memo }) => {
        if (pinching) {
          cancel();
          return memo;
        }
        const pe = event as PointerEvent;
        const target = event.target as HTMLElement | null;

        if (first) {
          // Leave the native video controls (the bottom strip) alone.
          let skip = false;
          if (target?.tagName === "VIDEO") {
            const r = target.getBoundingClientRect();
            if (r.bottom - xy[1] < 64) skip = true;
          }
          memo = {
            axis: null,
            px: panX.get(),
            py: panY.get(),
            zoomed: scale.get() > 1.01,
            skip,
          } satisfies DragMemo;
        }
        const m = memo as DragMemo;
        if (!m || m.skip) return m;

        if (tap) {
          if (pe.pointerType === "mouse" || target?.tagName === "VIDEO") return m;
          const now = Date.now();
          if (now - lastTapRef.current < DOUBLE_TAP_MS) {
            if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
            lastTapRef.current = 0;
            toggleZoomAt(xy[0], xy[1]);
          } else {
            lastTapRef.current = now;
            tapTimerRef.current = window.setTimeout(() => setChrome((c) => !c), DOUBLE_TAP_MS);
          }
          return m;
        }

        // Zoomed: pan, with any pointer.
        if (m.zoomed) {
          const s = scale.get();
          const [x, y] = clampPan(m.px + mx, m.py + my, s);
          panX.set(x);
          panY.set(y);
          return m;
        }

        // At scale 1 a mouse doesn't swipe — the arrows and keys do that.
        if (pe.pointerType === "mouse" || animatingRef.current) return m;

        if (!m.axis) {
          if (Math.abs(mx) + Math.abs(my) < 8) return m;
          m.axis = Math.abs(mx) > Math.abs(my) ? "x" : "y";
        }

        const rest = -(index - base) * W;
        if (m.axis === "x") {
          const atEdge = (mx > 0 && index === 0) || (mx < 0 && index === photos.length - 1);
          trackX.set(rest + (atEdge ? mx * 0.25 : mx));
          if (last) {
            const far = Math.abs(mx) > W * 0.22;
            const flick = Math.abs(vx) > 0.35 && Math.abs(mx) > 24;
            if ((far || flick) && !atEdge) slideTo(mx < 0 ? index + 1 : index - 1, true);
            else animate(trackX, rest, SPRING);
          }
        } else {
          dismissY.set(Math.max(0, my) + Math.min(0, my) * 0.2);
          if (last) {
            if (my > 110 || (vy > 0.5 && dy > 0 && my > 30)) {
              requestClose();
            } else {
              if (my < -50 || (vy > 0.5 && dy < 0)) setInfoOpen(true);
              animate(dismissY, 0, SPRING);
            }
          }
        }
        void dx;
        return m;
      },

      onPinch: ({ first, last, origin: [ox, oy], offset: [s], memo, event }) => {
        if (isVideo) return memo;
        if (event.cancelable) event.preventDefault();
        const [cx, cy] = centreOffset(ox, oy);
        if (first) {
          memo = { s0: scale.get(), px: panX.get(), py: panY.get(), cx, cy };
        }
        const m = memo as { s0: number; px: number; py: number; cx: number; cy: number };
        // The image point that was under the fingers when the pinch began stays
        // under them: q = (c0 - pan0) / s0, and pan = c - s * q.
        const qx = (m.cx - m.px) / m.s0;
        const qy = (m.cy - m.py) / m.s0;
        scale.set(s);
        panX.set(cx - s * qx);
        panY.set(cy - s * qy);
        setZoomed(s > 1.01);
        if (last) {
          if (s <= 1.01) resetZoom();
          else {
            const [x, y] = clampPan(panX.get(), panY.get(), s);
            animate(panX, x, SPRING);
            animate(panY, y, SPRING);
          }
        }
        return m;
      },

      onWheel: ({ event, delta: [ddx, ddy], movement: [mx, my], last }) => {
        if (event.ctrlKey) return; // trackpad pinch — handled by onPinch
        if (scale.get() > 1.01) {
          if (event.cancelable) event.preventDefault();
          const [x, y] = clampPan(panX.get() - ddx, panY.get() - ddy, scale.get());
          panX.set(x);
          panY.set(y);
          return;
        }
        // Two-finger horizontal trackpad swipe pages, as in Photos on the Mac.
        if (last && Math.abs(mx) > 60 && Math.abs(mx) > Math.abs(my) * 1.5) {
          if (mx > 0) goNext();
          else goPrev();
        }
      },
    },
    {
      target: stageRef,
      eventOptions: { passive: false },
      drag: { filterTaps: true },
      pinch: {
        scaleBounds: { min: 1, max: MAX_ZOOM },
        rubberband: true,
        from: () => [scale.get(), 0],
      },
    },
  );

  /* ----- actions ----- */
  async function handleDelete() {
    if (!photo || !mine) return;
    const id = photo.id;
    await api.deletePhoto(id);
    setConfirmDelete(false);
    // Move off it first; the row then drops out of the list underneath.
    if (photos.length > 1) onIndexChange(index < photos.length - 1 ? index + 1 : index - 1);
    else onClose();
    await db.photos.update(id, { deleted_at: Date.now() });
  }

  async function handleRestore() {
    if (!photo || !mine) return;
    const id = photo.id;
    await api.restorePhoto(id);
    if (photos.length > 1) onIndexChange(index < photos.length - 1 ? index + 1 : index - 1);
    else onClose();
    await db.photos.update(id, { deleted_at: null });
  }

  function download() {
    if (!photo) return;
    const a = document.createElement("a");
    a.href = imgUrl.orig(photo.id);
    a.download = photo.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const canShareFiles = useMemo(() => {
    try {
      return (
        typeof navigator !== "undefined" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [new File([""], "x.jpg", { type: "image/jpeg" })] })
      );
    } catch {
      return false;
    }
  }, []);

  // The fetched original is kept so a second tap can share instantly: Safari
  // drops the tap's user activation if the download takes too long, and then
  // refuses navigator.share — the retry has the file in hand.
  const shareFileRef = useRef<{ id: string; file: File } | null>(null);
  async function share() {
    if (!photo) return;
    if (!canShareFiles) return download();
    try {
      let file = shareFileRef.current?.id === photo.id ? shareFileRef.current.file : null;
      if (!file) {
        setShareState("loading");
        const res = await fetch(imgUrl.orig(photo.id), { credentials: "same-origin" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        file = new File([blob], photo.filename, { type: photo.mime || blob.type });
        shareFileRef.current = { id: photo.id, file };
      }
      await navigator.share({ files: [file] });
      setShareState("idle");
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === "NotAllowedError") setShareState("ready");
      else if (name === "AbortError") setShareState("idle");
      else {
        console.error(e);
        setShareState("idle");
        download();
      }
    }
  }

  if (!photo) return null;

  const when = photoTime(photo);
  const ownerNote = !mine ? displayNameFor(photo.owner_id) : null;
  // ±2, not ±1: during rapid paging the track can run one step ahead of the
  // committed index, and that slide must already be there.
  const slides = [index - 2, index - 1, index, index + 1, index + 2].filter(
    (i) => i >= 0 && i < photos.length,
  );

  const deleteControl = photo.deleted_at ? (
    mine ? (
      <ChromeButton label="Restore" onClick={handleRestore}>
        <Undo2 className="w-[19px] h-[19px]" />
      </ChromeButton>
    ) : null
  ) : mine ? (
    <ChromeButton label="Move to trash" onClick={() => setConfirmDelete(true)}>
      <Trash2 className="w-[19px] h-[19px]" />
    </ChromeButton>
  ) : null;

  return (
    <Dialog.Root open onOpenChange={(o) => !o && requestClose()}>
      <Dialog.Portal>
        <Dialog.Content
          forceMount
          asChild
          aria-describedby={undefined}
          onPointerDownOutside={(e) => e.preventDefault()}
          // Radix would focus the first button (the ← arrow) and paint a focus
          // ring on it the moment the viewer opens.
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <motion.div
            exit={{ opacity: 0, transition: { duration: 0.18 } }}
            className="fixed inset-0 z-[100] flex text-white select-none"
            style={{ overscrollBehavior: "contain", opacity: rootOpacity }}
          >
            <motion.div aria-hidden className="absolute inset-0 bg-black" style={{ opacity: backdrop }} />
            <Dialog.Title className="sr-only">{photo.filename}</Dialog.Title>

            {/* ---------- main column ---------- */}
            <div className="relative flex-1 min-w-0 group/stage">
              {/* Stage. Full-bleed on a phone; inset between the bars on desktop. */}
              <div
                ref={attachStage}
                className="absolute inset-x-0 top-0 bottom-0 md:top-14 md:bottom-[68px] overflow-hidden"
                style={{ touchAction: "none" }}
                onDoubleClick={(e) => toggleZoomAt(e.clientX, e.clientY)}
                onClick={() => {
                  if (shareState === "ready") setShareState("idle");
                }}
              >
                {W > 0 && (
                  <motion.div className="absolute inset-0" style={{ x: trackX }}>
                    {slides.map((i) => (
                      <Slide
                        key={photos[i].id}
                        photo={photos[i]}
                        pos={i - base}
                        W={W}
                        H={H}
                        active={i === index}
                        motionValues={
                          i === index
                            ? { x: panX, y: panY, scale, dismissY, dismissScale, heroX, heroY, heroScale, heroClip }
                            : undefined
                        }
                      />
                    ))}
                  </motion.div>
                )}
              </div>

              {/* Desktop paging arrows */}
              {!zoomed && (
                <>
                  {index > 0 && (
                    <button
                      type="button"
                      onClick={goPrev}
                      aria-label="Previous"
                      className="hidden md:flex absolute left-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 items-center justify-center rounded-full opacity-0 group-hover/stage:opacity-100 focus-visible:opacity-100 transition-opacity bg-white/15 hover:bg-white/25 text-white"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                  )}
                  {index < photos.length - 1 && (
                    <button
                      type="button"
                      onClick={goNext}
                      aria-label="Next"
                      className="hidden md:flex absolute right-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 items-center justify-center rounded-full opacity-0 group-hover/stage:opacity-100 focus-visible:opacity-100 transition-opacity bg-white/15 hover:bg-white/25 text-white"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  )}
                </>
              )}

              {/* ---------- top bar ---------- */}
              <motion.header
                className="absolute top-0 inset-x-0 z-20"
                style={{ opacity: chromeFade }}
              >
                <motion.div
                  animate={{ opacity: chrome ? 1 : 0, y: chrome ? 0 : -8 }}
                  transition={{ duration: 0.2 }}
                  className={`flex items-center gap-1 px-1.5 md:px-3 h-14 ${chrome ? "" : "pointer-events-none"}`}
                  style={{
                    paddingTop: "env(safe-area-inset-top, 0px)",
                    boxSizing: "content-box",
                    background:
                      "linear-gradient(to bottom, rgb(0 0 0 / 0.55), rgb(0 0 0 / 0.25) 70%, transparent)",
                  }}
                >
                  <ChromeButton label="Close" onClick={requestClose}>
                    <ChevronLeft className="w-6 h-6 md:hidden" />
                    <X className="w-5 h-5 hidden md:block" />
                  </ChromeButton>

                  <div className="flex-1 min-w-0 text-center leading-tight">
                    <div className="text-[15px] font-semibold truncate">{formatDay(when)}</div>
                    <div className="text-[12px] truncate" style={{ color: "rgb(255 255 255 / 0.6)" }}>
                      {formatTime(when)}
                      {ownerNote ? ` · ${ownerNote}` : ""}
                    </div>
                  </div>

                  {/* Desktop actions */}
                  <div className="hidden md:flex items-center gap-0.5">
                    <ChromeButton label="Info (i)" active={infoOpen} onClick={() => setInfoOpen((v) => !v)}>
                      <Info className="w-[19px] h-[19px]" />
                    </ChromeButton>
                    {mine && !photo.deleted_at && (
                      <ChromeButton label="Add to album (a)" onClick={() => setAlbumPickerOpen(true)}>
                        <FolderPlus className="w-[19px] h-[19px]" />
                      </ChromeButton>
                    )}
                    <ChromeButton label="Download original" onClick={download}>
                      <Download className="w-[19px] h-[19px]" />
                    </ChromeButton>
                    {deleteControl ??
                      (!photo.deleted_at && (
                        // Disabled with an explanation on desktop, where hover can
                        // teach the rule; hidden on touch, where a dead button is
                        // just confusing.
                        <Tooltip.Root>
                          <Tooltip.Trigger asChild>
                            <span
                              aria-disabled="true"
                              className="inline-flex items-center justify-center w-9 h-9 opacity-35 cursor-not-allowed"
                            >
                              <Trash2 className="w-[19px] h-[19px]" />
                            </span>
                          </Tooltip.Trigger>
                          <Tooltip.Portal>
                            <Tooltip.Content
                              side="bottom"
                              sideOffset={6}
                              className="z-[200] px-2 py-1 rounded-md text-[12px] text-white"
                              style={{ background: "rgb(50 50 52 / 0.96)" }}
                            >
                              only {displayNameFor(photo.owner_id)} can delete this
                            </Tooltip.Content>
                          </Tooltip.Portal>
                        </Tooltip.Root>
                      ))}
                  </div>
                  {/* Balances the close button so the title stays centred on a phone. */}
                  <span className="w-10 md:hidden" aria-hidden />
                </motion.div>
              </motion.header>

              {/* ---------- bottom: filmstrip + phone toolbar ---------- */}
              <motion.footer
                className="absolute bottom-0 inset-x-0 z-20"
                style={{ opacity: chromeFade }}
              >
                <motion.div
                  animate={{ opacity: chrome ? 1 : 0, y: chrome ? 0 : 8 }}
                  transition={{ duration: 0.2 }}
                  className={chrome ? "" : "pointer-events-none"}
                  style={{
                    paddingBottom: "env(safe-area-inset-bottom, 0px)",
                    background:
                      "linear-gradient(to top, rgb(0 0 0 / 0.6), rgb(0 0 0 / 0.3) 70%, transparent)",
                  }}
                >
                  <AnimatePresence>
                    {shareState === "ready" && (
                      <motion.div
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        className="md:hidden mx-auto mb-1 w-max px-3 py-1.5 rounded-full text-[13px]"
                        style={{ background: "rgb(255 255 255 / 0.16)" }}
                      >
                        Ready — tap Share again
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* On a phone a video's own scrubber needs the room. */}
                  <div className={isVideo ? "hidden md:block" : undefined}>
                    <Filmstrip photos={photos} index={index} onPick={jumpTo} />
                  </div>

                  <div className="md:hidden flex items-center justify-around h-12 px-2">
                    <ChromeButton label="Share" onClick={share} disabled={shareState === "loading"}>
                      {shareState === "loading" ? (
                        <Loader2 className="w-[21px] h-[21px] animate-spin" />
                      ) : (
                        <Share className="w-[21px] h-[21px]" />
                      )}
                    </ChromeButton>
                    <ChromeButton label="Info" active={infoOpen} onClick={() => setInfoOpen((v) => !v)}>
                      <Info className="w-[21px] h-[21px]" />
                    </ChromeButton>
                    {mine && !photo.deleted_at ? (
                      <ChromeButton label="Add to album" onClick={() => setAlbumPickerOpen(true)}>
                        <FolderPlus className="w-[21px] h-[21px]" />
                      </ChromeButton>
                    ) : null}
                    {deleteControl}
                  </div>
                </motion.div>
              </motion.footer>

              {/* ---------- phone info sheet ---------- */}
              <AnimatePresence>
                {infoOpen && (
                  <motion.section
                    key="sheet"
                    initial={{ y: "100%" }}
                    animate={{ y: 0 }}
                    exit={{ y: "100%" }}
                    transition={{ type: "spring", stiffness: 420, damping: 40 }}
                    drag="y"
                    dragConstraints={{ top: 0, bottom: 0 }}
                    dragElastic={{ top: 0, bottom: 0.6 }}
                    onDragEnd={(_, i) => {
                      if (i.offset.y > 80 || i.velocity.y > 400) setInfoOpen(false);
                    }}
                    className="md:hidden absolute inset-x-0 bottom-0 z-30 rounded-t-2xl px-5 pt-2 overflow-y-auto max-h-[60%]"
                    style={{
                      background: "rgb(28 28 30 / 0.96)",
                      backdropFilter: "saturate(180%) blur(30px)",
                      WebkitBackdropFilter: "saturate(180%) blur(30px)",
                      paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 20px)",
                    }}
                  >
                    <div className="mx-auto mb-3 h-1 w-9 rounded-full" style={{ background: "rgb(255 255 255 / 0.3)" }} />
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="m-0 text-[17px] font-semibold">Info</h3>
                      <button
                        type="button"
                        className="text-[15px] font-medium"
                        style={{ color: "rgb(10 132 255)" }}
                        onClick={() => setInfoOpen(false)}
                      >
                        Done
                      </button>
                    </div>
                    <InfoList photo={photo} />
                  </motion.section>
                )}
              </AnimatePresence>
            </div>

            {/* ---------- desktop info panel: resizes the stage, never covers it ---------- */}
            {infoOpen && (
              <aside
                className="hidden md:block relative z-10 w-[300px] shrink-0 overflow-y-auto px-5 pt-5 pb-6"
                style={{ background: "rgb(28 28 30)", boxShadow: "inset 1px 0 0 rgb(255 255 255 / 0.08)" }}
              >
                <div className="flex items-center justify-between mb-4">
                  <h3 className="m-0 text-[15px] font-semibold">Info</h3>
                  <ChromeButton label="Close info" onClick={() => setInfoOpen(false)}>
                    <X className="w-4 h-4" />
                  </ChromeButton>
                </div>
                <InfoList photo={photo} />
              </aside>
            )}
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>

      <AlbumPicker
        open={albumPickerOpen}
        onOpenChange={setAlbumPickerOpen}
        photoIds={[photo.id]}
        currentAlbumId={photo.album_id}
      />

      <AlertDialog.Root open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-[110] bg-black/50 animate-fadeIn" />
          <AlertDialog.Content
            className="fixed z-[111] left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 paper-card w-[min(360px,calc(100vw-48px))] text-center"
            style={{ animation: "liftIn .26s cubic-bezier(.32,.72,0,1)" }}
          >
            <AlertDialog.Title className="font-display text-[17px] font-semibold text-ink m-0">
              Move to trash?
            </AlertDialog.Title>
            <AlertDialog.Description className="text-footnote text-ink-fade mt-1 mb-4">
              {isVideo ? "This video" : "This photo"} stays in Trash for 30 days, then it's deleted for good.
            </AlertDialog.Description>
            <div className="grid grid-cols-2 gap-2">
              <AlertDialog.Cancel asChild>
                <button type="button" className="btn">Cancel</button>
              </AlertDialog.Cancel>
              <button
                type="button"
                className="btn"
                style={{ background: "rgb(255 59 48)", borderColor: "transparent", color: "#fff" }}
                onClick={() => void handleDelete()}
              >
                Move to trash
              </button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </Dialog.Root>
  );
}
