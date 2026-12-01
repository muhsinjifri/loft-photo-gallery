export interface Photo {
  id: string;
  r2_key: string;
  thumb_key: string;
  preview_key: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  taken_at: number | null;
  uploaded_at: number;
  album_id: string | null;
  year_month: string | null;
  exif_json: string | null;
  deleted_at: number | null;
  /** Last time ANY field on the row changed. Drives delta sync — not cache busting. */
  updated_at: number | null;
  /**
   * Last time the thumb/preview blobs were actually rewritten. This — not
   * updated_at — is the cache-bust version for image URLs, so that filing a
   * photo into an album or sharing that album doesn't re-download the picture.
   */
  media_updated_at: number | null;
  /** users.id of the uploader. Only the owner may delete, move, or re-thumbnail. */
  owner_id: string;
}

export interface Album {
  id: string;
  name: string;
  cover_photo_id: string | null;
  created_at: number;
  owner_id: string;
  /**
   * SQLite boolean. Kept as 0|1 end to end so no row mapper is needed between D1
   * and the wire — this type is also the Dexie row type.
   */
  is_shared: 0 | 1;
  updated_at: number | null;
}

export const isShared = (a: Album): boolean => a.is_shared === 1;

export interface PublicUser {
  id: string;
  display_name: string;
  /**
   * True for a resident who is configured in ALLOWED_EMAILS but has never signed
   * in, so has no `users` row yet. Their id is still known — ids are positional
   * — which is what lets the app offer sharing before the other person's first
   * visit rather than hiding it until then.
   */
  pending?: boolean;
}

export interface Me extends PublicUser {
  email: string;
}

/** Whose pictures a timeline view shows. "ours" = photos in shared albums, from either person. */
export type Scope = "mine" | "ours";

export interface UploadMetadata {
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  taken_at: number | null;
  exif: Record<string, unknown> | null;
}

export interface PhotoListResponse {
  photos: Photo[];
  next_cursor: string | null;
}

export interface SyncResponse {
  /** Delta since `since`, filtered to what the viewer may see. */
  photos: Photo[];
  /**
   * The AUTHORITATIVE, COMPLETE set of albums visible to the viewer — not a delta.
   * The client must replace its album table with this rather than merging into it,
   * which is what makes renames and un-shares propagate.
   */
  albums: Album[];
  /**
   * Ids of photos that changed since `since` and are no longer visible to the
   * viewer — e.g. the owner moved them out of a shared album, or un-shared it.
   * Computed on the fly; there is no tombstone table.
   */
  removed_photo_ids: string[];
  server_time: number;
}

export interface MeResponse {
  me: Me;
  /** Everyone configured in ALLOWED_EMAILS, for "added by …" labels. No emails. */
  users: PublicUser[];
}

export interface AlbumResponse {
  album: Album;
}

export interface AlbumPatchBody {
  name?: string;
  is_shared?: boolean;
  cover_photo_id?: string | null;
}

export interface ApiError {
  error: string;
  detail?: string;
}

export type PhotoKind = "thumb" | "preview" | "orig";

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const THUMB_PX = 512;
export const PREVIEW_PX = 2048;
/**
 * Previews (the viewer's full-screen image, 2048px). 0.85 rather than 0.92:
 * at 0.92 they averaged ~1 MB, which is seconds on mobile data before a photo
 * sharpens; 0.85 is around half that with no visible difference on screen.
 */
export const JPEG_QUALITY = 0.85;
/**
 * Grid thumbnails are shown at ~130–260 CSS px, where 0.8 is indistinguishable
 * from 0.92 but roughly half the bytes — and thumbnail bytes are what a cold
 * grid waits on. Previews (the viewer) keep JPEG_QUALITY.
 */
export const THUMB_QUALITY = 0.8;
