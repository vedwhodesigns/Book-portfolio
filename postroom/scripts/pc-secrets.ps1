# Fix the two settings Vercel can't hand over (it hides "sensitive" values): the database link and the ngrok token.
# Run in PowerShell:  irm https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/<commit>/postroom/scripts/pc-secrets.ps1 | iex
$ErrorActionPreference = 'Stop'
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
$envFile = Join-Path $Dir '.env.production'
if (-not (Test-Path $envFile)) { throw 'Run the Postroom installer first.' }
function Secret($prompt) {
  $s = Read-Host $prompt -AsSecureString
  return [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)).Trim()
}

# 1. database link (Supabase > Connect > Transaction pooler), with the real password in place of [YOUR-PASSWORD]
$url = Secret 'Paste the Supabase connection string, with your password filled in (hidden)'
$url = $url.Trim('"', "'", ' ')
if ($url -notmatch '^postgres(ql)?://[^:]+:[^@]+@[^/]+/') { throw 'That does not look like a postgresql://user:password@host:6543/postgres link. Run this again.' }
if ($url -match '\[YOUR-PASSWORD\]') { throw 'Replace [YOUR-PASSWORD] with your database password, then run this again.' }
$keep = Get-Content $envFile | Where-Object { $_ -notmatch '^(DB_HOST|DB_PORT|DB_NAME|DB_USER|DB_PASSWORD|DB_SSL|DATABASE_URL)=' }
$keep + "DATABASE_URL=`"$url`"" | Set-Content -Encoding UTF8 $envFile
Remove-Variable url
Write-Host 'OK  Database link saved' -ForegroundColor Green

# 2. ngrok token (only the code; the words "ngrok config add-authtoken" are removed if pasted too)
$tok = Secret 'Paste the ngrok authtoken (hidden)'
$tok = ($tok -replace '^.*add-authtoken\s+', '').Trim()
$ngrok = (Get-Command ngrok -ErrorAction SilentlyContinue).Source
if (-not $ngrok) { $ngrok = Join-Path $Dir 'bin\ngrok.exe' }
& $ngrok config add-authtoken $tok | Out-Null
Remove-Variable tok
if ($LASTEXITCODE -ne 0) { throw 'ngrok did not accept the token. Copy it again from https://dashboard.ngrok.com/get-started/your-authtoken (eye icon, only the code).' }
Write-Host 'OK  ngrok token saved' -ForegroundColor Green

# 3. restart and check
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|ngrok(\.exe)?"? http|run-(server|tunnel)\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
Start-ScheduledTask -TaskName 'Postroom server'
Start-ScheduledTask -TaskName 'Postroom tunnel'
$domain = ((Get-Content $envFile -Raw) -replace '(?s).*POSTROOM_PUBLIC_URL="?https://([^"\r\n]+).*', '$1')
Write-Host "... Waiting for https://$domain" -ForegroundColor Cyan
$up = $false
for ($i = 0; $i -lt 30 -and -not $up; $i++) {
  Start-Sleep -Seconds 3
  try { $r = Invoke-WebRequest -UseBasicParsing "https://$domain/api/health" -Headers @{ 'ngrok-skip-browser-warning' = '1' } -TimeoutSec 10; $up = $r.StatusCode -eq 200 } catch { }
}
Start-Sleep -Seconds 8
$log = Get-Content (Join-Path $Dir 'logs\server.log') -Tail 6 -ErrorAction SilentlyContinue
if ($up -and -not ($log -match 'tick failed')) { Write-Host "OK  Postroom is live at https://$domain" -ForegroundColor Green }
else { Write-Host '!!  Not right yet. Send Claude a screenshot of this:' -ForegroundColor Yellow; $log; Get-Content (Join-Path $Dir 'logs\ngrok.log') -Tail 4 -ErrorAction SilentlyContinue }
