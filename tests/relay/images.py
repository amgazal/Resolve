"""Probe the two release images inside a local network with no external routes."""
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
POSTGRES = "postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9"
network = "resolve-release-"+uuid.uuid4().hex[:10]
containers = []


def docker(*args, data=None, env=None):
    return subprocess.run(["docker", *args], input=data, env=env, check=True, text=True,
                          stdout=subprocess.PIPE, timeout=90).stdout.strip()


def start(name, image, settings, *args):
    container = network+"-"+name
    flags = [arg for key in settings for arg in ("-e", key)]
    docker("run","-d","--rm","--network",network,"--name",container,
           "--network-alias",name,*flags,*args,image,env={**os.environ, **settings})
    containers.append(container)
    return container


def verify(directory):
    db=start("db",POSTGRES,{"POSTGRES_PASSWORD":secrets.token_hex(24)})
    def sql(statement):
        return docker("exec","-i",db,"psql","-XqAt","-U","postgres","-v","ON_ERROR_STOP=1",data=statement)
    for _ in range(60):
        if "accepting connections" in docker("exec",db,"sh","-c","pg_isready -h 127.0.0.1 -U postgres || true"):
            break
        time.sleep(.5)
    else:
        raise RuntimeError("Test PostgreSQL unavailable")
    docker("exec","-u","postgres",db,"sh","-ec", """
        cd "$PGDATA"
        umask 077
        openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=db \\
          -addext subjectAltName=DNS:db -keyout server.key -out server.crt 2>/dev/null
    """)
    cert=directory/"ca.pem"
    cert.write_text(docker("exec",db,"sh","-ec",'cat "$PGDATA/server.crt"')+"\n")
    cert.chmod(0o444)
    sql("""alter system set ssl='on';
        select pg_reload_conf();
        create role anon;
        create role authenticated;
        create role service_role;
        create schema private;
        create table tickets(id uuid primary key);
        create table ticket_messages(ticket_id uuid, sender_name text, sender_kind text,
            body text, constraint ticket_messages_sender_kind_check check(sender_kind in ('requester','staff')));
    """)
    for migration in ("20261210000100_relay_notifications","20261211000100_relay_service_roles"):
        sql((ROOT/"supabase/migrations"/(migration+".sql")).read_text())
    for role,port in (("publisher",55881),("receiver",55882)):
        password=secrets.token_hex(32)
        sql(f"create role fixture_{role} login password '{password}' in role resolve_relay_{role};")
        settings={"RESOLVE_DATABASE_HOST":"db","NODE_EXTRA_CA_CERTS":"/ca.pem",
                  f"RESOLVE_{role.upper()}_DATABASE_URL":f"postgres://fixture_{role}:{password}@db/postgres"}
        if role=="publisher":
            settings.update(RELAY_URL="https://relay.invalid",RELAY_API_KEY=secrets.token_hex(32))
        else:
            settings.update(RELAY_SIGNING_SECRET=secrets.token_hex(32))
        app=start(role,"resolve-"+role+":check",settings,"--read-only","--cap-drop=ALL","-v",f"{cert}:/ca.pem:ro")
        script=f"""if(process.getuid()===0) process.exit(2);
          for(let i=0;i<20;i++) {{
            try {{if((await fetch('http://127.0.0.1:{port}/readyz')).ok)process.exit(0)}}catch{{}}
            await new Promise(resolve=>setTimeout(resolve,250))
          }} process.exit(1)"""
        docker("exec",app,"node","--input-type=module","-e",script)
        assert password not in docker("logs",app)
    assert sql("""select count(distinct usename) from pg_stat_ssl join pg_stat_activity using(pid)
        where ssl and usename in ('fixture_publisher','fixture_receiver')""")=="2"
    print("PASS both non-root service images ready via TLS with restricted logins")


if __name__=="__main__":
    docker("network","create","--internal",network)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            verify(Path(tmp))
    finally:
        for container in reversed(containers):
            subprocess.run(["docker","stop",container],stdout=subprocess.DEVNULL,check=False)
        docker("network","rm",network)
