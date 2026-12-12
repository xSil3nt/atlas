# Lifestitchr Atlas

Card browser, deckbuilder, and pack opener for Lifestitchr.

## Local dev

Needs Node 22+.

```sh
npm ci
npm run dev
```

For the local Worker and D1 database, copy `.dev.vars.example` to `.dev.vars` and run:

```sh
npm run db:local
npm run dev:worker
```

`npm run build` builds the frontend, `npm test` runs the tests, and card data loads from `xSil3nt/lifestitchr-cards`.
