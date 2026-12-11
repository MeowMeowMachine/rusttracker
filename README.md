# Player Tracker

Local web app that checks every 5 minutes whether tracked players are online and records it,
so you get heatmaps per player, per group and per server. Node.js 22.5+ only, no npm install.

## Start
- Visible: `start.cmd`
- Hidden in background: double-click `start-hidden.vbs` (log goes to `tracker.log`)
- Autostart at login: `powershell -ExecutionPolicy Bypass -File install-autostart.ps1` (`-Remove` to undo)

Then open http://127.0.0.1:8787 (other port: env var `PORT`).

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
distance, HP) if you type `combatlog` in the F1 console after dying. Recommended bind: `bind k "printpos;combatlog"`.
Pressing several times, respawning in between or pressing only after respawning is all safe:
- Combatlog rows get an absolute time from the "time" column (seconds ago). Only hits between the previous death and the newest one
  go to that death. Died several times before pressing: the table is split, each death gets its own hits. Partial tables are
  merged (the same hit in two tables counts once), so later presses fill in what an earlier table was missing.
- The first `printpos` within 60 s after a death becomes the death position ("unsicher" if later than 10 s). Any combatlog row after the
  death (you were hit or hit something) proves you respawned: a position pressed at or after that moment is rejected.
- Pressed while alive, the position is saved as a waypoint; repeated presses at the same spot are counted once.
A new killer is tracked automatically (not put into any group). Each player page with a Steam ID has a
"Kills an mir" section: timetable of their kills on you, their server player ids (`player_<n>` from the combatlog)
and weapons used. "Meine Tode" has a search by server player id that says whether that person is in your list.
Only the text file is read; the game process is never touched, so Easy Anti-Cheat has nothing to detect.
The "My deaths" page shows top killers (one click to track them), causes, and deaths by hour and weekday.
Deaths are stored locally only and are not part of the GitHub sync.

## Linux server / Raspberry Pi
Copy this folder to the machine (`scp -r`, git, USB stick), then there:

    bash install-linux.sh

Works on Debian/Ubuntu/Raspberry Pi OS, Fedora/RHEL and Arch. It installs Node.js 22 if needed and sets up a
systemd service that starts at boot and restarts on crashes. The web UI is then at `http://<server-ip>:8787/`.
Options: `PORT=9000`, `HOST=127.0.0.1` (only this machine), `DATA_DIR=/var/lib/player-tracker`, e.g.
`PORT=9000 bash install-linux.sh`. `bash install-linux.sh --remove` removes the service. Logs: `journalctl -u player-tracker -f`.
Without systemd: `HOST=0.0.0.0 bash start.sh`.

Docker (any OS):

    docker build -t player-tracker .
    docker run -d --name player-tracker --restart unless-stopped -p 8787:8787 -v player-tracker-data:/data player-tracker

There is no login on the web UI. On a server reachable from the internet, put it behind a VPN or a reverse proxy with auth,
or use `HOST=127.0.0.1` and an SSH tunnel.

## GitHub sync
Settings → GitHub-Sync: a fine-grained personal access token (only the data repo, "Contents: Read and write"),
the repo as `owner/name` (private recommended) and an interval. Each sync pulls the JSON file, merges it into the local
database, then uploads the merged state. Checkboxes decide whether new players, servers, groups and history from the repo
are taken over. Deletions are not synced. This lets a Linux server and the PC track together. `node sync-check.js` tests the merge
logic against a fake GitHub API.
