import { useState } from "react";
import { interpret, runDeviceCheck, type DeviceCheck } from "@/support/deviceCheck";

export function DeviceCheckPanel({ check, onResult, diagnosisKey, reportedDevice }: {
  check: DeviceCheck | null;
  onResult: (check: DeviceCheck) => void;
  diagnosisKey: string | null;
  reportedDevice: string | null;
}) {
  const [running, setRunning] = useState(false);
  const meaning = check ? interpret(check, diagnosisKey) : null;
  async function run() {
    setRunning(true);
    try { onResult(await runDeviceCheck()); }
    finally { setRunning(false); }
  }
  return (
    <section className="cardlet check" aria-labelledby="check-title">
      <h2 className="check-title" id="check-title">Check this device</h2>
      <p className="hint">Tests the connection, clock and browser on the {reportedDevice ? "device you're using now" : "device in front of you"}. It takes a few seconds.</p>
      <button className="btn" onClick={() => void run()} disabled={running}>{running ? "Checking…" : check ? "Check again" : "Run the check"}</button>
      <div role="status">
        {check ? <CheckResult check={check} /> : null}
        {meaning ? <p className="check-meaning">{meaning}</p> : null}
      </div>
    </section>
  );
}

export function CheckResult({ check }: { check: DeviceCheck }) {
  return <dl className="check-lines">{check.lines.map((l) => (
    <div key={l.key} className={`is-${l.status}`}><dt>{l.label}</dt><dd>{l.value}</dd></div>
  ))}</dl>;
}
