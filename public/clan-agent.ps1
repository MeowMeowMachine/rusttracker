<#
  Rust Clan-Agent: schickt deine Rust-Tode (mit Combatlog) live an das Clan-Dashboard.

  ANTI-CHEAT: Der Agent liest NUR die Textdatei output_log.txt aus dem Rust-Ordner - nur lesend
  und ohne sie zu sperren. Er greift nicht auf den Rust-Prozess zu: kein Speicher-Lesen, keine
  Injection, kein Overlay, keine Tastendruecke. Easy Anti-Cheat bekommt davon nichts mit, genau wie
  bei einem Texteditor, der die Datei oeffnet.

  Start: Doppelklick auf "Clan-Agent starten.cmd" (im selben Ordner wie diese Datei) oder
    powershell -ExecutionPolicy Bypass -File clan-agent.ps1
  Fenster beim Spielen offen lassen (darf minimiert sein). Beenden: Fenster schliessen oder Strg+C.

  Tipp: In der F1-Konsole einmal  bind k combatlog  eingeben und nach jedem Tod K druecken.
  Dann stehen Waffe, Trefferzone, Distanz und HP im Kill-Feed. Das ist ein normaler Spielbefehl.
#>
param(
  [string]$Server = '',   # Adresse des Clan-Dashboards, z. B. http://1.2.3.4:8790
  [string]$Member = '',   # deine SteamID64 (oder dein Name im Clan-Dashboard)
  [string]$Key = '',      # Clan-Passwort, falls eins gesetzt ist
  [string]$LogPath = '',  # leer = Rust-Ordner automatisch suchen
  [int]$Interval = 3      # Sekunden zwischen zwei Blicken in die Logdatei
)
$ErrorActionPreference = 'Stop'
$Version = '1.0'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# Traegt das Clan-Dashboard beim Download ein: Server, Mitglied, Passwort (Base64-JSON)
$Preset = ''
if ($Preset) {
  $p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Preset)) | ConvertFrom-Json
  if (-not $Server) { $Server = $p.server }
  if (-not $Member) { $Member = $p.member }
  if (-not $Key) { $Key = $p.key }
}
if (-not $Server -or -not $Member) {
  Write-Host 'Server oder Mitglied fehlt.' -ForegroundColor Red
  Write-Host 'Am einfachsten die persoenliche Version im Clan-Dashboard herunterladen (Kills -> Clan-Agent einrichten).'
  Write-Host 'Oder: powershell -ExecutionPolicy Bypass -File clan-agent.ps1 -Server http://IP:8790 -Member DEINE_STEAMID64 -Key PASSWORT'
  exit 1
}
$Server = $Server.TrimEnd('/')

