"""Restore only synthetic pilot data, into new databases in the throwaway Relay cluster."""
import os
from pathlib import Path
import re
import subprocess
import sys
import uuid

SUPA = "supabase_db_resolve-relay-pilot"
PROJECT = os.environ["COMPOSE_PROJECT_NAME"]
if not re.fullmatch("relay-pilot-[0-9a-f]{8}", PROJECT) or not __debug__:
    raise SystemExit("Expected isolated pilot and enabled assertions")
RELAY = PROJECT + "-db-1"
folder = Path(os.environ["PILOT_RECOVERY_DIR"])
tables = ["private.relay_outbox", "private.relay_receipts", "public.ticket_messages"]


def execute(container, *args, data=None):
    return subprocess.run(["docker", "exec", "-i", container, *args], input=data,
        check=True, stdout=subprocess.PIPE, timeout=45).stdout


def sql(database, query, source=False):
    return execute(SUPA if source else RELAY, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
        "-U", "postgres" if source else "relay", "-d", database, data=query.encode()).decode().strip()


def capture(point):
    (folder / ("q"+point)).write_bytes(execute(RELAY, "pg_dump", "-Fc", "-U", "relay", "relay"))
    if point == "accepted": return
    selection = [arg for table in tables for arg in ("-t", table)]
    (folder / ("r"+point)).write_bytes(execute(SUPA, "pg_dump", "-Fc", "-U", "postgres",
        *selection, "postgres"))
    if point == "early":
        definition = sql("postgres", """select pg_get_functiondef(
            'relay_infra.receive_ticket_notification(uuid,uuid)'::regprocedure)""", True)
        (folder / "receive.sql").write_text(definition)


def restore(snapshot):
    target = "dr_" + snapshot
    sql("relay", "create database "+target+" template template0")
    archive = (folder / snapshot).read_bytes()
    def load(*options):
        execute(RELAY, "pg_restore", "--exit-on-error", "--single-transaction",
            "--no-owner", "--no-acl", "-U", "relay", "-d", target, *options, data=archive)
    if snapshot.startswith("q"):
        load()
    else:
        # Restore notification tables only. Exclude policies and foreign keys
        # requiring Supabase Auth or the rest of the application catalog.
        sql(target, "create schema private; create schema relay_infra;")
        load("--section=pre-data")
        load("--section=data")
        sql(target, """
          alter table private.relay_outbox add primary key(id), add unique(ticket_id);
          alter table private.relay_receipts add primary key(event_id),
            add foreign key(event_id) references private.relay_outbox(id) on delete cascade;
          alter table public.ticket_messages add primary key(id);
          create index ticket_messages_thread on public.ticket_messages(ticket_id,created_at,id);
          create index relay_outbox_pending on private.relay_outbox(next_attempt_at,id) where state='pending';
          create index relay_outbox_expired on private.relay_outbox(expires_at) where state='publishing';
        """ + (folder / "receive.sql").read_text())
    return target


def verify(event, ticket, job):
    early, late = restore("rearly"), restore("rlate")
    before, after = restore("qearly"), restore("qlate")
    accepted = restore("qaccepted")
    assert sql(accepted, f"select count(*) from jobs where id='{job}' and idempotency_key='{event}'") == "1"
    lookup = f"select state||':'||coalesce(job_id::text,'') from private.relay_outbox where id='{event}'"
    record = f"select state||':'||attempt_count from jobs where id='{job}' and idempotency_key='{event}'"
    effect = f"select count(*) from public.ticket_messages where sender_kind='system' and ticket_id='{ticket}'"
    receipt = f"select count(*) from private.relay_receipts where event_id='{event}'"
    deliver = f"select relay_infra.receive_ticket_notification('{event}','{ticket}')"
    assert sql(early, lookup) == "publishing:" and sql(before, record) == ""
    assert sql(early, receipt) == sql(early, effect) == "0"
    assert sql(late, lookup) == "published:"+job
    state, attempts = sql(after, record).split(":")
    assert state == "succeeded" and int(attempts) >= 2
    assert sql(late, receipt) == sql(late, effect) == "1"
    assert sql(late, deliver) == "f" and sql(late, effect) == "1"
    print("Matched late snapshots and lost acknowledgement replay: one notification", flush=True)
    # A published event has no corresponding Relay job. It must be reconciled.
    assert sql(before, record) == "" and sql(late, lookup).startswith("published:")
    assert sql(late, deliver) == "f"
    print("Older Relay: missing job, receipt retained, duplicate suppressed", flush=True)
    # Relay already succeeded, so it will not redeliver. Demonstrate deliberate repair.
    assert sql(after, record).startswith("succeeded:") and sql(early, receipt) == "0"
    assert sql(early, deliver) == "t" and sql(early, deliver) == "f"
    assert sql(early, effect) == "1"
    print("Older Resolve: successful job, missing effect, explicit receipt transaction restored one", flush=True)
    # Demonstrate the consequence of losing only a receipt on the restored copy.
    assert sql(late, f"begin; delete from private.relay_receipts where event_id='{event}'; {deliver}; {effect}; rollback;") == "t\n2"
    assert sql(late, effect) == "1"
    print("Receipt loss produced two messages inside a rolled-back transaction", flush=True)
    measure(late)


def measure(db):
    def sizes():
        return [int(sql(db, f"select pg_total_relation_size('{t}')")) for t in tables]
    baseline = sizes()
    sql(db, """create temp table synthetic as select gen_random_uuid() ticket,gen_random_uuid() event
      from generate_series(1,10000);
      insert into private.relay_outbox(id,ticket_id,event_type,payload,state,attempts,job_id,published_at)
        select event,ticket,'ticket.created.v1',jsonb_build_object('ticket_id',ticket),'published',1,gen_random_uuid(),now()
        from synthetic;
      do $$ begin perform relay_infra.receive_ticket_notification(event,ticket) from synthetic; end $$;""")
    print("10k published events, receipts and system messages, growth bytes",
          dict(zip(tables,[end-start for end,start in zip(sizes(),baseline)])),flush=True)


if __name__ == "__main__":
    if sys.argv[1] in ("early", "accepted", "late"):
        capture(sys.argv[1])
    elif sys.argv[1] == "verify":
        verify(*(str(uuid.UUID(v)) for v in sys.argv[2:]))
    else:
        raise SystemExit("unknown point")
