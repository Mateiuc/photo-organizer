// A safe copy of everything the app has learned (library, faces, names), outside the browser: in your Google Drive
// (the "Photo Organizer backup" folder in My Drive, tied to the Google account you sign in with), or in a folder on
// this computer. Clearing Chrome's data then loses nothing, and any computer signed in with the same account loads it.
//
// Two computers never undo each other's work: a computer only saves over the backup when it was the last to save it
// or load it. When another computer saved since, this one stops saving and offers to load the newer backup.
//
// Files in the backup folder:
//   backup.json            what's in the backup and when it was saved
//   library.json           the photos and videos the app knows, and their folders
//   people.json            people, names, which face belongs to whom, which photos were looked at
//   people-YYYY-MM-DD.json the same, one per day for the last 10 days (in case a day's work needs undoing)
//   faces-0001.json …      the faces themselves (fingerprint and small picture). Written once, never changed.
//   pictures-0001.json …   what "Compare pictures" learned about each photo's picture. Written once, never changed.
//   topics.json            search topics (like "Cars") and the photos each one found
//   sort-0001.json …       what the Clean-up AI saw in each photo. Written once, never changed.
//   cleanup.json           your fixes and checks on the Clean-up page
//   gemma-0001.json …      what Gemma 4 (the free AI on this PC) said about each photo, 200 photos a file. Written
//                          once, never changed.
//   gemma-open.json        …and the newest answers (fewer than 200), rewritten within seconds of each answer, so
//                          another computer carries on from the last photo that got one
//   kept.json              duplicate sets you said to keep as they are ("Keep both")
//   newfaces-0001.json …   while the photos are read again with the stronger face AI: the faces found so far
//   newfaces.json          …and which photos are done
//   before-new-face-ai/    a copy of people.json and the faces-….json files from just before switching to the
//                          stronger face AI (kept, never written again)
//   replaced-YYYY-MM-DD-HH-MM/  a copy of the backup from just before a computer saved its own over it (only when you
//                          chose that, with both having work the other lacked)
import { useEffect, useState } from 'react';
import { copyInto, folderIn, hasToken, listIn, NEEDS_SIGN_IN, readText, signIn, trashBackupFile, whoAmI, writeText, FOLDER_MIME } from '../drive/api';
import { openDB } from 'idb';
import { changes, hooks, markBackedUp, markNextBackedUp, ready, replaceAll, replaceNext, subscribe, type StoredFace } from '../faces/people';
import type { Face, Person } from '../faces/cluster';
import { libraryEvents, type Library, type Meta } from './store';
import type { Folder, Item } from './model';
import { markPicsBackedUp, picChanges, picturesReady, replaceAllPics, subscribePictures, type PicRec } from '../pictures/store';
import { replaceAllTopics, subscribeTopics, topicChanges, topicsReady, type Topic } from '../search/topics';
import { keptChanges, keptReady, replaceAllKept, subscribeKept } from '../pictures/kept';
import { markSortBackedUp, replaceAllSort, sortChanges, sortReady, subscribeSort, type Check, type SortRec } from '../sort/store';
import { AI_CHUNK, aiChanges, aiReady, aiRow, joinAiRows, markAiBackedUp, replaceAllAi, subscribeAi, type AiRow } from '../ai/store';
import { aiHooks } from '../ai/run';

export const BACKUP_FOLDER = 'Photo Organizer backup';
type Dir = FileSystemDirectoryHandle;

export interface Manifest { app: 'Photo Organizer'; v: 1; savedAt: string; photos: number; faces: number; people: number; named: number; pictures?: number; sorted?: number; fixes?: number; /** photos read again with the stronger face AI so far */ next?: number; /** photos Gemma 4 answered about (or couldn't read) */ ai?: number }
export interface BackupStatus {
  supported: boolean;
  folder?: string; // name of the backup folder's parent, as the user picked it
  savedAt?: string;
  saved?: Manifest;
  saving: boolean;
  needsPermission: boolean;
  /** Where the backup is: your Google Drive, or a folder on this computer. */
  where?: 'drive' | 'local';
  /** The Google account whose Drive holds the backup. */
  account?: string;
  /** The Google sign-in ran out (or this computer hasn't signed in yet): saving waits for "Sign in". */
  needsSignIn: boolean;
  /** Another computer saved newer work to the backup: this one doesn't save over it. */
  newer?: Manifest;
  unsaved: boolean;
  error?: string;
  /** The photo list became much smaller than the backup's: it isn't saved over it until you say so. */
  shrunk?: { saved: number; now: number };
}

/** A folder on this computer can be used (Chrome or Edge on a computer). Google Drive works everywhere. */
export const localFolders = typeof window !== 'undefined' && 'showDirectoryPicker' in window;
const status: BackupStatus = { supported: true, saving: false, needsPermission: false, needsSignIn: false, unsaved: false };
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());

/** Much smaller: fewer than three quarters of the saved photos, and at least 500 fewer. */
export const muchSmaller = (now: number, saved: number) => saved > 0 && now < saved * 0.75 && saved - now >= 500;
let smallerOk = false;
/** You said the smaller photo list is right (for example after deleting many photos): save it. */
export async function saveSmaller() { smallerOk = true; status.shrunk = undefined; tell(); await save(true); }
/** Puts the backup's photo list back in this browser (your photos aren't touched), then reopens the app. */
export async function bringBackLibrary() {
  if (!dir || !lib) return;
  const data = await dir.read<{ items: Item[]; folders: Folder[]; meta: Meta }>('library.json');
  await lib.replaceAll(data);
  location.reload();
}

export function useBackup(): BackupStatus {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return status;
}

