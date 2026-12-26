# Documentation

Start with [architecture.md](./architecture.md), then read the guide for the part you are changing.

- [architecture.md](./architecture.md): the layers, how they depend on each other, and how the app starts
- [app-shell-and-routing.md](./app-shell-and-routing.md): startup, routes, redirects, and the shell
- [state-and-persistence.md](./state-and-persistence.md): the store, saved data, and runtime inputs
- [game-data-and-content-pipeline.md](./game-data-and-content-pipeline.md): game data files, the registry, build tools, and authored content
- [calculation-and-runtime-engine.md](./calculation-and-runtime-engine.md): combat context, formulas, skills, and rotations
- [optimizer-and-suggestions.md](./optimizer-and-suggestions.md): suggestions, and the optimizer's CPU and GPU search
- [feature-surfaces.md](./feature-surfaces.md): the pages and where their code is
- [deployment-and-operations.md](./deployment-and-operations.md): local development, deployment, secrets, Drive sync, and stored data
- [lifecycle-owners.md](./lifecycle-owners.md): the classes that manage workers, caches, and GPU resources

## Notes beside the code

- [services/app/README.md](../services/app/README.md): the app's server, with accounts, media, moderation, shares, and Drive sync
- [services/app/src/leaderboard/README.md](../services/app/src/leaderboard/README.md): cards, scoring, rulesets, and boards
- [services/app/src/leaderboard/SCENARIOS.md](../services/app/src/leaderboard/SCENARIOS.md): every team and weapon the leaderboard scores
- [src/modules/leaderboard/README.md](../src/modules/leaderboard/README.md): the leaderboard's pages
- [src/engine/rotationGen/README.md](../src/engine/rotationGen/README.md): how team rotations are generated
