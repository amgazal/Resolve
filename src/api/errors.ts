/** Postgres speaks in error codes; people need sentences. Used by both backends. */
const SENTENCES: Record<string, string> = {
  "42501": "You don't have access to that",
  "23505": "That already exists",
  "22023": "That change is not available. Check your input and refresh before trying again.",
  "22P02": "That change is not available. Check your input and refresh before trying again.",
  "23514": "Check the text lengths and answer destinations, then try again.",
  P0002: "That item is no longer available. Refresh and try again.",
  PGRST116: "That item is no longer available. Refresh and try again.",
  PGRST303: "Your session expired. Sign in again.",
  PGRST301: "Your session expired. Sign in again.",
};
export function sentenceFor(error: { message?: string; code?: string }): string | null {
  if (error.code === "23514" && error.message === "Text exceeds the allowed length") return "One of the fields is too long. Shorten it and try again.";
  return SENTENCES[error.code ?? ""] ?? null;
}
export const UNEXPECTED = "We couldn't complete that request. Please try again.";
