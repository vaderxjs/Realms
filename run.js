// Pretty launcher: animated loader, then clean coloured logs.
// Reads the account list from accounts.js (or multi.js on older setups).
// Run:  node run.js
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// ---------- read your existing multi.js ----------
let ACCOUNTS, SCRIPT = 'kayden-realms-v2.js';
const accFile = path.join(__dirname, 'accounts.js');
if (fs.existsSync(accFile)) {
  ACCOUNTS = require(accFile);
} else { // older setups: read the list from multi.js
  const src = fs.readFileSync(path.join(__dirname, 'multi.js'), 'utf8');
  const accMatch = src.match(/const ACCOUNTS = (\[[\s\S]*?\n\]);/);
  const scrMatch = src.match(/const SCRIPT = '([^']+)'/);
  if (!accMatch || !scrMatch) { console.log('No accounts.js found. Run setup.sh first.'); process.exit(1); }
  ACCOUNTS = eval(accMatch[1]); SCRIPT = scrMatch[1];
}
// An account is optional: set  enabled: false  in accounts.js to skip it. An account whose login
// fails (bad/expired token) is skipped too, and the others keep running.
ACCOUNTS = ACCOUNTS.filter((a) => a.enabled !== false);
if (!ACCOUNTS.length) { console.log('No tokens found. Set TOKEN_1 (and TOKEN_2) in Railway Variables.'); process.exit(1); }
const STAGGER_MS = 4000;

