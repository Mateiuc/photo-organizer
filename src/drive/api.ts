// Google sign-in (Google Identity Services, token flow) and the Drive REST calls the app uses.
import type { DriveFile, Folder } from '../lib/model';

const SCOPE = 'https://www.googleapis.com/auth/drive';
const API = 'https://www.googleapis.com/drive/v3';
export const FILE_FIELDS =
  'id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,parents,thumbnailLink,webViewLink,appProperties,' +
  'imageMediaMetadata(time,width,height,cameraMake,cameraModel,location),videoMediaMetadata(width,height,durationMillis)';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

declare global {
  interface Window {
    google?: any;
  }
}

let token: { value: string; exp: number } | null = null;
// Keep the token (valid about an hour) across page reloads, so a refresh doesn't need a new sign-in popup.
try { const t = JSON.parse(sessionStorage.getItem('po.token') ?? 'null'); if (t && t.exp > Date.now() + 60_000) token = t; } catch {}

// Renew the sign-in by itself about 5 minutes before the hour runs out, so long runs (Gemma, backup) don't stop.
// Google may still block this without a click; then it falls back to "Sign in again" as before.
// The last attempt is kept in localStorage 'po.renew.last' (and the console) to see whether it worked.
let renewTimer: ReturnType<typeof setTimeout> | undefined;
const RENEW_BEFORE = 5 * 60_000;
function scheduleRenew() {
  if (renewTimer) clearTimeout(renewTimer);
  if (!token) return;
  renewTimer = setTimeout(renewSilently, Math.max(5_000, token.exp - Date.now() - RENEW_BEFORE));
}
function noteRenew(ok: boolean, why: string) {
  const line = `${new Date().toLocaleString()}: ${ok ? 'renewed' : 'NOT renewed'}${why ? ' (' + why + ')' : ''}`;
  console.info('[Photo Organizer] Google sign-in ' + line);
  try { localStorage.setItem('po.renew.last', line); } catch {}
}
function keepToken(r: any) {
  token = { value: r.access_token, exp: Date.now() + Number(r.expires_in) * 1000 };
  try { sessionStorage.setItem('po.token', JSON.stringify(token)); } catch {}
  try { localStorage.setItem('po.signedIn', '1'); } catch {}
  scheduleRenew();
}
async function renewSilently() {
  const id = clientId();
  if (!id || !token) return;
  try { await loadGis(); } catch (e) { noteRenew(false, (e as Error).message); return; }
  const c = window.google.accounts.oauth2.initTokenClient({
    client_id: id,
    scope: SCOPE,
    callback: (r: any) => {
      if (r.error) return noteRenew(false, r.error_description || r.error);
      keepToken(r);
      noteRenew(true, '');
      window.dispatchEvent(new Event('po-signed-in'));
    },
    error_callback: (e: any) => noteRenew(false, e?.type || e?.message || 'blocked'),
  });
  c.requestAccessToken({ prompt: '' });
}
if (token) scheduleRenew();

/** Thrown when Drive needs a new sign-in. Browsers only allow the sign-in popup right after a click. */
export const NEEDS_SIGN_IN = 'Your Google sign-in has expired. Click “Sign in again” to continue.';
let tokenClient: any = null;

// Cip's Google OAuth Client ID (public by design; the client secret is never used in a browser app).
const DEFAULT_CLIENT_ID = '748955765947-lodu85tvdbkvag04a1045lijna2rijqt.apps.googleusercontent.com';

export function clientId(): string {
  try {
    const saved = localStorage.getItem('po.clientId');
    if (saved) return saved;
  } catch {}
  return (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) || DEFAULT_CLIENT_ID;
}

/** Load Google's sign-in script early, so a later click can open the popup straight away. */
export function prepareSignIn() { loadGis().catch(() => {}); }

function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => res();
    s.onerror = () => rej(new Error('Could not load Google sign-in. Check your internet connection.'));
    document.head.appendChild(s);
  });
}

/** Opens Google's sign-in popup when needed; resolves with a fresh access token. */
export async function signIn(prompt: '' | 'consent' = ''): Promise<string> {
  if (token && token.exp > Date.now() + 60_000) return token.value;
  const id = clientId();
  if (!id) throw new Error('No Google Client ID set. Open Settings and paste it.');
  await loadGis();
  return new Promise((res, rej) => {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: id,
      scope: SCOPE,
      callback: (r: any) => {
        if (r.error) return rej(new Error(r.error_description || r.error));
        keepToken(r);
        res(token!.value);
      },
      error_callback: (e: any) => rej(new Error(e?.message || 'Sign-in was closed.')),
    });
    tokenClient.requestAccessToken({ prompt });
  });
}

