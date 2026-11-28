// Photos by type: Work and Food (from Gemma 4's answers, with your own Junk groups first) and Videos.
// Each page shows only its photos; the search box and "More filters" at the top (date, size, place, camera) still apply.
// Inside a page, "Show only" narrows it further. Nothing here moves or deletes a file.
import { useEffect, useMemo, useState } from 'react';
import type { Item } from '../lib/model';
import { MonthGrid } from './Grid';
import { answered, useAi } from '../ai/store';
import { useSort } from '../sort/store';
import { isWork, typeOf, VIDEO_ONLY, WORK, type VideoOnly, type WorkKind } from '../types/kinds';
import { stopSelecting } from '../lib/selection';
import type { Group } from '../ai/ollama';

type Open = (list: Item[], i: number) => void;

/** Each photo's type, worked out again when Gemma answers or you change a group. */
function useTypes(items: Item[]) {
  const ai = useAi();
  const st = useSort();
  return useMemo(() => {
    const m = new Map<string, Group>();
    let answeredN = 0;
    for (const it of items) {
      const r = ai.recs.get(it.id);
      const g = answered(r) ? r.g : undefined;
      if (g) answeredN++;
      const t = typeOf(g, st.fixes.get(it.id));
      if (t) m.set(it.id, t);
    }
    return { m, answeredN };
  }, [items, ai.v, st.v]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** "Gemma 4 has looked at N of M photos": the pages fill up as the Scan goes on. */
function ScanNote({ items, answeredN, onScan }: { items: Item[]; answeredN: number; onScan: () => void }) {
  const photos = items.filter((it) => it.kind === 'photo' || it.kind === 'raw').length;
  if (!photos || answeredN >= photos) return null;
  return (
    <div className="notice row" style={{ margin: 0 }}>
      <span>Gemma 4 has looked at {answeredN.toLocaleString()} of {photos.toLocaleString()} photos{answeredN ? '' : ' yet'}. This page fills up as the scan goes on.</span>
      <button className="btn" onClick={onScan}>Open Scan</button>
    </div>
  );
}

function Only<T extends string>({ value, set, all, choices }: { value: T | null; set: (v: T | null) => void; all: number; choices: { id: T; name: string; n: number }[] }) {
  return (
    <div className="row" aria-label="Show only">
      <span className="muted small">Show only:</span>
      <button className={`chip small ${value == null ? 'on' : ''}`} onClick={() => set(null)}>All · {all.toLocaleString()}</button>
      {choices.map((c) => <button key={c.id} className={`chip small ${value === c.id ? 'on' : ''}`} disabled={!c.n} onClick={() => set(value === c.id ? null : c.id)}>{c.name} · {c.n.toLocaleString()}</button>)}
    </div>
  );
}

export function Work({ items, onOpen, onScan, onBroken }: { items: Item[]; onOpen: Open; onScan: () => void; onBroken?: (it: Item) => void }) {
  const { m, answeredN } = useTypes(items);
  const [only, setOnly] = useState<WorkKind | null>(null);
  useEffect(() => { stopSelecting(); }, [only]);
  const work = useMemo(() => items.filter((it) => isWork(m.get(it.id))), [items, m]);
  const counts = useMemo(() => WORK.map((w) => ({ ...w, n: work.filter((it) => m.get(it.id) === w.id).length })), [work, m]);
  const shown = useMemo(() => (only ? work.filter((it) => m.get(it.id) === only) : work), [work, m, only]);
  return (
    <div className="stack" style={{ maxWidth: 'none' }}>
      <ScanNote items={items} answeredN={answeredN} onScan={onScan} />
      <Only value={only} set={setOnly} all={work.length} choices={counts} />
      <MonthGrid items={shown} onOpen={onOpen} onBroken={onBroken} />
    </div>
  );
}

export function Food({ items, onOpen, onScan, onBroken }: { items: Item[]; onOpen: Open; onScan: () => void; onBroken?: (it: Item) => void }) {
  const { m, answeredN } = useTypes(items);
  const food = useMemo(() => items.filter((it) => m.get(it.id) === 'food'), [items, m]);
  return (
    <div className="stack" style={{ maxWidth: 'none' }}>
      <ScanNote items={items} answeredN={answeredN} onScan={onScan} />
      <MonthGrid items={food} onOpen={onOpen} onBroken={onBroken} />
    </div>
  );
}

export function Videos({ items, onOpen, pathOf, onBroken }: { items: Item[]; onOpen: Open; pathOf: (id?: string) => string; onBroken?: (it: Item) => void }) {
  const [only, setOnly] = useState<VideoOnly | null>(null);
  useEffect(() => { stopSelecting(); }, [only]);
  const videos = useMemo(() => items.filter((it) => it.kind === 'video'), [items]);
  const counts = useMemo(() => VIDEO_ONLY.map((c) => ({ id: c.id, name: c.name, n: videos.filter((it) => c.test(it, pathOf)).length })), [videos, pathOf]);
  const shown = useMemo(() => { const c = VIDEO_ONLY.find((x) => x.id === only); return c ? videos.filter((it) => c.test(it, pathOf)) : videos; }, [videos, only, pathOf]);
  return (
    <div className="stack" style={{ maxWidth: 'none' }}>
      <Only value={only} set={setOnly} all={videos.length} choices={counts} />
      <MonthGrid items={shown} onOpen={onOpen} onBroken={onBroken} />
    </div>
  );
}
