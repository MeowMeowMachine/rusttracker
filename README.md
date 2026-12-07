# Player Tracker

Local web app that checks every 5 minutes whether tracked players are online and records it,
so you get heatmaps per player, per group and per server. Node.js 22.5+ only, no npm install.
It also runs a **clan dashboard** for your Rust team on its own port (see below).

## Start
- Visible: `start.cmd`
- Hidden in background: double-click `start-hidden.vbs` (log goes to `tracker.log`)
- Autostart at login: `powershell -ExecutionPolicy Bypass -File install-autostart.ps1` (`-Remove` to undo)

Then open http://127.0.0.1:8787 (other port: env var `PORT`).
After updating the files (`git pull`), restart the tracker: a running process keeps the old code until then
(end "Node.js" in the Task Manager, then start it again as above).

## Data sources
- **Steam Web API** (key in Settings, free at steamcommunity.com/dev/apikey): online / offline / playing Rust.
  Without a key the public profile XML is used. Online/offline also works for private profiles; "playing Rust" needs a public game details setting. Steam "invisible" shows as offline.
- **Direct server query (A2S)**: add a server with its `connect host:port`; the query port is found automatically. Player count, and player names matched against the
  Steam name or the "in-game name" of players linked to that server (only if the server shares its player list).
  With a Steam API key, players on servers that hide their list are matched via Steam (`gameserverip`).

A player's status is the strongest result of all sources: in Rust > online > offline > unknown.
Everything is stored in `tracker.db` (SQLite). Status changes are logged and shown per player and group.

## My deaths (Rust)
The tracker reads Rust's own log file `output_log.txt` (Rust install folder; path in Settings) every 10 seconds.
It records every "You died: killed by NAME (SteamID)" with time and server, plus the combatlog hits (weapon, body part,
distance, HP) if you type `combatlog` in the F1 console after dying (or bind it: `bind k combatlog`).
A new killer is tracked automatically (not put into any group). Each player page with a Steam ID has a
"Kills an mir" section: timetable of their kills on you, their server player ids (`player_<n>` from the combatlog)
and weapons used. "Meine Tode" has a search by server player id that says whether that person is in your list.
Only the text file is read; the game process is never touched, so Easy Anti-Cheat has nothing to detect.
The "My deaths" page shows top killers (one click to track them), causes, and deaths by hour and weekday.
Deaths are stored locally only and are not part of the GitHub sync.

## Clan dashboard (port 8790)
A second page for the whole clan, served by the same process on its own port: `http://<host>:8790/`
(on the tracker port it is also at `/clan.html`). Everything updates live for everyone (Server-Sent Events):
when someone checks a task off, all open dashboards show it within a second.

- **Wipe plan**: 66 tasks from wipe start to wipe end in 7 phases (before the wipe, first hour, day 1, tier 2, tier 3/mid,
  late, wipe end), each with priority (Kritisch / Hoch / Mittel / Optional), category and suggested roles. Check off,
  "Übernehmen" (I'm on it), assign members, edit, add your own. "Neuer Wipe" archives the current wipe and starts from the
  template or from the last wipe's tasks. The template follows the game as of Dec 2026 (tech trees cost blueprint
  fragments / pages / books since the Nov 2026 "Printed and Polished" update); edit `wipe-plan.js` when the game changes.
- **Team**: members by name and/or Steam profile, role tags (Farmer, Comps, PvP, Builder, Elektrik, Raider, … or your own),
  a personal focus, and each member's own task list sorted by priority. Members with a Steam ID are polled by the tracker
  (group "Clan: …"), so the dashboard shows who is playing Rust right now.
- **Kills**: who in the clan was killed by whom, with the combatlog (weapon, body part, distance, HP, every hit both ways),
  top killers of the clan, deaths per member, weapons, time of day. "Beobachten" puts a killer into the tracker.
- **Farm**: who farmed what and how much. Filled in automatically from each member's Steam stats (see below), plus
  inventory-style tiles where one click logs +500 / +1k / … for everything Steam does not count; leaderboard per resource,
  per member and per day. "In der Base" shows what a Storage Monitor (via Rust+) sees in a box or the TC.
