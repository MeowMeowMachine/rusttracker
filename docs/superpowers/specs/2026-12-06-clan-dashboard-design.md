# Clan dashboard: design

## Intent
A web page for the whole Rust clan, hosted on the Raspberry Pi next to the tracker, on its own port (not 8787):
- a wipe plan from wipe start to wipe end, sorted by priority, that anyone can check off and everyone sees live;
- who does what: members by name or Steam ID, role tags (Farmer, Comps, PvP, Builder, …), task assignments, personal focus;
- who in the clan was killed by whom, with the combatlog details (weapon, body part, distance, HP);
- who farmed what and how much, filled in automatically where possible;
- tied into the existing tracker: clan members' Steam online status, enemy groups' online status for raid timing, killers tracked automatically;
- (follow-up request) connect Rust+ so a raid alarms the whole team, including a call on every phone.

## Constraints
- No npm dependencies, Node 22.5+ (`node:sqlite`), runs on a Raspberry Pi. Same style as the tracker.
- Easy Anti-Cheat: nothing may touch the game process. Deaths come only from reading `output_log.txt`
  (read-only, shared read so Rust keeps writing). No overlay, no injection, no memory reading, no simulated input.
- The tracker's admin UI (settings, GitHub token, deleting players) must not be reachable through the clan port.

## Approaches considered
1. **Second port in the tracker process (chosen).** `server.js` starts `clan.js`, which listens on `CLAN_PORT` (8790) with its
   own route table and a clan password. Same SQLite file, so member status, enemy groups and killer tracking need no syncing.
   The tracker port also mounts `/api/clan/*` (trusted, like the rest of the admin port).
2. Separate app talking to the tracker's HTTP API: two processes and two databases to keep in step, and the tracker's API has
   no auth, so it would have to be exposed anyway. More moving parts for no gain.
3. Clan pages inside the tracker UI on 8787: everyone would get admin access, and the user asked for a different port.

## Design
- **Live updates:** Server-Sent Events (`/api/clan/events`). Every change broadcasts which sections changed plus an
  activity line; clients refetch only those sections and show a toast. Presence: who has the dashboard open.
- **Auth:** optional clan password (admin settings or `CLAN_PASSWORD`). Login sets an HMAC cookie; the agent sends the
  password in `X-Clan-Key`. Login attempts are rate limited. No password = open, with a warning banner.
- **Identity:** "Ich bin …" picker per browser (localStorage); actions are attributed to that member. Trust inside the clan.
- **Wipe plan:** wipes table; "Neuer Wipe" archives the current one and starts from the template (`wipe-plan.js`) or from the
  last wipe's tasks. Tasks: phase, priority 1–4, category, role tags, assignees, status open / doing / done (who, when).
- **Kill feed:** `public/clan-agent.ps1` (Windows PowerShell 5.1, no install) tails `output_log.txt` and posts the relevant
  lines; the server parses them per member with `rustlog.js` (same format as the tracker's reader), stores deaths with the
  combatlog, auto-tracks killers in the tracker (skipping clan members). Deaths the tracker reads locally can be mirrored to
  one member (setting). Manual entries for everyone without the agent.
- **Farm log:** three sources, all anti-cheat safe because none touches the game client:
  1. Steam stats (`steamstats.js`, Steam Web API `GetUserStatsForGame`, appid 252490) every 10 minutes per member with a
     Steam ID; the first read is the baseline, increases of harvest stats become entries with source `steam`; kills, deaths,
     headshots are summed per wipe. Lifetime stats, so they count on every server; only what Rust reports to Steam.
  2. Rust+ Storage Monitors: current stock of a box or the TC ("In der Base"), not attributed to anyone.
  3. Manual entries (resource + amount, quick buttons) for the rest. Leaderboards per resource, per member, per day.
  Rejected: reading the game's memory or screen (anti-cheat), server plugins (the clan does not own the server).
- **Rust+ (`rustplus.js`):** the official companion protocol, protobuf over WebSocket to the game server's app port (or
  Facepunch's proxy), written without dependencies (only the messages needed). One connection with the credentials of the
  member who paired; credentials come from pasted `rustplus.js fcm-listen` notifications. Reads server info, team, team
  chat, devices; subscribes to device changes; reconnects with backoff; "connected" only after the server accepts the token.
- **Raid alarm (`alarm.js`):** triggers are an armed Smart Alarm switching on, `!raid` / `!alarm` in the team chat, and a
  dashboard button. Every trigger reaches all open dashboards (SSE `alarm`: overlay + siren); outside a cooldown (default
  5 min) it also goes to ntfy push, Discord, CallMeBot Telegram calls, Twilio phone calls (per member: phone / Telegram,
  opt-out) and the in-game team chat. Results per channel are logged and shown. Upkeep below 2 h or empty on a TC monitor
  warns once, push only. Secrets (player token, webhook, Twilio token, ntfy token, phone numbers) stay on the server.
  Approaches considered for calls: Twilio (real calls, paid; chosen as the phone-call channel), CallMeBot (free Telegram
  calls, unofficial; offered as well), ntfy priority 5 (free, rings through do-not-disturb; the default channel).
- **Extras:** timers (upkeep, raids, events) with countdown and browser notification, enemy radar from tracker groups,
  raid calculator (counts per wall/door, sulfur), wipe info (server, base grid, notes), wipe archive.

## Left to the builder
Exact layout and styling, chart details, the template's wording. Workbench and raid numbers change with patches:
the template says "check the cost at the bench" where sources disagree (Nov 2026 "Printed and Polished" rework), and the
raid table is marked as approximate. Rust's Steam stat names could not be checked against the live schema (SteamDB refused
automated access); `farmResource()` accepts the usual patterns (`harvest.wood`, `harvested_stones`, `acquired_scrap`,
`wood_harvested`, …) and the Farm tab shows per member whether Steam answered.
