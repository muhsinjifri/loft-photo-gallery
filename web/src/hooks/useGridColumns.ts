import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";

/**
 * Target tile edge, in CSS px, for each grid zoom level — smallest first. The
 * column count is whatever fits the *container* at that size, so the sidebar
 * and window chrome are accounted for, unlike a window-width breakpoint table.
 */
export const ZOOM_TARGETS = [90, 130, 180, 260] as const;
export const DEFAULT_ZOOM = 2;
const MIN_COLS = 3;
const KEY = "loft.gridZoom";

/* ---------- zoom level: one shared value, persisted per device ---------- */

const listeners = new Set<() => void>();
let zoom = read();

function read(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    if (Number.isInteger(n) && n >= 0 && n < ZOOM_TARGETS.length && localStorage.getItem(KEY) !== null) {
      return n;
    }
  } catch {
    /* storage blocked — fall through to the default */
  }
  return DEFAULT_ZOOM;
}

export function setGridZoom(next: number) {
  zoom = Math.max(0, Math.min(ZOOM_TARGETS.length - 1, next));
  try {
    localStorage.setItem(KEY, String(zoom));
  } catch {
    /* non-fatal */
  }
  listeners.forEach((l) => l());
}

export function useGridZoom(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => zoom,
  );
}

/* ---------- geometry ---------- */

export interface GridGeometry {
  width: number;
  cols: number;
  gap: number;
  /** Edge of one square tile in px. */
  tile: number;
}

export function useGridColumns(ref: RefObject<HTMLElement>): GridGeometry | null {
  const level = useGridZoom();
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setWidth(Math.floor(entry.contentRect.width));
    });
    ro.observe(el);
    setWidth(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, [ref]);

  if (!width) return null;
  // Phones get Photos' 1px hairline gutter; anything wider gets 2px.
  const gap = width < 500 ? 1 : 2;
  const target = ZOOM_TARGETS[level];
  const cols = Math.max(MIN_COLS, Math.round(width / target));
  const tile = (width - gap * (cols - 1)) / cols;
  return { width, cols, gap, tile };
}