export function signOut() {
  if (token && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(token.value, () => {});
  token = null;
  if (renewTimer) clearTimeout(renewTimer);
  try { localStorage.removeItem('po.signedIn'); sessionStorage.removeItem('po.token'); } catch {}
}

async function call<T>(path: string, init: RequestInit = {}, retry = 2): Promise<T> {
  // Never open the popup from here: without a click the browser blocks it ("Failed to open popup window").
  if (!token || token.exp < Date.now() + 60_000) throw new Error(NEEDS_SIGN_IN);
  const t = token.value;
  const r = await fetch(API + path, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${t}` } });
  if (r.status === 401) {
    token = null;
    throw new Error(NEEDS_SIGN_IN);
  }
  if ((r.status === 429 || r.status >= 500 || r.status === 403) && retry > 0) {
    const body = r.status === 403 ? await r.clone().text() : '';
    if (r.status !== 403 || /rateLimit|userRateLimit/i.test(body)) {
      await new Promise((ok) => setTimeout(ok, 1500 * (3 - retry) + Math.random() * 500));
      return call(path, init, retry - 1);
    }
  }
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error?.message ?? msg; } catch {}
    throw new Error('Google Drive: ' + msg);
  }
  return r.status === 204 ? (undefined as T) : r.json();
}

/** The whole file's bytes, for when a preview can't be read (used to find faces). */
export async function downloadFile(id: string): Promise<Blob> {
  if (!token || token.exp < Date.now() + 60_000) throw new Error(NEEDS_SIGN_IN);
  const r = await fetch(`${API}/files/${id}?alt=media`, { headers: { Authorization: `Bearer ${token.value}` } });
  if (r.status === 401) { token = null; throw new Error(NEEDS_SIGN_IN); }
  if (!r.ok) throw new Error('Google Drive: ' + r.status);
  return r.blob();
}

/**
 * Folders backed up from computers (Google Drive for desktop, shown under "Computers" in Drive).
 * They live outside My Drive and have no parent folder, which is how they're found.
 */
export async function listComputers(): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken: string | undefined;
  const q = `mimeType = '${FOLDER_MIME}' and 'me' in owners and trashed = false`;
  do {
    const p = new URLSearchParams({ q, pageSize: '1000', fields: 'nextPageToken,files(id,name,parents)' });
    if (pageToken) p.set('pageToken', pageToken);
    const page = await call<ListPage>(`/files?${p}`);
    out.push(...page.files.filter((f) => !f.parents?.length));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

interface ListPage { files: DriveFile[]; nextPageToken?: string }

export async function listChildren(parentId: string, onlyFolders = false): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken: string | undefined;
  // 'shared' is the "Shared with me" list, which isn't a real folder.
  const where = parentId === 'shared' ? 'sharedWithMe = true' : `'${parentId}' in parents`;
  const q = `${where} and trashed = false` + (onlyFolders ? ` and mimeType = '${FOLDER_MIME}'` : '');
  do {
    const p = new URLSearchParams({ q, pageSize: '1000', fields: `nextPageToken,files(${FILE_FIELDS})`, orderBy: 'name' });
    if (pageToken) p.set('pageToken', pageToken);
    const page = await call<ListPage>(`/files?${p}`);
    out.push(...page.files);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return out;
}

export async function getFile(id: string): Promise<DriveFile> {
  return call<DriveFile>(`/files/${id}?fields=${encodeURIComponent(FILE_FIELDS)}`);
}

export interface ScanProgress { folders: number; files: number; current: string }

/**
 * Walks the chosen folders and every subfolder. Yields each folder's files as it goes,
 * so the library fills while the scan runs. Runs several folders at once.
 */
export async function scanFolders(
  roots: Folder[],
  onFolder: (folder: Folder, media: DriveFile[], subfolders: Folder[]) => Promise<void>,
  onProgress: (p: ScanProgress) => void,
  signal: { stop: boolean },
): Promise<void> {
  const queue: Folder[] = [...roots];
  let folders = 0, files = 0, active = 0;
  await new Promise<void>((done, fail) => {
    const next = () => {
      if (signal.stop) { if (active === 0) done(); return; }
      if (!queue.length && active === 0) return done();
      while (active < 4 && queue.length) {
        const f = queue.shift()!;
        active++;
        listChildren(f.id)
          .then(async (kids) => {
            const sub = kids.filter((k) => k.mimeType === FOLDER_MIME).map((k) => ({ id: k.id, name: k.name, parentId: f.id }));
            queue.push(...sub);
            const media = kids.filter((k) => k.mimeType !== FOLDER_MIME);
            folders++; files += media.length;
            await onFolder(f, media, sub);
            onProgress({ folders, files, current: f.name });
          })
          .then(() => { active--; next(); }, (e) => { active--; signal.stop = true; fail(e); });
      }
    };
    next();
  });
}

/** Moves a file to the Drive trash (recoverable for 30 days). */
export async function trashFile(id: string, trashed = true): Promise<void> {
  await call(`/files/${id}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed }) });
}

