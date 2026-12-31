// npm i discord.js-selfbot-v13
// Settings live in config.js (same folder).
// Run: TOKEN=xxx CHANNEL_ID=xxx node infinite-ascension-realms.js
//
// Flow: "i realms" -> (difficulty) -> Create lobby -> Start -> pick area
//       -> Start Exploring -> every round: random choice (Fight Guardian on the last)
//       -> Claim Orb -> next "i realms".   If stuck / disconnected: "i rr" (reconnect).
//
// Uses raw gateway packets + raw interactions so it works with the bot's
// newer container-style (Components V2) messages.

const { Client } = require('discord.js-selfbot-v13');

const CONFIG = require('./config');
const AREAS = CONFIG.areas, IGNORE = CONFIG.ignore, ENERGY = CONFIG.energy, DONE = CONFIG.done;
// Extra patterns (optional in config.js; defaults below)
const FIGHT_BTN = /fight|challenge|accept|battle|duel|hunt/i;        // choices to always take (acceptFights)
const ACCEPT_FIGHTS = CONFIG.acceptFights !== false;
const IGNORE_X = /^(leave realm|reconnect to realm)$/i;       // never clicked as a "random choice"
const BARRIER = /nascent soul barrier/i;                      // always used first when available
const ATTACK_BTN = /^\W*(basic\s+)?attack\W*$/i;              // plain attack: only when skills are in cooldown
const ON_CD = /cooldown|\bcd\b|\(\d+\s*[sm]\)|\b\d+\s*[sm]\b|⏳|🕒/i; // skill label shows a cooldown
const CLAIM = CONFIG.claim || /claim orb/i;                   // end screen button
const CLAIMED = CONFIG.claimed || /orb claimed/i;             // final "Energy Orb Claimed!" message
const RECONNECT_BTN = /reconnect to realm/i;
const NO_REALM = CONFIG.noRealm || /no active realm|not in a realm|nothing to reconnect/i;
const RR_CMD = CONFIG.reconnectCommand || 'i rr';

// ---------- one realm at a time across accounts (shared lock file) ----------
const fs = require('fs'), path = require('path');
const LOCK = path.join(__dirname, '.realms.lock');
const LOCK_STALE_MS = 10 * 60_000; // lock not touched for this long = owner is dead/stuck
let haveLock = false, waitingLock = false, loggedWait = false;
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function tryLock() {
  try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); return true; } catch {}
  try {
    const pid = +fs.readFileSync(LOCK, 'utf8');
    const old = Date.now() - fs.statSync(LOCK).mtimeMs > LOCK_STALE_MS;
    if (!pidAlive(pid) || old) {
      fs.unlinkSync(LOCK);
      fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
      return true;
    }
  } catch {}
  return false;
}
function touchLock() { if (haveLock) try { const n = new Date(); fs.utimesSync(LOCK, n, n); } catch {} }
function releaseLock() {
  if (!haveLock) return;
  haveLock = false;
  try { if (+fs.readFileSync(LOCK, 'utf8') === process.pid) fs.unlinkSync(LOCK); } catch {}
}
process.on('exit', releaseLock);
process.on('SIGINT', () => { releaseLock(); process.exit(0); });
process.on('SIGTERM', () => { releaseLock(); process.exit(0); });

const client = new Client({ checkUpdate: false });

let state = 'idle'; // idle | menu | running
let cmdId = null, activeId = null, lastMsg = null;
let lastSig = '', lastActivity = Date.now();
let flags = {}, halted = false, busy = false, pending = null;
let srStopped = true; // realms stay off until "!resume" is typed
let lastAct = '', repeat = 0, finalTimer = null, roundNow = 0, roundTotal = 0, noRealmStreak = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = ([a, b]) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const log = (...a) => console.log(new Date().toLocaleTimeString('en-US').replace(/\u202f/g, ' '), ...a);

const isPlaceholder = (v) => !v || /^(YOUR_TOKEN|CHANNEL_ID)$/.test(v);
if (isPlaceholder(CONFIG.token) || isPlaceholder(CONFIG.channelId)) {
  console.log('config.js still has placeholder token/channelId. Edit the config.js in THIS folder.');
  process.exit(1);
}

