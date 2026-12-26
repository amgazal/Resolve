import { useEffect, useRef } from "react";

/**
 * Keeps what's on screen current without a button: every half minute while the
 * tab is visible, and as soon as someone comes back to it. A failed check is
 * ignored, since the next one or the Refresh button will show the problem.
 */
export function useQuietRefresh(check: () => Promise<unknown>, paused = false, every = 30_000) {
  const latest = useRef({ check, paused });
  latest.current = { check, paused };
  useEffect(() => {
    let running = false;
    const run = () => {
      if (running || latest.current.paused || document.visibilityState !== "visible") return;
      running = true;
      void latest.current.check().catch(() => {}).finally(() => { running = false; });
    };
    const timer = window.setInterval(run, every);
    document.addEventListener("visibilitychange", run);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", run); };
  }, [every]);
}
