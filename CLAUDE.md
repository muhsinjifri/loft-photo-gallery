# Loft — Project Context

Personal photo + video loft for **two residents** (you and your partner). Private (locked to the emails in `ALLOWED_EMAILS` via Cloudflare Access). Hosted on Cloudflare's free/cheap tier. Target cost: ~$0–3/mo.

Each person's library is **private by default**; an album can be marked **shared**, and both people see it and can add their own photos to it. Only the uploader may delete, move, or re-thumbnail a photo, even inside a shared album.

## Stack

| Layer | Tech |
|---|---|
| Storage | Cloudflare R2 — single `BUCKET` binding. Prod bucket `loft`; `loft-preview` is the preview/remote-dev bucket. `thumb/`, `preview/`, `orig/` are key prefixes in the *same* bucket (not separate buckets). |
| Database | Cloudflare D1 (SQLite, binding `DB`, name `loft-db`) |
| Backend + host | **One** Cloudflare Worker `loft-api` serves BOTH the SPA (static `[assets]` from `web/dist`, SPA-fallback routing) AND the `/api` + `/img` routes — same origin. TypeScript + Hono. **No Cloudflare Pages.** |
| Frontend | React 18 + Vite + TypeScript + Tailwind v3 (+ `@tailwindcss/forms`,`/typography`) + Radix UI + Framer Motion + React Router + Dexie (IndexedDB) |
| Design | Apple's design language — system palette (systemBlue, system greys), the `-apple-system` font stack (no webfont), vibrancy/blur chrome, hairline separators. Light + dark, defaulting to the OS appearance. |
| Auth | Cloudflare Access guards **only `/login`**; passing it mints Loft's own year-long, sliding `loft_session` cookie (HMAC, `SESSION_SECRET`). Identity resolves to a `users` row (`u1` = first email, `u2` = second). Shortcut uploads use a per-person upload key instead. |
| PWA | vite-plugin-pwa (service worker + web manifest, install on phone/desktop) |

> **Why single Worker (not Pages + separate API):** same-origin avoids iOS Safari's cross-site cookie blocking that broke Cloudflare Access auth. Deployed at `loft-api.<your-subdomain>.workers.dev`. Don't propose splitting it back apart.

## Repo Layout (npm workspaces monorepo)

```
loft/
├── shared/           types shared between web + workers
│   └── src/types.ts
├── workers/          Cloudflare Worker — API + static asset host
│   ├── wrangler.toml         [assets] → ../web/dist (SPA fallback), R2/D1 bindings, daily cron
│   ├── migrations/           0001_init.sql … 0004_media_version.sql, 0005_upload_keys.sql
│   └── src/
│       ├── index.ts          Hono app + cron purge handler
│       ├── auth.ts           session cookie → verified Access JWT → 401
│       ├── env.ts            Env interface (bindings)
│       ├── lib/{db,r2,users,session,access,uploadKeys,media}.ts
│       └── routes/{upload,photos,img,sync,albums,me,push,uploadKey}.ts
└── web/              React PWA frontend (built to web/dist, served by the Worker)
    ├── index.html            favicon + apple-touch-icon + iOS web-app meta tags
    ├── vite.config.ts        PWA manifest/icons; dev-only proxy /api + /img → :8787
    ├── public/               favicon.svg, icon.svg, icon-192/512.png, apple-touch-icon.png
    └── src/
        ├── App.tsx           router (client routes below)
        ├── main.tsx          entry
        ├── api.ts            fetch wrappers (+ ApiError, 401 handler, dev-user cookie)
        ├── theme.tsx         system | light | dark, persisted; sets data-theme + meta theme-color
        ├── user.tsx          UserProvider / useUser / RequireUser + identity-change guard
        ├── scope.tsx         Mine | Ours toggle state (context + localStorage)
        ├── filter.ts         queryPhotos() — the one predicate behind every grid
        ├── db.ts             Dexie schema mirroring D1
        ├── sync.ts           server → Dexie delta sync (polls every 60s)
        ├── backfill.ts       client-side backfill of missing thumb/preview derivatives
        ├── thumb.ts / videoFrameWebCodecs.ts   canvas/WebCodecs resize + EXIF read
        ├── routes/           Home, Calendar, Month, Albums, AlbumDetail, Trash, Settings, NotAuthorized
        ├── components/       AppShell, PhotoGrid, Viewer, Upload/*, Mobile{TopBar,BottomNav}, skeletons/, illustrations/, flourishes/
        └── hooks/            useGridColumns (container-width columns + persisted zoom level)
```

