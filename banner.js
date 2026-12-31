// banner.js - startup banner + loader for Termux (pure ANSI, no dependencies)
// Used by infinite-ascension-realms.js. Keep it in the same folder.

const RESET = '\x1b[0m';
const fg = (n) => `\x1b[38;5;${n}m`;
const tty = !!process.stdout.isTTY;

const BORDER = 93;   // purple border
const TEXT = 135;    // soft purple text
const VERSION = 33;  // blue version line
const GRADIENT = [92, 98, 134, 135, 171, 177]; // row colours for the big logo

// ---------- fonts ----------
const BIG = { // "ANSI Shadow", needs ~55+ columns
  K: ['██╗  ██╗', '██║ ██╔╝', '█████╔╝ ', '██╔═██╗ ', '██║  ██╗', '╚═╝  ╚═╝'],
  A: [' █████╗ ', '██╔══██╗', '███████║', '██╔══██║', '██║  ██║', '╚═╝  ╚═╝'],
  Y: ['██╗   ██╗', '╚██╗ ██╔╝', ' ╚████╔╝ ', '  ╚██╔╝  ', '   ██║   ', '   ╚═╝   '],
  D: ['██████╗ ', '██╔══██╗', '██║  ██║', '██║  ██║', '██████╔╝', '╚═════╝ '],
  E: ['███████╗', '██╔════╝', '█████╗  ', '██╔══╝  ', '███████╗', '╚══════╝'],
  N: ['███╗   ██╗', '████╗  ██║', '██╔██╗ ██║', '██║╚██╗██║', '██║ ╚████║', '╚═╝  ╚═══╝'],
  O: [' ██████╗ ', '██╔═══██╗', '██║   ██║', '██║   ██║', '╚██████╔╝', ' ╚═════╝ '],
  M: ['███╗   ███╗', '████╗ ████║', '██╔████╔██║', '██║╚██╔╝██║', '██║ ╚═╝ ██║', '╚═╝     ╚═╝'],
};
const SMALL = { // "Calvin S", fits narrow phone screens
  K: ['╦╔═', '╠╩╗', '╩ ╩'],
  A: ['╔═╗', '╠═╣', '╩ ╩'],
  Y: ['╦ ╦', '╚╦╝', ' ╩ '],
  D: ['╔╦╗', ' ║║', '═╩╝'],
  E: ['╔═╗', '║╣ ', '╚═╝'],
  N: ['╔╗╔', '║║║', '╝╚╝'],
  O: ['╔═╗', '║ ║', '╚═╝'],
  M: ['╔╦╗', '║║║', '╩ ╩'],
};

function render(font, word, gap) {
  const rows = font[word[0]].length;
  return Array.from({ length: rows }, (_, i) =>
    [...word].map((ch) => {
      const w = Math.max(...font[ch].map((r) => [...r].length));
      return font[ch][i].padEnd(w, ' ');
    }).join(gap));
}

// ---------- layout helpers ----------
const termCols = () => process.stdout.columns || 49;
const boxWidth = (c) => Math.max(30, Math.min(c, 62));

function center(text, w) {
  const chars = [...text];
  if (chars.length >= w) return chars.slice(0, w).join('');
  const left = Math.floor((w - chars.length) / 2);
  return ' '.repeat(left) + text + ' '.repeat(w - chars.length - left);
}

function box(lines, { cols, lineColors } = {}) {
  const w = boxWidth(cols || termCols());
  const inner = w - 2;
  const side = fg(BORDER) + '│' + RESET;
  console.log(fg(BORDER) + '┌' + '─'.repeat(inner) + '┐' + RESET);
  lines.forEach((line, i) => {
    const colour = fg(lineColors ? lineColors[i % lineColors.length] : TEXT);
    console.log(side + colour + center(line, inner) + RESET + side);
  });
  console.log(fg(BORDER) + '└' + '─'.repeat(inner) + '┘' + RESET);
}

// ---------- public ----------
function showBanner({ title = 'DOOM', subtitle, version, boxes = [], cols } = {}) {
  const c = cols || termCols();
  if (tty) process.stdout.write('\x1b[2J\x1b[3J\x1b[H'); // clear screen

  const big = c >= 58;
  const art = big ? render(BIG, title, '') : render(SMALL, title, ' ');
  const lines = ['', ...art, ...(subtitle ? ['', subtitle] : []), ''];
  const colours = [TEXT, ...(big ? GRADIENT : Array(art.length).fill(171)),
    ...(subtitle ? [TEXT, 245] : []), TEXT];
  box(lines, { cols: c, lineColors: colours });

  if (version) {
    console.log(fg(VERSION) + center(`version - ${version}`, boxWidth(c)) + RESET);
  }
  for (const b of boxes) box(Array.isArray(b) ? b : [b], { cols: c });
}

function spinner(text) {
  if (!tty) return { stop() {} };
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;
  const t = setInterval(() => {
    process.stdout.write(`\r${fg(135)}${frames[i++ % frames.length]} ${text}${RESET}`);
  }, 80);
  return {
    stop() { clearInterval(t); process.stdout.write('\r\x1b[2K'); },
  };
}

module.exports = { showBanner, box, spinner };
