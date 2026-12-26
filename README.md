# Lifestitchr Atlas

Card browser, deckbuilder, 3D pack opener, and tournament hub for Lifestitchr.

## Features (v2)

- **Deckbuilder**: Constructed, Limited, and Anarchy modes with organ filtering, card sorting (Resource, Name, Cost, Type, Rarity, Might, Vigor, and Owned Amount in Limited), sidebar decklist grouping (`Added`, `Type`, `Cost`, `Organ`), complete 40+20 starter decks, right-click card removal, `Ctrl+Z` / `Ctrl+Y` undo/redo, clear-deck confirmation, TTSim sheet export, and rich search syntax (`cost<=N`, `might>=N`, `vigor>=N`, `is:multi`, `is:peculiar`, `is:common`, `is:corpse`, `in:deck`, plus organ costs and boolean operators).
- **Opening Hand Tester**: Goldfish simulator and hypergeometric draw-odds table usable from the Deckbuilder, `My Decks`, and `/share` pages.
- **3D Pack Opener**: Interactive WebGL foil pack opener with pack progress (`Pack X of Y`), `Open remaining` / `Quick open`, and a Full Pool Summary with a `Build deck` action.
- **Cloud Decks & Share Links**: Discord OAuth accounts, offline-capable `My Decks` library with sync queue, conflict resolution, version history checkpoints, and `/share` links with OpenGraph/Twitter embed previews.
- **Tournaments**: Double-elimination brackets, custom and shuffled seeding, server-rolled Limited pools, match reporting and dispute resolution, and OpenGraph embed previews on `/events` routes.
- **Admin Tools**: GitHub-backed live Card Editor and account management.
- **PWA**: Installable Web App Manifest and offline shell caching for static assets and card catalog data.

## Local dev

Needs Node 22+.

```sh
npm ci
npm run dev
```

Fresh databases start at `migrations/0001_baseline.sql`. The production upgrade already preserved existing accounts, decks, history and tournament results. Use a fresh local D1 directory for a new checkout. Do not replay the baseline over a pre-baseline database.

Deck links resolve against the current verified catalog. Atlas retains one catalog, invalidates rendered share previews on revision changes and checks for card updates before sheet export.

For the local Cloudflare Worker and D1 database, copy `.dev.vars.example` to `.dev.vars`, apply migrations, and start the worker:

```sh
npm run db:local
npm run dev:worker
```

### Environment variables (`.dev.vars`)

- `APP_ORIGIN` — Base origin for the worker (for local dev: `http://127.0.0.1:8787`)
- `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` — Discord OAuth credentials
- `GITHUB_APP_ID`, `GITHUB_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_COMMIT_AUTHORS`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` — GitHub App credentials for live card editing
- `IMGBB_KEY` — Image host key for `/api/atlas-upload` (local download is used as fallback)
- `ATLAS_PAUSE_WRITES` — Set to `1` to pause write operations

## Scripts

- `npm test` — Run all unit and integration tests (`node --experimental-sqlite --test tests/*.test.js`)
- `npm run build` — Build the frontend bundle into `dist/`
- `npm run build:worker` — Build frontend and bundle the fallback card catalog
- `npm run db:remote` — Apply D1 migrations remotely to the configured `DB` binding
- `npm run deploy:check` — Build worker bundle and run `wrangler deploy --dry-run`
- `npm run deploy` — Build worker bundle and deploy to Cloudflare Workers (`wrangler.jsonc`)
- `npm run deploy:sandbox` — Build worker bundle and deploy to the sandbox worker (`.wrangler/atlas-sandbox.json`)
- `npm run sandbox:config` — Generate sandbox Wrangler config from `ATLAS_SANDBOX_*` env vars

## Cloudflare Deployment

`wrangler.jsonc` targets `https://atlas.shazin.dev`. `"keep_vars": true` preserves dashboard-managed variables and secrets across deployments.

1. Ensure Wrangler is authenticated (`npx wrangler login`) with zone, DNS/SSL, and Workers Routes scopes (`zone:read`, `workers_routes:write`, `ssl_certs:write`).
2. Apply remote D1 migrations to `atlas-prod`:
   ```sh
   npm run db:remote
   ```
3. Configure secrets and variables on `atlas-v2` (`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `GITHUB_APP_ID`, `GITHUB_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_COMMIT_AUTHORS`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `IMGBB_KEY`).
4. Build and deploy:
   ```sh
   npm run deploy
   ```
5. Bootstrap the initial Admin accounts after signing in with Discord:
   ```sh
   ATLAS_BOOTSTRAP_ALLOW_REMOTE=1 node scripts/bootstrap-admins.mjs --remote
   ```

Admin GitHub linking uses the existing GitHub App with its callback set to `/api/auth/github/callback`. Set `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` on the Worker; no user email or repository permissions are required. The bot identity can be overridden with `GITHUB_BOT_NAME` and `GITHUB_BOT_EMAIL`. Upload a logo in the GitHub App settings to update its bot avatar.
