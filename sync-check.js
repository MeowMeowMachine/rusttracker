// Self-check for GitHub sync: fake GitHub API + two tracker instances (A, B) with separate DBs.
// Run: node sync-check.js   (uses ports 8801-8803, temp folders, cleans up after itself)
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

let file = null, sha = 0;
const fake = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.url === '/user') return res.end(JSON.stringify({ login: 'tester' }));
  if (req.method === 'GET') {
    if (!file) { res.writeHead(404); return res.end('{}'); }
    if ((req.headers.accept || '').includes('raw')) return res.end(file);
    return res.end(JSON.stringify({ sha: String(sha) }));
  }
  if (req.method === 'PUT') {
    const b = JSON.parse(body);
    if (file && b.sha !== String(sha)) { res.writeHead(409); return res.end('{}'); }
    file = Buffer.from(b.content, 'base64').toString(); sha++;
    return res.end('{}');
  }
}).listen(8803);

const dirs = [], procs = [];
function start(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-'));
  dirs.push(dir);
  // no Rust log: otherwise a real output_log.txt on this PC adds its killers as players
  const pre = new DatabaseSync(path.join(dir, 'tracker.db'));
  pre.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); INSERT INTO settings VALUES ('rust_log', '');");
  pre.close();
  const p = spawn(process.execPath, ['--no-warnings', path.join(__dirname, 'server.js')],
    { env: { ...process.env, PORT: port, DATA_DIR: dir, GH_API: 'http://127.0.0.1:8803', CLAN_PORT: '0' }, stdio: 'ignore' });
  procs.push(p);
  return `http://127.0.0.1:${port}`;
}
const api = async (base, method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};
const wait = ms => new Promise(r => setTimeout(r, ms));
const gh = { gh_token: 'x', gh_repo: 'me/data', sync_enabled: false, sync_players: true, sync_servers: true, sync_groups: true, sync_history: true };

(async () => {
  try {
    const A = start(8801), B = start(8802);
    await wait(1500);
    await api(A, 'POST', '/api/settings', gh);
    await api(B, 'POST', '/api/settings', gh);
    assert.equal((await api(A, 'GET', '/api/state')).settings.gh_user, 'tester');

    const g = await api(A, 'POST', '/api/groups', { name: 'Clan' });
    await api(A, 'POST', '/api/players', { steam: '76561197960287930', group_id: g.id });
    await api(A, 'POST', '/api/poll');

    const sa = await api(A, 'POST', '/api/sync');
    assert.ok(sa.ok, sa.message);
    const sb = await api(B, 'POST', '/api/sync');
    assert.ok(sb.ok, sb.message);
    const stB = await api(B, 'GET', '/api/state');
    assert.equal(stB.players.length, 1, 'B got player');
    assert.equal(stB.groups[0]?.name, 'Clan', 'B got group');
    assert.equal(stB.members.length, 1, 'B got membership');
    const hist = await api(B, 'GET', `/api/data?kind=player&id=${stB.players[0].id}&days=0`);
    assert.ok(hist.samples.length >= 1, 'B got history');

    // second sync on A must not duplicate anything
    await api(A, 'POST', '/api/sync');
    const stA = await api(A, 'GET', '/api/state');
    assert.equal(stA.players.length, 1);
    assert.equal(stA.groups.length, 1);
    console.log('sync check OK:', sb.message);
  } catch (e) {
    console.error('sync check FAILED:', e.message);
    process.exitCode = 1;
  } finally {
    procs.forEach(p => p.kill());
    fake.close();
    await wait(500);
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
})();
