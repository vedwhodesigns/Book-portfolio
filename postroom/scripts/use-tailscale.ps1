# Switch Postroom's public address from ngrok to Tailscale Funnel: free, permanent, no warning page (so the phone app
# installs and phone alerts work). Funnel runs inside Tailscale's own Windows service, so it also survives restarts.
# Run in PowerShell:  irm https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/<commit>/postroom/scripts/use-tailscale.ps1 | iex
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
$envFile = Join-Path $Dir '.env.production'
function Ok($m) { Write-Host "OK  $m" -ForegroundColor Green }
function Step($m) { Write-Host "... $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }
if (-not (Test-Path $envFile)) { throw 'Run the Postroom installer first.' }

# 1. find Tailscale and make sure this PC is signed in
$ts = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $ts) { $ts = @("$env:ProgramFiles\Tailscale\tailscale.exe", "${env:ProgramFiles(x86)}\Tailscale\tailscale.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
if (-not $ts) { throw 'Tailscale not found. Install it from https://tailscale.com/download/windows, sign in, then run this again.' }
$st = & $ts status --json | ConvertFrom-Json
if ($st.BackendState -ne 'Running') {
  Step 'Signing this PC in to Tailscale (a browser window opens)'
  & $ts up
  $st = & $ts status --json | ConvertFrom-Json
  if ($st.BackendState -ne 'Running') { throw 'Tailscale is not signed in yet. Open the Tailscale app, sign in, then run this again.' }
}
$host_ = ($st.Self.DNSName).TrimEnd('.')
if (-not $host_) { throw 'Tailscale did not report a name for this PC. Turn on MagicDNS at https://login.tailscale.com/admin/dns and run this again.' }
Ok "Tailscale name: $host_"

# 2. Funnel: public https on port 443 → Postroom on port 3000 (kept by Tailscale across restarts)
Step 'Turning on Funnel (if Tailscale prints a link, open it, click Enable, then come back)'
& $ts funnel --bg 3000
if ($LASTEXITCODE -ne 0) { throw 'Funnel did not start. If it printed a link, open it, allow Funnel (and HTTPS certificates), then run this again.' }
Ok "Funnel on: https://$host_ → this PC"

# 3. Postroom uses the new address; ngrok is no longer needed
$lines = Get-Content $envFile | Where-Object { $_ -notmatch '^(POSTROOM_PUBLIC_URL|POSTROOM_TUNNEL)=' }
$lines + "POSTROOM_PUBLIC_URL=`"https://$host_`"" + 'POSTROOM_TUNNEL="tailscale"' | Set-Content -Encoding UTF8 $envFile
Stop-ScheduledTask -TaskName 'Postroom tunnel' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName 'Postroom tunnel' -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'ngrok(\.exe)?"? http|run-tunnel\.ps1|scripts[\\/]serve\.mjs|run-server\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
Start-ScheduledTask -TaskName 'Postroom server'
$conf = Join-Path $env:USERPROFILE '.postroom.json'
if (Test-Path $conf) { $c = Get-Content $conf -Raw | ConvertFrom-Json; $c | Add-Member -NotePropertyName url -NotePropertyValue "https://$host_" -Force; $c | ConvertTo-Json | Set-Content -Encoding UTF8 $conf }

# 4. check
Step 'Waiting for Postroom at the new address'
$up = $false
for ($i = 0; $i -lt 40 -and -not $up; $i++) {
  Start-Sleep -Seconds 3
  try { $r = Invoke-WebRequest -UseBasicParsing "https://$host_/api/health" -TimeoutSec 10; $up = $r.StatusCode -eq 200 } catch { }
}
if ($up) { Ok "Postroom is live at https://$host_" } else { Warn "Not answering yet (new addresses can take a minute or two). Try https://$host_ in the browser shortly." }
Write-Host ''
Write-Host 'Send Claude the new address. Then add these two redirect addresses (same places as before):' -ForegroundColor White
Write-Host "  Meta  (Facebook Login for Business > Settings > Valid OAuth Redirect URIs): https://$host_/api/connect/instagram/callback" -ForegroundColor White
Write-Host "  Google (Credentials > OAuth client > Authorized redirect URIs):              https://$host_/api/connect/youtube/callback" -ForegroundColor White
Write-Host 'You can close this window.' -ForegroundColor Green
