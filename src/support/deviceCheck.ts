/**
 * A quick look at the device Resolve is open on. Everything runs in the
 * browser against Resolve's own address, and nothing is sent until the
 * requester chooses to include it in their ticket.
 */
export type CheckStatus = "good" | "warn" | "info";
export interface CheckLine { key: "connection" | "clock" | "browser" | "storage"; label: string; value: string; status: CheckStatus; }
export interface DeviceCheck { at: string; lines: CheckLine[]; }

interface Environment {
  probe: () => Promise<Response>;
  now: () => number;
  elapsed: () => number;
  userAgent: string;
  storage: () => boolean;
}

const TRIES = 4;
const SLOW_MS = 800;
export const CLOCK_LIMIT_SECONDS = 60;

export function describeBrowser(ua: string): string {
  const browser =
    /Edg\/(\d+)/.exec(ua)?.[1] ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}`
    : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}`
    : /(?:Chrome|CriOS)\/(\d+)/.exec(ua) ? `Chrome ${/(?:Chrome|CriOS)\/(\d+)/.exec(ua)![1]}`
    : /Version\/([\d.]+).*Safari/.exec(ua) ? `Safari ${/Version\/([\d.]+)/.exec(ua)![1]}`
    : "Browser not recognized";
  const system = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows"
    : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

export function describeGap(seconds: number): string {
  const size = Math.abs(seconds);
  const amount = size < 90 ? `${Math.round(size)} seconds` : size < 5400 ? `${Math.round(size / 60)} minutes` : `${Math.round(size / 3600)} hours`;
  return `${amount} ${seconds > 0 ? "fast" : "slow"}`;
}

export async function runDeviceCheck(env: Environment = browserEnvironment()): Promise<DeviceCheck> {
  const times: number[] = [];
  let clock: number | null = null;
  for (let i = 0; i < TRIES; i++) {
    const started = env.elapsed();
    try {
      const response = await env.probe();
      const took = env.elapsed() - started;
      if (!response.ok) continue;
      times.push(took);
      const date = Date.parse(response.headers.get("date") ?? "");
      // A shared cache may return an older Date, so add how long it was stored.
      if (Number.isFinite(date)) clock = (env.now() - took / 2 - (date + 1000 * Number(response.headers.get("age") ?? 0))) / 1000;
    } catch { /* A failed try is counted below. */ }
  }
  const typical = [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
  const lines: CheckLine[] = [];
  lines.push(typical === undefined
    ? { key: "connection", label: "Connection", value: "Could not reach Resolve", status: "warn" }
    : times.length < TRIES
      ? { key: "connection", label: "Connection", value: `Unsteady: ${TRIES - times.length} of ${TRIES} tries failed`, status: "warn" }
      : { key: "connection", label: "Connection", value: `${typical > SLOW_MS ? "Slow" : "Working"}, about ${Math.max(1, Math.round(typical))} ms`, status: typical > SLOW_MS ? "warn" : "good" });
  if (clock !== null) {
    const wrong = Math.abs(clock) > CLOCK_LIMIT_SECONDS;
    lines.push({ key: "clock", label: "Device clock", value: wrong ? describeGap(clock) : "Correct", status: wrong ? "warn" : "good" });
  }
  lines.push({ key: "browser", label: "Browser", value: describeBrowser(env.userAgent), status: "info" });
  const stores = env.storage();
  lines.push({ key: "storage", label: "Site data", value: stores ? "Allowed" : "Blocked, which can break sign-in", status: stores ? "good" : "warn" });
  return { at: new Date(env.now()).toISOString(), lines };
}

function browserEnvironment(): Environment {
  return {
    probe: () => fetch(`${import.meta.env.BASE_URL}favicon.svg?check=${crypto.randomUUID()}`, { cache: "no-store", signal: AbortSignal.timeout(5000) }),
    now: () => Date.now(),
    elapsed: () => performance.now(),
    userAgent: navigator.userAgent,
    storage: () => {
      try { localStorage.setItem("resolve.check", "1"); localStorage.removeItem("resolve.check"); return navigator.cookieEnabled; }
      catch { return false; }
    },
  };
}

/** What the result means for the problem being diagnosed, if anything. */
export function interpret(check: DeviceCheck, diagnosisKey: string | null): string | null {
  const line = (key: CheckLine["key"]) => check.lines.find((l) => l.key === key);
  if (line("clock")?.status === "warn") {
    return diagnosisKey === "mfa"
      ? "This is a likely cause. Verification codes depend on the correct time, so fix the clock first."
      : "A wrong clock can break secure websites and sign-in codes. Turn on automatic date and time.";
  }
  const connection = line("connection");
  if (connection?.value.startsWith("Could not")) return "This device looks offline right now. Your answers here are still on the page.";
  if (connection?.status === "warn") return "The connection is unreliable. Moving closer to the router or access point may help.";
  if (line("storage")?.status === "warn") return "Your browser is blocking site data. Try a normal window rather than a private one.";
  if (["dns", "vpn", "upstream", "no_join"].includes(diagnosisKey ?? "")) return "This device can reach Resolve, so its connection is working right now. If other sites still fail, that points away from the Wi-Fi itself.";
  return null;
}

const NOTE_LIMIT = 2000;
/** Adds the result to the note IT receives. The requester's own words are never cut. */
export function noteWithCheck(note: string, check: DeviceCheck | null): string {
  if (!check) return note;
  const block = `Device check (${check.at.slice(0, 16).replace("T", " ")} UTC): ${check.lines.map((l) => `${l.label}: ${l.value}`).join("; ")}.`;
  const joined = note.trim() ? `${note.trim()}\n\n${block}` : block;
  return joined.length <= NOTE_LIMIT ? joined : note;
}
