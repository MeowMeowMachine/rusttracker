// Clan dashboard: a second web server on its own port (CLAN_PORT, default 8790) for the whole clan.
// - wipe plan with phases, priorities, assignees and live check-off (Server-Sent Events)
// - team roster with role tags, Steam online status from the tracker, who has the dashboard open
// - clan kill feed incl. combatlog: every member runs public/clan-agent.ps1, which only READS Rust's
//   output_log.txt and posts the relevant lines here. The game process is never touched (anti-cheat safe).
// - farm log, timers, enemy radar from the tracker's groups, wipe info and archive
// Same SQLite database as the tracker. The tracker port also serves /api/clan/* (trusted, like the rest of it);
// the clan port serves only the clan pages and /api/clan/*, never the tracker's admin API.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createLogParser, combatSummary } = require('./rustlog');
const { PHASES, PRIORITIES, CATEGORIES, ROLES, RESOURCES, TEMPLATE } = require('./wipe-plan');
const { RustPlus, parsePairing } = require('./rustplus');
const { itemInfo } = require('./rustitems');
const { sendAlarm } = require('./alarm');
const { fetchRustStats, farmResource, COMBAT } = require('./steamstats');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clan_members (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, steam_id TEXT, avatar TEXT, tags TEXT NOT NULL DEFAULT '[]',
  focus TEXT NOT NULL DEFAULT '', created INTEGER, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS clan_wipes (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, server TEXT NOT NULL DEFAULT '', base TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', started INTEGER, ended INTEGER);
CREATE TABLE IF NOT EXISTS clan_tasks (
  id INTEGER PRIMARY KEY, wipe_id INTEGER NOT NULL, phase TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 2,
  category TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', roles TEXT NOT NULL DEFAULT '[]',
  sort INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', status_by INTEGER, status_at INTEGER,
  created INTEGER, created_by INTEGER);
CREATE INDEX IF NOT EXISTS clan_tasks_wipe ON clan_tasks (wipe_id);
CREATE TABLE IF NOT EXISTS clan_task_members (task_id INTEGER NOT NULL, member_id INTEGER NOT NULL, PRIMARY KEY (task_id, member_id));
CREATE TABLE IF NOT EXISTS clan_deaths (
  id INTEGER PRIMARY KEY, wipe_id INTEGER, member_id INTEGER NOT NULL, ts INTEGER NOT NULL, cause TEXT, killer TEXT,
  killer_steam TEXT, server TEXT, combat TEXT, weapon TEXT, area TEXT, distance REAL, hits INTEGER NOT NULL DEFAULT 0,
  killer_pid TEXT, source TEXT NOT NULL DEFAULT 'agent', note TEXT NOT NULL DEFAULT '', UNIQUE (member_id, ts));
CREATE INDEX IF NOT EXISTS clan_deaths_wipe ON clan_deaths (wipe_id, ts);
CREATE INDEX IF NOT EXISTS clan_deaths_killer ON clan_deaths (killer_steam);
CREATE TABLE IF NOT EXISTS clan_farm (
  id INTEGER PRIMARY KEY, wipe_id INTEGER, member_id INTEGER NOT NULL, ts INTEGER NOT NULL, resource TEXT NOT NULL,
  amount INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', created_by INTEGER);
CREATE INDEX IF NOT EXISTS clan_farm_wipe ON clan_farm (wipe_id, ts);
CREATE TABLE IF NOT EXISTS clan_timers (id INTEGER PRIMARY KEY, wipe_id INTEGER, title TEXT NOT NULL, ends INTEGER NOT NULL, created INTEGER, created_by INTEGER);
CREATE TABLE IF NOT EXISTS clan_activity (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, wipe_id INTEGER, member_id INTEGER, kind TEXT NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS clan_activity_wipe ON clan_activity (wipe_id, id);
CREATE TABLE IF NOT EXISTS clan_agents (
  member_id INTEGER PRIMARY KEY, last_seen INTEGER, version TEXT, log TEXT, lines INTEGER NOT NULL DEFAULT 0, deaths INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS clan_devices (
  entity_id INTEGER PRIMARY KEY, type INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '',
  value INTEGER, items TEXT, capacity INTEGER, has_protection INTEGER, protection_expiry INTEGER, error TEXT, updated INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS clan_chat (id INTEGER PRIMARY KEY, ts INTEGER, steam_id TEXT, name TEXT, message TEXT, UNIQUE (ts, steam_id, message));
CREATE TABLE IF NOT EXISTS clan_alarms (id INTEGER PRIMARY KEY, ts INTEGER, wipe_id INTEGER, source TEXT, text TEXT, test INTEGER NOT NULL DEFAULT 0, results TEXT);
CREATE TABLE IF NOT EXISTS clan_steam_stats (member_id INTEGER NOT NULL, name TEXT NOT NULL, value REAL NOT NULL, ts INTEGER, PRIMARY KEY (member_id, name));
CREATE TABLE IF NOT EXISTS clan_steam_wipe (wipe_id INTEGER NOT NULL, member_id INTEGER NOT NULL, name TEXT NOT NULL, value REAL NOT NULL, PRIMARY KEY (wipe_id, member_id, name));
`;
// columns added after the first release
const MIGRATIONS = [
  'ALTER TABLE clan_members ADD COLUMN phone TEXT', 'ALTER TABLE clan_members ADD COLUMN telegram TEXT',
  'ALTER TABLE clan_members ADD COLUMN alarm INTEGER NOT NULL DEFAULT 1', "ALTER TABLE clan_farm ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'",
];
const DEVICE_NAMES = { 1: 'Smart Switch', 2: 'Smart Alarm', 3: 'Storage Monitor' };
// "+49 151 1234-5678", "0049…" -> "+4915112345678"; null if it is no international number
const phoneNum = s => { const p = String(s || '').replace(/[\s()/.-]/g, '').replace(/^00/, '+'); return /^\+[1-9]\d{6,14}$/.test(p) ? p : null; };
const telegramName = s => { const t = String(s || '').trim(); return /^@[A-Za-z0-9_]{5,32}$/.test(t) ? t : phoneNum(t); };

const PRIO = Object.fromEntries(PRIORITIES.map(p => [p.id, p.name]));
const CAUSE_DE = { Suicide: 'Selbstmord / F1 kill', Cold: 'Kälte', Heat: 'Hitze', Hunger: 'Hunger', Thirst: 'Durst', Drowned: 'Ertrunken', Fall: 'Sturz', Bleeding: 'Verblutet', Radiation: 'Strahlung', entity: 'Objekt / NPC / Falle' };
const ON = new Set(['online', 'ingame', 'invisible']);
const AGENT_ACTIVE = 180; // s: an agent that reported within this time counts as running
const STATIC = {
  '/': ['clan.html', 'text/html; charset=utf-8'],
  '/clan.html': ['clan.html', 'text/html; charset=utf-8'],
  '/clan-app.js': ['clan-app.js', 'text/javascript; charset=utf-8'],
  '/clan.css': ['clan.css', 'text/css; charset=utf-8'],
};
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://*.steamstatic.com https://*.akamaihd.net; " +
    "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const httpError = (status, message) => Object.assign(new Error(message), { status });
const clean = (s, max = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const cleanText = (s, max = 2000) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const cleanTags = a => [...new Set((Array.isArray(a) ? a : []).map(x => clean(x, 24)).filter(Boolean))].slice(0, 12);
const J = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
const num = n => Number(n).toLocaleString('de-DE');
const dateDe = ts => new Date(ts * 1000).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const dur = s => s >= 86400 ? `${Math.round(s / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`;
const open = fn => Object.assign(fn, { open: true }); // route callable without the clan password

function startClan(ctx) {
  const { db, now, getSetting, setSetting, resolveSteamId, steamStatuses, pollAll, publicDir } = ctx;
  const q = sql => db.prepare(sql);
  db.exec(SCHEMA);
  for (const sql of MIGRATIONS) try { db.exec(sql); } catch { /* column exists */ }
  const clanName = () => getSetting('clan_name', 'Unser Clan');

  // ---------- auth: optional clan password ----------
  // Browsers log in once and get an HMAC cookie (changing the password logs everyone out);
  // the agent sends the password itself. CLAN_PASSWORD (env) wins over the one set in the tracker settings.
  const password = () => process.env.CLAN_PASSWORD || getSetting('clan_password');
  let secret = getSetting('clan_secret');
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); setSetting('clan_secret', secret); }
  const tokenFor = pw => crypto.createHmac('sha256', secret).update(`clan:${pw}`).digest('hex');
  const bufEq = (x, y) => x.length === y.length && crypto.timingSafeEqual(x, y);
  const safeEq = (a, b) => bufEq(Buffer.from(String(a)), Buffer.from(String(b)));
  function cookie(req, name) {
    for (const part of (req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return null;
  }
  function authed(req, trusted) {
    const pw = password();
    if (trusted || !pw) return true;
    const key = req.headers['x-clan-key']; // header bytes arrive as latin1
    if (key && bufEq(Buffer.from(key, 'latin1'), Buffer.from(pw))) return true;
    const c = cookie(req, 'clan_auth');
    return !!c && safeEq(c, tokenFor(pw));
  }
  const fails = new Map(); // ip -> { n, until }: at most 10 wrong passwords per 10 minutes
  const blocked = ip => { const f = fails.get(ip); return !!f && f.until > Date.now() && f.n >= 10; };
  function failed(ip) {
    const f = fails.get(ip);
    if (!f || f.until < Date.now()) fails.set(ip, { n: 1, until: Date.now() + 600000 }); else f.n++;
    if (fails.size > 5000) fails.clear();
  }

  // ---------- live updates (Server-Sent Events) ----------
  const clients = new Set(); // { res, member }
  let rev = 0;
  const emit = (event, data) => { const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.res.write(msg); };
  const presence = () => [...new Set([...clients].map(c => c.member).filter(Boolean))];
  // what: sections the clients should reload; act: activity line for the toast
  const changed = (what, act = null) => { rev++; emit('change', { rev, what: [].concat(what), activity: act }); };
  setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000).unref();

  // ---------- members ----------
  const member = id => (id ? q('SELECT * FROM clan_members WHERE id=?').get(id) : null);
  const nameOf = id => member(id)?.name || 'Jemand';
  const activeMembers = () => q('SELECT * FROM clan_members WHERE active=1').all();
  const nameTaken = (name, except) => activeMembers().some(m => m.id !== except && m.name.toLowerCase() === name.toLowerCase());
  // agent sends a SteamID64 (preferred) or the member's name
  function findMember(s) {
    s = clean(s, 80);
    if (!s) return null;
    const id = s.match(/\d{17}/)?.[0];
    return activeMembers().find(m => id ? m.steam_id === id : m.name.toLowerCase() === s.toLowerCase()) || null;
  }
  // The tracker polls every member with a Steam ID (online / in Rust); they share a "Clan: …" group there.
  function clanGroup() {
    let gid = Number(getSetting('clan_group_id')) || 0;
    if (gid && q('SELECT 1 FROM groups WHERE id=?').get(gid)) return gid;
    const name = `Clan: ${getSetting('clan_name', 'Unser Clan')}`;
    gid = q('SELECT id FROM groups WHERE name=?').get(name)?.id || Number(q('INSERT INTO groups (name, created) VALUES (?,?)').run(name, now()).lastInsertRowid);
    setSetting('clan_group_id', gid);
    return gid;
  }
  function linkTracker(m) {
    if (!m?.steam_id) return;
    let pid = q('SELECT id FROM players WHERE steam_id=?').get(m.steam_id)?.id;
    if (!pid) pid = Number(q('INSERT INTO players (steam_id, name, avatar, created) VALUES (?,?,?,?)').run(m.steam_id, m.name, m.avatar || null, now()).lastInsertRowid);
    q('INSERT OR IGNORE INTO group_members VALUES (?,?)').run(clanGroup(), pid);
    pollAll().catch(() => {});
  }
  async function steamAvatar(steam) {
    try { return (await steamStatuses([steam])).get(steam) || null; } catch { return null; }
  }

  // ---------- wipes ----------
  const openWipe = () => q('SELECT * FROM clan_wipes WHERE ended IS NULL ORDER BY id DESC LIMIT 1').get();
  const currentWipe = () => openWipe() || createWipe({}, null);
  // the wipe a moment belongs to; deaths from before the first wipe count for the first one
  function wipeAt(ts) {
    return q('SELECT * FROM clan_wipes WHERE started <= ? AND (ended IS NULL OR ended > ?) ORDER BY id DESC LIMIT 1').get(ts, ts)
      || (ts < (q('SELECT MIN(started) AS s FROM clan_wipes').get()?.s ?? 0) ? q('SELECT * FROM clan_wipes ORDER BY started LIMIT 1').get() : currentWipe());
  }
  // new wipe: archive the open one, then tasks from the template or a fresh copy of the last wipe's tasks
  function createWipe({ name, server, from }, actor) {
    const prev = openWipe();
    db.exec('BEGIN');
    try {
      if (prev) q('UPDATE clan_wipes SET ended=? WHERE id=?').run(now(), prev.id);
      const id = Number(q('INSERT INTO clan_wipes (name, server, started) VALUES (?,?,?)')
        .run(clean(name, 80) || `Wipe ${dateDe(now())}`, clean(server, 120) || prev?.server || '', now()).lastInsertRowid);
      const ins = q('INSERT INTO clan_tasks (wipe_id, phase, priority, category, title, details, roles, sort, created, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)');
      if (from === 'last' && prev) {
        for (const t of q('SELECT * FROM clan_tasks WHERE wipe_id=? ORDER BY sort, id').all(prev.id)) {
          const nid = Number(ins.run(id, t.phase, t.priority, t.category, t.title, t.details, t.roles, t.sort, now(), actor).lastInsertRowid);
          q('INSERT INTO clan_task_members SELECT ?, tm.member_id FROM clan_task_members tm JOIN clan_members m ON m.id = tm.member_id AND m.active = 1 WHERE tm.task_id=?').run(nid, t.id);
        }
      } else TEMPLATE.forEach((t, i) => ins.run(id, t.phase, t.priority, t.category, t.title, t.details, JSON.stringify(t.roles), i, now(), actor));
      db.exec('COMMIT');
      return q('SELECT * FROM clan_wipes WHERE id=?').get(id);
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  function activity(kind, text, actor = null, wipeId = currentWipe().id) {
    const ts = now();
    const id = Number(q('INSERT INTO clan_activity (ts, wipe_id, member_id, kind, text) VALUES (?,?,?,?,?)').run(ts, wipeId, actor, kind, text).lastInsertRowid);
    return { id, ts, wipe_id: wipeId, member_id: actor, kind, text };
  }

  // ---------- tasks ----------
  function tasks(wipeId) {
    const who = new Map();
    for (const r of q('SELECT tm.task_id, tm.member_id FROM clan_task_members tm JOIN clan_tasks t ON t.id = tm.task_id WHERE t.wipe_id=?').all(wipeId)) {
      if (!who.has(r.task_id)) who.set(r.task_id, []);
      who.get(r.task_id).push(r.member_id);
    }
    return q('SELECT * FROM clan_tasks WHERE wipe_id=? ORDER BY sort, id').all(wipeId).map(t => ({ ...t, roles: J(t.roles, []), assignees: who.get(t.id) || [] }));
  }
  const assigneesOf = id => q('SELECT member_id FROM clan_task_members WHERE task_id=? ORDER BY member_id').all(id).map(r => r.member_id);
  function setAssignees(id, list) {
    const ids = [...new Set((Array.isArray(list) ? list : []).map(Number))].filter(x => member(x)?.active);
    q('DELETE FROM clan_task_members WHERE task_id=?').run(id);
    for (const m of ids) q('INSERT OR IGNORE INTO clan_task_members VALUES (?,?)').run(id, m);
    return ids;
  }
  function taskFields(b) {
    const title = clean(b.title, 140);
    if (!title) throw new Error('Titel fehlt');
    return {
      title, phase: PHASES.some(p => p.id === b.phase) ? b.phase : 'early',
      priority: Math.min(4, Math.max(1, Math.round(Number(b.priority)) || 2)),
      category: clean(b.category, 30), details: cleanText(b.details), roles: cleanTags(b.roles),
    };
  }

  // ---------- deaths ----------
  const clanSteams = () => new Set(q('SELECT steam_id FROM clan_members WHERE steam_id IS NOT NULL').all().map(r => r.steam_id));
  // add a player to the tracker (status polling, enemy radar), optionally into a group
  function trackPlayer(steamId, name, server, groupId) {
    let pid = q('SELECT id FROM players WHERE steam_id=?').get(steamId)?.id;
    const added = !pid;
    if (!pid) {
      const srv = server && q('SELECT id FROM servers WHERE connect=? OR address=?').get(server, server);
      pid = Number(q('INSERT INTO players (steam_id, name, server_id, created) VALUES (?,?,?,?)').run(steamId, name || steamId, srv?.id ?? null, now()).lastInsertRowid);
    }
    if (groupId && q('SELECT 1 FROM groups WHERE id=?').get(groupId)) q('INSERT OR IGNORE INTO group_members VALUES (?,?)').run(groupId, pid);
    if (added) pollAll().catch(() => {});
    return pid;
  }
  // store one death; returns its activity line, or null if it was known already
  function addDeath(m, d, source) {
    const w = wipeAt(d.ts);
    const s = d.combat ? combatSummary(d.combat) : {};
    const r = q(`INSERT OR IGNORE INTO clan_deaths (wipe_id, member_id, ts, cause, killer, killer_steam, server, combat, weapon, area, distance, hits, killer_pid, source, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(w.id, m.id, d.ts, d.cause || null, d.killer || null, d.killer_steam || null, d.server || null,
      d.combat ? JSON.stringify(d.combat) : null, d.weapon ?? s.weapon ?? null, d.area ?? s.area ?? null, d.distance ?? s.distance ?? null,
      s.hits || 0, s.killer_pid ?? null, source, d.note || '');
    if (!r.changes) return null;
    const teamkill = !!d.killer_steam && clanSteams().has(d.killer_steam);
    if (d.killer_steam && !teamkill && getSetting('auto_track_killers', '1') === '1') trackPlayer(d.killer_steam, d.killer, d.server, null);
    const how = d.cause === 'player' ? `wurde von ${d.killer || 'Unbekannt'} getötet${teamkill ? ' (Teamkill)' : ''}` : `ist gestorben (${CAUSE_DE[d.cause] || d.cause || 'unbekannt'})`;
    return activity('death', `☠️ ${m.name} ${how}`, m.id, w.id);
  }
  function setCombat(id, rows) {
    const s = combatSummary(rows);
    q('UPDATE clan_deaths SET combat=?, weapon=COALESCE(weapon, ?), area=COALESCE(area, ?), distance=COALESCE(distance, ?), hits=?, killer_pid=? WHERE id=?')
      .run(JSON.stringify(rows), s.weapon, s.area, s.distance, s.hits, s.killer_pid, id);
  }
  // a printed combatlog belongs to the latest death without one in the 15 minutes before it
  function attachCombat(m, ev) {
    if (!ev.rows.some(r => r.target === 'you' && r.attacker !== 'you')) return false;
    const d = q('SELECT id FROM clan_deaths WHERE member_id=? AND ts <= ? AND ts >= ? AND combat IS NULL ORDER BY ts DESC LIMIT 1').get(m.id, ev.ts, ev.ts - 900);
    if (d) setCombat(d.id, ev.rows);
    return !!d;
  }

  const parsers = new Map(); // member id -> log parser (remembers server and open table between batches)
  function ingest(b) {
    const m = findMember(b.member);
    if (!m) throw httpError(404, `Mitglied „${clean(b.member, 60)}“ nicht gefunden – erst im Clan-Dashboard unter „Team“ anlegen (Name oder SteamID64).`);
    const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 5000).map(l => String(l ?? '').slice(0, 4000));
    if (!parsers.has(m.id)) parsers.set(m.id, createLogParser());
    let deaths = 0, combats = 0, act = null;
    for (const ev of parsers.get(m.id).feed(lines)) {
      if (ev.type === 'death') { const a = addDeath(m, ev, 'agent'); if (a) { deaths++; act = a; } }
      else if (attachCombat(m, ev)) combats++;
    }
    const was = q('SELECT last_seen FROM clan_agents WHERE member_id=?').get(m.id)?.last_seen || 0;
    q(`INSERT INTO clan_agents (member_id, last_seen, version, log, lines, deaths) VALUES (?,?,?,?,?,?)
       ON CONFLICT(member_id) DO UPDATE SET last_seen=excluded.last_seen, version=excluded.version, log=excluded.log,
       lines=lines+excluded.lines, deaths=deaths+excluded.deaths`).run(m.id, now(), clean(b.agent, 20), clean(b.log, 260), lines.length, deaths);
    const what = [];
    if (deaths || combats) what.push('deaths', 'activity');
    if (now() - was > AGENT_ACTIVE) what.push('members'); // agent (re)started: show it as running
    if (what.length) changed(what, act);
    return { ok: true, member: m.name, deaths, combat: combats };
  }

  // Deaths the tracker reads from this machine's own Rust log can count for one member (tracker setting).
  function mirrorLocal() {
    const m = member(Number(getSetting('clan_local_member')) || 0);
    if (!m?.active) return;
    const rows = q(`SELECT d.*, c.id AS cid FROM deaths d LEFT JOIN clan_deaths c ON c.member_id = ? AND c.ts = d.ts
      WHERE d.ts >= ? AND (c.id IS NULL OR (c.combat IS NULL AND d.combat IS NOT NULL)) ORDER BY d.ts LIMIT 500`).all(m.id, currentWipe().started);
    if (!rows.length) return;
    let act = null;
    for (const d of rows) {
      const combat = J(d.combat, null);
      if (!d.cid) act = addDeath(m, { ...d, combat }, 'local') || act;
      else if (combat) setCombat(d.cid, combat);
    }
    changed(['deaths', 'activity'], act);
  }

  // ---------- enemy radar: tracker groups with their players' status ----------
  function enemies() {
    const sel = J(getSetting('clan_enemy_groups', 'null'), null); // null = every group except the clan's own
    const own = Number(getSetting('clan_group_id')) || 0;
    const players = q(`SELECT gm.group_id, p.id, p.name, p.steam_id, p.avatar, p.last_status AS status, p.last_change AS since,
        (SELECT MAX(ts) FROM clan_deaths d WHERE d.killer_steam = p.steam_id) AS last_kill,
        (SELECT COUNT(*) FROM clan_deaths d WHERE d.killer_steam = p.steam_id) AS kills
      FROM group_members gm JOIN players p ON p.id = gm.player_id ORDER BY p.name COLLATE NOCASE`).all();
    const out = q('SELECT id, name FROM groups ORDER BY name COLLATE NOCASE').all()
      .filter(g => (sel ? sel.includes(g.id) : g.id !== own))
      .map(g => ({ ...g, players: players.filter(p => p.group_id === g.id) }));
    // killers of clan members that are tracked but in no group
    const loose = q(`SELECT p.id, p.name, p.steam_id, p.avatar, p.last_status AS status, p.last_change AS since,
        MAX(d.ts) AS last_kill, COUNT(*) AS kills
      FROM clan_deaths d JOIN players p ON p.steam_id = d.killer_steam
      WHERE NOT EXISTS (SELECT 1 FROM group_members gm WHERE gm.player_id = p.id) GROUP BY p.id ORDER BY last_kill DESC LIMIT 30`).all();
    if (loose.length && (!sel || sel.includes(0))) out.push({ id: 0, name: 'Killer ohne Gruppe', players: loose });
    return out;
  }

  // Called by the tracker after each status poll: refresh dashboards and log the interesting changes.
  const lastOn = new Map();
  function onPoll() {
    try {
      const w = currentWipe();
      let act = null;
      for (const m of q(`SELECT m.id, m.name, (SELECT last_status FROM players p WHERE p.steam_id = m.steam_id LIMIT 1) AS status
          FROM clan_members m WHERE m.active=1 AND m.steam_id IS NOT NULL`).all()) {
        const k = `m${m.id}`, was = lastOn.get(k), is = m.status === 'ingame' || m.status === 'invisible';
        if (was !== undefined && was !== is) act = activity('status', is ? `🎮 ${m.name} spielt jetzt Rust` : `💤 ${m.name} hat Rust verlassen`, m.id, w.id);
        lastOn.set(k, is);
      }
      for (const g of enemies()) {
        const k = `g${g.id}`, was = lastOn.get(k), on = g.players.filter(p => ON.has(p.status)).length;
        if (was !== undefined && (was === 0) !== (on === 0))
          act = activity('enemy', on ? `⚠️ ${g.name}: ${on} von ${g.players.length} online` : `🌙 ${g.name}: alle offline – Raid-Fenster?`, null, w.id);
        lastOn.set(k, on);
      }
      changed(['members', 'enemies', 'activity'], act);
    } catch (e) { console.error('clan onPoll:', e.message); }
  }

  // ---------- settings stored as JSON; secrets (tokens, webhooks, phone numbers) never go back to the browser ----------
  const jsonSetting = (k, d) => J(getSetting(k, ''), null) ?? d;
  const alarmCfg = () => ({ cooldown_min: 5, chat_command: true, ...jsonSetting('clan_alarm', {}) });
  const rpCfg = () => { const c = jsonSetting('clan_rustplus', null); return c?.ip && c?.port && c?.playerId && c?.playerToken != null ? c : null; };

  // ---------- raid alarm: dashboards (overlay + siren), push, Discord, Telegram call, phone call ----------
  let lastAlarm = 0;
  async function raidAlarm({ text, source, test = false, by = null }) {
    const cfg = alarmCfg(), t = now(), wait = Math.max(0, Number(cfg.cooldown_min) || 0) * 60;
    const cooling = !test && t - lastAlarm < wait; // a smart alarm fires again and again during a raid: call once
    const title = test ? 'Test-Alarm' : 'RAID-ALARM';
    const w = currentWipe();
    const act = activity('alarm', `🚨 ${title}: ${text}`, by, w.id);
    emit('alarm', { id: act.id, title, text, test, source, ts: t, by });
    let results;
    if (cooling) results = [{ channel: 'alle Kanäle', ok: false, error: `Sperrzeit: Alarm ging schon vor ${dur(t - lastAlarm)} raus` }];
    else {
      if (!test) lastAlarm = t;
      const people = activeMembers().filter(m => m.alarm).map(m => ({ name: m.name, phone: m.phone, telegram: m.telegram }));
      results = await sendAlarm({ title, text, clan: clanName(), urgent: true, cfg, people });
      if (!test && RP.connected) RP.client.sendTeamMessage(`[Clan-Dashboard] ${title}: ${text}`).catch(() => {});
    }
    q('INSERT INTO clan_alarms (ts, wipe_id, source, text, test, results) VALUES (?,?,?,?,?,?)').run(t, w.id, source, text, test ? 1 : 0, JSON.stringify(results));
    changed(['alarm', 'activity']); // no toast: the overlay already shows it
    return results;
  }

  // ---------- Rust+: one connection with the credentials of the player who paired the server and the devices ----------
  const RP = { client: null, connected: false, error: '', since: 0, info: null, team: null, handshake: null };
  const devices = () => q('SELECT * FROM clan_devices ORDER BY type, name COLLATE NOCASE').all();
  const device = id => q('SELECT * FROM clan_devices WHERE entity_id=?').get(id);
  function rpStop() { const c = RP.client; RP.client = null; RP.connected = false; c?.close(); }
  function rpStart() {
    rpStop();
    Object.assign(RP, { error: '', info: null, team: null, since: now() });
    const cfg = rpCfg();
    if (!cfg) return;
    const cl = new RustPlus(cfg);
    RP.client = cl;
    cl.on('connected', () => { if (RP.client === cl) rpHandshake(cl); });
    cl.on('disconnected', reason => {
      if (RP.client !== cl) return;
      const was = RP.connected;
      Object.assign(RP, { connected: false, error: reason || '', since: now() });
      changed(['rustplus', 'members'], was ? activity('rustplus', `🔌 Rust+ getrennt: ${reason || 'Verbindung weg'}, verbinde neu …`) : null);
    });
    cl.on('broadcast', b => { if (RP.client === cl) rpBroadcast(b); });
    cl.on('warn', w => console.error(w));
    cl.connect();
  }
  // the socket is open; connected only once the server accepts the player token (a wrong token is refused per request)
  function rpHandshake(cl) {
    if (RP.handshake === cl) return;
    RP.handshake = cl;
    rpConnected(cl).catch(e => {
      if (RP.client !== cl) return;
      Object.assign(RP, { connected: false, error: e.message, since: now() });
      changed(['rustplus', 'members']);
    }).finally(() => { if (RP.handshake === cl) RP.handshake = null; });
  }
  async function rpConnected(cl) {
    const info = await cl.getInfo();
    if (RP.client !== cl) return;
    Object.assign(RP, { info, connected: true, error: '', since: now() });
    RP.team = await cl.getTeamInfo().catch(() => null);
    for (const c of await cl.getTeamChat().catch(() => [])) storeChat(c);
    await rpRefreshDevices(null, cl);
    if (RP.client !== cl) return;
    checkUpkeep();
    changed(['rustplus', 'members', 'activity'], activity('rustplus', `🔌 Rust+ verbunden mit ${info?.name || 'dem Server'}`));
  }
  function storeChat(c) {
    if (!c?.message) return false;
    return !!q('INSERT OR IGNORE INTO clan_chat (ts, steam_id, name, message) VALUES (?,?,?,?)').run(c.time || now(), c.steamId, c.name, c.message).changes;
  }
  // asks every paired device once; this also subscribes the connection to its changes
  async function rpRefreshDevices(types, cl = RP.client) {
    for (const d of devices()) {
      if (types && !types.includes(d.type)) continue;
      if (!cl || RP.client !== cl) return;
      try { const e = await cl.getEntityInfo(d.entity_id); storeDevice(d.entity_id, e?.payload, e?.type || d.type); }
      catch (err) { q('UPDATE clan_devices SET error=?, updated=? WHERE entity_id=?').run(err.message, now(), d.entity_id); }
    }
  }
  // fullType: complete info from getEntityInfo; without it a broadcast, which for storage monitors may carry only some parts
  function storeDevice(id, p, fullType) {
    const d = device(id);
    if (!d || !p) return null;
    const type = fullType || d.type, all = !!fullType;
    const items = all || p.has.items ? p.items.map(it => ({ ...it, ...itemInfo(it.itemId) })) : null;
    const prot = all || p.has.protection;
    // a monitor with upkeep info sits on a TC; an alarm whose type just became known is armed ('off' = disarmed on purpose)
    const role = d.role || (type === 3 && p.hasProtection ? 'tc' : type === 2 && d.type !== 2 ? 'raid' : '');
    q('UPDATE clan_devices SET type=?, role=?, value=?, items=?, capacity=?, has_protection=?, protection_expiry=?, error=NULL, updated=? WHERE entity_id=?').run(
      type, role, all || p.has.value || type !== 3 ? (p.value ? 1 : 0) : d.value,
      items ? JSON.stringify(items) : d.items, items ? p.capacity : d.capacity,
      prot ? (p.hasProtection ? 1 : 0) : d.has_protection, prot ? p.protectionExpiry : d.protection_expiry, now(), id);
    return { before: d, after: device(id) };
  }
  function addDevice(id, type, name) {
    if (!(id > 0 && id < 2 ** 32)) return 0;
    const t = [1, 2, 3].includes(type) ? type : 0;
    q(`INSERT INTO clan_devices (entity_id, type, name, role, created) VALUES (?,?,?,?,?)
       ON CONFLICT(entity_id) DO UPDATE SET type=CASE WHEN excluded.type > 0 THEN excluded.type ELSE clan_devices.type END, name=excluded.name`)
      .run(id, t, clean(name, 60) || DEVICE_NAMES[t] || 'Gerät', t === 2 ? 'raid' : '', now());
    return 1;
  }
  function rpBroadcast(b) {
    if (b.entityChanged) {
      const r = storeDevice(b.entityChanged.entityId, b.entityChanged.payload);
      if (r) {
        const { before, after } = r;
        if (after.type === 2 && after.role === 'raid' && after.value && !before.value)
          raidAlarm({ text: `${after.name} hat ausgelöst`, source: 'rustplus' }).catch(e => console.error('alarm:', e.message));
        if (after.type === 3) checkUpkeep();
        changed(['rustplus']);
      }
    }
    if (b.teamChanged?.teamInfo) { RP.team = b.teamChanged.teamInfo; changed(['rustplus', 'members']); }
    if (b.teamMessage && storeChat(b.teamMessage)) {
      const msg = b.teamMessage.message.trim();
      if (alarmCfg().chat_command && /^!(raid|alarm)\b/i.test(msg))
        raidAlarm({ text: `${b.teamMessage.name} im Team-Chat: ${msg}`, source: 'chat' }).catch(e => console.error('alarm:', e.message));
      changed(['rustplus']);
    }
  }
  // TC monitors: warn once when upkeep runs low (2 h) or is gone; push only, no calls
  const upkeepWarned = new Map();
  function checkUpkeep() {
    for (const d of q("SELECT * FROM clan_devices WHERE type=3 AND role='tc' AND has_protection IS NOT NULL").all()) {
      const left = (d.protection_expiry || 0) - now();
      const state = !d.has_protection ? 'empty' : left < 2 * 3600 ? 'low' : 'ok';
      if (state === 'ok' || upkeepWarned.get(d.entity_id) === state) { if (state === 'ok') upkeepWarned.delete(d.entity_id); continue; }
      upkeepWarned.set(d.entity_id, state);
      const text = state === 'empty' ? `${d.name}: kein Upkeep mehr, die Base verfällt!` : `${d.name}: Upkeep reicht nur noch ${dur(Math.max(60, left))}`;
      changed(['activity'], activity('upkeep', `⏳ ${text}`));
      sendAlarm({ title: 'Upkeep', text, clan: clanName(), urgent: false, cfg: alarmCfg() }).catch(() => {});
    }
  }
  let rpTick = 0;
  setInterval(async () => {
    if (RP.client?.connected && !RP.connected) return rpHandshake(RP.client); // socket open, handshake failed: try again every minute
    if (!RP.connected) return;
    rpTick++;
    try {
      RP.team = await RP.client.getTeamInfo();
      if (rpTick % 2 === 0) await rpRefreshDevices([3]); // storage monitors every 2 minutes
      if (rpTick % 5 === 0) RP.info = await RP.client.getInfo();
      checkUpkeep();
    } catch (e) { RP.error = e.message; }
    changed(['rustplus', 'members']);
  }, 60000).unref();

  // ---------- automatic farm log: Steam stats, every 10 minutes ----------
  // The first look at a member only sets the starting point; afterwards every increase of a harvest stat becomes a farm entry.
  const SS = { status: new Map(), running: null, last: 0 };
  // a poll that is already running is shared: "Jetzt abrufen" then waits for it instead of returning early
  function steamPoll() {
    if (!SS.running) SS.running = steamPollOnce().finally(() => { SS.running = null; });
    return SS.running;
  }
  async function steamPollOnce() {
    const key = getSetting('steam_key');
    const list = activeMembers().filter(x => x.steam_id);
    if (!key || !list.length || getSetting('clan_steam_stats', '1') !== '1') return;
    const w = currentWipe();
    for (const m of list) {
      try {
        const stats = await fetchRustStats(key, m.steam_id);
        const prev = new Map(q('SELECT name, value FROM clan_steam_stats WHERE member_id=?').all(m.id).map(r => [r.name, r.value]));
        const gains = [];
        db.exec('BEGIN');
        try {
          for (const [name, value] of Object.entries(stats)) {
            q('INSERT INTO clan_steam_stats (member_id, name, value, ts) VALUES (?,?,?,?) ON CONFLICT(member_id, name) DO UPDATE SET value=excluded.value, ts=excluded.ts').run(m.id, name, value, now());
            const before = prev.get(name);
            if (before === undefined || !(value > before)) continue;
            const d = value - before;
            q('INSERT INTO clan_steam_wipe (wipe_id, member_id, name, value) VALUES (?,?,?,?) ON CONFLICT(wipe_id, member_id, name) DO UPDATE SET value = value + excluded.value').run(w.id, m.id, name, d);
            const r = farmResource(name);
            if (r && d >= 1) {
              q("INSERT INTO clan_farm (wipe_id, member_id, ts, resource, amount, note, source) VALUES (?,?,?,?,?,'Steam','steam')").run(w.id, m.id, now(), r, Math.round(d));
              gains.push([r, Math.round(d)]);
            }
          }
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        SS.status.set(m.id, { ts: now(), ok: true, first: prev.size === 0 });
        if (gains.length) activity('farm-steam', `⛏️ ${m.name} (Steam): ${gains.map(([r, d]) => `+${num(d)} ${RESOURCES.find(x => x.id === r)?.name || r}`).join(', ')}`, m.id, w.id);
      } catch (e) { SS.status.set(m.id, { ts: now(), ok: false, error: e.message }); }
    }
    SS.last = now();
    changed(['farm', 'steam', 'activity']);
  }
  setInterval(() => steamPoll().catch(e => console.error('steam stats:', e.message)), 10 * 60000).unref();
  setTimeout(() => steamPoll().catch(() => {}), 30000).unref();

  // ---------- state for the dashboard (sections can be fetched one by one) ----------
  function state(wipeId, only) {
    const cur = currentWipe();
    const wipe = (wipeId && q('SELECT * FROM clan_wipes WHERE id=?').get(wipeId)) || cur;
    const want = k => !only || only.has(k);
    const out = { rev, wipe_id: wipe.id, now: now() };
    if (want('meta')) out.meta = {
      clan_name: getSetting('clan_name', 'Unser Clan'), wipe, current_wipe_id: cur.id,
      wipes: q('SELECT id, name, server, started, ended FROM clan_wipes ORDER BY id DESC').all(),
      phases: PHASES, priorities: PRIORITIES, categories: CATEGORIES, roles: ROLES, resources: RESOURCES,
      groups: q('SELECT id, name FROM groups ORDER BY name COLLATE NOCASE').all(),
      enemy_groups: J(getSetting('clan_enemy_groups', 'null'), null), clan_group_id: Number(getSetting('clan_group_id')) || null,
      auth_required: !!password(), presence: presence(), agent_active: AGENT_ACTIVE, tracker_port: Number(ctx.trackerPort) || 8787,
    };
    if (want('members')) out.members = q(`SELECT m.*, a.last_seen AS agent_seen, a.version AS agent_version, a.deaths AS agent_deaths,
        (SELECT last_status FROM players p WHERE p.steam_id = m.steam_id LIMIT 1) AS status,
        (SELECT last_change FROM players p WHERE p.steam_id = m.steam_id LIMIT 1) AS status_since,
        (SELECT avatar FROM players p WHERE p.steam_id = m.steam_id LIMIT 1) AS tracker_avatar
      FROM clan_members m LEFT JOIN clan_agents a ON a.member_id = m.id ORDER BY m.active DESC, m.name COLLATE NOCASE`).all()
      .map(({ tracker_avatar, phone, telegram, ...m }) => {
        const g = m.steam_id ? RP.team?.members?.find(x => x.steamId === m.steam_id) : null; // in-game status from Rust+
        return {
          ...m, tags: J(m.tags, []), avatar: m.avatar || tracker_avatar || null,
          phone: phone ? `${phone.slice(0, 3)} … ${phone.slice(-2)}` : null, telegram: telegram ? `${telegram.slice(0, 3)}…` : null,
          ingame: g ? { online: g.isOnline, alive: g.isAlive, since: g.isAlive ? g.spawnTime : g.deathTime } : null,
        };
      });
    if (want('tasks')) out.tasks = tasks(wipe.id);
    if (want('deaths')) out.deaths = q(`SELECT d.id, d.member_id, d.ts, d.cause, d.killer, d.killer_steam, d.server, d.weapon, d.area, d.distance,
        d.hits, d.killer_pid, d.source, d.note, d.combat IS NOT NULL AS has_combat,
        (SELECT p.id FROM players p WHERE p.steam_id = d.killer_steam LIMIT 1) AS killer_player,
        (SELECT p.last_status FROM players p WHERE p.steam_id = d.killer_steam LIMIT 1) AS killer_status
      FROM clan_deaths d WHERE d.wipe_id=? ORDER BY d.ts DESC LIMIT 2000`).all(wipe.id);
    if (want('farm')) out.farm = q('SELECT id, ts, member_id, resource, amount, note, source FROM clan_farm WHERE wipe_id=? ORDER BY ts DESC, id DESC LIMIT 5000')
      .all(wipe.id).map(f => [f.id, f.ts, f.member_id, f.resource, f.amount, f.note, f.source]);
    if (want('timers')) out.timers = q('SELECT * FROM clan_timers WHERE wipe_id=? AND ends > ? ORDER BY ends').all(wipe.id, now() - 6 * 3600);
    if (want('activity')) out.activity = q('SELECT * FROM clan_activity WHERE wipe_id=? ORDER BY id DESC LIMIT 120').all(wipe.id);
    if (want('enemies')) out.enemies = enemies();
    if (want('rustplus')) {
      const c = rpCfg();
      out.rustplus = {
        configured: !!c, connected: RP.connected, error: RP.error, since: RP.since, info: RP.info,
        server: c ? { ip: c.ip, port: c.port, proxy: !!c.proxy, player: activeMembers().find(m => m.steam_id === c.playerId)?.name || c.playerId } : null,
        team: RP.team?.members || [],
        devices: devices().map(d => ({ ...d, items: J(d.items, []) })),
        chat: q('SELECT * FROM clan_chat ORDER BY ts DESC, id DESC LIMIT 40').all(),
      };
    }
    if (want('alarm')) {
      const c = alarmCfg();
      out.alarm = {
        ntfy_url: c.ntfy_url || '', ntfy_token_set: !!c.ntfy_token, discord_set: !!c.discord, callmebot: !!c.callmebot,
        twilio_set: !!(c.twilio_sid && c.twilio_token && c.twilio_from), twilio_sid_set: !!c.twilio_sid, twilio_token_set: !!c.twilio_token,
        twilio_from: c.twilio_from || '', cooldown_min: Number(c.cooldown_min) || 0, chat_command: c.chat_command !== false,
        last: q('SELECT * FROM clan_alarms ORDER BY id DESC LIMIT 15').all().map(a => ({ ...a, results: J(a.results, []) })),
      };
    }
    if (want('steam')) out.steam = {
      key_set: !!getSetting('steam_key'), enabled: getSetting('clan_steam_stats', '1') === '1', last: SS.last, running: !!SS.running,
      status: [...SS.status].map(([member_id, s]) => ({ member_id, ...s })),
      wipe: q('SELECT member_id, name, value FROM clan_steam_wipe WHERE wipe_id=?').all(wipe.id).filter(r => COMBAT[r.name] || farmResource(r.name)),
    };
    return out;
  }

  const origin = req => `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost'}`;

  // ---------- API (/api/clan/...) ----------
  const routes = {
    'GET /auth': open(({ req, trusted }) => ({ required: !!password(), ok: authed(req, trusted) })),
    'POST /login': open(({ body, req, res }) => {
      const pw = password();
      if (!pw) return { ok: true };
      const ip = req.socket.remoteAddress || '';
      if (blocked(ip)) throw httpError(429, 'Zu viele Versuche – in 10 Minuten nochmal probieren.');
      if (!safeEq(String(body.password ?? '').trim(), pw)) { failed(ip); throw httpError(401, 'Falsches Passwort'); }
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `clan_auth=${tokenFor(pw)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${90 * 86400}${secure}`);
      return { ok: true };
    }),
    'POST /logout': open(({ res }) => { res.setHeader('Set-Cookie', 'clan_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); return { ok: true }; }),

    'GET /state': ({ url }) => {
      const only = url.searchParams.get('only');
      return state(Number(url.searchParams.get('wipe')) || null, only ? new Set(only.split(',')) : null);
    },
    'GET /events': ({ req, res, url }) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ rev })}\n\n`);
      const c = { res, member: Number(url.searchParams.get('member')) || null };
      clients.add(c);
      emit('presence', { members: presence() });
      req.on('close', () => { clients.delete(c); emit('presence', { members: presence() }); });
    },

    // members
    'POST /members': async ({ body, actor }) => {
      let name = clean(body.name, 40);
      const steam = clean(body.steam) ? await resolveSteamId(body.steam) : null;
      if (!name && !steam) throw new Error('Name oder Steam-Profil angeben');
      const old = steam ? q('SELECT * FROM clan_members WHERE steam_id=?').get(steam) : null;
      if (old?.active) throw new Error(`${old.name} ist schon im Team`);
      const info = steam ? await steamAvatar(steam) : null;
      name = name || info?.name || steam;
      if (nameTaken(name)) throw new Error(`„${name}“ gibt es schon im Team – anderen Namen wählen`);
      const tags = JSON.stringify(cleanTags(body.tags));
      let id;
      if (old) { q('UPDATE clan_members SET active=1, name=?, tags=?, avatar=COALESCE(?, avatar) WHERE id=?').run(name, tags, info?.avatar || null, old.id); id = old.id; }
      else id = Number(q('INSERT INTO clan_members (name, steam_id, avatar, tags, focus, created) VALUES (?,?,?,?,?,?)')
        .run(name, steam, info?.avatar || null, tags, clean(body.focus, 200), now()).lastInsertRowid);
      linkTracker(member(id));
      changed(['members', 'activity'], activity('member', `👋 ${name} ist jetzt im Team`, actor || id));
      return { id };
    },
    'PATCH /members/:id': async ({ body, actor, params: [id] }) => {
      const m = member(id);
      if (!m) throw httpError(404, 'Mitglied nicht gefunden');
      const name = body.name !== undefined ? clean(body.name, 40) : m.name;
      if (!name) throw new Error('Name fehlt');
      if (nameTaken(name, id)) throw new Error(`„${name}“ gibt es schon im Team`);
      let steam = m.steam_id, avatar = m.avatar;
      if (body.steam !== undefined) {
        steam = clean(body.steam) ? await resolveSteamId(body.steam) : null;
        if (steam && q('SELECT 1 FROM clan_members WHERE steam_id=? AND id<>? AND active=1').get(steam, id)) throw new Error('Diese Steam-ID gehört schon zu einem anderen Mitglied');
        if (steam !== m.steam_id) avatar = steam ? (await steamAvatar(steam))?.avatar || null : null;
      }
      const tags = body.tags !== undefined ? cleanTags(body.tags) : J(m.tags, []);
      const focus = body.focus !== undefined ? clean(body.focus, 200) : m.focus;
      // alarm contacts: "" removes, undefined keeps
      const phone = body.phone === undefined ? m.phone : body.phone ? phoneNum(body.phone) : null;
      if (body.phone && !phone) throw new Error('Handynummer bitte international, z. B. +4915112345678');
      const telegram = body.telegram === undefined ? m.telegram : body.telegram ? telegramName(body.telegram) : null;
      if (body.telegram && !telegram) throw new Error('Telegram als @benutzername (mindestens 5 Zeichen) oder als Nummer mit +49…');
      const alarm = body.alarm === undefined ? m.alarm : body.alarm ? 1 : 0;
      q('UPDATE clan_members SET name=?, steam_id=?, avatar=?, tags=?, focus=?, phone=?, telegram=?, alarm=? WHERE id=?')
        .run(name, steam, avatar, JSON.stringify(tags), focus, phone, telegram, alarm, id);
      if (steam !== m.steam_id) {
        // Steam stats belong to the old account: start a new baseline, or the difference would count as farmed
        q('DELETE FROM clan_steam_stats WHERE member_id=?').run(id);
        SS.status.delete(Number(id));
        if (steam) linkTracker(member(id));
      }
      const what = body.tags !== undefined ? `Rollen: ${tags.join(', ') || 'keine'}` : body.focus !== undefined ? `Fokus: ${focus || '–'}` : 'Profil bearbeitet';
      changed(['members', 'activity'], activity('member', `🏷️ ${name} – ${what}`, actor));
      return { ok: true };
    },
    'DELETE /members/:id': ({ actor, params: [id] }) => {
      const m = member(id);
      if (!m) throw httpError(404, 'Mitglied nicht gefunden');
      q('UPDATE clan_members SET active=0 WHERE id=?').run(id); // history (deaths, farm) keeps the name
      q("DELETE FROM clan_task_members WHERE member_id=? AND task_id IN (SELECT id FROM clan_tasks WHERE status <> 'done')").run(id);
      changed(['members', 'tasks', 'activity'], activity('member', `👋 ${m.name} ist nicht mehr im Team`, actor));
      return { ok: true };
    },

    // wipe plan
    'POST /tasks': ({ body, actor }) => {
      const wipeId = (Number(body.wipe_id) && q('SELECT id FROM clan_wipes WHERE id=?').get(Number(body.wipe_id))?.id) || currentWipe().id;
      const f = taskFields(body);
      const sort = (q('SELECT MAX(sort) AS s FROM clan_tasks WHERE wipe_id=?').get(wipeId)?.s ?? 0) + 1;
      const id = Number(q('INSERT INTO clan_tasks (wipe_id, phase, priority, category, title, details, roles, sort, created, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(wipeId, f.phase, f.priority, f.category, f.title, f.details, JSON.stringify(f.roles), sort, now(), actor).lastInsertRowid);
      if (body.assignees) setAssignees(id, body.assignees);
      changed(['tasks', 'activity'], activity('task', `📝 ${nameOf(actor)} hat „${f.title}“ angelegt (${PRIO[f.priority]})`, actor, wipeId));
      return { id };
    },
    'PATCH /tasks/:id': ({ body, actor, params: [id] }) => {
      const t = q('SELECT * FROM clan_tasks WHERE id=?').get(id);
      if (!t) throw httpError(404, 'Aufgabe nicht gefunden');
      const f = taskFields({ ...t, roles: J(t.roles, []), ...body });
      const who = nameOf(actor), msgs = [];
      q('UPDATE clan_tasks SET phase=?, priority=?, category=?, title=?, details=?, roles=? WHERE id=?').run(f.phase, f.priority, f.category, f.title, f.details, JSON.stringify(f.roles), id);
      if (f.priority !== t.priority) msgs.push(`⚡ ${who}: „${f.title}“ ist jetzt ${PRIO[f.priority]}`);
      if (f.phase !== t.phase) msgs.push(`📦 ${who} hat „${f.title}“ nach „${PHASES.find(p => p.id === f.phase).name}“ verschoben`);
      if (Array.isArray(body.assignees)) {
        const before = assigneesOf(id).join(), after = setAssignees(id, body.assignees);
        if (before !== [...after].sort((a, b) => a - b).join()) msgs.push(`👥 ${who}: „${f.title}“ → ${after.map(nameOf).join(', ') || 'niemand'}`);
      }
      if (['open', 'doing', 'done'].includes(body.status) && body.status !== t.status) {
        q('UPDATE clan_tasks SET status=?, status_by=?, status_at=? WHERE id=?').run(body.status, actor, now(), id);
        if (body.status === 'doing' && actor && !assigneesOf(id).length) setAssignees(id, [actor]);
        msgs.push(body.status === 'done' ? `✅ ${who} hat „${f.title}“ erledigt` : body.status === 'doing' ? `▶️ ${who} kümmert sich um „${f.title}“` : `↩️ ${who} hat „${f.title}“ wieder geöffnet`);
      }
      if (!msgs.length && (f.title !== t.title || f.details !== t.details || f.category !== t.category || JSON.stringify(f.roles) !== t.roles))
        msgs.push(`✏️ ${who} hat „${f.title}“ bearbeitet`);
      let act = null;
      for (const m of msgs) act = activity('task', m, actor, t.wipe_id);
      changed(['tasks', 'activity'], act);
      return { ok: true };
    },
    'DELETE /tasks/:id': ({ actor, params: [id] }) => {
      const t = q('SELECT * FROM clan_tasks WHERE id=?').get(id);
      if (!t) throw httpError(404, 'Aufgabe nicht gefunden');
      q('DELETE FROM clan_tasks WHERE id=?').run(id);
      q('DELETE FROM clan_task_members WHERE task_id=?').run(id);
      changed(['tasks', 'activity'], activity('task', `🗑️ ${nameOf(actor)} hat „${t.title}“ gelöscht`, actor, t.wipe_id));
      return { ok: true };
    },

    // wipes
    'POST /wipes': ({ body, actor }) => {
      const w = createWipe({ name: body.name, server: body.server, from: body.from === 'last' ? 'last' : 'template' }, actor);
      changed(['meta', 'tasks', 'deaths', 'farm', 'timers', 'activity'], activity('wipe', `🔄 ${nameOf(actor)} hat einen neuen Wipe gestartet: ${w.name}`, actor, w.id));
      return { id: w.id };
    },
    'PATCH /wipes/:id': ({ body, actor, params: [id] }) => {
      const w = q('SELECT * FROM clan_wipes WHERE id=?').get(id);
      if (!w) throw httpError(404, 'Wipe nicht gefunden');
      const started = body.started !== undefined ? Math.floor(Number(body.started)) : w.started;
      if (!Number.isFinite(started) || started <= 0 || started > now() + 86400) throw new Error('Startzeit ungültig');
      q('UPDATE clan_wipes SET name=?, server=?, base=?, notes=?, started=? WHERE id=?').run(clean(body.name ?? w.name, 80) || w.name,
        clean(body.server ?? w.server, 120), clean(body.base ?? w.base, 200), cleanText(body.notes ?? w.notes, 4000), started, id);
      changed(['meta', 'activity'], activity('wipe', `🗺️ ${nameOf(actor)} hat die Wipe-Infos aktualisiert`, actor, id));
      return { ok: true };
    },

    // kill feed
    'GET /deaths/:id': ({ params: [id] }) => {
      const d = q('SELECT * FROM clan_deaths WHERE id=?').get(id);
      if (!d) throw httpError(404, 'Eintrag nicht gefunden');
      return { ...d, combat: J(d.combat, null) };
    },
    'POST /deaths': async ({ body, actor }) => {
      const m = member(Number(body.member_id) || actor);
      if (!m?.active) throw new Error('Wer ist gestorben? Mitglied wählen.');
      const killer = clean(body.killer, 60);
      let steam = String(body.killer_steam ?? '').match(/\d{17}/)?.[0] || null;
      if (!steam && clean(body.killer_steam)) steam = await resolveSteamId(body.killer_steam);
      let ts = Math.floor(Number(body.ts)) || now();
      while (q('SELECT 1 FROM clan_deaths WHERE member_id=? AND ts=?').get(m.id, ts)) ts++;
      const a = addDeath(m, {
        ts, cause: killer || steam ? 'player' : clean(body.cause, 40) || 'Unbekannt', killer: killer || null, killer_steam: steam,
        weapon: clean(body.weapon, 40) || null, note: cleanText(body.note, 300),
      }, 'manual');
      changed(['deaths', 'activity', 'enemies'], a);
      return { ok: true };
    },
    'DELETE /deaths/:id': ({ params: [id] }) => {
      q('DELETE FROM clan_deaths WHERE id=?').run(id);
      changed(['deaths', 'enemies']);
      return { ok: true };
    },
    // agent: lines from output_log.txt (password in body.key or X-Clan-Key)
    'POST /ingest': open(({ body, req, trusted }) => {
      const pw = password();
      if (pw && !authed(req, trusted) && !safeEq(String(body.key ?? '').trim(), pw)) throw httpError(401, 'Falscher Clan-Key (Clan-Passwort)');
      return ingest(body);
    }),
    'POST /track': async ({ body, actor }) => {
      if (!clean(body.steam)) throw new Error('Steam-ID fehlt');
      const steam = await resolveSteamId(String(body.steam));
      let gid = Number(body.group_id) || null;
      const gname = clean(body.group_name, 60);
      if (!gid && gname) gid = q('SELECT id FROM groups WHERE name=?').get(gname)?.id || Number(q('INSERT INTO groups (name, created) VALUES (?,?)').run(gname, now()).lastInsertRowid);
      const pid = trackPlayer(steam, clean(body.name, 60), null, gid);
      const g = gid ? q('SELECT name FROM groups WHERE id=?').get(gid)?.name : null;
      changed(['deaths', 'enemies', 'meta', 'activity'], activity('track', `👁️ ${nameOf(actor)} beobachtet jetzt ${clean(body.name, 60) || steam}${g ? ` (Gruppe ${g})` : ''}`, actor));
      return { player_id: pid };
    },

    // farm log: one entry or a whole run ({ items: [{ resource, amount }] })
    'POST /farm': ({ body, actor }) => {
      const m = member(Number(body.member_id) || actor);
      if (!m?.active) throw new Error('Wer hat gefarmt? Oben „Ich bin …“ wählen.');
      const items = (Array.isArray(body.items) ? body.items : [body])
        .map(x => ({ resource: clean(x.resource, 40), amount: Math.round(Number(x.amount)) }))
        .filter(x => x.resource && Number.isFinite(x.amount) && x.amount > 0);
      if (!items.length) throw new Error('Ressource und Menge angeben');
      if (items.some(x => x.amount > 10000000)) throw new Error('Menge zu groß');
      const w = currentWipe(), ts = now(), note = clean(body.note, 120);
      const ins = q('INSERT INTO clan_farm (wipe_id, member_id, ts, resource, amount, note, created_by) VALUES (?,?,?,?,?,?,?)');
      for (const x of items) ins.run(w.id, m.id, ts, x.resource, x.amount, note, actor);
      const res = x => RESOURCES.find(r => r.id === x.resource);
      const text = items.map(x => `+${num(x.amount)} ${res(x)?.name || x.resource}`).join(', ');
      changed(['farm', 'activity'], activity('farm', `${items.length === 1 ? res(items[0])?.icon || '📦' : '⛏️'} ${m.name}: ${text}${note ? ` (${note})` : ''}`, m.id, w.id));
      return { ok: true, count: items.length };
    },
    'DELETE /farm/:id': ({ params: [id] }) => {
      q('DELETE FROM clan_farm WHERE id=?').run(id);
      changed(['farm']);
      return { ok: true };
    },

    // timers (upkeep, raids, events)
    'POST /timers': ({ body, actor }) => {
      const w = currentWipe(), title = clean(body.title, 80) || 'Timer';
      const ends = Number(body.ends) > now() ? Math.floor(Number(body.ends)) : now() + Math.round(Number(body.minutes) * 60);
      if (!Number.isFinite(ends) || ends <= now() || ends > now() + 30 * 86400) throw new Error('Dauer angeben (höchstens 30 Tage)');
      const id = Number(q('INSERT INTO clan_timers (wipe_id, title, ends, created, created_by) VALUES (?,?,?,?,?)').run(w.id, title, ends, now(), actor).lastInsertRowid);
      changed(['timers', 'activity'], activity('timer', `⏱️ ${nameOf(actor)} hat den Timer „${title}“ gestellt (${dur(ends - now())})`, actor, w.id));
      return { id };
    },
    'DELETE /timers/:id': ({ params: [id] }) => {
      q('DELETE FROM clan_timers WHERE id=?').run(id);
      changed(['timers']);
      return { ok: true };
    },

    // clan name + which tracker groups the enemy radar shows (null = all but the clan's own)
    'PATCH /settings': ({ body, actor }) => {
      if (body.clan_name !== undefined) {
        const name = clean(body.clan_name, 40) || 'Unser Clan';
        setSetting('clan_name', name);
        const gid = Number(getSetting('clan_group_id')) || 0;
        if (gid) q('UPDATE groups SET name=? WHERE id=?').run(`Clan: ${name}`, gid);
      }
      if (body.enemy_groups !== undefined)
        setSetting('clan_enemy_groups', Array.isArray(body.enemy_groups) ? JSON.stringify(body.enemy_groups.map(Number).filter(Number.isInteger)) : 'null');
      changed(['meta', 'enemies', 'activity'], activity('settings', `⚙️ ${nameOf(actor)} hat die Clan-Einstellungen geändert`, actor));
      return { ok: true };
    },

    // Rust+: server credentials and devices come from pairing notifications (pasted) or are typed in
    'PUT /rustplus': ({ body, actor }) => {
      const ip = clean(body.ip, 100), port = Number(body.port), playerId = String(body.playerId ?? '').trim(), token = String(body.playerToken ?? '').trim();
      if (!/^[\w.-]+$/.test(ip)) throw new Error('IP oder Hostname des Rust-Servers fehlt');
      if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error('App-Port fehlt (steht in der Pairing-Meldung als port)');
      if (!/^\d{17}$/.test(playerId)) throw new Error('SteamID64 (playerId) fehlt');
      if (!/^-?\d+$/.test(token)) throw new Error('Player-Token fehlt (Zahl aus der Pairing-Meldung)');
      setSetting('clan_rustplus', JSON.stringify({ ip, port, playerId, playerToken: token, proxy: !!body.proxy }));
      rpStart();
      changed(['rustplus', 'activity'], activity('rustplus', `🔌 ${nameOf(actor)} hat Rust+ eingerichtet`, actor));
      return { ok: true };
    },
    'POST /rustplus/pairing': ({ body, actor }) => {
      const p = parsePairing(body.text);
      if (!p.server && !p.entities.length) throw new Error('Keine Pairing-Daten gefunden: den ganzen Text aus der Konsole einfügen (mit ip, port, playerId, playerToken bzw. entityId).');
      if (p.server) setSetting('clan_rustplus', JSON.stringify({ ...p.server, proxy: !!(body.proxy ?? rpCfg()?.proxy) }));
      let added = 0;
      for (const e of p.entities) added += addDevice(e.entityId, e.entityType, e.entityName);
      if (p.server) rpStart();
      else if (added && RP.connected) rpRefreshDevices().then(() => changed(['rustplus'])).catch(() => {});
      const parts = [p.server && `Server ${p.server.name || p.server.ip} gekoppelt`, added && `${added} Gerät(e) dazu`].filter(Boolean);
      changed(['rustplus', 'activity'], activity('rustplus', `🔌 ${nameOf(actor)}: Rust+ ${parts.join(', ')}`, actor));
      return { server: !!p.server, devices: added };
    },
    'DELETE /rustplus': ({ actor }) => {
      setSetting('clan_rustplus', '');
      rpStart(); // stops and stays off without credentials
      changed(['rustplus', 'members', 'activity'], activity('rustplus', `🔌 ${nameOf(actor)} hat Rust+ getrennt`, actor));
      return { ok: true };
    },
    'POST /rustplus/reconnect': () => { rpStart(); changed(['rustplus']); return { ok: true }; },
    'POST /rustplus/chat': async ({ body, actor }) => {
      const msg = clean(body.message, 200);
      if (!msg) throw new Error('Nachricht fehlt');
      if (!RP.connected) throw new Error('Rust+ ist nicht verbunden');
      await RP.client.sendTeamMessage(actor ? `${nameOf(actor)}: ${msg}` : msg);
      return { ok: true };
    },
    'POST /devices': ({ body }) => {
      if (!addDevice(Number(body.entity_id), Number(body.type), body.name)) throw new Error('Entity-ID fehlt (Zahl aus der Pairing-Meldung des Geräts)');
      if (RP.connected) rpRefreshDevices().then(() => changed(['rustplus'])).catch(() => {});
      changed(['rustplus']);
      return { ok: true };
    },
    'PATCH /devices/:id': ({ body, params: [id] }) => {
      const d = device(id);
      if (!d) throw httpError(404, 'Gerät nicht gefunden');
      const role = ['raid', 'off', 'tc', 'box', ''].includes(body.role) ? body.role : d.role;
      q('UPDATE clan_devices SET name=?, role=? WHERE entity_id=?').run(clean(body.name ?? d.name, 60) || d.name, role, id);
      changed(['rustplus']);
      return { ok: true };
    },
    'DELETE /devices/:id': ({ params: [id] }) => {
      q('DELETE FROM clan_devices WHERE entity_id=?').run(id);
      changed(['rustplus']);
      return { ok: true };
    },
    'POST /devices/:id/switch': async ({ body, actor, params: [id] }) => {
      const d = device(id);
      if (!d || d.type !== 1) throw httpError(404, 'Smart Switch nicht gefunden');
      if (!RP.connected) throw new Error('Rust+ ist nicht verbunden');
      await RP.client.setEntityValue(id, !!body.value);
      q('UPDATE clan_devices SET value=? WHERE entity_id=?').run(body.value ? 1 : 0, id);
      changed(['rustplus', 'activity'], activity('device', `💡 ${nameOf(actor)} hat ${d.name} ${body.value ? 'eingeschaltet' : 'ausgeschaltet'}`, actor));
      return { ok: true };
    },

    // raid alarm: channels, test, manual alarm, "I'm on it"
    'PATCH /alarm': ({ body, actor }) => {
      const c = alarmCfg();
      const set = (k, v) => { if (v) c[k] = v; else delete c[k]; };
      const url = (v, what) => { const u = clean(v, 400); if (u && !/^https?:\/\/[^\s/]+\/\S+$/.test(u)) throw new Error(`${what}: vollständige Adresse mit https://…`); return u; };
      if (body.ntfy_url !== undefined) set('ntfy_url', url(body.ntfy_url, 'ntfy'));
      if (body.ntfy_token !== undefined) set('ntfy_token', clean(body.ntfy_token, 200));
      if (body.discord !== undefined) set('discord', url(body.discord, 'Discord-Webhook'));
      if (body.callmebot !== undefined) c.callmebot = !!body.callmebot;
      if (body.twilio_sid !== undefined) set('twilio_sid', clean(body.twilio_sid, 64));
      if (body.twilio_token !== undefined) set('twilio_token', clean(body.twilio_token, 128));
      if (body.twilio_from !== undefined) {
        if (body.twilio_from && !phoneNum(body.twilio_from)) throw new Error('Twilio-Nummer international, z. B. +4930123456');
        set('twilio_from', phoneNum(body.twilio_from));
      }
      if (body.cooldown_min !== undefined) c.cooldown_min = Math.min(120, Math.max(0, Math.round(Number(body.cooldown_min)) || 0));
      if (body.chat_command !== undefined) c.chat_command = !!body.chat_command;
      setSetting('clan_alarm', JSON.stringify(c));
      changed(['alarm', 'activity'], activity('settings', `🚨 ${nameOf(actor)} hat die Alarm-Einstellungen geändert`, actor));
      return { ok: true };
    },
    'POST /alarm/ntfy-topic': () => {
      const slug = clanName().toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'clan';
      const c = alarmCfg();
      c.ntfy_url = `https://ntfy.sh/${slug}-raid-${crypto.randomBytes(5).toString('hex')}`; // hard to guess: ntfy.sh topics are public by name
      setSetting('clan_alarm', JSON.stringify(c));
      changed(['alarm']);
      return { ntfy_url: c.ntfy_url };
    },
    'POST /alarm/test': async ({ actor }) => ({ results: await raidAlarm({ text: `ausgelöst von ${nameOf(actor)} im Dashboard`, source: 'test', test: true, by: actor }) }),
    // calls only this one person (Telegram and/or phone), no push, no Discord: everyone can check their own call
    'POST /alarm/test-call': async ({ body, actor }) => {
      const m = member(Number(body.member_id) || actor);
      if (!m?.active) throw new Error('Wen anrufen? Mitglied wählen.');
      const cfg = alarmCfg(), viaTg = cfg.callmebot && m.telegram, viaPhone = cfg.twilio_sid && cfg.twilio_token && cfg.twilio_from && m.phone;
      if (!viaTg && !viaPhone) {
        throw new Error(m.telegram || m.phone
          ? `Für ${m.name} ist kein passender Anruf-Dienst eingeschaltet (unten bei den Alarm-Kanälen CallMeBot oder Twilio einrichten).`
          : `Für ${m.name} ist weder Telegram-Name noch Handynummer eingetragen (unter Team bearbeiten).`);
      }
      const text = `Testanruf vom Clan-Dashboard für ${m.name}. Wenn du das hörst, klappt der Raid-Alarm.`;
      const results = await sendAlarm({ title: 'Test-Anruf', text, clan: clanName(), urgent: true, cfg, people: [{ name: m.name, phone: m.phone, telegram: m.telegram }], only: 'calls' });
      const w = currentWipe();
      q('INSERT INTO clan_alarms (ts, wipe_id, source, text, test, results) VALUES (?,?,?,?,?,?)').run(now(), w.id, 'test-call', `Testanruf an ${m.name}`, 1, JSON.stringify(results));
      changed(['alarm', 'activity'], activity('alarm', `📞 Testanruf an ${m.name}${actor && actor !== m.id ? ` (von ${nameOf(actor)})` : ''}`, actor, w.id));
      return { results };
    },
    'POST /alarm/trigger': async ({ body, actor }) => {
      const note = clean(body.text, 120);
      return { results: await raidAlarm({ text: `${nameOf(actor)} meldet einen Raid${note ? `: ${note}` : ''}`, source: 'dashboard', by: actor }) };
    },
    'POST /alarm/ack': ({ actor }) => {
      changed(['activity'], activity('alarm-ack', `🛡️ ${nameOf(actor)} kümmert sich um den Raid`, actor));
      return { ok: true };
    },

    // automatic farm log from Steam stats
    'POST /steam/poll': async () => {
      if (!getSetting('steam_key')) throw new Error('Im Tracker ist kein Steam-API-Key eingetragen (Einstellungen)');
      await steamPoll();
      return { ok: true };
    },
    'PATCH /steam': ({ body }) => {
      if (body.enabled !== undefined) setSetting('clan_steam_stats', body.enabled ? '1' : '0');
      changed(['steam']);
      return { ok: true };
    },

    // personal agent download: settings baked in as base64 JSON, so no quoting can break the script
    'GET /agent.ps1': ({ url, req, res }) => {
      const m = member(Number(url.searchParams.get('member')));
      const server = clean(url.searchParams.get('server') || origin(req), 200).replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s'"`<>]+$/.test(server)) throw new Error('Server-Adresse ungültig, z. B. http://1.2.3.4:8790');
      const preset = Buffer.from(JSON.stringify({ server, member: m ? m.steam_id || m.name : '', key: password() || '' })).toString('base64');
      const src = fs.readFileSync(path.join(publicDir, 'clan-agent.ps1'), 'utf8').replace("$Preset = ''", `$Preset = '${preset}'`);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="clan-agent.ps1"', 'Cache-Control': 'no-store' });
      res.end(`﻿${src.replace(/\r?\n/g, '\r\n')}`); // BOM: Windows PowerShell 5.1 then reads it as UTF-8
    },
    'GET /agent.cmd': ({ res }) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="Clan-Agent starten.cmd"', 'Cache-Control': 'no-store' });
      res.end(['@echo off', 'title Rust Clan-Agent', 'rem Startet clan-agent.ps1 aus demselben Ordner. Liest nur output_log.txt - kein Zugriff auf das Spiel.',
        'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0clan-agent.ps1"', 'pause', ''].join('\r\n'));
    },
  };

  function match(method, sub) {
    const segs = sub.split('/');
    for (const [key, fn] of Object.entries(routes)) {
      const [m, p] = key.split(' ');
      if (m !== method) continue;
      const ps = p.split('/');
      if (ps.length !== segs.length) continue;
      const params = [];
      if (ps.every((s, i) => (s.startsWith(':') ? /^\d+$/.test(segs[i]) && params.push(Number(segs[i])) : s === segs[i]))) return [fn, params];
    }
    return null;
  }

  async function readBody(req) {
    let data = '';
    req.setEncoding('utf8');
    for await (const c of req) { data += c; if (data.length > 5e6) throw httpError(413, 'Anfrage zu groß'); }
    if (!data) return {};
    let b;
    try { b = JSON.parse(data); } catch { throw new Error('Ungültiges JSON'); }
    return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  }

  // /api/clan/* on either port; trusted = tracker port (no clan password, like the rest of the tracker)
  async function handleApi(req, res, url, trusted = false) {
    const json = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const hit = match(req.method, url.pathname.slice('/api/clan'.length));
      if (!hit) return json(404, { error: 'not found' });
      const [fn, params] = hit;
      if (!fn.open && !authed(req, trusted)) return json(401, { error: 'Bitte mit dem Clan-Passwort anmelden.', auth: true });
      // JSON only: a plain HTML form from another site cannot send this, so no CSRF through it
      if (req.method !== 'GET' && !String(req.headers['content-type'] || '').includes('application/json')) return json(415, { error: 'JSON erwartet' });
      const body = req.method === 'GET' ? {} : await readBody(req);
      const aid = Number(req.headers['x-clan-member']) || 0;
      const actor = aid && member(aid)?.active ? aid : null;
      const out = await fn({ body, actor, params, url, req, res, trusted });
      if (out !== undefined && !res.headersSent) json(200, out);
    } catch (e) {
      if (!res.headersSent) json(e.status || 400, { error: e.message });
      else res.end();
    }
  }

  // ---------- the clan port: dashboard files + /api/clan/* only ----------
  function onRequest(req, res) {
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
    let url;
    try { url = new URL(req.url, 'http://clan'); } catch { res.writeHead(400); return res.end(); }
    if (url.pathname.startsWith('/api/clan/')) return handleApi(req, res, url, false);
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const file = STATIC[url.pathname];
    if (!file || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    fs.readFile(path.join(publicDir, file[0]), (err, data) => {
      if (err) { res.writeHead(500); return res.end(); }
      res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }

  currentWipe(); // first start: create the first wipe from the template
  setInterval(() => { try { mirrorLocal(); } catch (e) { console.error('clan mirror:', e.message); } }, 15000).unref();
  rpStart(); // Rust+, if paired

  const PORT = Number(process.env.CLAN_PORT ?? 8790); // CLAN_PORT=0: no own port, only /clan.html on the tracker port
  const HOST = process.env.CLAN_HOST || ctx.host || '0.0.0.0';
  let server = null;
  if (PORT && PORT !== ctx.trackerPort) {
    server = http.createServer(onRequest);
    server.on('error', e => console.error(`Clan-Dashboard: Port ${PORT} geht nicht (${e.code || e.message}). Anderen Port mit CLAN_PORT setzen.`));
    server.listen(PORT, HOST, () => console.log(`Clan-Dashboard läuft auf http://${HOST}:${PORT}`));
  }
  return { handleApi, onPoll, port: server ? PORT : null, host: HOST, close: () => { rpStop(); server?.close(); } };
}

module.exports = { startClan };
