import { useEffect, useMemo, useState } from 'react';
import { exactDuplicates, fmtDuration, fmtSize, hasCameraData, lesserCopy, pickKeeper, pickSame, worseReason, type Item } from '../lib/model';
import { coloursDiffer, lookAlikes } from '../pictures/compare';
import type { Similar } from '../pictures/groups';
import { comparable, needsLook, retryFailed, sharpKind, usePictures } from '../pictures/store';
import { sharpestOf } from '../read/plan';
import { comparePictures } from '../read/reader';
import { ReadProgress } from './ReadProgress';
import { Preview } from './Grid';
import { whatsAppVideoCopies } from '../lib/videos';
import { forgetKept, isKept, keepTogether, useKept } from '../pictures/kept';

type Tab = 'exact' | 'same' | 'video' | 'alike' | 'empty';
const newest = (a: Item[], b: Item[]) => (b[0].takenAt ?? '').localeCompare(a[0].takenAt ?? '');

/** One copy's details, so differences between copies are easy to see. */
function Details({ x, pathOf, why, note, dims }: { x: Item; pathOf: (id?: string) => string; why: string; note?: string; dims?: number[] }) {
  const src = x.takenFrom === 'camera' ? 'camera' : x.takenFrom === 'filename' ? 'file name' : x.takenFrom === 'file' ? 'file date' : 'upload date';
  return (
    <>
      <b>{x.name}</b>
      <span className="muted">{x.gp ? 'Google Photos' : pathOf(x.folderId) || 'Folder outside the scanned folders'}</span>
      {why ? <span className="tag extra">{why}</span> : !hasCameraData(x) && <span className="tag extra">No camera data</span>}
      {note && <span className="tag info">{note}</span>}
      <span>{x.takenAt ? x.takenAt.replace('T', ' ') : 'No date'} <span className="muted">· {src}</span></span>
      <span>{fmtSize(x.size)}{x.width ? ` · ${x.width}×${x.height}` : dims ? ` · ${dims[0]}×${dims[1]}` : ''}{x.durationMs ? ` · ${fmtDuration(x.durationMs)}` : ''}</span>
      {x.kind !== 'video' && <span className="muted">{x.camera ?? 'No camera'} · {x.lat != null ? 'has place' : 'no place'}</span>}
    </>
  );
}