- **Alarm & Rust+**: the dashboard connects to the Rust server's Rust+ port. A paired Smart Alarm (behind a Seismic
  Sensor) raises the raid alarm for the whole clan: red overlay with siren on every open dashboard, push on every phone,
  Discord `@everyone`, a Telegram call and a real phone call per member, plus a line in the in-game team chat. Also:
  `!raid` in the team chat, a "Raid melden" button, TC upkeep warnings, team in game (online / dead), team chat, smart
  switches.
- **Übersicht**: wipe progress per phase, what to do next, your tasks, team status, enemy radar (online count of tracker
  groups, with "alle offline – Raid-Fenster?" in the live feed), timers (upkeep, raids) with countdown, live feed.
- **Raid-Rechner**: rockets / C4 / satchels / explo ammo and sulfur for doors and walls, cheapest mix. Numbers are the
  common raid charts (2026); patches can change them.

**Password**: set a clan password in the tracker under Settings → Clan-Dashboard (or env `CLAN_PASSWORD`). Without one,
anyone with the link can change everything. Logins get a cookie for 90 days; changing the password logs everyone out.
The clan port only serves the dashboard and `/api/clan/*`, never the tracker's own pages or API.
Each browser picks "Ich bin …" once, so check-offs and entries carry the right name.

**Clan agent (kill feed)**: in the dashboard under Kills → "Clan-Agent einrichten" each teammate downloads a personal
`clan-agent.ps1` (server address, member and password baked in) plus a starter `.cmd`, puts both in one folder and
double-clicks the starter while playing. It finds the Rust folder via Steam, reads new lines of `output_log.txt` every few
seconds and sends only deaths, server changes and combatlog tables. With `bind k combatlog` in the F1 console, one key after
a death sends the whole fight.

