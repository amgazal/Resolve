import type { Api, PeopleApi, Profile } from "@/types";
import { AUTH_EXPIRED_EVENT } from "./authEvents";
import { UNEXPECTED } from "./errors";

/** Talks to Resolve's own server. The browser holds only an HttpOnly cookie it cannot read. */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const raw = body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, { method, credentials: "same-origin", headers: body === undefined ? {} : { "Content-Type": raw ? "image/png" : "application/json" }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  } catch { throw new Error("Resolve can’t be reached. Check your connection, then try again."); }
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (data?.code === "signed-out") window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    throw new Error(data?.error ?? UNEXPECTED);
  }
  return data as T;
}
export const getSessionInfo = () => request<{ person: Profile | null; setup: boolean }>("GET", "session");
const linkFor = (token: string) => `${window.location.origin}/#/welcome/${token}`;

const special: Partial<Api> & { people: PeopleApi } = {
  getProfile: async () => (await getSessionInfo()).person,
  async signIn(email, password) {
    await request("POST", "session", { email, password });
    return (await getSessionInfo()).person!;
  },
  signOut: () => request("DELETE", "session"),
  async sendTicketMessage(ticket, body, wait = false, images = []) {
    const ids: string[] = [];
    for (const image of images) {
      const query = new URLSearchParams({ ticket, filename: image.file.name });
      ids.push((await request<{ id: string }>("POST", `image?${query}`, image.file)).id);
    }
    await request("POST", "message", { ticket, body, wait, images: ids });
  },
  async getAttachmentImage(attachment) {
    const response = await fetch(`/api/image/${attachment.id}`, { credentials: "same-origin" });
    if (!response.ok) throw new Error("Image unavailable. Refresh and try again.");
    return response.blob();
  },
  people: {
    getPeople: () => call("getPeople", []),
    updatePerson: (id, patch) => call("updatePerson", [id, patch]),
    invitePerson: async (input) => linkFor((await request<{ token: string }>("POST", "people", input)).token),
    newLink: async (id) => linkFor((await request<{ token: string }>("POST", "people/link", { id })).token),
    changePassword: (current, next) => request("POST", "password", { current, next }),
  },
};
async function call<T>(name: string, args: unknown[]): Promise<T> {
  return (await request<{ value: T }>("POST", `call/${name}`, args)).value;
}
/** Every other method is forwarded by name. The server's list is typed against the same interface. */
export const serverApi = new Proxy(special, {
  get: (target, name: string) => target[name as keyof typeof target] ?? ((...args: unknown[]) => call(name, args)),
}) as Api;
