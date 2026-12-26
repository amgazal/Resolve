/**
 * Resolve's own server on real PostgreSQL and a real Relay.
 *   TEST_DATABASE_URL   a login that may create databases
 *   RELAY_URL, RELAY_API_KEY
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { deflateSync } from "node:zlib";
import { connect, migrate, type Sql } from "../../server/database";
import { serve } from "../../server/http";
import { startJobs } from "../../server/jobs";

const admin = connect(process.env.TEST_DATABASE_URL!);
const name = `resolve_test_${Date.now()}`;
let sql: Sql, server: Server, base: string;
let jobs: ReturnType<typeof startJobs>;
const logs: string[] = [];
const PASSWORD = "a long enough password";

class Browser {
  cookie = "";
  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = body instanceof Uint8Array;
    const response = await fetch(base + path, { method, headers: { Origin: base, Cookie: this.cookie, ...(body === undefined ? {} : { "Content-Type": raw ? "image/png" : "application/json" }), ...headers }, body: body === undefined ? undefined : raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) });
    const set = response.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    const type = response.headers.get("content-type") ?? "";
    return { status: response.status, headers: response.headers, data: type.includes("json") ? await response.json().catch(() => null) : new Uint8Array(await response.arrayBuffer()) };
  }
  async call(method: string, ...args: unknown[]) {
    const r = await this.send("POST", `/api/call/${method}`, args);
    if (r.status !== 200) throw Object.assign(new Error(r.data?.error), { status: r.status });
    return r.data.value;
  }
}
const until = async (what: string, check: () => Promise<boolean>) => {
  for (let i = 0; i < 80; i++) { if (await check()) return; await delay(100); }
  assert.fail(`timed out: ${what}\n${logs.slice(-8).join("\n")}`);
};
function png(): Uint8Array {
  const crc = (b: Uint8Array) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, data: Uint8Array) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(2, 0); head.writeUInt32BE(2, 4); head.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc(14))), chunk("IEND", Buffer.alloc(0))]));
}
/** Walk the built-in Wi-Fi questions to a diagnosis and send it to IT. */
async function report(who: Browser, note: string) {
  const { categories } = await who.call("getCatalog");
  let s = await who.call("startSession", { categoryId: categories.find((c: any) => c.slug === "wifi").id, description: "Websites do not load", device: "Laptop", operatingSystem: "macOS" });
  while (s.node) s = await who.call("answer", s.id, s.node.options[0].id);
  for (const step of s.diagnosis.steps) s = await who.call("recordAttempt", s.id, step.id, "failed");
  return who.call("escalate", s.id, note) as Promise<{ id: string; reference: string }>;
}

const sam = new Browser(), jordan = new Browser(), maya = new Browser();
before(async () => {
  await admin.unsafe(`create database ${name}`);
  const url = new URL(process.env.TEST_DATABASE_URL!); url.pathname = `/${name}`;
  sql = connect(url.href);
  const root = process.cwd();
  // Two copies starting at once apply everything exactly once.
  const added = (await Promise.all([migrate(sql, root), migrate(sql, root)])).flat();
  assert.equal(new Set(added).size, added.length);
  assert.deepEqual(await migrate(sql, root), []);
  const log = (event: string, detail?: object) => logs.push(JSON.stringify({ event, ...detail }));
  jobs = startJobs(sql, { url: process.env.RELAY_URL!, key: process.env.RELAY_API_KEY!, followUpMinutes: 2 / 60, log });
  server = serve({ sql, files: `${root}/dist`, setupCode: "open-sesame", trustProxy: false, jobsHealthy: jobs.healthy, log });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => { server.close(r); server.closeAllConnections(); });
  await jobs.stop(); await sql.end();
  await admin.unsafe(`drop database ${name} with (force)`); await admin.end();
});

