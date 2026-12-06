// Raid alarm channels. Every channel is optional; all run in parallel and every result is reported back.
// - ntfy push (free, no account; priority 5 = long vibration, can be set to ring through "do not disturb")
// - Discord webhook (@everyone)
// - Telegram voice call with spoken text via CallMeBot (free, unofficial service, every person allows it once)
// - Phone call via Twilio (paid, real call to a phone number)
// urgent=false (e.g. upkeep warning): only the push channels, no calls and no @everyone.
'use strict';

const TWILIO_API = () => process.env.TWILIO_API || 'https://api.twilio.com';         // overridable for tests
const CALLMEBOT_API = () => process.env.CALLMEBOT_API || 'https://api.callmebot.com';
const xml = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

async function call(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(15000) });
  const body = await r.text().catch(() => '');
  if (!r.ok) throw new Error(`HTTP ${r.status}${body ? `: ${body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)}` : ''}`);
  return body;
}

// cfg: { ntfy_url, ntfy_token, discord, callmebot, twilio_sid, twilio_token, twilio_from }
// people: [{ name, phone, telegram }] who want to be called
async function sendAlarm({ title, text, clan = '', urgent = true, cfg = {}, people = [] }) {
  const jobs = [];
  if (cfg.ntfy_url) {
    // JSON publishing (POST to the server root): titles with umlauts or emoji need no header encoding
    const u = new URL(cfg.ntfy_url), parts = u.pathname.split('/').filter(Boolean), topic = parts.pop();
    const root = `${u.origin}/${parts.map(p => `${p}/`).join('')}`;
    jobs.push(['ntfy-Push', () => call(root, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cfg.ntfy_token ? { Authorization: `Bearer ${cfg.ntfy_token}` } : {}) },
      body: JSON.stringify({ topic, title, message: text, priority: urgent ? 5 : 3, tags: [urgent ? 'rotating_light' : 'warning'] }),
    })]);
  }
  if (cfg.discord) jobs.push(['Discord', () => call(cfg.discord, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: clan || 'Clan-Dashboard', content: `${urgent ? '@everyone ' : ''}**${title}**\n${text}`, allowed_mentions: { parse: urgent ? ['everyone'] : [] } }),
  })]);
  if (urgent && cfg.callmebot) for (const p of people.filter(x => x.telegram)) jobs.push([`Telegram-Anruf ${p.name}`, async () => {
    const q = new URLSearchParams({ user: p.telegram, text: `${title}. ${text}`, lang: 'de-DE-Standard-A', rpt: '2' });
    const body = await call(`${CALLMEBOT_API()}/start.php?${q}`);
    if (/\berror\b|not authori[sz]ed|invalid/i.test(body) && !/success|calling|queued/i.test(body)) throw new Error(body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140));
  }]);
  if (urgent && cfg.twilio_sid && cfg.twilio_token && cfg.twilio_from) for (const p of people.filter(x => x.phone)) jobs.push([`Anruf ${p.name}`, () => call(
    `${TWILIO_API()}/2010-04-01/Accounts/${encodeURIComponent(cfg.twilio_sid)}/Calls.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${cfg.twilio_sid}:${cfg.twilio_token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        To: p.phone, From: cfg.twilio_from,
        Twiml: `<Response><Say language="de-DE">${xml(title)}. ${xml(text)}</Say><Pause length="1"/><Say language="de-DE">${xml(title)}. ${xml(text)}</Say></Response>`,
      }).toString(),
    })]);
  const settled = await Promise.allSettled(jobs.map(([, fn]) => fn()));
  return jobs.map(([channel], i) => (settled[i].status === 'fulfilled'
    ? { channel, ok: true }
    : { channel, ok: false, error: String(settled[i].reason?.message || settled[i].reason) }));
}

module.exports = { sendAlarm };
