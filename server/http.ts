import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { sentenceFor, UNEXPECTED } from "../src/api/errors";
import { validatePng } from "../supabase/functions/ticket-image/png";
import { Accounts, Problem } from "./accounts";
import { asPerson, type Sql } from "./database";
import { operations } from "./operations";

export interface ServerOptions {
  sql: Sql; files: string; setupCode: string; trustProxy: boolean;
  jobsHealthy: () => boolean; log: (event: string, detail?: object) => void;
}
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".json": "application/json", ".ico": "image/x-icon", ".txt": "text/plain" };
const IMAGE_LIMIT = 5 * 1024 * 1024;
const COOKIE = "resolve_session";

async function read(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Problem(413, limit === IMAGE_LIMIT ? "Each image must be no larger than 5 MB." : "That request is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function json(req: IncomingMessage): Promise<any> {
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) throw new Problem(415, UNEXPECTED);
  try { return JSON.parse((await read(req, 256 * 1024)).toString("utf8")); }
  catch (error) { if (error instanceof Problem) throw error; throw new Problem(400, UNEXPECTED); }
}

export function serve({ sql, files, setupCode, trustProxy, jobsHealthy, log }: ServerOptions) {
  const accounts = new Accounts(sql);
  const secure = (req: IncomingMessage) => trustProxy && req.headers["x-forwarded-proto"] === "https";
  const cookie = (req: IncomingMessage) => /(?:^|;\s*)resolve_session=([\w-]{43})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];
  const address = (req: IncomingMessage) => (trustProxy && String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim()) || req.socket.remoteAddress || "unknown";

  function setCookie(req: IncomingMessage, res: ServerResponse, value: string) {
    res.setHeader("Set-Cookie", `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${value ? 30 * 86400 : 0}${secure(req) ? "; Secure" : ""}`);
  }
  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(body === undefined ? "" : JSON.stringify(body));
  };

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const route = `${req.method} ${url.pathname}`;
    if (req.method !== "GET") {
      // Another site can make a browser send a request here, but not with this origin.
      const origin = req.headers.origin;
      if (!origin || !URL.canParse(origin) || new URL(origin).host !== req.headers.host) throw new Problem(403, "This request came from another site.");
    }
    const session = cookie(req);
    if (route === "GET /api/session") {
      const person = await accounts.person(session);
      return send(res, 200, { person, setup: person ? false : await accounts.needsSetup() });
    }
    if (route === "POST /api/session") {
      const { email, password } = await json(req);
      setCookie(req, res, await accounts.signIn(email, password, address(req)));
      return send(res, 204);
    }
    if (route === "DELETE /api/session") {
      await accounts.signOut(session);
      setCookie(req, res, "");
      return send(res, 204);
    }
    if (route === "POST /api/setup") {
      setCookie(req, res, await accounts.setUp(await json(req), setupCode));
      return send(res, 204);
    }
    if (route === "POST /api/invitation") return send(res, 200, await accounts.invitation((await json(req)).token));
    if (route === "POST /api/invitation/accept") {
      const { token, password } = await json(req);
      setCookie(req, res, await accounts.accept(token, password));
      return send(res, 204);
    }

    const person = await accounts.person(session);
    if (!person) throw new Problem(401, "Your session expired. Sign in again.", "signed-out");
    const as = <T,>(work: Parameters<typeof asPerson<T>>[2]) => asPerson(sql, person.id, work);

    if (route === "POST /api/password") {
      const { current, next } = await json(req);
      await accounts.changePassword(person.id, session!, current, next);
      return send(res, 204);
    }
    if (route === "POST /api/people") {
      const { fullName, email, role } = await json(req);
      const invite = accounts.newInvitation();
      const id = await as(async (tx) => (await tx`select invite_person(${String(email ?? "")},${String(fullName ?? "")},${String(role ?? "")},${invite.digest}) as id`)[0]!.id);
      return send(res, 200, { id, token: invite.value });
    }
    if (route === "POST /api/people/link") {
      const { id } = await json(req);
      const invite = accounts.newInvitation();
      await as((tx) => tx`select renew_invitation(${String(id)},${invite.digest})`);
      return send(res, 200, { id, token: invite.value });
    }
    if (route === "POST /api/message") {
      const { ticket, body, wait, images } = await json(req);
      if (!Array.isArray(images) || images.length > 3) throw new Problem(400, "Attach at most three images.");
      await as((tx) => images.length
        ? tx`select send_ticket_message_with_images(${ticket},${body},${wait === true},${images}::uuid[])`
        : tx`select send_ticket_message(${ticket},${body},${wait === true})`);
      return send(res, 204);
    }
    if (route === "POST /api/image") {
      if (req.headers["content-type"] !== "image/png") throw new Problem(415, "Only prepared PNG images can be attached.");
      const bytes = await read(req, IMAGE_LIMIT);
      let size: { width: number; height: number };
      try { size = validatePng(bytes); } catch (error) { throw new Problem(400, (error as Error).message); }
      const name = url.searchParams.get("filename") ?? "support.png";
      const reserved = await as(async (tx) => (await tx`select reserve_ticket_image(${url.searchParams.get("ticket")},${name},${bytes.length},${size.width},${size.height}) as image`)[0]!.image);
      await sql`insert into storage.objects(bucket_id,name,metadata,data) values('ticket-attachments',${reserved.path},${sql.json({ mimetype: "image/png", size: bytes.length })},${bytes})`;
      return send(res, 200, { id: reserved.id });
    }
    const image = /^GET \/api\/image\/([\w-]{36})$/.exec(route);
    if (image) {
      const [row] = await as((tx) => tx`select o.data from ticket_attachments a join storage.objects o on o.bucket_id='ticket-attachments' and o.name=a.object_path where a.id=${image[1]!}`);
      if (!row) throw new Problem(404, "Image unavailable. Refresh and try again.");
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=3600", "Content-Disposition": "inline" }).end(row.data);
      return;
    }
    const call = /^POST \/api\/call\/(\w+)$/.exec(route)?.[1];
    if (call && Object.hasOwn(operations, call)) {
      const args = await json(req);
      if (!Array.isArray(args) || args.length > 4) throw new Problem(400, UNEXPECTED);
      const work = operations[call as keyof typeof operations] as (...a: unknown[]) => Promise<unknown>;
      return send(res, 200, { value: (await as((tx) => work(tx, ...args))) ?? null });
    }
    throw new Problem(404, UNEXPECTED);
  }

  async function page(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (req.method !== "GET" && req.method !== "HEAD") throw new Problem(405, UNEXPECTED);
    let name: string;
    try { name = decodeURIComponent(url.pathname); } catch { throw new Problem(400, UNEXPECTED); }
    let file = path.join(files, path.normalize(name));
    if (!file.startsWith(files + path.sep) || !(await stat(file).catch(() => null))?.isFile()) {
      if (path.extname(url.pathname)) return void res.writeHead(404).end();
      file = path.join(files, "index.html");
    }
    const fixed = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": fixed ? "public, max-age=31536000, immutable" : "no-cache" });
    if (req.method === "HEAD") return void res.end();
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  }

  return createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (secure(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    try {
      if (!URL.canParse(req.url ?? "/", "http://resolve")) throw new Problem(400, UNEXPECTED);
      const url = new URL(req.url ?? "/", "http://resolve");
      if (url.pathname === "/healthz") return send(res, 200, { status: "alive" });
      if (url.pathname === "/readyz") {
        await sql`select 1`;
        // Tickets still work without Relay. Their jobs wait in the outbox.
        return send(res, 200, { status: "ready", relay: jobsHealthy() ? "connected" : "waiting" });
      }
      await (url.pathname.startsWith("/api/") ? api(req, res, url) : page(req, res, url));
    } catch (error) {
      if (res.headersSent) return void res.destroy();
      if (error instanceof Problem) return send(res, error.status, { error: error.message, code: error.code });
      const { code, message } = error as { code?: string; message?: string };
      if (code === "23503" && req.url === "/api/call/deleteNode") return send(res, 409, { error: "Another answer still leads here. Repoint it first." });
      const sentence = sentenceFor({ code, message });
      if (!sentence) log("request failed", { method: req.method, path: req.url?.split("?")[0], code });
      send(res, sentence ? (code === "42501" ? 403 : code === "P0002" ? 404 : 400) : 500, { error: sentence ?? UNEXPECTED });
    }
  });
}