// ---------- where the backup is, remembered by the browser ----------
const handles = () => openDB('photo-organizer-folders', 1, { upgrade: (d) => d.createObjectStore('h') });
type Remembered = { dir: Dir; parent: string; drive?: undefined } | { drive: { folderId: string; account: string }; parent: string; dir?: undefined };
async function remembered(): Promise<Remembered | undefined> {
  try { const r = await (await handles()).get('h', 'backup'); return r?.dir || r?.drive ? r : undefined; } catch { return undefined; }
}
async function remember(store: Store) {
  const r: Remembered = store.drive ? { drive: store.drive, parent: store.label } : { dir: store.handle!, parent: store.label };
  try { await (await handles()).put('h', r, 'backup'); } catch { /* the folder is then asked for again next time */ }
}
/** The backup's save time this browser last wrote or loaded: if the backup's is different, another computer saved since. */
const KNOWN = 'po.backupKnown';
const known = () => { try { return localStorage.getItem(KNOWN) ?? undefined; } catch { return undefined; } };
const setKnown = (savedAt?: string) => { try { if (savedAt) localStorage.setItem(KNOWN, savedAt); else localStorage.removeItem(KNOWN); } catch { /* checked by counts instead */ } };

async function permitted(dir: Dir, ask: boolean): Promise<boolean> {
  const a = dir as any;
  if ((await a.queryPermission?.({ mode: 'readwrite' })) === 'granted') return true;
  return ask && (await a.requestPermission?.({ mode: 'readwrite' })) === 'granted';
}

// ---------- files: in a folder on this computer, or in your Google Drive ----------
/** The backup folder, wherever it is. */
export interface Store {
  /** Shown to you: the folder's parent, or "Google Drive (account)". */
  label: string;
  handle?: Dir;
  drive?: { folderId: string; account: string };
  /** The files in it (names). */
  names(): Promise<string[]>;
  read<T>(name: string): Promise<T>;
  write(name: string, data: unknown): Promise<void>;
  remove(name: string): Promise<void>;
  /** Copies one file into a folder inside this one (made if missing). */
  copyToSub(sub: string, name: string): Promise<void>;
  /** The files in a folder inside this one (none if it's missing). */
  subNames(sub: string): Promise<string[]>;
  /** Allowed to save (a folder on this computer may need your OK; Drive needs a sign-in). */
  ok(ask: boolean): Promise<boolean>;
}

function localStore(dir: Dir, label: string): Store {
  const list = async (d: Dir) => {
    const out: string[] = [];
    for await (const [n, h] of (d as any).entries() as AsyncIterable<[string, FileSystemHandle]>) if (h.kind === 'file') out.push(n);
    return out;
  };
  return {
    label, handle: dir,
    names: () => list(dir),
    read: async (name) => JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text()),
    write: async (name, data) => {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(JSON.stringify(data));
      await w.close(); // the old file is only replaced once the new one is complete
    },
    remove: (name) => dir.removeEntry(name),
    copyToSub: async (sub, name) => {
      const keep = await dir.getDirectoryHandle(sub, { create: true });
      const data = await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer();
      const w = await (await keep.getFileHandle(name, { create: true })).createWritable();
      await w.write(data); await w.close();
    },
    subNames: async (sub) => { try { return await list(await dir.getDirectoryHandle(sub)); } catch { return []; } },
    ok: (ask) => permitted(dir, ask),
  };
}

function driveStore(folderId: string, account: string): Store {
  let ids = new Map<string, string>(); // name → file id (the newest, if Drive has two with one name)
  const refresh = async () => {
    const files = await listIn(folderId);
    const m = new Map<string, string>();
    for (const f of files) if (f.mimeType !== FOLDER_MIME && !m.has(f.name)) m.set(f.name, f.id);
    ids = m;
    return files;
  };
  const idOf = async (name: string) => ids.get(name) ?? (await refresh(), ids.get(name));
  return {
    label: `Google Drive (${account})`, drive: { folderId, account },
    names: async () => { await refresh(); return [...ids.keys()]; },
    read: async (name) => {
      const id = await idOf(name);
      if (!id) throw new Error(`${name} isn't in the backup.`);
      return JSON.parse(await readText(id));
    },
    write: async (name, data) => { ids.set(name, await writeText(JSON.stringify(data), { id: ids.get(name), name, folderId })); },
    remove: async (name) => { const id = ids.get(name); if (id) { await trashBackupFile(id); ids.delete(name); } },
    copyToSub: async (sub, name) => {
      const id = await idOf(name);
      const to = await folderIn(folderId, sub, true);
      if (id && to) await copyInto(id, name, to);
    },
    subNames: async (sub) => { const id = await folderIn(folderId, sub, false); return id ? (await listIn(id)).filter((f) => f.mimeType !== FOLDER_MIME).map((f) => f.name) : []; },
    ok: async () => hasToken(),
  };
}
type Kind = 'faces' | 'pictures' | 'sort' | 'newfaces' | 'gemma';
const chunkName = (n: number, kind: Kind = 'faces') => `${kind}-${String(n).padStart(4, '0')}.json`;
const chunkNo = (name: string, kind: Kind = 'faces') => { const m = name.match(/^(faces|pictures|sort|newfaces|gemma)-(\d+)\.json$/); return m && m[1] === kind ? +m[2] : undefined; };
const chunks = (files: string[], kind: Kind) => files.map((n) => chunkNo(n, kind)).filter((n): n is number => n != null);
async function hasBackup(dir: Store): Promise<Manifest | undefined> {
  try { return await dir.read<Manifest>('backup.json'); } catch (e) { if ((e as Error).message === NEEDS_SIGN_IN) throw e; return undefined; }
}
async function readJson<T>(dir: Store, name: string): Promise<T> { return dir.read<T>(name); }
/** The backup folder inside what the user picked (or the picked folder itself, if it is one). */
async function backupDirIn(picked: Dir, create: boolean): Promise<Store | undefined> {
  if (picked.name === BACKUP_FOLDER || (await hasBackup(localStore(picked, picked.name)))) return localStore(picked, picked.name);
  try { return localStore(await picked.getDirectoryHandle(BACKUP_FOLDER, { create }), picked.name); } catch { return undefined; }
}