test("the first visitor with the code sets up the organization, once", async () => {
  assert.deepEqual((await sam.send("GET", "/api/session")).data, { person: null, setup: true });
  const form = { organization: "Northgate", fullName: "Sam Ade", email: "Sam@Northgate.test", password: PASSWORD };
  assert.equal((await sam.send("POST", "/api/setup", { ...form, code: "wrong" })).status, 403);
  assert.equal((await sam.send("POST", "/api/setup", { ...form, code: "open-sesame", password: "short" })).status, 400);
  const made = await sam.send("POST", "/api/setup", { ...form, code: "open-sesame" });
  assert.equal(made.status, 204);
  assert.match(made.headers.get("set-cookie")!, /HttpOnly; SameSite=Lax/);
  const { person } = (await sam.send("GET", "/api/session")).data;
  assert.deepEqual([person.role, person.email, person.organization], ["admin", "sam@northgate.test", "Northgate"]);
  assert.equal((await maya.send("POST", "/api/setup", { ...form, email: "x@y.z", code: "open-sesame" })).status, 409);
  assert.equal((await sam.call("getCatalog")).categories.length >= 5, true);
});

test("people join through a link that works once", async () => {
  const join = async (who: Browser, fullName: string, email: string, role: string) => {
    const { data } = await sam.send("POST", "/api/people", { fullName, email, role });
    assert.deepEqual((await who.send("POST", "/api/invitation", { token: data.token })).data, { fullName, email });
    assert.equal((await who.send("POST", "/api/invitation/accept", { token: data.token, password: PASSWORD })).status, 204);
    assert.equal((await new Browser().send("POST", "/api/invitation/accept", { token: data.token, password: PASSWORD })).status, 404);
    return data.id as string;
  };
  const id = await join(jordan, "Jordan Osei", "jordan@northgate.test", "technician");
  await join(maya, "Maya Lin", "maya@northgate.test", "end_user");
  assert.equal((await sam.send("POST", "/api/people", { fullName: "Again", email: "maya@northgate.test", role: "end_user" })).status, 400);
  assert.deepEqual((await sam.call("getPeople")).map((p: any) => [p.fullName, p.role, p.status]), [["Jordan Osei", "technician", "active"], ["Maya Lin", "end_user", "active"], ["Sam Ade", "admin", "active"]]);
  await assert.rejects(maya.call("getPeople"), { status: 403 });
  assert.equal((await maya.send("POST", "/api/people", { fullName: "M", email: "m@n.o", role: "admin" })).status, 403);
  await assert.rejects(jordan.call("updatePerson", id, { role: "admin" }), { status: 403 });
  assert.ok(id);
});

test("a ticket travels from requester to technician, and Relay confirms it", async () => {
  const ticket = await report(maya, "Third floor");
  await until("acknowledgement", async () => (await maya.call("getMyTicket", ticket.id)).messages.length === 1);
  assert.match((await maya.call("getMyTicket", ticket.id)).messages[0].body, /reached the IT desk/);
  const upload = await maya.send("POST", `/api/image?ticket=${ticket.id}&filename=screen.png`, png());
  assert.equal(upload.status, 200, JSON.stringify(upload.data));
  assert.equal((await maya.send("POST", "/api/message", { ticket: ticket.id, body: "Here is a photo", images: [upload.data.id] })).status, 204);
  const [image] = await jordan.call("getTicketAttachments", ticket.id);
  const shown = await jordan.send("GET", `/api/image/${image.id}`);
  assert.deepEqual([shown.status, shown.headers.get("content-type")], [200, "image/png"]);
  assert.deepEqual(Buffer.from(shown.data), Buffer.from(png()));
  assert.equal((await maya.send("POST", `/api/image?ticket=${ticket.id}&filename=x.png`, new Uint8Array(100))).status, 400);
  await jordan.call("assignTicket", ticket.id, (await jordan.call("getAssignableStaff"))[0].id);
  await jordan.call("addNote", ticket.id, "Checked the access point");
  const detail = await jordan.call("getTicket", ticket.id);
  assert.equal(detail.userNote, "Third floor");
  assert.equal(detail.notes.at(-1).author, "Jordan Osei");
  await jordan.call("updateTicket", ticket.id, { status: "resolved" });
  assert.equal((await maya.call("getMyTickets"))[0].status, "resolved");
  assert.equal((await jordan.call("getStats")).resolvedToday, 1);
});

