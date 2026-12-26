# Resolve

**Help that starts with the right question.** Resolve is an IT help desk that asks one question at a time and suggests a fix. If nothing works, a technician gets the whole history, so nobody has to explain the problem twice.

**[Try the demo](https://resolve.amgazal.com/)** as a requester, a technician or an administrator. Nothing to install, and the data is made up.

![The IT desk, with three people reporting the same Wi-Fi problem grouped at the top](docs/screenshots/it-desk.png)

I work at a campus IT desk. The same thing kept happening there: help started slowly because it's hard to explain what's wrong when you don't know what matters. Resolve does that part with you.

## What it does

**For the person with the problem**

- One plain question at a time, then a fix to try, in order, with the steps written out.
- A check of the connection, clock and browser. A clock that is five minutes off explains a lot of failed sign-in codes.
- A QR code that moves the steps to a phone, for fixes that disconnect or restart the device they're being read on.

**For the technician**

- Every ticket arrives with the answers given, the fixes tried and the device details.
- What fixed the same problem last time is already on the ticket. Technicians write one line when they resolve something, and the requester reads it too.
- When three or more people get the same result within three hours, the desk groups them, so one update reaches everyone.
- Search, filters, private notes, and a conversation the requester can see.
- **What works** counts how many people fixed each problem without IT, and at which step. A step that never helps is worth rewriting.

**For the administrator**

- An editor for the questions, with drafts, previews and version history. A broken path can't be published.
- Invitations, roles and removing access.

## Run your own

```bash
git clone https://github.com/amgazal/Resolve.git && ./Resolve/self-host/start.sh
```

With Docker, that starts the complete help desk with accounts, a real database and background jobs, and no outside services. The [guide](docs/SELF_HOSTING.md) covers sharing it safely, backups and updates.

## How it's built

React and TypeScript in front, Node.js and PostgreSQL behind, and [Relay](https://github.com/amgazal/relay-queue), my own job queue, for background work.

Three decisions worth a look:

- **The database decides who sees what.** Every request runs as the signed-in person, and PostgreSQL's row-level security enforces the rules. A mistake in the server can't hand out someone else's ticket. ([server](server/), [rules](supabase/migrations/))
- **A ticket can't get lost.** Creating one also writes a note to send it on, in the same transaction. If Relay is down, tickets still go through and catch up later. ([jobs.ts](server/jobs.ts))
- **Questions are versioned.** Someone halfway through keeps the version they started with when an administrator publishes a new one.

## Tests

```bash
npm ci
npm run dev            # the demo, on your machine
npm run check          # types, unit tests, build
npm run test:browser   # the main journeys, with accessibility checks
npm run test:server    # the server against real PostgreSQL and Relay
```

Pages meet the automated WCAG 2.2 checks, with text contrast at AAA. CI also installs Resolve from nothing and sends a ticket through it in a browser.

## Limits

It serves one organization per installation and runs as one server process, which suits a department or a small college. It sends no email, so invitations are links you pass on. More in [Developing Resolve](docs/DEVELOPING.md).