// Fingerprints are kept as base64 float32: a third of the size of plain numbers.
const f32 = (a: ArrayLike<number>) => { const b = new Uint8Array(Float32Array.from(a).buffer); let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); };
const unf32 = (s: string) => Array.from(new Float32Array(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer));
const b64 = (a: ArrayBufferView) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

interface PicRow { i: string; h?: string; g?: string; e?: string; s?: number; f?: number; a?: number; c?: number[]; m?: number; x?: 1; W?: number; H?: number; d?: 1 }
const picRow = (r: PicRec): PicRow => (r.x ? { i: r.id, x: 1, m: r.m } : { i: r.id, h: b64(r.h!), g: b64(r.g!), e: b64(r.e!), s: r.sh, f: r.fl, a: r.ar, c: r.c, m: r.m, W: r.pw, H: r.ph, d: r.d });
const fromPicRow = (w: PicRow, b: number): PicRec => (w.x ? { id: w.i, x: 1, m: w.m, b } : {
  id: w.i, h: new Uint32Array(unb64(w.h!).buffer), g: unb64(w.g!), e: new Int8Array(unb64(w.e!).buffer), sh: w.s, fl: w.f, ar: w.a, c: w.c, m: w.m, pw: w.W, ph: w.H, d: w.d, b,
});

// v = which AI made the fingerprint (none = the first, compressed one; those are made again).
interface SortRow { i: string; k?: string; x?: 1; m?: number; v?: number }
const sortRow = (r: SortRec): SortRow => (r.x ? { i: r.id, x: 1, m: r.m } : { i: r.id, k: b64(r.k!), m: r.m, v: r.v });
const fromSortRow = (w: SortRow, b: number): SortRec => (w.x ? { id: w.i, x: 1, m: w.m, b } : { id: w.i, k: new Int8Array(unb64(w.k!).buffer), m: w.m, b, v: w.v });
interface CleanupFile { v: 1; fixes: [string, string][]; checks: [string, Check][] }

/** m, s, t: which face AI, and (AdaFace) how sure and how turned. See Face. */
interface FaceRow { k: string; i: string; d: string; x: StoredFace['box']; c: string; m?: string; s?: number; t?: number }
const faceRow = (f: Face): FaceRow => ({ k: f.key, i: f.itemId, d: f32(f.d), x: f.box, c: f.crop, ...(f.m ? { m: f.m, s: f.s, t: f.t } : {}) });
const fromFaceRow = (r: FaceRow): Face => ({ key: r.k, itemId: r.i, d: unf32(r.d), box: r.x, crop: r.c, ...(r.m ? { m: r.m, s: r.s, t: r.t } : {}) });
interface NewFacesFile { v: 1; scanned: string[] }
interface PersonRow { id: string; name?: string; n: number; cover: string; s: string; /** set aside as a stranger (1) or brought back (0) */ x?: 0 | 1; /** faces you said aren't this person */ no?: string[] }
interface PeopleFile { v: 1; people: PersonRow[]; who: Record<string, string>; scanned: string[] }

// ---------- saving ----------
let lib: Library | null = null;
let dir: Store | null = null;
let libDirty = false;
let seen = { edits: 0, faces: 0, resets: 0 };
let seenPics = 0;
let seenTopics = 0;
let seenKept = 0;
let seenSort = { n: 0, edits: 0 };
let seenAi = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let due = 0;
let wasRunning = false;
let wasComparing = false;
let wasSorting = false;

/** Saves within `ms`, or sooner if a save is already planned sooner. */
function soon(ms: number) {
  if (!dir) return;
  if (!status.unsaved) { status.unsaved = true; tell(); }
  const at = Date.now() + ms;
  if (timer && due <= at) return;
  if (timer) clearTimeout(timer);
  due = at;
  timer = setTimeout(() => { timer = undefined; save().catch(() => {}); }, ms);
}

