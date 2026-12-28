# Changelog

This file shows the important changes in each version. The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The version numbers use [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `docs/transfer.md`, which describes the files for import and export.

### Fixed

- The documents gave an incorrect location for the Docker settings file. Compose reads `deploy/.env`. If your `.env` is in the project folder, move it.
- `deploy/README.md` set the data folder for one terminal only. A later update could start Crumb with a different data folder.
- `docs/search.md` now shows the correct order of the results.

## [0.1.0] - 2026-12-28

The first public version.

### Added

- Food search in the catalog, own foods, recipes, saved meals and restaurant menus. Each result shows if the match is sure.
- Food log and water log. You can correct, move, copy, delete and restore entries.
- Own foods, recipes with versions, saved meals and restaurant menus.
- Daily goals with a start date, day totals, and averages for each day, week and month.
- REST API with an OpenAPI document, and an MCP server with 14 tools.
- Tokens with `read` or `write` access.
- Catalog build from the USDA databases SR Legacy and Foundation Foods.
- Food file, a neutral format for any other food database.
- Import of food history and learned names, and export to CSV and JSON.
- Docker image, Compose file, nightly backup, and restore.
- `npm run check:text`, which examines the text for ASD-STE100 rules.

[Unreleased]: https://github.com/aaron13223/crumb/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/aaron13223/crumb/releases/tag/v0.1.0
