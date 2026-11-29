# Postroom auto-update + keep-alive (every 15 minutes in the background, no window): starts Postroom if it isn't running,
# and if there's a newer version on GitHub, installs it.
# Skips the 8:30 pm posting window so an update never restarts Postroom while posts go out.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Branch = 'claude/funny-newton-oa89cj'
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
$log = Join-Path $Dir 'logs\update.log'
$verFile = Join-Path $Dir '.version'
function Log($m) { "$(Get-Date -Format s) $m" | Add-Content $log }

try {
  # keep-alive: if Postroom isn't running (a crash, a failed update, a stopped task), start it again
  $running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' }
  if (-not $running) { Log 'Postroom was not running; starting it'; Start-ScheduledTask -TaskName 'Postroom server' }

  $ist = [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'India Standard Time')
  $mins = $ist.Hour * 60 + $ist.Minute
  if (($mins -ge (20 * 60 + 10) -and $mins -le (20 * 60 + 50)) -or ($mins -ge (12 * 60 + 40) -and $mins -le (13 * 60 + 20))) { Log 'posting window, skipping'; return }

  $latest = (Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/vedwhodesigns/Book-portfolio/commits/$Branch" -Headers @{ 'User-Agent' = 'postroom-updater' }).sha
  if (-not $latest) { Log 'no version from GitHub'; return }
  $current = if (Test-Path $verFile) { (Get-Content $verFile -Raw).Trim() } else { '' }
  if ($current -eq $latest) { return }

  Log "updating $current -> $latest"
  $env:POSTROOM_AUTO = '1'   # the installer must never wait for typing when run from here
  $script = Invoke-RestMethod -UseBasicParsing "https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/$latest/postroom/scripts/host-pc.ps1"
  $out = & ([ScriptBlock]::Create($script)) *>&1 | Out-String
  Add-Content $log $out
  if ($out -match 'Postroom is live') { Set-Content $verFile $latest; Log 'updated OK' }
  else { Log 'update finished but Postroom did not answer yet; will retry' }
} catch {
  Log "update failed: $($_.Exception.Message)"
} finally {
  $running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' }
  if (-not $running) { Log 'Postroom not running after the update check; starting it'; Start-ScheduledTask -TaskName 'Postroom server' -ErrorAction SilentlyContinue }
}
