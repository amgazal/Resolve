import { describe, expect, it } from "vitest";
import { describeBrowser, describeGap, interpret, noteWithCheck, runDeviceCheck } from "./deviceCheck";
import { clock, waitIn } from "./timer";
import { DIAGNOSES } from "@/data/diagnoses";
import { findPatterns, span } from "@/technician/patterns";
import type { TicketRow } from "@/types";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
function environment(options: { skew?: number; age?: number; failures?: number; took?: number; storage?: boolean } = {}) {
  let ticks = 0;
  let calls = 0;
  const server = NOW - (options.skew ?? 0) * 1000 - (options.age ?? 0) * 1000;
  return {
    probe: async () => {
      if (calls++ < (options.failures ?? 0)) throw new Error("offline");
      return new Response("", { headers: { date: new Date(server).toUTCString(), ...(options.age ? { age: String(options.age) } : {}) } });
    },
    now: () => NOW, elapsed: () => (ticks += (options.took ?? 40) / 1), userAgent: chrome, storage: () => options.storage ?? true,
  };
}
const value = async (options: Parameters<typeof environment>[0], key: string) => (await runDeviceCheck(environment(options))).lines.find((l) => l.key === key);

describe("device check", () => {
  it("reports a healthy device", async () => {
    const check = await runDeviceCheck(environment());
    expect(check.lines.map((l) => l.status)).toEqual(["good", "good", "info", "good"]);
    expect(check.lines[0]!.value).toBe("Working, about 40 ms");
    expect(interpret(check, "dns")).toContain("can reach Resolve");
  });
  it("finds a wrong clock and ties it to failing codes", async () => {
    expect((await value({ skew: 300 }, "clock"))!.value).toBe("5 minutes fast");
    expect((await value({ skew: -7200 }, "clock"))!.value).toBe("2 hours slow");
    expect((await value({ skew: 20 }, "clock"))!.status).toBe("good");
    expect(interpret(await runDeviceCheck(environment({ skew: 300 })), "mfa")).toContain("likely cause");
  });
  it("allows for a response held in a cache", async () => {
    expect((await value({ age: 600 }, "clock"))!.status).toBe("good");
  });
  it("tells unsteady, slow and offline apart", async () => {
    expect((await value({ failures: 1 }, "connection"))!.value).toBe("Unsteady: 1 of 4 tries failed");
    expect((await value({ took: 1500 }, "connection"))!.value).toBe("Slow, about 1500 ms");
    const offline = await runDeviceCheck(environment({ failures: 9 }));
    expect(offline.lines.some((l) => l.key === "clock")).toBe(false);
    expect(interpret(offline, null)).toContain("offline");
  });
  it("names common browsers", () => {
    expect(describeBrowser(chrome)).toBe("Chrome 141 on Windows");
    expect(describeBrowser(chrome + " Edg/141.0.1")).toBe("Edge 141 on Windows");
    expect(describeBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1")).toBe("Safari 19.1 on iOS");
    expect(describeGap(75)).toBe("75 seconds fast");
  });
  it("adds the result to a note without cutting the requester's words", async () => {
    const check = await runDeviceCheck(environment());
    expect(noteWithCheck("Started today.", check)).toMatch(/^Started today\.\n\nDevice check \(2026-12-25 12:00 UTC\): Connection: Working/);
    expect(noteWithCheck("Started today.", null)).toBe("Started today.");
    const long = "x".repeat(1950);
    expect(noteWithCheck(long, check)).toBe(long);
  });
});

describe("step timers", () => {
  it("reads waits from the real steps", () => {
    expect(waitIn(DIAGNOSES.dns!.steps[0]![1])).toBe(5);
    expect(waitIn(DIAGNOSES.upstream!.steps[0]![1])).toBe(120);
    expect(waitIn("Open Settings.")).toBeNull();
    expect(waitIn("Wait some minutes")).toBeNull();
    expect(clock(65)).toBe("1:05");
  });
});

describe("shared problems", () => {
  const row = (requester: string, minutes: number, extra: Partial<TicketRow> = {}): TicketRow => ({
    id: requester + minutes, reference: "RSV-1", requester, assignee: null, assigneeId: null, categoryLabel: "Wi-Fi & Network", categoryShort: "Wi-Fi",
    diagnosisLabel: "Likely DNS", subject: "", priority: "medium", status: "new", createdAt: new Date(NOW - minutes * 60000).toISOString(), activityAt: "", ...extra,
  });
  it("groups three people within three hours", () => {
    const [found, ...rest] = findPatterns([row("a", 5), row("b", 30), row("c", 95), row("d", 400)], NOW);
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ people: 3, label: "Likely DNS" });
    expect(found!.ids).not.toContain("d400");
    expect(span(found!)).toBe("2 hours");
  });
  it("ignores one person asking repeatedly, resolved work and old reports", () => {
    expect(findPatterns([row("a", 1), row("a", 2), row("a", 3)], NOW)).toEqual([]);
    expect(findPatterns([row("a", 1), row("b", 2), row("c", 3, { status: "resolved" })], NOW)).toEqual([]);
    expect(findPatterns([row("a", 1500), row("b", 1501), row("c", 1502)], NOW)).toEqual([]);
    expect(findPatterns([row("a", 1), row("b", 2), row("c", 3, { diagnosisLabel: null })], NOW)).toEqual([]);
  });
});
