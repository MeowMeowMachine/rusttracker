// Parser for Rust's client log file (output_log.txt). Pure functions, no I/O, no game access.
// Understands "You died: killed by NAME (STEAMID64)", the server from "Connecting: host:port"
// and the table the `combatlog` console command prints (its rows carry no timestamp).
// Same line format as the tracker's own reader in server.js.
'use strict';

const LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\|[^|]*\|(.*)$/;
const ROW = /^\d+(\.\d+)?s\s/;

// one combatlog table row, sliced by the header's column positions
function parseCombatRow(cols, line) {
  const r = {};
  cols.forEach((c, i) => { r[c.name] = line.slice(c.at, cols[i + 1]?.at ?? line.length).trim(); });
  return r;
}

// Stateful per player: keeps the last server and an open combatlog table between lines.
// feed(lines) returns events in log order:
//   { type: 'death', ts, cause, killer, killer_steam, server }
//   { type: 'combat', ts, rows }   (only rows where "you" is attacker or target)
// An open combatlog table is closed at the end of every feed() call.
function createLogParser() {
  let server = '', combat = null;
  const out = [];
  const finish = () => {
    if (combat) {
      const rows = combat.rows.filter(r => r.target === 'you' || r.attacker === 'you').slice(0, 60);
      if (rows.length) out.push({ type: 'combat', ts: combat.ts, rows });
    }
    combat = null;
  };
  function line(l) {
    const m = l.match(LINE);
    if (!m) {
      if (combat && ROW.test(l)) combat.rows.push(parseCombatRow(combat.cols, l));
      else if (combat && l.trim() === '') finish();
      return;
    }
    finish();
    const ts = Math.floor(Date.parse(m[1]) / 1000), msg = m[2];
    let x;
    if ((x = msg.match(/^Connecting: (\S+)/))) server = x[1];
    else if ((x = msg.match(/^You died: (?:killed by )?(.+?)(?: \((\d{17})\))?\s*$/))) {
      out.push({
        type: 'death', ts, cause: x[2] ? 'player' : x[1],
        killer: x[2] ? x[1].replace(/​/g, '') : null, killer_steam: x[2] || null, server: server || null,
      });
    } else if (msg.startsWith('time ') && msg.includes('attacker') && msg.includes('target')) {
      combat = { ts, cols: [...msg.matchAll(/\S+/g)].map(c => ({ name: c[0], at: c.index })), rows: [] };
    }
  }
  return {
    feed(lines) { for (const l of lines) line(String(l ?? '')); finish(); return out.splice(0); },
    get server() { return server; },
  };
}

const weaponName = w => (w || '').replace(/\.entity$|\.weapon$/, '');

// Short facts about a death from its combatlog rows: killing hit, hits taken, killer's server player id.
function combatSummary(rows) {
  const onYou = (rows || []).filter(r => r.target === 'you' && r.attacker !== 'you');
  const kill = onYou.find(r => r.info === 'killed') || null;
  const count = new Map();
  for (const r of onYou) if (/^player_\d+$/.test(r.attacker)) count.set(r.attacker, (count.get(r.attacker) || 0) + 1);
  const pid = (kill && /^player_\d+$/.test(kill.attacker) ? kill.attacker : null) || [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const main = kill || onYou.find(r => r.attacker === pid) || onYou[0] || null;
  const dist = parseFloat(main?.distance);
  return {
    hits: onYou.length,
    weapon: main ? weaponName(main.weapon) || null : null,
    area: main?.area || null,
    distance: Number.isFinite(dist) ? dist : null,
    killer_pid: pid,
  };
}

module.exports = { createLogParser, combatSummary, parseCombatRow, weaponName };
