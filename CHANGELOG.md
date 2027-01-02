# Changelog

This file shows the important changes in each version. The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The version numbers use [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.11.0] - 2027-01-02

A new amount, unit or weight gives correct values in recipes, saved meals and the log. A client can copy an entry exactly as it was, and can see which call made it.

**Make a backup before you update.** This version changes `main.db`, and 0.10.0 cannot open it after that. Use the command in [Backup](deploy/README.md#backup). You do not have to build a new catalog.

### Added

- `copy_entries` accepts `entries` with `id` and `version`. It [copies exact versions](docs/api.md#copy-exact-versions) of food and water entries.
- Food and water entries show `made_by`: the [call and the item that made them](docs/api.md#the-call-that-made-an-entry).
- The lines of recipes and saved meals have [`estimate`](docs/data-rules.md#name-and-estimate-of-a-line).
- `get_metrics` has `log_start`, the first day of the food log and of the water log.
- `crumb.json` has `made_by` and the `estimate` of lines.
- `npm run recipes:check` lists the lines of recipes and saved meals whose grams do not fit the amount and the unit. It only reads and corrects nothing.

### Changed

- Recipe lines, saved meal lines, `changes.set` and `update_entry` without `food_key` use [one rule for a new quantity](docs/data-rules.md#a-new-quantity-of-the-same-food). It scales the values that the entry or the line has.
- Typed values also scale with a new unit. For example, 400 typed kcal for 300 g become 133 kcal at 100 g, and do not come from the food again.
- An edit that only adds a first weight or a first amount keeps the typed values, if Crumb cannot compare the quantities. Before, `update_entry` calculated them from the food or refused the edit.
- `copy_entries` also gives a note if an image of the entry is deleted.
- If Crumb cannot calculate a new quantity of a line with known values and you send no nutrients, it gives `unknown_unit`.
- A `name` that you send with a `food_key` in a new or replaced line now applies. Before, Crumb ignored it.
- One estimated line now marks the full entry of a logged recipe. Each entry of a saved meal gets the mark of its line.

### Fixed

- A new quantity of a recipe line or a saved meal line could keep the nutrients or the grams of the old quantity. Now they fit the new quantity.
- `update_entry` with a new `food_key` could keep the nutrients of the old food, if the new food has no values for the sent grams. Now it gives `unknown_unit`, or saves only the sent nutrients.
- With a new food and new grams, the amount in `g` or `kg` follows the grams.

## [0.10.0] - 2027-01-01

An app without a connection can send its changes days later, or send them again. Crumb then makes no duplicate and does not remove a newer change.

**Make a backup before you update.** This version changes `main.db`, and 0.9.0 cannot open it after that. Use the command in [Backup](deploy/README.md#backup). You do not have to build a new catalog.

### Added

- `repeat_key` and the `Idempotency-Key` header also work for own foods, recipes, saved meals, the day status, delete and restore. The header also works for an image upload.
- `version` for food entries, water, own foods and the day status. Edit, delete and restore refuse an old version with `version_conflict`. Recipes and saved meals also accept it for delete and restore.
- `to_version` in `update_entry` goes back to an old version of a food or water entry, with its images.
- `estimate` in `log_food`, `update_entry` and the import sets or removes the estimate mark of an entry.
- `time_assumed` shows that the time of an entry is the usual time of its meal, and not a known time.
- Entries show `logged_from` and `log_group`. The settings answer shows `time_zone`, `glass_ml` and `bottle_ml`.
- `crumb.json` has the versions, the old versions of entries and `time_assumed`. `food.csv` has the column `time_assumed`.
- The API document has rules for clients that work offline.

### Changed

- Repeat keys do not expire. Before, an old key was free again after 24 hours. Now the same key with the same content gives the old answer, and Crumb logs nothing. Use a new key for each new action.
- The same key for a different call gives `repeat_conflict`.
- Each entry has a time. For a different day without a time, Crumb uses the usual time of the meal, for example 13:30 for lunch. Water gets 12:00. At the first start, old entries without a time also get it, with the mark `time_assumed`.
- `eaten_at: null` in `update_entry` gives the usual time, and not a blank time.
- A copy to today with a time later than now gets the present time.
- `--fill-times` also replaces a usual time with the time of the file. It does not change an entry that is now on a different day.
- The first and last time of a meal in `get_log` do not use a usual time.
- Delete and restore add 1 to the version of a recipe or a saved meal. A client with the old number gets `version_conflict`.
- A photo that an edit removed from an entry stays stored, because the old version uses it. To remove it, delete the image.
- The 24 hours of an image without an item start again when the image changes, or when its upload comes again.
- `get_log` also lists an empty day whose status was cleared, so that a client can read its version.
- The delete and restore routes of items and images refuse unknown query fields.
- Each REST route refuses an `Idempotency-Key` header that is empty or has more than 200 characters. Menu items refuse the header. Before, Crumb ignored it.

## [0.9.0] - 2026-12-31

Recipes can have ingredient groups and more links, and a script can import them. Crumb shows which values are only a minimum.

**Make a backup before you update.** This version changes `main.db`, and 0.8.0 cannot open it after that. You do not have to build a new catalog.

### Added

- Ingredients can have a `group`, for example "Filling" or "Dip".
- Recipes can have more than one link in `links`. `source_url` stays the main source.
- `import_key` in `save_recipe` and `POST /api/recipes`. A second import of the same recipe adds nothing, and the answer has `already_there: true`.
- `partial` in `nutrients` names the values that are only a minimum. Recipes, servings, log entries and totals can have it.
- `crumb.json` in the export has the groups, the links, the import keys and the partial values. `food.csv` has the column `partial`, and the history import reads it.

### Changed

- An entry of a recipe with an ingredient without kcal does not make the day look complete. `total.missing` names it, and averages and goals treat its kcal as a minimum. Thus some averages can change.
- The flag `incomplete_nutrition` of an entry agrees with its kcal, also after `changes` or a stated kcal. Saved meals can also have this flag.
- `entries_without_value` in `get_metrics` also counts entries with a partial value.
- Crumb also marks old data when it starts: the kcal of entries, and the recipes inside recipes and saved meals. It does not mark an entry with a stated value. The values stay the same.
- An old mark can be incorrect if you changed the ingredients when you logged the recipe, or if you stated the value of an ingredient. To remove the mark, state the kcal again.

## [0.8.0] - 2026-12-31

You can log a food with only its kcal, and find the foods that you logged before, also with a different spelling.

This version does not change the databases. You do not have to build a new catalog.

### Added

- `scale_to_kcal` in `log_food`, `update_entry` and the import. Crumb scales the amount and all nutrients of a food to a stated kcal.
- `past_foods` in the answer of `search_food`. It has matching foods of the log, also entries without a food key and with a different spelling of a brand.
- The starter skill uses both functions.

## [0.7.0] - 2026-12-30

You can read averages, trends and goal results for a period, and tell Crumb if a day is complete or was a fast.

**Make a backup before you update.** This version changes `main.db`, and 0.6.1 cannot open it after that. Use the command in [Backup](deploy/README.md#backup).

Week and month averages change, so numbers can differ from 0.6.1. Today and incomplete days no longer count. A day counts for a nutrient only if it has sufficient known values.

### Added

- `get_metrics` and `GET /api/metrics`: figures of up to 366 days, with goal results, groups, top foods and a comparison with the period before.
- `set_day` and `PUT /api/days/{food_day}`: the day status `complete`, `incomplete` or `fast`.
- `GET /api/goals`, and an empty `set_goal` call, give the goals of today and all dated goals.
- The goal kind `range`, and goals for saturated fat and potassium. These values are often unknown, so many days can be `not_certain`.
- `get_log` shows the `status` of each day and `days_used` for each average.
- The export has `day_status` and `amount_max` in `crumb.json`, and the column `status` at the end of `daily.csv`.

### Changed

- The week and month views of `get_log` use the same rules as `get_metrics`. A fast counts as 0.
- In these views, `days_with_food` does not include a fast day, and `days_with_water` has only days that count.
- `get_log` also lists a day that has only a status.
- `daily.csv` has a row for each day with a status, also without food or water.
- `set_goal` accepts up to 10 goals.
- The output schemas of the MCP tools have no field descriptions.
- The starter skill uses `get_metrics` for questions about a period. It sets a day status only if the user states it.
- Crumb changes `main.db` when it starts. It keeps all goals.

### Fixed

- The week and month views of `get_log` did not stop for dates near year 0000 or 9999, and Crumb then gave no answers.
- A copy to a day near 9999-12-31 got an incorrect time. It now gets no time.

## [0.6.1] - 2026-12-29

An AI agent asks fewer questions that are not necessary, and corrects the spelling of a brand before it searches again.

### Changed

- The starter skill tells the agent not to ask about varieties with almost equal kcal. It logs the plainest variety and names it.
- The starter skill tells the agent to put `exact_words` in each item.
- The description of `search_food` tells the agent to choose a candidate, or to search again at most three times. The agent asks the user only if it cannot know the food.

## [0.6.0] - 2026-12-28

Recipes, own foods, saved meals and entries can have images, and you can sort lists by use.

### Added

- Image upload with `POST /api/images`. Crumb makes a smaller WebP file and a preview, and keeps no metadata. `image_ids` connects images to an item.
- `times_logged` and `last_logged` for own foods, recipes and saved meals.
- `sort` for lists of own foods, recipes and saved meals, and `tag` for recipes.
- The backup, the restore and the export include the images. All backups share one copy of each image.

### Changed

- The key prefix `image` is reserved. A food source cannot use it.
- Crumb has a new dependency, `sharp`. Build the Docker image again, or run `npm ci`.

## [0.5.0] - 2026-12-28

You can add many old entries in one call, and an import of your own export adds no duplicates.

### Added

- `POST /api/log/import` adds up to 500 food and water entries. It writes all entries or none, and a second call with the same `client_id` adds nothing. `dry_run` shows the report first.
- The history import reads the column `eaten_at`. The option `--fill-times` writes the time of known entries that have none.

### Fixed

- The history import finds the entries of an export from the same database. Before, it added them again.

## [0.4.0] - 2026-12-28

You can change the meal times and the start of the food day, and each logged item can have its own time.

### Added

- Settings for the meal times and the start of the food day: `GET` and `PUT /api/settings`, and the MCP tool `save_settings`. The defaults are the same as before.
- An item of `log_food` can have its own `food_day`, `eaten_at` and `meal`. The answer has `days` and `item_assumed`.
- Each day of `get_log` has `meals`: the nutrients and the first and last time of each meal.
- Crumb keeps the saved meal of each logged entry (`logged_from`), and one ID for all entries of one logged item (`log_group`). Old entries have no such values. `crumb.json` contains them and the settings.

### Changed

- A copy of a full day keeps the clock time of each entry. A time that is later than now becomes `null`. Before, a copy to today gave each food the present time, and the water kept the date of the old day.

## [0.3.0] - 2026-12-28

The search reads more types of requests, and AI agents get a starter skill.

### Added

- Starter skill for AI agents in `skills/food-log/`.
- Piece weights for peanuts, pistachios, raisins, dates, grapes and meatballs.

### Fixed

- If a log item has `words` and `exact_words`, Crumb learns `words`. Before, it learned `exact_words`, which can be a full message.
- If the weight of one piece is not known, the weight and the nutrients are `null`. Before, Crumb showed 100 g for each piece.
- The rules in `data/portions.yaml` also apply through the other names of a food.
- A food without an amount uses a serving and not one very small piece, for example fries.
- If two equal catalog foods have the request as a name, the food with more names comes first.
- A match to another name is less frequently sure. It is not sure if a different food has that main name and a different kcal value.
- The test of the build command does not use the real data folder.

### Changed

- Search and `log_food` read an amount and a unit from the words if the client sends none, for example "2 katori dal".
- Search repairs each incorrect word in a request. A repaired match is never sure.
- Search uses batched database lookups and a token index for brands.
- Search finds a joined or split form of a request when no food name explains the full request.
- Search treats the last request word as the start of a word when no full word gives a good match. This applies only to the catalog. Such a match is never sure.
- Search does not mark a match to only a rare name word as sure for a one-word request of three or four letters.

## [0.2.0] - 2026-12-28

The catalog can contain more than one food database, and an own food can correct a catalog food.

### Changed

- **A new catalog is necessary.** The server refuses a catalog from version 0.1.0. Write `sources.yaml`, build the catalog with the new code, and then restart the server. See [Update](deploy/README.md#update).
- `npm run catalog:build` without source options reads `sources.yaml` in the data folder. The old options stay.
- If two catalog foods are an equal match, the order in `sources.yaml` decides. Crumb compares the rank of two foods only in one source.
- Search for words that are in many food names is faster.
- A backup also contains `sources.yaml` and `food_keys.json`. You can still restore an old backup.
- If a restore fails, the script puts the old files back.

### Added

- Importers for Healthify and for the Indian Nutrient Databank. The repository contains no data from them.
- An own food can replace a catalog food with `replaces`. `copy_from` takes a catalog food. Own foods have `flags`.
- A recipe refresh lists the ingredients that it could not refresh in `not_refreshed`.
- `GET /api/sources` and the MCP tool `list_sources` show the food sources, their versions and their licenses.
- An old USDA food key finds the food after USDA gives it a new ID.
- The build report shows saved food keys that the new catalog does not have.
- `docs/transfer.md`, which describes the files for import and export.

### Fixed

- Two catalog builds at the same time could delete the files of each other. Now the second build stops.
- A build that stopped suddenly could leave temporary files. The next build removes them.
- A food file with a `rank` that is not a whole number gave an error without a line number.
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

[Unreleased]: https://github.com/aaron13223/crumb/compare/v0.11.0...HEAD
[0.11.0]: https://github.com/aaron13223/crumb/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/aaron13223/crumb/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/aaron13223/crumb/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/aaron13223/crumb/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/aaron13223/crumb/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/aaron13223/crumb/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/aaron13223/crumb/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/aaron13223/crumb/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/aaron13223/crumb/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/aaron13223/crumb/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/aaron13223/crumb/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/aaron13223/crumb/releases/tag/v0.1.0
