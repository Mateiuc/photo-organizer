// Scan: everything that looks at your photos, on one page. Each part can be started, paused and carried on here.
// 1. Gemma 4 (the free AI on this PC): a group, a description and the text read for each photo (Work, Food, Junk).
// 2. Sort and Duplicates check: the one read (SigLIP 2 groups for Junk, and the picture comparison for Duplicates).
// 3. Faces: how far it is. Faces are read and named on the People page (its code is left as it is).
// 4. AI setup: installs and tests the free AI (was the "Try the AI" page). Opens only when you ask, because the test
//    starts by itself.
import { useState } from 'react';
import type { Item } from '../lib/model';
import type { Similar } from '../pictures/groups';
import { GemmaRun } from './GemmaRun';
import { SortPanel } from './CleanUp';
import { ComparePanel } from './Duplicates';
import { TryAI } from './TryAI';
import { usePeople } from '../faces/people';
import { useSort } from '../sort/store';

function Faces({ onPeople }: { onPeople: () => void }) {
  const st = usePeople();
  const r = st.run;
  return (
    <div className="panel">
      <h2 style={{ margin: 0 }}>Faces</h2>
      {!st.loaded ? <span className="muted">Opening the faces…</span> : (
        <>
          <div className="stats">
            <div><b>{st.scanned.size.toLocaleString()}</b><span>photos looked at for faces</span></div>
            <div><b>{st.faces.size.toLocaleString()}</b><span>faces found</span></div>
            <div><b>{st.people.size.toLocaleString()}</b><span>people (named and unnamed)</span></div>
          </div>
          {r.running && (
            <>
              <div className="progress"><i style={{ width: `${r.total ? (100 * r.done) / r.total : 0}%` }} /></div>
              <div className="muted">{r.upgrade ? 'Reading again with the stronger face AI' : 'Finding faces'}: {r.done.toLocaleString()} of {r.total.toLocaleString()}{r.current ? ` · “${r.current}”` : ''}</div>
            </>
          )}
          {st.old && !r.running && <div className="muted">The stronger face AI can read the photos again ({st.next.scanned.size.toLocaleString()} done so far).</div>}
        </>
      )}
      <div className="row">
        <button className="btn" onClick={onPeople}>Open People to start, pause or name faces</button>
      </div>
    </div>
  );
}

export function Scan({ items, all, similar, readOnly, onOpen, onPeople }: { items: Item[]; all: Item[]; similar: Similar; readOnly: boolean; onOpen: (list: Item[], i: number) => void; onPeople: () => void }) {
  const [setup, setSetup] = useState(false);
  const reading = useSort().run.running; // one read does both: show its progress once
  return (
    <div className="stack scan">
      <section className="stack">
        <h3>1 · Gemma 4: what is in each photo</h3>
        <GemmaRun all={all} />
      </section>
      <section className="stack">
        <h3>2 · Sort for Junk and Duplicates check</h3>
        <SortPanel all={all} />
        {!reading && <ComparePanel all={all} readOnly={readOnly} similar={similar} />}
      </section>
      <section className="stack">
        <h3>3 · Faces</h3>
        <Faces onPeople={onPeople} />
      </section>
      <section className="stack">
        <h3>4 · AI setup</h3>
        {setup ? (
          <>
            <div className="row"><button className="btn small" onClick={() => setSetup(false)}>Close AI setup</button></div>
            <TryAI items={items} all={all} onOpen={onOpen} />
          </>
        ) : (
          <div className="panel">
            <p className="muted" style={{ margin: 0 }}>Install the free AI on this PC (Ollama and Gemma 4), or check that it works: it tests 20 of your photos and shows what it says and how long each takes. Nothing is saved.</p>
            <div className="row"><button className="btn primary" onClick={() => setSetup(true)}>Open AI setup and test</button></div>
          </div>
        )}
      </section>
    </div>
  );
}
