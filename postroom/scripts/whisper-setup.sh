#!/usr/bin/env bash
# Gives the server ears: Whisper, so the Algorithm brain can write down what is said in a reel (scripts/transcribe.py).
# Started once by update.sh in the background, at the lowest priority; Postroom keeps running and works without it.
# Everything goes into .data/whisper and is installed as the postroom user, not as root. The file "ready" appears at the end.
set -euo pipefail
SHARED=${POSTROOM_BASE:-/opt/postroom}/shared
DIR=$SHARED/.data/whisper
[ -f "$DIR/ready" ] && exit 0
tries=$(cat "$DIR/tries" 2>/dev/null || echo 0)
[ "$tries" -ge 4 ] && exit 0
mkdir -p "$DIR" && echo $((tries + 1)) >"$DIR/tries"
free_gb=$(df -BG --output=avail "$SHARED" | tail -1 | tr -dc 0-9)
if [ "$free_gb" -lt 8 ]; then echo "only $free_gb GB free on the disk: Whisper is not installed"; exit 0; fi
# the big model needs about 2 GB of memory while it listens; a small server gets the smaller one
mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
model=mobiuslabsgmbh/faster-whisper-large-v3-turbo
[ "$mem_mb" -lt 3500 ] && model=Systran/faster-whisper-small
export DEBIAN_FRONTEND=noninteractive
python3 -c 'import ensurepip, venv' 2>/dev/null || { apt-get update -qq && apt-get install -y -qq python3-venv >/dev/null; }
chown -R postroom:postroom "$DIR"
runuser -u postroom -- env HOME="$DIR" bash -c "
  set -e
  python3 -m venv '$DIR/env'
  '$DIR/env/bin/pip' install --quiet --no-cache-dir 'faster-whisper==1.2.*'
  '$DIR/env/bin/python' -c \"
from huggingface_hub import snapshot_download
snapshot_download('$model', local_dir='$DIR/model')
from faster_whisper import WhisperModel
WhisperModel('$DIR/model', device='cpu', compute_type='int8', cpu_threads=2)\"
  rm -rf '$DIR/model/.cache'
  echo '$model' >'$DIR/ready'"
echo "Whisper is ready ($model)"