// Startup banner / loader (banner.js is optional)
let ui = null;
try { ui = require('./banner'); } catch { /* run without banner */ }
const VERSION = '1.2.0';
if (ui) {
  ui.showBanner({
    title: 'DOOM',
    subtitle: 'Infinite Ascension · Realms',
    version: VERSION,
    boxes: [
      [`Bot: ${CONFIG.botId}`, `Channel: ${CONFIG.channelId}`],
      [`${CONFIG.lobbyType} · area ${CONFIG.area} · loop ${CONFIG.loop ? 'on' : 'off'}`],
      ['-Received 1 tokens.'],
    ],
  });
} else {
  log('Starting...');
}
const loader = ui ? ui.spinner('Logging in...') : { stop() {} };
process.on('exit', (c) => log('Process exited, code', c));

// ---------- parsing ----------
function flatten(components, out = { buttons: [], selects: [], texts: [] }) {
  for (const c of components || []) {
    if (c.type === 2) out.buttons.push(c);
    else if (c.type === 3) out.selects.push(c);
    else if (c.type === 10 && c.content) out.texts.push(c.content);
    if (c.components) flatten(c.components, out); // action rows, containers, sections
    if (c.accessory) flatten([c.accessory], out);
  }
  return out;
}
// Sections (type 9): text on the left + a button accessory on the right
function sections(components, out = []) {
  for (const c of components || []) {
    if (c.type === 9 && c.accessory?.type === 2) {
      const text = (c.components || []).filter((x) => x.type === 10).map((x) => x.content).join(' ');
      out.push({ text, btn: c.accessory });
    } else if (c.components) sections(c.components, out);
  }
  return out;
}
const embedText = (e) => [
  e.title, e.description,
  ...(e.fields || []).flatMap((f) => [f.name, f.value]),
  e.footer?.text,
];

// ---------- raw interaction ----------
async function interact(d, data) {
  const shard = client.ws?.shards?.first?.();
  await client.api.interactions.post({
    data: {
      type: 3,
      nonce: String((BigInt(Date.now()) - 1420070400000n) << 22n),
      guild_id: d.guild_id || client.channels.cache.get(d.channel_id)?.guildId,
      channel_id: d.channel_id,
      message_id: d.id,
      message_flags: d.flags || 0,
      application_id: CONFIG.botId,
      session_id: shard?.sessionId || client.sessionId,
      data,
    },
  });
}

async function click(d, b) {
  await sleep(rand(CONFIG.delayMs));
  try {
    await interact(d, { component_type: 2, custom_id: b.custom_id });
    log('Clicked:', (b.label || b.custom_id).trim());
    return true;
  } catch (e) {
    log('Click failed:', e.message);
    lastSig = ''; // allow retry on next update
    return false;
  }
}

async function choose(d, select, label) {
  const opt = (select.options || []).find((o) =>
    o.label.toLowerCase().includes(label.toLowerCase()));
  if (!opt) return log('Difficulty not found:', label);
  await sleep(rand(CONFIG.delayMs));
  try {
    await interact(d, { component_type: 3, custom_id: select.custom_id, values: [opt.value] });
    log('Selected difficulty:', opt.label);
  } catch (e) {
    log('Select failed:', e.message);
  }
}

// ---------- run control ----------
// Bot messages seen recently (raw). The bot can answer before send() has returned,
// so we keep them and replay the ones that turn out to be replies to our command.
const recent = [];
const remember = (d) => { recent.push(d); if (recent.length > 40) recent.shift(); };
const replay = (id, fn) => {
  for (const m of recent) {
    if (m.message_reference?.message_id === id) fn(m).catch((e) => log('Replay error:', e.message));
  }
};
// If the gateway never delivered the reply at all, fetch it over REST
async function recover(id, channelId, fn, stillWaiting) {
  if (!stillWaiting()) return;
  try {
    const msgs = await client.api.channels(channelId).messages.get({ query: { limit: 15 } });
    for (const m of [...msgs].reverse()) {
      if (m.author?.id === CONFIG.botId && m.message_reference?.message_id === id) {
        log('Reply was missed by the gateway, fetched it instead');
        await fn(m);
      }
    }
  } catch (e) { log('Recover failed:', e.message); }
}

