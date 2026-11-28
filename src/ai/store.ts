// What Gemma 4 (the free AI on this PC, see ollama.ts) said about each photo, kept in this browser and in the backup.
// Each answer is kept the moment it arrives, so a stopped run (PC restart, power cut, closed tab) carries on from the
// last photo that got an answer. The backup (lib/backup.ts) copies the answers to your Google Drive within seconds, so
// another computer signed in with the same Google account carries on from there too.
import { useEffect, useState } from 'react';
import { openDB, type IDBPDatabase } from 'idb';
import type { Item } from '../lib/model';
import { GROUP_BY_ID } from '../sort/groups';
import { GROUPS as AI_GROUPS, type Answer, type Group } from './ollama';

/**
 * One photo. g/d/s/t/p = the answer (group, description, what it sees, text read, people). x = the picture couldn't be
 * opened or the AI couldn't answer about it. m = the file's change time (files on this computer: changed files are
 * looked at again). b = which backup file holds it (none = not in a sealed backup file yet).
 */
export interface AiRec { id: string; g?: Group; d?: string; s?: string[]; t?: string; p?: number; x?: 1; m?: number; b?: number }

const DEMO = typeof location !== 'undefined' && new URLSearchParams(location.search).has('demo');
let dbp: Promise<IDBPDatabase> | null = null;
const db = () => (dbp ??= openDB(DEMO ? 'photo-organizer-gemma-demo' : 'photo-organizer-gemma', 1, {
  upgrade(d) { d.createObjectStore('recs', { keyPath: 'id' }); },
}));

export interface AiState { loaded: boolean; recs: Map<string, AiRec>; v: number }
const state: AiState = { loaded: false, recs: new Map(), v: 0 };
const listeners = new Set<() => void>();
let version = 0;
export const notifyAi = () => { state.v = ++version; listeners.forEach((f) => f()); };
/** Counted up on every new answer: the backup watches it. */
export const aiChanges = { n: 0 };
export function subscribeAi(f: () => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; }

let loading: Promise<void> | null = null;
async function load() {
  if (state.loaded) return;
  await (loading ??= (async () => {
    const all: AiRec[] = await (await db()).getAll('recs');
    all.forEach((r) => state.recs.set(r.id, r));
    state.loaded = true;
    notifyAi();
  })());
}
export async function aiReady(): Promise<AiState> { await load(); return state; }

export function useAi(): AiState {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set(version); listeners.add(f); load().catch(() => {}); return () => { listeners.delete(f); }; }, []);
  return state;
}

/** Photos Gemma looks at: photos and RAW files (screenshots are known from the file name already). */
export const aiLooks = (it: Item) => it.kind === 'photo' || it.kind === 'raw';
/** Gemma still has to look at this photo (never looked, or a file on this computer that changed since). */
export const needsAi = (it: Item, r?: AiRec) => aiLooks(it) && (!r || (!!it.local && r.m != null && r.m !== it.mtime));
/** An answer (not a photo that couldn't be read). */
export const answered = (r?: AiRec): r is AiRec & { g: Group } => !!r && !r.x && !!r.g;

export const recOf = (it: Item, a: Answer | undefined): AiRec => {
  const r: AiRec = a ? { id: it.id, g: a.group, d: a.description || undefined, s: a.sees.length ? a.sees : undefined, t: a.text || undefined, p: a.people || undefined } : { id: it.id, x: 1 };
  if (it.local) r.m = it.mtime;
  return r;
};

/** Keeps one photo's answer right away (one small write: nothing is lost if the PC stops a second later). */
export async function keepAnswer(r: AiRec) {
  await load();
  state.recs.set(r.id, r);
  await (await db()).put('recs', r);
  aiChanges.n++;
  notifyAi();
}

/** Lets the photos that couldn't be read be tried again. */
export async function retryAiUnreadable() {
  await load();
  const failed = [...state.recs.values()].filter((r) => r.x);
  const tx = (await db()).transaction('recs', 'readwrite');
  for (const r of failed) { state.recs.delete(r.id); tx.store.delete(r.id); }
  await tx.done;
  notifyAi();
}

/** Gemma's groups, as the Clean-up groups (Clean up has no Car, Animal or Nature group: those are "Everything else"). */
const TO_CLEANUP: Record<Group, string> = {
  document: 'docs', screenshot: 'shots', label: 'labels', screen_photo: 'screens', scan_tool: 'scantool', thermal: 'thermal',
  people: 'people', food: 'food', wiring: 'wires', lights: 'lights', house_work: 'house',
  animal: 'other', car: 'other', nature: 'other', other: 'other',
};
export const cleanupGroupOf = (g: Group): number => GROUP_BY_ID.get(TO_CLEANUP[g] ?? 'other') ?? GROUP_BY_ID.get('other')!;
export const allMapped = () => AI_GROUPS.every((g) => GROUP_BY_ID.has(TO_CLEANUP[g]));

// ---------- backup ----------
/** Answers are sealed into backup files of this many; the newest ones (fewer) sit in one small file that is rewritten. */
export const AI_CHUNK = 200;

export async function markAiBackedUp(ids: Iterable<string>, n: number | undefined) {
  await load();
  const tx = (await db()).transaction('recs', 'readwrite');
  for (const id of ids) {
    const r = state.recs.get(id);
    if (!r || r.b === n) continue;
    const nr = { ...r }; if (n == null) delete nr.b; else nr.b = n;
    state.recs.set(id, nr); tx.store.put(nr);
  }
  await tx.done;
}

/** Restore: the backup's answers replace what this browser has. */
export async function replaceAllAi(recs: AiRec[]) {
  await load();
  const tx = (await db()).transaction('recs', 'readwrite');
  await tx.store.clear();
  state.recs.clear();
  for (const r of recs) { state.recs.set(r.id, r); tx.store.put(r); }
  await tx.done;
  notifyAi();
}

/** Backup rows are the record itself (it is already small). */
export type AiRow = Omit<AiRec, 'b'>;
export const aiRow = (r: AiRec): AiRow => { const { b: _b, ...row } = r; return row; };

/**
 * Puts the backup's rows back together: sealed files first, then the open file. A photo in both (a save stopped between
 * writing a sealed file and rewriting the open one) keeps its sealed copy.
 */
export function joinAiRows(sealed: { n: number; rows: AiRow[] }[], open: AiRow[] | undefined): AiRec[] {
  const out = new Map<string, AiRec>();
  for (const { n, rows } of sealed) for (const r of rows) out.set(r.id, { ...r, b: n });
  for (const r of open ?? []) if (!out.has(r.id)) out.set(r.id, { ...r });
  return [...out.values()];
}