**Client routes** (`App.tsx`): `/` · `/calendar` · `/m/:ym` · `/albums` · `/a/:id` · `/trash` · `/settings` · `/not-authorized`. On any grid page, `?p=<photoId>` opens the viewer (pushed onto history so the phone's Back gesture closes it, and a refresh reopens it).

## Commands

```bash
# Local dev (run in two terminals)
npm run dev:api        # Worker on http://localhost:8787 (miniflare, local R2+D1)
npm run dev:web        # Vite on http://localhost:5173

# DB
npm run db:migrate:local      # apply migrations to local D1
npm run db:migrate:remote     # apply to production D1

# Deploy (one Worker serves frontend + API)
npm run deploy                # build:web + wrangler deploy — the usual one-shot
npm run build:web             # build frontend only (outputs web/dist)
npm run deploy:api            # wrangler deploy only (assumes web/dist already built)

# Typecheck all packages
npm run typecheck
```

## Data Model

**`users` table:** `id, email, display_name, created_at` — `id` is positional from `ALLOWED_EMAILS` (`u1`, `u2`). Rows are auto-provisioned on a user's first request; there is no seeding step.

**`photos` table:** `id, r2_key, thumb_key, preview_key, filename, mime, size, width, height, duration_ms, taken_at, uploaded_at, updated_at, media_updated_at, album_id, year_month, exif_json, deleted_at, owner_id`

- `updated_at` (migration `0002`, indexed) is bumped on any mutation — album move, soft delete, restore, share/unshare. `GET /api/sync?since=<ts>` keys off it so other devices pick up changes.
- `media_updated_at` (migration `0004`) is bumped **only** where the thumb/preview R2 blobs are actually rewritten (`POST /api/photos/:id/thumbnail`). It — not `updated_at` — is what `cacheVer()` appends as `?v=` to image URLs. Keying the cache-bust off `updated_at` meant every metadata edit minted a new image URL, so filing a photo into an album re-downloaded it, and sharing an album re-downloaded *every photo in it* on both devices.

**`albums` table:** `id, name, cover_photo_id, created_at, owner_id, is_shared, updated_at`

**Visibility predicate** (`workers/src/lib/db.ts`): `owner_id = :me OR album_id IN (SELECT id FROM albums WHERE is_shared = 1)`. With exactly two users, `is_shared` *is* the membership list — a third user would need an `album_members` table. Its complement is spelled out as a separate `INVISIBLE` constant rather than `NOT (...)`, because `NOT (false OR NULL)` is NULL for a photo with no album and would silently drop it.

**R2 keys:** `u/<owner-id>/{orig,preview,thumb}/<uuid>.<ext>` — all immutable, `Cache-Control: public, max-age=31536000, immutable`. Objects written before migration `0003` keep their flat `orig/…` keys and still work, because every read resolves the key off the D1 row rather than reconstructing it.

## API Routes (session-cookie authenticated in prod, bypassed when `env.ENV === "dev"`; `/api/push` uses an upload key)

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/upload` | multipart: original + thumb + preview + metadata JSON |
| GET | `/api/photos` | list, filters: `album_id`, `year_month`, `trash`, `cursor`, `limit` |
| GET | `/api/photos/:id` | one |
| PATCH | `/api/photos/:id` | assign album |
| PATCH | `/api/photos/album` | bulk-assign album (owner-scoped; registered before `/:id`) |
| DELETE | `/api/photos/:id` | soft delete |
| POST | `/api/photos/:id/restore` | undelete |
| GET | `/api/sync?since=<ts>` | delta for Dexie mirror (see **Sync contract**) |
| GET / POST | `/api/albums` | list / create |
| PATCH | `/api/albums/:id` | rename / share / unshare — **owner only** |
| DELETE | `/api/albums/:id` | delete the album — **owner only**; photos are unfiled, never deleted |
| GET / PATCH | `/api/me` | current user + everyone's display names |
| GET / POST / DELETE | `/api/upload-key` | your Shortcut upload key: status / make (replaces, returns token once) / revoke |
| POST | `/api/push` | **upload-key auth** (`Authorization: Bearer loft_…`), not the session. One photo/video as form field `file` (or raw body). Stores a placeholder thumb; see `docs/APPLE_SHORTCUT.md` |
| GET | `/login` | **the only Access-guarded path.** Verifies the Access JWT, sets `loft_session`, redirects to `?next=` |
| POST | `/logout` | clears `loft_session` + `CF_Authorization` |
| GET | `/img/{thumb,preview,orig}/:id` | R2 serve, edge-cached |
| GET | `/health` | unauthenticated probe |

## Image Pipeline

Browser does all resize work (zero Worker CPU):
1. `exifr.parse(file)` — read EXIF (date, GPS, etc.)
2. `createImageBitmap` + `OffscreenCanvas` → 512px thumb @ 0.8 + 2048px preview @ 0.85 JPEG quality
3. Video: decode the first keyframe via WebCodecs + mp4box demux (`videoFrameWebCodecs.ts`), honoring the track rotation matrix; falls back to a hidden `<video>` element + canvas when WebCodecs/the codec is unsupported. Dark intro frames are skipped so the thumb isn't black.
4. POST multipart: `original` + `thumb` + `preview` + `metadata` JSON
5. Worker stores 3 R2 blobs + inserts D1 row

Constants in `shared/src/types.ts`: `THUMB_PX=512`, `PREVIEW_PX=2048`, `JPEG_QUALITY=0.85` (preview), `THUMB_QUALITY=0.8`, `MAX_UPLOAD_BYTES=100MB`.

## Sync Contract

`GET /api/sync?since=<ts>` returns `{ photos, albums, removed_photo_ids, server_time }`.

- **`albums` is the full authoritative set, not a delta.** The client *replaces* its album table with it. The old query filtered albums on `created_at`, so renames and share-flips never reached another device.
- **`removed_photo_ids`** = rows that changed since `since` and are no longer visible to the caller. Computed on the fly (`CHANGED AND INVISIBLE`); there is no tombstone table and no retention horizon. Skipped when `since=0`, where a fresh client has nothing to remove.
- **Sharing an album bumps `updated_at` on every photo in it** (`PATCH /api/albums/:id`, one `db.batch`). This is mandatory: without it, an existing album's photos are older than the partner's sync cursor and the newly shared album shows up empty for them.
- The client runs `fullResync()` (`since=0`, authoritative) on boot and the cheap delta on the 60s poll.

## Permissions

| Action | Rule |
|---|---|
| View a photo | own, or in a shared album |
| Delete / restore / re-thumbnail | **owner only** → 403 |
| Move a photo to an album | must own the photo, and the target album must be own-or-shared |
| Rename / share / unshare an album | **album owner only** → 403 |
| Delete an album | **album owner only** → 403. Photos are unfiled (`album_id = NULL`), never deleted — including the partner's, since a dangling `album_id` is worse than unfiling and the owner shouldn't need the other person's permission to dismantle their own album. |
| Add your photo to the partner's shared album | allowed |

404 means "you can't see it" (never confirm the partner's private content exists); 403 means "you can see it but may not do that".

## Soft Delete

`DELETE /api/photos/:id` sets `deleted_at = now`. Daily cron (`0 3 * * *`) runs `purgeExpired` — deletes R2 blobs + D1 rows where `deleted_at < now - 30d`.

## Local Dev Notes

- Miniflare simulates R2 + D1 in `workers/.wrangler/state/` — fully offline, no CF account needed
- `env.ENV === "dev"` in `wrangler.toml` skips Access auth check
- No CORS handling in the Worker — app + API are same-origin. In dev, Vite's proxy (`changeOrigin`) forwards `/api` + `/img` to `:8787`, so the browser only ever talks to `:5173`
- Dexie persists in browser IndexedDB across refreshes — clear via DevTools → Application → Storage

## Production Deploy Checklist

1. `wrangler login` (personal CF account)
2. `wrangler r2 bucket create loft && wrangler r2 bucket create loft-preview` (`loft-preview` only used for `wrangler dev --remote` previews)
3. `wrangler d1 create loft-db` → paste `database_id` into `workers/wrangler.toml`
4. `npm run db:migrate:remote` (applies all migrations to prod D1)
5. `npm run deploy` (builds `web/dist`, then `wrangler deploy` ships the Worker **with** the static assets)
6. Secrets: `wrangler secret put SESSION_SECRET` (any long random string, e.g. `openssl rand -base64 48`), `ACCESS_TEAM_DOMAIN` (e.g. `myteam`), `ACCESS_AUD` (the Access app's AUD tag). Prod returns 500 `misconfigured` until all three exist.
7. `wrangler secret put ALLOWED_EMAILS` → paste `you@example.com,partner@example.com` (your own address FIRST — see below). It is a **secret**, not a `[vars]` entry, because this repo is public. It must also be a secret rather than a dashboard *Variable*: `wrangler deploy` replaces the plaintext vars bag with whatever is in `wrangler.toml`, so a dashboard-edited variable is wiped on the next deploy — secrets survive.
8. CF Zero Trust → Access app → self-hosted, domain `loft-api.<your-subdomain>.workers.dev`, **path `login`** (only that path), policy: **both** addresses. Everything else is gated by the Worker's own cookie, so the Access session length no longer matters. No Pages project exists.

## Known Gotchas

- **Dexie `orderBy(field).reverse()` drops NULL rows.** Always `.filter().toArray()` then `sort()` in JS when sorting by a nullable column (we sort by `taken_at ?? uploaded_at`).
- **Worker `instanceof File` fails type-check** under `@cloudflare/workers-types`. Use a duck-type Blob check (`typeof v.arrayBuffer === "function"`) instead.
- **`exifr` strict TS types** reject mixed format/segment options. Pass `{ gps: true }` only.
- **Upload >100MB** rejected by Worker free-tier body limit. v2 will add presigned R2 PUT URL flow.
- **Video transcoding not done.** Original served as-is; browser must support the codec.
- **Edge cache** keyed by full URL. Since R2 keys are UUIDs (immutable), safe to cache forever.
- **iOS ignores the web-manifest icons for "Add to Home Screen."** Must ship `<link rel="apple-touch-icon" href="/apple-touch-icon.png">` (180×180, opaque) in `web/index.html` or iOS shows an auto-generated "L" monogram. `apple-mobile-web-app-capable=yes` meta (also in `index.html`) is what makes it launch standalone — the manifest `display:standalone` alone is not enough on iOS. iOS caches the icon at install time, so **delete + re-add to home screen** to refresh it.
- **API responses are `Cache-Control: no-store`** (set in `index.ts`) so iOS Safari doesn't serve a stale `/api/sync` and miss cross-device changes. `/img/*` stays immutable-cacheable (handled in its route).
- **Single Worker + `[assets]` routing:** static files in `web/dist` are served first; non-asset paths fall through to the Hono app; unknown client routes get the SPA `index.html` (`not_found_handling = "single-page-application"`). In **local dev** the SPA is served by Vite (`:5173`) and the API by `wrangler dev` (`:8787`) via Vite's proxy — the `[assets]` binding is only exercised in prod.
- **`NOT (a OR b)` is not the complement of `(a OR b)` in SQL.** For a photo with `album_id IS NULL`, `NOT (owner_id = ? OR album_id IN (…))` evaluates to `NOT (false OR NULL)` = NULL, which is not TRUE, so the row vanishes from the result. This silently broke `removed_photo_ids` for the most ordinary un-share there is (moving one picture out of a shared album). Hence the explicit `INVISIBLE` constant in `lib/db.ts`.
- **The `[assets]` `not_found_handling` setting never runs when a Worker is present.** Anything not matching a static asset goes to the Worker, so a deep link or hard refresh on a client route hits Hono's `notFound`. `index.ts` therefore falls back to `env.ASSETS.fetch()` for GET/HEAD on non-`/api`, non-`/img` paths. Without it every client route returns `{"error":"not_found"}` on a cold load — the service worker's precached shell was hiding this.
- **Dev identity uses the `loft_dev_user` cookie, not just the `X-Dev-User` header.** `/img/*` is loaded via plain `<img src>`, which cannot send a custom header; a header-only scheme makes every thumbnail 404 the instant you switch user. The header is kept for `curl`. Both are ignored unless `ENV === "dev"`.
- **`/img/*` checks visibility BEFORE `cache.match`.** The edge cache key is the URL alone, so authorizing after a cache hit would serve the partner's bytes to anyone with the id. Because the D1 gate runs first, the owner does *not* need to be in the cache key.
- **Un-sharing cannot revoke bytes already in the partner's service-worker cache** (`immutable, max-age=1y`). The D1 gate stops all new reads; already-downloaded thumbnails persist on their device until that cache is cleared.
- **Design tokens are CSS variables, not Tailwind literals.** `web/src/styles.css` defines the whole palette as space-separated RGB channels per theme; `tailwind.config.ts` maps colour names onto `rgb(var(--x) / <alpha-value>)`, which is what keeps `/opacity` modifiers working through the indirection. Add a colour there, never as a hex in a component — a hardcoded value silently breaks one of the two themes.
- **The token names (`paper`, `ink`) predate the current design** and are kept because the scale still runs the same direction in both themes; renaming would churn forty files for nothing. `paper-canvas` is the library surface and inverts between themes (white in light, black in dark) the way a macOS split view does.
- **The grid is square tiles, not masonry.** `PhotoGrid` is a plain CSS grid; each day section uses `content-visibility: auto` with an exact `contain-intrinsic-size`, which is what keeps thousands of tiles cheap without a virtualiser. Columns come from the *container* width (ResizeObserver), not the window.
- **Viewer slides sit at `(i - base) * W` on one track**, and paging animates the track, then commits the new index. Don't reset the track on index change instead: framer applies motion-value writes on the next frame, so a reset would flash the wrong slide for one frame.
- **Viewer stage size uses a callback ref.** Radix's `Dialog.Portal` mounts children after the first commit, so a `useRef` read in an effect is null and the stage never gets measured (blank viewer).
- **The Viewer is deliberately dark in both themes.** A photograph is judged against black, and Photos does not lighten its lightbox in light mode, so the viewer chrome uses fixed white-on-black rather than tokens.
- **Theme is applied by an inline script in `index.html` before first paint.** Without it a dark install flashes the light room for a frame while React boots.
- **`/api/me` returns the configured roster, not just provisioned users.** `users` rows are written on a person's first request, so a freshly deployed two-person Loft would look single-user until the second person visited — hiding every sharing control behind the very thing it was needed for. Ids are positional, so an allowed email's id is knowable in advance; entries with no row come back `pending: true`.
- **`ALLOWED_EMAILS` is an encrypted secret, not a `[vars]` entry.** The repo is public and the value is two real personal addresses. A dashboard *Variable* would not survive — `wrangler deploy` overwrites the plaintext vars bag from `wrangler.toml` — so it has to be `wrangler secret put`. `env.ALLOWED_EMAILS` reads identically either way, so there is no code difference. Local dev gets it from `workers/.dev.vars`.
- **`workers/wrangler.toml` is gitignored; `wrangler.toml.example` is the committed template.** The real file holds `database_id`, which names a specific database in a specific account, and this repo is public. Wrangler has no env-var substitution in its config (verified — `${VAR}` is passed through literally), so the id has to be a real value in a real file. **Any binding added to `wrangler.toml` must be mirrored into the example**, or a fresh clone deploys a Worker missing it. This public repo ships them as placeholders (`YOUR_D1_DATABASE_ID`, `you@example.com`); `account_id` is omitted entirely (Wrangler reads `CLOUDFLARE_ACCOUNT_ID` / auto-detects from login). A *real* secret (third-party API key, etc.) goes via `wrangler secret put NAME` (encrypted on CF, accessed as `env.NAME`); local dev equivalents go in `workers/.dev.vars` (gitignored). The wrangler login token lives in `~/Library/Preferences/.wrangler/config/` — never in the repo. Real secrets: `SESSION_SECRET` (plus `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD`, kept as secrets for uniformity — not sensitive).

- **Access guards only `/login`, so `Cf-Access-Authenticated-User-Email` is client-controlled everywhere else.** The Worker never reads it; it accepts only Loft's HMAC cookie or a signature-verified Access JWT (header or `CF_Authorization` cookie, checked against `ACCESS_AUD` + the team's certs). Accepting the JWT on every path is also what makes the cutover painless: while Access still wraps the whole domain, each request mints the cookie.
- **The session cookie is only (re)issued on `/api/*` responses**, never `/img/*` — an image may come straight from `caches.default`, whose headers are immutable. `/api/me` runs on every boot, so the cookie still slides. Revoke one person by removing them from `ALLOWED_EMAILS` (checked per request); rotate `SESSION_SECRET` to sign everyone out.
- **The service worker must not serve the app shell for `/login`** (`navigateFallbackDenylist` in `vite.config.ts`), or the Access sign-in never runs.
- **Shortcut pushes have no thumbnail.** `/api/push` stores a placeholder SVG and `width/height = NULL`; NULL dimensions is the "needs a real thumbnail" marker. `backfillImageThumbnails` (on boot and on each 60 s poll, any device) runs the normal `prepareUpload` on the original and posts to `/api/photos/:id/thumbnail`, which also fills a *missing* `taken_at`/`year_month`/`exif_json` from EXIF (never overrides one). HEIC only decodes in Safari, so other browsers add it to the skip list and leave it for the phone.

## Out of Scope (v2+)

Face recognition, **three or more users** (the `is_shared` shortcut assumes exactly two), per-photo sharing outside an album, video transcoding, presigned uploads, native mobile app, bulk CLI import, map view (data already captured via EXIF GPS).

