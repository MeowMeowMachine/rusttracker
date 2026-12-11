// Player Tracker: local web server that polls Steam and A2S server queries
// and records online/offline samples for heatmaps. No npm dependencies (Node 22.5+).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const dgram = require('node:dgram');
const dns = require('node:dns').promises;
const { DatabaseSync } = require('node:sqlite');
const { execFile } = require('node:child_process');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1'; // Pi: HOST=0.0.0.0 to reach it from the LAN
const DIR = process.env.DATA_DIR || __dirname; // DATA_DIR: where tracker.db lives
const APP_DIR = __dirname;
const RUST_APPID = '252490';

// ---------- database ----------
const db = new DatabaseSync(path.join(DIR, 'tracker.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS servers (
  id INTEGER PRIMARY KEY, name TEXT, address TEXT, bm_id TEXT,
  last_status TEXT, last_players INTEGER, last_max INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS players (
  id INTEGER PRIMARY KEY, steam_id TEXT, name TEXT, alias TEXT, avatar TEXT,
  bm_id TEXT, server_id INTEGER, last_status TEXT, last_detail TEXT, last_change INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY, name TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS group_members (group_id INTEGER, player_id INTEGER, PRIMARY KEY (group_id, player_id));
CREATE TABLE IF NOT EXISTS samples (ts INTEGER, kind TEXT, ref_id INTEGER, status TEXT, value INTEGER, detail TEXT);
CREATE INDEX IF NOT EXISTS samples_ref ON samples (kind, ref_id, ts);
CREATE TABLE IF NOT EXISTS events (ts INTEGER, player_id INTEGER, old TEXT, new TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS events_player ON events (player_id, ts);
`);

// migration: game "connect" address (host:gameport), separate from the A2S query address
try { db.exec('ALTER TABLE servers ADD COLUMN connect TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE players ADD COLUMN notify INTEGER DEFAULT 0'); } catch { /* column exists */ }
// known bases of a group: map grid cell (e.g. L21), size (e.g. 2x2), free note
db.exec('CREATE TABLE IF NOT EXISTS bases (id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL, grid TEXT NOT NULL, size TEXT, note TEXT, created INTEGER)');
const lastLists = new Map(); // server id -> [{name, secs}] from the last poll, null if hidden

const now = () => Math.floor(Date.now() / 1000);
const getSetting = (k, d = '') => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? d;
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

// ---------- http helpers ----------
async function fetchText(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': 'player-tracker/1.0', ...headers }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url.split('?')[0]}`);
  return res.text();
}
const fetchJson = async (url, headers) => JSON.parse(await fetchText(url, headers));

// ---------- Steam ----------
function parseSteamInput(input) {
  input = input.trim();
  let m = input.match(/(\d{17})/);
  if (m) return { id: m[1] };
  m = input.match(/steamcommunity\.com\/id\/([^/?#]+)/i);
  return { vanity: m ? m[1] : input };
}

async function resolveSteamId(input) {
  const p = parseSteamInput(input);
  if (p.id) return p.id;
  const key = getSetting('steam_key');
  if (key) {
    const j = await fetchJson(`https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${key}&vanityurl=${encodeURIComponent(p.vanity)}`);
    if (j.response?.success === 1) return j.response.steamid;
  }
  const xml = await fetchText(`https://steamcommunity.com/id/${encodeURIComponent(p.vanity)}/?xml=1`);
  const m = xml.match(/<steamID64>(\d{17})<\/steamID64>/);
  if (!m) throw new Error('Steam-Profil nicht gefunden');
  return m[1];
}

const xmlTag = (xml, tag) => {
  const m = xml.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`));
  return m ? m[1].trim().replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&') : '';
};

// Returns Map steamId -> {status, name, avatar, info}
async function steamStatuses(steamIds) {
  const out = new Map();
  if (!steamIds.length) return out;
  const key = getSetting('steam_key');
  if (key) {
    for (let i = 0; i < steamIds.length; i += 100) {
      const ids = steamIds.slice(i, i + 100).join(',');
      const j = await fetchJson(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${key}&steamids=${ids}`);
      for (const s of j.response?.players ?? []) {
        // personastate is public even for private profiles; only gameid needs a public profile
        let status;
        if (s.gameid === RUST_APPID) status = 'ingame';
        else if (s.personastate > 0) status = 'online';
        else status = s.communityvisibilitystate === 3 ? 'offline' : 'private'; // private profiles always report offline
        out.set(s.steamid, { status, name: s.personaname, avatar: s.avatarmedium, info: s.gameextrainfo || '', gameserver: s.gameserverip || '', private: s.communityvisibilitystate !== 3 });
      }
    }
    return out;
  }
  // No API key: public profile XML (slower, one request per player)
  for (const id of steamIds) {
    try {
      const xml = await fetchText(`https://steamcommunity.com/profiles/${id}/?xml=1`);
      const state = xmlTag(xml, 'onlineState');
      const gi = xml.indexOf('<inGameInfo>');
      // game name: <inGameInfo><gameName> if present, else stateMessage "In-Game<br/>Rust"
      const game = (gi >= 0 ? xmlTag(xml.slice(gi), 'gameName') : '') || (xmlTag(xml, 'stateMessage').split('<br/>')[1] || '').trim();
      let status = 'unknown';
      if (state === 'in-game') status = /^rust$/i.test(game) ? 'ingame' : 'online';
      else if (state === 'online') status = 'online';
      else if (state === 'offline') status = xmlTag(xml, 'privacyState') === 'public' ? 'offline' : 'private'; // private profiles always report offline
      out.set(id, { status, name: xmlTag(xml, 'steamID'), avatar: xmlTag(xml, 'avatarMedium'), info: game, private: xmlTag(xml, 'privacyState') !== 'public' });
    } catch { /* leave unknown */ }
  }
  return out;
}

// ---------- A2S (Source/Rust server query over UDP) ----------
function a2sRequest(host, port, payload, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const parts = [];
    const done = (err, buf) => { clearTimeout(timer); sock.close(); err ? reject(err) : resolve(buf); };
    const timer = setTimeout(() => done(new Error('A2S timeout')), timeout);
    sock.on('error', e => done(e));
    sock.on('message', msg => {
      const head = msg.readInt32LE(0);
      if (head === -1) return done(null, msg.subarray(4));
      if (head === -2) { // split packet (Source format, uncompressed)
        const total = msg[8];
        parts[msg[9]] = msg.subarray(12);
        if (parts.filter(Boolean).length === total) done(null, Buffer.concat(parts).subarray(4));
      }
    });
    sock.send(payload, port, host);
  });
}