/** Starts watching for changes. Call once when the app opens. */
export async function startBackup(library: Library, demo: boolean) {
  lib = library;
  if (demo) return;
  try { await (navigator.storage as any)?.persist?.(); } catch { /* only a hint to the browser */ }
  libraryEvents.changed = () => { libDirty = true; soon(180_000); };
  hooks.beforeSwitch = keepOldFaces;
  subscribe(() => {
    if (changes.edits !== seen.edits) soon(15_000); // names and joins: saved within seconds
    else if (changes.faces !== seen.faces || changes.resets !== seen.resets) soon(120_000); // while finding faces: every 2 minutes
  });
  subscribePictures(() => { if (picChanges.n !== seenPics) soon(120_000); }); // while comparing pictures: every 2 minutes
  subscribeTopics(() => { if (topicChanges.n !== seenTopics) soon(15_000); }); // a search finished or a topic changed
  subscribeKept(() => { if (keptChanges.n !== seenKept) soon(15_000); }); // a duplicate set kept, or shown again
  subscribeSort(() => {
    if (sortChanges.edits !== seenSort.edits) soon(15_000); // fixes and checks: saved within seconds
    else if (sortChanges.n !== seenSort.n) soon(120_000); // while sorting: every 2 minutes
  });
  // Gemma 4: each answer reaches the backup within seconds (only its own small file, see saveAi).
  subscribeAi(() => { if (aiChanges.n !== seenAi) aiSoon(); });
  aiHooks.blocked = () => !!status.newer;
  // Finding faces or comparing pictures stopped or finished: save what it found.
  setInterval(async () => {
    if (!dir) return;
    const st = await ready();
    if (wasRunning && !st.run.running && changes.faces !== seen.faces) soon(3_000);
    wasRunning = st.run.running;
    const ps = await picturesReady();
    if (wasComparing && !ps.run.running && picChanges.n !== seenPics) soon(3_000);
    wasComparing = ps.run.running;
    const ss = await sortReady();
    if (wasSorting && !ss.run.running && sortChanges.n !== seenSort.n) soon(3_000);
    wasSorting = ss.run.running;
  }, 5000);
  const r = await remembered();
  if (!r) { status.needsSignIn = true; tell(); return; } // no backup yet: "Sign in with Google" keeps it in your Drive
  if (r.drive) {
    dir = driveStore(r.drive.folderId, r.drive.account); status.where = 'drive'; status.account = r.drive.account; status.folder = dir.label;
    if (!hasToken()) { status.needsSignIn = true; tell(); return; }
  } else {
    if (!localFolders) return;
    dir = localStore(r.dir, r.parent); status.where = 'local'; status.folder = r.parent;
  }
  try { status.saved = await hasBackup(dir); status.savedAt = status.saved?.savedAt; } catch { /* asked for permission below */ }
  if (!(await dir.ok(false))) { status.needsPermission = true; tell(); return; }
  await checkNewer();
  await check();
  tell();
}

/** Faces this browser thinks are in the backup, but whose file is gone: save them again. */
async function check() {
  if (!dir) return;
  const st = await ready();
  const files = await dir.names();
  const have = new Set(chunks(files, 'faces'));
  const lost = [...st.faces.values()].filter((f) => f.b != null && !have.has(f.b)).map((f) => f.key);
  if (lost.length) { await markBackedUp(lost, undefined); soon(2_000); }
  const haveNew = new Set(chunks(files, 'newfaces'));
  const lostNew = [...st.next.faces.values()].filter((f) => f.b != null && !haveNew.has(f.b)).map((f) => f.key);
  if (lostNew.length) { await markNextBackedUp(lostNew, undefined); soon(2_000); }
  const ps = await picturesReady();
  const havePics = new Set(chunks(files, 'pictures'));
  const lostPics = [...ps.recs.values()].filter((r) => r.b != null && !havePics.has(r.b)).map((r) => r.id);
  if (lostPics.length) { await markPicsBackedUp(lostPics, undefined); soon(2_000); }
  const ss = await sortReady();
  const haveSort = new Set(chunks(files, 'sort'));
  const lostSort = [...ss.recs.values()].filter((r) => r.b != null && !haveSort.has(r.b)).map((r) => r.id);
  if (lostSort.length) { await markSortBackedUp(lostSort, undefined); soon(2_000); }
  const as = await aiReady();
  const haveAi = new Set(chunks(files, 'gemma'));
  const lostAi = [...as.recs.values()].filter((r) => r.b != null && !haveAi.has(r.b)).map((r) => r.id);
  if (lostAi.length) { await markAiBackedUp(lostAi, undefined); soon(2_000); }
}

/**
 * Gemma 4's answers not in a sealed file yet: every full 200 go into a new file (never changed after), the rest into
 * gemma-open.json, which is rewritten. Returns how many photos the backup then has answers for.
 */
async function writeAi(d: Store, files: string[]): Promise<number> {
  const as = await aiReady();
  let n = Math.max(0, ...chunks(files, 'gemma')) + 1;
  let open = [...as.recs.values()].filter((r) => r.b == null);
  while (open.length >= AI_CHUNK) {
    const part = open.slice(0, AI_CHUNK);
    await d.write(chunkName(n, 'gemma'), part.map(aiRow));
    await markAiBackedUp(part.map((r) => r.id), n);
    n++; open = open.slice(AI_CHUNK);
  }
  if (open.length || files.includes('gemma-open.json')) await d.write('gemma-open.json', open.map(aiRow));
  return as.recs.size;
}

let aiTimer: ReturnType<typeof setTimeout> | undefined;
/** A Gemma answer arrived: saves it within 10 seconds (one save for any answers that came meanwhile). */
function aiSoon(ms = 10_000) {
  if (!dir || aiTimer) return;
  if (!status.unsaved) { status.unsaved = true; tell(); }
  aiTimer = setTimeout(() => { aiTimer = undefined; saveAi().catch(() => {}); }, ms);
}
/**
 * The quick save for Gemma's answers: only gemma files and backup.json (the rest waits for the normal save), so it
 * can run after every photo. Like every save, it never writes over newer work from another computer.
 */
async function saveAi(): Promise<void> {
  if (!dir || !lib || status.newer) return;
  if (status.saving) { aiSoon(); return; }
  if (!status.saved) { soon(2_000); return; } // no backup yet: the normal save makes it, Gemma's answers with it
  if (!(await dir.ok(false))) { if (status.where === 'drive') status.needsSignIn = true; else status.needsPermission = true; tell(); return; }
  status.saving = true; status.error = undefined; tell();
  const before = aiChanges.n;
  try {
    const m0 = await hasBackup(dir);
    if (await newerThanMine(m0)) return;
    const ai = await writeAi(dir, await dir.names());
    const m: Manifest = { ...(m0 ?? status.saved), savedAt: new Date().toISOString(), ai };
    await dir.write('backup.json', m);
    seenAi = before;
    status.saved = m; status.savedAt = m.savedAt; setKnown(m.savedAt);
    status.unsaved = !!timer || aiChanges.n !== seenAi;
  } catch (e) {
    if ((e as Error).message === NEEDS_SIGN_IN) { status.needsSignIn = true; status.unsaved = true; return; }
    status.error = `The backup couldn't be saved: ${(e as Error).message}`;
    status.unsaved = true;
  } finally {
    status.saving = false; tell();
  }
}