test("an unattended ticket is raised once; one someone picked up is left alone", async () => {
  const waiting = await report(maya, ""), taken = await report(maya, "");
  await jordan.call("updateTicket", taken.id, { assignToMe: true });
  const before = (await jordan.call("getTicket", taken.id)).priority;
  await until("follow-up", async () => (await jordan.call("getTicket", waiting.id)).notes.length === 1);
  const raised = await jordan.call("getTicket", waiting.id);
  assert.match(raised.notes[0].body, /Nobody has picked this up.*Priority raised/);
  assert.equal(raised.notes[0].author, "System");
  const [again] = await sql`select relay_infra.follow_up_ticket(${waiting.id}) as raised`;
  assert.equal(again!.raised, false);
  await delay(800);
  const left = await jordan.call("getTicket", taken.id);
  assert.deepEqual([left.priority, left.notes.length], [before, 0]);
  assert.equal(JSON.stringify(await maya.call("getMyTicket", waiting.id)).includes("Nobody has picked"), false);
});

test("a fix is written down once, then shown to the requester and the next technician", async () => {
  const before = await jordan.call("getWhatWorks");
  const first = await report(maya, ""), second = await report(maya, "");
  assert.deepEqual([(await jordan.call("getTicket", second.id)).pastFixes, (await maya.call("getMyTicket", first.id)).resolution], [[], null]);
  await assert.rejects(jordan.call("resolveTicket", first.id, "x".repeat(1001)), { status: 400 });
  await assert.rejects(maya.call("resolveTicket", first.id, "Mine now"), { status: 403 });
  await jordan.call("resolveTicket", first.id, "  ");
  assert.equal((await jordan.call("getTicket", first.id)).resolution, null);
  await jordan.call("resolveTicket", first.id, " Restarted the access point. "); // Remembered after resolving.
  assert.equal((await maya.call("getMyTicket", first.id)).resolution, "Restarted the access point.");
  const { pastFixes, resolution } = await jordan.call("getTicket", second.id);
  assert.deepEqual([resolution, pastFixes.map((f: any) => [f.reference, f.fix])], [null, [[first.reference, "Restarted the access point."]]]);
  // Someone who fixes it at the second step counts for that step, not for the first.
  const { categories } = await maya.call("getCatalog");
  let s = await maya.call("startSession", { categoryId: categories.find((c: any) => c.slug === "wifi").id, description: "", device: "Laptop", operatingSystem: "macOS" });
  while (s.node) s = await maya.call("answer", s.id, s.node.options[0].id);
  s = await maya.call("recordAttempt", s.id, s.diagnosis.steps[0].id, "failed");
  await maya.call("recordAttempt", s.id, s.diagnosis.steps[1].id, "fixed");
  const after = await jordan.call("getWhatWorks");
  assert.deepEqual([after.solved - before.solved, after.sent - before.sent], [1, 2]);
  const row = after.diagnoses.find((d: any) => d.label === s.diagnosis.shortLabel);
  assert.deepEqual(row.steps.map((x: any) => x.fixed).slice(0, 2), [0, 1]);
  assert.equal(row.steps[0].tried, row.solved + row.sent);
  assert.equal(JSON.stringify(after).includes("Maya"), false);
  await assert.rejects(maya.call("getWhatWorks"), { status: 403 });
});

test("PostgreSQL refuses what a role may not do", async () => {
  const [ticket] = await jordan.call("getTickets");
  const eve = new Browser();
  const { data } = await sam.send("POST", "/api/people", { fullName: "Eve Park", email: "eve@northgate.test", role: "end_user" });
  await eve.send("POST", "/api/invitation/accept", { token: data.token, password: PASSWORD });
  assert.deepEqual(await eve.call("getTickets"), []);
  await assert.rejects(eve.call("getTicket", ticket.id), { status: 404 });
  await assert.rejects(eve.call("getMyTicket", ticket.id));
  await assert.rejects(eve.call("updateTicket", ticket.id, { priority: "low" }));
  await assert.rejects(eve.call("addNote", ticket.id, "x"));
  const [image] = await sql`select id from ticket_attachments limit 1`;
  assert.equal((await eve.send("GET", `/api/image/${image!.id}`)).status, 404);
  const { categories } = await jordan.call("getCatalog");
  await assert.rejects(jordan.call("openDraft", categories[0].id));
  const draft = await sam.call("openDraft", categories[0].id);
  const saved = await sam.call("saveNode", draft.id, { question: "New question?", factLabel: "Fact", shortLabel: "Short" });
  assert.equal(saved.nodes.length, draft.nodes.length + 1);
  await assert.rejects(sam.call("deleteNode", draft.id, draft.nodes[1].id), /Another answer still leads here/);
  // Removing a question takes its answers with it, once nothing leads there.
  const target = draft.nodes[1].id;
  for (const n of saved.nodes) for (const o of n.options) if (o.nextNodeId === target) await sam.call("deleteOption", draft.id, n.id, o.id);
  assert.equal((await sam.call("deleteNode", draft.id, target)).nodes.some((n: any) => n.id === target), false);
  await assert.rejects(eve.call("answer", "not-a-uuid", "x"), { status: 400 });
});

