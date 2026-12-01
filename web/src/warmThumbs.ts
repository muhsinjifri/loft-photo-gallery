import type { Photo } from "@loft/shared";
import { db } from "./db";
import { imgUrl, cacheVer } from "./api";

/**
 * Downloads, in the background, every grid thumbnail this device hasn't cached
 * yet — newest first, a few at a time — so scrolling the library never waits on
 * the network after the first session.
 *
 * It simply fetch()es each URL: the service worker's CacheFirst route for
 * /img/thumb/ (vite.config.ts, cache "thumbs") stores the response, which is
 * exactly where the grid's <img> requests are later answered from. The URL is
 * built with the same imgUrl.thumb(id, cacheVer(p)) the grid uses, so the
 * cache keys match.
 *
 * Skipped without a controlling service worker (local dev, first-ever visit),
 * where there's no persistent cache to fill, and when the browser reports Save-
 * Data or a slow connection.
 */

const THUMB_CACHE = "thumbs";
const CONCURRENCY = 4;
/** One pass is bounded so a huge backlog is spread over several polls. */
const MAX_PER_RUN = 600;

let running = false;

interface NetInfo {
  saveData?: boolean;
  effectiveType?: string;
}

function networkAllowsWarmup(): boolean {
  const c = (navigator as Navigator & { connection?: NetInfo }).connection;
  if (!c) return true; // Safari: no signal, assume fine
  if (c.saveData) return false;
  return !(c.effectiveType && /(^|-)2g$|^3g$/.test(c.effectiveType));
}

export async function warmThumbnails(): Promise<number> {
  if (running) return 0;
  if (typeof caches === "undefined" || !navigator.serviceWorker?.controller) return 0;
  if (!networkAllowsWarmup()) return 0;
  running = true;
  try {
    const cache = await caches.open(THUMB_CACHE);
    const rows: Photo[] = await db.photos.filter((p) => !p.deleted_at).toArray();
    rows.sort((a, b) => (b.taken_at ?? b.uploaded_at) - (a.taken_at ?? a.uploaded_at));

    const todo: string[] = [];
    for (const p of rows) {
      const url = new URL(imgUrl.thumb(p.id, cacheVer(p)), location.origin).href;
      if (!(await cache.match(url))) todo.push(url);
      if (todo.length >= MAX_PER_RUN) break;
    }

    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const url = todo[next++];
        // Stop if the tab went to the background or the network got worse.
        if (document.visibilityState !== "visible" || !networkAllowsWarmup()) return;
        try {
          // `low` so on-screen tiles and the viewer always win the bandwidth.
          const res = await fetch(url, { priority: "low" } as RequestInit);
          await res.arrayBuffer();
          if (res.ok) done++;
        } catch {
          /* offline or a missing blob — leave it for the next pass */
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return done;
  } finally {
    running = false;
  }
}
