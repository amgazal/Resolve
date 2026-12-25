import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Profile } from "../src/types";
import { addStarterCatalog } from "./catalog";
import type { Sql } from "./database";

/** Safe to show to the person who caused it. */
export class Problem extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

const scrypt = promisify(derive) as (password: string, salt: Buffer, size: number, options: object) => Promise<Buffer>;
const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$16$${salt.toString("base64")}$${(await scrypt(password, salt, 32, COST)).toString("base64")}`;
}
async function matches(password: string, stored: string): Promise<boolean> {
  const [, , salt, hash] = stored.split("$");
  const expected = Buffer.from(hash!, "base64");
  return timingSafeEqual(await scrypt(password, Buffer.from(salt!, "base64"), expected.length, COST), expected);
}
// Checking this when an email is unknown makes both cases take the same time.
const decoy = hashPassword(randomBytes(16).toString("hex"));

export const digest = (token: string) => createHash("sha256").update(token).digest();
const token = () => randomBytes(32).toString("base64url");

function checkPassword(password: unknown): string {
  if (typeof password !== "string" || password.length < 12 || password.length > 200) throw new Problem(400, "Use a password of 12 to 200 characters.");
  return password;
}
const cleanEmail = (email: unknown) => (typeof email === "string" ? email.trim().toLowerCase().slice(0, 400) : "");

const toProfile = (row: Record<string, any>): Profile => ({ id: row.id, fullName: row.full_name, email: row.email, role: row.role });

export class Accounts {
  constructor(private sql: Sql) {}

  async openSession(user: string): Promise<string> {
    const value = token();
    await this.sql`insert into auth.sessions(digest,user_id) values(${digest(value)},${user})`;
    return value;
  }

  async person(session: string | undefined): Promise<(Profile & { organization: string }) | null> {
    if (!session) return null;
    const [row] = await this.sql`
      with seen as (
        update auth.sessions set last_seen=now(), expires_at=now()+interval '30 days'
        where digest=${digest(session)} and expires_at>now() and last_seen<now()-interval '5 minutes'
      )
      select u.id,u.full_name,u.email,u.role,o.name as organization from auth.sessions s
      join auth.users a on a.id=s.user_id and a.disabled_at is null
      join users u on u.id=s.user_id join organizations o on o.id=u.org_id
      where s.digest=${digest(session)} and s.expires_at>now()`;
    return row ? { ...toProfile(row), organization: row.organization } : null;
  }

  async signIn(emailInput: unknown, password: unknown, address: string): Promise<string> {
    const email = cleanEmail(emailInput);
    if (typeof password !== "string" || password.length > 200) throw new Problem(401, "Sign-in failed. Check your email and password, then try again.");
    // Count per account and per address, so neither one account nor one guesser gets many tries.
    const subjects = [`email:${email}`, `address:${address}`];
    const [recent] = await this.sql`select count(*) filter(where subject=${subjects[0]!})::int as account, count(*) filter(where subject=${subjects[1]!})::int as address
      from auth.failures where subject in ${this.sql(subjects)} and at>now()-interval '15 minutes'`;
    if (recent!.account >= 10 || recent!.address >= 50) throw new Problem(429, "Too many attempts. Wait 15 minutes, then try again.");
    const [row] = await this.sql`select id,password_hash from auth.users where email=${email} and disabled_at is null`;
    const valid = await matches(password, row?.password_hash ?? await decoy);
    if (!row?.password_hash || !valid) {
      await this.sql`insert into auth.failures ${this.sql(subjects.map((subject) => ({ subject })))}`;
      throw new Problem(401, "Sign-in failed. Check your email and password, then try again.");
    }
    await this.sql`delete from auth.failures where subject=${subjects[0]!}`;
    return this.openSession(row.id);
  }

  async signOut(session: string | undefined) {
    if (session) await this.sql`delete from auth.sessions where digest=${digest(session)}`;
  }

  async changePassword(user: string, session: string, current: unknown, next: unknown) {
    const [row] = await this.sql`select password_hash from auth.users where id=${user}`;
    if (typeof current !== "string" || !row?.password_hash || !(await matches(current, row.password_hash))) throw new Problem(400, "Your current password isn’t right.");
    const hash = await hashPassword(checkPassword(next));
    await this.sql.begin(async (tx) => {
      await tx`update auth.users set password_hash=${hash} where id=${user}`;
      await tx`delete from auth.sessions where user_id=${user} and digest<>${digest(session)}`;
    });
  }

  newInvitation() { const value = token(); return { value, digest: digest(value) }; }

  async invitation(value: unknown): Promise<{ fullName: string; email: string }> {
    const [row] = typeof value === "string" && value.length < 100 ? await this.sql`
      select u.full_name,u.email from auth.invitations i join auth.users a on a.id=i.user_id and a.disabled_at is null
      join users u on u.id=i.user_id where i.digest=${digest(value)} and i.expires_at>now()` : [];
    if (!row) throw new Problem(404, "This link has expired or was already used. Ask your administrator for a new one.");
    return { fullName: row.full_name, email: row.email };
  }

  async accept(value: unknown, password: unknown): Promise<string> {
    await this.invitation(value);
    const hash = await hashPassword(checkPassword(password));
    const user = await this.sql.begin(async (tx) => {
      const [used] = await tx`delete from auth.invitations where digest=${digest(value as string)} and expires_at>now() returning user_id`;
      if (!used) throw new Problem(404, "This link was already used. Sign in with your password.");
      await tx`update auth.users set password_hash=${hash} where id=${used.user_id}`;
      await tx`delete from auth.sessions where user_id=${used.user_id}`;
      return used.user_id as string;
    });
    return this.openSession(user);
  }

  async needsSetup(): Promise<boolean> {
    const [row] = await this.sql`select not exists(select from organizations) as empty`;
    return row!.empty;
  }

  /** The first visitor with the code from the server log creates the organization and its first administrator. */
  async setUp(input: Record<string, unknown>, code: string): Promise<string> {
    const given = typeof input.code === "string" ? input.code.trim() : "";
    if (!timingSafeEqual(digest(given), digest(code))) throw new Problem(403, "That setup code isn’t right. It’s printed in the server log.");
    const organization = String(input.organization ?? "").trim(), fullName = String(input.fullName ?? "").trim(), email = cleanEmail(input.email);
    if (!organization || !fullName || !/^\S+@\S+$/.test(email)) throw new Problem(400, "Fill in every field.");
    const hash = await hashPassword(checkPassword(input.password));
    const user = await this.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(78235702)`;
      const [taken] = await tx`select 1 from organizations`;
      if (taken) throw new Problem(409, "Resolve is already set up. Sign in instead.");
      const [org] = await tx`insert into organizations(name,slug) values(${organization},${organization.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "organization"}) returning id`;
      await addStarterCatalog(tx, org!.id);
      const [row] = await tx`insert into auth.users(email,password_hash,raw_user_meta_data) values(${email},${hash},${tx.json({ full_name: fullName })}) returning id`;
      await tx`insert into users ${tx({ id: row!.id, org_id: org!.id, full_name: fullName, email, role: "admin" })}`;
      return row!.id as string;
    });
    return this.openSession(user);
  }
}
