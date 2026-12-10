#!/bin/sh
set -eu
# Use a separate, previously empty directory to avoid inheriting linked-project metadata.
backend=${1:?usage: sh tests/relay/start-local.sh /path/to/new/pilot-directory}
mkdir "$backend"
mkdir "$backend/supabase"
cp -R supabase/functions supabase/migrations supabase/tests "$backend/supabase/"
sed -e 's/^project_id = "Resolve"$/project_id = "resolve-relay-pilot"/' -e 's/5532/5632/g' supabase/config.toml > "$backend/supabase/config.toml"
node_modules/.bin/supabase start --workdir "$backend" -x studio,imgproxy,realtime,logflare,vector,supavisor,mailpit
