# Postroom on this PC: downloads Postroom, builds it, puts it on the internet with ngrok and starts it with Windows.
# Run in PowerShell (not as admin):
#   irm https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/claude/funny-newton-oa89cj/postroom/scripts/host-pc.ps1 | iex
# Run it again any time to update Postroom; your settings (.env.production) and files (.data) are kept.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # Windows PowerShell downloads are many times faster without the progress box
$Branch = 'claude/funny-newton-oa89cj'
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
$Logs = Join-Path $Dir 'logs'
function Ok($m) { Write-Host "OK  $m" -ForegroundColor Green }
function Step($m) { Write-Host "... $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }

# ---- 1. tools ----
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is missing. Install it (winget install OpenJS.NodeJS.LTS), open a new PowerShell and run this again.' }
$nodeMajor = [int]((node -v).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 22) { throw "Node.js 22 or newer is needed (you have $(node -v)). Run: winget upgrade OpenJS.NodeJS.LTS" }
$UseTailscale = (Test-Path (Join-Path $Dir '.env.production')) -and ((Get-Content (Join-Path $Dir '.env.production') -Raw) -match '(?m)^POSTROOM_TUNNEL="?tailscale')
# ngrok: use one that's already installed, else download it into the Postroom folder (no winget/PATH needed)
$Ngrok = 'ngrok'
if (-not $UseTailscale) {
$Ngrok = $null
$found = Get-Command ngrok -ErrorAction SilentlyContinue
if ($found) { $Ngrok = $found.Source }
if (-not $Ngrok) {
  $Ngrok = @("$env:LOCALAPPDATA\Microsoft\WinGet\Links\ngrok.exe", (Join-Path $Dir 'bin\ngrok.exe')) + @(Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\ngrok.ngrok*\ngrok.exe" -ErrorAction SilentlyContinue | ForEach-Object FullName) |
    Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $Ngrok) {
  Step 'Downloading ngrok'
  New-Item -ItemType Directory -Force -Path (Join-Path $Dir 'bin') | Out-Null
  $nz = Join-Path $Dir 'bin\ngrok.zip'
  Invoke-WebRequest -UseBasicParsing 'https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip' -OutFile $nz
  Expand-Archive -Path $nz -DestinationPath (Join-Path $Dir 'bin') -Force
  Remove-Item -LiteralPath $nz -Force -ErrorAction SilentlyContinue
  $Ngrok = Join-Path $Dir 'bin\ngrok.exe'
  if (-not (Test-Path $Ngrok)) { throw "Couldn't download ngrok. Check the internet connection and run this again." }
}
}
Ok "Node $(node -v), ngrok, yt-dlp: $([bool](Get-Command yt-dlp -ErrorAction SilentlyContinue)), ffmpeg: $([bool](Get-Command ffmpeg -ErrorAction SilentlyContinue))"

# ---- 2. download + build Postroom (stop a running copy first) ----
# Whatever happens from here on (a failed download or build included), Postroom is started again at the end: an update
# must never leave it switched off.
$__serverWasStopped = $true
try {
foreach ($n in 'Postroom server', 'Postroom tunnel') { Stop-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|ngrok(\.exe)?"? http|run-(server|tunnel)\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
Step 'Downloading Postroom'
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$tmp = Join-Path $Dir ('.download-' + [guid]::NewGuid().ToString('N'))   # not %TEMP%: it can be a short 8.3 path that PowerShell can't delete
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$zip = Join-Path $tmp 'src.zip'
# download one exact version and remember it, so the auto-updater doesn't install the same version again
$__sha = $null
try { $__sha = (Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/vedwhodesigns/Book-portfolio/commits/$Branch" -Headers @{ 'User-Agent' = 'postroom-installer' }).sha } catch { }
$__ref = if ($__sha) { $__sha } else { "refs/heads/$Branch" }
Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/vedwhodesigns/Book-portfolio/zip/$__ref" -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $tmp -Force
$src = Get-ChildItem $tmp -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'postroom\package.json') } | Select-Object -First 1
if (-not $src) { throw 'Download looked wrong (no postroom folder).' }
New-Item -ItemType Directory -Force -Path $Dir, $Logs | Out-Null
Get-ChildItem (Join-Path $src.FullName 'postroom') -Force | Where-Object { $_.Name -notin @('.env.production', '.data', 'logs', 'node_modules', 'bin') } | ForEach-Object {
  Copy-Item $_.FullName -Destination $Dir -Recurse -Force
}
Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
Set-Location $Dir
Step 'Installing packages (a few minutes the first time)'
# npm and the build print normal progress on the error stream; Windows PowerShell must judge them by exit code only
$__eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
$npmOut = & npm install --no-audit --no-fund --loglevel=error 2>&1 | Out-String
$npmOk = $LASTEXITCODE -eq 0
$buildOut = & node build.mjs 2>&1 | Out-String
$buildOk = $LASTEXITCODE -eq 0
$ErrorActionPreference = $__eap
if (-not $npmOk) { Write-Host $npmOut; throw 'npm install failed. Run it again; if it keeps failing, send Claude the lines above.' }
if (-not $buildOk) { Write-Host $buildOut; throw 'The app build failed. Send Claude the lines above.' }
Ok "Postroom is in $Dir"

# ---- 3. settings: the secrets come straight from your Vercel project (they never pass through chat) ----
$envFile = Join-Path $Dir '.env.production'
if (-not (Test-Path $envFile) -and $env:POSTROOM_AUTO) { throw 'Settings file missing; run the installer by hand once.' }
if (-not (Test-Path $envFile)) {
  Step 'Copying your settings from Vercel (a browser window opens to sign in to Vercel)'
  npx --yes vercel@latest login
  npx --yes vercel@latest link --yes --project vwd-postroom
  npx --yes vercel@latest env pull .env.production --environment=production --yes
  if (-not (Test-Path $envFile)) { throw "Couldn't copy the settings from Vercel. Ask Claude for help." }
}
# Only the database login has to be here: the app password, keys and secrets are saved in the database itself.
$envText = Get-Content $envFile -Raw
function HasVal($name) { return $envText -match "(?m)^$name=`"?[^`"\r\n]+" }
if (-not ((HasVal 'DB_HOST') -and (HasVal 'DB_USER') -and (HasVal 'DB_PASSWORD')) -and -not (HasVal 'DATABASE_URL')) {
  $gone = @('DB_HOST', 'DB_USER', 'DB_PASSWORD') | Where-Object { -not (HasVal $_) }
  Warn "The database login came through empty: $($gone -join ', ')"
  Warn 'Tell Claude, and it will walk you through setting a new database password in Supabase.'
  return
}
Ok 'Settings copied'

# ---- 4. the public address (ngrok) ----
$cfg = Get-Content $envFile -Raw
$domain = $null
if ($cfg -match '(?m)^POSTROOM_PUBLIC_URL="?https://([^"\r\n]+)') { $domain = $Matches[1] }
if (-not $domain -and $env:POSTROOM_AUTO) { throw 'No public address saved; run the installer by hand once.' }
if (-not $domain) {
  Write-Host ''
  Write-Host 'ngrok gives Postroom a permanent address. In your browser:' -ForegroundColor White
  Write-Host '  1. Sign up / log in at https://dashboard.ngrok.com' -ForegroundColor White
  Write-Host '  2. Copy your authtoken from https://dashboard.ngrok.com/get-started/your-authtoken' -ForegroundColor White
  Write-Host '  3. Open https://dashboard.ngrok.com/domains and copy your free domain (like something.ngrok-free.app)' -ForegroundColor White
  $tokSecure = Read-Host 'Paste the ngrok authtoken (hidden)' -AsSecureString
  $tok = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokSecure))
  & $Ngrok config add-authtoken $tok | Out-Null
  Remove-Variable tok
  $domain = (Read-Host 'Paste the ngrok domain').Trim() -replace '^https?://', '' -replace '/.*$', ''
  Add-Content $envFile "`nPOSTROOM_PUBLIC_URL=`"https://$domain`"`nPOSTROOM_STORAGE=`"local`"`nPORT=`"3000`"`n"
}
Ok "Address: https://$domain"

# ---- 5. run in the background and start with Windows ----
$runServer = Join-Path $Dir 'run-server.ps1'
$runTunnel = Join-Path $Dir 'run-tunnel.ps1'
@"
# only one copy of Postroom may run: a second start (task restart, update, login) just exits
`$m = New-Object System.Threading.Mutex(`$false, 'Global\PostroomServer')
try { if (-not `$m.WaitOne(0)) { exit } } catch [System.Threading.AbandonedMutexException] { }
Set-Location '$Dir'
while (`$true) {
  # keep the log from growing forever: over 20 MB it's moved aside (one old copy kept)
  if ((Test-Path '$Logs\server.log') -and (Get-Item '$Logs\server.log').Length -gt 20MB) { Move-Item '$Logs\server.log' '$Logs\server.log.1' -Force }
  & node --env-file=.env.production scripts/serve.mjs *>> '$Logs\server.log'
  Start-Sleep -Seconds 5
}
"@ | Set-Content -Encoding UTF8 $runServer
@"
while (`$true) {
  & '$Ngrok' http --url=https://$domain 3000 --log=stdout *>> '$Logs\ngrok.log'
  Start-Sleep -Seconds 5
}
"@ | Set-Content -Encoding UTF8 $runTunnel
$tasks = @(@{ Name = 'Postroom server'; File = $runServer })
if (-not $UseTailscale) { $tasks += @{ Name = 'Postroom tunnel'; File = $runTunnel } }   # Tailscale Funnel runs inside Tailscale's own service
foreach ($t in $tasks) {
  # Already set up by harden-pc.ps1 to start with Windows (no login needed): keep that set-up as it is.
  $prev = Get-ScheduledTask -TaskName $t.Name -ErrorAction SilentlyContinue
  if ($prev -and $prev.Principal.LogonType -eq 'S4U') { continue }
  Stop-ScheduledTask -TaskName $t.Name -ErrorAction SilentlyContinue
  # conhost --headless: no window at all (Windows Terminal ignores -WindowStyle Hidden, and closing its window would stop Postroom)
  $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$($t.File)`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
  Register-ScheduledTask -TaskName $t.Name -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
}
# auto-update + keep-alive every 15 minutes (installs new versions by itself, skips the posting windows, and starts
# Postroom again if it isn't running). Not re-registered from inside an update: replacing a running task stops it.
$upd = Join-Path $Dir 'scripts\update.ps1'
$__prevUpd = Get-ScheduledTask -TaskName 'Postroom updater' -ErrorAction SilentlyContinue
if (-not $env:POSTROOM_AUTO -and -not ($__prevUpd -and $__prevUpd.Principal.LogonType -eq 'S4U')) {
$uAction = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$upd`""
$uTriggers = @((New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(15) -RepetitionInterval (New-TimeSpan -Minutes 15)), (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME))
$uSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -StartWhenAvailable -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Postroom updater' -Action $uAction -Trigger $uTriggers -Settings $uSettings -Force | Out-Null
Ok 'Automatic updates + keep-alive on (every 15 minutes; updates never during the 1 pm / 8:30 pm posting windows)'
}
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|ngrok(\.exe)?"? http|run-(server|tunnel)\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
Start-ScheduledTask -TaskName 'Postroom server'
$__serverWasStopped = $false
if (-not $UseTailscale) { Start-ScheduledTask -TaskName 'Postroom tunnel' }
} finally {
  if ($__serverWasStopped -and (Get-ScheduledTask -TaskName 'Postroom server' -ErrorAction SilentlyContinue)) {
    Write-Host '!!  Something above failed; starting the version already on this PC again so Postroom stays up.' -ForegroundColor Yellow
    Start-ScheduledTask -TaskName 'Postroom server' -ErrorAction SilentlyContinue
    if (Get-ScheduledTask -TaskName 'Postroom tunnel' -ErrorAction SilentlyContinue) { Start-ScheduledTask -TaskName 'Postroom tunnel' -ErrorAction SilentlyContinue }
  }
}
Ok 'Postroom and the tunnel run in the background (no window) and start by themselves when you log in to Windows'

# keep the PC awake on power (the screen can still turn off)
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
Ok 'Sleep turned off while plugged in (the screen can still switch off)'

# ---- 6. point the Postroom command on this PC at the new address ----
$conf = Join-Path $env:USERPROFILE '.postroom.json'
$c = if (Test-Path $conf) { Get-Content $conf -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
$c | Add-Member -NotePropertyName url -NotePropertyValue "https://$domain" -Force
$c | ConvertTo-Json | Set-Content -Encoding UTF8 $conf
New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE 'postroom') | Out-Null
Copy-Item (Join-Path $Dir 'public\postroom.mjs') (Join-Path $env:USERPROFILE 'postroom\postroom.mjs') -Force

# ---- 7. check ----
Step 'Waiting for Postroom to answer'
$up = $false
for ($i = 0; $i -lt 30 -and -not $up; $i++) {
  Start-Sleep -Seconds 2
  try { $r = Invoke-WebRequest -UseBasicParsing "https://$domain/manifest.webmanifest" -Headers @{ 'ngrok-skip-browser-warning' = '1' } -TimeoutSec 10; $up = $r.StatusCode -eq 200 } catch { }
}
# the version is recorded once Postroom answers here on the PC (the public link can lag behind)
if (-not $up) { try { $up = (Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/health' -TimeoutSec 10).StatusCode -eq 200; if ($up) { Warn 'Postroom runs on this PC; the public address is still coming up' } } catch { } }
if ($up -and $__sha) { Set-Content (Join-Path $Dir '.version') $__sha }
if ($up) { Ok "Postroom is live at https://$domain" } else { Warn "Not answering yet. Check $Logs\server.log and $Logs\ngrok.log" }
Write-Host ''
Write-Host 'You can close this window: Postroom keeps running in the background.' -ForegroundColor Green
Write-Host 'Last steps:' -ForegroundColor White
Write-Host "  1. Phone: open https://$domain , sign in, then browser menu > Add to Home screen, and turn notifications on in Alerts." -ForegroundColor White
Write-Host '  2. Tell Claude "Postroom is on the PC at <your ngrok address>" so it switches the database scheduler and the Meta webhook over.' -ForegroundColor White
Write-Host '  3. Claude connector: in claude.ai > Settings > Connectors, edit Postroom and use the new MCP address shown in Postroom > Settings.' -ForegroundColor White
