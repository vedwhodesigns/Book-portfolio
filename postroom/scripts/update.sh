#!/usr/bin/env bash
# Postroom updater for the Linux server (run by postroom-update.timer every 10 minutes, as root).
# Installs the newest version from GitHub into its own folder (releases/<commit>), builds it there, then switches the
# "current" link to it and restarts Postroom. A failed download or build leaves the running version untouched.
# Never restarts while a post is going out or one is due within 20 minutes (Postroom writes .data/busy.json).
#   update.sh          normal run
#   update.sh --now    install even if busy, and don't restart (used by the first set-up)
set -euo pipefail
BRANCH=${POSTROOM_BRANCH:-claude/funny-newton-oa89cj}
REPO=vedwhodesigns/Book-portfolio
BASE=${POSTROOM_BASE:-/opt/postroom}
NOW=${1:-}
SHARED=$BASE/shared
REL=$BASE/releases
log() { echo "$(date -Is) $*"; }
mkdir -p "$SHARED/.data" "$REL"
exec 9>"$BASE/.update.lock"
flock -n 9 || exit 0

if [ "$NOW" != "--now" ] && [ -f "$SHARED/.data/busy.json" ]; then
  if node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const n=Date.now();process.exit(b.until>n&&b.written>n-600000?0:1)' "$SHARED/.data/busy.json" 2>/dev/null; then
    exit 0 # a post is going out or due soon: try again next time
  fi
fi

# the server's ears (Whisper) are installed once, on their own and at the lowest priority; Postroom works without them
if [ "$NOW" != "--now" ] && [ ! -f "$SHARED/.data/whisper/ready" ] && [ -x "$BASE/current/scripts/whisper-setup.sh" ] && command -v systemd-run >/dev/null; then
  systemd-run --quiet --collect --unit=postroom-whisper --nice=19 -p CPUQuota=60% -p MemoryMax=2G "$BASE/current/scripts/whisper-setup.sh" 2>/dev/null || true
fi

sha=$(curl -fsS --max-time 30 -H 'User-Agent: postroom-updater' "https://api.github.com/repos/$REPO/commits/$BRANCH" |
  node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{console.log(JSON.parse(s).sha||"")}catch{console.log("")}})') || true
if [ -z "$sha" ]; then log "GitHub didn't answer; trying again later"; exit 0; fi
cur=""
[ -L "$BASE/current" ] && cur=$(basename "$(readlink -f "$BASE/current")")
[ "$cur" = "$sha" ] && exit 0

log "installing $sha (was ${cur:-nothing})"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --max-time 300 "https://codeload.github.com/$REPO/tar.gz/$sha" | tar -xz -C "$tmp"
src=$(ls -d "$tmp"/*/postroom)
new=$REL/$sha
rm -rf "$new"
cp -a "$src" "$new"
rm -rf "$new/.data"
ln -s "$SHARED/.data" "$new/.data"
old=""
[ -n "$cur" ] && old=$REL/$cur
if [ -n "$old" ] && [ -d "$old/node_modules" ] && cmp -s "$old/package.json" "$new/package.json"; then
  cp -al "$old/node_modules" "$new/node_modules" # same packages: reuse them (hard links, instant)
else
  (cd "$new" && npm install --no-audit --no-fund --loglevel=error)
fi
(cd "$new" && node build.mjs >/dev/null)
echo "$sha" >"$new/.version"
chown -R postroom:postroom "$new" 2>/dev/null || true
ln -sfn "$new" "$BASE/current"
if [ "$NOW" != "--now" ] && command -v systemctl >/dev/null && systemctl is-enabled --quiet postroom 2>/dev/null; then
  systemctl restart postroom
fi
# keep the last 3 versions (to go back by hand if ever needed)
ls -1dt "$REL"/*/ 2>/dev/null | tail -n +4 | xargs -r rm -rf
log "now on $sha"