async function a2sChallenged(host, port, base, initialChallenge) {
  let reply = await a2sRequest(host, port, Buffer.concat([base, initialChallenge]));
  if (reply[0] === 0x41) reply = await a2sRequest(host, port, Buffer.concat([base, reply.subarray(1, 5)]));
  return reply;
}

function readCString(buf, off) {
  let end = buf.indexOf(0, off);
  if (end < 0) end = buf.length;
  return [buf.toString('utf8', off, end), end + 1];
}

async function a2sServer(address, timeout = 4000) {
  const i = address.lastIndexOf(':');
  const host = address.slice(0, i), port = Number(address.slice(i + 1));
  const base = Buffer.from('\xFF\xFF\xFF\xFFTSource Engine Query\0', 'latin1');
  let info = await a2sRequest(host, port, base, timeout);
  if (info[0] === 0x41) info = await a2sRequest(host, port, Buffer.concat([base, info.subarray(1, 5)]), timeout);
  if (info[0] !== 0x49) throw new Error('A2S: unerwartete Antwort');
  let off = 2, name;
  [name, off] = readCString(info, off);
  for (let k = 0; k < 3; k++) off = readCString(info, off)[1]; // map, folder, game
  off += 2; // app id
  let players = info[off], max = info[off + 1];
  // Rust puts real counts (can exceed 255) into keywords as "cp<current>,mp<max>"
  try {
    off += 7; // players, max, bots, type, env, visibility, vac
    off = readCString(info, off)[1]; // version
    const edf = info[off++];
    if (edf & 0x80) off += 2;
    if (edf & 0x10) off += 8;
    if (edf & 0x40) off = readCString(info, off + 2)[1];
    if (edf & 0x20) {
      const kw = readCString(info, off)[0];
      const cp = kw.match(/(?:^|,)cp(\d+)/), mp = kw.match(/(?:^|,)mp(\d+)/);
      if (cp) players = Number(cp[1]);
      if (mp) max = Number(mp[1]);
    }
  } catch { /* keep byte counts */ }

  let list = null; // [{name, secs}] or null when the server hides it
  try {
    const p = await a2sChallenged(host, port, Buffer.from([0xFF, 0xFF, 0xFF, 0xFF, 0x55]), Buffer.from([0xFF, 0xFF, 0xFF, 0xFF]));
    if (p[0] === 0x44) {
      list = [];
      let o = 2;
      for (let k = 0; k < p[1] && o < p.length; k++) {
        let pname;
        [pname, o] = readCString(p, o + 1);
        const secs = o + 8 <= p.length ? Math.round(p.readFloatLE(o + 4)) : 0;
        o += 8; // score + duration
        if (pname) list.push({ name: pname, secs });
      }
    }
  } catch { /* server hides player list */ }
  return { up: true, players, max, name, list };
}

// "connect host:gameport" -> find the A2S query port (Rust: often game+1 or game+5)
async function findQueryPort(host, gamePort) {
  const tries = [...new Set([gamePort, gamePort + 1, gamePort + 5, gamePort + 2, 28015, 28016, 28017])];
  for (const p of tries) {
    try { await a2sServer(`${host}:${p}`, 2000); return p; } catch { /* try next */ }
  }
  return null;
}

// ---------- polling ----------
// invisible = Steam says offline, but the player is seen on a server (Steam "invisible" mode)
// private = profile not public and Steam says offline: Steam hides the real status, so no info
const rank = { invisible: 3, ingame: 3, online: 2, offline: 1, private: 0.5, unknown: 0 };
let polling = false, lastPoll = 0, lastPollErrors = [];
let current = null, again = false;

// One poll at a time; a request during a running poll queues exactly one more run.
function pollAll() {
  if (current) { again = true; return current; }
  current = (async () => { do { again = false; await pollOnce(); } while (again); })().finally(() => { current = null; });
  return current;
}

