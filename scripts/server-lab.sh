#!/usr/bin/env bash
# Practice runs on GLV's own testing server (KVM 8), for the items that cannot run in a cloud copy:
#
#   bash server-lab.sh update              # back up the tool's data, build the newest code, restart the tool
#   bash server-lab.sh juice               # attack OWASP Juice Shop (a deliberately insecure practice shop) and score it
#   bash server-lab.sh score RUN_ID KEY [PREFIX]  # score a finished test against docs/practice-keys/KEY.txt
#                                                   # (W3C BAD on w3.org: score RUN_ID w3c-bad /WAI/demos/bad)
#   bash server-lab.sh stop                # remove Juice Shop (juice does this itself when it finishes)
#
# Safe by design:
# - Only on the testing server (srv2189698). It refuses to run anywhere else, so it can never touch
#   the mail server.
# - Juice Shop gets no published port: only the testing tool, on the same private Docker network,
#   can reach it (http://juice-lab:3000). Nothing on the internet can.
# - The attack is unlocked the normal way: an "own system" permission plus the proof file
#   /.well-known/glv-testing.txt on the target. Nothing is bypassed.
# - Juice Shop is removed again when the run ends (KEEP=1 keeps it, to look at it through the tunnel).
#
# Settings (optional): BRANCH (code to build and keys to score with), PROJECT (compose project,
# default testing-agent), GLV_COOKIE (only when login is on: the glv_session=... cookie).
set -euo pipefail

BRANCH="${BRANCH:-claude/project-thread-kblj36}"
PROJECT="${PROJECT:-testing-agent}"
COMPOSE_DIR="/docker/$PROJECT"
NET="${PROJECT}_default"
JUICE_IMAGE="bkimminich/juice-shop:v20.5.0"
REPO="https://github.com/Luckyromana51/testing-agent"
RAW="https://raw.githubusercontent.com/Luckyromana51/testing-agent/refs/heads/$BRANCH"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }

# Only the testing server. The mail server (KVM 4) must never build, run or scan anything.
if [ "$(hostname)" != "srv2189698" ] && [ "${FORCE_HOST:-}" != "1" ]; then
  die "this is $(hostname), not the testing server srv2189698. Run it on the KVM 8 only."
fi
command -v docker >/dev/null || die "Docker is not installed here."

app_container() {
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=testing-agent" | head -1
}

# The API calls run inside the tool's own container: it has Node and reaches the tool at 127.0.0.1:4000.
JS_LIB='
const API = process.env.GLV_API;
const h = { "content-type": "application/json", ...(process.env.GLV_COOKIE ? { cookie: process.env.GLV_COOKIE } : {}) };
const call = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 400) throw new Error(`${method} ${path}: ${r.status} ${t.slice(0, 300)}`);
  return j;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const path0 = (u) => String(u ?? "").replace(/^https?:\/\/[^/]+/, "");
