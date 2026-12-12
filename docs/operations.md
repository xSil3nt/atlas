# Atlas operations and release runbook

This runbook records the current Atlas v2 setup and the steps still required before any production release. Phase 7–9 work is outside this runbook's release scope. Keep credentials, database exports, OAuth values, private keys, and exact DNS rollback values in an access-controlled location outside this repository.

## Current verified state

- The Cloudflare dashboard showed the account on the Workers Free plan. An empty D1 database named `atlas-sandbox` was created and verified. Its binding ID was recorded from the database detail page. Keep it in the sandbox-only Wrangler configuration.
- Wrangler is awaiting account authorization. The free `atlas-prod` database exists with no schema or data. The two D1 binding IDs are in the private release record.
- `wrangler.jsonc` binds `DB` to the local-only placeholder database ID and name `atlas-local`. Migrations `0001` through `0008` applied locally.
- The sandbox configuration passed a dry-run with the separate binding. A loopback Worker using that configuration served the bundled revision and historical artwork and rejected requests to the live card editor.
- `npm run check:events` completed a two-round fixture event in each mode using isolated Wrangler and D1. It covered concurrent joins and check-ins, Limited opens, registered decks, four-hour deadline offsets, byes, disputes, audited corrections, duplicate reports, withdrawal, a rematch that required host approval, receipt reveal, and results export. Sessions and card data came from fixtures. Live TTSim import, deployed rehearsal, and production acceptance remain open.
- Browser fixtures covered the deck library, event dashboard, card editor, and server-issued pack opener at 320, 390 and 1440 px. The event browser check tears the pack and downloads the locked main sheet. Tabletop Simulator was absent from the configured Steam libraries on the test machine.
- Vercel showed the active production deployment at commit `d6ccaab`. Cloudflare showed the Atlas record as a DNS-only CNAME. The exact rollback values were saved outside the repository. The live cards API returned HTTP 200. Keep the current Vercel site serving `atlas.shazin.dev` until approved cutover.
- `wrangler.jsonc` sets `workers_dev` and `preview_urls` to `false`, and the declared application origin is `https://atlas.shazin.dev`. Use the separate sandbox Worker for rehearsals.

## Resource separation

| Environment | D1 target | Worker / origin | Allowed use |
| --- | --- | --- | --- |
| Local | `atlas-local`, local Wrangler state only | Local Vite / `wrangler dev` at loopback | Automated tests, migrations, development fixtures. Use only fake OAuth/Git credentials and fixture repositories. |
| Sandbox | Cloudflare `atlas-sandbox` (empty during inspection) | `atlas-v2-sandbox` on the account's dedicated publicly reachable Workers URL. Share it with rehearsal participants and use separate Discord OAuth credentials. | Manual integration and restoration rehearsal with bundled card and fixture data. Git-backed admin editing uses local mocks until a separate repository and GitHub App are available. |
| Production | Cloudflare `atlas-prod` (empty and unbound during inspection) | Existing Vercel deployment serves the public hostname | Release approval required for remote migrations, deployment and traffic switch. |

Before remote operations, inspect the selected Wrangler configuration and confirm the environment, account, Worker, binding name and database ID in the command output. Never use `--remote` while the binding still points at `atlas-local`'s placeholder ID. Keep separate sandbox and production bindings. Store secrets in `.dev.vars` locally or Wrangler secrets for the matching Worker. `.dev.vars.example` contains names only.

Local setup and migrations:

```powershell
npm ci
npm run db:local
npm test
npm run build
```

Before running remote sandbox commands, authenticate with Wrangler, verify the intended account, and configure isolated provider credentials. Generate a stable secret named `RECEIPT_TOKEN_KEY` for each environment and keep its previous value in the release secret backup. Changing this key changes the links generated for old submissions. Apply migrations to the sandbox only and verify its schema and test data. Use a protected, minimized fixture export for the recovery rehearsal.

Set `ATLAS_SANDBOX_ACCOUNT_ID`, `ATLAS_SANDBOX_D1_ID`, and `ATLAS_SANDBOX_SUBDOMAIN` in the local shell. The first two values come from the private release record. The third is the single label before `.workers.dev` shown in the Workers account settings. For sign-in, set `ATLAS_SANDBOX_DISCORD_CLIENT_ID` to the separate app's public numeric ID before generating the config. The sandbox uses the bundled catalogue, disables the live card editor, and has no custom-domain route.

```powershell
npm run sandbox:config
npm run build:worker
npx wrangler deploy --dry-run --config .wrangler/atlas-sandbox.json
npx wrangler whoami
npx wrangler d1 migrations apply DB --remote --config .wrangler/atlas-sandbox.json
npx wrangler deploy --config .wrangler/atlas-sandbox.json
```