/** On Scan: start, pause and progress of "Compare pictures" (the Duplicates check). */
export function ComparePanel({ all, readOnly, similar }: { all: Item[]; readOnly: boolean; similar: Similar }) {
  const st = usePictures();
  const photos = useMemo(() => all.filter(comparable), [all]);
  const left = useMemo(() => photos.filter((x) => needsLook(x, st.recs.get(x.id))).length, [photos, st.v]); // eslint-disable-line react-hooks/exhaustive-deps
  const failed = useMemo(() => photos.filter((x) => st.recs.get(x.id)?.x).length, [photos, st.v]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = st.run;
  if (!st.loaded) return <div className="panel"><span className="muted">Opening the picture comparison…</span></div>;
  return (
    <div className="panel">
      <h2 style={{ margin: 0 }}>Duplicates check</h2>
      {r.running ? <ReadProgress run={r} more="The sets below update every half minute." /> : (
        <>
          {left > 0 && <p className="muted">To find copies that aren't identical files, the app compares the pictures themselves, with an AI picture model from Google (MediaPipe). It looks at a small copy of each photo once, on this computer: no photo is sent anywhere. What it learns is kept in this browser and in your backup. Each photo is read only once: the same look also sorts it for Junk (its AI, about 370 MB, is downloaded the first time).</p>}
          <div className="row">
            {left > 0 && <button className="btn primary" disabled={readOnly && !all.some((x) => x.gp)} onClick={() => comparePictures(all)}>{left < photos.length ? `Compare ${left.toLocaleString()} new photos` : `Compare ${left.toLocaleString()} photos`}</button>}
            {left > 0 && <span className="muted">You can pause and carry on later.</span>}
            {left === 0 && <span className="muted">All {photos.length.toLocaleString()} photos have been compared, on this computer, with an AI picture model.{similar.working ? ' Working out the sets…' : ''}</span>}
            {failed > 0 && <span className="muted">{failed.toLocaleString()} couldn't be read (often HEIC or RAW files the browser can't open). <button className="link" onClick={() => retryFailed()}>Try them again</button></span>}
          </div>
          {readOnly && left > 0 && !all.some((x) => x.gp) && <p className="muted">Open your photos first (Choose photos) so the app can read them.</p>}
        </>
      )}
      {r.error && !r.running && <p className="notice">{r.error}</p>}
    </div>
  );
}

/** On Duplicates: how far the Duplicates check on the Scan page is. */
function CompareNote({ all, onScan }: { all: Item[]; onScan?: () => void }) {
  const st = usePictures();
  const photos = useMemo(() => all.filter(comparable), [all]);
  const left = useMemo(() => photos.filter((x) => needsLook(x, st.recs.get(x.id))).length, [photos, st.v]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st.loaded || (!left && !st.run.running)) return null;
  return (
    <div className="notice row" style={{ margin: 0 }}>
      <span>{st.run.running ? `The Duplicates check is going: ${st.run.done.toLocaleString()} of ${st.run.total.toLocaleString()} read. The sets below update every half minute.` : `${left.toLocaleString()} photos are not compared yet.`}</span>
      {onScan && <button className="btn" onClick={onScan}>Open Scan</button>}
    </div>
  );
}

export function Duplicates({ items, all, similar, pathOf, onTrash, onOpen, readOnly, local, onScan }: {
  items: Item[]; all: Item[]; similar: Similar; pathOf: (id?: string) => string; onTrash: (list: Item[]) => void; onOpen: (list: Item[], i: number) => void; readOnly: boolean; local?: boolean; onScan?: () => void;
}) {
  // Google Photos copies go to Google Photos' Trash through the helper add-on; files in a folder or Drive need it open.
  const canRemove = (x: Item) => !!x.gp || !readOnly;
  const [tab, setTab] = useState<Tab>('exact');
  const pics = usePictures();
  const [alike, setAlike] = useState(() => { try { return Number(localStorage.getItem('po.alike')) || 90; } catch { return 90; } });
  const shownIds = useMemo(() => new Set(items.map((x) => x.id)), [items]);
  const inView = (gs: Item[][]) => gs.map((g) => g.filter((x) => shownIds.has(x.id))).filter((g) => g.length > 1);
  const exact = useMemo(() => exactDuplicates(items), [items]);
  // WhatsApp copies of videos; a copy that is also an identical file of another is already in that tab.
  // Always from all photos and videos: the filters at the top (like "Photos") would leave the videos out.
  const videos = useMemo(() => { const inExact = new Set(exactDuplicates(all).flatMap((g) => g.slice(1).map((x) => x.id))); return whatsAppVideoCopies(all.filter((x) => !inExact.has(x.id)), pathOf).sort(newest); }, [all, pathOf]);
  const same = useMemo(() => inView(similar.same).sort(newest), [similar.same, shownIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const alikeGroups = useMemo(() => inView(lookAlikes(similar.pairs, alike / 100).map((g) => g.map((i) => similar.byIndex[i]).sort((a, b) => (a.takenAt ?? '').localeCompare(b.takenAt ?? '')))).sort(newest), [similar.pairs, similar.byIndex, alike, shownIds]); // eslint-disable-line react-hooks/exhaustive-deps
  // Google Photos items whose size isn't known yet also show 0 bytes, so they never count as empty.
  const empty = useMemo(() => { const e = items.filter((x) => x.size === 0 && !x.gp); return e.length ? [e] : []; }, [items]);
  // Sets you said to keep as they are ("Keep both") are left out, unless you ask to see them.
  const kept = useKept();
  const [showKept, setShowKept] = useState(false);
  const [lastKept, setLastKept] = useState<string[] | null>(null);
  const notKept = (gs: Item[][]) => gs.filter((g) => !isKept(kept.sets, g.map((x) => x.id)));
  const keptOnly = (gs: Item[][]) => gs.filter((g) => isKept(kept.sets, g.map((x) => x.id)));
  const all4 = tab === 'exact' ? exact : tab === 'same' ? same : tab === 'video' ? videos : tab === 'alike' ? alikeGroups : empty;
  const groups = useMemo(() => (tab === 'empty' ? all4 : showKept ? keptOnly(all4) : notKept(all4)), [all4, tab, showKept, kept.v]); // eslint-disable-line react-hooks/exhaustive-deps
  const keptCount = useMemo(() => (tab === 'empty' ? 0 : keptOnly(all4).length), [all4, tab, kept.v]); // eslint-disable-line react-hooks/exhaustive-deps
  const keepAll = async (g: Item[]) => {
    const ids = g.map((x) => x.id);
    setChanged((m) => { const n = new Map(m); ids.forEach((id) => n.delete(id)); return n; });
    await keepTogether(ids);
    setLastKept(ids);
  };
  // "Remove both": every copy of this set marked. They still go through the same list and trash (with Undo).
  const removeAll = (g: Item[]) => setChanged((m) => { const n = new Map(m); g.forEach((x) => canRemove(x) && n.set(x.id, true)); return n; });
  const rec = (x: Item) => pics.recs.get(x.id);
  // Picture size: from the file's own data, or else as measured when the picture was compared.
  const dims = (x: Item) => { const r = rec(x); return !x.width && r?.pw && r.ph ? [r.pw, r.ph] : undefined; };
  const pixels = (x: Item) => (x.width && x.height ? x.width * x.height : (rec(x)?.pw ?? 0) * (rec(x)?.ph ?? 0));
  const keeperOf = (g: Item[]) => (tab === 'same' ? pickSame(g, pathOf, pixels) : tab === 'video' ? g[0] : pickKeeper(g, pathOf));
  const edited = (x: Item, keep: Item) => { const a = rec(x)?.c, b = rec(keep)?.c; return x !== keep && !!a && !!b && coloursDiffer(a, b); };
  const reason = (x: Item, keep: Item) => {
    if (tab === 'alike' || tab === 'empty' || x === keep) return '';
    if (tab === 'same' && edited(x, keep)) return '';
    if (tab === 'video') return 'WhatsApp copy';
    return worseReason(x, keep, pathOf) || (tab === 'same' ? lesserCopy(x, keep, pixels) : '');
  };

  // What the app suggests removing. Identical files: all but the best one. Same photo: only copies that are clearly
  // worse than the one kept. Look-alikes: nothing; that's for you to choose.
  const suggested = useMemo(() => {
    const out = new Set<string>();
    if (showKept) return out; // sets you kept: nothing is marked
    if (tab === 'empty') { groups.flat().forEach((x) => out.add(x.id)); return out; }
    if (tab === 'alike') return out;
    for (const g of groups) {
      const keep = keeperOf(g);
      // A Google Photos copy is only suggested when the copy kept is in Google Photos too; otherwise it's your choice.
      const ok = (x: Item) => canRemove(x) && (!x.gp || !!keep.gp);
      if (tab === 'exact') g.forEach((x) => x !== keep && ok(x) && out.add(x.id));
      else g.forEach((x) => ok(x) && reason(x, keep) && out.add(x.id));
    }
    return out;
  }, [groups, pathOf, tab, pics.v, showKept]); // eslint-disable-line react-hooks/exhaustive-deps
  const [changed, setChanged] = useState<Map<string, boolean>>(new Map());
  const isOut = (x: Item) => !showKept && canRemove(x) && (changed.get(x.id) ?? suggested.has(x.id));
  const toggle = (x: Item, g: Item[]) => {
    const next = !isOut(x);
    setChanged((m) => new Map(m).set(x.id, next));
  };
  // The sharpest of a set, comparing only photos whose small picture was made the same way.
  const sharpest = (g: Item[]) => g[sharpestOf(g.map((x) => rec(x)?.sh ?? 0), g.map((x) => sharpKind(x, rec(x))))];
  const keepSharpest = (g: Item[]) => {
    const best = sharpest(g);
    setChanged((m) => { const n = new Map(m); g.forEach((x) => n.set(x.id, x !== best)); return n; });
  };

  // The copy the app suggests keeping in each set (look-alikes: the sharpest).
  const keeperShown = (g: Item[]) => (tab === 'alike' ? sharpest(g) : keeperOf(g));
  // A page of up to 60 sets. Every button acts on the sets of this page only. Sets moved to the trash or kept leave
  // the page; once the page is empty, the next 60 load. "Next page" leaves this page's sets for later.
  const PAGE = 60;
  const [off, setOff] = useState(0);
  const [pageIds, setPageIds] = useState<Set<string> | null>(null);
  const pageGroups = useMemo(() => (pageIds ? groups.filter((g) => g.some((x) => pageIds.has(x.id))) : []), [groups, pageIds]);
  const loadPage = (o: number) => { const start = Math.max(0, Math.min(o, Math.max(0, groups.length - 1))); setOff(start); setPageIds(new Set(groups.slice(start, start + PAGE).flat().map((x) => x.id))); };
  useEffect(() => { if (groups.length && !pageGroups.length) loadPage(Math.min(off, Math.max(0, groups.length - PAGE))); }, [groups, pageGroups.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Select all": every file of this page marked, the suggested best ones too. You then click Keep on the ones to save.
  const markAll = (on: boolean) => setChanged((m) => { const n = new Map(m); pageGroups.forEach((g) => g.forEach((x) => canRemove(x) && n.set(x.id, on))); return n; });
  const chosen = pageGroups.flatMap((g) => g.filter(isOut));
  const space = chosen.reduce((s, x) => s + x.size, 0);
  const go = (t: Tab) => { setTab(t); setOff(0); setPageIds(null); };

  return (
    <div className="stack" style={{ maxWidth: 'none' }}>
      <div className="row">
        <button className={`chip ${tab === 'exact' ? 'on' : ''}`} onClick={() => go('exact')}>Identical files · {notKept(exact).length.toLocaleString()}</button>
        <button className={`chip ${tab === 'same' ? 'on' : ''}`} onClick={() => go('same')}>Same photo · {notKept(same).length.toLocaleString()}</button>
        <button className={`chip ${tab === 'video' ? 'on' : ''}`} onClick={() => go('video')}>WhatsApp videos · {notKept(videos).length.toLocaleString()}</button>
        <button className={`chip ${tab === 'alike' ? 'on' : ''}`} onClick={() => go('alike')}>Look-alikes · {notKept(alikeGroups).length.toLocaleString()}</button>
        {empty.length > 0 && <button className={`chip ${tab === 'empty' ? 'on' : ''}`} onClick={() => go('empty')}>Empty files · {empty[0].length.toLocaleString()}</button>}
      </div>
      {(tab === 'same' || tab === 'alike') && <CompareNote all={all} onScan={onScan} />}
      <div className="panel">
        <div className="stats">
          <div><b>{groups.length.toLocaleString()}</b><span>{showKept ? 'kept sets' : 'sets left'}</span></div>
          <div><b>{pageGroups.length.toLocaleString()}</b><span>sets on this page</span></div>
          <div><b>{chosen.length.toLocaleString()}</b><span>marked on this page</span></div>
          <div><b>{fmtSize(space)}</b><span>you'd free</span></div>
        </div>
        {tab === 'empty' ? (
          <p className="muted">These files are empty (0 bytes): there is no photo or video inside, usually because an upload or copy failed. They can't be opened and are safe to remove. Click any file to keep it.</p>
        ) : tab === 'exact' ? (
          <p className="muted">For videos, the preview picture can come from a different moment in each copy, so two identical videos may show different pictures. {local ? 'These files have identical content, checked with a fingerprint of each file.' : "These files are byte-for-byte identical, checked with Google Drive's own fingerprint of each file."} The app keeps the copy with the most camera data (date, place, camera). Copies are marked to remove when they lost camera data, sit in a folder for another date (like a 2020 photo in “2017-07”), or have a copy-style name (like “photo (1).jpg”). Click any copy's button to change what is kept.</p>
        ) : tab === 'same' ? (
          <p className="muted">The same photo, found by comparing the pictures themselves (not the names): one copy was made smaller, re-saved, sent through a chat app, turned sideways, or had its colours changed. The files are <b>not identical</b>. A copy is marked to remove only when another copy is clearly better: a bigger picture, still has camera data, in the folder for its date, or the original name. Copies with different colours are never marked, because one may be an edit you want. Click any copy's button to change what is kept.</p>
        ) : tab === 'video' ? (
          <p className="muted">A video of yours and its WhatsApp copy. WhatsApp makes a new, smaller, lower-quality file, so the files are <b>not identical</b>. The copy is found by its length (within 0.3 seconds), its shape, and its date: the original was taken from 14 days before to 2 days after the WhatsApp date, and no other video of yours fits. The WhatsApp copy is marked to remove; the original is kept. Videos in a folder on this computer aren't checked here (their length isn't known). Click any copy's button to change what is kept.</p>
        ) : (
          <>
            <p className="muted">Photos taken close together (within a day) that look very alike: bursts, retakes, a cropped copy. They are <b>different photos</b>, so nothing is marked: open them, pick the ones to remove, or use “Keep only the sharpest”. Move the slider to the left to find more sets that are less alike, or to the right for only very close ones.</p>
            <p className="muted" style={{ margin: 0 }}>{similar.withClip ? `${similar.withClip.toLocaleString()} of ${similar.compared.toLocaleString()} photos are compared with the stronger AI from Clean up; the rest with the basic one.` : 'Photos are compared with the basic AI. Photos you sort in Clean up are compared with its stronger AI.'}</p>
            <label className="row slider">How alike: <input type="range" min={80} max={98} step={1} value={alike} onChange={(e) => { const v = Number(e.target.value); setAlike(v); try { localStorage.setItem('po.alike', String(v)); } catch { /* only a convenience */ } }} /> <b>{alike}%</b></label>
          </>
        )}
        {groups.some((g) => g.some((x) => x.gp)) && <p className="muted" style={{ margin: 0 }}>Google Photos copies can be removed too: they go to Google Photos' Trash (restorable for 60 days). The app only suggests removing a Google Photos copy when the copy it keeps is also in Google Photos; otherwise click it yourself.</p>}
        {(keptCount > 0 || showKept) && <label className="row muted"><input type="checkbox" checked={showKept} onChange={(e) => { setShowKept(e.target.checked); setOff(0); setPageIds(null); }} /> Show only the {keptCount.toLocaleString()} {keptCount === 1 ? 'set' : 'sets'} you kept as they are</label>}
        {lastKept && !showKept && <div className="row"><span>Kept {lastKept.length === 2 ? 'both' : `all ${lastKept.length}`}: not shown as duplicates again.</span><button className="btn small" onClick={async () => { await forgetKept(lastKept); setLastKept(null); }}>Undo</button></div>}
        <p className="muted" style={{ margin: 0 }}>Up to {PAGE} sets per page: the buttons work on the sets of this page only. Sets you move to the trash or keep leave the page; when it is empty, the next sets load. “★ Best to keep” is the copy the app would keep. You'll see the list before anything moves, and can Undo.</p>
        {!showKept && pageGroups.some((g) => g.some(canRemove)) && <div className="row"><button className="btn danger" disabled={!chosen.length} onClick={() => onTrash(chosen)}>Move {chosen.length.toLocaleString()} marked {chosen.length === 1 ? 'file' : 'files'} on this page to the trash…</button><button className="btn" onClick={() => markAll(true)}>Select all for remove</button>{chosen.length > 0 && <button className="btn" onClick={() => markAll(false)}>Unselect all</button>}</div>}
        {groups.length > PAGE && <div className="row"><button className="btn small" disabled={off === 0} onClick={() => loadPage(off - PAGE)}>← Previous page</button><button className="btn small" disabled={off + PAGE >= groups.length} onClick={() => loadPage(off + PAGE)}>Next page →</button><span className="muted">Sets {(off + 1).toLocaleString()}–{Math.min(off + PAGE, groups.length).toLocaleString()} of {groups.length.toLocaleString()}</span></div>}
      </div>
      {!groups.length && <p className="muted">{tab === 'exact' ? 'No identical files found.' : tab === 'same' ? (similar.compared ? 'No other copies of the same photo found so far.' : 'Compare the pictures first.') : tab === 'video' ? 'No WhatsApp copies of your videos found.' : tab === 'alike' ? (similar.compared ? 'No look-alikes at this setting.' : 'Compare the pictures first.') : ''}</p>}
      {pageGroups.map((g0) => {
        const keep = keeperOf(g0);
        const g = tab === 'exact' || tab === 'same' || tab === 'video' ? [keep, ...g0.filter((x) => x !== keep)] : g0; // the copy kept comes first
        return (
          <section className="dup" key={g0.map((x) => x.id).join('|')}>
            <div className="row">
              <h3>{tab === 'empty' ? `${g.length} empty files` : tab === 'alike' ? `${g.length} look-alikes` : `${g.length} copies${tab === 'exact' ? ` · ${fmtSize(g[0].size)} each` : ''}`}</h3>
              {tab === 'alike' && g.some(canRemove) && !showKept && <button className="btn small" onClick={() => keepSharpest(g)}>Keep only the sharpest</button>}
              {tab !== 'empty' && !showKept && <button className="btn small" title="Not duplicates: keep every copy, and don't show this set again" onClick={() => keepAll(g)}>{g.length === 2 ? 'Keep both' : `Keep all ${g.length}`}</button>}
              {tab !== 'empty' && !showKept && g.some(canRemove) && <button className="btn small danger" title="Mark every copy to remove. You'll still see the list before anything moves, and can undo." onClick={() => removeAll(g)}>{g.length === 2 ? 'Remove both' : `Remove all ${g.length}`}</button>}
              {showKept && <button className="btn small" onClick={() => forgetKept(g.map((x) => x.id))}>Show as duplicates again</button>}
            </div>
            <div className="grid">
              {g.map((x) => {
                const out = isOut(x);
                const best = tab !== 'empty' && x === keeperShown(g);
                const note = tab === 'same' && edited(x, keep) ? 'colours differ: an edit?' : best ? (tab === 'alike' ? '★ Best to keep (sharpest)' : '★ Best to keep') : undefined;
                return (
                  <div className={`dcard ${out ? 'extra' : 'keep'}`} key={x.id}>
                    <button className="tile" style={{ borderRadius: 0 }} onClick={() => onOpen(g, g.indexOf(x))}><Preview item={x} /></button>
                    <div className="meta">
                      {canRemove(x)
                        ? <button className={`pick ${out ? 'extra' : 'keep'}`} onClick={() => toggle(x, g)}>{out ? '✕ Remove' : '✓ Keep'}</button>
                        : <span className="pick keep" title="Open your photos first (Choose photos) to remove copies">✓ Keep</span>}
                      <Details x={x} pathOf={pathOf} why={reason(x, keep)} note={note} dims={dims(x)} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
