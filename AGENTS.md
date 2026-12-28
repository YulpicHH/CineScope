
# CineScope — AGENTS.md

## 1. General rules

- Preserve the existing project architecture.
- Do not rewrite the application from scratch.
- Preserve existing UI, UX, animations and navigation.
- Maintain compatibility with Android TV, macOS and Windows.
- Never introduce fake production data.
- Never invent API endpoints or response fields.
- Verify API capabilities against actual documentation.

## 2. API migration

- Kinopoisk is the primary and only active media data provider.
- TMDB must not remain an active data source.
- Do not mix TMDB IDs and Kinopoisk IDs.
- Preserve backward compatibility with existing user data.
- Never delete legacy data before successful migration.
- Keep offline functionality compatible.

## 3. Development

- Inspect Git status before modifying files.
- Never overwrite unrelated user changes.
- Follow existing coding conventions.
- Avoid unnecessary dependencies.
- Run relevant tests after each implementation stage.
- Update migration documentation.
- Report incomplete functionality honestly.

## 4. Security

- Never hardcode API keys.
- Never expose API keys in logs or public URLs.
- Never commit secrets.
- Preserve secure local API-key storage.

## 5. Git restrictions

- Never commit automatically.
- Never push to GitHub.
- Never merge branches.
- Never trigger GitHub Actions.
- Never publish releases.
- Never create production bundles or installers.

The user handles Git commits, pushes, releases and builds.

## 6. Final quality

- TypeScript must pass.
- ESLint must pass.
- Relevant tests must pass.
- Rust checks must pass where applicable.
- All active TMDB dependencies must be removed.
- Android TV, macOS and Windows compatibility must be preserved.

