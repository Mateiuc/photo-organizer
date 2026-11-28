// On Clean up: Gemma 4 (the free AI on this PC) looks at all your photos, one by one, and its group goes into the
// Clean-up groups. Every answer is kept at once and copied to the Google Drive backup within seconds, so the run
// carries on from the last photo with an answer after any stop, on this computer or on another one.
import { useMemo, useState } from 'react';
import { signIn } from '../drive/api';
import type { Item } from '../lib/model';
import { useBackup } from '../lib/backup';
import { when } from './Backup';
import { startAi, stopAi, useAiRun } from '../ai/run';
import { aiLooks, answered, needsAi, retryAiUnreadable, useAi } from '../ai/store';
import { MODEL_NAME, roughTime } from '../ai/ollama';
import { hasFile } from '../local/fs';

export function GemmaRun({ all }: { all: Item[] }) {
  const st = useAi();
  const r = useAiRun();
  const bk = useBackup();
  const [err, setErr] = useState('');
  const photos = useMemo(() => all.filter(aiLooks), [all]);
  const c = useMemo(() => {
    let done = 0, unread = 0, left = 0, closed = 0;
    for (const it of photos) {
      const rec = st.recs.get(it.id);
      if (answered(rec)) done++; else if (rec?.x) unread++;
      if (needsAi(it, rec)) { left++; if (it.local && !hasFile(it.id)) closed++; }
    }
    return { done, unread, left, closed };
  }, [photos, st.v]); // eslint-disable-line react-hooks/exhaustive-deps
  const avg = r.secs.length ? r.secs.reduce((a, b) => a + b, 0) / r.secs.length : 0;
  const start = async (signInFirst: boolean) => {
    setErr('');
    if (signInFirst) { try { await signIn(); } catch (e) { setErr((e as Error).message); return; } }
    startAi(all);
  };
  const saved = bk.where === 'drive' ? `your Google Drive backup${bk.account ? ` (${bk.account})` : ''}` : 'the backup folder';
  const bkLine = bk.newer ? null
    : bk.needsSignIn || !bk.folder ? <span className="notice">The backup is off, so the answers stay only in this browser. Turn on the backup (top right) to carry on from another computer.</span>
    : bk.error ? <span className="notice">{bk.error}</span>
    : <span className="muted">Each answer is kept at once in this browser and copied to {saved} within seconds{bk.savedAt ? ` (last saved ${when(bk.savedAt)})` : ''}. After any stop it carries on from the last photo with an answer, here or on another computer signed in with the same Google account.</span>;

  return (
    <div className="panel">
      <h2 style={{ margin: 0 }}>{MODEL_NAME}: the free AI on this PC</h2>
      <p className="muted" style={{ margin: 0 }}>
        Looks at each photo and puts it in a group (it comes before the SigLIP 2 guess; your own fixes still win). It also writes what it sees, the text it reads and how many people. It runs in Ollama on this computer: no photo is sent anywhere. Set it up on the “Try the AI” page.
      </p>
      <div className="stats">
        <div><b>{c.done.toLocaleString()}</b><span>of {photos.length.toLocaleString()} photos have an answer</span></div>
        {c.left > 0 && <div><b>{c.left.toLocaleString()}</b><span>left{avg ? `, ${roughTime(avg * c.left)} at ${Math.round(avg)} s a photo` : ''}</span></div>}
      </div>
      {photos.length > 0 && <div className="progress"><i style={{ width: `${(100 * (c.done + c.unread)) / photos.length}%` }} /></div>}
      {r.running ? (
        <>
          <div className="muted">{r.waiting ?? (r.current ? `Looking at “${r.current}”: ${r.done.toLocaleString()} done in this run.` : 'Starting…')} The screen is kept on while it runs.</div>
          <div className="row"><button className="btn" onClick={stopAi}>Pause</button></div>
        </>
      ) : (
        <div className="row">
          {c.left - c.closed > 0 && <button className="btn primary" onClick={() => start(false)}>{c.done ? `Carry on: ${(c.left - c.closed).toLocaleString()} photos` : `Start: ${(c.left - c.closed).toLocaleString()} photos`}</button>}
          {c.left === 0 && photos.length > 0 && <span className="muted">All photos have an answer.</span>}
          {c.unread > 0 && <span className="muted">{c.unread.toLocaleString()} couldn’t be read (often HEIC or RAW). <button className="link" onClick={() => retryAiUnreadable()}>Try them again</button></span>}
        </div>
      )}
      {c.closed > 0 && <p className="muted" style={{ margin: 0 }}>{c.closed.toLocaleString()} photos are in a folder on this computer that isn’t open in this visit. Open it in “Choose photos” to include them.</p>}
      {!r.running && r.later.drive > 0 && (
        <div className="notice row" style={{ margin: 0 }}>
          <span>Your Google sign-in ran out, so {r.later.drive.toLocaleString()} photos from Google Drive are waiting.</span>
          <button className="btn primary" onClick={() => start(true)}>Sign in again and carry on</button>
        </div>
      )}
      {!r.running && r.later.gp > 0 && <p className="notice" style={{ margin: 0 }}>{r.later.gp.toLocaleString()} Google Photos photos are waiting: the Google Photos helper isn’t ready (open Google Photos in a tab, then carry on).</p>}
      {r.otherPc && <p className="notice" style={{ margin: 0 }}>Stopped: another computer saved newer work to your backup. Load it (see the note at the top), then carry on here.</p>}
      {r.error && !r.running && <p className="notice" style={{ margin: 0 }}>{r.error}</p>}
      {err && <p className="notice" style={{ margin: 0 }}>{err}</p>}
      {bkLine && <div>{bkLine}</div>}
    </div>
  );
}
