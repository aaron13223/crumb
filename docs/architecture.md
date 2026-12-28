# Architecture

```text
REST client  -> /api --+
                       +-> core -> main.db, restaurants.db, catalog.db
MCP client   -> /mcp --+
```

- `core` has all the logic. It is plain TypeScript and does not import Hono or MCP. The lint check examines this rule.
- `/api` and `/mcp` are thin layers. They use the same Zod schemas and call the same methods of `CrumbApp`.
- The database library is synchronous. Thus core functions are synchronous too, and related writes are in one transaction.

## Folders

| Folder                | Contents                                                       |
| --------------------- | -------------------------------------------------------------- |
| `src/schemas/`        | The Zod schemas for REST, MCP and core                         |
| `src/core/contracts/` | One interface for each service                                 |
| `src/core/`           | The services: search, portions, log, recipes, goals and others |
| `src/core/flow/`      | `CrumbApp`, which connects the services                        |
| `src/api/`            | The REST routes and the OpenAPI document                       |
| `src/mcp/`            | The MCP tools                                                  |
| `src/server/`         | Start-up, settings, and the checks of each request             |
| `src/auth/`           | Tokens                                                         |
| `src/catalog/`        | The catalog build and the catalog reader                       |
| `src/sources/`        | The USDA importer and the importer for food files              |
| `src/transfer/`       | Import and export                                              |
| `data/`               | Rules in YAML: units, synonyms and an example menu             |
| `migrations/`         | SQL files for each database                                    |
| `deploy/`             | Compose file, backup and restore                               |
| `tests/`              | Contract, security, deployment and lint tests                  |

A service depends on the interface of a different service, not on its class. Only `src/core/flow/create_crumb.ts`, the server start-up and the commands make the objects.

## Databases

- **`main.db`** contains your data. Its food entries are copies and do not depend on the catalog.
- **`restaurants.db`** contains menus. It has its own file, because menus change independently of your log.
- **`catalog.db`** is read-only. Each build makes a new file with a new name. Then `current.json` points to the new file, and the server opens it without a restart.

Crumb applies new migrations when it starts.

## Technical decisions

- Node.js 26 runs the TypeScript files directly. There is no build step.
- `better-sqlite3` with plain SQL is sufficient for one user. There is no ORM.
- The catalog uses SQLite full-text search. A search for similar letters finds words with typing errors.