/**
 * Just before switching to the stronger face AI: copies people.json and the faces files as they are into
 * "before-new-face-ai" in the backup folder, so the old faces and names are never lost. Done once; a copy already
 * there is kept as it is.
 */
async function keepOldFaces() {
  if (!dir || !(await dir.ok(false)) || status.newer) return;
  await save(true); // first, everything found so far
  const files = await dir.names();
  if (!files.includes('people.json')) return;
  if ((await dir.subNames('before-new-face-ai')).includes('people.json')) return;
  for (const n of files.filter((f) => chunkNo(f) != null).concat('people.json')) await dir.copyToSub('before-new-face-ai', n);
}

/** After a click: allow saving again to the remembered folder (browsers ask once per visit unless told to always allow). */
export async function allowAgain(): Promise<void> {
  if (!dir) return;
  if (!(await dir.ok(true))) return;
  status.needsPermission = false;
  await check();
  await save(true);
}

export async function save(force = false): Promise<void> {
  if (!dir || !lib || status.saving || status.newer) return;
  if (!(await dir.ok(false))) { if (status.where === 'drive') status.needsSignIn = true; else status.needsPermission = true; tell(); return; }
  status.saving = true; status.error = undefined; tell();
  const before = { ...changes };
  const picsBefore = picChanges.n;
  const topicsBefore = topicChanges.n;
  const keptBefore = keptChanges.n;
  const sortBefore = { ...sortChanges };
  const aiBefore = aiChanges.n;
  const libWasDirty = libDirty; libDirty = false;
  try {
    const st = await ready();
    // 0. Another computer saved since this one last saved or loaded: don't save over its work.
    if (await newerThanMine(await hasBackup(dir))) return;
    const files = await dir.names();
    // 1. Faces not in the backup yet go into new files (existing files never change).
    let next = Math.max(0, ...chunks(files, 'faces')) + 1;
    const fresh = [...st.faces.values()].filter((f) => f.b == null);
    for (let i = 0; i < fresh.length; i += 2000) {
      const part = fresh.slice(i, i + 2000);
      await dir.write(chunkName(next), part.map(faceRow));
      await markBackedUp(part.map((f) => f.key), next);
      next++;
    }
    // 1a. Faces found while reading the photos again with the stronger face AI, the same way, and which photos are done.
    let nextNew = Math.max(0, ...chunks(files, 'newfaces')) + 1;
    const freshNew = [...st.next.faces.values()].filter((f) => f.b == null);
    for (let i = 0; i < freshNew.length; i += 2000) {
      const part = freshNew.slice(i, i + 2000);
      await dir.write(chunkName(nextNew, 'newfaces'), part.map(faceRow));
      await markNextBackedUp(part.map((f) => f.key), nextNew);
      nextNew++;
    }
    if (st.next.scanned.size) {
      const unsavedNew = new Set([...st.next.faces.values()].filter((f) => f.b == null).map((f) => f.itemId));
      const data: NewFacesFile = { v: 1, scanned: [...st.next.scanned].filter((id) => !unsavedNew.has(id)) };
      await dir.write('newfaces.json', data);
    } else if (files.includes('newfaces.json')) await dir.remove('newfaces.json').catch(() => {});
    // 1b. Pictures compared since the last save, the same way.
    const ps = await picturesReady();
    let nextPic = Math.max(0, ...chunks(files, 'pictures')) + 1;
    const freshPics = [...ps.recs.values()].filter((r) => r.b == null);
    for (let i = 0; i < freshPics.length; i += 2000) {
      const part = freshPics.slice(i, i + 2000);
      await dir.write(chunkName(nextPic, 'pictures'), part.map(picRow));
      await markPicsBackedUp(part.map((r) => r.id), nextPic);
      nextPic++;
    }
    // 1c. What the Clean-up AI saw, the same way.
    const ss = await sortReady();
    let nextSort = Math.max(0, ...chunks(files, 'sort')) + 1;
    const freshSort = [...ss.recs.values()].filter((r) => r.b == null);
    for (let i = 0; i < freshSort.length; i += 4000) {
      const part = freshSort.slice(i, i + 4000);
      await dir.write(chunkName(nextSort, 'sort'), part.map(sortRow));
      await markSortBackedUp(part.map((r) => r.id), nextSort);
      nextSort++;
    }
    // 1c2. What Gemma 4 said about each photo.
    const aiCount = await writeAi(dir, files);
    // 1d. Your Clean-up fixes and checks (never replaced by an empty list unless you cleared them here).
    if (sortChanges.edits !== seenSort.edits || !files.includes('cleanup.json') || force) {
      if (ss.fixes.size || ss.checks.size || !(status.saved?.fixes)) {
        const data: CleanupFile = { v: 1, fixes: [...ss.fixes], checks: [...ss.checks] };
        await dir.write('cleanup.json', data);
      }
    }
    // 2. People and names. Photos whose faces aren't all saved yet are left out, so they're looked at again after a restore.
    const unsaved = new Set([...st.faces.values()].filter((f) => f.b == null).map((f) => f.itemId));
    const who: Record<string, string> = {};
    for (const f of st.faces.values()) if (f.b != null) who[f.key] = f.person;
    const people: PersonRow[] = [...st.people.values()].map((p) => ({ id: p.id, name: p.name, n: p.n, cover: p.cover, s: f32(p.sum), ...(p.stranger != null ? { x: p.stranger ? 1 : 0 } as const : {}), ...(p.no?.length ? { no: p.no } : {}) }));
    const prev = status.saved;
    // Never replace a backup that has people with an empty one (only "Start over" may do that).
    if (people.length || !prev?.people || changes.resets !== seen.resets) {
      const data: PeopleFile = { v: 1, people, who, scanned: [...st.scanned].filter((id) => !unsaved.has(id)) };
      await dir.write('people.json', data);
      const day = new Date().toISOString().slice(0, 10);
      if (people.length) await dir.write(`people-${day}.json`, data); // a day's copy is never emptied
      const days = files.filter((n) => /^people-\d{4}-\d\d-\d\d\.json$/.test(n) && n !== `people-${day}.json`).sort();
      for (const old of days.slice(0, Math.max(0, days.length - 9))) await dir.remove(old).catch(() => {});
    }
    // 2b. Search topics, when they changed (a backup's topics are never replaced by ones that found nothing).
    const ts = await topicsReady();
    const anyFound = ts.topics.some((t) => t.keys.length || t.yes?.length || t.no?.length);
    const hasFile = files.includes('topics.json');
    if (topicChanges.n !== seenTopics || !hasFile || (force && anyFound)) {
      await dir.write('topics.json', { v: 1, topics: ts.topics });
    }
    // 2c. Duplicate sets you kept (never replaced by an empty list unless you emptied it here).
    const ks = await keptReady();
    if (keptChanges.n !== seenKept || (!files.includes('kept.json') && ks.sets.length) || (force && ks.sets.length)) {
      if (ks.sets.length || files.includes('kept.json')) await dir.write('kept.json', { v: 1, sets: ks.sets });
    }
    // 3. The library, when it changed: never an empty one over a full one, and a much smaller one only after you say
    // so (choosing another folder, or a Google Photos or Drive read that didn't finish, would otherwise drop most of it).
    let photos = prev?.photos ?? 0;
    if (libWasDirty || force || !files.includes('library.json')) {
      const d = await lib.load();
      const saved = prev?.photos ?? 0;
      if (d.items.length && muchSmaller(d.items.length, saved) && !smallerOk && files.includes('library.json')) {
        status.shrunk = { saved, now: d.items.length };
        libDirty = true; // saved once you decide
      } else if (d.items.length || !saved) {
        if (smallerOk && files.includes('library.json')) {
          // Keep the bigger list as a dated file too (the 3 newest are kept).
          const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
          await dir.write(`library-before-${stamp}.json`, await dir.read('library.json'));
          const old = files.filter((n) => /^library-before-.+\.json$/.test(n)).sort();
          for (const n of old.slice(0, Math.max(0, old.length - 2))) await dir.remove(n).catch(() => {});
        }
        await dir.write('library.json', d); photos = d.items.length;
        smallerOk = false; status.shrunk = undefined;
      }
    }
    const m: Manifest = { app: 'Photo Organizer', v: 1, savedAt: new Date().toISOString(), photos, faces: st.faces.size, people: st.people.size, named: [...st.people.values()].filter((p) => p.name).length, pictures: ps.recs.size, sorted: ss.recs.size, fixes: ss.fixes.size, ...(st.next.scanned.size ? { next: st.next.scanned.size } : {}), ...(aiCount ? { ai: aiCount } : {}) };
    await dir.write('backup.json', m);
    // Face files no face points to any more (after "Start over", or replaced by newer files) are removed last.
    const used = new Set([...st.faces.values()].map((f) => f.b));
    for (const n of files) { const c = chunkNo(n); if (c != null && !used.has(c)) await dir.remove(n).catch(() => {}); }
    const usedNew = new Set([...st.next.faces.values()].map((f) => f.b));
    for (const n of files) { const c = chunkNo(n, 'newfaces'); if (c != null && !usedNew.has(c)) await dir.remove(n).catch(() => {}); }
    const usedPics = new Set([...ps.recs.values()].map((r) => r.b));
    for (const n of files) { const c = chunkNo(n, 'pictures'); if (c != null && !usedPics.has(c)) await dir.remove(n).catch(() => {}); }
    const usedSort = new Set([...ss.recs.values()].map((r) => r.b));
    for (const n of files) { const c = chunkNo(n, 'sort'); if (c != null && !usedSort.has(c)) await dir.remove(n).catch(() => {}); }
    const usedAi = new Set([...(await aiReady()).recs.values()].map((r) => r.b));
    for (const n of files) { const c = chunkNo(n, 'gemma'); if (c != null && !usedAi.has(c)) await dir.remove(n).catch(() => {}); }
    seen = before;
    seenAi = aiBefore;
    seenPics = picsBefore;
    seenTopics = topicsBefore;
    seenKept = keptBefore;
    seenSort = sortBefore;
    status.saved = m; status.savedAt = m.savedAt; setKnown(m.savedAt);
    status.unsaved = changes.edits !== seen.edits || changes.faces !== seen.faces || picChanges.n !== seenPics || topicChanges.n !== seenTopics || keptChanges.n !== seenKept || sortChanges.n !== seenSort.n || sortChanges.edits !== seenSort.edits || aiChanges.n !== seenAi || libDirty;
  } catch (e) {
    libDirty ||= libWasDirty;
    if ((e as Error).message === NEEDS_SIGN_IN) { status.needsSignIn = true; status.unsaved = true; return; }
    status.error = `The backup couldn't be saved: ${(e as Error).message}`;
    status.unsaved = true;
  } finally {
    status.saving = false; tell();
  }
}