async function sendCommand(text) {
  const ch = await client.channels.fetch(CONFIG.channelId);
  const sent = await ch.send(text);
  cmdId = sent.id; activeId = null; lastSig = ''; lastActivity = Date.now();
  lastAct = ''; repeat = 0;
  log('Sent:', text);
  const id = cmdId;
  replay(id, handle);
  setTimeout(() => recover(id, CONFIG.channelId, handle,
    () => cmdId === id && activeId === null && state !== 'idle'), CONFIG.recoverMs || 8000);
}

// "i rr" re-attaches to an active realm (up to 3 times per run)
async function reconnect(why) {
  flags.rr = (flags.rr || 0) + 1;
  flags.area = false; // the area screen may come back after reconnecting
  if (flags.rr > 3) return false;
  log(`${why} -> ${RR_CMD}`);
  try {
    await sendCommand(RR_CMD);
    // If the bot has nothing to resume, it won't show a Reconnect button / round -> start a fresh run
    flags.rrPending = true; flags.rrCmdId = cmdId;
    const id = cmdId;
    setTimeout(() => {
      if (flags.rrPending && flags.rrCmdId === id && state !== 'idle') {
        restartRun(`No reply to ${RR_CMD}`, 1000);
      }
    }, CONFIG.rrWaitMs || 10_000);
    return true;
  } catch (e) { log('Reconnect command failed:', e.message); return false; }
}

// Nothing to resume: go back to a fresh "i realms" (ignores CONFIG.loop)
function restartRun(reason, waitMs = 2000) {
  clearTimeout(finalTimer);
  if (++noRealmStreak >= 3) {
    noRealmStreak = 0;
    return finish(`${reason} (3 times in a row, backing off)`, CONFIG.stuckWaitMs || 5 * 60_000);
  }
  state = 'idle'; activeId = null;
  log(`${reason} -> new "${CONFIG.command}"`);
  if (!halted) setTimeout(startRun, waitMs + rand(CONFIG.delayMs));
}

async function startRun() {
  if (halted || srStopped) return;
  if (state !== 'idle') return; // a run is already going (e.g. stale timer after !resume)
  if (!haveLock) {
    if (tryLock()) haveLock = true;
    else {
      if (!loggedWait) { loggedWait = true; log('Another account is in a realm, waiting for it to finish...'); }
      if (waitingLock) return;
      waitingLock = true;
      return void setTimeout(() => { waitingLock = false; startRun(); }, 5000 + rand([0, 3000]));
    }
    loggedWait = false;
  }
  state = 'menu'; flags = {}; lastSig = ''; activeId = null; lastActivity = Date.now();
  lastAct = ''; repeat = 0; roundNow = roundTotal = 0; clearTimeout(finalTimer);
  try {
    await sendCommand(CONFIG.command);
  } catch (e) {
    log('Could not send command:', e.message);
    finish('send failed', 30_000);
  }
}

function finish(reason, waitMs = CONFIG.cooldownAfterRunMs) {
  state = 'idle'; activeId = null; clearTimeout(finalTimer);
  releaseLock(); // let the other account go next
  log('Run ended:', reason);
  if (CONFIG.loop && !halted) {
    const w = waitMs + rand(CONFIG.delayMs);
    log(`Next run in ${Math.round(w / 1000)}s`);
    setTimeout(startRun, w);
  }
}

// ---------- main logic ----------
// Menu actions (create / start / area): same action 3x in a row = stuck.
async function menuAct(d, b, usable) {
  const key = (b.label || '').trim();
  repeat = key === lastAct ? repeat + 1 : 0;
  lastAct = key;
  if (repeat >= 2) {
    repeat = 0; lastAct = '';
    if (!/claim/i.test(key) && await reconnect(`Stuck on "${key}"`)) return true;
    return finish(`stuck on "${key}"`, CONFIG.stuckWaitMs || 5 * 60_000);
  }
  return click(d, b);
}

