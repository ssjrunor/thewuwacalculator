# Deployment and operations

## Local development

You need Node `24.x`.

```bash
npm install
npm run dev
npm run build
npm test
npm run lint
```

`npm run dev:cloudflare` runs the site's Worker locally with Wrangler.

## Site

- [src/cloudflare/worker.ts](../src/cloudflare/worker.ts)
- [wrangler.jsonc](../wrangler.jsonc)
- [public/_headers](../public/_headers)

`npm run deploy:cloudflare` builds the app, deploys it, and submits the pages to IndexNow. `npm run deploy:beta` builds and deploys the `beta` Wrangler environment at `beta.thewuwacalculator.com`.

The Worker forwards `/api` requests to the server through the `SERVER` binding. It answers link preview images and the leaderboard and share pages itself. Everything else is a static file from `dist`, with the app's page as the fallback. If the server fails, `/api` requests get a 503 with a retry time.

The production site reads shares from the `SHARES` KV namespace to render share previews. The beta environment has no `SHARES` binding.

## Server

- [services/app/wrangler.jsonc](../services/app/wrangler.jsonc)
- [services/app/wrangler.scorer.jsonc](../services/app/wrangler.scorer.jsonc)
- [services/app/tools/release.mjs](../services/app/tools/release.mjs)

The server in `services/app` is two Workers. The API handles accounts, Google tokens, shares, service status, and the leaderboard. The scorer calculates leaderboard scores. In that folder, `npm run release` runs the checks, backs up the database when a migration is pending, applies migrations, deploys both Workers, and checks the result.

## Configuration

| Name | Used by |
| --- | --- |
| `VITE_GOOGLE_CLIENT_ID` | the browser, for Drive sync and Google sign-in |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the server and the Vite dev server, to exchange and refresh Google tokens |
| `GOOGLE_REDIRECT_URI` | the Vite dev server |
| `SHARES` | the server, to store shares, and the site, to preview them |

The secrets the server requires are listed in its `wrangler.jsonc`. Set them with `wrangler secret put`.

## Google Drive sync

- [src/infra/googleDrive](../src/infra/googleDrive)
- [services/app/src/platform/features/google](../services/app/src/platform/features/google)

Drive sync backs up and restores the data the app saves in the browser. The controls are in Calibration. The server exchanges and refreshes tokens at `/api/exchange-code` and `/api/refresh-token`; the Vite dev server answers both locally.

## Stored data

- [src/application/persistence](../src/application/persistence)
- [src/infra/persistence](../src/infra/persistence)
- [src/engine/runtime/schema.ts](../src/engine/runtime/schema.ts)

`src/application/persistence` handles storage domains, migration, scenario records, codecs, and coordinated writes. `src/infra/persistence` stores images in IndexedDB.

Before shipping a change to saved data, test it with data saved by the current version, with an old backup, and with a damaged record.

## Build tools

- [tools/data](../tools/data): game data and images
- [tools/content](../tools/content): the changelog notice
- [tools/seo](../tools/seo): static routes, sitemap data, and IndexNow
- [tools/og](../tools/og): assets for link previews

## Related docs

- [architecture.md](./architecture.md)
- [game-data-and-content-pipeline.md](./game-data-and-content-pipeline.md)
- [state-and-persistence.md](./state-and-persistence.md)
