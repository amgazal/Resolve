import type { SessionState } from "@/types";
import { Icon } from "./Icon";

export function Diagnose({
  session, onChoose, onUndo, busy,
}: {
  session: SessionState;
  onChoose: (optionId: string) => void;
  onUndo: () => void;
  busy: boolean;
}) {
  const answered = session.path.filter((n) => n.answer);

  return (
    <>
      <header className="col-head">
        <p className="label">Step 1 of 3</p>
        <h1 className="col-title">Let’s narrow it down</h1>
        <p className="hint">One question at a time. “Not sure” is fine. It tells us something too.</p>
      </header>

      <ol className="route">
        {answered.map((a, i) => (
          <li className="stop" key={i}>
            <span className="stop-mark" aria-hidden="true" />
            <p className="stop-q">{a.label}</p>
            <p className="stop-a">{a.answer}</p>
          </li>
        ))}
        <li className="stop is-here" key={session.node?.id ?? "working"} aria-current="step">
          <span className="stop-mark" aria-hidden="true" />
          {session.node ? <>
            <h2 className="ask-q">{session.node.question}</h2>
            <div className="exits">
              {session.node.options.map((o) => (
                <button key={o.id} className="exit" disabled={busy} onClick={() => onChoose(o.id)}>
                  {o.label}<Icon name="arrow" size={20} />
                </button>
              ))}
            </div>
            {answered.length > 0 ? (
              <button className="btn btn-plain btn-under" onClick={onUndo} disabled={busy}>Change my last answer</button>
            ) : null}
          </> : <p className="ask-q">Working out what this points to…</p>}
        </li>
        <li className="stop is-ahead"><span className="stop-mark" aria-hidden="true" /><p>The likely cause, and what to try</p></li>
      </ol>
    </>
  );
}
