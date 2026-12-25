const WORDS: Record<string, number> = { five: 5, ten: 10, fifteen: 15, thirty: 30, sixty: 60, one: 1, two: 2, three: 3 };

/** Finds a wait in a step, such as "thirty seconds" or "two minutes". Returns the longest. */
export function waitIn(text: string): number | null {
  let longest = 0;
  for (const [, amount, unit] of text.matchAll(/\b(\d{1,3}|[a-z]+) (second|minute)s?\b/gi)) {
    const n = /^\d/.test(amount!) ? Number(amount) : WORDS[amount!.toLowerCase()];
    if (n) longest = Math.max(longest, n * (unit!.toLowerCase() === "minute" ? 60 : 1));
  }
  return longest > 0 && longest <= 600 ? longest : null;
}
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