async function pollOnce() {
  polling = true;
  const ts = now();
  const errors = [];
  try {
    // servers
    const serverLists = new Map();
    const serverIps = new Map(); // server id -> "ip:gameport" for matching Steam's gameserverip
    for (const s of db.prepare('SELECT * FROM servers').all()) {
      if (s.connect) {
        const i = s.connect.lastIndexOf(':');
        try { serverIps.set(s.id, `${(await dns.lookup(s.connect.slice(0, i))).address}:${s.connect.slice(i + 1)}`); } catch { /* dns failed */ }
      }
      let r = null;
      try { if (s.address) r = await a2sServer(s.address); }
      catch (e) { errors.push(`Server ${s.name || s.address}: ${e.message}`); }
      const status = r ? (r.up ? 'up' : 'down') : 'down';
      lastLists.set(s.id, r?.list ?? null);
      if (r?.list) serverLists.set(s.id, r.list.map(x => x.name.toLowerCase()));
      db.prepare('INSERT OR IGNORE INTO samples VALUES (?,?,?,?,?,?)').run(ts, 'server', s.id, status, r?.players ?? 0, r ? String(r.max) : '');
      db.prepare("UPDATE servers SET last_status=?, last_players=?, last_max=?, name=COALESCE(NULLIF(name,''),?) WHERE id=?")
        .run(status, r?.players ?? 0, r?.max ?? 0, r?.name ?? '', s.id);
    }

    killSamples();
    // players
    const players = db.prepare('SELECT * FROM players').all();
    let steam = new Map();
    try { steam = await steamStatuses(players.filter(p => p.steam_id).map(p => p.steam_id)); }
    catch (e) { errors.push(`Steam: ${e.message}`); }

    for (const p of players) {
      const src = {};
      const st = steam.get(p.steam_id);
      if (p.steam_id) src.steam = st?.status ?? 'unknown';
      if (st?.name) db.prepare('UPDATE players SET name=?, avatar=? WHERE id=?').run(st.name, st.avatar || p.avatar, p.id);
      const info = st?.info || '';

      if (p.server_id) {
        const list = serverLists.get(p.server_id);
        const names = [st?.name || p.name, p.alias].filter(Boolean).map(n => n.toLowerCase());
        if (list) src.server = names.some(n => list.includes(n)) ? 'ingame' : 'offline';
        else if (st?.gameserver && serverIps.has(p.server_id)) src.server = st.gameserver === serverIps.get(p.server_id) ? 'ingame' : 'offline';
        else if (!p.steam_id) src.server = 'unknown'; // name-only player on a server that hides its list
      }

      let status = Object.values(src).reduce((a, b) => (rank[b] > rank[a] ? b : a), 'unknown');
      if (src.steam === 'offline' && src.server === 'ingame') status = 'invisible';
      const detail = Object.entries(src).map(([k, v]) => `${k}:${v}${k === 'steam' && st?.private && v !== 'private' ? ' (Profil privat)' : ''}`).join(' ') + (info ? ` | ${info}` : '');
      db.prepare('INSERT OR IGNORE INTO samples VALUES (?,?,?,?,?,?)').run(ts, 'player', p.id, status, rank[status], detail);
      if (status !== p.last_status) {
        // notify only when the player really flips between online and not online (skip failed lookups)
        if (p.notify && p.last_status && status !== 'unknown' && ON.has(status) !== ON.has(p.last_status))
          notify(`${p.name} ist ${ON.has(status) ? 'online' : 'nicht mehr online'}`, `${STATUS_TEXT[status] || status} · ${detail}`);
        if (p.last_status) db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?,?)').run(ts, p.id, p.last_status, status, detail);
        db.prepare('UPDATE players SET last_status=?, last_change=? WHERE id=?').run(status, ts, p.id);
      }
      db.prepare('UPDATE players SET last_detail=? WHERE id=?').run(detail, p.id);
    }
  } finally {
    polling = false;
    lastPoll = ts;
    lastPollErrors = errors;
    if (errors.length) console.log(new Date().toISOString(), 'poll errors:', errors.join(' ; '));
  }
}

// Desktop notification: Windows toast via built-in Windows PowerShell (no install), notify-send on Linux.
// Title/body go in through env vars, so player names can never break the script.
const TOAST_PS = '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;' +
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;' +
  '$x = New-Object Windows.Data.Xml.Dom.XmlDocument;' +
  '$x.LoadXml("<toast><visual><binding template=\x27ToastGeneric\x27><text></text><text></text></binding></visual></toast>");' +
  '$t = $x.GetElementsByTagName("text"); $t.Item(0).AppendChild($x.CreateTextNode($env:T_TITLE)) > $null; $t.Item(1).AppendChild($x.CreateTextNode($env:T_BODY)) > $null;' +
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe").Show([Windows.UI.Notifications.ToastNotification]::new($x))';
function notify(title, body) {
  const done = e => e && console.error('notify:', e.message);
  if (process.platform === 'win32') execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', TOAST_PS], { env: { ...process.env, T_TITLE: title, T_BODY: body }, windowsHide: true }, done);
  else execFile('notify-send', [title, body], done);
}
const STATUS_TEXT = { online: 'online, aber kein Rust', ingame: 'in Rust', invisible: 'unsichtbar, aber auf Server', offline: 'nicht online gesehen', private: 'keine Info (Profil privat)' };
const ON = new Set(['online', 'ingame', 'invisible']);

let timer = null;
function schedule() {
  clearInterval(timer);
  const min = Math.max(1, Number(getSetting('interval_min', '5')) || 5);
  timer = setInterval(() => pollAll().catch(e => console.error(e)), min * 60000);
}

// ---------- GitHub sync ----------
// All data lives in one JSON file in a GitHub repo. Each sync: pull file, merge into local DB
// (new players/servers/groups/history only if the matching checkbox is on), then push the merged
// local state if it differs. Entities are matched across PCs by stable keys, not by local ids.
// ponytail: whole file each sync and deletions are not synced; split per month if the file gets big.
db.exec(`
DELETE FROM samples WHERE rowid NOT IN (SELECT MIN(rowid) FROM samples GROUP BY kind, ref_id, ts);
DELETE FROM events WHERE rowid NOT IN (SELECT MIN(rowid) FROM events GROUP BY player_id, ts, new);
CREATE UNIQUE INDEX IF NOT EXISTS samples_uniq ON samples (kind, ref_id, ts);
CREATE UNIQUE INDEX IF NOT EXISTS events_uniq ON events (player_id, ts, new);
-- old versions stored private profiles as offline; Steam hides their status, so they mean no info
UPDATE samples SET status='private', value=0.5, detail=replace(detail, 'steam:offline (Profil privat)', 'steam:private')
  WHERE kind='player' AND status='offline' AND detail LIKE 'steam:offline (Profil privat)%' AND detail NOT LIKE '%server:offline%';
UPDATE players SET last_status='private', last_detail=replace(last_detail, 'steam:offline (Profil privat)', 'steam:private')
  WHERE last_status='offline' AND last_detail LIKE 'steam:offline (Profil privat)%' AND last_detail NOT LIKE '%server:offline%';
`);
let syncState = { last: 0, ok: null, message: 'noch nicht synchronisiert', user: '' };
let syncTimer = null, syncing = false;
const syncOpt = k => getSetting(k, '1') === '1';

