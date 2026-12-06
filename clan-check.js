// Self-check for the clan dashboard: log parser, clan API on its own port, live events (SSE), password,
// agent download, new wipe; on Windows also the real PowerShell agent against a fake output_log.txt.
// Run: node clan-check.js   (uses ports 8811/8812 and a temp folder, cleans up after itself)
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createLogParser, combatSummary } = require('./rustlog');
const { TEMPLATE } = require('./wipe-plan');

const TRACKER = 'http://127.0.0.1:8811', CLAN = 'http://127.0.0.1:8812';
const wait = ms => new Promise(r => setTimeout(r, ms));
let cookie = '';

async function req(base, method, url, body, headers = {}) {
  const r = await fetch(base + url, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, json, text, headers: r.headers };
}
async function ok(base, method, url, body, headers) {
  const r = await req(base, method, url, body, headers);
  if (r.status !== 200) throw new Error(`${method} ${url}: ${r.status} ${r.text}`);
  return r.json;
}
const as = id => ({ 'X-Clan-Member': String(id) });

// a combatlog table the way Rust writes it: header line with the log prefix, rows without, columns by position
function combatLines(iso, rows) {
  const cols = ['time', 'attacker', 'id', 'target', 'id', 'weapon', 'ammo', 'area', 'distance', 'old_hp', 'new_hp', 'info'];
  const w = [9, 14, 8, 14, 8, 20, 14, 8, 10, 8, 8, 8];
  const line = vals => vals.map((v, i) => String(v).padEnd(w[i])).join('').trimEnd();
  return [`${iso}|Info|${line(cols)}`, ...rows.map(line), ''];
}
const LOG = [
  '2026-12-06T18:00:00.000Z|Info|Connecting: 1.2.3.4:28015',
  '2026-12-06T18:05:10.123Z|Info|You died: killed by EnemyGuy (76561198000000001)',
  ...combatLines('2026-12-06T18:05:20.000Z', [
    ['12.3s', 'player_123', '11', 'you', '22', 'ak47u.entity', 'riflebullet', 'chest', '45.2m', '100.0', '62.0', ''],
    ['11.8s', 'player_123', '11', 'you', '22', 'ak47u.entity', 'riflebullet', 'head', '45.1m', '62.0', '0.0', 'killed'],
    ['13.0s', 'you', '22', 'player_123', '11', 'lr300.entity', 'riflebullet', 'chest', '44.9m', '100.0', '70.0', ''],
  ]),
];

function parserCheck() {
  const p = createLogParser();
  const ev = p.feed(LOG);
  assert.equal(ev.length, 2);
  assert.deepEqual(ev[0], { type: 'death', ts: Math.floor(Date.parse('2026-12-06T18:05:10.123Z') / 1000), cause: 'player', killer: 'EnemyGuy', killer_steam: '76561198000000001', server: '1.2.3.4:28015' });
  assert.equal(ev[1].type, 'combat');
  assert.equal(ev[1].rows.length, 3);
  assert.deepEqual(combatSummary(ev[1].rows), { hits: 2, weapon: 'ak47u', area: 'head', distance: 45.1, killer_pid: 'player_123' });
  // the server is remembered between batches; deaths without a player killer keep their cause
  assert.deepEqual(p.feed(['2026-12-06T19:00:00.000Z|Info|You died: Cold'])[0],
    { type: 'death', ts: Math.floor(Date.parse('2026-12-06T19:00:00Z') / 1000), cause: 'Cold', killer: null, killer_steam: null, server: '1.2.3.4:28015' });
  console.log('ok  log parser (death, server, combatlog table, summary)');
}

// minimal Server-Sent Events reader; next() only sees events that arrive after it was called
function sse(url) {
  const ctrl = new AbortController(), events = [];
  let waiters = [];
  (async () => {
    const r = await fetch(url, { headers: cookie ? { Cookie: cookie } : {}, signal: ctrl.signal });
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = { event: 'message', data: '' };
        for (const l of block.split('\n')) {
          if (l.startsWith('event: ')) ev.event = l.slice(7);
          else if (l.startsWith('data: ')) ev.data += l.slice(6);
        }
        if (!ev.data) continue;
        ev.json = JSON.parse(ev.data);
        events.push(ev);
        waiters = waiters.filter(w => !w(ev));
      }
    }
  })().catch(() => {});
  const next = (pred, ms = 4000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('expected live event did not arrive')), ms);
    waiters.push(ev => { if (!pred(ev)) return false; clearTimeout(t); resolve(ev); return true; });
  });
  return { next, close: () => ctrl.abort() };
}

