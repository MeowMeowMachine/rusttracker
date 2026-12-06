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

- **Wipe plan**: 65 tasks from wipe start to wipe end in 7 phases (before the wipe, first hour, day 1, tier 2, tier 3/mid,
  late, wipe end), each with priority (Kritisch / Hoch / Mittel / Optional), category and suggested roles. Check off,
  "Übernehmen" (I'm on it), assign members, edit, add your own. "Neuer Wipe" archives the current wipe and starts from the
  template or from the last wipe's tasks. The template follows the game as of Dec 2026 (tech trees cost blueprint
  fragments / pages / books since the Nov 2026 "Printed and Polished" update); edit `wipe-plan.js` when the game changes.
- **Team**: members by name and/or Steam profile, role tags (Farmer, Comps, PvP, Builder, Elektrik, Raider, … or your own),
  a personal focus, and each member's own task list sorted by priority. Members with a Steam ID are polled by the tracker
  (group "Clan: …"), so the dashboard shows who is playing Rust right now.
- **Kills**: who in the clan was killed by whom, with the combatlog (weapon, body part, distance, HP, every hit both ways),
  top killers of the clan, deaths per member, weapons, time of day. "Beobachten" puts a killer into the tracker.
- **Farm**: who farmed what and how much. Inventory-style tiles, one click logs +500 / +1k / …; leaderboard per resource,
  per member and per day.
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
no admin rights. Easy Anti-Cheat has nothing to see. Farm amounts are entered by hand for the same reason: the game offers
no way to read them without touching it.

If Rust runs on the same PC as the tracker, Settings → Clan-Dashboard → "Tode aus der Rust-Logdatei dieses PCs …" shows
the tracker's own death log in the clan kill feed as that member, no agent needed. Any other tool can feed deaths too:
`POST /api/clan/ingest` with JSON `{ "member": "<SteamID64 or name>", "key": "<password>", "lines": ["<log lines>"] }`.

Env options: `CLAN_PORT` (default 8790, `0` = no own port), `CLAN_HOST` (default: same as `HOST`), `CLAN_PASSWORD`.
`node clan-check.js` tests the clan API, live events, password, wipes and (on Windows) the real PowerShell agent.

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