// Scores a finished test against an answer key, the same way as scripts/practice-score.mjs.
// prefix: where the pages of the key sit on the tested copy (the public W3C BAD is under /WAI/demos/bad).
async function score(runId, keyName, prefix = "") {
  const res = await fetch(`${process.env.RAW}/docs/practice-keys/${keyName}.txt`);
  if (!res.ok) { console.log(`No answer key called ${keyName} (${res.status}).`); return; }
  let section = "Bugs"; const lines = []; const sectionOf = new Map();
  for (const l of (await res.text()).split(/\r?\n/)) {
    const t = l.trim();
    if (/^##\s/.test(t)) { section = t.replace(/^##\s*/, ""); continue; }
    if (!t || t.startsWith("#")) continue;
    const line = prefix ? t.replace(/^(not a bug:\s*)?\//i, (m, nb) => `${nb ?? ""}${prefix}/`) : t;
    lines.push(line); sectionOf.set(line, /^not a bug/i.test(line) ? "Known good" : section);
  }
  const cmp = (await call("POST", `/api/runs/${runId}/human-compare`, { kind: "key", tester: "Answer key", text: lines.join("\n") })).compare;
  const lineOf = (x) => lines.find((l) => l.includes(x.text.slice(0, 40))) ?? x.text;
  const sec = {};
  for (const l of lines) { const s = sectionOf.get(l); sec[s] ??= { total: 0, found: 0 }; sec[s].total++; }
  for (const b of cmp.both) sec[sectionOf.get(lineOf(b.human))].found++;
  console.log(`\nSCORE against ${keyName}.txt: found ${cmp.both.length} of ${cmp.counts.human}, false alarms ${cmp.counts.falseAlarms}`);
  for (const [s, v] of Object.entries(sec)) if (s !== "Known good") console.log(`  ${s}: ${v.found} of ${v.total}`);
  for (const b of cmp.both) console.log(`  FOUND  ${b.human.page ?? ""} ${b.human.text}  <-  ${b.bug.title}`);
  for (const m of cmp.onlyHuman) console.log(`  MISSED ${m.page ?? ""} ${m.text}`);
  for (const f of cmp.falseAlarms) console.log(`  FALSE ALARM ${f.human.text}  <-  ${f.bug.title}`);
}
'

api_js() {
  local app="$1"; shift
  local body; body="$(cat)"
  printf '%s\n%s\n' "$JS_LIB" "$body" | docker exec -i -e GLV_COOKIE="${GLV_COOKIE:-}" -e RAW="$RAW" \
    -e GLV_API="${GLV_API:-http://127.0.0.1:4000}" -e JUICE_URL="${JUICE_URL:-http://juice-lab:3000/}" "$app" \
    node --input-type=module - "$@"
}

update() {
  [ -f "$COMPOSE_DIR/docker-compose.yml" ] || die "$COMPOSE_DIR/docker-compose.yml not found."
  local stamp; stamp="$(date +%Y%m%d-%H%M)"
  say "Backing up the tool's data to /root/glv-data-$stamp.tgz"
  docker run --rm -v "${PROJECT}_agent-data:/data:ro" -v /root:/backup alpine:3.20 tar czf "/backup/glv-data-$stamp.tgz" -C /data .
  say "Building branch $BRANCH (15-25 minutes; the old version keeps running meanwhile)"
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock docker:29-cli sh -c "
    set -e
    apk add --no-cache git >/dev/null
    git clone --depth 1 -b '$BRANCH' '$REPO.git' /src
    cd /src && echo \"COMMIT \$(git log --oneline -1)\"
    docker build --platform linux/amd64 -t glv/testing-agent:latest .
  "
  say "Restarting the tool on the new build (ZAP keeps running)"
  (cd "$COMPOSE_DIR" && docker compose up -d --no-deps --force-recreate testing-agent)
  for i in $(seq 1 60); do
    local c; c="$(app_container)"
    if [ -n "$c" ] && docker exec "$c" node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then
      say "Updated and running. Open it through the SSH tunnel and hard refresh the page."
      return 0
    fi
    sleep 5
  done
  die "the tool did not answer within 5 minutes. See: docker logs --tail 80 $(app_container)"
}

stop_juice() { docker rm -f juice-lab >/dev/null 2>&1 || true; }

juice() {
  local app; app="$(app_container)"
  [ -n "$app" ] || die "the testing tool is not running (compose project $PROJECT)."
  docker network inspect "$NET" >/dev/null 2>&1 || die "Docker network $NET not found."

  say "Starting Juice Shop on the private network only (no public port)"
  stop_juice
  docker run -d --name juice-lab --network "$NET" --restart no --memory 1g "$JUICE_IMAGE" >/dev/null
  for i in $(seq 1 60); do
    if docker exec "$app" node -e "fetch('http://juice-lab:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then break; fi
    [ "$i" = 60 ] && { stop_juice; die "Juice Shop did not start within 5 minutes."; }
    sleep 5
  done

  say "Creating the project and the own-system permission"
  local out token pid perm
  out="$(api_js "$app" <<'JS'
const URL0 = process.env.JUICE_URL, HOST = new URL(URL0).host;
let p = (await call("GET", "/api/projects")).find((x) => x.target?.url === URL0);
if (!p) {
  const made = await call("POST", "/api/projects", { name: "Juice Shop lab (practice)", type: "website", url: URL0, maxPages: 20, schedule: "off" });
  p = made.project ?? made;
  // A new project starts a normal test straight away; the attack run needs the project free.
  if (made.run?.id) await call("POST", `/api/runs/${made.run.id}/cancel`, {}).catch(() => {});
}
let perm = (p.permissions ?? []).find((x) => x.own && !x.revokedAt && (x.hosts ?? []).includes(HOST) && (x.kinds ?? []).includes("attack") && Date.parse(x.until) > Date.now());
if (!perm) {
  const r = await call("POST", `/api/projects/${p.id}/permissions`, { own: true, confirm: true, hosts: [HOST], kinds: ["attack"] });
  perm = r.project.permissions.find((x) => x.id === r.permissionId);
}
console.log(`PROJECT ${p.id}`);
console.log(`PERMISSION ${perm.id}`);
console.log(`TOKEN ${perm.token}`);
JS
)" || { stop_juice; die "could not create the project: $out"; }
  pid="$(printf '%s\n' "$out" | awk '/^PROJECT /{print $2}')"
  perm="$(printf '%s\n' "$out" | awk '/^PERMISSION /{print $2}')"
  token="$(printf '%s\n' "$out" | awk '/^TOKEN /{print $2}')"
  [ -n "$pid" ] && [ -n "$perm" ] && [ -n "$token" ] || { stop_juice; die "unexpected answer: $out"; }

  say "Putting the proof file on Juice Shop (/.well-known/glv-testing.txt)"
  local tmp; tmp="$(mktemp)"
  printf '%s\n' "$token" > "$tmp"; chmod 644 "$tmp"
  docker cp "$tmp" juice-lab:/juice-shop/.well-known/glv-testing.txt
  rm -f "$tmp"

  say "Checking the proof, then attacking with GLV attack, GLV probes and ZAP active (about 20-40 minutes)"
  api_js "$app" "$pid" "$perm" <<'JS' || true
const [pid, permId] = process.argv.slice(2);
const chk = await call("POST", `/api/projects/${pid}/permissions/${permId}/check`, {});
console.log("Proof:", JSON.stringify(chk.checks));
if (!chk.checks?.every((c) => c.ok)) { console.log("RESULT: the proof file was not accepted, so no attack ran."); process.exit(1); }
for (let i = 0; i < 60; i++) {
  const t = (await call("GET", "/api/hack")).targets?.find((x) => x.projectId === pid);
  if (t?.state === "ready") break;
  if (i === 59) { console.log("RESULT: the hack agent does not list the project as ready:", JSON.stringify(t)); process.exit(1); }
  await sleep(5000);
}
const start = await call("POST", "/api/hack/runs", { projectIds: [pid], tools: [{ id: "glv-attack" }, { id: "glv-probes" }, { id: "zap-active" }] });
const runId = start.started?.[0]?.runId;
if (!runId) { console.log("RESULT: not started:", JSON.stringify(start.skipped)); process.exit(1); }
console.log("Attack run", runId, "(also on the Hack agent page)");
let run, last = "";
for (let i = 0; i < 720; i++) {
  await sleep(10000);
  run = await call("GET", `/api/runs/${runId}`);
  const p = (run.progress ?? []).slice(-1)[0] ?? "";
  if (p !== last) { console.log("  ", p.slice(0, 160)); last = p; }
  if (["done", "failed", "cancelled"].includes(run.status)) break;
}
console.log("\nStatus:", run.status);
for (const t of run.result?.tools ?? []) console.log(`Tool ${t.name}: ${t.status}, ${t.findings ?? 0} findings. ${String(t.summary ?? "").slice(0, 200)}`);
const sec = (run.result?.findings ?? []).filter((f) => (f.agent ?? "").startsWith("tool.") && ["critical", "high", "medium"].includes(f.severity));
console.log(`\nAttack findings (medium and above): ${sec.length}`);
for (const f of sec) console.log(` ${f.severity.toUpperCase()} | ${f.title} | ${path0(f.pageUrl)}`);
await score(runId, "juice-shop-active");
JS
  if [ "${KEEP:-}" = "1" ]; then
    say "Juice Shop left running (KEEP=1). Remove it with: bash server-lab.sh stop"
  else
    say "Removing Juice Shop again"
    stop_juice
  fi
  say "Done. Copy everything from 'Status:' down and send it to Claude."
}

score_run() {
  local run="${1:-}" key="${2:-}" prefix="${3:-}"
  [ -n "$run" ] && [ -n "$key" ] || die "usage: bash server-lab.sh score RUN_ID KEY (KEY is a file name in docs/practice-keys without .txt, e.g. w3c-bad)"
  local app; app="$(app_container)"
  [ -n "$app" ] || die "the testing tool is not running (compose project $PROJECT)."
  api_js "$app" "$run" "$key" "$prefix" <<'JS'
const [runId, key, prefix] = process.argv.slice(2);
const run = await call("GET", `/api/runs/${runId}`);
console.log("Status:", run.status, "|", run.url);
for (const t of run.result?.tools ?? []) console.log(`Tool ${t.name}: ${t.status}, ${t.findings ?? 0} findings. ${String(t.summary ?? "").slice(0, 200)}`);
await score(runId, key, (prefix ?? "").replace(/\/+$/, ""));
JS
}

case "${1:-}" in
  update) update ;;
  juice) juice ;;
  score) score_run "${2:-}" "${3:-}" "${4:-}" ;;
  stop) stop_juice; say "Juice Shop removed." ;;
  *) echo "Usage: bash $0 update | juice | score RUN_ID KEY [PREFIX] | stop"; exit 2 ;;
esac
