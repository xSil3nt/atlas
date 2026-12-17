# Lifestitchr Atlas

Card browser, deckbuilder, 3D pack opener, and tournament hub for Lifestitchr.

## Features (v2)

- **Deckbuilder**: Constructed, Limited, and Anarchy modes with organ filtering, card sorting (Resource, Name, Cost, Type, Rarity, Might, Vigor, and Owned Amount in Limited), sidebar decklist grouping (`Added`, `Type`, `Cost`, `Organ`), complete 40+20 starter decks, right-click card removal, `Ctrl+Z` / `Ctrl+Y` undo/redo, clear-deck confirmation, TTSim sheet export, and rich search syntax (`cost<=N`, `might>=N`, `vigor>=N`, `is:multi`, `is:peculiar`, `is:common`, `is:corpse`, `in:deck`, plus organ costs and boolean operators).
- **Opening Hand Tester**: Goldfish simulator and hypergeometric draw-odds table usable from the Deckbuilder, `My Decks`, and `/share` pages.
- **3D Pack Opener**: Interactive WebGL foil pack opener with pack progress (`Pack X of Y`), `Open remaining` / `Quick open`, and a Full Pool Summary with a `Build deck` action.
- **Cloud Decks & Share Links**: Discord OAuth accounts, offline-capable `My Decks` library with sync queue, conflict resolution, version history checkpoints, and `/share` links with OpenGraph/Twitter embed previews.
- **Tournaments**: Double-elimination brackets, custom and shuffled seeding, server-rolled Limited pools, match reporting and dispute resolution, and OpenGraph embed previews on `/events` routes.
- **Admin Tools**: GitHub-backed live Card Editor with bulk artwork replacement and revision restore, plus account management.
- **PWA**: Installable Web App Manifest and offline shell caching for static assets and card catalog data.

## Local dev

Needs Node 22+.

```sh
npm ci
npm run dev
```

For the local Cloudflare Worker and D1 database, copy `.dev.vars.example` to `.dev.vars`, apply migrations, and start the worker:

```sh
npm run db:local
npm run dev:worker
```

### Environment variables (`.dev.vars`)

- `APP_ORIGIN` — Base origin for the worker (for local dev: `http://127.0.0.1:8787`)
- `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` — Discord OAuth credentials
- `GITHUB_APP_ID`, `GITHUB_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_COMMIT_AUTHORS` — GitHub App credentials for live card editing
- `FREEIMAGE_HOST_API_KEY` — Image host key for `/api/atlas-upload`
- `ATLAS_PAUSE_WRITES` — Set to `1` to pause write operations

## Scripts

- `npm test` — Run all unit and integration tests (`node --experimental-sqlite --test tests/*.test.js`)
- `npm run build` — Build the frontend bundle into `dist/`
- `npm run build:worker` — Build frontend and bundle the fallback card catalog
- `npm run deploy:check` — Build worker bundle and run `wrangler deploy --dry-run`
- `npm run sandbox:config` — Generate sandbox Wrangler config from `ATLAS_SANDBOX_*` env vars
