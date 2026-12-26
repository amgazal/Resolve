import type { WhatWorks as Works } from "@/types";

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** Which problems people fix themselves, and which steps do it. */
export function WhatWorks({ works }: { works: Works }) {
  const finished = works.solved + works.sent;
  return (
    <section className="works" aria-labelledby="works-title">
      <h2 id="works-title" className="works-title">What works</h2>
      {!finished ? <p className="hint">Nobody has finished a diagnosis in the last {works.days} days. Results appear here once they do.</p> : <>
        <p className="works-lead">In the last {works.days} days, <strong>{works.solved} of {people(finished)}</strong> fixed the problem without IT.
          {works.unknown ? ` Another ${works.unknown} left without saying how it went.` : ""}</p>
        <p className="hint">The problems that reach IT most come first. Open one to see which steps help.</p>
        <ul className="works-list">
          {works.diagnoses.map(d => <li key={d.id}><details>
            <summary>
              <span className="works-name">{d.label}</span>
              <span className="works-bar" aria-hidden="true"><i style={{ width: `${100 * d.solved / (d.solved + d.sent)}%` }} /></span>
              <span className="works-count">{d.solved} of {d.solved + d.sent} without IT</span>
            </summary>
            <ol>{d.steps.map(s => <li key={s.title}><span>{s.title}</span>
              <span>{s.tried ? `Fixed it for ${s.fixed} of ${s.tried} who tried` : "Nobody has tried this yet"}</span></li>)}</ol>
          </details></li>)}
        </ul>
      </>}
    </section>
  );
}
