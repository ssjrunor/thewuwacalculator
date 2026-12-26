# The Wuwa Calculator

Hi, this is a fan-made tool for planning, simulating, and optimizing builds in *Wuthering Waves*.

## Environment

For local Google Drive sync, set:

```bash
VITE_GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=...
```

The browser reads the `VITE_*` value. The Vite dev server uses the others to exchange and refresh Google tokens.

## Repo map

- `src/app`: startup, providers, routes, and the app shell
- `src/application`: the store, persistence, navigation, and app-wide hooks
- `src/data`: guides, changelog, catalog loaders, and other checked-in content
- `src/domain`: entities, game data contracts, and domain services
- `src/engine`: formulas, effects, simulation, suggestions, card reading, and the optimizer
- `src/infra`: browser storage, Google Drive, imports, cookies, and analytics
- `src/cloudflare`: the Worker that serves the site
- `src/modules`: the pages, one folder each for Home, Read, Simulation, Leaderboard, Calibration, and System
- `src/shared`: UI primitives and small helpers
- `services/app`: the server for accounts, shares, Google tokens, and the leaderboard
- `tools`: build tools for game data, images, and SEO
- `public/data`: the game data the browser loads, in `live` and `beta` versions
- `docs`: documentation for maintainers

## Documentation

Start with [docs/README.md](./docs/README.md), then [docs/architecture.md](./docs/architecture.md).

## Deployment

The site is a Cloudflare Worker that serves the static build in `dist` and forwards every `/api` request to the server in `services/app`. The server is a separate deployment.

```bash
npm install
npm run deploy:cloudflare
```

The site's Worker is configured in [wrangler.jsonc](./wrangler.jsonc), and its response headers are in [public/_headers](./public/_headers). See [deployment and operations](./docs/deployment-and-operations.md) for the server and its secrets.

## License

This project is source available, not open source. See [LICENSE.md](./LICENSE.md) for the full terms.

The code is provided for reference and educational use only. You may view and study it, but you may not copy, modify, redistribute, sublicense, or reuse substantial portions of it without prior written permission from the author.

## Project notes

- unofficial fan project, not affiliated with Kuro Games
- designed, coded, and maintained by [`ssjrunor`](https://whoami.ssjrunor.com/)
- gameplay values come from in-game inspection plus community-maintained sources and testing

## Contact

Discord: https://discord.gg/wNaauhE4uH