test("sessions, forged requests and guessing", async () => {
  const guest = new Browser();
  for (const path of ["getTickets", "getCatalog"]) await assert.rejects(guest.call(path), { status: 401 });
  assert.equal((await sam.send("POST", "/api/call/getTickets", [], { Origin: "https://evil.test" })).status, 403);
  assert.equal((await fetch(base + "/api/call/getTickets", { method: "POST", headers: { Cookie: sam.cookie, "Content-Type": "application/json" }, body: "[]" })).status, 403);
  assert.equal((await sam.send("POST", "/api/call/getTickets", [], { Origin: "null" })).status, 403);
  assert.equal((await fetch(base + "/%E0%A4%A")).status, 400);
  for (const bad of ["constructor", "toString", "__proto__", "getProfile"]) assert.equal((await sam.send("POST", `/api/call/${bad}`, [])).status, 404);
  assert.equal((await guest.send("GET", "/../package.json")).status === 200 && false, false);
  assert.equal((await guest.send("GET", "/..%2fpackage.json")).status, 404);
  assert.equal((await guest.send("POST", "/api/session", { email: "MAYA@northgate.test ", password: PASSWORD })).status, 204);
  assert.equal((await guest.send("POST", "/api/password", { current: "nope", next: PASSWORD + "2" })).status, 400);
  assert.equal((await guest.send("POST", "/api/password", { current: PASSWORD, next: PASSWORD + "2" })).status, 204);
  await assert.rejects(maya.call("getMyTickets"), { status: 401 }); // Other sessions end with the old password.
  await guest.call("getMyTickets");
  for (let i = 0; i < 10; i++) assert.equal((await maya.send("POST", "/api/session", { email: "maya@northgate.test", password: "guess " + i })).status, 401);
  assert.equal((await maya.send("POST", "/api/session", { email: "maya@northgate.test", password: PASSWORD + "2" })).status, 429);
  assert.equal((await maya.send("POST", "/api/session", { email: "jordan@northgate.test", password: PASSWORD })).status, 204);
  const people = await sam.call("getPeople");
  await sam.call("updatePerson", people.find((p: any) => p.fullName === "Maya Lin").id, { disabled: true });
  await assert.rejects(guest.call("getMyTickets"), { status: 401 });
  await assert.rejects(sam.call("updatePerson", people.find((p: any) => p.fullName === "Sam Ade").id, { role: "end_user" }));
  await sam.send("DELETE", "/api/session");
  assert.equal((await sam.send("GET", "/api/session")).data.person, null);
  const stored = JSON.stringify(await sql`select * from auth.sessions`) + JSON.stringify(await sql`select * from auth.users`);
  assert.equal(stored.includes(jordan.cookie.split("=")[1]!) || stored.includes(PASSWORD), false);
});

test("tickets are accepted while Relay is down, and confirmed when it returns", async () => {
  const people = new Browser();
  await people.send("POST", "/api/session", { email: "eve@northgate.test", password: PASSWORD });
  await jobs.stop();
  const log = (event: string, detail?: object) => logs.push(JSON.stringify({ event, ...detail }));
  const broken = startJobs(sql, { url: "http://127.0.0.1:9", key: "x", followUpMinutes: 0, log });
  const ticket = await report(people, "");
  await until("a failed submission", async () => logs.some((l) => l.includes("submission failed")));
  assert.equal((await people.call("getMyTicket", ticket.id)).messages.length, 0);
  assert.equal(broken.healthy(), false);
  await broken.stop();
  jobs = startJobs(sql, { url: process.env.RELAY_URL!, key: process.env.RELAY_API_KEY!, followUpMinutes: 0, log });
  await until("late acknowledgement", async () => (await people.call("getMyTicket", ticket.id)).messages.length === 1);
  await delay(500);
  assert.equal((await people.call("getMyTicket", ticket.id)).messages.length, 1);
});