// ---------- tiny ANSI helpers ----------
const c = (n) => (s) => `\x1b[38;5;${n}m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const purple = c(135), blue = c(39), green = c(84), red = c(203), yellow = c(221), grey = c(245);
const PALETTE = [c(51), c(213), c(220), c(120)];     // one colour per account
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[│┌┐└┘─╭╮╰╯═║╔╗╚╝]/g, '').trim();
const TTY = process.stdout.isTTY;
const W = Math.max(30, Math.min((process.stdout.columns || 40) - 2, 36)); // fits a phone screen

// ---------- banner ----------
const art = [
  '█▀▄ █▀█ █▀█ █▀▄▀█',
  '█▄▀ █▄█ █▄█ █ ▀ █',
];
function banner() {
  if (TTY) process.stdout.write('\x1b[2J\x1b[H');
  const line = '─'.repeat(W);
  console.log(purple('┌' + line + '┐'));
  for (const a of art) console.log(purple('│') + ' '.repeat(Math.floor((W - a.length) / 2)) + bold(purple(a)) + ' '.repeat(W - a.length - Math.floor((W - a.length) / 2)) + purple('│'));
  const sub = 'Infinite Ascension · Realms';
  console.log(purple('│') + ' '.repeat(Math.floor((W - sub.length) / 2)) + grey(sub) + ' '.repeat(W - sub.length - Math.floor((W - sub.length) / 2)) + purple('│'));
  console.log(purple('└' + line + '┘'));
  console.log(blue('  version 1.2.0') + dim(`  ·  ${ACCOUNTS.length} account${ACCOUNTS.length > 1 ? 's' : ''}`));
  console.log('');
}

// ---------- loader (phase 1) ----------
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const STAGES = { wait: 0, start: 1, login: 2, ready: 3 };
const bar = (n, total = 3, w = 8) => {
  const f = Math.round((n / total) * w);
  return purple('█'.repeat(f)) + dim('░'.repeat(w - f));
};
const state = ACCOUNTS.map((a, i) => ({ a, i, stage: STAGES.wait, color: PALETTE[i % PALETTE.length] }));
let frame = 0, loading = TTY, drawn = 0;

function row(s) {
  const name = s.color(s.a.name.slice(0, 7).padEnd(7));
  if (s.dead) return `  ${red('✘')} ${name} ${dim('░'.repeat(8))} ${red('skipped')}`;
  const label = ['waiting', 'starting', 'logging in', 'ready'][s.stage];
  const icon = s.stage === STAGES.ready ? green('✔') : purple(FRAMES[frame % FRAMES.length]);
  return `  ${icon} ${name} ${bar(s.stage)} ${s.stage === STAGES.ready ? green(label) : grey(label)}`;
}
function draw() {
  if (!loading) return;
  if (drawn) process.stdout.write(`\x1b[${drawn}A`);
  for (const s of state) process.stdout.write('\x1b[2K' + row(s) + '\n');
  drawn = state.length;
  frame++;
}
const deadNotes = [];
function maybeFinishLoader() {
  if (loading && state.every((x) => x.dead || x.stage === STAGES.ready)) {
    draw(); finishLoader();
    for (const x of state) for (const p of x.pending || []) print(x, p);
    state.forEach((x) => (x.pending = []));
    for (const n of deadNotes.splice(0)) console.log(`${dim('··········')} ${n}`);
  }
}
function finishLoader() {
  if (!loading) return;
  loading = false;
  if (drawn) process.stdout.write(`\x1b[${drawn}A`);
  for (const s of state) process.stdout.write('\x1b[2K' + row(s) + '\n');
  console.log('\n' + dim('  live log · !stop sr / !resume') + '\n');
}
setInterval(draw, 90);

// ---------- log line styling (phase 2) ----------
function style(text) {
  if (/fail|error|halt|verif|captcha|denied|invalid/i.test(text)) return red(text);
  if (/Run ended|orb claimed|complete/i.test(text)) return green(text);
  if (/Selected difficulty|Sent:|Command:/i.test(text)) return yellow(text);
  if (/Clicked/i.test(text)) return grey(text);
  return text;
}
function print(s, text) {
  const time = text.match(/^(\d{1,2}:\d{2}:\d{2} [AP]M)\s*(.*)$/);
  const tag = s.color(s.a.name.slice(0, 7).padEnd(7));
  console.log(time ? `${dim(time[1])} ${tag} ${style(time[2])}` : `${dim('··········')} ${tag} ${style(text)}`);
}

// ---------- run accounts ----------
function launch(s) {
  const a = s.a;
  s.stage = STAGES.start;
  const child = spawn('node', [SCRIPT], {
    env: {
      ...process.env,
      TOKEN: a.token,
      CHANNEL_ID: a.channelId,
      ...(a.difficulty ? { DIFFICULTY: a.difficulty } : {}),
      ...(a.domain ? { DOMAIN: a.domain } : {}),
      ...(a.botId ? { BOT_ID: a.botId } : {}),
    },
  });
  const pipe = (stream, isErr) => {
    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const raw of lines) {
        const t = strip(raw);
        if (!t) continue;
        if (/Logged in as/i.test(t)) { s.stage = STAGES.login; continue; }
        if (/Login failed/i.test(t)) { s.dead = true; s.why = t.replace(/^\d{1,2}:\d{2}:\d{2} [AP]M\s*/, ''); continue; }
        if (/^\d{1,2}:\d{2}:\d{2} [AP]M/.test(t)) {
          if (s.stage < STAGES.ready) { s.stage = STAGES.ready; if (state.every((x) => x.stage === STAGES.ready || !x.started)) draw(); }
          if (!loading) print(s, t);
          else s.pending = (s.pending || []).concat(t);
        }
        else if (isErr) console.log(`${a.name} ${t}`);
        maybeFinishLoader();
      }
    });
  };
  pipe(child.stdout); pipe(child.stderr, true);
  child.on('close', (code) => {
    if (s.dead) { // login failed: do not restart this account, the others carry on
      const msg = `${s.color(a.name.slice(0, 7).padEnd(7))} ${red(`skipped: ${(s.why || 'login failed').replace(/\.$/, '')} - fix the token in Railway Variables and redeploy.`)}`;
      if (loading) s.pending = (s.pending || []).concat([]); // shown after the loader
      deadNotes.push(msg);
      if (!loading) console.log(`${dim('··········')} ${msg}`);
      maybeFinishLoader();
      return;
    }
    s.stage = STAGES.start;
    if (!loading) console.log(`${dim('··········')} ${s.color(a.name.slice(0, 7).padEnd(7))} ${red(`exited (${code}), restarting in 15s`)}`);
    setTimeout(() => launch(s), 15000);
  });
}

banner();
state.forEach((s, i) => { s.started = false; setTimeout(() => { s.started = true; launch(s); }, i * STAGGER_MS); });
if (!TTY) loading = false;
// safety: leave loader after 40s even if an account is slow
setTimeout(() => {
  if (loading) {
    finishLoader();
    for (const x of state) for (const p of x.pending || []) print(x, p);
    state.forEach((x) => (x.pending = []));
  }
}, 40000);
process.on('SIGINT', () => { console.log('\n' + dim('  stopped.')); process.exit(0); });
