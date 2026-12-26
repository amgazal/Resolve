import { useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { DIAGNOSES } from "@/data/diagnoses";
import { stepGuidance, stepTitle } from "@/data/guidance";
import { waitIn } from "@/support/timer";
import { StepTimer } from "./StepTimer";
import { Mark } from "./Mark";

/** Only the built-in fix travels in the link. No report, answer or account detail does. */
export function stepsLink(key: string, os: string | null): string {
  return `${window.location.origin}${window.location.pathname}#/steps/${encodeURIComponent(key)}${os ? `/${encodeURIComponent(os)}` : ""}`;
}
export function readStepsLink(hash: string): { key: string; os: string | null } | null {
  const [, key, os] = /^#\/steps\/([^/]+)(?:\/([^/]+))?$/.exec(hash) ?? [];
  if (!key || !Object.hasOwn(DIAGNOSES, decode(key))) return null;
  return { key: decode(key), os: os ? decode(os) : null };
}
function decode(value: string) { try { return decodeURIComponent(value); } catch { return ""; } }

export function PhoneSteps({ diagnosisKey, os }: { diagnosisKey: string; os: string | null }) {
  const [open, setOpen] = useState(false);
  const link = stepsLink(diagnosisKey, os);
  const code = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(link);
    qr.make();
    const size = qr.getModuleCount();
    let path = "";
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
    return { size, path };
  }, [link]);
  if (!Object.hasOwn(DIAGNOSES, diagnosisKey)) return null;
  return (
    <section className="cardlet phone" aria-labelledby="phone-title">
      <h2 className="check-title" id="phone-title">Keep these steps on your phone</h2>
      <p className="hint">Handy if a step disconnects or restarts this device.</p>
      <button className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide the code" : "Show a code to scan"}</button>
      {open ? <>
        <svg className="qr" viewBox={`-4 -4 ${code.size + 8} ${code.size + 8}`} role="img" aria-label="QR code that opens these steps" shapeRendering="crispEdges">
          <rect x="-4" y="-4" width={code.size + 8} height={code.size + 8} fill="#fff" /><path d={code.path} fill="#16211D" />
        </svg>
        <p className="hint">It opens only the steps. Your report stays here. <a href={link} target="_blank" rel="noopener noreferrer">Open the steps in a new tab</a></p>
      </> : null}
    </section>
  );
}

export function StepsPage({ diagnosisKey, os }: { diagnosisKey: string; os: string | null }) {
  const diagnosis = DIAGNOSES[diagnosisKey]!;
  const [done, setDone] = useState<Set<number>>(new Set());
  return (
    <div className="rsv">
      <header className="masthead"><div className="masthead-in"><div className="wordmark"><Mark /><span className="wordmark-name">Resolve</span></div></div></header>
      <main className="page steps-page">
        <h1 className="col-title">{diagnosis.title}</h1>
        <p className="hint">Try these in order, most likely first. Then go back to your request and say what happened.</p>
        <ol className="steps">{diagnosis.steps.map(([title, detail], i) => {
          const step = { id: String(i), position: i + 1, title, detail };
          const text = stepGuidance(diagnosisKey, step, os);
          const wait = waitIn(text);
          return <li key={i} className={`step ${done.has(i) ? "is-done" : "is-now"}`}>
            <span className="step-num">{i + 1}</span>
            <div className="step-body">
              <p className="step-title">{stepTitle(diagnosisKey, step)}</p>
              <p className="step-detail">{text}</p>
              {wait ? <StepTimer seconds={wait} /> : null}
              <label className="step-tick"><input type="checkbox" checked={done.has(i)} onChange={() => setDone((now) => { const next = new Set(now); if (!next.delete(i)) next.add(i); return next; })} /> I tried this</label>
            </div>
          </li>;
        })}</ol>
        <p><a href={window.location.pathname}>Open Resolve on this phone</a></p>
      </main>
    </div>
  );
}
