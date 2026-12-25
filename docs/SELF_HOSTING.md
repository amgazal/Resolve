# Run Resolve on your own server

This runs the whole help desk on one machine: Resolve's interface and server, [Relay](https://github.com/amgazal/relay-queue) for background work, and PostgreSQL. It needs no outside accounts, and nothing leaves the machine.

## Start it

You need Docker with Compose, and about 1 GB of memory.

```sh
git clone https://github.com/amgazal/Resolve.git
cd Resolve
./self-host/start.sh
```

The script creates random passwords in `self-host/.env`, builds the images, waits until everything is healthy, then prints the address and a setup code. Open the address, enter the code, and name your organization. You become the first administrator. Resolve starts with its built-in questions for network, login, software, hardware and printing problems, and you can edit all of them.

**Add people** under **People**. Resolve doesn't send email, so an invitation is a link you pass on yourself. It lets that person choose a password, works once, and expires after 7 days. The same page changes roles, issues password reset links and removes access.

## Let other people reach it

By default only the machine itself can open Resolve. To share it, put a reverse proxy with HTTPS in front. With [Caddy](https://caddyserver.com), which gets certificates by itself, the whole configuration is:

```
help.example.edu {
    reverse_proxy 127.0.0.1:8090
}
```

Then add `TRUST_PROXY=true` to `self-host/.env` and run `./self-host/start.sh` again. That makes session cookies HTTPS-only and lets sign-in limits see each visitor's real address. Set it only when a proxy is in front, because it makes Resolve believe the forwarded headers.

| Setting in `self-host/.env` | Default | What it does |
| --- | --- | --- |
| `RESOLVE_PORT` | `8090` | Port on this machine |
| `RESOLVE_BIND` | `127.0.0.1` | Address to listen on |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-*` from your HTTPS proxy |
| `RESOLVE_FOLLOW_UP_MINUTES` | `240` | Raise a ticket nobody has picked up after this long. `0` turns it off. |

## Back up, update, remove

```sh
# Back up. The images people attach are in the database too.
docker compose -f self-host/compose.yaml exec -T db pg_dump -U resolve -Fc resolve > resolve.dump

# Restore into a new install, before anyone sets it up
docker compose -f self-host/compose.yaml stop resolve
docker compose -f self-host/compose.yaml exec -T db pg_restore -U resolve -d resolve --clean --if-exists < resolve.dump
docker compose -f self-host/compose.yaml start resolve

# Update. Database changes are applied when the new version starts.
git pull && ./self-host/start.sh

# Stop, keeping the data. Add -v to delete it as well.
docker compose -f self-host/compose.yaml down
```

Keep a copy of `self-host/.env` with your backups.

## How the pieces fit

```
browser ──► Resolve server ──► PostgreSQL (resolve)
               │    ▲
      submits  ▼    │  collects work
                Relay ──► PostgreSQL (relay)
```

- **Resolve's server** (`server/`) serves the interface and a small JSON API. It turns each request into a database transaction that runs as the signed-in person, so the same row-level security rules decide what they can see on this setup and on Supabase. Sessions are random tokens in an HttpOnly cookie, stored hashed. Passwords are hashed with scrypt, and repeated failed sign-ins are slowed down.
- **Relay** runs three jobs: it confirms each new ticket in the requester's conversation, raises tickets nobody has picked up, and clears out expired sessions and abandoned uploads each night. Resolve's server collects these jobs itself, so Relay never needs a route back to it.
- **If Relay is down**, people can still report problems and send tickets. Each one leaves a record in the same transaction, and the confirmations go out once Relay is back. `/readyz` reports `"relay": "waiting"` in the meantime.

## Without Docker

Any Node 22 host with PostgreSQL 17 and a Relay server works:

```sh
npm ci && npm run build:self-host
DATABASE_URL=postgres://… RELAY_URL=https://… RELAY_API_KEY=… npm start
```

The database user must be able to create roles, because Resolve installs its access rules the first time it starts.

## Limits

- One organization per installation.
- No email or single sign-on. Password resets go through an administrator.
- Replies appear on refresh. There are no push notifications.
- It runs as one server process. That suits a department or a small college. It hasn't been tested with several copies side by side.