// ---------- choosing a folder, restoring ----------
async function pick(): Promise<Dir> {
  return (window as any).showDirectoryPicker({ id: 'po-backup', mode: 'readwrite', startIn: 'documents' });
}

/** What this browser has, to compare with a backup's counts. */
async function mine() {
  const st = await ready();
  const ps = await picturesReady();
  const ss = await sortReady();
  const as = await aiReady();
  return {
    st, ps, ss, as, ai: as.recs.size,
    faces: st.faces.size, people: st.people.size, named: [...st.people.values()].filter((p) => p.name).length,
    photos: (await lib?.load())?.items.length ?? 0, pictures: ps.recs.size, sorted: ss.recs.size, fixes: ss.fixes.size, next: st.next.scanned.size,
  };
}
type Mine = Awaited<ReturnType<typeof mine>>;
/** The backup has something this browser doesn't (more faces, names, photos read again with the stronger face AI…). */
const backupAhead = (m: Manifest, b: Mine) =>
  m.faces > b.faces || m.people > b.people || m.named > b.named || m.photos > b.photos || (m.pictures ?? 0) > b.pictures
  || (m.sorted ?? 0) > b.sorted || (m.fixes ?? 0) > b.fixes || (m.next ?? 0) > b.next || (m.ai ?? 0) > b.ai;