**Anti-cheat**: the agent only opens `output_log.txt` for reading (shared, so Rust keeps writing) – the same thing a text
editor does. It never touches the Rust process: no memory reading, no injection, no overlay, no simulated key presses,
no admin rights. Easy Anti-Cheat has nothing to see. Rust+ and the Steam stats are official server-side interfaces
(Facepunch's companion protocol on the game server's app port, Valve's Steam Web API): the dashboard talks to those
servers, never to anyone's game client.

If Rust runs on the same PC as the tracker, Settings → Clan-Dashboard → "Tode aus der Rust-Logdatei dieses PCs …" shows
the tracker's own death log in the clan kill feed as that member, no agent needed. Any other tool can feed deaths too:
`POST /api/clan/ingest` with JSON `{ "member": "<SteamID64 or name>", "key": "<password>", "lines": ["<log lines>"] }`.

### Rust+ and raid alarm
One clan member pairs once (the dashboard's "Alarm & Rust+" tab walks through it):
1. On a PC with Node.js: `npx @liamcottle/rustplus.js fcm-register` (Steam login for Rust+), then
   `npx @liamcottle/rustplus.js fcm-listen` and leave it open.
2. In Rust: ESC → Rust+ → Pair with Server. Then look at each device, hold E → Pair: a Smart Alarm (powered by a
   Seismic Sensor at the base), a Storage Monitor on the TC (upkeep, contents), smart switches.
3. Copy all notifications from the console into the dashboard. Pair the server and the devices with the same Steam
   account: the dashboard connects as that player. Its player token stays on the server and is never shown again.

The connection reconnects by itself (server restarts, wipes); a wrong token is shown as such. Ways to be alarmed, each
optional (set them in the same tab; the test button sends a test alarm to every channel):
- **ntfy** (free push, no account): "Geheimes Thema erzeugen", everyone subscribes to that topic in the ntfy app and
  lets priority-5 messages ring through "do not disturb". Topics on ntfy.sh are public by name, hence the random topic;
  your own ntfy server with a token works too.
- **Discord** webhook: `@everyone` with the alarm.
- **Telegram call** via CallMeBot (free, unofficial): reads the alarm out and also sends it as a Telegram message. Each
  member once allows CallMeBot (https://api2.callmebot.com/txt/login.php or `/start` to CallMeBot_txtbot in Telegram),
  does not set Telegram's privacy setting for calls to "Nobody", and enters their `@name` under Team. "Testanruf" in the
  dashboard calls only that one person. Free calls share one queue at CallMeBot and can come late.
- **Phone call** via Twilio (paid, a few cents per call): Account SID, auth token and a Twilio number; each member enters
  a phone number under Team (shown masked, never sent to browsers). The call reads the alarm out in German.

A cooldown (default 5 minutes) keeps a smart alarm that fires again and again during one raid from calling everyone
every time; the dashboards still show each trigger. "Ich kümmere mich" tells the others someone is on it.
Upkeep warnings (Storage Monitor on the TC: under 2 hours left or empty) go to push and Discord only, never as calls.

### Automatic farm log (Steam stats)
With a Steam Web API key in the tracker settings the dashboard reads each member's Rust stats from Steam every
10 minutes. The first read only sets the starting point; afterwards every increase of a harvest stat becomes a farm
entry marked "Steam", and kills, deaths and headshots count per wipe. Each member sets "Game details: public" in their
Steam privacy settings. Steam counts across all servers and only what Rust reports to Steam (stats such as
`harvest.wood` or `acquired_scrap`); the Farm tab shows per member whether Steam answered. Everything else is still one
click on the tiles. Changing a member's Steam ID starts a new starting point.

Env options: `CLAN_PORT` (default 8790, `0` = no own port), `CLAN_HOST` (default: same as `HOST`), `CLAN_PASSWORD`;
for tests `STEAM_API`, `TWILIO_API`, `CALLMEBOT_API` point those services elsewhere.
`node clan-check.js` tests the clan API, live events, password, wipes, the real PowerShell agent (Windows) and, against
local fakes, Rust+ (pairing, devices, raid alarm, cooldown, `!raid`, reconnect), every alarm channel and the Steam stats.

## Linux server / Raspberry Pi
Copy this folder to the machine (`scp -r`, git, USB stick), then there:

    bash install-linux.sh

Works on Debian/Ubuntu/Raspberry Pi OS, Fedora/RHEL and Arch. It installs Node.js 22 if needed and sets up a
systemd service that starts at boot and restarts on crashes. The web UI is then at `http://<server-ip>:8787/`,
the clan dashboard at `http://<server-ip>:8790/`.
Options: `PORT=9000`, `HOST=127.0.0.1` (only this machine), `CLAN_PORT=8790` (`0` = off), `CLAN_HOST=0.0.0.0`,
`DATA_DIR=/var/lib/player-tracker`, e.g. `CLAN_PORT=8800 bash install-linux.sh`. `bash install-linux.sh --remove` removes
the service. Logs: `journalctl -u player-tracker -f`. Without systemd: `HOST=0.0.0.0 bash start.sh`.
Update later: `git pull` in the folder, then `bash install-linux.sh` again (it restarts the service with the new code).

Teammates outside your home network: best a VPN (Tailscale, ZeroTier, WireGuard) on the Pi and their PCs. Otherwise
forward **only the clan port** (8790) in the router and set a clan password; never forward 8787 (the tracker has no login).
Optional HTTPS: put a reverse proxy (Caddy, nginx) in front of 8790; live updates work through it (`X-Accel-Buffering: no`
is set), and with `X-Forwarded-Proto: https` the login cookie is marked Secure.

Docker (any OS):

    docker build -t player-tracker .
    docker run -d --name player-tracker --restart unless-stopped -p 8787:8787 -p 8790:8790 -v player-tracker-data:/data player-tracker

There is no login on the web UI. On a server reachable from the internet, put it behind a VPN or a reverse proxy with auth,
or use `HOST=127.0.0.1` and an SSH tunnel.

## GitHub sync
Settings → GitHub-Sync: a fine-grained personal access token (only the data repo, "Contents: Read and write"),
the repo as `owner/name` (private recommended) and an interval. Each sync pulls the JSON file, merges it into the local
database, then uploads the merged state. Checkboxes decide whether new players, servers, groups and history from the repo
are taken over. Deletions are not synced. This lets a Linux server and the PC track together. `node sync-check.js` tests the merge
logic against a fake GitHub API.
