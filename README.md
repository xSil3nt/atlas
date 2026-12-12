# Lifestitchr Atlas

Card browser, deckbuilder and pack opener.

## Run locally

Requires Node 22.12 or newer.

```sh
npm ci
npm run dev
```

`npm run build` writes to `dist`. Use `npm run preview` to serve the build locally.
The catalog and artwork load from `xSil3nt/lifestitchr-cards` on GitHub.

For accounts, cloud decks, the card editor, and events, use the integrated Worker.

```sh
npm run db:local
npm run dev:worker
```

Open `http://127.0.0.1:8787`. Copy [.dev.vars.example](.dev.vars.example) to
`.dev.vars` for local provider configuration. Register the exact Discord
callback `http://127.0.0.1:8787/api/auth/discord/callback` on a test app.
Set a random receipt signing key for local tournaments. Keep the same key for
the lifetime of that environment's receipts.

`npm run deploy:check` builds the bundled card catalogue and runs a Wrangler
dry-run. See the [operations runbook](docs/operations.md) for free-tier setup,
backup, sandbox verification, and the production approval gate.

After `npm run build:worker`, `npm run check:events` runs all three modes
against a separate temporary Worker and local D1 database. With integrated
dev running, `npm run check:atlas-ui` covers the menu, library, events, and
editor at phone and desktop widths with mocked accounts and editor data.
`npm run check:event-ui` plays a fixture event pack in the 3D opener and
downloads a registered sheet. Set `ATLAS_TEST_URL` to the running local app
and pass `ATLAS_TEST_WIDTH` to check a specific viewport.

## Modes

- Constructed: all cards, standard copy limits.
- Limited: opened cards, limited to copies you own.
- Anarchy: all cards, unrestricted copies within deck size limits.

Each mode keeps separate main and resource decks. Constructed offers starter decks
when the main deck is empty. Links use `?mode=normal`, `?mode=pack` or
`?mode=anarchy`; `#packs` opens the pack viewport. Old Packs and Anarchy URLs
redirect into the same page.

## Packs

A pack grants twelve cards when the first card is revealed, including duplicates.
Inventory and decks are stored in this browser under `atlas-modes-v1`.
Reloading keeps your cards but starts a new sealed pack. Browser tabs do not
sync, and blocked browser storage cannot save progress.

Clear deck empties the selected deck. Clear packs resets inventory and both
pack-mode decks after confirmation. Other modes keep their decks.

See [art/README.md](art/README.md) for the pack texture layout.

## Checks

```sh
npm test
npm run build
```

Browser checks use a running local server. Set `ATLAS_TEST_URL` to its origin
(default: `http://127.0.0.1:5174`). Run `check:menu`, `check:variants`,
`check:modes`, `check:reset` and `check:ui` with `npm run`.
`check:exit` and `check:rarity` cover renderer behavior; `check:build` checks
a production preview. Screenshots go in `test-results/`.

The opener requires WebGL 2 and network access to the artwork.

## Atlas image uploads

Set the server-side `FREEIMAGE_HOST_API_KEY` to upload to Freeimage.host.
Atlas verifies that the original image is publicly readable before returning its URL.
TTSim sheets can also be downloaded from the export dialog.
On the existing Vercel deployment only, the optional Blob fallback uses
the following legacy settings.
Set `BLOB_READ_WRITE_TOKEN` for a public Vercel Blob store to enable automatic
fallback when Freeimage.host is unavailable or returns an unusable image.
For local runs, set these variables in the shell that starts Vite.

## Admin quick start

Sign in with Discord before running `node scripts/bootstrap-admins.mjs` to
assign the two initial admins in a local environment. The script prompts
for both verified Discord IDs. Existing admins can manage access in **Accounts**.

In **Card editor**, select a card or choose **Add card**. Review its metadata
and art together before saving. Printed IDs can repeat. If the repository
changes during an edit, refresh the catalogue and review the draft against
the latest version before saving.

In **Events**, choose a mode, set registration and check-in deadlines, then
share the event page or invite code. Start building after reviewing check-ins.
Lock the submitted lists, pair the round, and resolve open results before
starting the next round. Finish after the configured rounds are complete.
