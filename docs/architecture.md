# Architecture

```text
REST client  -> /api --+
                       +-> core -> main.db, restaurants.db, catalog.db, images/
MCP client   -> /mcp --+
```

- `core` has all the logic. It is plain TypeScript and does not import Hono or MCP. The lint check examines this rule.
- `/api` and `/mcp` are thin layers. They use the same Zod schemas and call the same methods of `CrumbApp`.
- The database library is synchronous. Thus core functions are synchronous too, and related writes are in one transaction.

## Folders

| Folder                | Contents                                                      |
| --------------------- | ------------------------------------------------------------- |
| `src/schemas/`        | The Zod schemas for REST, MCP and core                        |
| `src/core/contracts/` | One interface for each service                                |
| `src/core/`           | The services: search, log, recipes, goals, metrics and others |
| `src/core/flow/`      | `CrumbApp`, which connects the services                       |
| `src/core/portions/`  | Units, weights, and the rule for a new quantity of a food     |
| `src/core/search/`    | The food search, the sure rule and the past foods             |
| `src/core/metrics/`   | The rules for days, values, goal results and figures          |
| `src/core/days/`      | The status of each food day                                   |
| `src/api/`            | The REST routes and the OpenAPI document                      |
| `src/mcp/`            | The MCP tools                                                 |
| `src/server/`         | Start-up, settings, and the checks of each request            |
| `src/auth/`           | Tokens                                                        |
| `src/catalog/`        | The catalog build and the catalog reader                      |
| `src/sources/`        | One importer for each type of food source                     |
| `src/images/`         | The image files: change, write, read and remove them          |
| `src/transfer/`       | Import and export                                             |
| `data/`               | Rules in YAML: units, synonyms and an example menu            |
| `migrations/`         | SQL files for each database                                   |
| `deploy/`             | Compose file, backup and restore                              |
| `tests/`              | Contract, security, deployment and lint tests                 |

A service depends on the interface of a different service, not on its class. Only `src/core/flow/create_crumb.ts`, the server start-up and the commands make the objects.

## Databases

- **`main.db`** contains your data. Its food entries are copies and do not depend on the catalog.
- **`restaurants.db`** contains menus. It has its own file, because menus change independently of your log.
- **`catalog.db`** is read-only. Each build makes a new file with a new name. Then `current.json` points to the new file, and the server opens it without a restart. It contains the foods of all sources, because search scores from different files are not comparable.

The image files are in the folder `images/`, not in a database. `main.db` contains their sizes and captions, and the items that use them.

Crumb applies new migrations to `main.db` and `restaurants.db` when it starts. It refuses an old `catalog.db`, and you build a new one. After the migrations, the server gives a usual time to each entry that has no time.

Each change of a food or water entry goes through `writeEntry` in `src/core/log/entry_writes.ts`. This function stores the old version and adds 1 to the version number. `readEntryVersion` in the same file reads one exact version. `to_version` and each copy use it.

Recipe lines, lines of saved meals and log entries use `changeQuantity` in `src/core/portions/change_quantity.ts` for a new amount, unit or weight. [Data rules](data-rules.md#a-new-quantity-of-the-same-food) describes the rule.

## Technical decisions

- Node.js 26 runs the TypeScript files directly. There is no build step.
- `better-sqlite3` with plain SQL is sufficient for one user. There is no ORM.
- `sharp` makes the WebP files. This work is asynchronous and occurs before the database transaction.
- The catalog uses SQLite full-text search. A search for similar letters finds words with typing errors.
- Crumb does not use PostgreSQL or vector search. In a test with 411 searches, four embedding models gave the correct food first less frequently than the text search. A mix of the two was not better.