/** This browser has something the backup doesn't. */
const browserAhead = (m: Manifest, b: Mine) =>
  b.faces > m.faces || b.people > m.people || b.named > m.named || b.photos > m.photos || b.pictures > (m.pictures ?? 0)
  || b.sorted > (m.sorted ?? 0) || b.fixes > (m.fixes ?? 0) || b.next > (m.next ?? 0) || b.ai > (m.ai ?? 0);

/**
 * True (and saving stops, with "load the newer backup" offered) when the backup was saved by another computer since
 * this browser last saved or loaded it. A browser that never noted it (before this check existed) may carry on only
 * when it has everything the backup has.
 */
async function newerThanMine(m: Manifest | undefined): Promise<boolean> {
  if (!m) return false;
  const k = known();
  if (k === m.savedAt) return false;
  if (!k && !backupAhead(m, await mine())) { setKnown(m.savedAt); return false; }
  status.newer = m; tell();
  return true;
}
/** Looks once whether another computer saved newer work (when the app opens, and after signing in). */
async function checkNewer() {
  if (!dir) return;
  try { await newerThanMine(await hasBackup(dir)); } catch { /* looked at again on the next save */ }
}

/** Starts saving to `target`, writing everything afresh (old face files are removed once the new ones are saved). */
async function useStore(target: Store, existing: Manifest | undefined, b: Mine) {
  dir = target; status.folder = target.label; status.where = target.drive ? 'drive' : 'local'; status.account = target.drive?.account;
  status.needsPermission = false; status.needsSignIn = false; status.newer = undefined;
  status.saved = existing; status.savedAt = existing?.savedAt;
  setKnown(existing?.savedAt);
  await remember(target);
  await markBackedUp([...b.st.faces.keys()], undefined);
  await markNextBackedUp([...b.st.next.faces.keys()], undefined);
  await markPicsBackedUp([...b.ps.recs.keys()], undefined);
  await markSortBackedUp([...b.ss.recs.keys()], undefined);
  await markAiBackedUp([...b.as.recs.keys()], undefined);
  await save(true);
}

/**
 * The user picks where backups go. If that folder already holds a backup, nothing is written yet: the caller asks
 * whether to restore it, or (only when this browser has at least as much) to keep saving there.
 */
export async function chooseFolder(): Promise<{ existing?: Manifest; canContinue: boolean; use: () => Promise<void>; restore: () => Promise<void> }> {
  const picked = await pick();
  const target = await backupDirIn(picked, true);
  if (!target) throw new Error('The app can’t create its backup folder there. Try another folder.');
  const existing = await hasBackup(target);
  const b = await mine();
  // Saving over an existing backup is only offered when nothing in it can be lost (the stronger face AI's reading too).
  const canContinue = !existing || !backupAhead(existing, b);
  const use = async () => { if (canContinue) await useStore(target, existing, b); };
  return { existing, canContinue, use, restore: () => restoreFrom(target) };
}

/** The user picks a folder holding a backup; it replaces what's in this browser. */
export async function findBackup(): Promise<{ manifest: Manifest; restore: () => Promise<void> }> {
  const picked = await pick();
  const target = await backupDirIn(picked, false);
  const manifest = target && (await hasBackup(target));
  if (!target || !manifest) throw new Error(`No backup found in “${picked.name}”. Choose the folder called “${BACKUP_FOLDER}” or the folder that contains it.`);
  return { manifest, restore: () => restoreFrom(target) };
}

export type DriveResult =
  | { done: 'saving'; account: string } // no backup in this Drive yet, or this browser has everything it has: saving there
  | { done: 'restored'; account: string } // the backup was loaded into this browser (the app reopens)
  | { done: 'choose'; account: string; manifest: Manifest; restore: () => Promise<void>; keepMine: () => Promise<void> }; // both have work the other lacks (keepMine first copies the backup into a "replaced-…" folder)

/**
 * "Sign in with Google" (needs a click): the backup goes to the "Photo Organizer backup" folder in that account's
 * Drive. If the folder holds a backup with work this browser lacks (another computer's), it's loaded automatically;
 * if this browser also has work the backup lacks, nothing is replaced and you choose.
 */
