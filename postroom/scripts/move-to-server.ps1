# Move Postroom from this PC to your Linux server (Hetzner). Run in PowerShell on the PC that runs Postroom now:
#   irm https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/claude/funny-newton-oa89cj/postroom/scripts/move-to-server.ps1 | iex
# What it does: copies the settings and recent media to the server, installs Postroom there, then (between posts)
# switches Postroom off on this PC and on at the server, keeping the same public address. You type the server's root
# password once or twice; it never leaves this window.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Branch = 'claude/funny-newton-oa89cj'
$Raw = "https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/$Branch/postroom/scripts"
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
$envFile = Join-Path $Dir '.env.production'
function Ok($m) { Write-Host "OK  $m" -ForegroundColor Green }
function Step($m) { Write-Host "... $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }

if (-not (Test-Path $envFile)) { throw "Postroom's settings weren't found in $Dir. Run this on the PC that runs Postroom." }
if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) { throw 'The ssh command is missing. Settings > System > Optional features > add "OpenSSH Client", then run this again.' }
$ip = (Read-Host 'Server IP address (from Hetzner)').Trim()
if ($ip -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { throw "That doesn't look like an IP address: $ip" }
$url = ((Get-Content $envFile) | Where-Object { $_ -match '^POSTROOM_PUBLIC_URL=' } | Select-Object -First 1) -replace '^POSTROOM_PUBLIC_URL="?([^"]*)"?.*$', '$1'
$name = if ($url -match '^https://([^.]+)\.') { $Matches[1] } else { 'postroom' }
Ok "Server $ip; public address stays https://$name.… (now $url)"

$key = Join-Path $env:USERPROFILE '.ssh\postroom_ed25519'
$opts = @('-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30')
function Remote([string]$cmd, [switch]$Tty) {
  $a = $opts + @('-i', $key)
  if ($Tty) { $a += '-t' }
  & ssh @a "root@$ip" $cmd
  if ($LASTEXITCODE -ne 0) { throw "The server step failed (exit $LASTEXITCODE). Send Claude the lines above." }
}

# ---- 1. log in once and set up a key, so the rest needs no password ----
$keyWorks = $false
if (Test-Path $key) {
  $__eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'   # a refused key only prints a warning here
  & ssh @opts -i $key -o BatchMode=yes "root@$ip" 'exit 0' 2>&1 | Out-Null
  $keyWorks = ($LASTEXITCODE -eq 0); $ErrorActionPreference = $__eap
}
if (-not $keyWorks) {
  Step 'Logging in to the server (type the root password; Hetzner may ask you to choose a new one)'
  & ssh @opts -t "root@$ip" 'exit 0'
  if (-not (Test-Path $key)) {
    New-Item -ItemType Directory -Force -Path (Split-Path $key) | Out-Null
    # an empty passphrase: Windows PowerShell 5 needs '""', PowerShell 7.3+ passes '' as an empty argument
    if ($PSVersionTable.PSVersion -ge [version]'7.3') { & ssh-keygen -t ed25519 -f $key -N '' -q } else { & ssh-keygen -t ed25519 -f $key -N '""' -q }
  }
  Step 'Adding this PC''s key to the server (type the root password once more)'
  Get-Content "$key.pub" | & ssh @opts "root@$ip" 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys'
  Remote 'echo key works' | Out-Null
}
Ok 'Connected with a key'

# ---- 2. settings + media ----
Step 'Copying the settings'
& scp @opts -i $key $envFile "root@${ip}:/root/postroom.env"
if ($LASTEXITCODE -ne 0) { throw 'Copying the settings failed.' }
$media = Join-Path $Dir '.data\media'
if ((Test-Path $media) -and @(Get-ChildItem $media -File).Count) {
  # everything small (pictures, thumbnails) + any file from the last 10 days (upcoming posts); old big videos stay here
  $files = @(Get-ChildItem $media -File | Where-Object { $_.Length -lt 20MB -or $_.LastWriteTime -gt (Get-Date).AddDays(-10) })
  # skip what the server already has (a second run after an interruption)
  $have = @{}
  foreach ($n in @(& ssh @opts -i $key "root@$ip" 'ls -1 /root/postroom-media /opt/postroom/shared/.data/media 2>/dev/null')) { if ($n) { $have[$n.Trim()] = $true } }
  $files = @($files | Where-Object { -not $have.ContainsKey($_.Name) })
  if ($files.Count) {
    $mb = [math]::Round((($files | Measure-Object Length -Sum).Sum) / 1MB)
    Step "Copying $($files.Count) media files ($mb MB; on home internet this can take a while)"
    # the list lives in the Postroom folder: %TEMP% can be a short 8.3 path PowerShell can't handle
    $list = Join-Path $Dir 'media-list.txt'
    [IO.File]::WriteAllText($list, ((@($files | ForEach-Object Name)) -join "`n") + "`n")  # Unix line ends: tar reads them as names
    $line = "tar -cf - -C `"$media`" -T `"$list`" | ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -i `"$key`" root@$ip `"mkdir -p /root/postroom-media && tar -xf - -C /root/postroom-media`""
    cmd /c $line
    if ($LASTEXITCODE -ne 0) { throw 'Copying the media failed. Run this again (files already copied are kept).' }
    try { [IO.File]::Delete($list) } catch { }
  }
  Ok 'Media copied'
}

# ---- 3. install on the server (Postroom keeps running here meanwhile) ----
Step 'Installing Postroom on the server (about 5 minutes)'
Remote "curl -fsSL $Raw/host-vps.sh -o /root/host-vps.sh && bash /root/host-vps.sh install"
Ok 'Installed on the server'

# ---- 4. switch over between posts ----
$busyFile = Join-Path $Dir '.data\busy.json'
for ($i = 0; $i -lt 60; $i++) {
  $busy = $null
  try { $busy = Get-Content $busyFile -Raw | ConvertFrom-Json } catch { }
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if (-not ($busy -and $busy.until -gt $now -and $busy.written -gt ($now - 600000))) { break }
  if ($i -eq 0) { Warn "Waiting: $($busy.why). Switching right after." }
  Start-Sleep -Seconds 30
}
Step 'Switching Postroom off on this PC'
foreach ($t in 'Postroom updater', 'Postroom server', 'Postroom tunnel') {
  if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
    Disable-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue | Out-Null
  }
}
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1|ngrok(\.exe)?"? http|run-tunnel\.ps1' } |
  ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
$ts = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $ts) { $ts = @("$env:ProgramFiles\Tailscale\tailscale.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
if ($ts) {
  # free the name for the server: this PC becomes "<name>-pc" on Tailscale
  $renamed = $false
  try { & $ts funnel reset | Out-Null; & $ts set --hostname="$name-pc" | Out-Null; $renamed = ($LASTEXITCODE -eq 0) } catch { }
  if (-not $renamed) { Warn "Couldn't rename this PC on Tailscale; the server step will show how to do it in the browser." }
}
Ok 'Postroom is off on this PC'

Step 'Starting Postroom on the server'
try {
  Remote "bash /root/host-vps.sh start $name" -Tty
} catch {
  Warn 'The server did not come up. Switching this PC back on so nothing is missed.'
  if ($ts) { try { & $ts set --hostname="$name" | Out-Null; & $ts funnel --bg 3000 | Out-Null } catch { } }
  foreach ($t in 'Postroom server', 'Postroom updater') { Enable-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue | Out-Null }
  Start-ScheduledTask -TaskName 'Postroom server' -ErrorAction SilentlyContinue
  throw
}
Write-Host ''
Ok "Done. Postroom now runs on the server ($ip). This PC can sleep or switch off."
Write-Host 'The phone app, Claude and the Meta/Google settings keep working: the address is the same.' -ForegroundColor White
Write-Host 'Tell Claude it finished.' -ForegroundColor Green
