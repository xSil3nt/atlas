import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const account = process.env.ATLAS_SANDBOX_ACCOUNT_ID;
const database = process.env.ATLAS_SANDBOX_D1_ID;
const subdomain = process.env.ATLAS_SANDBOX_SUBDOMAIN;
const discordClientId = process.env.ATLAS_SANDBOX_DISCORD_CLIENT_ID;
const liveCardEditor = process.env.ATLAS_SANDBOX_LIVE_CARD_EDITOR;
const githubAppId = process.env.ATLAS_SANDBOX_GITHUB_APP_ID;
const githubInstallationId = process.env.ATLAS_SANDBOX_GITHUB_INSTALLATION_ID;

if (!/^[a-f0-9]{32}$/.test(account ?? '')
  || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(database ?? '')
  || database === '00000000-0000-0000-0000-000000000000'
  || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain ?? '')) {
  throw Error('Set ATLAS_SANDBOX_ACCOUNT_ID, ATLAS_SANDBOX_D1_ID and ATLAS_SANDBOX_SUBDOMAIN.');
}
if (discordClientId && !/^\d{17,20}$/.test(discordClientId)) {
  throw Error('Use the numeric application ID from the sandbox Discord app.');
}

const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const destination = new URL('../.wrangler/atlas-sandbox.json', import.meta.url);
mkdirSync(new URL('.', destination), { recursive: true });
writeFileSync(destination, JSON.stringify({
  name: 'atlas-v2-sandbox',
  account_id: account,
  main: '../worker/index.js',
  compatibility_date: config.compatibility_date,
  workers_dev: true,
  preview_urls: false,
  assets: { ...config.assets, directory: '../dist' },
  vars: {
    APP_ORIGIN: `https://atlas-v2-sandbox.${subdomain}.workers.dev`,
    ATLAS_REHEARSAL: '1',
    ...(liveCardEditor === '1' ? { ATLAS_LIVE_CARD_EDITOR: '1' } : {}),
    ...(discordClientId ? { DISCORD_CLIENT_ID: discordClientId } : {}),
    ...(githubAppId ? { GITHUB_APP_ID: githubAppId } : {}),
    ...(githubInstallationId ? { GITHUB_INSTALLATION_ID: githubInstallationId } : {}),
  },
  d1_databases: [{
    binding: 'DB',
    database_name: 'atlas-sandbox',
    database_id: database,
    migrations_dir: '../migrations',
  }],
}, null, 2) + '\n');
console.log('Prepared .wrangler/atlas-sandbox.json.');
