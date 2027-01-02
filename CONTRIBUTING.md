# How to contribute

## Prepare the project

1. Install Node.js 26. The file `.nvmrc` has the version.
2. Run `npm ci`. This command also installs the Git hook.
3. Run `npm run check`. All parts must pass before you start.

## Make a change

1. Make a branch from `main`.
2. Change the code. Put a test in the same folder, in the file `<name>.test.ts`.
3. Update the documents that describe the changed function.
4. Add your change to `CHANGELOG.md`, below "Unreleased".
5. Run `npm run check`.
6. Open a pull request. Write what you changed and why.

The Git hook runs `npm run check` before each commit. One test measures the search speed. It can fail when the computer is busy. Then run the check again. The GitHub workflow starts only when a maintainer starts it.

| Command                | Function                                  |
| ---------------------- | ----------------------------------------- |
| `npm run check`        | All the checks below                      |
| `npm run check:format` | Prettier. `npm run format` corrects files |
| `npm run check:lint`   | Oxlint, with the rules for each folder    |
| `npm run check:types`  | TypeScript                                |
| `npm run check:text`   | Text rules from ASD-STE100                |
| `npm test`             | All tests                                 |

## Code rules

- Obey the [Google TypeScript style guide](https://google.github.io/styleguide/tsguide.html). File names use `snake_case`.
- Node.js runs the TypeScript files directly. Do not use enums or parameter properties. Write the `.ts` ending in each import.
- `null` means "not known". Never change it to 0.
- Code in `src/core/` must not import Hono or MCP.
- Throw a `CrumbError` for a mistake that the client can correct. The message must tell the client how to correct it.
- Use invented data in tests. Do not put personal data in this repository.

## Stored answers

Crumb stores the answer of each call with a repeat key and gives it again at any time. Thus a stored answer must always match the present output schema.

- If you add an output field, also add it to the stored answers in the same migration. `migrations/main/009_made_by_and_line_estimate.sql` shows how.
- `src/mcp/stored_answers.test.ts` repeats the calls of old releases. Do not change the old fixtures in `tests/fixtures/`.
- If you add a column to the food or water entries, decide if it comes back in `src/core/log/write_old_version.ts`.

## Food sources

An importer reads one database and gives foods to the catalog build. To add an importer:

1. Make a folder in `src/sources/` with a class that implements `CatalogImporter`.
2. Add the type to `src/schemas/sources.ts`, `src/catalog/source_list.ts`, and a new migration in `migrations/catalog/`.
3. Describe the source and its license in `docs/food-sources.md`.

Do not commit data from a food database. Tests use invented foods.

## Text rules

All text in this project must obey ASD-STE100 Simplified Technical English. This rule includes documents, comments, messages, commit messages and pull requests. Read [the writing rules](docs/writing.md).

## Versions

Crumb uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The public interface is the REST API, the MCP tools, the commands, the settings and the database files.

- **Major:** a client or an installation must change to continue.
- **Minor:** a new function that is compatible with the last version. Before version 1.0.0, a minor version can also break compatibility.
- **Patch:** a correction that is compatible with the last version.

To make a release:

1. Move the "Unreleased" changes in `CHANGELOG.md` to a new version with the date. Update the links at the end of the file.
2. Run `npm version <version> --no-git-tag-version`. The servers read the version from `package.json`.
3. Run `npm run check` and commit the changes with the message `Release v<version>`.
4. Make the tag: `git tag -a v<version> -m "v<version>"`.
5. Push the commit and the tag.
6. Make a GitHub release from the tag. Use the text of the changelog.
