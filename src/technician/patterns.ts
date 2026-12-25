import type { TicketRow } from "@/types";

export interface Pattern { label: string; category: string; ids: string[]; people: number; first: string; last: string; }

const WINDOW = 3 * 60 * 60 * 1000;
const PEOPLE = 3;

/**
 * Several people reporting the same thing close together usually means one
 * shared cause. Finds the busiest three-hour window for each assessment among
 * open tickets from the last day. It suggests where to look, nothing more.
 */
export function findPatterns(tickets: TicketRow[], now = Date.now()): Pattern[] {
  const groups = new Map<string, TicketRow[]>();
  for (const t of tickets) {
    const at = Date.parse(t.createdAt);
    if (t.status === "resolved" || !t.diagnosisLabel || now - at > 24 * 60 * 60 * 1000) continue;
    groups.set(t.diagnosisLabel, [...(groups.get(t.diagnosisLabel) ?? []), t]);
  }
  const found: Pattern[] = [];
  for (const [label, rows] of groups) {
    rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    let best: TicketRow[] = [];
    let start = 0;
    for (let end = 0; end < rows.length; end++) {
      while (Date.parse(rows[end]!.createdAt) - Date.parse(rows[start]!.createdAt) > WINDOW) start++;
      if (end - start + 1 > best.length) best = rows.slice(start, end + 1);
    }
    const people = new Set(best.map((t) => t.requester)).size;
    if (people >= PEOPLE) found.push({ label, category: best[0]!.categoryLabel, ids: best.map((t) => t.id), people, first: best[0]!.createdAt, last: best.at(-1)!.createdAt });
  }
  return found.sort((a, b) => b.people - a.people || Date.parse(b.last) - Date.parse(a.last));
}

export function span(pattern: Pattern): string {
  const minutes = Math.max(1, Math.round((Date.parse(pattern.last) - Date.parse(pattern.first)) / 60000));
  return minutes < 90 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.round(minutes / 60)} hours`;
}