function ghHeaders(extra = {}) {
  return { Authorization: `Bearer ${getSetting('gh_token')}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'player-tracker', ...extra };
}
async function gh(method, url, body, accept = 'application/vnd.github+json') {
  const res = await fetch(`${process.env.GH_API || 'https://api.github.com'}${url}`, { // GH_API: test override
    method, headers: ghHeaders({ Accept: accept, ...(body ? { 'Content-Type': 'application/json' } : {}) }),
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return accept.includes('raw') ? res.text() : res.json();
}

const playerKey = (p, connectById) => p.steam_id ? `steam:${p.steam_id}` : `name:${(p.alias || p.name || '').toLowerCase()}@${connectById.get(p.server_id) || ''}`;

function exportData() {
  const servers = db.prepare('SELECT id, name, address, connect FROM servers').all();
  const connectById = new Map(servers.map(s => [s.id, s.connect || s.address]));
  const groups = db.prepare('SELECT id, name FROM groups').all();
  const groupName = new Map(groups.map(g => [g.id, g.name]));
  const members = db.prepare('SELECT * FROM group_members').all();
  const players = db.prepare('SELECT * FROM players').all();
  const keyById = new Map(players.map(p => [p.id, playerKey(p, connectById)]));
  const samples = {}, events = {};
  for (const r of db.prepare('SELECT kind, ref_id, ts, status, value FROM samples ORDER BY ts').all()) {
    const k = r.kind === 'player' ? keyById.get(r.ref_id) && `p|${keyById.get(r.ref_id)}` : connectById.get(r.ref_id) && `s|${connectById.get(r.ref_id)}`;
    if (k) (samples[k] ??= []).push(r.kind === 'player' ? [r.ts, r.status] : [r.ts, r.status, r.value]);
  }
  for (const e of db.prepare('SELECT * FROM events ORDER BY ts').all()) {
    const k = keyById.get(e.player_id);
    if (k) (events[k] ??= []).push([e.ts, e.old, e.new, e.detail]);
  }
  const sortBy = (a, f) => a.sort((x, y) => f(x).localeCompare(f(y)));
  return {
    version: 1,
    servers: sortBy(servers.map(s => ({ connect: s.connect || s.address, address: s.address, name: s.name })), s => s.connect),
    groups: groups.map(g => g.name).sort(),
    players: sortBy(players.map(p => ({
      key: keyById.get(p.id), steam_id: p.steam_id, alias: p.alias, name: p.name, server: connectById.get(p.server_id) || null,
      groups: members.filter(m => m.player_id === p.id).map(m => groupName.get(m.group_id)).filter(Boolean).sort(),
    })), p => p.key),
    samples, events,
  };
}

function importData(d) {
  const added = { players: 0, servers: 0, groups: 0, samples: 0 };
  db.exec('BEGIN');
  try {
    const serverId = new Map(db.prepare('SELECT id, connect, address FROM servers').all().map(s => [s.connect || s.address, s.id]));
    for (const s of d.servers || []) {
      if (serverId.has(s.connect) || !syncOpt('sync_servers')) continue;
      const r = db.prepare('INSERT INTO servers (name, address, connect, created) VALUES (?,?,?,?)').run(s.name || '', s.address, s.connect, now());
      serverId.set(s.connect, Number(r.lastInsertRowid)); added.servers++;
    }
    const groupId = new Map(db.prepare('SELECT id, name FROM groups').all().map(g => [g.name, g.id]));
    for (const name of d.groups || []) {
      if (groupId.has(name) || !syncOpt('sync_groups')) continue;
      groupId.set(name, Number(db.prepare('INSERT INTO groups (name, created) VALUES (?,?)').run(name, now()).lastInsertRowid)); added.groups++;
    }
    const connectById = new Map([...serverId].map(([c, id]) => [id, c]));
    const playerId = new Map(db.prepare('SELECT * FROM players').all().map(p => [playerKey(p, connectById), p.id]));
    for (const p of d.players || []) {
      if (!playerId.has(p.key) && syncOpt('sync_players')) {
        const r = db.prepare('INSERT INTO players (steam_id, name, alias, server_id, created) VALUES (?,?,?,?,?)')
          .run(p.steam_id, p.name, p.alias, serverId.get(p.server) ?? null, now());
        playerId.set(p.key, Number(r.lastInsertRowid)); added.players++;
      }
      const id = playerId.get(p.key);
      if (id && syncOpt('sync_groups'))
        for (const g of p.groups || []) if (groupId.has(g)) db.prepare('INSERT OR IGNORE INTO group_members VALUES (?,?)').run(groupId.get(g), id);
    }
    if (syncOpt('sync_history')) {
      const ins = db.prepare('INSERT OR IGNORE INTO samples VALUES (?,?,?,?,?,?)');
      for (const [k, rows] of Object.entries(d.samples || {})) {
        const [kind, key] = [k.slice(0, 1), k.slice(2)];
        const id = kind === 'p' ? playerId.get(key) : serverId.get(key);
        if (!id) continue;
        for (const r of rows) {
          const res = kind === 'p' ? ins.run(r[0], 'player', id, r[1], rank[r[1]] ?? 0, 'sync') : ins.run(r[0], 'server', id, r[1], r[2], 'sync');
          added.samples += Number(res.changes);
        }
      }
      const insE = db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?,?)');
      for (const [key, rows] of Object.entries(d.events || {})) {
        const id = playerId.get(key);
        if (id) for (const e of rows) insE.run(e[0], id, e[1], e[2], e[3]);
      }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return added;
}

async function syncNow() {
  const repo = getSetting('gh_repo'), token = getSetting('gh_token');
  if (!repo || !token) throw new Error('GitHub-Token und Repo in den Einstellungen eintragen');
  if (syncing) return syncState;
  syncing = true;
  try {
    const path = `/repos/${repo}/contents/${encodeURIComponent(getSetting('gh_path', 'tracker-sync.json'))}`;
    const meta = await gh('GET', path);
    let added = null, remoteText = null;
    if (meta) {
      remoteText = await gh('GET', path, null, 'application/vnd.github.raw+json');
      added = importData(JSON.parse(remoteText));
    }
    const text = JSON.stringify(exportData());
    let pushed = false;
    if (text !== remoteText) {
      await gh('PUT', path, { message: `tracker sync ${new Date().toISOString()}`, content: Buffer.from(text).toString('base64'), ...(meta ? { sha: meta.sha } : {}) });
      pushed = true;
    }
    const a = added ? `neu: ${added.players} Spieler, ${added.servers} Server, ${added.groups} Gruppen, ${added.samples} Messungen` : 'Datei neu angelegt';
    syncState = { ...syncState, last: now(), ok: true, message: `${a}${pushed ? ' · hochgeladen' : ' · nichts hochzuladen'}` };
  } catch (e) {
    syncState = { ...syncState, last: now(), ok: false, message: e.message };
  } finally { syncing = false; }
  return syncState;
}

function scheduleSync() {
  clearInterval(syncTimer);
  if (!getSetting('gh_token') || !getSetting('gh_repo') || !syncOpt('sync_enabled')) return;
  const min = Math.max(1, Number(getSetting('sync_interval_min', '15')) || 15);
  syncTimer = setInterval(() => syncNow().catch(() => {}), min * 60000);
}

// ---------- Rust deaths (reads the game's own log file) ----------
// Rust writes "You died: killed by NAME (STEAMID)" and the combatlog table into output_log.txt.
// We only read that text file; the game process is never touched, so anticheat has nothing to see.
db.exec(`CREATE TABLE IF NOT EXISTS deaths (ts INTEGER PRIMARY KEY, cause TEXT, killer TEXT, killer_steam TEXT, server TEXT, combat TEXT)`);
// printpos output: death position (first one shortly after a death) or a waypoint (any other time)
try { db.exec('ALTER TABLE deaths ADD COLUMN pos TEXT'); } catch { /* column exists */ }
db.exec('CREATE TABLE IF NOT EXISTS waypoints (ts INTEGER, x REAL, y REAL, z REAL, server TEXT, note TEXT, hidden INTEGER DEFAULT 0, PRIMARY KEY (ts, x, z))');
try { db.exec('ALTER TABLE deaths ADD COLUMN alive_at INTEGER'); } catch { /* column exists */ } // first proof of the new life
const POS_AFTER_DEATH = 60; // seconds after a death in which printpos can count as the death position
const POS_SURE = 10;        // pressed this fast and no sign of a new life: "sicher", later: "unsicher"
const DEATH_SLACK = 2;      // log timestamps are whole seconds
const POS_DUP = { secs: 15, meters: 5 }; // repeated presses: same spot shortly after counts once
const DEFAULT_RUST_LOG = process.platform === 'win32' ? 'C:/Program Files (x86)/Steam/steamapps/common/Rust/output_log.txt' : '';
const rustLogPath = () => getSetting('rust_log', DEFAULT_RUST_LOG);
let logPos = 0, logRest = '', logServer = '', logCombat = null, logFile = '', logTs = 0;

// one combatlog table row, sliced by the header's column positions
function parseCombatRow(cols, line) {
  const r = {};
  cols.forEach((c, i) => { r[c.name] = line.slice(c.at, cols[i + 1]?.at ?? line.length).trim(); });
  return r;
}

function handleLogLine(line) {
  const m = line.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z)\|[^|]*\|(.*)$/);
  if (!m) {
    // console output may come without a timestamp: use the last one seen
    const p = parsePos(line);
    if (p) { finishCombat(); if (logTs) handlePos(logTs, p); return; }
    // combatlog rows have no timestamp; collect them while a table is open
    if (logCombat && /^\d+(\.\d+)?s\s/.test(line)) logCombat.rows.push(parseCombatRow(logCombat.cols, line));
    else if (logCombat && line.trim() === '') finishCombat();
    return;
  }
  finishCombat();
  const ts = Math.floor(Date.parse(m[1]) / 1000), msg = m[2];
  logTs = ts;
  let x;
  const p = parsePos(msg);
  if (p) handlePos(ts, p);
  else if ((x = msg.match(/^Connecting: (\S+)/))) logServer = x[1];
  else if ((x = msg.match(/^You died: (?:killed by )?(.+?)(?: \((\d{17})\))?\s*$/))) {
    const cause = x[2] ? 'player' : x[1];
    const killer = x[2] ? x[1].replace(/[\u200b]/g, '') : null;
    const r = db.prepare('INSERT OR IGNORE INTO deaths (ts, cause, killer, killer_steam, server) VALUES (?,?,?,?,?)')
      .run(ts, cause, killer, x[2] || null, logServer || null);
    if (x[2] && r.changes) { autoTrackKiller(x[2], killer); killSamples(); } // only new deaths, so deleted players stay deleted after a restart
  } else if (msg.startsWith('time ') && msg.includes('attacker') && msg.includes('target')) {
    const cols = [...msg.matchAll(/\S+/g)].map(c => ({ name: c[0], at: c.index }));
    logCombat = { ts, cols, rows: [] };
  }
}

// "(123.45, 6.78, -901.23)" as printed by printpos; world coords: x east, z north, y height
function parsePos(text) {
  const m = text.trim().match(/^\(?\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s*\)?$/);
  return m ? { x: +m[1], y: +m[2], z: +m[3] } : null;
}

// Death position vs. waypoint. All of this is idempotent: re-reading the log after a restart
// and pressing the bind several times change nothing.
// - Within POS_AFTER_DEATH after the newest death the first press decides, later presses are ignored:
//   proof of a new life before the press (see finishCombat) -> rejected, not a death position;
//   otherwise stored as death position, "sure" only if pressed within POS_SURE.
// - Later: a waypoint, unless the previous waypoint is the same spot a few seconds earlier.
function handlePos(ts, p) {
  const d = db.prepare('SELECT ts, pos, alive_at FROM deaths WHERE ts <= ? ORDER BY ts DESC LIMIT 1').get(ts);
  if (d && ts - d.ts <= POS_AFTER_DEATH) {
    if (d.pos) return;
    const alive = d.alive_at != null && d.alive_at <= ts;
    const pos = alive ? { rejected: 'neues Leben', ts } : { ...p, ts, sure: ts - d.ts <= POS_SURE };
    db.prepare('UPDATE deaths SET pos=? WHERE ts=?').run(JSON.stringify(pos), d.ts);
    return;
  }
  const w = db.prepare('SELECT ts, x, z FROM waypoints WHERE ts <= ? ORDER BY ts DESC LIMIT 1').get(ts);
  if (w && ts - w.ts <= POS_DUP.secs && Math.hypot(w.x - p.x, w.z - p.z) <= POS_DUP.meters) return;
  db.prepare('INSERT OR IGNORE INTO waypoints (ts, x, y, z, server) VALUES (?,?,?,?,?)').run(ts, p.x, p.y, p.z, logServer || null);
}

// A kill on you proves the killer was in-game at that moment: store it as an ingame sample (idempotent, also backfills old deaths)
function killSamples() {
  db.prepare("INSERT OR IGNORE INTO samples SELECT d.ts, 'player', p.id, 'ingame', 3, 'kill: hat dich getötet' FROM deaths d JOIN players p ON p.steam_id = d.killer_steam").run();
}

// Every player who kills you gets tracked automatically (no group).
function autoTrackKiller(steamId, name) {
  if (getSetting('auto_track_killers', '1') !== '1') return;
  if (db.prepare('SELECT 1 FROM players WHERE steam_id=?').get(steamId)) return;
  const srv = logServer && db.prepare('SELECT id FROM servers WHERE connect=? OR address=?').get(logServer, logServer);
  db.prepare('INSERT INTO players (steam_id, name, server_id, created) VALUES (?,?,?,?)').run(steamId, name, srv?.id ?? null, now());
}

// Combatlog -> deaths. Every row gets an absolute time from the "time" column (seconds ago), so each hit
// belongs to exactly one life: (previous death, this death]. Safe for every order of pressing:
//  A) dead, spamming: the same hits again are recognised as duplicates, nothing doubles
//  B) pressed dead, respawned, pressed again: hits after the death belong to the new life, not to it
//  C) never pressed while dead, respawned, pressed later: hits before the death still go to it
//  D) died twice (two killers), pressed only afterwards: the table is split, each death gets its own hits;
//     if the table only holds part of them, later tables add the missing ones (union, not replace)
// A row after a death (you were hit or hit something) proves the new life: stored as alive_at, and a death
// position pressed at or after that moment is rejected (it was the respawn spot, not the death spot).
const HIT_DUP_SECS = 1.5; // the same hit seen in two tables: times differ only by rounding
const hitKey = h => [h.attacker, h.weapon, h.area, h.old_hp, h.new_hp, h.info].join('|');
function mergeHits(old, add) {
  const out = [...old];
  for (const h of add)
    if (!out.some(o => hitKey(o) === hitKey(h) && (o.at == null || Math.abs(o.at - h.at) <= HIT_DUP_SECS))) out.push(h);
  return out.sort((x, y) => (x.at ?? 0) - (y.at ?? 0)).slice(-60);
}

function finishCombat() {
  if (!logCombat) return;
  const c = logCombat; logCombat = null;
  const rows = c.rows.map(r => ({ ...r, at: c.ts - parseFloat(r.time) })).filter(r => Number.isFinite(r.at));
  if (!rows.length) return;
  const deaths = db.prepare('SELECT ts, combat, pos, alive_at FROM deaths WHERE ts <= ? AND ts >= ? ORDER BY ts').all(c.ts, c.ts - 900);
  if (!deaths.length) return;
  let prevTs = db.prepare('SELECT ts FROM deaths WHERE ts < ? ORDER BY ts DESC LIMIT 1').get(deaths[0].ts)?.ts ?? -Infinity;

  deaths.forEach((d, i) => {
    const nextTs = deaths[i + 1]?.ts ?? Infinity;
    // hits on you in this life
    const own = rows.filter(r => r.target === 'you' && r.attacker !== 'you' && r.at > prevTs + DEATH_SLACK && r.at <= d.ts + DEATH_SLACK);
    if (own.length) {
      let old = []; try { old = d.combat ? JSON.parse(d.combat) : []; } catch {}
      const merged = mergeHits(old, own);
      if (merged.length !== old.length) db.prepare('UPDATE deaths SET combat=? WHERE ts=?').run(JSON.stringify(merged), d.ts);
    }
    // proof of the life after this death
    const life = rows.filter(r => (r.target === 'you' || r.attacker === 'you') && r.at > d.ts + DEATH_SLACK && r.at <= nextTs + DEATH_SLACK);
    if (life.length) {
      const aliveAt = Math.floor(Math.min(...life.map(r => r.at)));
      if (d.alive_at == null || aliveAt < d.alive_at) {
        db.prepare('UPDATE deaths SET alive_at=? WHERE ts=?').run(aliveAt, d.ts);
        let pos = null; try { pos = JSON.parse(d.pos); } catch {}
        if (pos && !pos.rejected && pos.ts >= aliveAt)
          db.prepare('UPDATE deaths SET pos=? WHERE ts=?').run(JSON.stringify({ rejected: 'neues Leben', ts: pos.ts }), d.ts);
      }
    }
    prevTs = d.ts;
  });
}

function readRustLog() {
  const file = rustLogPath();
  if (!file) return;
  let st;
  try { st = fs.statSync(file); } catch { return; }
  if (file !== logFile || st.size < logPos) { logFile = file; logPos = 0; logRest = ''; logServer = ''; } // new game session rewrote the file
  if (st.size === logPos) return;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(st.size - logPos, 20e6));
    fs.readSync(fd, buf, 0, buf.length, logPos);
    logPos += buf.length;
    const lines = (logRest + buf.toString('utf8')).split(/\r?\n/);
    logRest = lines.pop();
    for (const l of lines) handleLogLine(l);
  } finally { fs.closeSync(fd); }
}
setInterval(() => { try { readRustLog(); } catch (e) { console.error('rust log:', e.message); } }, 10000);

// ---------- API ----------
function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readBody(req) {
  let data = '';
  for await (const c of req) { data += c; if (data.length > 1e6) throw new Error('body too large'); }
  return data ? JSON.parse(data) : {};
}

function state() {
  return {
    // last_seen: latest moment with proof of activity (Steam online/in-game, seen on server, or a kill on you)
    players: db.prepare(`SELECT p.*, a.ts AS last_seen, a.detail AS last_seen_detail,
      (SELECT MAX(ts) FROM deaths WHERE killer_steam = p.steam_id) AS last_killed FROM players p
      LEFT JOIN samples a ON a.rowid = (SELECT rowid FROM samples WHERE kind='player' AND ref_id=p.id AND status IN ('online','ingame','invisible') ORDER BY ts DESC LIMIT 1)
      ORDER BY p.name COLLATE NOCASE`).all(),
    servers: db.prepare('SELECT * FROM servers ORDER BY name COLLATE NOCASE').all(),
    groups: db.prepare('SELECT * FROM groups ORDER BY name COLLATE NOCASE').all(),
    members: db.prepare('SELECT * FROM group_members').all(),
    bases: db.prepare('SELECT * FROM bases ORDER BY created').all(),
    settings: {
      steam_key_set: !!getSetting('steam_key'),
      interval_min: Number(getSetting('interval_min', '5')),
      gh_token_set: !!getSetting('gh_token'), gh_user: getSetting('gh_user'), gh_repo: getSetting('gh_repo'),
      gh_path: getSetting('gh_path', 'tracker-sync.json'), sync_interval_min: Number(getSetting('sync_interval_min', '15')),
      sync_enabled: syncOpt('sync_enabled'), sync_players: syncOpt('sync_players'), sync_servers: syncOpt('sync_servers'),
      sync_groups: syncOpt('sync_groups'), sync_history: syncOpt('sync_history'),
      rust_log: rustLogPath(),
    },
    sync: syncState,
    poll: { lastPoll, polling, errors: lastPollErrors },
  };
}

const inList = ids => ids.map(() => '?').join(',');
function samplesFor(kind, ids, since) {
  if (!ids.length) return [];
  return db.prepare(`SELECT ts, ref_id, status, value FROM samples WHERE kind=? AND ref_id IN (${inList(ids)}) AND ts>=? ORDER BY ts`)
    .all(kind, ...ids, since);
}

const routes = {
  'GET /api/state': () => state(),

  'POST /api/players': async (b) => {
    let steamId = null;
    if (b.steam?.trim()) steamId = await resolveSteamId(b.steam);
    if (!steamId && !(b.alias && b.server_id)) throw new Error('Steam-Profil oder Ingame-Name + Server nötig');
    const r = db.prepare('INSERT INTO players (steam_id, name, alias, server_id, created) VALUES (?,?,?,?,?)')
      .run(steamId, steamId || b.alias, b.alias || null, b.server_id || null, now());
    const id = Number(r.lastInsertRowid);
    if (b.group_id) db.prepare('INSERT OR IGNORE INTO group_members VALUES (?,?)').run(b.group_id, id);
    pollAll().catch(() => {});
    return { id };
  },
  'PUT /api/players/:id': (b, id) => {
    db.prepare('UPDATE players SET alias=?, server_id=? WHERE id=?').run(b.alias || null, b.server_id || null, id);
    if (Array.isArray(b.groups)) { // full list of group ids this player belongs to
      db.prepare('DELETE FROM group_members WHERE player_id=?').run(id);
      for (const g of b.groups) db.prepare('INSERT OR IGNORE INTO group_members VALUES (?,?)').run(Number(g), id);
    }
    return { ok: true };
  },
  'POST /api/players/:id/notify': (b, id) => { db.prepare('UPDATE players SET notify=? WHERE id=?').run(b.on ? 1 : 0, id); return { ok: true }; },
  'POST /api/notify-test': () => { notify('Player Tracker', 'Test: Benachrichtigungen funktionieren.'); return { ok: true }; },
  'DELETE /api/players/:id': (b, id) => {
    for (const t of ['DELETE FROM players WHERE id=?', 'DELETE FROM group_members WHERE player_id=?', "DELETE FROM samples WHERE kind='player' AND ref_id=?", 'DELETE FROM events WHERE player_id=?'])
      db.prepare(t).run(id);
    return { ok: true };
  },

  // b.connect: "connect host:gameport" as shown in Rust (F1 console); b.query: optional query port override
  'POST /api/servers': async (b) => {
    const m = (b.connect || '').trim().replace(/^(client\.)?connect\s+/i, '').match(/^([\w.-]+):(\d+)$/);
    if (!m) throw new Error('Connect-Adresse angeben, z.B. connect host:28015');
    const qp = Number(b.query) || await findQueryPort(m[1], Number(m[2]));
    if (!qp) throw new Error('Server antwortet auf keinem üblichen Query-Port. Query-Port manuell angeben.');
    const r = db.prepare('INSERT INTO servers (name, address, connect, created) VALUES (?,?,?,?)')
      .run(b.name || '', `${m[1]}:${qp}`, `${m[1]}:${m[2]}`, now());
    pollAll().catch(() => {});
    return { id: Number(r.lastInsertRowid) };
  },
  'GET /api/servers/:id/players': (b, id) => ({ list: lastLists.has(id) ? lastLists.get(id) : null, polled: lastLists.has(id) }),
  'DELETE /api/servers/:id': (b, id) => {
    db.prepare('DELETE FROM servers WHERE id=?').run(id);
    db.prepare("DELETE FROM samples WHERE kind='server' AND ref_id=?").run(id);
    db.prepare('UPDATE players SET server_id=NULL WHERE server_id=?').run(id);
    return { ok: true };
  },

  'POST /api/groups': (b) => {
    if (!b.name?.trim()) throw new Error('Name nötig');
    return { id: Number(db.prepare('INSERT INTO groups (name, created) VALUES (?,?)').run(b.name.trim(), now()).lastInsertRowid) };
  },
  'DELETE /api/groups/:id': (b, id) => {
    db.prepare('DELETE FROM groups WHERE id=?').run(id);
    db.prepare('DELETE FROM group_members WHERE group_id=?').run(id);
    db.prepare('DELETE FROM bases WHERE group_id=?').run(id);
    return { ok: true };
  },
  'POST /api/groups/:id/bases': (b, id) => {
    const grid = String(b.grid || '').trim().toUpperCase();
    if (!/^[A-Z]{1,2}[0-9]{1,2}$/.test(grid)) throw new Error('Grid wie auf der Rust-Karte angeben, z. B. L21');
    db.prepare('INSERT INTO bases (group_id, grid, size, note, created) VALUES (?,?,?,?,?)').run(id, grid, String(b.size || '').trim().slice(0, 40), String(b.note || '').trim().slice(0, 200), now());
    return { ok: true };
  },
  // waypoints are only hidden, not deleted: re-reading the log after a restart must not bring them back
  'PUT /api/waypoints/:id': (b, id) => { db.prepare('UPDATE waypoints SET note=? WHERE rowid=?').run(String(b.note || '').trim().slice(0, 200), id); return { ok: true }; },
  'DELETE /api/waypoints/:id': (b, id) => { db.prepare('UPDATE waypoints SET hidden=1 WHERE rowid=?').run(id); return { ok: true }; },
  'DELETE /api/bases/:id': (b, id) => { db.prepare('DELETE FROM bases WHERE id=?').run(id); return { ok: true }; },
  'POST /api/groups/:id/members': (b, id) => {
    db.prepare('INSERT OR IGNORE INTO group_members VALUES (?,?)').run(id, Number(b.player_id));
    return { ok: true };
  },
  'DELETE /api/groups/:id/members/:pid': (b, id, pid) => {
    db.prepare('DELETE FROM group_members WHERE group_id=? AND player_id=?').run(id, pid);
    return { ok: true };
  },

  'POST /api/settings': async (b) => {
    if (b.steam_key !== undefined) setSetting('steam_key', b.steam_key.trim());
    if (b.interval_min) { setSetting('interval_min', Math.max(1, Number(b.interval_min))); schedule(); }
    if (b.gh_token !== undefined) {
      setSetting('gh_token', b.gh_token.trim());
      const u = b.gh_token.trim() ? await gh('GET', '/user') : null; // "login": verify token, remember user name
      setSetting('gh_user', u?.login || '');
    }
    if (b.gh_repo !== undefined) {
      const repo = b.gh_repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$|\/$/g, '');
      if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Repo als besitzer/name angeben');
      setSetting('gh_repo', repo);
    }
    if (b.gh_path) setSetting('gh_path', b.gh_path.trim());
    if (b.rust_log !== undefined) { setSetting('rust_log', b.rust_log.trim()); readRustLog(); }
    if (b.sync_interval_min) setSetting('sync_interval_min', Math.max(1, Number(b.sync_interval_min)));
    for (const k of ['sync_enabled', 'sync_players', 'sync_servers', 'sync_groups', 'sync_history'])
      if (b[k] !== undefined) setSetting(k, b[k] ? '1' : '0');
    scheduleSync();
    return { ok: true };
  },
  'POST /api/sync': () => syncNow(),
  'GET /api/deaths': () => {
    readRustLog();
    const file = rustLogPath();
    return { file, found: !!file && fs.existsSync(file), deaths: db.prepare('SELECT * FROM deaths ORDER BY ts DESC').all().map(d => ({ ...d, combat: d.combat ? JSON.parse(d.combat) : null, pos: (p => p && !p.rejected ? p : null)(d.pos ? JSON.parse(d.pos) : null) })),
      waypoints: db.prepare('SELECT rowid AS id, ts, x, y, z, server, note FROM waypoints WHERE hidden = 0 ORDER BY ts DESC').all() };
  },
  'POST /api/poll': async () => { await pollAll(); return state().poll; },

  // ?kind=player|server|group&id=..&days=..
  'GET /api/data': (b, _a, _b, url) => {
    const kind = url.searchParams.get('kind');
    const id = Number(url.searchParams.get('id'));
    const days = Number(url.searchParams.get('days')) || 0;
    const since = days ? now() - days * 86400 : 0;
    if (kind === 'group') {
      const ids = db.prepare('SELECT player_id FROM group_members WHERE group_id=?').all(id).map(r => r.player_id);
      return {
        samples: samplesFor('player', ids, since),
        events: ids.length ? db.prepare(`SELECT * FROM events WHERE player_id IN (${inList(ids)}) ORDER BY ts DESC LIMIT 300`).all(...ids) : [],
      };
    }
    if (kind === 'server') return { samples: samplesFor('server', [id], since), events: [] };
    return {
      samples: samplesFor('player', [id], since),
      events: db.prepare('SELECT * FROM events WHERE player_id=? ORDER BY ts DESC LIMIT 300').all(id),
    };
  },
};

function matchRoute(method, pathname) {
  const segs = pathname.split('/');
  for (const key of Object.keys(routes)) {
    const [m, p] = key.split(' ');
    if (m !== method) continue;
    const ps = p.split('/');
    if (ps.length !== segs.length) continue;
    const params = [];
    if (ps.every((s, i) => s.startsWith(':') ? (params.push(Number(segs[i])), true) : s === segs[i])) return [routes[key], params];
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      const hit = matchRoute(req.method, url.pathname);
      if (!hit) return send(res, 404, { error: 'not found' });
      const body = req.method === 'GET' ? {} : await readBody(req);
      const [fn, params] = hit;
      const p = [...params];
      while (p.length < 2) p.push(undefined);
      return send(res, 200, await fn(body, ...p, url));
    }
    const file = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);
    const full = path.join(APP_DIR, 'public', file);
    if (!fs.existsSync(full)) return send(res, 404, 'not found', 'text/plain');
    const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(full)] || 'application/octet-stream';
    send(res, 200, fs.readFileSync(full), type);
  } catch (e) {
    send(res, 400, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Player Tracker läuft auf http://${HOST}:${PORT}`);
  schedule();
  scheduleSync();
  try { readRustLog(); } catch (e) { console.error('rust log:', e.message); }
  pollAll().catch(e => console.error(e)).then(() => { if (getSetting('gh_token') && getSetting('gh_repo') && syncOpt('sync_enabled')) syncNow(); });
});
