# Make the Postroom PC as close to always-on as Windows allows. Run ONCE in PowerShell **as administrator**:
#   irm https://raw.githubusercontent.com/vedwhodesigns/Book-portfolio/<commit>/postroom/scripts/harden-pc.ps1 | iex
#  • Postroom (and its auto-update/keep-alive) start when Windows starts, before anyone logs in, so a Windows Update
#    restart in the night no longer leaves it off until you sign in.
#  • Tailscale stays connected while nobody is logged in (unattended mode), so the address keeps working.
#  • Windows never restarts by itself for updates while you're signed in, and never during 6 am – midnight.
#  • Sleep and hibernate off when plugged in (the screen can still switch off).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Ok($m) { Write-Host "OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Open PowerShell as administrator (Start > type PowerShell > right-click > Run as administrator) and run this again.' }
$Dir = Join-Path $env:USERPROFILE 'postroom-server'
if (-not (Test-Path (Join-Path $Dir 'run-server.ps1'))) { throw 'Run the Postroom installer first.' }
$me = "$env:USERDOMAIN\$env:USERNAME"

# 1. start with Windows, no login needed (S4U: runs as you, without storing your password)
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType S4U -RunLevel Limited
$server = Join-Path $Dir 'run-server.ps1'
$upd = Join-Path $Dir 'scripts\update.ps1'
# no conhost here: a task that runs without a login has no desktop, so PowerShell is started directly (never visible)
$sAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$server`"" -WorkingDirectory $Dir
$sSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -MultipleInstances IgnoreNew
$sTriggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME))
$uAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$upd`"" -WorkingDirectory $Dir
$uSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -StartWhenAvailable -MultipleInstances IgnoreNew
$uTriggers = @((New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 15)), (New-ScheduledTaskTrigger -AtStartup))
# replace the old tasks; stop the running copy so the new task owns it
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
Register-ScheduledTask -TaskName 'Postroom server' -Action $sAction -Trigger $sTriggers -Settings $sSettings -Principal $principal -Force | Out-Null
Register-ScheduledTask -TaskName 'Postroom updater' -Action $uAction -Trigger $uTriggers -Settings $uSettings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName 'Postroom server'
Ok 'Postroom now starts with Windows, even before anyone logs in'

# 2. Tailscale keeps the address up while logged out
$ts = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $ts) { $ts = @("$env:ProgramFiles\Tailscale\tailscale.exe", "${env:ProgramFiles(x86)}\Tailscale\tailscale.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
if ($ts) {
  & $ts set --unattended=true 2>&1 | Out-Null
  if ($LASTEXITCODE -eq 0) { Ok 'Tailscale stays connected while nobody is logged in' } else { Warn 'Tailscale: open the Tailscale tray icon > Preferences (or Settings) and turn on "Run unattended"' }
  & $ts funnel --bg 3000 2>&1 | Out-Null
} else { Warn 'Tailscale not found' }

# 3. Windows Update: no surprise restarts while signed in, never 6 am - midnight
$wu = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'
New-Item -Path $wu -Force | Out-Null
Set-ItemProperty -Path $wu -Name NoAutoRebootWithLoggedOnUsers -Type DWord -Value 1
$ux = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
New-Item -Path $ux -Force | Out-Null
Set-ItemProperty -Path $ux -Name ActiveHoursStart -Type DWord -Value 6
Set-ItemProperty -Path $ux -Name ActiveHoursEnd -Type DWord -Value 0
Set-ItemProperty -Path $ux -Name SmartActiveHoursState -Type DWord -Value 0 -ErrorAction SilentlyContinue
Ok 'Windows Update will not restart this PC by itself while you are signed in, or between 6 am and midnight'

# 4. never sleep on power (the screen may still turn off); come back on after a power cut where the PC supports it
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
powercfg /hibernate off 2>&1 | Out-Null
Ok 'Sleep and hibernate are off'

# 5. check
$up = $false
for ($i = 0; $i -lt 30 -and -not $up; $i++) {
  Start-Sleep -Seconds 2
  try { $up = (Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/health' -TimeoutSec 5).StatusCode -eq 200 } catch { }
}
if ($up) { Ok 'Postroom is running (starts with Windows, no login needed)' }
else {
  # Never leave Postroom off: go back to the set-up that worked (starts when you log in) and show why the new one didn't.
  $info = Get-ScheduledTaskInfo -TaskName 'Postroom server' -ErrorAction SilentlyContinue
  Warn "The start-with-Windows set-up did not start Postroom (task result $($info.LastTaskResult)). Going back to start-at-login."
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'scripts[\\/]serve\.mjs|run-server\.ps1' } | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }
  $iAction = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$server`""
  $iUpd = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$upd`""
  Register-ScheduledTask -TaskName 'Postroom server' -Action $iAction -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME) -Settings $sSettings -User $me -Force | Out-Null
  Register-ScheduledTask -TaskName 'Postroom updater' -Action $iUpd -Trigger @((New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 15)), (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME)) -Settings $uSettings -User $me -Force | Out-Null
  Start-ScheduledTask -TaskName 'Postroom server'
  $up = $false
  for ($i = 0; $i -lt 30 -and -not $up; $i++) {
    Start-Sleep -Seconds 2
    try { $up = (Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/health' -TimeoutSec 5).StatusCode -eq 200 } catch { }
  }
  if ($up) { Ok 'Postroom is running again (starts when you log in). Send Claude a screenshot of this window.' }
  else { Warn "Still not answering. Send Claude a screenshot, and the last lines of $Dir\logs\server.log" }
  Get-Content (Join-Path $Dir 'logs\server.log') -Tail 8 -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host 'Done. One more thing only you can do: in the PC''s BIOS/UEFI, set "Restore on AC power loss" to "Power On"' -ForegroundColor White
Write-Host 'so the PC switches itself back on after a power cut. You can close this window.' -ForegroundColor Green
