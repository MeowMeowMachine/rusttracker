# Adds Player Tracker to Windows autostart (runs hidden at login).
# Remove again with: .\install-autostart.ps1 -Remove
param([switch]$Remove)
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Player Tracker.lnk'
if ($Remove) { Remove-Item $lnk -ErrorAction SilentlyContinue; "Autostart entfernt."; return }
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($lnk)
$s.TargetPath = 'wscript.exe'
$s.Arguments = '"' + (Join-Path $PSScriptRoot 'start-hidden.vbs') + '"'
$s.WorkingDirectory = $PSScriptRoot
$s.Save()
"Autostart eingerichtet: $lnk"
