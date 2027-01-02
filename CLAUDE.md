# Crumb

Self-hosted food log for one user: food search, log, water, recipes, goals and images. REST and MCP, no user interface. This repository is public. The rules are in `docs/`. Read the document for your task.

## Layout

- `src/schemas/`: Zod schemas that REST, MCP and core share. Objects that cross a boundary have snake_case keys.
- `src/core/contracts/`: one interface for each service. Code depends on the interface, never on the class of a different service.
- `src/core/`: all logic. It must not import Hono or MCP.
- `src/core/metrics/`: which days and values count. `get_log` and `get_metrics` use it. `src/core/days/`: the day status.
- `src/sources/`: one importer for each type of food database. `src/catalog/`: the build and the reader of `catalog.db`.
- `src/images/`: the image files. Only this folder uses `sharp`.
- `src/core/portions/`: units and weights. `changeQuantity` is the one rule for a new amount, unit or weight of the same food.
- `src/core/text`, `nutrition`, `day`, `db`: shared helpers. Use them. Do not write your own.
- `skills/food-log/`: the starter skill for AI agents. Change it if the behavior of a tool changes.
- `migrations/`: plain SQL for main.db, restaurants.db and catalog.db.
- `tests/fixtures/`: invented foods, a fixed clock, in-memory databases and fakes.

## Text rule

- All text must obey ASD-STE100 Simplified Technical English. This is a permanent rule. It includes documents, comments, messages, tool descriptions, commit messages, pull requests and release notes.
- Read `docs/writing.md` before you write text. `npm run check:text` finds some of the mistakes, not all of them.

## Rules

- Node 26 runs the TypeScript directly. Import with the `.ts` ending. Do not use enums, parameter properties or a build step.
- `null` means "not known". Never turn it into 0.
- better-sqlite3 is synchronous, so core functions are too. Several writes go in one transaction.
- Change a food or water entry only with `writeEntry` (`src/core/log/entry_writes.ts`). It keeps the old version. Read a version with `readEntryVersion` in the same file.
- A new output field also goes into the stored answers of the repeat keys (`CONTRIBUTING.md`).
- Throw `CrumbError` for a mistake that the client can correct. The message says how.
- Google TypeScript style: file names in snake_case, a JSDoc comment on each export, `private` and not `#`. No default export, no `any`, no `!`.
- Tests are next to the code (`x.test.ts`) and use invented data.
- Crumb does not depend on one food database. The repository can contain importer code for a database, and its name. It must not contain food data from it. A database without an importer comes in through a food file (`docs/food-sources.md`).
- The repository is public. Do not commit personal data, private paths, email addresses, secrets or food databases. `plans/` is local and not in Git.
- `npm run check` (format, lint, types, text, tests) must pass. `npx prettier --write <file>` corrects the format.

## Changelog and versions

- Add each important change to `CHANGELOG.md`, below "Unreleased", in the same commit.
- Use Semantic Versioning. `CONTRIBUTING.md` has the release steps.
- Each push to `main` is a release. It has a new version, a changelog section, a tag and a GitHub release.
