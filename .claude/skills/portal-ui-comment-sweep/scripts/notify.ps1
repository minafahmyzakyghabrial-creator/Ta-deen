# Raises a Windows alert so the user knows the sweep is halted or waiting for them.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File notify.ps1 -Title "..." -Message "..."
# Returns immediately: the alert is shown by a detached process, so the caller is never blocked.
param(
  [string]$Title = 'UI comment sweep',
  [string]$Message = 'Testing is paused and needs your attention.',
  [switch]$Show   # internal: set on the detached child that actually displays the alert
)

if (-not $Show) {
  # Pass text as Base64 so Arabic and quotes survive the command line.
  $t = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Title))
  $m = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Message))
  Start-Process -WindowStyle Hidden -FilePath 'powershell.exe' -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"",
    '-Show', '-Title', $t, '-Message', $m) | Out-Null
  Write-Output "Alert raised: $Title - $Message"
  exit 0
}

$Title = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Title))
$Message = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Message))

# 1) Notification-area balloon / toast (non-blocking, appears in Action Center).
try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $n = New-Object System.Windows.Forms.NotifyIcon
  $n.Icon = [System.Drawing.SystemIcons]::Warning
  $n.BalloonTipIcon = 'Warning'
  $n.BalloonTipTitle = $Title
  $n.BalloonTipText = $Message
  $n.Visible = $true
  $n.ShowBalloonTip(15000)
} catch {}

try { [System.Media.SystemSounds]::Exclamation.Play() } catch {}

# 2) Topmost message box that stays until dismissed (0x30 warning icon + 0x40000 topmost).
$stamp = Get-Date -Format 'HH:mm'
(New-Object -ComObject WScript.Shell).Popup("$Message`n`n($stamp) Check back in Claude Code.", 0, $Title, 0x30 + 0x40000) | Out-Null

if ($n) { $n.Dispose() }
