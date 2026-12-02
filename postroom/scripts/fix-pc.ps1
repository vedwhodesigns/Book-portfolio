# Postroom: show what's going on, then restart it cleanly (exactly one copy). Run in PowerShell as administrator:
#   irm https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/<commit>/postroom/scripts/fix-pc.ps1 | iex
$ProgressPreference = 'SilentlyContinue'
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
function Section($m) { Write-Host "`n== $m" -ForegroundColor Cyan }

Section 'Tasks'
foreach ($n in 'Postroom server', 'Postroom updater', 'Postroom tunnel') {
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  if (-not $t) { Write-Host "$n : (none)"; continue }
  $i = Get-ScheduledTaskInfo -TaskName $n
  Write-Host ("{0} : state={1} logon={2} last={3} result={4} run={5}" -f $n, $t.State, $t.Principal.LogonType, $i.LastRunTime, $i.LastTaskResult, ($t.Actions[0].Execute + ' ' + $t.Actions[0].Arguments).Substring(0, [Math]::Min(70, ($t.Actions[0].Execute + ' ' + $t.Actions[0].Arguments).Length)))
}
Section 'Postroom processes'
$procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'serve\.mjs|run-server\.ps1|update\.ps1' }
$procs | ForEach-Object { Write-Host ("pid {0} session {1} started {2}: {3}" -f $_.ProcessId, $_.SessionId, $_.CreationDate, ($_.CommandLine -replace '.*\\', '').Substring(0, [Math]::Min(60, ($_.CommandLine -replace '.*\\', '').Length))) }
Section 'Port 3000'
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "listening: pid $($_.OwningProcess)" }
Section 'server.log (last 25 lines)'
Get-Content (Join-Path $Dir 'logs\server.log') -Tail 25 -ErrorAction SilentlyContinue
Section 'update.log (last 8 lines)'
Get-Content (Join-Path $Dir 'logs\update.log') -Tail 8 -ErrorAction SilentlyContinue

Section 'Resetting Postroom to the known-good set-up and installing the latest version'
# remove the start-with-Windows experiment and anything half-set-up, stop every copy, then run the normal installer,
# which registers the tasks fresh, starts exactly one copy and records the version (so the updater leaves it alone)
# get the latest installer FIRST: if GitHub can't be reached, stop here and leave the running set-up alone
$sha = $null; $installer = $null
try {
  $sha = (Invoke-RestMethod -UseBasicParsing 'https://api.github.com/repos/vedwhodesigns/Book-portfolio/commits/claude/funny-newton-oa89cj' -Headers @{ 'User-Agent' = 'postroom-fix' }).sha
  $installer = Invoke-RestMethod -UseBasicParsing "https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/$sha/postroom/scripts/host-pc.ps1"
} catch { }
if (-not $sha -or -not $installer -or $installer -notmatch 'Postroom') {
  Write-Host '!!  Could not download the installer (no internet, or GitHub is busy). Nothing was changed. Try again in a few minutes.' -ForegroundColor Yellow
  return
}
foreach ($n in 'Postroom server', 'Postroom updater') {
  Stop-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $n -Confirm:$false -ErrorAction SilentlyContinue
}
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1|update\.ps1' -and $_.ProcessId -ne $PID } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
Remove-Item Env:POSTROOM_AUTO -ErrorAction SilentlyContinue
& ([ScriptBlock]::Create($installer))

Section 'Check'
$count = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs' }).Count
$up = $false
try { $up = (Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/health' -TimeoutSec 10).StatusCode -eq 200 } catch { }
if ($up -and $count -eq 1) { Write-Host "OK  Postroom is running (exactly one copy)" -ForegroundColor Green }
else { Write-Host "!!  answering=$up copies=$count. Send Claude a screenshot of this whole window." -ForegroundColor Yellow; Get-Content (Join-Path $Dir 'logs\server.log') -Tail 10 -ErrorAction SilentlyContinue }
Write-Host 'Send Claude a screenshot of this window (scroll up to include the Tasks / log sections).' -ForegroundColor White