let proc = null, serverOut = '';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clan-check-'));
async function startServer() {
  // settings before the first start: no Rust log of this PC, no auto-tracking of killers (keeps the check offline)
  const pre = new DatabaseSync(path.join(dir, 'tracker.db'));
  pre.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); INSERT INTO settings VALUES ('rust_log', ''), ('auto_track_killers', '0');");
  pre.close();
  proc = spawn(process.execPath, ['--no-warnings', path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: '8811', HOST: '127.0.0.1', CLAN_PORT: '8812', CLAN_HOST: '127.0.0.1', CLAN_PASSWORD: '', DATA_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', c => { serverOut += c; });
  proc.stderr.on('data', c => { serverOut += c; });
  for (let i = 0; i < 60; i++) {
    try { if ((await req(CLAN, 'GET', '/api/clan/auth')).status === 200) return; } catch { /* not up yet */ }
    await wait(200);
  }
  throw new Error('server did not start');
}

async function apiCheck() {
  // the clan port serves the dashboard only, never the tracker's admin page or API
  assert.equal((await req(CLAN, 'GET', '/')).status, 200);
  for (const u of ['/index.html', '/api/state', '/api/settings', '/clan-agent.ps1', '/../server.js']) assert.equal((await req(CLAN, 'GET', u)).status, 404, u);
  assert.equal((await req(TRACKER, 'GET', '/clan.html')).status, 200);
  let st = await ok(CLAN, 'GET', '/api/clan/state');
  assert.equal(st.tasks.length, TEMPLATE.length);
  assert.equal(st.meta.phases.length, 7);

  const basti = (await ok(CLAN, 'POST', '/api/clan/members', { name: 'Basti' })).id;
  const tim = (await ok(CLAN, 'POST', '/api/clan/members', { name: 'Tim' })).id;
  assert.equal((await req(CLAN, 'POST', '/api/clan/members', { name: 'basti' })).status, 400); // names are unique
  await ok(CLAN, 'PATCH', `/api/clan/members/${tim}`, { tags: ['Farmer', 'Comps', 'PvP'], focus: 'Sulfur farmen' }, as(basti));

  // live: Tim checks a task off, Basti's open dashboard hears it with who did it
  const s = sse(`${CLAN}/api/clan/events?member=${basti}`);
  await wait(300);
  const [t0, t1] = st.tasks;
  let ev = s.next(e => e.event === 'change' && e.json.what.includes('tasks'));
  await ok(CLAN, 'PATCH', `/api/clan/tasks/${t0.id}`, { status: 'done' }, as(tim));
  ev = await ev;
  assert.match(ev.json.activity.text, /Tim hat „.+“ erledigt/);
  // "Übernehmen": doing and assigned to whoever clicked
  await ok(CLAN, 'PATCH', `/api/clan/tasks/${t1.id}`, { status: 'doing' }, as(basti));
  await ok(CLAN, 'PATCH', `/api/clan/tasks/${t1.id}`, { priority: 1, phase: 'late' }, as(basti));
  st = await ok(CLAN, 'GET', '/api/clan/state?only=tasks');
  assert.equal(st.meta, undefined); // only the sections asked for
  const a = st.tasks.find(t => t.id === t0.id), b = st.tasks.find(t => t.id === t1.id);
  assert.equal(a.status_by, tim);
  assert.deepEqual([b.status, b.assignees, b.priority, b.phase], ['doing', [basti], 1, 'late']);
  await ok(CLAN, 'POST', '/api/clan/tasks', { title: 'Sulfur-Quarry bewachen', phase: 'mid', priority: 1, roles: ['Defender'], assignees: [tim] }, as(basti));
  console.log('ok  members, tasks, live check-off seen by others');

  // agent: death in one batch, combatlog in the next; a restarted agent sending everything again adds nothing
  ev = s.next(e => e.event === 'change' && e.json.what.includes('deaths'));
  let r = await ok(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', agent: 'test', lines: LOG.slice(0, 2) });
  assert.equal(r.deaths, 1);
  assert.match((await ev).json.activity.text, /Basti wurde von EnemyGuy getötet/);
  r = await ok(CLAN, 'POST', '/api/clan/ingest', { member: 'basti', lines: LOG.slice(2) });
  assert.equal(r.combat, 1);
  r = await ok(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', lines: LOG });
  assert.deepEqual([r.deaths, r.combat], [0, 0]);
  assert.equal((await req(CLAN, 'POST', '/api/clan/ingest', { member: 'Niemand', lines: [] })).status, 404);
  st = await ok(CLAN, 'GET', '/api/clan/state?only=deaths,members');
  assert.equal(st.deaths.length, 1);
  const d = st.deaths[0];
  assert.deepEqual([d.killer, d.weapon, d.area, d.hits, d.has_combat, d.killer_pid], ['EnemyGuy', 'ak47u', 'head', 2, 1, 'player_123']);
  assert.ok(st.members.find(m => m.id === basti).agent_seen);
  assert.equal((await ok(CLAN, 'GET', `/api/clan/deaths/${d.id}`)).combat.length, 3);
  console.log('ok  agent ingest: death + combatlog, no duplicates, unknown member refused');

  await ok(CLAN, 'POST', '/api/clan/deaths', { member_id: tim, killer: 'Roamer', weapon: 'Bogen', note: 'am Outpost' }, as(tim));
  await ok(CLAN, 'POST', '/api/clan/farm', { items: [{ resource: 'sulfur', amount: 5000 }, { resource: 'wood', amount: 12000 }] }, as(tim));
  assert.equal((await req(CLAN, 'POST', '/api/clan/farm', { resource: 'wood', amount: 5 })).status, 400); // nobody chosen
  assert.equal((await req(CLAN, 'POST', '/api/clan/farm', { resource: 'wood', amount: -5 }, as(tim))).status, 400);
  await ok(CLAN, 'POST', '/api/clan/timers', { title: 'Upkeep', minutes: 90 }, as(basti));
  await ok(CLAN, 'POST', '/api/clan/track', { steam: '76561198000000001', name: 'EnemyGuy', group_name: 'Feinde' }, as(basti));
  st = await ok(CLAN, 'GET', '/api/clan/state');
  assert.deepEqual([st.deaths.length, st.farm.length, st.timers.length], [2, 2, 1]);
  const g = st.enemies.find(x => x.name === 'Feinde');
  assert.deepEqual([g.players[0].steam_id, g.players[0].kills], ['76561198000000001', 1]);
  assert.ok(st.deaths.find(x => x.killer === 'EnemyGuy').killer_player);
  assert.ok(!st.enemies.some(x => x.id === st.meta.clan_group_id)); // own clan is not an enemy
  assert.ok(st.activity.length >= 8);
  // only JSON requests can change anything (a form on another site cannot send JSON)
  assert.equal((await fetch(`${CLAN}/api/clan/timers`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  s.close();
  console.log('ok  manual death, farm run, timer, track killer into enemy radar, JSON-only writes');
  return { basti, tim };
}

async function passwordCheck({ basti }) {
  await ok(TRACKER, 'POST', '/api/settings', { clan_password: 'geheim' });
  assert.equal((await req(CLAN, 'GET', '/api/clan/state')).status, 401);
  assert.equal((await req(CLAN, 'GET', '/api/clan/auth')).json.required, true);
  assert.equal((await req(CLAN, 'GET', '/')).status, 200); // login page itself is public
  assert.equal((await req(TRACKER, 'GET', '/api/clan/state?only=members')).status, 200); // tracker port is trusted
  assert.equal((await req(CLAN, 'POST', '/api/clan/login', { password: 'falsch' })).status, 401);
  const r = await req(CLAN, 'POST', '/api/clan/login', { password: 'geheim' });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await req(CLAN, 'GET', '/api/clan/state?only=meta')).status, 200);
  const saved = cookie;
  cookie = '';
  assert.equal((await req(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', lines: [] })).status, 401);
  assert.equal((await req(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', key: 'geheim', lines: [] })).status, 200);
  cookie = saved;
  // personal agent download: BOM for Windows PowerShell, settings baked in
  const dl = await fetch(`${CLAN}/api/clan/agent.ps1?member=${basti}&server=${encodeURIComponent('http://pi.local:8790')}`, { headers: { Cookie: cookie } });
  const bytes = Buffer.from(await dl.arrayBuffer());
  assert.equal(dl.status, 200);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const preset = JSON.parse(Buffer.from(bytes.toString().match(/\$Preset = '([A-Za-z0-9+/=]+)'/)[1], 'base64').toString());
  assert.deepEqual(preset, { server: 'http://pi.local:8790', member: 'Basti', key: 'geheim' });
  assert.equal((await req(CLAN, 'GET', `/api/clan/agent.ps1?member=${basti}&server=${encodeURIComponent("x' ; evil")}`)).status, 400);
  console.log('ok  clan password, login cookie, agent key, personal agent download');
}

// the real agent in Windows PowerShell 5.1 against a log file that stays open for writing, like Rust keeps it
async function agentCheck({ tim }) {
  if (process.platform !== 'win32') return console.log('--  PowerShell agent check skipped (not Windows)');
  const log = path.join(dir, 'output_log.txt'), script = path.join(dir, 'clan-agent.ps1');
  const iso = s => new Date((Math.floor(Date.now() / 1000) + s) * 1000).toISOString();
  const writer = fs.openSync(log, 'a');
  fs.writeSync(writer, `${iso(-60)}|Info|Connecting: 5.6.7.8:28015\n`);
  const dl = await fetch(`${CLAN}/api/clan/agent.ps1?member=${tim}&server=${encodeURIComponent(CLAN)}`, { headers: { Cookie: cookie } });
  fs.writeFileSync(script, Buffer.from(await dl.arrayBuffer()));
  const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-LogPath', log, '-Interval', '1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  ps.stdout.on('data', c => { out += c; });
  ps.stderr.on('data', c => { out += c; });
  try {
    for (let i = 0; i < 80 && !/Verbunden/.test(out); i++) await wait(250);
    assert.match(out, /Verbunden als Tim/, out);
    fs.writeSync(writer, `${[`${iso(0)}|Info|You died: killed by Ðrachen Ünïcode (76561198000000003)`,
      ...combatLines(iso(4), [['3.0s', 'player_77', '1', 'you', '2', 'bolt_rifle.entity', 'riflebullet', 'head', '120.5m', '100.0', '0.0', 'killed']])].join('\n')}\n`);
    let d = null;
    for (let i = 0; i < 60 && !d?.has_combat; i++) {
      await wait(250);
      d = (await ok(CLAN, 'GET', '/api/clan/state?only=deaths')).deaths.find(x => x.killer_steam === '76561198000000003');
    }
    assert.ok(d?.has_combat, `agent did not report death + combatlog\n${out}`);
    assert.deepEqual([d.killer, d.weapon, d.distance, d.member_id, d.server], ['Ðrachen Ünïcode', 'bolt_rifle', 120.5, tim, '5.6.7.8:28015']);
    console.log('ok  PowerShell agent: personal download runs, reads the open log, sends death + combatlog (UTF-8)');
  } finally {
    ps.kill();
    fs.closeSync(writer);
  }
}

async function wipeCheck() {
  let st = await ok(CLAN, 'GET', '/api/clan/state?only=meta,tasks');
  const old = st.meta.wipe.id, n = st.tasks.length;
  const w = await ok(CLAN, 'POST', '/api/clan/wipes', { name: 'Wipe 2', from: 'last' });
  st = await ok(CLAN, 'GET', '/api/clan/state');
  assert.deepEqual([st.meta.wipe.id, st.tasks.length, st.farm.length, st.deaths.length, st.timers.length], [w.id, n, 0, 0, 0]);
  assert.ok(st.tasks.every(t => t.status === 'open'));
  assert.ok(st.tasks.some(t => t.title === 'Sulfur-Quarry bewachen' && t.assignees.length === 1));
  assert.ok(st.meta.wipes.find(x => x.id === old).ended);
  assert.equal((await ok(CLAN, 'GET', `/api/clan/state?wipe=${old}&only=farm`)).farm.length, 2);
  const fresh = await ok(CLAN, 'POST', '/api/clan/wipes', { name: 'Wipe 3' });
  st = await ok(CLAN, 'GET', '/api/clan/state?only=tasks,meta');
  assert.deepEqual([st.meta.wipe.id, st.tasks.length], [fresh.id, TEMPLATE.length]);
  console.log('ok  new wipe (from last wipe and from template), old wipe stays readable');
}

(async () => {
  let failed = false;
  try {
    parserCheck();
    await startServer();
    const ids = await apiCheck();
    await passwordCheck(ids);
    await agentCheck(ids);
    await wipeCheck();
    console.log('all clan checks passed');
  } catch (e) {
    failed = true;
    console.error('FAILED:', e.stack || e.message);
    if (serverOut) console.error(`--- server output ---\n${serverOut.slice(-3000)}`);
  } finally {
    proc?.kill();
    await wait(500);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    process.exit(failed ? 1 : 0);
  }
})();
