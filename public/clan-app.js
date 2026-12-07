// Clan dashboard UI. Talks to /api/clan/* and listens to /api/clan/events (Server-Sent Events),
// so a checked task, a death or a farm entry shows up for everyone within a second.
// Everything from the server is escaped before it goes into the page (player names come from the game).
// No inline handlers (the clan port sends a strict Content-Security-Policy): clicks, inputs and forms
// are handled by the delegated listeners at the bottom via data-act / data-model / data-draft / data-submit.
'use strict';

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n || 0).toLocaleString('de-DE');
function short(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',')} Mio`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace('.0', '').replace('.', ',')}k`;
  return String(n);
}
let skew = 0; // server clock minus browser clock, in seconds
const nowS = () => Date.now() / 1000 + skew;
const dt = (ts, o) => new Date(ts * 1000).toLocaleString('de-DE', o);
const fmtTime = ts => dt(ts, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const fmtFull = ts => dt(ts, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
function agoText(ts) {
  const s = Math.max(0, nowS() - ts);
  return s < 45 ? 'gerade eben' : s < 3600 ? `vor ${Math.max(1, Math.round(s / 60))} min` : s < 86400 ? `vor ${Math.floor(s / 3600)} h` : `vor ${Math.floor(s / 86400)} T`;
}
const ago = ts => (ts ? `<time data-ago="${Number(ts)}" title="${esc(fmtFull(ts))}">${agoText(ts)}</time>` : '');
function leftText(ts) {
  const s = Math.round(ts - nowS());
  if (s <= 0) return 'abgelaufen';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m}:${String(sec).padStart(2, '0')} min`;
}

// ---------- game vocabulary ----------
const STATUS_DE = { ingame: 'spielt Rust', invisible: 'in Rust (Steam unsichtbar)', online: 'online, nicht in Rust', offline: 'offline', private: 'Steam-Profil privat', unknown: 'Status unbekannt', dead: 'im Spiel, tot' };
const ONLINE = new Set(['online', 'ingame', 'invisible']);
const PLAYING = new Set(['ingame', 'invisible']);
const CAUSE_DE = { player: 'Spieler', Suicide: 'Selbstmord / F1 kill', Cold: 'Kälte', Heat: 'Hitze', Hunger: 'Hunger', Thirst: 'Durst', Drowned: 'Ertrunken', Fall: 'Sturz', Bleeding: 'Verblutet', Radiation: 'Strahlung', entity: 'Objekt, NPC oder Falle', Unbekannt: 'Unbekannt' };
const AREA_DE = { head: 'Kopf', chest: 'Brust', stomach: 'Bauch', pelvis: 'Becken', arm: 'Arm', hand: 'Hand', leg: 'Bein', foot: 'Fuß', generic: 'Körper' };
const WEAPONS = {
  ak47u: 'AK', 'rifle.ak': 'AK', lr300: 'LR-300', 'rifle.lr300': 'LR-300', bolt_rifle: 'Bolt Action', 'rifle.bolt': 'Bolt Action',
  semi_auto_rifle: 'SAR', 'rifle.semiauto': 'SAR', m39: 'M39', 'rifle.m39': 'M39', l96: 'L96', 'rifle.l96': 'L96',
  thompson: 'Thompson', 'smg.thompson': 'Thompson', smg: 'Custom SMG', 'smg.2': 'Custom SMG', mp5: 'MP5', 'smg.mp5': 'MP5',
  python: 'Python', 'pistol.python': 'Python', revolver: 'Revolver', 'pistol.revolver': 'Revolver', semi_auto_pistol: 'Semi-Pistole',
  'pistol.semiauto': 'Semi-Pistole', m92: 'M92', 'pistol.m92': 'M92', pistol_eoka: 'Eoka', 'pistol.eoka': 'Eoka', nailgun: 'Nailgun',
  shotgun_pump: 'Pump Shotgun', 'shotgun.pump': 'Pump Shotgun', double_shotgun: 'Double Barrel', 'shotgun.double': 'Double Barrel',
  shotgun_waterpipe: 'Waterpipe', 'shotgun.waterpipe': 'Waterpipe', spas12: 'Spas-12', 'shotgun.spas12': 'Spas-12', m4_shotgun: 'M4 Shotgun',
  bow_hunting: 'Bogen', 'bow.hunting': 'Bogen', compound_bow: 'Compound Bow', 'bow.compound': 'Compound Bow', crossbow: 'Crossbow',
  m249: 'M249', 'lmg.m249': 'M249', hmlmg: 'HMLMG', minigun: 'Minigun', spear_wooden: 'Holzspeer', spear_stone: 'Steinspeer',
  'rocket.launcher': 'Raketenwerfer', grenade_f1: 'Granate',
};
const weapon = w => { const k = String(w || '').replace(/\.(entity|weapon|deployed)$/, ''); return WEAPONS[k] || k; };
// Raid counts per building part (common raid charts, 2026) and sulfur per explosive
const RAID = [
  { name: 'Holztür', rockets: 1, c4: 1, satchels: 2, explo: 18 },
  { name: 'Sheet-Metal-Tür', rockets: 2, c4: 1, satchels: 4, explo: 63 },
  { name: 'Garage Door', rockets: 3, c4: 2, satchels: 9, explo: 150 },
  { name: 'Armored Door', rockets: 4, c4: 2, satchels: 12, explo: 200 },
  { name: 'Holzwand', rockets: 2, c4: 1, satchels: 3, explo: 49 },
  { name: 'Steinwand', rockets: 4, c4: 2, satchels: 10, explo: 185 },
  { name: 'Sheet-Metal-Wand', rockets: 8, c4: 4, satchels: 23, explo: 400 },
  { name: 'Armored-Wand', rockets: 15, c4: 8, satchels: 46, explo: 799 },
  { name: 'High External Stone Wall', rockets: 4, c4: 2, satchels: 10, explo: 185 },
];
const METHODS = [['rockets', 'Raketen'], ['c4', 'C4'], ['satchels', 'Satchels'], ['explo', 'Explo Ammo']];
const SULFUR = { rockets: 1400, c4: 2200, satchels: 480, explo: 25 };

// ---------- state ----------
const S = { meta: null, members: [], tasks: [], deaths: [], farm: [], timers: [], activity: [], enemies: [], rustplus: null, alarm: null, steam: null, rev: 0, wipe_id: null };
const SECTIONS = ['meta', 'members', 'tasks', 'deaths', 'farm', 'timers', 'activity', 'enemies', 'rustplus', 'alarm', 'steam'];
const ui = {
  view: 'home', wipe: null, me: Number(localStorage.getItem('clan_me')) || null, live: false, deferred: false,
  plan: { q: '', show: 'all', role: '', cat: '', member: '' }, newTask: false, openTask: null, editTask: null,
  editMember: null, drafts: {}, f: {}, scrollTo: null,
  kills: { member: '', range: 'wipe' }, openDeath: null, combat: {}, deathForm: false, agentFor: '',
  farm: { res: 'wood', range: 'wipe', for: '' },
  raid: (() => { try { return JSON.parse(localStorage.getItem('clan_raid') || '{}'); } catch { return {}; } })(),
  flash: new Set(), fired: new Set(), loginErr: '',
};

const M = id => S.members.find(m => m.id === Number(id));
const mName = id => M(id)?.name || 'Jemand';
const activeMembers = () => S.members.filter(m => m.active);
const phaseOf = id => S.meta.phases.find(p => p.id === id);
const phaseIdx = id => S.meta.phases.findIndex(p => p.id === id);
const prioName = id => S.meta.priorities.find(p => p.id === id)?.name || '';
const roleOf = id => S.meta.roles.find(r => r.id === id) || { id, icon: '🏷️', color: '#8a8f87' };
const res = id => S.meta.resources.find(r => r.id === id) || { id, name: id, icon: '📦', quick: [1, 10, 100, 1000] };
const agentOn = m => !!m.agent_seen && nowS() - m.agent_seen < (S.meta.agent_active || 180);
const taskOf = el => S.tasks.find(t => t.id === Number(el.dataset.id));
const initials = n => (String(n || '?').match(/[\p{L}\p{N}]/gu) || ['?']).slice(0, 2).join('').toUpperCase();
function avatar(m, size = '') {
  if (m?.avatar && /^https:\/\//.test(m.avatar)) return `<img class="av ${size}" src="${esc(m.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  return `<span class="av ini ${size}" style="--h:${(Number(m?.id || 0) * 67) % 360}" aria-hidden="true">${esc(initials(m?.name))}</span>`;
}
const chip = id => { const r = roleOf(id); return `<span class="chip" style="--c:${esc(r.color)}">${esc(r.icon)} ${esc(r.id)}</span>`; };
const dot = st => `<span class="dot ${esc(st || 'unknown')}" title="${esc(STATUS_DE[st] || 'kein Status')}"></span>`;
// Rust+ knows best (in the game, alive or dead); otherwise the tracker's Steam status
const memberState = m => (m.ingame ? (m.ingame.online ? (m.ingame.alive ? 'ingame' : 'dead') : 'offline') : m.status);
const memberStatusText = m => (m.ingame
  ? (m.ingame.online ? (m.ingame.alive ? 'im Spiel' : `im Spiel, tot ${m.ingame.since ? agoText(m.ingame.since) : ''}`) : 'nicht im Spiel')
  : m.steam_id ? STATUS_DE[m.status] || 'Status kommt beim nächsten Abgleich' : 'ohne Steam-Profil');
const memberOptions = (sel, empty = '') => (empty ? `<option value="">${esc(empty)}</option>` : '') +
  activeMembers().map(m => `<option value="${m.id}" ${m.id === Number(sel) ? 'selected' : ''}>${esc(m.name)}</option>`).join('');

// ---------- server ----------
async function api(method, url, body) {
  const r = await fetch(url, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Clan-Member': String(ui.me || '') },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.auth) { renderGate(); throw new Error(j.error || 'Bitte anmelden'); }
  if (!r.ok) throw Object.assign(new Error(j.error || `Fehler ${r.status}`), { status: r.status });
  return j;
}

async function load(only, bg = false) {
  const qs = new URLSearchParams();
  if (ui.wipe) qs.set('wipe', ui.wipe);
  if (only) qs.set('only', [...only].join(','));
  const d = await api('GET', `/api/clan/state?${qs}`);
  if (d.tasks) markFlash(d.tasks);
  for (const k of SECTIONS) if (k in d) S[k] = d[k];
  S.rev = d.rev;
  S.wipe_id = d.wipe_id;
  skew = d.now - Date.now() / 1000;
  if (ui.me && S.members.length && !activeMembers().some(m => m.id === ui.me)) setMe(null);
  render(bg);
}
const refresh = (...what) => load(new Set(what));

// rows checked off by someone else get a short highlight
function markFlash(tasks) {
  if (!S.tasks.length) return;
  const old = new Map(S.tasks.map(t => [t.id, t.status]));
  for (const t of tasks) if (old.has(t.id) && old.get(t.id) !== t.status) {
    ui.flash.add(t.id);
    setTimeout(() => ui.flash.delete(t.id), 2000);
  }
}

// live updates: the server says which sections changed; reload just those
let es = null, wasDown = false, queueTimer = null;
const queued = new Set();
function connect() {
  if (es) es.close();
  es = new EventSource(`/api/clan/events?member=${ui.me || ''}`);
  es.addEventListener('hello', () => {
    setLive(true);
    if (wasDown) { wasDown = false; load(null, true).catch(() => {}); } // missed events while offline
  });
  es.addEventListener('change', e => {
    const d = JSON.parse(e.data);
    d.what.forEach(w => queued.add(w));
    if (d.activity) onActivity(d.activity);
    clearTimeout(queueTimer);
    queueTimer = setTimeout(() => { const w = new Set(queued); queued.clear(); load(w, true).catch(() => {}); }, 120);
  });
  es.addEventListener('presence', e => { if (S.meta) { S.meta.presence = JSON.parse(e.data).members; renderTop(); } });
  es.addEventListener('alarm', e => showAlarm(JSON.parse(e.data)));
  es.onerror = () => {
    setLive(false);
    wasDown = true;
    if (es.readyState === EventSource.CLOSED) setTimeout(connect, 5000);
  };
}
function setLive(on) { if (ui.live !== on) { ui.live = on; renderTop(); } }

function onActivity(a) {
  if (a.kind === 'status' || a.kind === 'settings') return;
  if (a.member_id && a.member_id === ui.me && a.kind !== 'death') return; // own actions already show in place
  toast(a.text, a.kind);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted' && ['death', 'enemy'].includes(a.kind))
    new Notification(S.meta?.clan_name || 'Clan', { body: a.text });
}
function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast k-${kind}`; // prefixed: kinds like "task" or "death" are also component classes
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 9000 : 6000);
}

// ---------- raid alarm in the browser: full-screen overlay + siren (stays on top of re-renders) ----------
let sirenStop = null;
function siren(seconds) {
  sirenStop?.();
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = 'sawtooth';
    gain.gain.value = 0.12;
    osc.connect(gain).connect(ctx.destination);
    for (let i = 0; i < seconds * 2; i++) osc.frequency.setValueAtTime(i % 2 ? 620 : 900, ctx.currentTime + i / 2);
    osc.start();
    osc.stop(ctx.currentTime + seconds);
    osc.onended = () => ctx.close().catch(() => {});
    sirenStop = () => { try { osc.stop(); } catch { /* stopped */ } sirenStop = null; };
  } catch { /* no audio in this browser */ }
}
function showAlarm(a) {
  let el = $('#alarm-overlay');
  if (!el) { el = document.createElement('div'); el.id = 'alarm-overlay'; document.body.append(el); }
  el.className = `alarm-overlay${a.test ? ' test' : ''}`;
  el.innerHTML = `<div class="alarm-box" role="alertdialog" aria-labelledby="alarm-title" aria-describedby="alarm-text">
    <h1 id="alarm-title">${a.test ? 'Test-Alarm' : 'RAID-ALARM'}</h1><p id="alarm-text">${esc(a.text)}</p><p class="muted">${esc(fmtFull(a.ts))}</p>
    <div class="row">${a.test ? '' : '<button class="primary" data-act="alarm-ack">Ich kümmere mich</button>'}<button data-act="alarm-close">Schließen</button></div></div>`;
  siren(a.test ? 3 : 30);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification(a.test ? 'Test-Alarm' : 'RAID-ALARM', { body: a.text, requireInteraction: !a.test });
  el.querySelector('button')?.focus();
}
function closeAlarm() { sirenStop?.(); $('#alarm-overlay')?.remove(); }

function setMe(id, reconnect = false) {
  ui.me = id || null;
  if (ui.me) localStorage.setItem('clan_me', ui.me); else localStorage.removeItem('clan_me');
  if (reconnect) { connect(); render(); }
}

// ---------- rendering ----------
const focusKey = el => (el?.dataset?.model ? `m:${el.dataset.model}`
  : el?.dataset?.draft ? `d:${el.closest('[data-draft-key]')?.dataset.draftKey}:${el.dataset.draft}` : null);

// Whole view is rebuilt from state; typed text lives in ui (data-model / drafts), focus and caret are put back.
function render(bg = false) {
  if (!S.meta) return;
  const a = document.activeElement;
  if (bg && a?.tagName === 'SELECT' && $('#app').contains(a)) { ui.deferred = true; return; } // don't close an open dropdown
  ui.deferred = false;
  const key = focusKey(a);
  const caret = key && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
  const y = window.scrollY;
  $('#app').innerHTML = `${topbar()}${nav()}<main id="main">${banners()}${VIEWS[ui.view].fn()}</main>`;
  window.scrollTo(0, y);
  if (key) {
    const el = [...document.querySelectorAll('[data-model],[data-draft]')].find(e => focusKey(e) === key);
    if (el) { el.focus({ preventScroll: true }); if (caret) try { el.setSelectionRange(...caret); } catch { /* number inputs */ } }
  }
}
function renderTop() { const h = $('#app > header'); if (h && S.meta) h.outerHTML = topbar(); }

function topbar() {
  const w = S.meta.wipe, cur = w.id === S.meta.current_wipe_id;
  const age = Math.max(0, nowS() - w.started), day = Math.floor(age / 86400) + 1, hrs = Math.floor((age % 86400) / 3600);
  const present = S.meta.presence.map(M).filter(Boolean);
  return `<header class="bar">
    <div class="brand">
      <span class="clan">${esc(S.meta.clan_name)}</span>
      <label><span class="sr">Wipe</span><select data-change="wipe">${S.meta.wipes.map(x => `<option value="${x.id}" ${x.id === w.id ? 'selected' : ''}>${esc(x.name)}${x.ended ? ' (archiviert)' : ''}</option>`).join('')}</select></label>
      <span class="age">${cur ? `Tag ${day}, ${hrs} h seit Wipe-Start` : `archiviert am ${esc(fmtFull(w.ended))}`}</span>
    </div>
    <div class="who">
      <span class="presence" title="Gerade im Dashboard: ${esc(present.map(m => m.name).join(', ') || 'niemand')}">${present.map(m => avatar(m, 'xs')).join('')}</span>
      <span class="live ${ui.live ? 'on' : ''}" title="${ui.live ? 'Änderungen kommen live an' : 'Verbindung weg, wird neu aufgebaut'}">${ui.live ? 'live' : 'getrennt'}</span>
      <label>Ich bin <select data-change="me">${memberOptions(ui.me, 'wählen')}</select></label>
      <button class="icon" data-act="settings" title="Clan-Einstellungen" aria-label="Clan-Einstellungen">⚙</button>
    </div>
  </header>`;
}

const VIEWS = {
  home: { name: 'Übersicht', fn: viewHome },
  plan: { name: 'Wipe-Plan', fn: viewPlan },
  team: { name: 'Team', fn: viewTeam },
  kills: { name: 'Kills', fn: viewKills },
  farm: { name: 'Farm', fn: viewFarm },
  alarm: { name: 'Alarm & Rust+', fn: viewAlarm },
  raid: { name: 'Raid-Rechner', fn: viewRaid },
};
function nav() {
  const open = S.tasks.filter(t => t.status !== 'done');
  const mine = ui.me ? open.filter(t => t.assignees.includes(ui.me)).length : 0;
  const d24 = S.deaths.filter(d => nowS() - d.ts < 86400).length;
  const rp = S.rustplus;
  const badge = {
    plan: mine ? `${mine} für dich` : open.length ? `${open.length} offen` : '', kills: d24 ? `${d24} in 24 h` : '',
    alarm: rp?.connected ? 'verbunden' : rp?.configured ? 'getrennt' : '',
  };
  return `<nav class="tabs" aria-label="Bereiche">${Object.entries(VIEWS).map(([id, v]) =>
    `<a href="#${id}" class="${ui.view === id ? 'on' : ''}" ${ui.view === id ? 'aria-current="page"' : ''}>${v.name}${badge[id] ? ` <small>${badge[id]}</small>` : ''}</a>`).join('')}</nav>`;
}
function banners() {
  return [
    S.meta.wipe.id !== S.meta.current_wipe_id && '<div class="banner">Du siehst einen archivierten Wipe. <button data-act="wipe-current">Zum aktuellen Wipe</button></div>',
    !S.meta.auth_required && `<div class="banner warn">Es ist kein Clan-Passwort gesetzt, also kann jeder mit dem Link alles ändern. Setzen: im Tracker (Port ${S.meta.tracker_port || 8787}) unter Einstellungen, Abschnitt Clan-Dashboard.</div>`,
    !ui.me && activeMembers().length && '<div class="banner">Wähle oben bei „Ich bin“ deinen Namen, damit Häkchen und Einträge dir zugeordnet werden.</div>',
    !activeMembers().length && '<div class="banner">Noch keine Mitglieder. <a href="#team">Unter Team</a> zuerst euch alle eintragen.</div>',
  ].filter(Boolean).join('');
}

// ---------- tasks ----------
function currentPhase() {
  const open = S.tasks.filter(t => t.status !== 'done');
  return (S.meta.phases.find(p => open.some(t => t.phase === p.id && t.priority <= 2)) || S.meta.phases.find(p => open.some(t => t.phase === p.id)))?.id;
}
function timeline() {
  const now = currentPhase();
  return S.meta.phases.map(p => {
    const ts = S.tasks.filter(t => t.phase === p.id), done = ts.filter(t => t.status === 'done').length;
    const crit = ts.filter(t => t.status !== 'done' && t.priority === 1).length;
    const pct = ts.length ? Math.round((100 * done) / ts.length) : 0;
    return `<a class="phase ${ts.length && pct === 100 ? 'done' : ''} ${p.id === now ? 'now' : ''}" href="#plan" data-act="phase" data-phase="${esc(p.id)}" title="${esc(p.hint)}">
      <span class="when">${esc(p.when)}</span><span class="pname">${esc(p.name)}</span>
      <span class="rail"><span style="width:${pct}%"></span></span>
      <span class="count">${done} von ${ts.length} erledigt${crit ? `<b class="crit">${crit} kritisch offen</b>` : ''}</span></a>`;
  }).join('');
}
function taskRow(t, compact = false) {
  const done = t.status === 'done', doing = t.status === 'doing', open = ui.openTask === t.id;
  const mine = !!ui.me && t.assignees.includes(ui.me);
  const cat = S.meta.categories.find(c => c.id === t.category);
  const who = t.assignees.map(M).filter(Boolean);
  const state = done ? `<span class="st done">erledigt von ${esc(mName(t.status_by))}, ${esc(fmtTime(t.status_at))}</span>`
    : doing ? `<span class="st doing">${esc(mName(t.status_by))} ist dran</span>` : '';
  return `<li class="task p${t.priority} ${t.status}${ui.flash.has(t.id) ? ' flash' : ''}">
    <button class="check" data-act="toggle" data-id="${t.id}" aria-pressed="${done}" aria-label="${done ? 'Wieder öffnen' : 'Abhaken'}: ${esc(t.title)}">${done ? '✓' : ''}</button>
    <div>
      <div class="tline"><span class="prio">${esc(prioName(t.priority))}</span><button class="ttitle" data-act="open-task" data-id="${t.id}" aria-expanded="${open}">${esc(t.title)}</button></div>
      <div class="tmeta">
        ${cat ? `<span>${esc(cat.icon)} ${esc(cat.id)}</span>` : ''}
        ${compact ? `<span>${esc(phaseOf(t.phase)?.when || '')}</span>` : t.roles.map(chip).join('')}
        ${who.length ? `<span class="who">${who.map(m => `${avatar(m, 'xs')} ${esc(m.name)}`).join(', ')}</span>` : done ? '' : '<span class="free">noch frei</span>'}
        ${state}
      </div>
      ${open ? (ui.editTask === t.id ? taskEditor(t) : taskDetail(t)) : ''}
    </div>
    ${!done && ui.me && !(doing && mine) ? `<button class="take" data-act="take" data-id="${t.id}">${mine ? 'Starten' : 'Übernehmen'}</button>` : '<span></span>'}
  </li>`;
}
function taskDetail(t) {
  const mine = !!ui.me && t.assignees.includes(ui.me);
  return `<div class="editor">
    <p class="details ${t.details ? '' : 'muted'}">${t.details ? esc(t.details) : 'Keine Details.'}</p>
    <div class="quick-actions">
      ${ui.me ? `<button data-act="assign-me" data-id="${t.id}">${mine ? 'Mich austragen' : 'Mich eintragen'}</button>` : ''}
      ${t.status === 'doing' ? `<button data-act="set-status" data-id="${t.id}" data-s="open">Nicht mehr dran</button>` : ''}
      <button data-act="edit-task" data-id="${t.id}">Bearbeiten</button>
    </div></div>`;
}
function taskFields(d) {
  const opt = (list, val, label) => list.map(x => `<option value="${esc(x.id)}" ${String(x.id) === String(val) ? 'selected' : ''}>${esc(label(x))}</option>`).join('');
  return `<label class="wide">Titel<input data-draft="title" value="${esc(d.title)}" maxlength="140" required></label>
    <label class="wide">Details<textarea data-draft="details" rows="3" maxlength="2000">${esc(d.details)}</textarea></label>
    <label>Phase<select data-draft="phase">${opt(S.meta.phases, d.phase, p => `${p.when}: ${p.name}`)}</select></label>
    <label>Priorität<select data-draft="priority">${opt(S.meta.priorities, d.priority, p => p.name)}</select></label>
    <label>Kategorie<select data-draft="category"><option value="">keine</option>${opt(S.meta.categories, d.category, c => `${c.icon} ${c.id}`)}</select></label>
    <fieldset class="wide"><legend>Zuständig</legend>${activeMembers().map(m => `<button type="button" class="pick ${d.assignees.includes(m.id) ? 'on' : ''}" data-act="draft-toggle" data-key="assignees" data-val="${m.id}" aria-pressed="${d.assignees.includes(m.id)}">${avatar(m, 'xs')} ${esc(m.name)}</button>`).join('') || '<span class="muted">Noch keine Mitglieder, erst unter Team anlegen.</span>'}</fieldset>
    <fieldset class="wide"><legend>Passende Rollen</legend>${S.meta.roles.map(r => `<button type="button" class="chip ${d.roles.includes(r.id) ? '' : 'off'}" style="--c:${esc(r.color)}" data-act="draft-toggle" data-key="roles" data-val="${esc(r.id)}" aria-pressed="${d.roles.includes(r.id)}">${esc(r.icon)} ${esc(r.id)}</button>`).join('')}</fieldset>`;
}
function taskEditor(t) {
  const k = `t${t.id}`;
  ui.drafts[k] ||= { title: t.title, details: t.details, phase: t.phase, priority: t.priority, category: t.category, roles: [...t.roles], assignees: [...t.assignees] };
  return `<form class="editor grid-form" data-submit="task-save" data-id="${t.id}" data-draft-key="${k}">${taskFields(ui.drafts[k])}
    <div class="row wide"><button class="primary" type="submit">Speichern</button><button type="button" data-act="edit-cancel">Abbrechen</button><button type="button" class="danger" data-act="task-delete" data-id="${t.id}">Löschen</button></div></form>`;
}
function newTaskForm() {
  ui.drafts.new ||= { title: '', details: '', phase: currentPhase() || 'early', priority: 2, category: '', roles: [], assignees: ui.me ? [ui.me] : [] };
  return `<form class="new-task grid-form" data-submit="task-new" data-draft-key="new"><h2 class="wide">Neue Aufgabe</h2>${taskFields(ui.drafts.new)}
    <div class="row wide"><button class="primary" type="submit">Aufgabe anlegen</button><button type="button" data-act="new-task-cancel">Abbrechen</button></div></form>`;
}
const taskList = (list, compact) => `<ul class="tasks">${list.map(t => taskRow(t, compact)).join('')}</ul>`;

// ---------- home ----------
function viewHome() {
  const w = S.meta.wipe;
  // priority counts more than the phase: a critical Tier-2 task beats a leftover nice-to-have from before the wipe
  const score = t => phaseIdx(t.phase) * 0.6 + (t.priority - 1) - (t.status === 'doing' ? 0.4 : 0);
  const next = S.tasks.filter(t => t.status !== 'done').sort((a, b) => score(a) - score(b) || a.sort - b.sort).slice(0, 8);
  const mine = ui.me ? S.tasks.filter(t => t.status !== 'done' && t.assignees.includes(ui.me)).sort((a, b) => a.priority - b.priority || phaseIdx(a.phase) - phaseIdx(b.phase)) : [];
  return `<section class="timeline" aria-label="Wipe-Fortschritt nach Phasen">${timeline()}</section>
  <div class="cols">
    <div>
      <section class="section"><h2>Jetzt dran <a href="#plan">Ganzer Plan</a></h2>
        ${next.length ? taskList(next, true) : '<p class="empty">Alles erledigt. Neue Aufgaben im <a href="#plan">Wipe-Plan</a> anlegen.</p>'}</section>
      ${ui.me ? `<section class="section"><h2>Deine Aufgaben</h2>${mine.length ? taskList(mine, true) : '<p class="empty">Dir ist gerade nichts zugeteilt. Im Wipe-Plan bei einer Aufgabe auf „Übernehmen“ klicken.</p>'}</section>` : ''}
      <div class="split">
        <section class="section"><h2>Letzte Tode <a href="#kills">Kill-Feed</a></h2>${deathMini()}</section>
        <section class="section"><h2>Farm, letzte 24 h <a href="#farm">Eintragen</a></h2>${farmMini()}</section>
      </div>
    </div>
    <aside class="col-side">
      ${raidBox()}
      ${w.server || w.base ? `<section class="plate"><h2>Wipe-Infos</h2>${wipeFacts(w)}</section>` : ''}
      <section class="plate"><h2>Team</h2>${teamMini()}</section>
      <section class="plate"><h2>Gegner-Radar</h2>${radar()}</section>
      <section class="plate"><h2>Timer</h2>${timersBox()}</section>
      <section class="plate"><h2>Live-Feed</h2>${feed()}</section>
    </aside>
  </div>`;
}
function wipeFacts(w) {
  const rows = [['Server', w.server], ['Base', w.base], ['Start', fmtFull(w.started)]].filter(([, v]) => v);
  return `<dl class="wipe-facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}
function teamMini() {
  const rank = m => ({ dead: 0, ingame: 1, invisible: 1, online: 2 }[memberState(m)] ?? 3);
  const ms = activeMembers().sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  if (!ms.length) return '<p class="empty">Noch niemand im Team. <a href="#team">Mitglieder anlegen</a></p>';
  return `<ul class="mini-team">${ms.map(m => {
    const doing = S.tasks.find(t => t.status === 'doing' && t.assignees.includes(m.id));
    const sub = doing ? `<span class="sub doing">dran an: ${esc(doing.title)}</span>` : `<span class="sub">${esc(m.focus || memberStatusText(m))}</span>`;
    return `<li>${avatar(m, 'sm')}<span class="nm">${esc(m.name)}</span><span class="badges" title="${esc(memberStatusText(m))}">${agentOn(m) ? '<span title="Clan-Agent läuft">Agent</span>' : ''}${dot(memberState(m))}</span>${sub}</li>`;
  }).join('')}</ul>`;
}
const alarmChannels = () => { const a = S.alarm || {}; return [a.ntfy_url && 'Push (ntfy)', a.discord_set && 'Discord', a.callmebot && 'Telegram-Anruf', a.twilio_set && 'Handy-Anruf'].filter(Boolean); };
function upkeepText(d) {
  if (!d.has_protection) return '<span class="bad">kein Upkeep, Base verfällt!</span>';
  return d.protection_expiry > nowS()
    ? `<span class="${d.protection_expiry - nowS() < 7200 ? 'bad' : ''}">reicht noch <span data-until="${d.protection_expiry}">${leftText(d.protection_expiry)}</span></span>`
    : '<span class="bad">abgelaufen</span>';
}
function raidBox() {
  const rp = S.rustplus, al = S.alarm;
  if (!rp || !al) return '';
  const armed = rp.devices.filter(d => d.type === 2 && d.role === 'raid'), tc = rp.devices.find(d => d.type === 3 && d.role === 'tc');
  const channels = alarmChannels();
  const status = rp.connected ? `<span class="ok">Rust+ verbunden</span> mit ${esc(rp.info?.name || 'dem Server')}`
    : rp.configured ? `<span class="bad">Rust+ getrennt</span>${rp.error ? `: ${esc(rp.error)}` : ''}` : 'Rust+ ist noch nicht gekoppelt.';
  return `<section class="plate raid-box ${rp.connected && armed.length && channels.length ? 'armed' : ''}"><h2>Raid-Alarm <a href="#alarm">Einrichten</a></h2>
    <p class="status">${status}</p>
    <dl class="wipe-facts"><dt>Auslöser</dt><dd>${armed.length ? `${armed.length} Smart Alarm${armed.length > 1 ? 's' : ''}` : 'kein Smart Alarm'}${al.chat_command ? ', <code>!raid</code> im Team-Chat' : ''}, Knopf hier</dd>
      <dt>Kanäle</dt><dd>${channels.length ? esc(channels.join(', ')) : 'noch keine eingerichtet'}</dd>
      ${tc ? `<dt>Upkeep</dt><dd>${upkeepText(tc)}</dd>` : ''}</dl>
    <button class="alarm-btn" data-act="alarm-trigger">Raid melden: alle alarmieren</button></section>`;
}
function radar() {
  if (!S.enemies.length) return '<p class="empty">Noch keine Gegner. Im Kill-Feed bei einem Killer auf „Beobachten“ klicken oder im Tracker Gruppen anlegen.</p>';
  return S.enemies.map(g => {
    const on = g.players.filter(p => ONLINE.has(p.status));
    return `<div class="enemy ${on.length ? 'hot' : 'cold'}">
      <div class="eline"><b>${esc(g.name)}</b><span class="ecount">${on.length} von ${g.players.length} online</span></div>
      <div class="eplayers">${g.players.map(p => `<span class="ep ${ONLINE.has(p.status) ? 'on' : ''}">${dot(p.status)}${esc(p.name)}${p.kills ? ` <small title="Kills an uns">☠${p.kills}</small>` : ''}</span>`).join('') || '<span>keine Spieler</span>'}</div>
    </div>`;
  }).join('');
}
function timersBox() {
  const list = S.timers.map(t => `<li class="${t.ends <= nowS() ? 'over' : ''}"><span>${esc(t.title)}</span><span class="left" data-until="${t.ends}">${leftText(t.ends)}</span><button class="x" data-act="timer-del" data-id="${t.id}" aria-label="Timer ${esc(t.title)} löschen">×</button></li>`).join('');
  return `<ul class="timers">${list || '<li class="empty">Kein Timer läuft.</li>'}</ul>
  <form class="timer-form" data-submit="timer">
    <label>Wofür?<input data-model="f.timerTitle" value="${esc(ui.f.timerTitle || '')}" maxlength="80" placeholder="z. B. Upkeep auffüllen"></label>
    <div class="presets">${[[15, '15 min'], [60, '1 h'], [360, '6 h'], [1440, '24 h']].map(([m, n]) => `<button type="button" data-act="timer-preset" data-min="${m}">${n}</button>`).join('')}</div>
    <div class="custom"><input type="number" min="1" data-model="f.timerMin" value="${esc(ui.f.timerMin || '')}" placeholder="Minuten" aria-label="Minuten"><button type="submit">Timer stellen</button></div>
  </form>`;
}
function feed() {
  return `<ol class="feed">${S.activity.slice(0, 40).map(a => `<li class="k-${esc(a.kind)}"><span class="txt">${esc(a.text)}</span>${ago(a.ts)}</li>`).join('') || '<li class="empty">Noch nichts passiert.</li>'}</ol>`;
}
function deathMini() {
  const list = S.deaths.slice(0, 6);
  if (!list.length) return '<p class="empty">Noch keine Tode in diesem Wipe.</p>';
  return `<ul class="death-mini">${list.map(d => `<li>${avatar(M(d.member_id), 'xs')}<span>${esc(mName(d.member_id))} <span class="by">durch</span> ${d.cause === 'player' ? `<b class="killer">${esc(d.killer || 'Unbekannt')}</b>` : esc(CAUSE_DE[d.cause] || d.cause)}${d.weapon ? `, ${esc(weapon(d.weapon))}` : ''}</span>${ago(d.ts)}</li>`).join('')}</ul>`;
}
function farmMini() {
  const t = new Map();
  for (const [, ts, , r, a] of S.farm) if (nowS() - ts < 86400) t.set(r, (t.get(r) || 0) + a);
  if (!t.size) return '<p class="empty">In den letzten 24 Stunden nichts eingetragen.</p>';
  return `<div class="farm-mini">${[...t].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([r, n]) => `<span class="slot" title="${esc(res(r).name)}: ${num(n)}"><span class="nm">${esc(res(r).name)}</span>${esc(res(r).icon)}<span class="qty">${short(n)}</span></span>`).join('')}</div>`;
}

// ---------- plan ----------
function viewPlan() {
  const f = ui.plan, q = f.q.trim().toLowerCase();
  const list = S.tasks.filter(t =>
    (f.show === 'all' || (f.show === 'mine' ? t.assignees.includes(ui.me) : t.status === f.show)) &&
    (!f.role || t.roles.includes(f.role)) && (!f.cat || t.category === f.cat) &&
    (!f.member || (f.member === 'free' ? !t.assignees.length : t.assignees.includes(Number(f.member)))) &&
    (!q || `${t.title} ${t.details}`.toLowerCase().includes(q)));
  const order = (a, b) => (a.status === 'done') - (b.status === 'done') || a.priority - b.priority || a.sort - b.sort;
  const blocks = S.meta.phases.map(p => {
    const all = S.tasks.filter(t => t.phase === p.id), ts = list.filter(t => t.phase === p.id).sort(order);
    if (!ts.length) return '';
    return `<section class="phase-block" id="ph-${esc(p.id)}"><h2>${esc(p.name)} <span class="muted">${esc(p.when)}</span><span class="pc">${all.filter(t => t.status === 'done').length} von ${all.length} erledigt</span></h2>${taskList(ts)}</section>`;
  }).join('');
  const shows = [['all', 'Alle'], ['open', 'Offen'], ['doing', 'In Arbeit'], ['done', 'Erledigt'], ['mine', 'Meine']];
  const w = S.meta.wipe;
  return `<div class="plan">
    <aside class="plan-side">
      <nav aria-label="Phasen"><ol class="phase-nav">${S.meta.phases.map(p => {
        const all = S.tasks.filter(t => t.phase === p.id), done = all.filter(t => t.status === 'done').length;
        return `<li><a href="#plan" data-act="goto-phase" data-phase="${esc(p.id)}"><span>${esc(p.when)}</span><small>${done}/${all.length}</small><span class="rail"><span style="width:${all.length ? Math.round((100 * done) / all.length) : 0}%"></span></span></a></li>`;
      }).join('')}</ol></nav>
      <div class="side-actions">
        <button class="primary" data-act="new-task">Aufgabe hinzufügen</button>
        <button data-act="wipe-edit">Wipe-Infos bearbeiten</button>
        <button data-act="wipe-new">Neuer Wipe</button>
      </div>
      <section class="plate wipe-info"><h2>${esc(w.name)}</h2>${wipeFacts(w)}${w.notes ? `<p class="notes">${esc(w.notes)}</p>` : ''}</section>
    </aside>
    <div>
      <div class="filters">
        <input type="search" data-model="plan.q" value="${esc(f.q)}" placeholder="Aufgabe suchen" aria-label="Aufgabe suchen">
        <div class="seg" role="group" aria-label="Status">${shows.map(([v, n]) => `<button data-act="plan-show" data-v="${v}" class="${f.show === v ? 'on' : ''}" aria-pressed="${f.show === v}" ${v === 'mine' && !ui.me ? 'disabled title="Oben bei Ich bin deinen Namen wählen"' : ''}>${n}</button>`).join('')}</div>
        <select data-change="plan.role" aria-label="Rolle"><option value="">Alle Rollen</option>${S.meta.roles.map(r => `<option value="${esc(r.id)}" ${f.role === r.id ? 'selected' : ''}>${esc(r.icon)} ${esc(r.id)}</option>`).join('')}</select>
        <select data-change="plan.cat" aria-label="Kategorie"><option value="">Alle Kategorien</option>${S.meta.categories.map(c => `<option value="${esc(c.id)}" ${f.cat === c.id ? 'selected' : ''}>${esc(c.icon)} ${esc(c.id)}</option>`).join('')}</select>
        <select data-change="plan.member" aria-label="Zuständig"><option value="">Alle Zuständigen</option><option value="free" ${f.member === 'free' ? 'selected' : ''}>Noch frei</option>${memberOptions(f.member)}</select>
      </div>
      ${ui.newTask ? newTaskForm() : ''}
      ${blocks || '<p class="empty">Keine Aufgabe passt zu diesem Filter.</p>'}
    </div>
  </div>`;
}

// ---------- team ----------
const farmTotals = keep => { const t = new Map(); for (const [, ts, mid, r, a] of S.farm) if (keep(ts, mid, r)) t.set(r, (t.get(r) || 0) + a); return t; };
function viewTeam() {
  const ms = activeMembers();
  return `<section class="section add-member"><h2>Mitglied hinzufügen</h2>
    <form class="inline-form" data-submit="member-add">
      <label>Name im Spiel<input data-model="f.mName" value="${esc(ui.f.mName || '')}" maxlength="40" placeholder="z. B. Basti"></label>
      <label>Steam-Profil (Link oder SteamID64, optional)<input data-model="f.mSteam" value="${esc(ui.f.mSteam || '')}" placeholder="https://steamcommunity.com/profiles/7656…"></label>
      <button class="primary" type="submit">Hinzufügen</button>
    </form>
    <p class="hint">Mit Steam-Profil sieht das Team, wer gerade Rust spielt, und der Clan-Agent ordnet Tode sicher zu. Der Name reicht aber auch.</p></section>
  <section class="section"><h2>Team <span class="muted">${ms.length} Mitglieder, ${ms.filter(m => PLAYING.has(m.status)).length} spielen gerade</span></h2>
    <ul class="roster">${ms.map(memberRow).join('') || '<li class="empty">Noch niemand im Team.</li>'}</ul></section>`;
}
function memberRow(m) {
  const open = S.tasks.filter(t => t.status !== 'done' && t.assignees.includes(m.id)).sort((a, b) => a.priority - b.priority || phaseIdx(a.phase) - phaseIdx(b.phase));
  const done = S.tasks.filter(t => t.status === 'done' && t.status_by === m.id).length;
  const deaths = S.deaths.filter(d => d.member_id === m.id).length;
  const farm = [...farmTotals((ts, mid) => mid === m.id)].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const editing = ui.editMember === m.id;
  const st = memberState(m), sv = n => (S.steam?.wipe || []).find(r => r.member_id === m.id && r.name === n)?.value || 0;
  const contacts = !m.alarm ? 'kein Raid-Alarm' : [m.phone && 'Anruf', m.telegram && 'Telegram-Anruf'].filter(Boolean).join(' + ') || 'Alarm nur per Push';
  return `<li class="member ${st === 'ingame' || st === 'invisible' ? 'on' : st === 'dead' ? 'dead' : ''}">
    ${avatar(m, 'lg')}
    <div>
      <div class="mline"><span class="mname">${esc(m.name)}</span>${m.id === ui.me ? '<span class="you">du</span>' : ''}
        <span class="badge">${dot(st)} ${esc(memberStatusText(m))}</span>${agentBadge(m)}<span class="badge">${esc(contacts)}</span></div>
      <div class="mtags">${m.tags.map(chip).join('') || '<span class="muted">Noch keine Rollen</span>'}</div>
      ${m.focus ? `<p class="focus">Fokus: ${esc(m.focus)}</p>` : ''}
      <div class="mstats"><span>${open.length} offen</span><span>${done} erledigt</span><span>${deaths} Tode</span>${farm.map(([r, n]) => `<span>${esc(res(r).icon)} ${short(n)} ${esc(res(r).name)}</span>`).join('')}
        ${sv('kill_player') || sv('deaths') ? `<span title="laut Steam, dieser Wipe">Steam: ${num(sv('kill_player'))} Kills, ${num(sv('deaths'))} Tode</span>` : ''}</div>
      ${open.length ? `<ol class="prio-list" aria-label="Aufgaben von ${esc(m.name)} nach Priorität">${open.slice(0, 5).map(t => `<li class="p${t.priority}"><span class="prio">${esc(prioName(t.priority))}</span><span>${esc(t.title)}${t.status === 'doing' ? ' <span class="st doing">läuft</span>' : ''}</span></li>`).join('')}${open.length > 5 ? `<li class="muted">und ${open.length - 5} weitere</li>` : ''}</ol>` : ''}
      ${editing ? memberEditor(m) : ''}
    </div>
    <div class="mact"><button data-act="member-edit" data-id="${m.id}">${editing ? 'Schließen' : 'Bearbeiten'}</button></div>
  </li>`;
}
function agentBadge(m) {
  if (!m.agent_seen) return '';
  return agentOn(m) ? `<span class="badge agent-on" title="Clan-Agent ${esc(m.agent_version || '')}">Agent läuft</span>`
    : `<span class="badge" title="${esc(fmtFull(m.agent_seen))}">Agent zuletzt ${agoText(m.agent_seen)}</span>`;
}
function memberEditor(m) {
  const k = `m${m.id}`;
  const d = (ui.drafts[k] ||= { name: m.name, steam: m.steam_id || '', focus: m.focus || '', tags: [...m.tags], custom: '', phone: '', telegram: '', alarm: !!m.alarm });
  const custom = d.tags.filter(t => !S.meta.roles.some(r => r.id === t));
  return `<form class="editor grid-form" data-submit="member-save" data-id="${m.id}" data-draft-key="${k}">
    <label>Name<input data-draft="name" value="${esc(d.name)}" maxlength="40" required></label>
    <label>Steam (Link oder SteamID64)<input data-draft="steam" value="${esc(d.steam)}" placeholder="leer lassen = ohne Steam"></label>
    <label class="wide">Fokus in diesem Wipe<input data-draft="focus" value="${esc(d.focus)}" maxlength="200" placeholder="z. B. Sulfur farmen, abends Base verteidigen"></label>
    <fieldset class="wide"><legend>Rollen (Tags)</legend>
      ${S.meta.roles.map(r => `<button type="button" class="chip ${d.tags.includes(r.id) ? '' : 'off'}" style="--c:${esc(r.color)}" data-act="draft-toggle" data-key="tags" data-val="${esc(r.id)}" aria-pressed="${d.tags.includes(r.id)}">${esc(r.icon)} ${esc(r.id)}</button>`).join('')}
      ${custom.map(t => `<button type="button" class="chip" data-act="draft-toggle" data-key="tags" data-val="${esc(t)}" aria-pressed="true" title="Entfernen">🏷️ ${esc(t)} ×</button>`).join('')}
      <span class="custom-tag"><input data-draft="custom" value="${esc(d.custom)}" maxlength="24" placeholder="Eigener Tag" aria-label="Eigener Tag"><button type="button" data-act="tag-add">Hinzufügen</button></span>
    </fieldset>
    <fieldset class="wide contacts"><legend>Raid-Alarm</legend>
      <label class="check-line"><input type="checkbox" data-draft-check="alarm" ${d.alarm ? 'checked' : ''}> bei einem Raid anrufen bzw. alarmieren</label>
      <label>Handynummer für den Anruf<input data-draft="phone" value="${esc(d.phone)}" inputmode="tel" autocomplete="off" placeholder="${m.phone ? `gespeichert: ${esc(m.phone)}` : '+4915112345678'}"></label>
      <label>Telegram für den Telegram-Anruf<input data-draft="telegram" value="${esc(d.telegram)}" autocomplete="off" placeholder="${m.telegram ? `gespeichert: ${esc(m.telegram)}` : '@deinname'}"></label>
      ${m.phone || m.telegram ? `<button type="button" data-act="contacts-clear" data-id="${m.id}">Nummer und Telegram löschen</button>` : ''}
      <p class="hint">Wird nur für den Raid-Alarm genutzt und anderen nie ganz angezeigt. Für den Telegram-Anruf einmal CallMeBot erlauben (<a href="https://api2.callmebot.com/txt/login.php" target="_blank" rel="noopener noreferrer">hier freischalten</a>) und in Telegram Anrufe nicht auf „Niemand“ stellen. Danach unter „Alarm & Rust+“ mit „Testanruf“ prüfen.</p>
    </fieldset>
    <div class="row wide"><button class="primary" type="submit">Speichern</button><button type="button" data-act="member-edit" data-id="${m.id}">Abbrechen</button><button type="button" class="danger" data-act="member-remove" data-id="${m.id}">Aus dem Team nehmen</button></div>
  </form>`;
}

// ---------- kills ----------
function viewKills() {
  const since = ui.kills.range === '24h' ? nowS() - 86400 : ui.kills.range === '7d' ? nowS() - 7 * 86400 : 0;
  const list = S.deaths.filter(d => d.ts >= since && (!ui.kills.member || d.member_id === Number(ui.kills.member)));
  const players = list.filter(d => d.cause === 'player');
  const perMember = [...activeMembers().map(m => [m.id, list.filter(d => d.member_id === m.id).length])].filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
  const weapons = new Map();
  for (const d of players) if (d.weapon) weapons.set(weapon(d.weapon), (weapons.get(weapon(d.weapon)) || 0) + 1);
  return `<div class="cols">
    <div>
      <div class="filters">
        <select data-change="kills.member" aria-label="Mitglied">${memberOptions(ui.kills.member, 'Ganzer Clan')}</select>
        <div class="seg" role="group" aria-label="Zeitraum">${[['wipe', 'Ganzer Wipe'], ['7d', '7 Tage'], ['24h', '24 h']].map(([v, n]) => `<button data-act="kills-range" data-v="${v}" class="${ui.kills.range === v ? 'on' : ''}" aria-pressed="${ui.kills.range === v}">${n}</button>`).join('')}</div>
        <button data-act="death-form">${ui.deathForm ? 'Formular schließen' : 'Tod von Hand eintragen'}</button>
      </div>
      ${ui.deathForm ? deathForm() : ''}
      <h2>Kill-Feed <span class="muted">${list.length} Tode, ${players.length} durch Spieler</span></h2>
      <ul class="feedlist">${list.slice(0, 300).map(deathRow).join('') || '<li class="empty">Keine Tode in diesem Zeitraum. Sobald der Clan-Agent läuft, erscheinen sie hier live.</li>'}</ul>
    </div>
    <aside class="col-side">
      <section class="plate"><h2>Wer uns am meisten tötet</h2>${nemesisTable(players)}</section>
      ${steamKD()}
      <section class="plate"><h2>Tode pro Mitglied</h2>${perMember.length ? bars(perMember.map(([id, n]) => [`${avatar(M(id), 'xs')} ${esc(mName(id))}`, n]), 'var(--blood)') : '<p class="empty">Keine.</p>'}</section>
      <section class="plate"><h2>Waffen gegen uns</h2>${weapons.size ? bars([...weapons].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w, n]) => [esc(w), n]), 'var(--rust-hi)') : '<p class="empty">Waffen stehen erst mit Combatlog fest.</p>'}</section>
      <section class="plate"><h2>Tode nach Uhrzeit</h2>${hourBars(list)}</section>
      <section class="plate"><h2>Clan-Agent einrichten</h2>${agentSetup()}</section>
    </aside>
  </div>`;
}
function deathRow(d) {
  const open = ui.openDeath === d.id;
  const facts = [d.weapon && weapon(d.weapon), d.area && (AREA_DE[d.area] || d.area), d.distance != null && `${Math.round(d.distance)} m`, d.hits && `${d.hits} Treffer`].filter(Boolean);
  const by = d.cause === 'player'
    ? `<span class="killer">${esc(d.killer || 'Unbekannt')}${d.killer_status ? dot(d.killer_status) : ''}</span>`
    : `<span class="cause">${esc(CAUSE_DE[d.cause] || d.cause || 'unbekannt')}</span>`;
  return `<li class="death ${d.cause === 'player' ? '' : 'env'}">
    <div class="dline">
      <time title="${esc(fmtFull(d.ts))}">${esc(fmtTime(d.ts))}</time>
      <span class="victim">${avatar(M(d.member_id), 'xs')} ${esc(mName(d.member_id))}</span><span class="by">getötet durch</span>${by}
      ${facts.length ? `<span class="facts">${esc(facts.join(', '))}</span>` : ''}
      <span class="dact">
        ${d.has_combat ? `<button data-act="death-open" data-id="${d.id}" aria-expanded="${open}">${open ? 'Combatlog zu' : 'Combatlog'}</button>` : ''}
        ${d.killer_steam && !d.killer_player ? `<button data-act="track" data-steam="${esc(d.killer_steam)}" data-name="${esc(d.killer || '')}">Beobachten</button>` : ''}
        ${d.killer_steam ? `<a class="button" href="https://steamcommunity.com/profiles/${esc(d.killer_steam)}" target="_blank" rel="noopener noreferrer">Steam</a>` : ''}
        <button class="danger" data-act="death-delete" data-id="${d.id}" aria-label="Eintrag löschen" title="Eintrag löschen">×</button>
      </span>
    </div>
    ${d.note ? `<p class="note">${esc(d.note)}</p>` : ''}
    ${open ? combatTable(d.id) : ''}
  </li>`;
}
function combatTable(id) {
  const c = ui.combat[id];
  if (!c) return '<p class="muted">Combatlog lädt …</p>';
  const name = who => (who === 'you' ? mName(c.member_id) : who);
  return `<div class="combat-wrap"><table class="combat"><thead><tr><th>Zeit</th><th>Angreifer</th><th>Ziel</th><th>Waffe</th><th>Munition</th><th>Zone</th><th class="num">Distanz</th><th class="num">HP</th><th>Info</th></tr></thead><tbody>
    ${(c.combat || []).map(r => `<tr class="${r.target === 'you' ? 'in' : 'out'} ${r.info === 'killed' ? 'killed' : ''}"><td>${esc(r.time)}</td><td>${esc(name(r.attacker))}</td><td>${esc(name(r.target))}</td><td>${esc(weapon(r.weapon))}</td><td>${esc(r.ammo)}</td><td>${esc(AREA_DE[r.area] || r.area)}</td><td class="num">${esc(r.distance)}</td><td class="num">${esc(r.old_hp)} → ${esc(r.new_hp)}</td><td>${esc(r.info)}</td></tr>`).join('')}
  </tbody></table><p class="hint">Rot: Treffer auf ${esc(mName(c.member_id))}. Grün: eigene Treffer.</p></div>`;
}
function nemesisTable(players) {
  const k = new Map();
  for (const d of players) {
    const key = d.killer_steam || `n:${d.killer}`;
    const e = k.get(key) || { name: d.killer, steam: d.killer_steam, n: 0, last: 0, victims: new Set(), weapons: new Map(), tracked: !!d.killer_player, status: d.killer_status };
    e.n++; e.last = Math.max(e.last, d.ts); e.victims.add(d.member_id);
    if (d.weapon) e.weapons.set(weapon(d.weapon), (e.weapons.get(weapon(d.weapon)) || 0) + 1);
    k.set(key, e);
  }
  const top = [...k.values()].sort((a, b) => b.n - a.n || b.last - a.last).slice(0, 12);
  if (!top.length) return '<p class="empty">Noch von keinem Spieler getötet.</p>';
  return `<ul class="nemesis">${top.map(e => `<li>
    <div><b>${e.status ? `${dot(e.status)} ` : ''}${esc(e.name || 'Unbekannt')}</b>
      <span class="muted">${esc([...e.weapons].sort((a, b) => b[1] - a[1]).slice(0, 2).map(w => w[0]).join(', ') || 'Waffe unbekannt')}</span>
      <span class="victims" title="Opfer">${[...e.victims].map(id => avatar(M(id), 'xs')).join('')}</span></div>
    <div class="nright"><b>${e.n}× getötet</b>${ago(e.last)}
      ${e.steam ? (e.tracked ? '<span class="muted">wird beobachtet</span>' : `<button data-act="track" data-steam="${esc(e.steam)}" data-name="${esc(e.name || '')}">Beobachten</button>`) : ''}</div>
  </li>`).join('')}</ul>`;
}
// kills and deaths per member from Steam stats (also counts kills, which the game log does not show)
function steamKD() {
  const w = S.steam?.wipe || [], val = (mid, n) => w.find(r => r.member_id === mid && r.name === n)?.value || 0;
  const rows = activeMembers().map(m => [m, val(m.id, 'kill_player'), val(m.id, 'deaths'), val(m.id, 'headshot')]).filter(r => r[1] || r[2]);
  if (!rows.length) return '';
  return `<section class="plate"><h2>K/D laut Steam</h2><table><thead><tr><th>Mitglied</th><th class="num">Kills</th><th class="num">Tode</th><th class="num">K/D</th></tr></thead><tbody>
    ${rows.sort((a, b) => b[1] - a[1]).map(([m, k, d, h]) => `<tr><td>${avatar(m, 'xs')} ${esc(m.name)}</td><td class="num" title="${num(h)} Headshots">${num(k)}</td><td class="num">${num(d)}</td><td class="num">${(k / Math.max(1, d)).toFixed(2).replace('.', ',')}</td></tr>`).join('')}
  </tbody></table><p class="hint">Seit der ersten Steam-Abfrage in diesem Wipe, auf allen Servern.</p></section>`;
}
// rows: [labelHtml (already escaped), number]
function bars(rows, color) {
  const max = Math.max(1, ...rows.map(r => r[1]));
  return `<div class="bars">${rows.map(([l, n]) => `<div class="barrow"><span class="lbl">${l}</span><span class="track"><span style="width:${((100 * n) / max).toFixed(1)}%;--c:${color}"></span></span><b>${num(n)}</b></div>`).join('')}</div>`;
}
function hourBars(list) {
  const h = Array(24).fill(0);
  for (const d of list) h[new Date(d.ts * 1000).getHours()]++;
  const max = Math.max(1, ...h);
  return `<div class="hours" role="img" aria-label="Tode nach Uhrzeit">${h.map((n, i) => `<span style="height:${Math.round((100 * n) / max)}%" title="${i} bis ${i + 1} Uhr: ${n} Tode"></span>`).join('')}</div>
    <div class="hours-axis"><span>0 Uhr</span><span>6 Uhr</span><span>12 Uhr</span><span>18 Uhr</span></div>`;
}
function deathForm() {
  const f = ui.f;
  return `<form class="death-form grid-form" data-submit="death-add"><h2 class="wide">Tod von Hand eintragen</h2>
    <label>Wer ist gestorben?<select data-change="f.dVictim">${memberOptions(f.dVictim || ui.me, 'wählen')}</select></label>
    <label>Killer (Name)<input data-model="f.dKiller" value="${esc(f.dKiller || '')}" maxlength="60" placeholder="leer = kein Spieler"></label>
    <label>Killer Steam (optional)<input data-model="f.dSteam" value="${esc(f.dSteam || '')}" placeholder="Link oder SteamID64"></label>
    <label>Waffe<input data-model="f.dWeapon" value="${esc(f.dWeapon || '')}" maxlength="40" placeholder="z. B. AK"></label>
    <label class="wide">Notiz<input data-model="f.dNote" value="${esc(f.dNote || '')}" maxlength="300" placeholder="z. B. am Outpost gedoort"></label>
    <div class="row wide"><button class="primary" type="submit">Tod eintragen</button></div></form>`;
}
function agentSetup() {
  const id = Number(ui.agentFor) || ui.me || activeMembers()[0]?.id;
  const m = M(id);
  const server = ui.f.agentServer ?? location.origin;
  const href = m ? `/api/clan/agent.ps1?member=${m.id}&server=${encodeURIComponent(server)}` : '';
  return `<div class="agent-box">
    <p>Der Agent läuft auf dem Gaming-PC und meldet jeden Tod mit Combatlog. Er liest nur die Textdatei <code>output_log.txt</code> von Rust und greift nicht aufs Spiel zu. Deshalb hat Easy Anti-Cheat damit nichts zu tun.</p>
    <label>Für<select data-change="agentFor">${memberOptions(id)}</select></label>
    <label>Adresse des Dashboards von außen<input data-model="f.agentServer" value="${esc(server)}"></label>
    ${m && !m.steam_id ? '<p class="hint warn">Ohne Steam-ID erkennt der Agent die Person am Namen. Mit Steam-ID (unter Team) ist es sicherer.</p>' : ''}
    <div class="row">${m ? `<a class="button primary" href="${esc(href)}" download="clan-agent.ps1">clan-agent.ps1 laden</a><a class="button" href="/api/clan/agent.cmd" download="Clan-Agent starten.cmd">Starter laden</a>` : '<span class="muted">Erst Mitglieder anlegen.</span>'}</div>
    <ol class="steps"><li>Beide Dateien in denselben Ordner legen.</li><li><b>Clan-Agent starten.cmd</b> doppelklicken und das Fenster beim Spielen offen lassen.</li><li>In Rust einmal <code>bind k combatlog</code> in die F1-Konsole tippen. Nach einem Tod K drücken, dann kommt der ganze Kampf mit.</li></ol>
    <p class="hint">Die geladene Datei enthält das Clan-Passwort, also nicht öffentlich teilen. Für Teammates außerhalb deines WLANs muss die Adresse oben von außen erreichbar sein (Portfreigabe oder VPN).</p></div>`;
}

// ---------- farm ----------
function viewFarm() {
  const sel = res(ui.farm.res);
  const since = ui.farm.range === '24h' ? nowS() - 86400 : 0;
  const entries = S.farm.filter(f => f[1] >= since);
  const clan = new Map();
  for (const [, , , r, a] of entries) clan.set(r, (clan.get(r) || 0) + a);
  const forId = Number(ui.farm.for) || ui.me;
  return `<section class="section">
    <h2>Farm eintragen</h2>
    <div class="row">
      <label class="row">Für <select data-change="farm.for">${memberOptions(forId, 'wählen')}</select></label>
      <div class="seg" role="group" aria-label="Zeitraum">${[['wipe', 'Ganzer Wipe'], ['24h', 'Letzte 24 h']].map(([v, n]) => `<button data-act="farm-range" data-v="${v}" class="${ui.farm.range === v ? 'on' : ''}" aria-pressed="${ui.farm.range === v}">${n}</button>`).join('')}</div>
    </div>
    <div class="slots" style="margin-top:12px">${S.meta.resources.map(r => `<button class="slot ${r.id === sel.id ? 'sel' : ''} ${clan.get(r.id) ? '' : 'zero'}" data-act="farm-res" data-id="${esc(r.id)}" aria-pressed="${r.id === sel.id}" title="${esc(r.name)}: ${num(clan.get(r.id) || 0)} im Clan"><span class="nm">${esc(r.name)}</span>${esc(r.icon)}<span class="qty">${short(clan.get(r.id) || 0)}</span></button>`).join('')}</div>
    <div class="quick">
      <span class="sel-name">${esc(sel.icon)} ${esc(sel.name)}</span>
      ${sel.quick.map(a => `<button class="add" data-act="farm-add" data-amount="${a}" ${forId ? '' : 'disabled'}>+${short(a)}</button>`).join('')}
      <form data-submit="farm-custom"><input type="number" min="1" step="1" data-model="f.farmAmount" value="${esc(ui.f.farmAmount || '')}" placeholder="Menge" aria-label="Menge"><button class="primary" type="submit" ${forId ? '' : 'disabled'}>Eintragen</button></form>
    </div>
    <p class="hint">${forId ? `Ein Klick auf +500 usw. trägt die Menge sofort für ${esc(mName(forId))} ein.` : 'Oben bei „Für“ oder „Ich bin“ einen Namen wählen.'} Die Zahl unten rechts im Feld ist die Clan-Summe ${ui.farm.range === '24h' ? 'der letzten 24 Stunden' : 'in diesem Wipe'}.</p>
  </section>
  <div class="split section">${steamBox()}${baseStock()}</div>
  <section class="section"><h2>Wer hat was gefarmt</h2>${leaderboard(entries)}</section>
  <div class="split">
    <section class="section"><h2>${esc(sel.icon)} ${esc(sel.name)}: Rangliste</h2>${rankBars(entries, sel.id)}</section>
    <section class="section"><h2>${esc(sel.icon)} ${esc(sel.name)}: letzte 7 Tage</h2>${dayBars(sel.id)}</section>
  </div>
  <section class="section"><h2>Letzte Einträge</h2>${recentFarm(entries)}</section>`;
}
function leaderboard(entries) {
  const per = new Map(), used = new Set();
  for (const [, , mid, r, a] of entries) {
    if (!per.has(mid)) per.set(mid, new Map());
    per.get(mid).set(r, (per.get(mid).get(r) || 0) + a);
    used.add(r);
  }
  if (!per.size) return '<p class="empty">Noch nichts eingetragen. Oben ein Feld wählen und +500 klicken.</p>';
  const known = S.meta.resources.map(r => r.id);
  const cols = [...known.filter(id => used.has(id)), ...[...used].filter(id => !known.includes(id))];
  const best = Object.fromEntries(cols.map(c => [c, Math.max(...[...per.values()].map(t => t.get(c) || 0))]));
  const tops = t => cols.filter(c => (t.get(c) || 0) === best[c] && best[c] > 0).length;
  const rows = [...per].sort((a, b) => tops(b[1]) - tops(a[1]) || mName(a[0]).localeCompare(mName(b[0])));
  return `<div class="board-wrap"><table class="board"><thead><tr><th>Mitglied</th>${cols.map(c => `<th class="num"><span class="ico">${esc(res(c).icon)}</span> ${esc(res(c).name)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(([mid, t]) => `<tr><td>${avatar(M(mid), 'xs')} ${esc(mName(mid))}</td>${cols.map(c => { const v = t.get(c) || 0; return `<td class="num ${v && v === best[c] ? 'top' : ''}">${v ? num(v) : '–'}</td>`; }).join('')}</tr>`).join('')}
  </tbody></table></div><p class="hint">Gelb: Bestwert in der Spalte.</p>`;
}
function rankBars(entries, rid) {
  const t = new Map();
  for (const [, , mid, r, a] of entries) if (r === rid) t.set(mid, (t.get(mid) || 0) + a);
  if (!t.size) return '<p class="empty">Davon hat noch niemand etwas eingetragen.</p>';
  return bars([...t].sort((a, b) => b[1] - a[1]).map(([mid, n]) => [`${avatar(M(mid), 'xs')} ${esc(mName(mid))}`, n]), 'var(--moss)');
}
function dayBars(rid) {
  const key = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i); days.push(d); }
  const sum = new Map();
  for (const [, ts, , r, a] of S.farm) if (r === rid) { const k = key(new Date(ts * 1000)); sum.set(k, (sum.get(k) || 0) + a); }
  const vals = days.map(d => sum.get(key(d)) || 0), max = Math.max(1, ...vals);
  return `<div class="daybars">${days.map((d, i) => `<div title="${esc(d.toLocaleDateString('de-DE'))}: ${num(vals[i])}"><span>${vals[i] ? short(vals[i]) : ''}</span><span class="b" style="height:${Math.round((90 * vals[i]) / max)}px"></span><span>${esc(d.toLocaleDateString('de-DE', { weekday: 'short' }))}</span></div>`).join('')}</div>`;
}
function recentFarm(entries) {
  if (!entries.length) return '<p class="empty">Keine Einträge.</p>';
  return `<ul class="recent">${entries.slice(0, 40).map(([id, ts, mid, r, a, note, src]) => `<li>${avatar(M(mid), 'xs')}<span><b>${esc(mName(mid))}</b>: +${num(a)} ${esc(res(r).icon)} ${esc(res(r).name)}${src === 'steam' ? '<span class="src" title="automatisch aus der Steam-Statistik">Steam</span>' : note ? ` <span class="muted">(${esc(note)})</span>` : ''}</span>${ago(ts)}<button class="danger" data-act="farm-del" data-id="${id}" aria-label="Eintrag löschen" title="Eintrag löschen">×</button></li>`).join('')}</ul>`;
}
// automatic farm log: Steam stats per member
function steamBox() {
  const st = S.steam;
  if (!st) return '';
  if (!st.key_set) return `<section class="plate"><h2>Automatisch über Steam</h2>
    <p>Das Dashboard kann jedem Mitglied automatisch eintragen, was es geerntet hat (Holz, Stein, Erze, Scrap …), aus der Rust-Statistik bei Steam. Dafür braucht der Tracker einen kostenlosen Steam-Web-API-Key: holen unter <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noopener noreferrer">steamcommunity.com/dev/apikey</a> und im Tracker (Port ${S.meta.tracker_port || 8787}) unter Einstellungen eintragen.</p></section>`;
  const rows = activeMembers().map(m => {
    const s = st.status.find(x => x.member_id === m.id);
    const txt = !m.steam_id ? '<span class="muted">keine Steam-ID (unter Team eintragen)</span>' : !s ? '<span class="muted">noch nicht abgefragt</span>'
      : s.ok ? `<span class="ok">✓</span> ${ago(s.ts)}${s.first ? ' <span class="muted">(Startwert gesetzt)</span>' : ''}` : `<span class="bad">${esc(s.error)}</span>`;
    return `<tr><td>${avatar(m, 'xs')} ${esc(m.name)}</td><td>${txt}</td></tr>`;
  }).join('');
  return `<section class="plate"><h2>Automatisch über Steam <button data-act="steam-poll" ${st.running ? 'disabled' : ''}>Jetzt abrufen</button></h2>
    <p class="hint">Alle 10 Minuten holt das Dashboard die Rust-Statistik jedes Mitglieds von Steam und trägt neu Geerntetes ein. Die erste Abfrage setzt nur den Startwert. Zählt auf allen Servern; nötig ist im Steam-Profil „Spieldetails: öffentlich“.</p>
    <table class="steam-table"><tbody>${rows || '<tr><td class="muted">Noch keine Mitglieder.</td></tr>'}</tbody></table>
    <label class="check-line"><input type="checkbox" data-change="steam-enabled" ${st.enabled ? 'checked' : ''}> automatisch abrufen</label></section>`;
}
// what is in the base: Rust+ storage monitors (TC and boxes)
function baseStock() {
  const mons = (S.rustplus?.devices || []).filter(d => d.type === 3);
  if (!mons.length) return `<section class="plate"><h2>In der Base</h2><p class="hint">Mit Rust+ und einem Storage Monitor am TC oder an einer Kiste steht hier automatisch, was in der Base liegt, und wie lange der Upkeep reicht. <a href="#alarm">Rust+ einrichten</a></p></section>`;
  return `<section class="plate"><h2>In der Base <span class="muted">laut Rust+</span></h2>${mons.map(d => {
    const sum = new Map();
    for (const it of d.items || []) if (!it.blueprint) sum.set(it.itemId, { ...it, quantity: (sum.get(it.itemId)?.quantity || 0) + it.quantity });
    return `<div class="stock"><h3>${esc(d.name)}${d.updated ? ` <span class="muted">${ago(d.updated)}</span>` : ''}</h3>
      ${d.role === 'tc' ? `<p class="upkeep">Upkeep: ${upkeepText(d)}</p>` : ''}${d.error ? `<p class="bad">${esc(d.error)}</p>` : ''}
      <div class="slots">${[...sum.values()].sort((a, b) => b.quantity - a.quantity).map(it => `<span class="slot" title="${esc(it.name)}: ${num(it.quantity)}"><span class="nm">${esc(it.name)}</span>${it.resource ? esc(res(it.resource).icon) : '📦'}<span class="qty">${short(it.quantity)}</span></span>`).join('') || '<p class="empty">leer</p>'}</div></div>`;
  }).join('')}</section>`;
}

// ---------- alarm & Rust+ ----------
function viewAlarm() {
  const rp = S.rustplus, al = S.alarm;
  if (!rp || !al) return '<p class="empty">Lädt …</p>';
  return `<div class="cols">
    <div>
      ${rpSection(rp)}
      ${rp.configured ? devicesSection(rp) : ''}
      ${rp.configured ? `<div class="split">${teamGame(rp)}${chatBox(rp)}</div>` : ''}
    </div>
    <aside class="col-side">${channelsBox(al)}${alarmLog(al)}</aside>
  </div>`;
}
function rpSection(rp) {
  const info = rp.info;
  const facts = rp.configured ? `<dl class="wipe-facts">
      <dt>Server</dt><dd>${esc(info?.name || `${rp.server.ip}:${rp.server.port}`)}</dd>
      ${info ? `<dt>Spieler</dt><dd>${info.players} von ${info.maxPlayers}${info.queuedPlayers ? `, ${info.queuedPlayers} warten` : ''}</dd>
        <dt>Map</dt><dd>${esc(info.map)}, Größe ${info.mapSize}</dd>${info.wipeTime ? `<dt>Server-Wipe</dt><dd>${esc(fmtFull(info.wipeTime))}</dd>` : ''}` : ''}
      <dt>Gekoppelt von</dt><dd>${esc(rp.server.player)}${rp.server.proxy ? ', über Facepunch-Proxy' : ''}</dd>
      ${rp.error ? `<dt>Problem</dt><dd class="bad">${esc(rp.error)}</dd>` : ''}</dl>
    <div class="row"><button data-act="rp-reconnect">Neu verbinden</button><button data-act="rp-setup">${ui.rpSetup ? 'Koppeln schließen' : 'Neu koppeln oder Geräte dazu'}</button><button class="danger" data-act="rp-remove">Rust+ trennen</button></div>` : '';
  return `<section class="section"><h2>Rust+ ${rp.connected ? '<span class="ok">verbunden</span>' : rp.configured ? '<span class="bad">getrennt, verbinde neu …</span>' : 'koppeln'}</h2>
    ${facts}${!rp.configured || ui.rpSetup ? pairingHelp() : ''}</section>`;
}
function pairingHelp() {
  const f = ui.f;
  return `<div class="pairing">
    <p>Rust+ ist die offizielle Schnittstelle der Rust+-App. Der Pi spricht damit direkt mit dem Rust-Server, das Spiel selbst bleibt unangetastet. Koppeln muss <b>einmal</b> ein Clan-Mitglied, am besten wer die Base-Elektrik baut:</p>
    <ol class="steps">
      <li>Am PC eine Konsole öffnen und <code>npx @liamcottle/rustplus.js fcm-register</code> ausführen (braucht Node.js). Es öffnet sich der Steam-Login für Rust+.</li>
      <li>Danach <code>npx @liamcottle/rustplus.js fcm-listen</code> starten und offen lassen.</li>
      <li>In Rust: <b>ESC → Rust+ → Pair with Server</b>. In der Konsole erscheint eine Meldung mit ip, port, playerId und playerToken.</li>
      <li>Den Smart Alarm und den Storage Monitor am TC anschauen, <b>E gedrückt halten → Pair</b>. Für jedes Gerät kommt eine Meldung mit entityId.</li>
      <li>Alle Meldungen aus der Konsole kopieren und hier einfügen.</li>
    </ol>
    <form data-submit="rp-pairing" class="grid-form">
      <label class="wide">Pairing-Meldungen<textarea data-model="f.rpPaste" rows="6" spellcheck="false" placeholder='{ "ip": "1.2.3.4", "port": "28082", "playerId": "7656…", "playerToken": "-123…" }'>${esc(f.rpPaste || '')}</textarea></label>
      <label class="check-line wide"><input type="checkbox" data-model-check="f.rpProxy" ${f.rpProxy ? 'checked' : ''}> über den Facepunch-Proxy verbinden (nur falls die direkte Verbindung nicht klappt)</label>
      <div class="row wide"><button class="primary" type="submit">Übernehmen</button><button type="button" data-act="rp-manual">${ui.rpManual ? 'Felder ausblenden' : 'Werte von Hand eingeben'}</button></div>
    </form>
    ${ui.rpManual ? `<form data-submit="rp-manual" class="grid-form manual">
      <label>IP des Rust-Servers<input data-model="f.rpIp" value="${esc(f.rpIp || '')}" autocomplete="off"></label>
      <label>App-Port (port)<input data-model="f.rpPort" value="${esc(f.rpPort || '')}" inputmode="numeric" autocomplete="off"></label>
      <label>SteamID64 (playerId)<input data-model="f.rpPlayer" value="${esc(f.rpPlayer || '')}" inputmode="numeric" autocomplete="off"></label>
      <label>Player-Token (playerToken)<input data-model="f.rpToken" value="${esc(f.rpToken || '')}" inputmode="numeric" autocomplete="off"></label>
      <div class="row wide"><button class="primary" type="submit">Verbinden</button></div></form>` : ''}
    <p class="hint">Der Player-Token bleibt auf dem Server und wird nie wieder angezeigt. Er gibt Zugriff auf die Rust+-Daten dieses Spielers (Team, Team-Chat, gekoppelte Geräte), nicht auf seinen Steam-Account.</p>
  </div>`;
}
const DEVICE_TYPES = { 1: 'Smart Switch', 2: 'Smart Alarm', 3: 'Storage Monitor' };
function devicesSection(rp) {
  const role = d => (d.type === 2
    ? `<select data-dev-role="${d.entity_id}" aria-label="Rolle von ${esc(d.name)}"><option value="raid" ${d.role === 'raid' ? 'selected' : ''}>löst Raid-Alarm aus</option><option value="off" ${d.role !== 'raid' ? 'selected' : ''}>nur anzeigen</option></select>`
    : d.type === 3 ? `<select data-dev-role="${d.entity_id}" aria-label="Rolle von ${esc(d.name)}"><option value="tc" ${d.role === 'tc' ? 'selected' : ''}>am TC (Upkeep)</option><option value="box" ${d.role !== 'tc' ? 'selected' : ''}>an einer Kiste</option></select>` : '');
  const state = d => (d.error ? `<span class="bad">${esc(d.error)}</span>`
    : d.type === 1 ? (d.value ? '<span class="ok">an</span>' : 'aus')
    : d.type === 2 ? (d.value ? '<span class="bad">ausgelöst</span>' : 'ruhig')
    : d.type === 3 ? `${(d.items || []).length} Stapel${d.role === 'tc' ? `, Upkeep ${upkeepText(d)}` : ''}` : 'wird abgefragt');
  return `<section class="section"><h2>Gekoppelte Geräte <span class="muted">${rp.devices.length}</span></h2>
    ${rp.devices.length ? `<div class="board-wrap"><table class="devices"><thead><tr><th>Gerät</th><th>Zustand</th><th>Rolle</th><th></th></tr></thead><tbody>
      ${rp.devices.map(d => `<tr><td><b>${esc(d.name)}</b><br><span class="muted">${esc(DEVICE_TYPES[d.type] || 'Gerät')}, ID ${d.entity_id}${d.updated ? `, ${agoText(d.updated)}` : ''}</span></td>
        <td>${state(d)}</td><td>${role(d)}</td>
        <td><span class="row">${d.type === 1 ? `<button data-act="dev-switch" data-id="${d.entity_id}" data-v="${d.value ? 0 : 1}" ${rp.connected ? '' : 'disabled'}>${d.value ? 'Ausschalten' : 'Einschalten'}</button>` : ''}
          <button data-act="dev-rename" data-id="${d.entity_id}">Umbenennen</button><button class="danger" data-act="dev-del" data-id="${d.entity_id}" aria-label="${esc(d.name)} entfernen" title="Entfernen">×</button></span></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="empty">Noch keine Geräte. Im Spiel einen Smart Alarm, Storage Monitor oder Smart Switch koppeln (anschauen, E gedrückt halten, Pair) und die Meldung oben einfügen.</p>'}
    <p class="hint">Raid-Alarm im Spiel: Seismic Sensor (Workbench 2) an die Base bauen, mit Strom an einen Smart Alarm hängen und den Smart Alarm koppeln. Der Sensor meldet Explosionen in der Nähe, der Smart Alarm löst hier den Alarm für alle aus.</p>
  </section>`;
}
function teamGame(rp) {
  const t = rp.team || [];
  return `<section class="section"><h2>Team im Spiel <span class="muted">${t.filter(m => m.isOnline).length} online</span></h2>
    <ul class="mini-team">${t.map(m => {
      const cm = S.members.find(x => x.steam_id === m.steamId);
      const st = m.isOnline ? (m.isAlive ? 'ingame' : 'dead') : 'offline';
      return `<li>${avatar(cm || { id: 0, name: m.name }, 'sm')}<span class="nm">${esc(m.name)}</span><span class="badges">${dot(st)}</span>
        <span class="sub">${m.isOnline ? (m.isAlive ? 'online, lebt' : `online, tot (gestorben ${agoText(m.deathTime)})`) : 'offline'}${cm ? '' : ', nicht im Dashboard'}</span></li>`;
    }).join('') || '<li class="empty">Kein Team: der gekoppelte Spieler ist in keinem Team.</li>'}</ul></section>`;
}
function chatBox(rp) {
  return `<section class="section"><h2>Team-Chat im Spiel</h2>
    <ol class="chat">${[...rp.chat].reverse().map(c => `<li><b>${esc(c.name)}:</b> ${esc(c.message)}${ago(c.ts)}</li>`).join('') || '<li class="empty">Noch keine Nachrichten.</li>'}</ol>
    <form data-submit="chat-send" class="chat-form"><input data-model="f.chatMsg" value="${esc(ui.f.chatMsg || '')}" maxlength="200" placeholder="Nachricht an den Team-Chat im Spiel" aria-label="Nachricht an den Team-Chat"><button type="submit" ${rp.connected ? '' : 'disabled'}>Senden</button></form>
    ${S.alarm?.chat_command ? '<p class="hint">Wer im Spiel <code>!raid</code> in den Team-Chat schreibt, alarmiert alle.</p>' : ''}</section>`;
}
function channelsBox(al) {
  const f = ui.f, saved = on => (on ? ' <span class="ok">gespeichert</span>' : '');
  const pick = (k, v) => (f[k] !== undefined ? f[k] : v);
  return `<section class="plate"><h2>Alarm-Kanäle</h2>
    <form data-submit="alarm-save" class="alarm-form">
      <fieldset><legend>Push aufs Handy (ntfy, kostenlos)</legend>
        <label>ntfy-Thema<input data-model="f.alNtfy" value="${esc(pick('alNtfy', al.ntfy_url))}" placeholder="https://ntfy.sh/geheimes-thema" autocomplete="off"></label>
        <span class="row"><button type="button" data-act="ntfy-topic">Geheimes Thema erzeugen</button></span>
        <p class="hint">Jeder installiert die App <b>ntfy</b> (Android/iOS), tippt auf + und abonniert genau dieses Thema. In der App für Priorität 5 (dringend) einen lauten Klingelton wählen und „Bitte nicht stören“ übergehen lassen.</p>
      </fieldset>
      <fieldset><legend>Discord</legend>
        <label>Webhook-Adresse${saved(al.discord_set)}<input data-model="f.alDiscord" value="${esc(f.alDiscord || '')}" placeholder="${al.discord_set ? 'leer lassen = behalten' : 'https://discord.com/api/webhooks/…'}" autocomplete="off"></label>
      </fieldset>
      <fieldset><legend>Telegram-Anruf (CallMeBot, kostenlos)</legend>
        <label class="check-line"><input type="checkbox" data-model-check="f.alCallmebot" ${pick('alCallmebot', al.callmebot) ? 'checked' : ''}> bei einem Raid alle mit Telegram-Namen anrufen</label>
        <p class="hint">Ruft über Telegram an, liest den Alarm vor und schickt ihn zusätzlich als Telegram-Nachricht. Jeder macht einmal:</p>
        <ol class="steps">
          <li>CallMeBot erlauben: <a href="https://api2.callmebot.com/txt/login.php" target="_blank" rel="noopener noreferrer">hier freischalten</a> oder in Telegram <code>/start</code> an <a href="https://t.me/CallMeBot_txtbot" target="_blank" rel="noopener noreferrer">CallMeBot_txtbot</a> schicken.</li>
          <li>In Telegram unter Einstellungen → Privatsphäre und Sicherheit → Anrufe nicht „Niemand“ wählen. Am Handy Telegram bei „Nicht stören“ erlauben.</li>
          <li>Unter Team den eigenen Telegram-Namen (<code>@name</code>) eintragen und unten mit „Testanruf“ prüfen.</li>
        </ol>
        <p class="hint">Kostenloser, inoffizieller Dienst ohne Garantie (<a href="https://www.callmebot.com/telegram-call-api/" target="_blank" rel="noopener noreferrer">Anleitung von CallMeBot</a>): Alle Anrufe laufen über eine gemeinsame Warteschlange und können sich verzögern.</p>
      </fieldset>
      <fieldset><legend>Echter Handy-Anruf (Twilio, kostenpflichtig)</legend>
        <label>Account SID${saved(al.twilio_sid_set)}<input data-model="f.alTwSid" value="${esc(f.alTwSid || '')}" placeholder="${al.twilio_sid_set ? 'leer lassen = behalten' : 'AC…'}" autocomplete="off"></label>
        <label>Auth Token${saved(al.twilio_token_set)}<input type="password" data-model="f.alTwToken" value="${esc(f.alTwToken || '')}" placeholder="${al.twilio_token_set ? 'leer lassen = behalten' : ''}" autocomplete="new-password"></label>
        <label>Twilio-Nummer (ruft an)<input data-model="f.alTwFrom" value="${esc(pick('alTwFrom', al.twilio_from))}" placeholder="+4930…" autocomplete="off"></label>
        <p class="hint">Ruft jede unter Team eingetragene Handynummer an und liest den Alarm auf Deutsch vor. Kostet ein paar Cent pro Anruf.</p>
      </fieldset>
      <fieldset><legend>Regeln</legend>
        <label>Sperrzeit zwischen zwei Alarmen (Minuten)<input type="number" min="0" max="120" data-model="f.alCooldown" value="${esc(pick('alCooldown', al.cooldown_min))}"></label>
        <label class="check-line"><input type="checkbox" data-model-check="f.alChat" ${pick('alChat', al.chat_command) ? 'checked' : ''}> <code>!raid</code> im Team-Chat löst den Alarm aus</label>
      </fieldset>
      <div class="row"><button class="primary" type="submit">Speichern</button>${al.discord_set || al.twilio_sid_set || al.twilio_token_set ? '<button type="button" class="danger" data-act="alarm-clear">Discord und Twilio löschen</button>' : ''}</div>
    </form>
    <h3>Wer wird alarmiert?</h3>
    <ul class="callable">${activeMembers().map(m => {
      const callable = m.alarm && ((al.callmebot && m.telegram) || (al.twilio_set && m.phone));
      return `<li><span>${avatar(m, 'xs')} ${esc(m.name)}: ${!m.alarm ? '<span class="muted">will keinen Alarm</span>'
        : [m.phone && `Anruf ${esc(m.phone)}`, m.telegram && `Telegram ${esc(m.telegram)}`].filter(Boolean).join(', ') || '<span class="muted">nur Push und Discord (Nummer unter Team eintragen)</span>'}</span>
        ${callable ? `<button type="button" data-act="test-call" data-id="${m.id}" title="Ruft nur ${esc(m.name)} an, sonst niemanden">Testanruf</button>` : ''}</li>`;
    }).join('') || '<li class="empty">Noch keine Mitglieder.</li>'}</ul>
    <div class="row"><button data-act="alarm-test">Test-Alarm an alle Kanäle</button><button data-act="sound-test">Sirene testen</button></div>
  </section>`;
}
function alarmLog(al) {
  return `<section class="plate"><h2>Letzte Alarme</h2><ol class="alarm-log">${al.last.map(a => `<li><div><b>${a.test ? 'Test' : 'Raid'}</b> ${esc(a.text)} ${ago(a.ts)}</div>
    <div class="results">${a.results.map(r => `<span class="${r.ok ? 'ok' : 'bad'}"${r.info ? ` title="Antwort: ${esc(r.info)}"` : ''}>${r.ok ? '✓' : '✗'} ${esc(r.channel)}${r.ok ? '' : `: ${esc(r.error || 'Fehler')}`}</span>`).join('') || '<span class="muted">kein Kanal eingerichtet, nur das Dashboard</span>'}</div></li>`).join('')
    || '<li class="empty">Noch kein Alarm.</li>'}</ol></section>`;
}

// ---------- raid calculator ----------
function viewRaid() {
  const rows = RAID.map((r, i) => ({ ...r, n: Number(ui.raid[i]) || 0 }));
  const picked = rows.filter(r => r.n);
  const cost = (r, k) => r[k] * SULFUR[k];
  const cheapest = r => METHODS.map(([k]) => k).sort((a, b) => cost(r, a) - cost(r, b))[0];
  const total = k => picked.reduce((s, r) => s + r[k] * r.n, 0);
  const mix = picked.reduce((s, r) => s + cost(r, cheapest(r)) * r.n, 0);
  const mixText = picked.map(r => `${r.n}× ${r.name}: ${r[cheapest(r)] * r.n} ${METHODS.find(m => m[0] === cheapest(r))[1]}`).join(', ');
  return `<div class="cols">
    <section class="section"><h2>Was muss weg? <button data-act="raid-reset">Zurücksetzen</button></h2>
      <div class="board-wrap"><table class="raidtab"><thead><tr><th>Bauteil</th><th>Anzahl</th>${METHODS.map(([, n]) => `<th class="num">${n}</th>`).join('')}<th>Am günstigsten</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr class="${r.n ? 'on' : ''}"><td>${esc(r.name)}</td>
        <td><span class="stepper"><button data-act="raid" data-i="${i}" data-d="-1" aria-label="${esc(r.name)} weniger">−</button><b>${r.n}</b><button data-act="raid" data-i="${i}" data-d="1" aria-label="${esc(r.name)} mehr">+</button></span></td>
        ${METHODS.map(([k]) => `<td class="num">${r[k]}</td>`).join('')}<td>${esc(METHODS.find(m => m[0] === cheapest(r))[1])} (${num(cost(r, cheapest(r)))} Sulfur)</td></tr>`).join('')}
      </tbody></table></div>
      <p class="hint">Zahlen pro Bauteil aus den gängigen Raid-Tabellen (Stand 2026, Explo Ammo aus dem Sturmgewehr). Patches können sie ändern, vor großen Raids gegenchecken. Satchels können als Blindgänger liegen bleiben.</p>
    </section>
    <aside class="col-side"><section class="plate"><h2>Bedarf</h2>
      ${picked.length ? `<div class="methods">
        ${METHODS.map(([k, n]) => `<div class="method"><b>${num(total(k))}</b>${n}<span>${num(total(k) * SULFUR[k])} Sulfur</span></div>`).join('')}
        <div class="method best"><b>${num(mix)}</b>Sulfur mit der günstigsten Mischung<span>${esc(mixText)}</span></div></div>` : '<p class="empty">Links Bauteile mit + auswählen.</p>'}
      <p class="hint">Sulfur pro Stück: Rakete 1.400, C4 2.200, Satchel 480, Explo Ammo 25.</p>
    </section></aside>
  </div>`;
}

// ---------- dialogs ----------
const dlg = () => $('#dlg');
function openSettings() {
  const own = S.meta.clan_group_id, sel = S.meta.enemy_groups;
  const groups = S.meta.groups.filter(g => g.id !== own);
  const notif = 'Notification' in window ? (Notification.permission === 'granted' ? 'Sind an' : 'Einschalten') : '';
  dlg().innerHTML = `<form data-submit="settings"><h2>Clan-Einstellungen</h2>
    <label>Clan-Name<input name="clan_name" value="${esc(S.meta.clan_name)}" maxlength="40" required></label>
    <fieldset><legend>Gegner-Radar zeigt</legend>
      <label class="radio"><input type="radio" name="radar" value="all" ${sel ? '' : 'checked'}> alle Tracker-Gruppen außer dem eigenen Clan</label>
      <label class="radio"><input type="radio" name="radar" value="pick" ${sel ? 'checked' : ''}> nur die angehakten:</label>
      <div class="checks">${groups.map(g => `<label><input type="checkbox" name="g" value="${g.id}" ${sel?.includes(g.id) ? 'checked' : ''}> ${esc(g.name)}</label>`).join('')}
        <label><input type="checkbox" name="g" value="0" ${sel?.includes(0) ? 'checked' : ''}> Killer ohne Gruppe</label></div>
    </fieldset>
    ${notif ? `<fieldset><legend>Desktop-Hinweise bei Toden, Gegnern und Timern</legend><button type="button" data-act="notify-on">${notif}</button></fieldset>` : ''}
    ${S.meta.auth_required ? '<div><button type="button" data-act="logout">Abmelden</button></div>' : `<p class="hint">Das Clan-Passwort setzt du im Tracker (Port ${S.meta.tracker_port || 8787}) unter Einstellungen.</p>`}
    <div class="actions"><button type="button" data-act="dlg-close">Abbrechen</button><button class="primary" type="submit">Speichern</button></div>
  </form>`;
  dlg().showModal();
}
function toLocalInput(ts) { return new Date((ts - new Date(ts * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16); }
function openWipeEdit() {
  const w = S.meta.wipe;
  dlg().innerHTML = `<form data-submit="wipe-save" data-id="${w.id}"><h2>Wipe-Infos</h2>
    <label>Name<input name="name" value="${esc(w.name)}" maxlength="80" required></label>
    <label>Server<input name="server" value="${esc(w.server)}" maxlength="120" placeholder="z. B. Rustoria EU Long"></label>
    <label>Base / Grid<input name="base" value="${esc(w.base)}" maxlength="200" placeholder="z. B. Hauptbase K14, Backup M9"></label>
    <label>Wipe-Start<input type="datetime-local" name="started" value="${toLocalInput(w.started)}" required></label>
    <label>Notizen<textarea name="notes" rows="4" maxlength="4000">${esc(w.notes)}</textarea></label>
    <p class="hint">Türcodes besser nur im Voice teilen, nicht hier.</p>
    <div class="actions"><button type="button" data-act="dlg-close">Abbrechen</button><button class="primary" type="submit">Speichern</button></div></form>`;
  dlg().showModal();
}
function openWipeNew() {
  dlg().innerHTML = `<form data-submit="wipe-create"><h2>Neuer Wipe</h2>
    <p>Der aktuelle Wipe wird archiviert und bleibt oben in der Auswahl einsehbar. Tode, Farm und Timer starten bei null.</p>
    <label>Name<input name="name" value="Wipe ${esc(new Date().toLocaleDateString('de-DE'))}" maxlength="80" required></label>
    <label>Server<input name="server" value="${esc(S.meta.wipe.server)}" maxlength="120"></label>
    <fieldset><legend>Aufgaben</legend>
      <label class="radio"><input type="radio" name="from" value="template" checked> Frischer Plan aus der Vorlage</label>
      <label class="radio"><input type="radio" name="from" value="last"> Aufgaben vom letzten Wipe übernehmen (mit Zuständigen, alle wieder offen)</label>
    </fieldset>
    <div class="actions"><button type="button" data-act="dlg-close">Abbrechen</button><button class="primary" type="submit">Neuen Wipe starten</button></div></form>`;
  dlg().showModal();
}
function renderGate() {
  $('#app').innerHTML = `<div class="gate"><form class="gate-box" data-submit="login"><h1>Clan-Dashboard</h1>
    <label>Clan-Passwort<input type="password" data-model="f.pw" autocomplete="current-password" required></label>
    <button class="primary" type="submit">Anmelden</button><p class="err" role="alert">${esc(ui.loginErr)}</p>
    <p class="hint">Das Passwort bekommst du von deinem Clan-Leader.</p></form></div>`;
  $('#app input')?.focus();
}

// ---------- actions ----------
async function patchTask(id, body) { await api('PATCH', `/api/clan/tasks/${id}`, body); await refresh('tasks', 'activity'); }
async function addFarm(amount) {
  const id = Number(ui.farm.for) || ui.me;
  if (!id) throw new Error('Oben bei „Ich bin“ oder bei „Für“ einen Namen wählen.');
  await api('POST', '/api/clan/farm', { member_id: id, resource: ui.farm.res, amount });
  await refresh('farm', 'activity');
}
async function setTimer(min) {
  if (!(min > 0)) throw new Error('Dauer in Minuten angeben');
  await api('POST', '/api/clan/timers', { title: (ui.f.timerTitle || '').trim() || 'Timer', minutes: min });
  ui.f.timerTitle = ''; ui.f.timerMin = '';
  await refresh('timers', 'activity');
}
function setPath(path, value) {
  const [a, b] = path.split('.');
  if (b === undefined) ui[a] = value; else (ui[a] ||= {})[b] = value;
}

const ACT = {
  async toggle(el) {
    const t = taskOf(el);
    if (!t) return;
    const s = t.status === 'done' ? 'open' : 'done';
    Object.assign(t, { status: s, status_by: ui.me, status_at: nowS() }); // show it at once, the server confirms
    render();
    await patchTask(t.id, { status: s });
  },
  async take(el) { const t = taskOf(el); await patchTask(t.id, { status: 'doing', assignees: [...new Set([...t.assignees, ui.me])] }); },
  async 'set-status'(el) { await patchTask(Number(el.dataset.id), { status: el.dataset.s }); },
  async 'assign-me'(el) {
    const t = taskOf(el);
    await patchTask(t.id, { assignees: t.assignees.includes(ui.me) ? t.assignees.filter(x => x !== ui.me) : [...t.assignees, ui.me] });
  },
  'open-task'(el) { const id = Number(el.dataset.id); ui.openTask = ui.openTask === id ? null : id; ui.editTask = null; render(); },
  'edit-task'(el) { const id = Number(el.dataset.id); delete ui.drafts[`t${id}`]; ui.editTask = id; render(); },
  'edit-cancel'() { delete ui.drafts[`t${ui.editTask}`]; ui.editTask = null; render(); },
  async 'task-delete'(el) {
    const t = taskOf(el);
    if (!confirm(`„${t.title}“ wirklich löschen?`)) return;
    await api('DELETE', `/api/clan/tasks/${t.id}`);
    ui.openTask = ui.editTask = null;
    await refresh('tasks', 'activity');
  },
  'draft-toggle'(el) {
    const d = ui.drafts[el.closest('[data-draft-key]').dataset.draftKey], key = el.dataset.key;
    const v = key === 'assignees' ? Number(el.dataset.val) : el.dataset.val;
    d[key] = d[key].includes(v) ? d[key].filter(x => x !== v) : [...d[key], v];
    render();
  },
  'tag-add'(el) {
    const d = ui.drafts[el.closest('[data-draft-key]').dataset.draftKey], t = d.custom.trim();
    if (t && !d.tags.includes(t)) d.tags.push(t);
    d.custom = '';
    render();
  },
  'new-task'() { ui.newTask = true; delete ui.drafts.new; if (ui.view !== 'plan') location.hash = 'plan'; else { render(); window.scrollTo(0, 0); } },
  'new-task-cancel'() { ui.newTask = false; delete ui.drafts.new; render(); },
  'plan-show'(el) { ui.plan.show = el.dataset.v; render(); },
  'goto-phase'(el) { document.getElementById(`ph-${el.dataset.phase}`)?.scrollIntoView({ behavior: 'smooth' }); },
  phase(el) {
    Object.assign(ui.plan, { q: '', show: 'all', role: '', cat: '', member: '' });
    ui.scrollTo = el.dataset.phase;
    if (ui.view === 'plan') { render(); afterNav(); } else location.hash = 'plan';
  },
  'wipe-current'() { ui.wipe = null; return load(); },
  'wipe-edit': openWipeEdit,
  'wipe-new': openWipeNew,
  settings: openSettings,
  'dlg-close'() { dlg().close(); },
  'member-edit'(el) { const id = Number(el.dataset.id); delete ui.drafts[`m${id}`]; ui.editMember = ui.editMember === id ? null : id; render(); },
  async 'member-remove'(el) {
    const m = M(el.dataset.id);
    if (!confirm(`${m.name} aus dem Team nehmen? Tode und Farm-Einträge bleiben in der Statistik.`)) return;
    await api('DELETE', `/api/clan/members/${m.id}`);
    ui.editMember = null;
    await refresh('members', 'tasks', 'activity');
  },
  async 'death-open'(el) {
    const id = Number(el.dataset.id);
    ui.openDeath = ui.openDeath === id ? null : id;
    render();
    if (ui.openDeath && !ui.combat[id]) { ui.combat[id] = await api('GET', `/api/clan/deaths/${id}`); render(); }
  },
  async 'death-delete'(el) {
    if (!confirm('Diesen Tod aus dem Kill-Feed löschen?')) return;
    await api('DELETE', `/api/clan/deaths/${el.dataset.id}`);
    await refresh('deaths', 'enemies');
  },
  'death-form'() { ui.deathForm = !ui.deathForm; render(); },
  'kills-range'(el) { ui.kills.range = el.dataset.v; render(); },
  async track(el) {
    await api('POST', '/api/clan/track', { steam: el.dataset.steam, name: el.dataset.name });
    toast(`${el.dataset.name || el.dataset.steam} wird jetzt im Tracker beobachtet.`, 'task');
    await refresh('deaths', 'enemies', 'meta');
  },
  'farm-res'(el) { ui.farm.res = el.dataset.id; render(); },
  'farm-add'(el) { return addFarm(Number(el.dataset.amount)); },
  'farm-range'(el) { ui.farm.range = el.dataset.v; render(); },
  async 'farm-del'(el) { await api('DELETE', `/api/clan/farm/${el.dataset.id}`); await refresh('farm'); },
  'timer-preset'(el) { return setTimer(Number(el.dataset.min)); },
  async 'timer-del'(el) { await api('DELETE', `/api/clan/timers/${el.dataset.id}`); await refresh('timers'); },
  raid(el) {
    const i = el.dataset.i;
    ui.raid[i] = Math.max(0, (Number(ui.raid[i]) || 0) + Number(el.dataset.d));
    localStorage.setItem('clan_raid', JSON.stringify(ui.raid));
    render();
  },
  'raid-reset'() { ui.raid = {}; localStorage.removeItem('clan_raid'); render(); },
  async 'notify-on'(el) {
    const p = await Notification.requestPermission();
    el.textContent = p === 'granted' ? 'Sind an' : 'Im Browser blockiert';
  },
  async logout() { await api('POST', '/api/clan/logout', {}); location.reload(); },

  // raid alarm
  async 'alarm-trigger'() {
    if (!confirm('Ganzes Team alarmieren und anrufen?')) return;
    toast(alarmSummary((await api('POST', '/api/clan/alarm/trigger', {})).results), 'alarm');
  },
  async 'alarm-test'() {
    if (!confirm('Test-Alarm an alle Kanäle schicken? Eingetragene Telefone klingeln wirklich.')) return;
    toast(alarmSummary((await api('POST', '/api/clan/alarm/test', {})).results), 'alarm');
  },
  async 'test-call'(el) {
    const name = S.members.find(m => m.id === Number(el.dataset.id))?.name || 'diese Person';
    if (!confirm(`${name} jetzt testweise anrufen? Nur ${name} wird angerufen.`)) return;
    el.disabled = true;
    el.textContent = 'ruft an …';
    try {
      const { results } = await api('POST', '/api/clan/alarm/test-call', { member_id: Number(el.dataset.id) });
      toast(`Testanruf an ${name}: ${alarmSummary(results)}`, results.every(r => r.ok) ? 'alarm' : 'error');
    } finally { el.disabled = false; el.textContent = 'Testanruf'; }
  },
  async 'alarm-ack'() { closeAlarm(); await api('POST', '/api/clan/alarm/ack', {}); },
  'alarm-close'() { closeAlarm(); },
  'sound-test'() { siren(2); },
  async 'ntfy-topic'() { ui.f.alNtfy = (await api('POST', '/api/clan/alarm/ntfy-topic', {})).ntfy_url; await refresh('alarm'); },
  async 'alarm-clear'() {
    if (!confirm('Discord-Webhook und Twilio-Zugang löschen?')) return;
    await api('PATCH', '/api/clan/alarm', { discord: '', twilio_sid: '', twilio_token: '' });
    await refresh('alarm', 'activity');
  },

  // Rust+
  'rp-setup'() { ui.rpSetup = !ui.rpSetup; render(); },
  'rp-manual'() { ui.rpManual = !ui.rpManual; render(); },
  async 'rp-reconnect'() { await api('POST', '/api/clan/rustplus/reconnect', {}); toast('Verbinde neu …', 'task'); },
  async 'rp-remove'() {
    if (!confirm('Rust+ trennen? Die Kopplungsdaten werden gelöscht, die Geräte-Liste bleibt.')) return;
    await api('DELETE', '/api/clan/rustplus');
    await refresh('rustplus', 'members', 'activity');
  },
  async 'dev-switch'(el) { await api('POST', `/api/clan/devices/${el.dataset.id}/switch`, { value: el.dataset.v === '1' }); await refresh('rustplus', 'activity'); },
  async 'dev-rename'(el) {
    const d = S.rustplus.devices.find(x => x.entity_id === Number(el.dataset.id));
    const name = prompt('Neuer Name für das Gerät', d?.name || '');
    if (!name?.trim()) return;
    await api('PATCH', `/api/clan/devices/${el.dataset.id}`, { name });
    await refresh('rustplus');
  },
  async 'dev-del'(el) {
    if (!confirm('Gerät aus der Liste entfernen? Im Spiel bleibt es gekoppelt.')) return;
    await api('DELETE', `/api/clan/devices/${el.dataset.id}`);
    await refresh('rustplus');
  },

  // Steam stats, alarm contacts
  async 'steam-poll'() { toast('Frage Steam ab …', 'task'); await api('POST', '/api/clan/steam/poll', {}); await refresh('steam', 'farm', 'activity'); },
  async 'contacts-clear'(el) {
    await api('PATCH', `/api/clan/members/${el.dataset.id}`, { phone: '', telegram: '' });
    delete ui.drafts[`m${el.dataset.id}`];
    await refresh('members', 'alarm');
  },
};
const alarmSummary = results => (results.length
  ? results.map(r => `${r.ok ? '✓' : '✗'} ${r.channel}${r.ok ? '' : ` (${r.error || 'Fehler'})`}`).join(', ')
  : 'Kein Kanal eingerichtet: alarmiert wurde nur das Dashboard.');

const SUBMIT = {
  async login() {
    try {
      await api('POST', '/api/clan/login', { password: ui.f.pw || '' });
      ui.f.pw = ''; ui.loginErr = '';
      await start();
    } catch (e) { ui.loginErr = e.message; renderGate(); }
  },
  async 'task-save'(f) {
    const id = Number(f.dataset.id), d = ui.drafts[`t${id}`];
    await api('PATCH', `/api/clan/tasks/${id}`, { ...d, priority: Number(d.priority) });
    delete ui.drafts[`t${id}`];
    ui.editTask = null;
    await refresh('tasks', 'activity');
  },
  async 'task-new'() {
    const d = ui.drafts.new;
    await api('POST', '/api/clan/tasks', { ...d, priority: Number(d.priority), wipe_id: S.wipe_id });
    delete ui.drafts.new;
    ui.newTask = false;
    await refresh('tasks', 'activity');
  },
  async 'member-add'() {
    const r = await api('POST', '/api/clan/members', { name: ui.f.mName || '', steam: ui.f.mSteam || '' });
    ui.f.mName = ''; ui.f.mSteam = '';
    await refresh('members', 'activity');
    if (!ui.me && activeMembers().length === 1) setMe(r.id, true);
  },
  async 'member-save'(f) {
    const id = Number(f.dataset.id), d = ui.drafts[`m${id}`], m = M(id);
    if (d.custom.trim() && !d.tags.includes(d.custom.trim())) d.tags.push(d.custom.trim());
    const body = { name: d.name, focus: d.focus, tags: d.tags, alarm: d.alarm };
    if (d.steam.trim() !== (m.steam_id || '')) body.steam = d.steam.trim();
    if (d.phone.trim()) body.phone = d.phone.trim(); // empty = keep what is stored
    if (d.telegram.trim()) body.telegram = d.telegram.trim();
    await api('PATCH', `/api/clan/members/${id}`, body);
    delete ui.drafts[`m${id}`];
    ui.editMember = null;
    await refresh('members', 'activity');
  },
  async 'death-add'() {
    const f = ui.f;
    await api('POST', '/api/clan/deaths', { member_id: Number(f.dVictim) || ui.me, killer: f.dKiller, killer_steam: f.dSteam, weapon: f.dWeapon, note: f.dNote });
    Object.assign(f, { dKiller: '', dSteam: '', dWeapon: '', dNote: '' });
    ui.deathForm = false;
    await refresh('deaths', 'activity', 'enemies');
  },
  async 'farm-custom'() {
    const n = Math.round(Number(ui.f.farmAmount));
    if (!(n > 0)) throw new Error('Menge eingeben');
    await addFarm(n);
    ui.f.farmAmount = '';
    render();
  },
  timer() { return setTimer(Number(ui.f.timerMin)); },
  async settings(f) {
    const fd = new FormData(f);
    const groups = fd.get('radar') === 'pick' ? fd.getAll('g').map(Number) : null;
    await api('PATCH', '/api/clan/settings', { clan_name: fd.get('clan_name'), enemy_groups: groups });
    dlg().close();
    await refresh('meta', 'enemies', 'activity');
  },
  async 'wipe-save'(f) {
    const fd = new FormData(f);
    const started = Math.floor(new Date(fd.get('started')).getTime() / 1000);
    await api('PATCH', `/api/clan/wipes/${f.dataset.id}`, { name: fd.get('name'), server: fd.get('server'), base: fd.get('base'), notes: fd.get('notes'), started });
    dlg().close();
    await refresh('meta', 'activity');
  },
  async 'wipe-create'(f) {
    const fd = new FormData(f);
    await api('POST', '/api/clan/wipes', { name: fd.get('name'), server: fd.get('server'), from: fd.get('from') });
    dlg().close();
    ui.wipe = null; ui.openTask = ui.editTask = null; ui.combat = {};
    await load();
  },
  async 'rp-pairing'() {
    const r = await api('POST', '/api/clan/rustplus/pairing', { text: ui.f.rpPaste || '', proxy: !!ui.f.rpProxy });
    ui.f.rpPaste = '';
    ui.rpSetup = false;
    toast([r.server && 'Server gekoppelt, verbinde …', r.devices && `${r.devices} Gerät(e) dazu`].filter(Boolean).join(', '), 'task');
    await refresh('rustplus', 'activity');
  },
  async 'rp-manual'() {
    const f = ui.f;
    await api('PUT', '/api/clan/rustplus', { ip: f.rpIp, port: Number(f.rpPort), playerId: f.rpPlayer, playerToken: f.rpToken, proxy: !!f.rpProxy });
    f.rpToken = '';
    ui.rpSetup = ui.rpManual = false;
    await refresh('rustplus', 'activity');
  },
  async 'chat-send'() {
    const m = (ui.f.chatMsg || '').trim();
    if (!m) return;
    await api('POST', '/api/clan/rustplus/chat', { message: m });
    ui.f.chatMsg = '';
    render();
  },
  async 'alarm-save'() {
    const f = ui.f, body = {};
    if (f.alNtfy !== undefined) body.ntfy_url = f.alNtfy.trim();
    if (f.alDiscord?.trim()) body.discord = f.alDiscord.trim(); // secrets: empty = keep
    if (f.alTwSid?.trim()) body.twilio_sid = f.alTwSid.trim();
    if (f.alTwToken?.trim()) body.twilio_token = f.alTwToken.trim();
    if (f.alCallmebot !== undefined) body.callmebot = f.alCallmebot;
    if (f.alTwFrom !== undefined) body.twilio_from = f.alTwFrom.trim();
    if (f.alCooldown !== undefined) body.cooldown_min = Number(f.alCooldown);
    if (f.alChat !== undefined) body.chat_command = f.alChat;
    await api('PATCH', '/api/clan/alarm', body);
    for (const k of ['alNtfy', 'alDiscord', 'alCallmebot', 'alTwSid', 'alTwToken', 'alTwFrom', 'alCooldown', 'alChat']) delete f[k];
    toast('Alarm-Einstellungen gespeichert', 'task');
    await refresh('alarm', 'activity');
  },
};

// ---------- delegated events ----------
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled || !ACT[el.dataset.act]) return;
  e.preventDefault();
  try { await ACT[el.dataset.act](el, e); } catch (err) { toast(err.message, 'error'); }
});
document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.model) {
    setPath(el.dataset.model, el.value);
    if (['plan.q', 'f.agentServer'].includes(el.dataset.model)) render(); // live filter, download link
  } else if (el.dataset.draft) {
    const d = ui.drafts[el.closest('[data-draft-key]')?.dataset.draftKey];
    if (d) d[el.dataset.draft] = el.value;
  }
});
document.addEventListener('change', e => {
  const el = e.target, path = el.dataset.change;
  if (el.dataset.modelCheck) return setPath(el.dataset.modelCheck, el.checked);
  if (el.dataset.draftCheck) {
    const d = ui.drafts[el.closest('[data-draft-key]')?.dataset.draftKey];
    if (d) d[el.dataset.draftCheck] = el.checked;
    return;
  }
  if (el.dataset.devRole) {
    api('PATCH', `/api/clan/devices/${el.dataset.devRole}`, { role: el.value }).then(() => refresh('rustplus')).catch(err => toast(err.message, 'error'));
    return;
  }
  if (path === 'steam-enabled') {
    api('PATCH', '/api/clan/steam', { enabled: el.checked }).then(() => refresh('steam')).catch(err => toast(err.message, 'error'));
    return;
  }
  if (!path) return;
  if (path === 'me') return setMe(Number(el.value) || null, true);
  if (path === 'wipe') {
    const id = Number(el.value);
    ui.wipe = id === S.meta.current_wipe_id ? null : id;
    ui.openTask = ui.editTask = null;
    return load().catch(err => toast(err.message, 'error'));
  }
  setPath(path, el.value);
  render();
});
document.addEventListener('focusout', () => {
  setTimeout(() => { if (ui.deferred && document.activeElement?.tagName !== 'SELECT') render(); }, 0);
});
document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-submit]');
  if (!f) return;
  e.preventDefault();
  const btn = f.querySelector('[type=submit]');
  if (btn) btn.disabled = true;
  try { await SUBMIT[f.dataset.submit](f, e); } catch (err) { toast(err.message, 'error'); } finally { if (btn?.isConnected) btn.disabled = false; }
});

// ---------- navigation, clocks, start ----------
const viewFromHash = () => { const v = location.hash.slice(1); return VIEWS[v] ? v : 'home'; };
function afterNav() {
  if (!ui.scrollTo) return;
  document.getElementById(`ph-${ui.scrollTo}`)?.scrollIntoView();
  ui.scrollTo = null;
}
window.addEventListener('hashchange', () => {
  ui.view = viewFromHash();
  render();
  window.scrollTo(0, 0);
  afterNav();
});

setInterval(() => {
  for (const el of document.querySelectorAll('[data-until]')) {
    const ts = Number(el.dataset.until);
    el.textContent = leftText(ts);
    el.closest('li')?.classList.toggle('over', ts <= nowS());
  }
  for (const t of S.timers) {
    if (t.ends > nowS() || t.ends < nowS() - 5 || ui.fired.has(t.id)) continue;
    ui.fired.add(t.id);
    toast(`⏰ ${t.title}: Zeit ist um`, 'timer');
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification(`⏰ ${t.title}`, { body: 'Timer abgelaufen' });
  }
}, 1000);
setInterval(() => { for (const el of document.querySelectorAll('time[data-ago]')) el.textContent = agoText(Number(el.dataset.ago)); }, 20000);
setInterval(() => { if (S.meta && !document.hidden && !dlg().open) render(true); }, 60000); // wipe age, agent status

async function start() {
  await load();
  connect();
  afterNav();
}
(async function boot() {
  ui.view = viewFromHash();
  try {
    const a = await api('GET', '/api/clan/auth');
    if (a.required && !a.ok) return renderGate();
    await start();
  } catch (e) {
    if ($('.gate')) return;
    // 404 here: the page files are new but the running server is not (files are read from disk on every request)
    $('#app').innerHTML = e.status === 404
      ? `<div class="boot"><h1>Der Tracker muss neu gestartet werden</h1>
          <p>Die Seite ist neu, aber der laufende Server kennt das Clan-Dashboard noch nicht. Er läuft noch mit der alten Version.</p>
          <p>Windows: den Tracker beenden (im Task-Manager „Node.js“) und mit <code>start.cmd</code> oder <code>start-hidden.vbs</code> neu starten.<br>
          Raspberry Pi: <code>sudo systemctl restart player-tracker</code></p><p>Danach diese Seite neu laden.</p></div>`
      : `<p class="boot">Dashboard nicht erreichbar (${esc(e.message)}). Läuft der Tracker?</p>`;
  }
})();
