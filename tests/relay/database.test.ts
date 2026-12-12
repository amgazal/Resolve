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

test("hosted service requires the intended database, certificate checks and HTTPS", async () => {
  process.argv.push("--hosted");
  try {
    process.env.RESOLVE_DATABASE_HOST = "db.example";
    process.env.RELAY_URL = "https://relay.example";
    for (const host of ["127.0.0.1", "other.example"]) {
      process.env.RESOLVE_PUBLISHER_DATABASE_URL = "postgres://user:canary@" + host + "/postgres";
      assert.throws(() => database("publisher"));
    }
    process.env.RESOLVE_PUBLISHER_DATABASE_URL = "postgres://user:canary@db.example/postgres";
    process.env.RELAY_URL = "http://localhost";
    assert.throws(() => database("publisher"));
    process.env.RELAY_URL = "https://relay.example";
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    assert.throws(() => database("publisher"));
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    const client = database("publisher");
    assert.equal(client.options.ssl, "verify-full");
    await client.end();
  } finally {
    process.argv.pop();
  }
});
