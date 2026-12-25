import type { SessionState } from "@/types";
import { stepGuidance, stepTitle, authenticationDiagnoses } from "@/data/guidance";
import { Icon } from "./Icon";
import { DeviceCheckPanel } from "./DeviceCheck";
import { PhoneSteps } from "./PhoneSteps";
import { StepTimer } from "./StepTimer";
import { waitIn } from "@/support/timer";
import type { DeviceCheck } from "@/support/deviceCheck";

export function Fix({
  session, activeIndex, onMark, onSkip, busy, check, onCheck,
}: {
  session: SessionState;
  activeIndex: number;
  onMark: (outcome: "fixed" | "failed") => void;
  onSkip: () => void;
  busy: boolean;
  check: DeviceCheck | null;
  onCheck: (check: DeviceCheck) => void;
}) {
  const dx = session.diagnosis;
  if (!dx) return null;
  const current = dx.steps[activeIndex];
  const wait = current ? waitIn(stepGuidance(dx.key, current, session.operatingSystem)) : null;

  return (
    <>
      <header className="col-head">
        <p className="label">Step 2 of 3 · Likely fix</p>
        <h2 className="col-title">{dx.title}</h2>
        <p className="hint">
          A few things to try, most likely first. Do one, tell us what happened,
          and we'll take it from there.
        </p>
      </header>

      {authenticationDiagnoses.has(dx.key) ? <p className="security-hint">Never paste passwords, verification codes, or recovery codes into Resolve notes or messages.</p> : null}
      <ol className="steps">
        {dx.steps.map((s, i) => {
          const stateName = i < activeIndex ? "done" : i === activeIndex ? "now" : "later";
          return (
            <li className={`step is-${stateName}`} key={s.id}>
              <span className="step-num">
                {stateName === "done" ? <Icon name="check" size={14} /> : i + 1}
              </span>
              <div className="step-body">
                <p className="step-title">{stepTitle(dx.key, s)}</p>
                {stateName === "now" ? (
                  <>
                    <p className="label active-step-label">Current step{session.operatingSystem && session.operatingSystem !== "Not sure" ? ` · ${session.operatingSystem}` : ""}</p>
                    <p className="step-detail">{stepGuidance(dx.key, s, session.operatingSystem)}</p>
                    {wait ? <StepTimer key={s.id} seconds={wait} /> : null}
                    <div className="step-result">
                      <p className="label">After you&apos;ve tried it</p>
                      <div className="choices">
                        <button className="choice choice-good" disabled={busy} onClick={() => onMark("fixed")}>
                          It worked
                        </button>
                        <button className="choice" disabled={busy} onClick={() => onMark("failed")}>
                          Still not working
                        </button>
                      </div>
                    </div>
                  </>
                ) : stateName === "done" ? (
                  <p className="step-detail muted">Tried — didn't fix the issue.</p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="fix-tools">
        <DeviceCheckPanel check={check} onResult={onCheck} diagnosisKey={dx.key} reportedDevice={session.device} />
        <PhoneSteps diagnosisKey={dx.key} os={session.operatingSystem} />
      </div>

      <button className="btn btn-plain btn-under" onClick={onSkip} disabled={busy}>
        Skip ahead and send this to IT
      </button>
    </>
  );
}
