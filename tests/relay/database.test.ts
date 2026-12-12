import assert from "node:assert/strict";
import test from "node:test";
import { database } from "../../scripts/relay/database";

test("require an explicit login and redact malformed connection strings", () => {
  for (const value of ["postgres://user:canary@host:bad/db", "postgres://host/db", "postgres://user:canary@host/db?sslmode=disable", "postgres://user:canary@/db"]) {
    process.env.RESOLVE_PUBLISHER_DATABASE_URL = value;
    assert.throws(() => database("publisher"), { message: "Invalid publisher database configuration" });
  }
});

test("hosted driver configuration uses TLS without prepared statements", async () => {
  process.env.RESOLVE_RECEIVER_DATABASE_URL = "postgres://receiver.project:a%40b@pool.example:6543/postgres";
  const client = database("receiver");
  assert.equal(client.options.ssl, "verify-full");
  assert.equal(client.options.prepare, false);
  assert.equal(client.options.max, 2);
  await client.end();
});
