import { randomBytes } from "node:crypto";
import path from "node:path";
import { connect, migrate } from "./database";
import { serve } from "./http";
import { startJobs } from "./jobs";

const log = (event: string, detail: object = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...detail }));
function required(name: string): string {
  const value = process.env[name];
  if (!value) { console.error(`Set ${name}. See docs/SELF_HOSTING.md.`); process.exit(1); }
  return value;
}

const root = process.env.RESOLVE_ROOT ?? process.cwd();
const port = Number(process.env.PORT ?? 8090);
const followUpMinutes = Number(process.env.RESOLVE_FOLLOW_UP_MINUTES ?? 240);
if (!Number.isFinite(followUpMinutes) || followUpMinutes < 0) { console.error("RESOLVE_FOLLOW_UP_MINUTES must be zero or more."); process.exit(1); }
const sql = connect(required("DATABASE_URL"));
const jobs = { url: required("RELAY_URL"), key: required("RELAY_API_KEY") };

for (let tries = 1; ; tries++) {
  try { await sql`select 1`; break; }
  catch (error) { if (tries >= 30) throw error; await new Promise((r) => setTimeout(r, 1000)); }
}
const added = await migrate(sql, root);
log("schema ready", { added: added.length });
const background = startJobs(sql, { ...jobs, followUpMinutes, log });

const setupCode = process.env.RESOLVE_SETUP_CODE || randomBytes(6).toString("hex");
const [{ empty }] = await sql`select not exists(select from organizations) as empty` as unknown as [{ empty: boolean }];
if (empty) console.log(`\n  Resolve isn't set up yet. Open it in a browser and use this code:  ${setupCode}\n`);

const server = serve({ sql, files: path.resolve(root, "dist"), setupCode, trustProxy: process.env.TRUST_PROXY === "true", jobsHealthy: background.healthy, log });
server.requestTimeout = 30_000;
server.listen(port, process.env.HOST ?? "0.0.0.0", () => log("listening", { port }));

let closing = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, async () => {
  if (closing) return;
  closing = true;
  log("stopping");
  server.close();
  server.closeIdleConnections();
  await background.stop();
  await sql.end({ timeout: 5 });
  process.exit(0);
});
