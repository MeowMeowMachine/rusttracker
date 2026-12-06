// Rust's lifetime player stats from the Steam Web API (official, read-only; the game is not touched).
// Needs a Steam Web API key and "game details: public" in the player's Steam privacy settings.
// Stats count across all servers and are updated when the game sends them to Steam.
'use strict';
const { SHORT_TO_RESOURCE } = require('./rustitems');

const STEAM_API = () => process.env.STEAM_API || 'https://api.steampowered.com'; // overridable for tests

async function fetchRustStats(key, steamId) {
  const r = await fetch(`${STEAM_API()}/ISteamUserStats/GetUserStatsForGame/v2/?appid=252490&key=${encodeURIComponent(key)}&steamid=${encodeURIComponent(steamId)}`, {
    headers: { 'User-Agent': 'player-tracker/1.0' }, signal: AbortSignal.timeout(15000),
  });
  const text = await r.text().catch(() => '');
  let j = null;
  try { j = JSON.parse(text); } catch { /* Steam answers errors with an HTML page */ }
  const err = String(j?.playerstats?.error || '');
  // a wrong key and a private profile can both come back as 403: the body tells them apart
  if (r.status === 401 || /verify your\s*(<pre>)?\s*key=/i.test(text)) throw new Error('Steam-API-Key ungültig');
  if (/not public|private/i.test(err) || r.status === 403 || r.status === 500) throw new Error('Spieldetails im Steam-Profil nicht öffentlich');
  if (/no stats/i.test(err) || r.status === 400) throw new Error('keine Rust-Statistik für dieses Profil (nie gespielt oder Spieldetails privat)');
  if (!r.ok) throw new Error(`Steam antwortet mit ${r.status}`);
  const list = j?.playerstats?.stats;
  if (!Array.isArray(list)) throw new Error('keine Rust-Statistik (Spieldetails nicht öffentlich?)');
  return Object.fromEntries(list.filter(s => s?.name && Number.isFinite(Number(s.value))).map(s => [String(s.name), Number(s.value)]));
}

// "harvest.wood", "harvested_stones", "acquired_scrap", "wood_harvested", ... -> farm resource id, or null
const VERB = '(?:harvest(?:ed)?|acquired|gather(?:ed)?|collect(?:ed)?)';
const BEFORE = new RegExp(`^${VERB}[._](.+)$`, 'i'), AFTER = new RegExp(`^(.+?)[._]${VERB}$`, 'i');
function farmResource(stat) {
  const s = String(stat), m = BEFORE.exec(s) || AFTER.exec(s);
  return m ? SHORT_TO_RESOURCE[m[1].toLowerCase()] || null : null;
}

// stats the dashboard shows per member and wipe
const COMBAT = { kill_player: 'Kills', deaths: 'Tode', headshot: 'Headshots', bullet_fired: 'Schüsse', bullet_hit_player: 'Treffer auf Spieler' };

module.exports = { fetchRustStats, farmResource, COMBAT };