export async function connectDrive(): Promise<DriveResult> {
  await signIn();
  const { email } = await whoAmI();
  const account = email || 'your Google account';
  // Same account as before and no other computer saved since: just carry on.
  const r = await remembered();
  const folderId = r?.drive && r.drive.account === account ? r.drive.folderId : await folderIn('root', BACKUP_FOLDER, true);
  if (!folderId) throw new Error('Google Drive: the backup folder could not be made.');
  const target = driveStore(folderId, account);
  const existing = await hasBackup(target);
  const b = await mine();
  if (existing && r?.drive?.folderId === folderId && known() === existing.savedAt) {
    dir = target; status.folder = target.label; status.where = 'drive'; status.account = account;
    status.needsSignIn = false; status.newer = undefined; status.saved = existing; status.savedAt = existing.savedAt; tell();
    await check(); await save(true);
    return { done: 'saving', account };
  }
  if (!existing || !backupAhead(existing, b)) { await useStore(target, existing, b); return { done: 'saving', account }; }
  const empty = b.photos === 0 && b.faces === 0 && b.pictures === 0 && b.sorted === 0 && b.ai === 0;
  if (empty || !browserAhead(existing, b)) { await restoreFrom(target); return { done: 'restored', account }; }
  const keepMine = async () => {
    // Nothing is lost: the backup as it is now is first copied into a folder of its own, then this browser's is saved.
    const sub = `replaced-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
    for (const n of await target.names()) await target.copyToSub(sub, n);
    await useStore(target, existing, b);
  };
  return { done: 'choose', account, manifest: existing, restore: () => restoreFrom(target), keepMine };
}

/** The backup is newer (another computer saved to it): load it into this browser. */
export async function loadNewer(): Promise<void> {
  if (!dir) return;
  if (status.where === 'drive' && !hasToken()) await signIn();
  await restoreFrom(dir);
}

/** After the Google sign-in ran out: sign in again (needs a click) and carry on saving. */
export async function signInAgain(): Promise<void> {
  if (status.where !== 'drive' || !dir) { await connectDrive(); return; }
  await signIn();
  status.needsSignIn = false; tell();
  await checkNewer();
  await check();
  await save(true);
}

async function restoreFrom(target: Store) {
  if (!lib) return;
  // A file that isn't there is skipped; a sign-in that ran out stops the restore (nothing half-loaded).
  const opt = <T,>(p: Promise<T>) => p.catch((e) => { if ((e as Error).message === NEEDS_SIGN_IN) throw e; return undefined; });
  const all = await target.names();
  const library = await opt(readJson<Parameters<Library['replaceAll']>[0]>(target, 'library.json'));
  const pf = await opt(readJson<PeopleFile>(target, 'people.json'));
  const faces: StoredFace[] = [];
  if (pf) {
    for (const n of chunks(all, 'faces').sort((a, b) => a - b)) {
      const rows = await readJson<FaceRow[]>(target, chunkName(n));
      for (const r of rows) { const person = pf.who[r.k]; if (person) faces.push({ ...fromFaceRow(r), person, b: n }); }
    }
  }
  const nf = await opt(readJson<NewFacesFile>(target, 'newfaces.json'));
  const newFaces: (Face & { b: number })[] = [];
  if (nf) for (const n of chunks(all, 'newfaces').sort((a, b) => a - b)) for (const r of await readJson<FaceRow[]>(target, chunkName(n, 'newfaces'))) newFaces.push({ ...fromFaceRow(r), b: n });
  const pics: PicRec[] = [];
  for (const n of chunks(all, 'pictures').sort((a, b) => a - b)) {
    for (const w of await readJson<PicRow[]>(target, chunkName(n, 'pictures'))) pics.push(fromPicRow(w, n));
  }
  const topics = await opt(readJson<{ topics: Topic[] }>(target, 'topics.json'));
  const sorted: SortRec[] = [];
  for (const n of chunks(all, 'sort').sort((a, b) => a - b)) {
    for (const w of await readJson<SortRow[]>(target, chunkName(n, 'sort'))) sorted.push(fromSortRow(w, n));
  }
  const aiSealed: { n: number; rows: AiRow[] }[] = [];
  for (const n of chunks(all, 'gemma').sort((a, b) => a - b)) aiSealed.push({ n, rows: await readJson<AiRow[]>(target, chunkName(n, 'gemma')) });
  const aiOpen = all.includes('gemma-open.json') ? await opt(readJson<AiRow[]>(target, 'gemma-open.json')) : undefined;
  const aiRecs = joinAiRows(aiSealed, aiOpen);
  const cleanup = await opt(readJson<CleanupFile>(target, 'cleanup.json'));
  const kept = await opt(readJson<{ sets: string[][] }>(target, 'kept.json'));
  if (library) await lib.replaceAll(library);
  if (pics.length) await replaceAllPics(pics);
  if (topics?.topics?.length) await replaceAllTopics(topics.topics);
  if (kept?.sets?.length) await replaceAllKept(kept.sets);
  if (aiRecs.length) await replaceAllAi(aiRecs);
  if (sorted.length || cleanup?.fixes?.length) await replaceAllSort(sorted, cleanup?.fixes ?? [], cleanup?.checks ?? []);
  if (pf) {
    const people: Person[] = pf.people.map((p) => ({ id: p.id, name: p.name, n: p.n, cover: p.cover, sum: unf32(p.s), ...(p.x != null ? { stranger: p.x === 1 } : {}), ...(p.no?.length ? { no: p.no } : {}) }));
    await replaceAll(people, faces, pf.scanned);
  }
  if (nf) { const done = new Set(nf.scanned); await replaceNext(newFaces.filter((f) => done.has(f.itemId)), nf.scanned); }
  dir = target; status.folder = target.label; status.where = target.drive ? 'drive' : 'local'; status.account = target.drive?.account;
  status.needsPermission = false; status.needsSignIn = false; status.newer = undefined;
  await remember(target);
  seen = { ...changes };
  seenPics = picChanges.n;
  seenTopics = topicChanges.n;
  seenKept = keptChanges.n;
  seenSort = { ...sortChanges };
  seenAi = aiChanges.n;
  status.saved = await hasBackup(target); status.savedAt = status.saved?.savedAt; status.unsaved = false;
  setKnown(status.savedAt);
  tell();
}