/** Takes a file back out of Drive's trash. */
export const untrashFile = (id: string) => trashFile(id, false);

/** Saves the app's tags on the file itself, so they travel with it to every device. */
export async function setTags(id: string, tags: string[]): Promise<void> {
  await call(`/files/${id}?fields=id`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appProperties: { po_tags: tags.join('|').slice(0, 120) } }),
  });
}

// ---------- the backup folder in your Drive ----------
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

/** True while a sign-in is still valid (no popup needed). */
export const hasToken = () => !!token && token.exp > Date.now() + 60_000;

/** A Drive request with the sign-in, for the backup: throws NEEDS_SIGN_IN when the sign-in has run out. */
async function authed(url: string, init: RequestInit = {}, retry = 2): Promise<Response> {
  if (!hasToken()) throw new Error(NEEDS_SIGN_IN);
  const r = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token!.value}` } });
  if (r.status === 401) { token = null; throw new Error(NEEDS_SIGN_IN); }
  if ((r.status === 429 || r.status >= 500) && retry > 0) {
    await new Promise((ok) => setTimeout(ok, 1500 * (3 - retry) + Math.random() * 500));
    return authed(url, init, retry - 1);
  }
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error?.message ?? msg; } catch {}
    throw new Error('Google Drive: ' + msg);
  }
  return r;
}

/** The Google account you're signed in with. */
export async function whoAmI(): Promise<{ email: string; name?: string }> {
  const r = await (await authed(`${API}/about?fields=user(emailAddress,displayName)`)).json();
  return { email: r.user?.emailAddress ?? '', name: r.user?.displayName };
}

export interface BackupFile { id: string; name: string; mimeType: string; modifiedTime?: string }

/** Everything directly inside a folder (files and folders), newest first. */
export async function listIn(folderId: string): Promise<BackupFile[]> {
  const out: BackupFile[] = [];
  let pageToken: string | undefined;
  do {
    const p = new URLSearchParams({ q: `'${folderId}' in parents and trashed = false`, pageSize: '1000', fields: 'nextPageToken,files(id,name,mimeType,modifiedTime)', orderBy: 'modifiedTime desc' });
    if (pageToken) p.set('pageToken', pageToken);
    const page = await (await authed(`${API}/files?${p}`)).json();
    out.push(...page.files);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return out;
}

/** A folder by name inside another ('root' = My Drive), made if asked and missing. With several, the one changed last. */
export async function folderIn(parentId: string, name: string, create: boolean): Promise<string | undefined> {
  const q = `'${parentId}' in parents and name = '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const p = new URLSearchParams({ q, pageSize: '10', fields: 'files(id)', orderBy: 'modifiedTime desc' });
  const found = (await (await authed(`${API}/files?${p}`)).json()).files?.[0]?.id as string | undefined;
  if (found || !create) return found;
  const r = await authed(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }) });
  return (await r.json()).id;
}

/** A file's text. */
export async function readText(id: string): Promise<string> {
  return (await authed(`${API}/files/${id}?alt=media`)).text();
}

/**
 * Writes a file: replaces file `id`'s contents, or makes a new file `name` in `folderId`. Big files go up in one
 * resumable upload, so the old contents stay until the new ones are complete. Returns the file's id.
 */
export async function writeText(text: string, to: { id?: string; name: string; folderId: string }): Promise<string> {
  const body = new Blob([text], { type: 'application/json' });
  if (body.size <= 4_000_000) {
    if (to.id) return (await (await authed(`${UPLOAD}/files/${to.id}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body })).json()).id;
    const b = `po${Math.random().toString(36).slice(2)}`;
    const meta = JSON.stringify({ name: to.name, parents: [to.folderId], mimeType: 'application/json' });
    const multi = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n`, body, `\r\n--${b}--`]);
    return (await (await authed(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body: multi })).json()).id;
  }
  const start = to.id
    ? await authed(`${UPLOAD}/files/${to.id}?uploadType=resumable&fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json' }, body: '{}' })
    : await authed(`${UPLOAD}/files?uploadType=resumable&fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json' }, body: JSON.stringify({ name: to.name, parents: [to.folderId], mimeType: 'application/json' }) });
  const where = start.headers.get('Location');
  if (!where) throw new Error('Google Drive: the upload could not start.');
  const r = await fetch(where, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
  if (!r.ok) throw new Error('Google Drive: upload ' + r.status);
  return (await r.json()).id;
}

/** Copies a file into another folder. */
export async function copyInto(id: string, name: string, folderId: string): Promise<void> {
  await authed(`${API}/files/${id}/copy?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parents: [folderId] }) });
}

/** Moves a backup file to the Drive trash (kept there 30 days). */
export async function trashBackupFile(id: string): Promise<void> {
  await authed(`${API}/files/${id}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
}
