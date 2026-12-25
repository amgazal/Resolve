import { useEffect, useState } from "react";
import { clock } from "@/support/timer";

export function StepTimer({ seconds }: { seconds: number }) {
  const [end, setEnd] = useState<number | null>(null);
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    if (end === null) return;
    // Compare with the clock so a sleeping tab still finishes on time.
    const tick = () => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [end]);
  const done = end !== null && left === 0;
  return (
    <p className="timer">
      <button className="btn btn-sm" onClick={() => { setLeft(seconds); setEnd(Date.now() + seconds * 1000); }}>
        {end === null ? `Start a ${seconds < 60 ? `${seconds}-second` : `${seconds / 60}-minute`} timer` : "Restart timer"}
      </button>
      {end !== null ? <span aria-hidden="true" className="timer-left">{clock(left)}</span> : null}
      <span role="status">{done ? "Time's up. Carry on with the step." : ""}</span>
    </p>
  );
}
