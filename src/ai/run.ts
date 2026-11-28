// The Gemma 4 run over all your photos (about 28 s per photo on Cip's PC, so days for a big library). Made to be stopped
// and started again at any time:
// - every answer is kept the moment it arrives (ai/store.ts), and the backup copies it to Google Drive within seconds;
// - photos that already have an answer are never asked again, so a new run starts at the first photo without one;
// - when the app opens and a run was going (the PC restarted, the tab closed), it carries on by itself;
// - on another computer, the backup brings the answers along (same Google account), and the run carries on there.
// While it runs, the screen is kept on (where the browser allows it), so Windows doesn't put the PC to sleep.
import { useEffect, useState } from 'react';
import { NEEDS_SIGN_IN } from '../drive/api';
import { NO_HELPER, NOT_SIGNED_IN, RELOAD } from '../gphotos/bridge';
import type { Item } from '../lib/model';
import { hasFile } from '../local/fs';
import { sortOrder } from '../sort/store';
import { askPhoto, findOllama, hasModel, installedModels } from './ollama';
import { toJpeg } from './photo';
import { aiReady, keepAnswer, needsAi, recOf } from './store';

export interface AiRun {
  running: boolean;
  done: number; // answers in this run
  total: number; // photos this run set out to look at
  current?: string;
  startedAt?: number;
  /** Seconds the AI spent on the last photos (for the time left). */
  secs: number[];
  /** Waiting for something before it can go on (the AI program to answer…): the run goes on by itself after. */
  waiting?: string;
  error?: string;
  /** Photos left for later in this run, and why (Google sign-in ran out, Google Photos helper not ready). */
  later: { drive: number; gp: number; folder: number };
  /** The run stopped because another computer saved newer work to the backup. */
  otherPc?: boolean;
}
const idle = (): AiRun => ({ running: false, done: 0, total: 0, secs: [], later: { drive: 0, gp: 0, folder: 0 } });
let run: AiRun = idle();
const listeners = new Set<() => void>();
const tell = () => { run = { ...run }; listeners.forEach((f) => f()); };
export function useAiRun(): AiRun {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return run;
}

/** Set while a run should be going: the app carries on by itself when it opens and finds it set. */
const RESUME = 'po.resume.gemma';
export const wantsResume = () => { try { return localStorage.getItem(RESUME) === '1'; } catch { return false; } };
const setResume = (on: boolean) => { try { if (on) localStorage.setItem(RESUME, '1'); else localStorage.removeItem(RESUME); } catch { /* only the auto carry-on is lost */ } };

/** Set by the backup: true when another computer saved newer work, so this one must not go on alone. */
export const aiHooks: { blocked: () => boolean } = { blocked: () => false };

let stopper: AbortController | null = null;
/** Pause: stops after the photo in hand; the next start carries on from there. */
export function stopAi() { setResume(false); stopper?.abort(); }

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

// Keeps the screen (and so the PC) awake while the run goes. Browsers drop the lock when the tab is hidden: it is
// asked for again when the tab shows.
let lock: { release(): Promise<void> } | null = null;
async function keepAwake(on: boolean) {
  try {
    if (!on) { await lock?.release(); lock = null; return; }
    if (!lock && document.visibilityState === 'visible') lock = await (navigator as any).wakeLock?.request('screen') ?? null;
    (lock as any)?.addEventListener?.('release', () => { lock = null; });
  } catch { lock = null; }
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (run.running) keepAwake(true); });

/** The AI program didn't answer at all (closed, PC asleep, starting up), as opposed to answering with an error. */
const noAnswer = (e: unknown) => !(e as Error)?.message?.startsWith('The AI program answered');

/**
 * Looks at every photo without an answer yet, in a mixed order (so the groups soon hold a fair sample of all years).
 * Safe to stop and start again at any time.
 */
