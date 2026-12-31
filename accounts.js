// Tokens come from Railway Variables. Never put them in this file.
const env = process.env;
module.exports = [
  { name: 'aryan', difficulty: 'Boundless', domain: 'Forbidden Sanctum', token: env.TOKEN_1, channelId: env.CHANNEL_ID_1 || '1538253145233428593' },
  { name: 'kayden', difficulty: 'Boundless', domain: 'Forbidden Sanctum', token: env.TOKEN_2, channelId: env.CHANNEL_ID_2 || '1555264650701177097' },
].map((a) => ({ ...a, enabled: !!a.token }));
