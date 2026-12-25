"""Run against an isolated resolve-relay-pilot local Supabase stack."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import uuid
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
RELAY = Path(sys.argv[1]).resolve()
BACKEND = Path(sys.argv[2]).resolve()
assert 'project_id = "resolve-relay-pilot"' in (BACKEND / "supabase/config.toml").read_text()
status = json.loads(subprocess.check_output([ROOT / "node_modules/.bin/supabase", "status",
                    "--workdir", BACKEND, "-o", "json"], text=True))
assert status["API_URL"] == "http://127.0.0.1:56321"
with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as recovery:
    certs = Path(directory)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=ticket-receiver.test", "-addext", "subjectAltName=DNS:ticket-receiver.test",
                    "-out", certs/"receiver.pem", "-keyout", certs/"key.pem"], check=True, stderr=subprocess.DEVNULL)
    env = dict(os.environ, COMPOSE_PROJECT_NAME="relay-pilot-"+uuid.uuid4().hex[:8],
               POSTGRES_PORT="0", RELAY_API_PORT="0", POSTGRES_PASSWORD=secrets.token_hex(24),
               RELAY_QUEUES="notifications", RELAY_API_KEY="", RELAY_WEBHOOK_DESTINATIONS="",
               PILOT_RESOLVE_ROOT=str(ROOT), PILOT_CERT_DIR=directory)
    dc = ["docker","compose","--env-file","/dev/null","-f",str(RELAY/"compose.yaml"),
          "-f",str(ROOT/"tests/relay/compose.yaml")]
    def compose(*args):
        return subprocess.check_output(dc+list(args),env=env,text=True).strip()
    def issue(name):
        owner=compose("exec","-T","api","/relay-admin","create",name)
        return owner,compose("exec","-T","api","/relay-admin","issue",owner).split()[1]
    try:
        compose("up","--build","-d","--wait","api","proxy")
        owner,key=issue("Resolve pilot")
        _,other=issue("Foreign application")
        secret=secrets.token_hex(32)
        env["RELAY_WEBHOOK_DESTINATIONS"]=json.dumps({owner+"/ticket-events":{
            "url":"https://ticket-receiver.test:8443/events/tickets","secret":secret}})
        # This disposable local database has a fixed container name checked above.
        passwords={}
        logins=[]
        def sql(query):
            return subprocess.run(["docker","exec","-i","supabase_db_resolve-relay-pilot","psql",
                "-XqAt","-U","postgres","-v","ON_ERROR_STOP=1"],input=query,text=True,check=True,capture_output=True)
        def credential_probe(login,password):
            probe="import pg from 'postgres'; const db=pg(process.env.PROBE_URL); try { await db`select 1`; } catch(e) {process.exitCode=e.code==='28P01'?3:e.code==='28000'?5:4;} finally {await db.end();}"
            return subprocess.run(["node","--input-type=module","-e",probe],cwd=ROOT,
                env=dict(os.environ,PROBE_URL=f"postgres://{login}:{password}@127.0.0.1:56322/postgres"),capture_output=True).returncode
        for role in ("publisher","receiver"):
            password=secrets.token_hex(32)
            login="pilot_"+role+"_"+uuid.uuid4().hex[:8]
            sql(f"create role {login} login password '{password}' in role resolve_relay_{role};")
            logins.append((login,role))
            # Rotate before startup. A new connection with the retired password must fail.
            replacement=secrets.token_hex(32)
            sql(f"alter role {login} password '{replacement}';")
            # Probe the same host TCP endpoint used by the services. PostgreSQL's
            # in-container loopback uses a different local authentication policy.
            assert credential_probe(login,password)==3, "retired credential accepted"
            password=replacement
            passwords["RESOLVE_"+role.upper()+"_DATABASE_URL"]=f"postgres://{login}:{password}@127.0.0.1:56322/postgres"
        runtime=dict(os.environ,**passwords,
                     RELAY_URL="http://"+compose("port","api","8080"),RELAY_API_KEY=key,RELAY_SIGNING_SECRET=secret,
                     PILOT_OTHER_KEY=other,PILOT_BACKEND_DIR=str(BACKEND),RESOLVE_RELAY_PILOT="1")
        runtime.pop("PILOT_RECOVERY_DIR",None)
        if sys.argv[3:] == ["--restore"]:
            runtime.update(PILOT_RECOVERY_DIR=recovery,COMPOSE_PROJECT_NAME=env["COMPOSE_PROJECT_NAME"])
        compose("up","--build","-d","--wait","worker")
        subprocess.run(["npm","run","test:integration"],check=True,cwd=ROOT,env=runtime)
        receiver_env={k:v for k,v in runtime.items() if k not in ("RESOLVE_PUBLISHER_DATABASE_URL","RELAY_API_KEY","PILOT_OTHER_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_SECRET_KEY")}
        receiver=subprocess.Popen(["node","--import","tsx","scripts/relay/receiver.ts"],cwd=ROOT,env=receiver_env)
        try:
            publisher_env={k:v for k,v in runtime.items() if k not in ("RESOLVE_RECEIVER_DATABASE_URL","RELAY_SIGNING_SECRET","PILOT_OTHER_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_SECRET_KEY")}
            publisher=subprocess.Popen(["node","--import","tsx","scripts/relay/publisher.ts"],cwd=ROOT,env=publisher_env)
            try:
                for port in (55881,55882):
                    for _ in range(50):
                        if receiver.poll() is not None or publisher.poll() is not None:
                            raise RuntimeError("pilot service exited")
                        try:
                            with urllib.request.urlopen(f"http://127.0.0.1:{port}/readyz",timeout=2) as response:
                                if response.status==200:
                                    break
                        except urllib.error.URLError:
                            time.sleep(.2)
                    else:
                        raise RuntimeError("pilot service not ready")
                browser_env={k:v for k,v in publisher_env.items() if k not in ("RESOLVE_PUBLISHER_DATABASE_URL","RELAY_API_KEY")}
                subprocess.run(["npm","run","test:browser:live","--","--grep","Relay ticket acknowledgement"],check=True,cwd=ROOT,env=browser_env)
            finally:
                publisher.terminate()
                publisher.wait(timeout=10)
        finally:
            receiver.terminate()
            receiver.wait(timeout=10)
    finally:
        compose("down","--volumes")
        for login,role in locals().get("logins",[]):
            sql(f"alter role {login} nologin; select pg_terminate_backend(pid) from pg_stat_activity where usename='{login}';")
            try:
                url=passwords.get("RESOLVE_"+role.upper()+"_DATABASE_URL")
                if url:
                    from urllib.parse import urlsplit
                    assert credential_probe(login,urlsplit(url).password)==5, "disabled login was accepted"
            finally:
                sql(f"drop role {login};")