# Rust-Ordner suchen: Steam-Pfad aus der Registry + alle Steam-Bibliotheken
function Find-RustLog {
  $dirs = New-Object System.Collections.Generic.List[string]
  try {
    $steam = (Get-ItemProperty -Path 'HKCU:\Software\Valve\Steam' -ErrorAction Stop).SteamPath
    if ($steam) {
      $dirs.Add((Join-Path $steam 'steamapps\common\Rust'))
      $vdf = Join-Path $steam 'steamapps\libraryfolders.vdf'
      if (Test-Path -LiteralPath $vdf) {
        foreach ($m in [regex]::Matches((Get-Content -LiteralPath $vdf -Raw), '"path"\s+"([^"]+)"')) {
          $dirs.Add((Join-Path ($m.Groups[1].Value -replace '\\\\', '\') 'steamapps\common\Rust'))
        }
      }
    }
  } catch { }
  $dirs.Add('C:\Program Files (x86)\Steam\steamapps\common\Rust')
  foreach ($d in $dirs) { if (Test-Path -LiteralPath (Join-Path $d 'output_log.txt')) { return (Join-Path $d 'output_log.txt') } }
  foreach ($d in $dirs) { if (Test-Path -LiteralPath $d) { return (Join-Path $d 'output_log.txt') } }
  return $null
}
if (-not $LogPath) { $LogPath = Find-RustLog }
if (-not $LogPath) {
  Write-Host 'Rust-Ordner nicht gefunden. Pfad angeben: -LogPath "...\steamapps\common\Rust\output_log.txt"' -ForegroundColor Red
  exit 1
}

Write-Host "Rust Clan-Agent $Version" -ForegroundColor Cyan
Write-Host "Dashboard : $Server"
Write-Host "Mitglied  : $Member"
Write-Host "Logdatei  : $LogPath"
Write-Host 'Liest nur diese Textdatei, kein Zugriff auf das Spiel. Fenster beim Spielen offen lassen.' -ForegroundColor DarkGray

# nur diese Zeilen gehen raus: Tode, Server-Wechsel, die combatlog-Tabelle
$Relevant = 'You died:|Connecting: |time\s+attacker|^\d+(\.\d+)?s\s'
$script:pos = [long]0
$pending = New-Object System.Collections.Generic.List[string]
$lastSend = [DateTime]::MinValue
$failures = 0
$connected = $false

# neue ganze Zeilen seit dem letzten Mal (nur lesen, Datei bleibt fuer Rust offen)
function Read-NewLines {
  if (-not (Test-Path -LiteralPath $LogPath)) { return @() }
  $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
  $fs = [System.IO.File]::Open($LogPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
  try {
    $len = $fs.Length
    if ($len -lt $script:pos) { $script:pos = 0 }   # Rust neu gestartet: Datei neu geschrieben
    if ($len -eq $script:pos) { return @() }
    $count = [int][Math]::Min($len - $script:pos, 8MB)
    $buf = New-Object byte[] $count
    [void]$fs.Seek($script:pos, [System.IO.SeekOrigin]::Begin)
    $read = 0
    while ($read -lt $count) { $n = $fs.Read($buf, $read, $count - $read); if ($n -le 0) { break }; $read += $n }
    if ($read -le 0) { return @() }
    $last = [Array]::LastIndexOf($buf, [byte]10, $read - 1)
    if ($last -lt 0) { return @() }                 # noch keine ganze Zeile
    $script:pos += $last + 1
    $text = [Text.Encoding]::UTF8.GetString($buf, 0, $last + 1)
    return @($text -split "`r?`n" | Where-Object { $_ -match $Relevant })
  } finally { $fs.Dispose() }
}

function Send-Lines([string[]]$lines) {
  $body = @{ member = $Member; key = $Key; agent = $Version; log = $LogPath; lines = $lines } | ConvertTo-Json -Compress -Depth 3
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)
  return Invoke-RestMethod -Uri "$Server/api/clan/ingest" -Method Post -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 20
}

while ($true) {
  try {
    foreach ($l in (Read-NewLines)) { $pending.Add($l) }
    if ($pending.Count -gt 20000) { $pending.RemoveRange(0, $pending.Count - 20000) }
  } catch {
    Write-Host ("$(Get-Date -Format HH:mm:ss) Logdatei: " + $_.Exception.Message) -ForegroundColor Yellow
  }
  # neue Zeilen sofort senden, sonst einmal pro Minute ein Lebenszeichen
  if ($pending.Count -gt 0 -or ((Get-Date) - $lastSend).TotalSeconds -ge 60) {
    try {
      $batch = $pending.GetRange(0, [Math]::Min($pending.Count, 1000)).ToArray()
      $r = Send-Lines $batch
      $pending.RemoveRange(0, $batch.Count)
      $lastSend = Get-Date
      if (-not $connected) { Write-Host "$(Get-Date -Format HH:mm:ss) Verbunden als $($r.member)." -ForegroundColor Green; $connected = $true }
      elseif ($failures -gt 0) { Write-Host "$(Get-Date -Format HH:mm:ss) Verbindung wieder da." -ForegroundColor Green }
      $failures = 0
      if ($r.deaths -gt 0) { Write-Host "$(Get-Date -Format HH:mm:ss) $($r.deaths) Tod(e) an das Dashboard gemeldet." -ForegroundColor Magenta }
      if ($r.combat -gt 0) { Write-Host "$(Get-Date -Format HH:mm:ss) Combatlog fuer $($r.combat) Tod(e) gemeldet." -ForegroundColor Magenta }
      if ($pending.Count -gt 0) { continue }        # Rest gleich hinterher
    } catch {
      $failures++
      $msg = $_.Exception.Message
      try { if ($_.ErrorDetails.Message) { $msg = ($_.ErrorDetails.Message | ConvertFrom-Json).error } } catch { }
      if ($failures -le 3 -or $failures % 20 -eq 0) { Write-Host "$(Get-Date -Format HH:mm:ss) Senden geht nicht: $msg (versuche es weiter)" -ForegroundColor Yellow }
      $lastSend = Get-Date
    }
  }
  # bei Verbindungsproblemen langsamer werden (bis 1 Minute)
  Start-Sleep -Seconds ([Math]::Min(60, $Interval * [Math]::Max(1, $failures)))
}
