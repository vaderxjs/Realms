// Settings for kayden-realms-v2.js  (single account)
// Token / channel can also come from env: TOKEN, CHANNEL_ID

module.exports = {
  token: process.env.TOKEN || 'PASTE_YOUR_TOKEN_HERE',
  channelId: process.env.CHANNEL_ID || 'PASTE_CHANNEL_ID_HERE',
  botId: '911525910547669002',
  command: 'i realms',

  lobbyType: 'Create Invite-only', // or 'Create Public'
  domain: process.env.DOMAIN || null, // null = leave as is, or 'Immortal Inheritance', 'Ancient Legacy', 'Ancient Domain'
  difficulty: process.env.DIFFICULTY || 'Boundless', // null = "All difficulties", or 'Heavenly', 'Primordial',
                                   // 'Grandmist', 'Infinite Sovereign', 'Boundless', 'Nihility'
  area: 'Northern Peak',           // 'random' or e.g. 'Northern Peak'
  avoidChoices: [],                // round buttons to never click, e.g. ['Challenge']
  acceptFights: true,              // prefer fight / challenge / accept / battle / duel / hunt buttons


  debug: false,                    // true = print every bot message (for troubleshooting)

  loop: true,                      // start a new run after one finishes
  delayMs: [1200, 3500],           // random delay before every click
  cooldownAfterRunMs: 60_000,      // wait between runs
  energyWaitMs: 30 * 60_000,       // wait if out of Spirit Energy
  idleResetMs: 120_000,            // no bot activity for this long -> try Resume, then reset

  // Text patterns (edit if the bot's wording differs)
  pauseOn: /captcha|verify|are you human/i,
  energy: /not enough (spirit )?energy|insufficient (spirit )?energy/i,
  done: /victory|defeated|cleared|completed|you (have )?(died|fallen)|domain (has )?(ended|concluded)|final rewards/i,
  ignore: /^(leave|refresh|resume\s*\/\s*reconnect)$/i, // buttons never clicked during rounds
  areas: [
    'Northern Peak', 'Eastern Forest', 'Southern Valley', 'Western Caves',
    'Central Ruins', 'Hidden Lake', 'Ancient Temple', 'Mystic Garden',
  ],
};
