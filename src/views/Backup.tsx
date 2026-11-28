import { useState } from 'react';
import { allowAgain, BACKUP_FOLDER, bringBackLibrary, chooseFolder, connectDrive, findBackup, loadNewer, localFolders, save, saveSmaller, signInAgain, useBackup, type DriveResult, type Manifest } from '../lib/backup';

export function when(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
const what = (m: Manifest) => `${m.photos.toLocaleString()} photos, ${m.faces.toLocaleString()} faces, ${m.people.toLocaleString()} people (${m.named.toLocaleString()} named)${m.pictures ? `, ${m.pictures.toLocaleString()} pictures compared` : ''}${m.next ? `, ${m.next.toLocaleString()} photos read again with the stronger face AI` : ''}`;

/** The photo list became much smaller than the backup's: bring the saved list back, or say the smaller one is right. */
export function ShrunkNotice({ onError, style }: { onError: (message: string) => void; style?: React.CSSProperties }) {
  const b = useBackup();
  const s = b.shrunk;
  if (!s) return null;
  return (
    <div className="notice row" style={style}>
      <span>The app now has {s.now.toLocaleString()} photos, but your backup has {s.saved.toLocaleString()}. This happens when another folder is chosen, or Google Photos or Drive wasn't read to the end. The backup keeps the bigger list until you decide. Your photos themselves aren't touched either way.</span>
      <button className="btn primary" onClick={() => { if (confirm(`Bring back the backup's list of ${s.saved.toLocaleString()} photos? The app's current list of ${s.now.toLocaleString()} is replaced (no files are changed), and the app reopens.`)) bringBackLibrary().catch((e) => onError((e as Error).message)); }}>Bring back the {s.saved.toLocaleString()}</button>
      <button className="btn" onClick={() => { if (confirm(`Save the list of ${s.now.toLocaleString()} photos in the backup? The bigger list is kept as a separate file too.`)) saveSmaller().catch((e) => onError((e as Error).message)); }}>The {s.now.toLocaleString()} are right: save them</button>
    </div>
  );
}

/**
 * Shown at the top of every page while the backup needs you: signing in with Google (so it's kept in your Drive and
 * any computer signed in as you loads it), or loading newer work another computer saved.
 */
export function BackupNotice({ demo }: { demo: boolean }) {
  const b = useBackup();
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [choice, setChoice] = useState<Extract<DriveResult, { done: 'choose' }> | null>(null);
  if (demo) return null;
  const fail = (e: unknown) => { setErr((e as Error).message); setBusy(''); };
  const signIn = async () => {
    setErr(''); setBusy('Signing in…');
    try {
      if (b.where === 'drive') { await signInAgain(); setBusy(''); return; }
      const r = await connectDrive();
      if (r.done === 'restored') { setBusy('Loaded your backup. Reopening…'); location.reload(); return; }
      if (r.done === 'choose') { setChoice(r); setBusy(''); return; }
      setBusy('');
    } catch (e) { fail(e); }
  };
  if (choice) {
    return (
      <div className="notice" style={{ marginBottom: 12 }}>
        <p style={{ marginTop: 0 }}>Your Google Drive ({choice.account}) has a backup from {when(choice.manifest.savedAt)}: {what(choice.manifest)}. It has work this computer doesn't, and this computer has work it doesn't.</p>
        <div className="row">
          <button className="btn primary" disabled={!!busy} onClick={async () => { setBusy('Loading your backup… this can take a few minutes.'); try { await choice.restore(); location.reload(); } catch (e) { fail(e); } }}>Load the backup from Drive</button>
          <button className="btn" disabled={!!busy} onClick={async () => { setBusy('Saving this computer’s work…'); try { await choice.keepMine(); setChoice(null); setBusy(''); } catch (e) { fail(e); } }}>Keep this computer’s (the Drive backup is kept in a “replaced” folder)</button>
          <button className="btn" disabled={!!busy} onClick={() => setChoice(null)}>Not now</button>
        </div>
        {busy && <p className="muted">{busy}</p>}
        {err && <p className="error">{err}</p>}
      </div>
    );
  }
  if (b.newer) {
    return (
      <div className="notice" style={{ marginBottom: 12 }}>
        <p style={{ marginTop: 0 }}>Another computer saved newer work to your backup ({when(b.newer.savedAt)}: {what(b.newer)}). This computer stopped saving, so that work isn’t lost.</p>
        <div className="row">
          <button className="btn primary" disabled={!!busy} onClick={async () => { setErr(''); setBusy('Loading the newer backup… this can take a few minutes.'); try { await loadNewer(); location.reload(); } catch (e) { fail(e); } }}>Load the newer backup</button>
        </div>
        {busy && <p className="muted">{busy}</p>}
        {err && <p className="error">{err}</p>}
      </div>
    );
  }
  if (!b.needsSignIn) return null;
  return (
    <div className="notice row" style={{ marginBottom: 12 }}>
      <span>{b.where === 'drive'
        ? <>Sign in with Google to keep saving your backup in your Drive ({b.account}).</>
        : <>Sign in with Google to keep your work (library, faces, names, the face AI’s reading) in your Google Drive. Any computer signed in with the same account loads it by itself.</>}</span>
      <button className="btn primary" disabled={!!busy} onClick={signIn}>Sign in with Google</button>
      {busy && <span className="muted">{busy}</span>}
      {err && <span className="error">{err}</span>}
    </div>
  );
}

/** Where the safe copy goes, and restoring it. */
export function BackupPanel({ demo }: { demo: boolean }) {
  const b = useBackup();
  const [found, setFound] = useState<{ m: Manifest; canContinue?: boolean; use?: () => Promise<void>; restore: () => Promise<void> } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const fail = (e: unknown) => { if ((e as Error).name !== 'AbortError') setErr((e as Error).message); setBusy(''); };
  const choose = async () => {
    setErr(''); setFound(null);
    try {
      const r = await chooseFolder();
      if (r.existing) { setFound({ m: r.existing, canContinue: r.canContinue, use: r.use, restore: r.restore }); return; }
      setBusy('Saving the first backup…'); await r.use(); setBusy('');
    } catch (e) { fail(e); }
  };
  const look = async () => {
    setErr(''); setFound(null);
    try { const r = await findBackup(); setFound({ m: r.manifest, restore: r.restore }); } catch (e) { fail(e); }
  };
  const restore = async () => {
    if (!found) return;
    setBusy('Restoring… this can take a minute.');
    try { await found.restore(); location.reload(); } catch (e) { fail(e); }
  };
  if (demo) return <section className="panel"><h2>Backup</h2><p className="muted">Backups are off for the sample photos.</p></section>;
  return (
    <section className="panel" id="backup">
      <h2>Backup</h2>
      <p className="muted">The app keeps your library, faces, names and compared pictures in this browser. The backup keeps a copy in your Google Drive, tied to the Google account you sign in with, so nothing is lost if Chrome's data is cleared, and any computer signed in with the same account loads it. It saves by itself a few seconds after you name or join people, and every few minutes otherwise. A computer never saves over newer work from another computer.</p>
      <BackupNotice demo={demo} />
      {b.folder ? (
        <p style={{ margin: 0 }}>
          Saving to <b>{BACKUP_FOLDER}</b> in <b>{b.folder}</b>. {b.saving ? 'Saving now…' : b.savedAt ? <>Last saved {when(b.savedAt)}{b.unsaved ? ', newer changes are saved soon' : ''}.</> : 'Not saved yet.'}
          {b.saved && <span className="muted"> In the backup: {what(b.saved)}.</span>}
        </p>
      ) : null}
      <ShrunkNotice onError={setErr} />
      {b.needsPermission && <div className="notice row"><span>Chrome needs your OK to keep saving the backup.</span><button className="btn primary" onClick={() => allowAgain().catch(fail)}>Allow saving</button></div>}
      {(b.error || err) && <p className="error">{err || b.error}</p>}
      {found && (
        <div className="confirm">
          <span>{found.use ? 'This folder already has a backup' : 'Found a backup'} from {when(found.m.savedAt)}: {what(found.m)}.</span>
          <span className="muted">Restoring replaces what the app has in this browser right now with the backup.{found.use && !found.canContinue ? ' Saving over it isn’t offered, because the backup has more than this browser: restore it, or choose another folder.' : ''}</span>
          <div className="row">
            <button className="btn primary" disabled={!!busy} onClick={restore}>Restore this backup</button>
            {found.use && found.canContinue && <button className="btn" disabled={!!busy} onClick={async () => { const use = found.use!; setFound(null); setBusy('Saving…'); try { await use(); setBusy(''); } catch (e) { fail(e); } }}>Keep saving here</button>}
            <button className="btn" disabled={!!busy} onClick={() => setFound(null)}>Cancel</button>
          </div>
        </div>
      )}
      {busy && <p className="muted">{busy}</p>}
      <div className="row">
        {b.folder && !b.needsPermission && !b.needsSignIn && !b.newer && <button className="btn" disabled={b.saving || !!busy} onClick={() => save(true)}>Save now</button>}
        {localFolders && <button className="btn" disabled={!!busy} onClick={choose}>{b.where === 'local' ? 'Change backup folder' : 'Use a folder on this computer instead'}</button>}
        {localFolders && <button className="btn" disabled={!!busy} onClick={look}>Restore from a folder</button>}
      </div>
    </section>
  );
}
