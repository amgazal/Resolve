"""Run against an isolated resolve-relay-pilot local Supabase stack."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
RELAY = Path(sys.argv[1]).resolve()
BACKEND = Path(sys.argv[2]).resolve()
assert 'project_id = "resolve-relay-pilot"' in (BACKEND / "supabase/config.toml").read_text()
status = json.loads(subprocess.check_output([ROOT / "node_modules/.bin/supabase", "status",
                    "--workdir", BACKEND, "-o", "json"], text=True))
assert status["API_URL"] == "http://127.0.0.1:56321"
with tempfile.TemporaryDirectory() as directory:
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
        runtime=dict(os.environ,SUPABASE_URL=status["API_URL"],SUPABASE_SERVICE_ROLE_KEY=status["SERVICE_ROLE_KEY"],
                     RELAY_URL="http://"+compose("port","api","8080"),RELAY_API_KEY=key,RELAY_SIGNING_SECRET=secret,
                     PILOT_OTHER_KEY=other,PILOT_BACKEND_DIR=str(BACKEND),RESOLVE_RELAY_PILOT="1")
        compose("up","--build","-d","--wait","worker")
        subprocess.run(["npm","run","test:integration"],check=True,cwd=ROOT,env=runtime)
        receiver=subprocess.Popen(["node","--import","tsx","scripts/relay/receiver.ts"],cwd=ROOT,env=runtime)
        try:
            subprocess.run(["npm","run","test:browser:live","--","--grep","Relay ticket acknowledgement"],check=True,cwd=ROOT,env=runtime)
        finally:
            receiver.terminate()
            receiver.wait(timeout=10)
    finally:
        compose("down","--volumes")
