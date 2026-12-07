# Postroom auto-update + keep-alive (every 15 minutes in the background, no window): starts Postroom if it isn't running,
# and if there's a newer version on GitHub, installs it.
# Never restarts Postroom while a post is going out or one is due within 20 minutes (Postroom writes .data\busy.json).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Branch = 'claude/funny-newton-oa89cj'
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
$log = Join-Path $Dir 'logs\update.log'
$verFile = Join-Path $Dir '.version'
function Log($m) { "$(Get-Date -Format s) $m" | Add-Content $log }
if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.1" -Force }
# only one updater at a time
$__mx = New-Object System.Threading.Mutex($false, 'Global\PostroomUpdater')
try { if (-not $__mx.WaitOne(0)) { return } } catch [System.Threading.AbandonedMutexException] { }

try {
  # keep-alive: if Postroom isn't running (a crash, a failed update, a stopped task), start it again
  $running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' }
  if (-not $running) { Log 'Postroom was not running; starting it'; Start-ScheduledTask -TaskName 'Postroom server' }

  $ist = [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'India Standard Time')
  $mins = $ist.Hour * 60 + $ist.Minute
  # Postroom says when it's busy (a post going out, or one due within 20 minutes); an old version without that file
  # falls back to the usual posting windows
  $busyFile = Join-Path $Dir '.data\busy.json'
  if (Test-Path $busyFile) {
    try { $busy = Get-Content $busyFile -Raw | ConvertFrom-Json } catch { $busy = $null }
    $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($busy -and $busy.until -gt $nowMs -and $busy.written -gt ($nowMs - 10 * 60 * 1000)) { Log "posting in progress or due soon ($($busy.why)); skipping"; return }
  } elseif (($mins -ge (20 * 60 + 10) -and $mins -le (20 * 60 + 50)) -or ($mins -ge (12 * 60 + 40) -and $mins -le (13 * 60 + 20))) { Log 'posting window, skipping'; return }

  $latest = (Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/vedwhodesigns/Book-portfolio/commits/$Branch" -Headers @{ 'User-Agent' = 'postroom-updater' }).sha
  if (-not $latest) { Log 'no version from GitHub'; return }
  $current = if (Test-Path $verFile) { (Get-Content $verFile -Raw).Trim() } else { '' }
  if ($current -eq $latest) { return }

  Log "updating $current -> $latest"
  $tmp = Join-Path $Dir ('.download-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'src.zip'
    Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/vedwhodesigns/Book-portfolio/zip/$latest" -OutFile $zip
    Expand-Archive -Path $zip -DestinationPath $tmp -Force
    $src = Get-ChildItem $tmp -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'postroom\package.json') } | Select-Object -First 1
    if (-not $src) { throw 'download looked wrong' }
    $new = Join-Path $src.FullName 'postroom'
    $hashOf = { param($f) if (Test-Path $f) { (Get-FileHash $f).Hash } else { '' } }
    # Only package.json decides: the repository has no package-lock.json while this PC has one (npm makes it), and
    # comparing that used to send every update down the slow full reinstall.
    $samePackages = (& $hashOf (Join-Path $new 'package.json')) -eq (& $hashOf (Join-Path $Dir 'package.json'))
    $newLock = Join-Path $new 'package-lock.json'
    if ($samePackages -and (Test-Path $newLock)) { $samePackages = (& $hashOf $newLock) -eq (& $hashOf (Join-Path $Dir 'package-lock.json')) }
    if ($samePackages) {
      # Quick update (the usual case): build the new version next to the running one, then swap and restart only the
      # server. Postroom is down for about 10 seconds instead of minutes. If the build fails, nothing changes.
      Push-Location $new
      # The build prints its normal summary on the error stream; under 'Stop' Windows PowerShell treats that as a
      # failure, so judge the build by its exit code only.
      $prevEap = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      $buildOut = & node build.mjs 2>&1 | Out-String
      $built = $LASTEXITCODE -eq 0
      $ErrorActionPreference = $prevEap
      Pop-Location
      if (-not $built) { Add-Content $log $buildOut; throw 'build failed; the running version was kept' }
      # Stop first, then swap the files, then start: the running copy never sees half-old, half-new files. The old
      # files are kept aside and put back if copying fails, so a broken copy can't leave Postroom unable to start.
      Stop-ScheduledTask -TaskName 'Postroom server' -ErrorAction SilentlyContinue
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
      Start-Sleep -Seconds 1
      $items = Get-ChildItem $new -Force | Where-Object { $_.Name -notin @('.env.production', '.data', 'logs', 'node_modules', 'bin') }
      $bak = Join-Path $tmp 'previous'
      New-Item -ItemType Directory -Force -Path $bak | Out-Null
      foreach ($it in $items) { $cur = Join-Path $Dir $it.Name; if (Test-Path $cur) { Copy-Item $cur -Destination $bak -Recurse -Force } }
      try {
        foreach ($it in $items) { Copy-Item $it.FullName -Destination $Dir -Recurse -Force }
        # The new version is in place: record it now, so a slow restart can never make the next run install (and
        # restart) the same version again.
        Set-Content $verFile $latest
      } catch {
        Log "copy failed, putting the previous version back: $($_.Exception.Message)"
        Get-ChildItem $bak -Force | ForEach-Object { Copy-Item $_.FullName -Destination $Dir -Recurse -Force -ErrorAction SilentlyContinue }
        Start-ScheduledTask -TaskName 'Postroom server'
        throw
      }
      # restart through the task (not by killing node and hoping): exactly one copy comes back
      Start-ScheduledTask -TaskName 'Postroom server'
      $up = $false
      for ($i = 0; $i -lt 45 -and -not $up; $i++) {
        Start-Sleep -Seconds 2
        try { $up = (Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/health' -TimeoutSec 5).StatusCode -eq 200 } catch { }
      }
      Log ($(if ($up) { 'updated OK (quick restart)' } else { 'updated; Postroom not answering yet (the keep-alive will check again)' }))
      try { Copy-Item (Join-Path $Dir 'public\postroom.mjs') (Join-Path $env:USERPROFILE 'postroom\postroom.mjs') -Force } catch { }
    } else {
      # new packages: the full installer (Postroom is down for a few minutes while they install)
      $env:POSTROOM_AUTO = '1'   # the installer must never wait for typing when run from here
      $script = Invoke-RestMethod -UseBasicParsing "https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/$latest/postroom/scripts/host-pc.ps1"
      $out = & ([ScriptBlock]::Create($script)) *>&1 | Out-String
      Add-Content $log $out
      # Record the version once Postroom answers on this PC (the public link may take longer to come back; that is
      # not a reason to install the same version again in 15 minutes).
      $localUp = $false
      for ($i = 0; $i -lt 30 -and -not $localUp; $i++) { try { $localUp = (Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/health' -TimeoutSec 5).StatusCode -eq 200 } catch { Start-Sleep -Seconds 2 } }
      if ($out -match 'Postroom is live' -or $localUp) { Set-Content $verFile $latest; Log 'updated OK (full install)' }
      else { Log 'update finished but Postroom did not answer yet; will retry' }
    }
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
} catch {
  Log "update failed: $(($_ | Out-String).Trim() -replace '\s+', ' ')"
} finally {
  $running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' }
  if (-not $running) { Log 'Postroom not running after the update check; starting it'; Start-ScheduledTask -TaskName 'Postroom server' -ErrorAction SilentlyContinue }
}
