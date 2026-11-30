# Postroom: show what's going on, then restart it cleanly (exactly one copy). Run in PowerShell as administrator:
#   irm https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/<commit>/postroom/scripts/fix-pc.ps1 | iex
$ProgressPreference = 'SilentlyContinue'
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
function H($m) { Write-Host "`n== $m" -ForegroundColor Cyan }

H 'Tasks'
foreach ($n in 'Postroom server', 'Postroom updater', 'Postroom tunnel') {
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  if (-not $t) { Write-Host "$n : (none)"; continue }
  $i = Get-ScheduledTaskInfo -TaskName $n
  Write-Host ("{0} : state={1} logon={2} last={3} result={4} run={5}" -f $n, $t.State, $t.Principal.LogonType, $i.LastRunTime, $i.LastTaskResult, ($t.Actions[0].Execute + ' ' + $t.Actions[0].Arguments).Substring(0, [Math]::Min(70, ($t.Actions[0].Execute + ' ' + $t.Actions[0].Arguments).Length)))
}
H 'Postroom processes'
$procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'serve\.mjs|run-server\.ps1|update\.ps1' }
$procs | ForEach-Object { Write-Host ("pid {0} session {1} started {2}: {3}" -f $_.ProcessId, $_.SessionId, $_.CreationDate, ($_.CommandLine -replace '.*\\', '').Substring(0, [Math]::Min(60, ($_.CommandLine -replace '.*\\', '').Length))) }
H 'Port 3000'
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "listening: pid $($_.OwningProcess)" }
H 'server.log (last 25 lines)'
Get-Content (Join-Path $Dir 'logs\server.log') -Tail 25 -ErrorAction SilentlyContinue
H 'update.log (last 8 lines)'
Get-Content (Join-Path $Dir 'logs\update.log') -Tail 8 -ErrorAction SilentlyContinue

H 'Restarting cleanly'
foreach ($n in 'Postroom server') { Stop-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate | Out-Null }
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName 'Postroom server'
$up = $false
for ($i = 0; $i -lt 40 -and -not $up; $i++) {
  Start-Sleep -Seconds 2
  try { $up = (Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/health' -TimeoutSec 5).StatusCode -eq 200 } catch { }
}
$count = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs' }).Count
if ($up) { Write-Host "`nOK  Postroom is running ($count copy)" -ForegroundColor Green } else { Write-Host "`n!!  Not answering yet. Send Claude a screenshot of this whole window." -ForegroundColor Yellow; Get-Content (Join-Path $Dir 'logs\server.log') -Tail 10 -ErrorAction SilentlyContinue }
Write-Host 'Send Claude a screenshot of this window (scroll up if needed).' -ForegroundColor White