async function decide(d) {
  const { buttons, selects, texts } = flatten(d.components);
  const text = [d.content, ...(d.embeds || []).flatMap(embedText), ...texts]
    .filter(Boolean).join('\n');
  const usable = buttons.filter((b) => b.custom_id && !b.disabled);

  const sig = d.id + '|' + text.slice(0, 500) + '|' + usable.map((b) => b.custom_id).join(',');
  if (sig === lastSig) return;
  lastSig = sig; lastActivity = Date.now(); lastMsg = d; touchLock();
  clearTimeout(finalTimer); // any new activity cancels a pending "run complete"

  if (CONFIG.pauseOn.test(text)) {
    halted = true; state = 'idle'; releaseLock();
    return log('!! Verification detected. Halted. Solve it manually, then restart.');
  }
  const em = text.match(ENERGY);
  if (em) { // show which bot message caused it, so a false alarm is easy to spot
    const snip = text.slice(Math.max(0, em.index - 40), em.index + 90).replace(/\s+/g, ' ').trim();
    return finish(`out of Spirit Energy -> "${snip}"`, CONFIG.energyWaitMs);
  }

  const round = text.match(/Round\s+(\d+)\s*\/\s*(\d+)/i);
  if (round) {
    state = 'running';
    roundNow = +round[1]; roundTotal = +round[2]; noRealmStreak = 0;
    log(`Round ${roundNow}/${roundTotal}`);
  }

  const find = (re) => usable.find((b) => re.test(b.label || ''));
  let b;

  // 0. End of run: claim the orb, then done
  if (flags.rrPending) {
    if (round || find(RECONNECT_BTN)) flags.rrPending = false; // there is a realm to resume
    else if (d.message_reference?.message_id === flags.rrCmdId || ((d.flags || 0) & 64)) {
      return restartRun('Nothing to resume', 2000);
    }
  }
  if (flags.rr && NO_REALM.test(text)) return restartRun('No active realm', 2000);
  if (CLAIMED.test(text)) { noRealmStreak = 0; return finish('orb claimed, run complete'); }
  if ((b = find(CLAIM))) { state = 'running'; return menuAct(d, b, usable); }
  if ((b = find(RECONNECT_BTN))) { state = 'running'; return menuAct(d, b, usable); }

  // 1. Start Exploring (after area picked)
  if ((b = find(/start exploring/i))) { state = 'running'; return menuAct(d, b, usable); }

  // 2. Lobby -> Start
  if (/lobby\s*#\d+/i.test(text) && (b = find(/^start$/i))) return menuAct(d, b, usable);

  // 3. Area selection (once per run)
  // Old layout: the button label is the area name. New layout: every button says "Select"
  // and the area name is in the text of the section next to it.
  let areas = usable.filter((x) => AREAS.some((a) => (x.label || '').includes(a)))
    .map((x) => ({ btn: x, name: x.label }));
  if (!areas.length) {
    areas = sections(d.components)
      .filter((s) => s.btn.custom_id && !s.btn.disabled && AREAS.some((a) => s.text.includes(a)))
      .map((s) => ({ btn: s.btn, name: s.text }));
  }
  if (areas.length) {
    // already picked: wait for the next screen, but re-pick if it is still showing after 25s
    if (flags.area && Date.now() - (flags.areaAt || 0) < 25_000) return;
    const chosen = CONFIG.area === 'random'
      ? pick(areas)
      : areas.find((x) => x.name.includes(CONFIG.area)) || pick(areas);
    b = chosen.btn;
    flags.area = true; flags.areaAt = Date.now();
    if (!(await menuAct(d, b, usable))) flags.area = false;
    return;
  }

  // 4. Realms menu -> (difficulty) -> create lobby
  if ((b = find(new RegExp(CONFIG.lobbyType, 'i')))) {
    // Domain tab (Immortal Inheritance / Ancient Legacy / Ancient Domain), once per run
    if (CONFIG.domain && !flags.domain) {
      const want = CONFIG.domain.toLowerCase();
      const dom = buttons.find((x) => x.custom_id && !x.disabled &&
        (x.label || '').toLowerCase().includes(want));
      flags.domain = true;
      if (!dom) log('Domain button not found:', CONFIG.domain);
      else if (dom.style !== 1) { // style 1 (blurple) = already selected
        if (!(await click(d, dom))) { flags.domain = false; return; }
        // normally the menu updates and we continue; if nothing arrives, carry on anyway
        setTimeout(() => {
          if (state === 'menu' && lastMsg && Date.now() - lastActivity >= 5500) {
            lastSig = '';
            handle(lastMsg).catch(() => {});
          }
        }, 6000);
        return;
      }
    }
    if (CONFIG.difficulty && !flags.diff && selects[0]) {
      flags.diff = true;
      await choose(d, selects[0], CONFIG.difficulty);
    }
    return menuAct(d, b, usable);
  }

  // 5. In a run: pick a random choice every round
  if (state === 'running') {
    // Guardian at the end: leave (default) or fight, set by CONFIG.guardian = 'leave' | 'fight'
    if (find(/fight guardian/i) && !ACCEPT_FIGHTS && CONFIG.guardian !== 'fight') {
      const leave = find(/^leave realm$/i);
      if (leave) { flags.leaving = true; lastAct = ''; repeat = 0; return click(d, leave); }
    }
    // If the bot asks to confirm leaving, confirm
    if (flags.leaving) {
      const yes = find(/^(confirm|yes|sure|leave)/i);
      if (yes) return click(d, yes);
    }
    const opts = usable.filter((x) =>
      !IGNORE.test((x.label || '').trim()) &&
      !IGNORE_X.test((x.label || '').trim()) &&
      !CONFIG.avoidChoices.includes((x.label || '').trim()));
    // Combat: Nascent Soul Barrier first, then other skills, then plain attack once skills are on cooldown
    const barrier = opts.find((x) => BARRIER.test(x.label || '') && !ON_CD.test(x.label || ''));
    if (barrier) { lastAct = ''; repeat = 0; return click(d, barrier); }
    const attack = opts.find((x) => ATTACK_BTN.test((x.label || '').trim()));
    if (attack) {
      const skills = opts.filter((x) => x !== attack && !ON_CD.test(x.label || '') &&
        !/^(flee|run|retreat|item|potion)/i.test((x.label || '').trim()));
      lastAct = ''; repeat = 0;
      return click(d, skills.length ? skills[0] : attack);
    }
    if (opts.length) {
      lastAct = ''; repeat = 0;
      const fights = ACCEPT_FIGHTS ? opts.filter((x) => FIGHT_BTN.test((x.label || '').trim())) : [];
      return click(d, fights.length ? pick(fights) : pick(opts));
    }
    // No buttons: between steps, or finished. Only end if nothing new arrives.
    const atEnd = roundTotal && roundNow >= roundTotal;
    if (atEnd || DONE.test(text)) {
      finalTimer = setTimeout(() => {
        if (state === 'running') finish('run complete');
      }, CONFIG.endWaitMs || 20_000);
      return;
    }
  }

  // Nothing matched: show what the bot sent so it is easy to see why
  log('No action for this screen.',
    'Buttons:', usable.map((x) => (x.label || x.custom_id).trim()).join(' | ') || 'none',
    '| Text:', text.replace(/\s+/g, ' ').slice(0, 140));
}

async function handle(d) {
  if (srStopped || state === 'idle' || d.channel_id !== CONFIG.channelId) return;
  if (d.author?.id !== CONFIG.botId) return;

  const ref = d.message_reference?.message_id;
  const mine = (d.interaction?.user?.id || d.interaction_metadata?.user?.id) === client.user.id;
  const ephemeral = ((d.flags || 0) & 64) === 64; // "only you can see this" (claim screen etc.)
  if (d.id !== activeId && ref !== cmdId && ref !== activeId && !mine && !ephemeral) return;
  if (!ephemeral) activeId = d.id;

  if (busy) { pending = d; return; } // keep only the newest update
  busy = true;
  try {
    let cur = d;
    while (cur) {
      pending = null;
      await decide(cur);
      cur = pending;
    }
  } finally { busy = false; }
}

const textOf = (d) => {
  const { texts } = flatten(d.components);
  return [d.content, ...(d.embeds || []).flatMap(embedText), ...texts].filter(Boolean).join('\n');
};

// ---------- events ----------
// ---------- chat commands (typed by this account in its own channel) ----------
// User accounts can't send real embeds, so a markdown quote block imitates one
const quote = (lines) => lines.map((l) => `> ${l}`).join('\n');
const dot = (ms) => (ms < 150 ? '\u{1F7E2}' : ms < 400 ? '\u{1F7E1}' : '\u{1F534}');
function uptime() {
  const s = Math.floor(process.uptime());
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
}
async function card(d, lines) {
  try {
    const ch = await client.channels.fetch(d.channel_id);
    return await ch.send(quote(lines));
  } catch (e) { log('Reply failed:', e.message); }
}
async function ping(d) {
  const t = Date.now();
  const msg = await card(d, ['## \u{1F3D3} Pong!', 'Measuring...']);
  if (!msg) return;
  const rest = Date.now() - t, ws = Math.max(0, Math.round(client.ws.ping));
  const mb = (process.memoryUsage().rss / 1048576).toFixed(1);
  await msg.edit(quote([
    '## \u{1F3D3} Pong!',
    '\u23F1\uFE0F **Bot Latency**', `${dot(rest)} ${rest}ms`,
    '\u{1F310} **WebSocket**', `${dot(ws)} ${ws}ms`,
    '\u23F3 **Uptime**', `**${uptime()}**`,
    '\u{1F9E0} **Memory**', `**${mb} MB**`,
    '\u2694\uFE0F **Realms**', `**${srStopped ? 'Stopped' : 'Running'}**`,
    '-# Bot Latency = REST round-trip',
  ])).catch((e) => log('Edit failed:', e.message));
}

// !debug: re-attach to an old stuck realm with "i rr" and carry on
async function unstick(d) {
  if (halted) return card(d, ['## \u26A0\uFE0F Verification Halt', 'Solve it manually, then redeploy.']);
  if (!haveLock && !tryLock()) return card(d, ['## \u23F3 Please Wait', 'The other account is in a realm. Try again after it finishes.']);
  haveLock = true; touchLock();
  clearTimeout(finalTimer);
  srStopped = false; state = 'running'; activeId = null; lastSig = ''; pending = null;
  flags = {}; lastAct = ''; repeat = 0; noRealmStreak = 0; lastActivity = Date.now();
  log('Command: debug, continuing old run');
  await card(d, ['## \u{1F527} Debug', `Sending \`${RR_CMD}\` to continue the old run...`]);
  if (!(await reconnect('Debug'))) finish('debug reconnect failed', 30_000);
}

// !diff / !domain: pick by number or name; used from the next run
const CHOICES = {
  difficulty: ['Heavenly', 'Primordial', 'Grandmist', 'Infinite Sovereign', 'Boundless', 'Nihility', 'Eternal Paradox'],
  domain: ['Immortal Inheritance', 'Ancient Legacy', 'Ancient Domain', 'Forbidden Sanctum'],
};
const SAVED = path.join(__dirname, `.settings-${CONFIG.channelId}.json`);
try { Object.assign(CONFIG, JSON.parse(fs.readFileSync(SAVED, 'utf8'))); } catch {}

function setting(d, key, value) {
  const list = CHOICES[key], cmd = key === 'domain' ? '!domain' : '!diff';
  const title = key === 'domain' ? 'Domain' : 'Difficulty';
  if (!value) {
    return card(d, [`## \u2699\uFE0F ${title}`,
      ...list.map((x, i) => `**${i + 1}.** ${x}${x === CONFIG[key] ? ' \u2705' : ''}`),
      `-# Type ${cmd} <number> to select`]);
  }
  const picked = /^\d+$/.test(value) ? list[Number(value) - 1] : list.find((x) => x.toLowerCase() === value);
  if (!picked) return card(d, ['## \u274C Not Found', `-# Type ${cmd} to see the list`]);
  CONFIG[key] = picked;
  try {
    fs.writeFileSync(SAVED, JSON.stringify({ difficulty: CONFIG.difficulty, domain: CONFIG.domain }));
  } catch (e) { log('Could not save setting:', e.message); }
  log(`Command: ${key} set to ${picked}`);
  return card(d, [`## \u2705 ${title} Set`, `**${picked}**`, '-# Applies from the next run']);
}

function command(d) {
  if (d.author?.id !== client.user.id) return false;
  if (d.channel_id !== CONFIG.channelId) return false;
  const set = (d.content || '').trim().toLowerCase().match(/^[!=]\s*(diff|difficulty|domain)(?:\s+(.+))?$/);
  if (set) { setting(d, set[1] === 'domain' ? 'domain' : 'difficulty', set[2]); return true; }
  const m = (d.content || '').trim().toLowerCase().match(/^[!=]\s*(ping|debug|stop sr|resume(?: sr)?)$/);
  if (!m) return false;
  if (m[1] === 'ping') { ping(d); return true; }
  if (m[1] === 'debug') { unstick(d).catch((e) => log('Debug failed:', e.message)); return true; }
  if (m[1] === 'stop sr') {
    srStopped = true;
    clearTimeout(finalTimer);
    state = 'idle'; activeId = null; releaseLock();
    log('Command: realms STOPPED (type !resume to start again)');
    card(d, ['## \u{1F6D1} Realms Stopped', `\u23F3 **Uptime** ${uptime()}`, '-# Type !resume to start again']);
    return true;
  }
  const was = srStopped;
  srStopped = false;
  log(was ? 'Command: realms RESUMED' : 'Command: realms already running');
  card(d, [was ? '## \u25B6\uFE0F Realms Resumed' : '## \u2705 Already Running', `\u23F3 **Uptime** ${uptime()}`, '-# Type !stop sr to stop']);
  if (was) startRun();
  return true;
}

client.on('raw', (p) => {
  if (p.t === 'MESSAGE_CREATE' && command(p.d)) return;
  if (p.t === 'MESSAGE_CREATE' || p.t === 'MESSAGE_UPDATE') {
    const d = p.d;
    if (CONFIG.debug && d.channel_id === CONFIG.channelId && d.author?.id === CONFIG.botId) {
      log('[debug] bot msg', p.t === 'MESSAGE_UPDATE' ? 'UPDATE' : 'NEW', d.id,
        'ref:', d.message_reference?.message_id || '-', 'flags:', d.flags || 0,
        'buttons:', flatten(d.components).buttons.map((x) => (x.label || x.custom_id)).join(' | ') || 'none',
        '| text:', textOf(d).replace(/\s+/g, ' ').slice(0, 100));
    }
    if (d.channel_id === CONFIG.channelId && d.author?.id === CONFIG.botId) remember(d);
    handle(d).catch((e) => log('Handler error:', e.message));
  }
});

client.once('ready', () => {
  loader.stop();
  if (ui) ui.box([`-Logged in as ${client.user.tag}`]);
  else log(`Logged in as ${client.user.tag}`);
  log('Realms are off. Type !resume to start.');
  startRun();
  setInterval(async () => {
    if (state === 'idle' || Date.now() - lastActivity < CONFIG.idleResetMs) return;
    if (await reconnect('No bot activity')) return;
    finish('idle timeout');
  }, 15_000);
});

process.on('unhandledRejection', (e) => log('Unhandled:', e?.message || e));
process.on('uncaughtException', (e) => log('Uncaught:', e?.message || e));
client.on('error', (e) => log('Client error:', e.message));
client.login(CONFIG.token).catch((e) => { loader.stop(); log('Login failed:', e.message); });