After the dry run, confirm Wrangler is authenticated and the displayed D1 binding is `atlas-sandbox` before running the two remote commands. Register the sandbox's exact `/api/auth/discord/callback` on the separate Discord app. After the first deploy, set each secret from Wrangler's interactive prompt. Reserve the production origin and binding for the approved production configuration.

```powershell
npx wrangler secret put DISCORD_CLIENT_SECRET --config .wrangler/atlas-sandbox.json
npx wrangler secret put RECEIPT_TOKEN_KEY --config .wrangler/atlas-sandbox.json
```

## Free-tier limits and usage response

Limits below were checked against Cloudflare's official documentation on 2026-12-12. They can change; recheck the linked pages before release and periodically thereafter. Free limits are hard stops, not a budget for billable overages. Do not enable a paid plan, paid add-on, or billable overage to keep Atlas running.

- Workers Free: 100,000 requests per day, 10 ms CPU per invocation, 128 MB memory, 50 subrequests per invocation, and a 64 MiB uncompressed Worker bundle. A CPU overrun produces Error 1102; the daily request limit produces Error 1027. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- D1 Free: 5 million rows read per day, 100,000 rows written per day, 500 MB maximum per database, 5 GB total account storage, 10 databases, and 7 days of Time Travel. D1 queries fail when the daily row-read or row-write allowance is exhausted; stored data is not affected. [D1 pricing and quotas](https://developers.cloudflare.com/d1/platform/pricing/) [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) [Free-limit enforcement](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/)

### Routine checks

Before a tournament and after a release, inspect Workers Metrics/Errors and invocation logs for request volume, CPU time, Error 1102/1027, and failed requests. Inspect D1 analytics for rows read/written and storage. Compare usage with both daily account limits and the per-invocation limits. Save the check time and observed values with the release/event record; do not record secrets or private user data.

Use these operator-set response thresholds as early warnings, not Cloudflare product guarantees: at 70% of a daily quota, investigate trends and expensive queries; at 85%, defer nonessential activity and prepare a pause; at 95% or on any quota error, stop new event starts and nonessential writes, show the service's offline/limited state, and protect in-progress event state. Never work around a quota by creating extra accounts, switching to a paid tier, or moving live users between competing authorities. Recheck after the UTC daily reset, then resume only after confirming usage and reconciling pending work.

For high CPU or D1 read use, identify the route and query from metrics/logs, reproduce against local or sandbox data, add bounded pagination and appropriate indexes, avoid full-table scans, and split heavy operations into bounded requests. Do not repeatedly retry quota failures. Preserve pending deck edits for user reconciliation; pause event starts and affected writes until the service is healthy. Free-tier behavior and live CPU have not yet been measured in a deployed rehearsal.

Signed-in status polls sampled on completed local events with three entrants used 7 statements, read 10–11 rows and wrote 0 rows in the D1 emulator. Use a bounded deployed run to measure active tournament polling and compare Workers and D1 dashboard metrics with the limits above.

Set the Worker variable `ATLAS_PAUSE_POLLING=1` to stop automatic event status reads while leaving manual refresh available. Set `ATLAS_PAUSE_WRITES=1` during recovery to pause API changes while keeping reads and sign-out available. Restore each variable to `0` after checking the authoritative database. If Cloudflare's hard limit has already stopped invocations, these flags cannot restore service before quota recovery.

## Backup and restore

Before every production migration and major tournament, create a D1 SQL export to a private path outside the repository, encrypt it at rest, restrict access, and record its timestamp, deployed Git SHA, catalogue SHA, and event state. Confirm the export file exists and is non-empty without printing its contents. Do not place an export under `atlas/`, `.wrangler/`, or a synced/public folder.

Command shape (replace `DB` with the reviewed production database selector and use a private local path):

```powershell
npx wrangler d1 export DB --remote --output="<private-backup-path>"
```

Use this command after selecting the reviewed production binding. For a full-schema restore, import the protected SQL export into an empty isolated database. For a data-only export, apply matching migrations to the isolated target before importing. Verify schema, row counts, sample decks, pack allocations, event matches/results, and access behavior. Keep the original export intact. A fixture SQL export from local D1 was imported into a second empty local D1 database and read back. Remote recovery still requires rehearsal. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

After any recovery, invalidate restored sessions and reconcile account deletions, bans, and actions recorded after the backup before reopening access. Do not roll back tournament allocations to undo a UI release.

## Provider outage and service fallback

- **Discord OAuth unavailable:** existing valid sessions and guest browsing may continue. New logins should receive a clear retry-later state. Do not add a bypass account or another login provider.
- **GitHub App/repository unavailable:** serve the last valid catalogue for browsing where available; suspend card edits and tournament starts that require current catalogue data. Never write test changes to the live card repository.
- **Image host unavailable:** offer the local card-sheet download path. Do not silently discard pending artwork changes.
- **Worker or D1 unavailable / quota exhausted:** show an explicit offline or limited-service state, preserve pending edits client-side where supported, pause affected events, and reconcile before reopening writes. No Worker/D1 outage rehearsal is verified yet.
- **Vercel or Cloudflare control-plane outage:** do not initiate a DNS switch during the outage. Keep the currently serving origin and wait until the owning provider's control plane and health checks are available.

Audit admin actions. Never log session cookies, OAuth codes, private deck lists, invite keys, or provider secrets.

## Production cutover

Cutover requires a separate explicit release approval. Before requesting it, complete and record each item below:

1. Confirm control of `shazin.dev`, the exact existing Atlas DNS record and proxy state, the Vercel project/deployment, and the Cloudflare account's Free plan. Save the exact current Atlas record values privately. Do not edit mail or unrelated DNS records.
2. Pin and verify Wrangler in the project. Authenticate and verify the intended account. Create the production D1 database only after the production account/resource review; record its binding ID securely and keep it distinct from `atlas-sandbox` and `atlas-local`.
3. Configure production secrets on the intended Worker and only after credentials are ready. Use separate Discord and GitHub test resources for rehearsals. Confirm that no paid feature, plan, or billable overage is enabled or required.
4. Complete an authorized test Worker deployment without a production route. Verify OAuth, both admin accounts, guest access, card editing against a test repository, public links, legacy URLs, downloads, TTSim import, D1 backup/restore, a full event in each existing mode, mobile layouts, and deployed CPU/usage. The current handoff does not verify these live checks.
5. Export and verify a fresh production backup immediately before migration. Review migration SQL and target binding; apply remotely only after release approval. Keep migrations additive and compatible with the prior Worker.
6. At an approved low-traffic window outside events, inspect the actual Atlas DNS record. The plan notes an existing CNAME blocks Workers Custom Domain creation; confirm the live record before changing anything. Configure the Cloudflare Workers Custom Domain on `atlas.shazin.dev`, replacing only the conflicting Atlas record as needed. Preserve the Vercel deployment and exact old DNS values. Verify TLS, OAuth callback, cookies, static assets, canonical links, API, guest workflows, and both admin accounts on the exact hostname.
7. Bootstrap the two Admin accounts, verify only User and Admin roles are available, run a controlled event, check Worker errors and D1 metrics, and confirm there are no test commits in the live card repository. Keep the previous Vercel deployment available. Do not allow old and new clients to run tournament state against different authorities.

Do not switch traffic if a quota, restore, CPU, auth, event, or guest-flow check is unresolved. The public hostname remains `atlas.shazin.dev` throughout.

## Rollback

If the new Worker has a defect, first pause event starts and cloud writes. Prefer reverting to the last known-good Worker version while retaining current D1 data, provided the current schema remains compatible. Keep the database and event allocations intact; export D1 before any schema recovery.

If the service must return to Vercel, pause events and cloud writes, export D1, restore only the privately recorded Atlas DNS values, and verify the Vercel guest experience and legacy routes on `https://atlas.shazin.dev`. Cloud decks and tournaments stay paused until the authoritative Worker is restored.

## Release acceptance record

Mark an item complete only with evidence from the corresponding environment. A local test or dry-run does not prove production behavior.

- [ ] Existing hostname and guest workflows verified; Discord-only login; User and Admin roles only.
- [ ] Guest library import is optional, recoverable, and safe under retries; conflicts preserve both edits.
- [ ] Admin can add, replace, and revert artwork and metadata together; duplicate printed IDs work without warnings.
- [ ] Concurrent opening cannot double-allocate or alter an assigned pack; casual state cannot affect registered decks.
- [ ] Registered lists remain fixed across card edits, deadline races, and deck-library changes.
- [ ] An event completes in each existing mode; matches, disputes, standings, exports, and reveal permissions verified.
- [ ] Actual TTSim import verified separately from URL availability and registered-list verification.
- [ ] Dashboard quotas, deployed CPU, no-cost eligibility, backup/restore rehearsal, and recovery path verified.
- [ ] Any missing evidence is listed and accepted before release approval.

**Production cutover approval is pending.** Wrangler account verification, isolated test credentials, test Worker deployment, backup and restore rehearsal, deployed quota/CPU checks, and live acceptance remain open.

## Release note

Atlas adds Discord accounts, named decks on this device or in the cloud, share links you can revoke, and hosted tournaments in Constructed, Limited, and Anarchy. Tournament packs and submitted deck lists are recorded separately from casual play. Guests can still build decks, open packs, and export TTSim sheets.