export async function startAi(items: Item[]) {
  if (run.running) return;
  const ac = new AbortController(); stopper = ac;
  setResume(true);
  run = { ...idle(), running: true, startedAt: Date.now() };
  tell();
  keepAwake(true);
  try {
    // 1. The AI program on this PC. Right after a restart it may still be starting: wait for it.
    for (let tries = 0; !ac.signal.aborted; tries++) {
      const f = await findOllama();
      if (f.state === 'ok') break;
      run.waiting = f.state === 'blocked'
        ? 'The AI program is running but doesn’t let this page in. Open “Try the AI” and run the setup file once.'
        : 'Waiting for the AI program (Ollama) to start on this PC… It goes on by itself.';
      tell();
      await sleep(Math.min(60_000, 5_000 * (tries + 1)), ac.signal);
    }
    if (ac.signal.aborted) return;
    run.waiting = undefined; tell();
    if (!hasModel(await installedModels())) throw new Error('The AI isn’t downloaded on this PC yet. Open “Try the AI”: it downloads it by itself.');

    // 2. The photos still to do. Files on this computer can only be read once their folder is open in this visit.
    const st = await aiReady();
    const todo = items.filter((it) => needsAi(it, st.recs.get(it.id)));
    run.later.folder = todo.filter((it) => it.local && !hasFile(it.id)).length;
    const list = todo.filter((it) => !it.local || hasFile(it.id));
    const at = new Map(list.map((it) => [it.id, sortOrder(it)]));
    list.sort((a, b) => at.get(a.id)! - at.get(b.id)!);
    run.total = list.length; tell();

    // 3. One photo at a time (the AI uses the whole PC); the next picture is fetched while the AI looks at this one.
    let driveOff = false, gpOff = false;
    const skip = (it: Item) => (driveOff && !it.local && !it.gp) || (gpOff && !!it.gp);
    let next = 0;
    const prepare = () => {
      while (next < list.length && skip(list[next])) next++;
      const it = list[next++];
      return it ? toJpeg(it).then((j) => ({ it, j, e: undefined as Error | undefined }), (e: Error) => ({ it, j: undefined, e })) : undefined;
    };
    let coming = prepare();
    while (coming && !ac.signal.aborted) {
      if (aiHooks.blocked()) { run.otherPc = true; setResume(false); break; }
      const got = await coming;
      if (skip(got.it)) { coming = prepare(); continue; }
      if (got.e?.message === NEEDS_SIGN_IN) { driveOff = true; coming = prepare(); continue; } // waits for "Sign in again"
      if (got.e && [NO_HELPER, NOT_SIGNED_IN, RELOAD].includes(got.e.message)) { gpOff = true; coming = prepare(); continue; }
      coming = prepare();
      run.current = got.it.name; tell();
      if (!got.j) { await keepAnswer(recOf(got.it, undefined)); run.done++; tell(); continue; } // couldn't be opened (HEIC, most RAW)
      // Ask; when the program doesn't answer (PC woke up, program restarting) wait and ask about the same photo again.
      for (let tries = 0; !ac.signal.aborted; tries++) {
        try {
          const a = await askPhoto(got.j.b64, ac.signal);
          await keepAnswer(recOf(got.it, a.answer));
          run.secs = [...run.secs.slice(-19), a.seconds];
          run.waiting = undefined;
          break;
        } catch (e) {
          if (ac.signal.aborted) break;
          if (!noAnswer(e) && tries >= 1) { await keepAnswer(recOf(got.it, undefined)); break; } // the AI failed on this one photo
          run.waiting = noAnswer(e) ? 'The AI program stopped answering. Trying again by itself…' : undefined; tell();
          await sleep(Math.min(60_000, 5_000 * (tries + 1)), ac.signal);
        }
      }
      if (ac.signal.aborted) break;
      run.done++; tell();
    }
    if (!ac.signal.aborted) {
      run.later.drive = driveOff ? list.filter((it) => !it.local && !it.gp && needsAi(it, st.recs.get(it.id))).length : 0;
      run.later.gp = gpOff ? list.filter((it) => !!it.gp && needsAi(it, st.recs.get(it.id))).length : 0;
      // Everything done (nothing left anywhere): nothing to carry on next time.
      if (!run.otherPc && !run.later.drive && !run.later.gp && !run.later.folder) setResume(false);
    }
  } catch (e) {
    run.error = (e as Error).message || String(e);
  } finally {
    run.running = false; run.current = undefined; run.waiting = undefined;
    stopper = null;
    keepAwake(false);
    tell();
  }
}

/** When the app opens: carries on a run that was going when the PC or the tab stopped. */
export function resumeAiIfWanted(items: Item[]) {
  if (wantsResume() && items.length && !run.running) startAi(items);
}
