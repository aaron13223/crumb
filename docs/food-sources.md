# Food sources

Crumb does not depend on one food database. The catalog can contain one or more databases, and one search finds the foods of all of them. This repository contains no database. You build the catalog from files that you have.

```sh
npm run catalog:build
```

The command reads `sources.yaml` in the data folder. By default, the data folder is `var/`.

## The source list

```yaml
sources:
  - type: usda
    name: USDA FoodData Central
    version: 2026-10
    license: Public domain
    url: https://fdc.nal.usda.gov/download-datasets
    sr_legacy: sources/usda-sr
    foundation: sources/usda-foundation
  - type: indb
    path: sources/indb.csv
  - type: healthify
    path: sources/healthify.sqlite
    corrections: sources/corrections.yaml
  - type: food_file
    path: sources/my_foods.jsonl
```

| Type        | Paths                                                   | Food keys                |
| ----------- | ------------------------------------------------------- | ------------------------ |
| `usda`      | `sr_legacy`, `foundation` or both, folders of CSV files | `usda:<id>`              |
| `indb`      | `path`, a CSV file                                      | `indb:<id>`              |
| `healthify` | `path`, a SQLite file. `corrections` is optional        | `hme:<id>`               |
| `food_file` | `path`, a [food file](#food-file)                       | The prefix from the file |

- A relative path starts at the folder of `sources.yaml`.
- `name`, `version`, `license`, `attribution` and `url` are optional. A client can read them with `GET /api/sources` or the MCP tool `list_sources`.
- `food_count` in the answer is the number of foods that the search can find. It does not include blocked foods.
- The order of the list is the priority. If two foods are an equal match, the food from the first source comes first. See [Search](search.md).
- To use a different list, add `--sources <file>`. To change the output folder, add `--dir <folder>`.
- Only one build can run at a time. If a build fails, the old catalog stays.

You can also give the sources as options. Crumb then ignores `sources.yaml`:

```sh
npm run catalog:build -- \
  --usda-sr <folder> --usda-foundation <folder> --db <food file>
```

## Licenses

This repository contains the code that reads these databases. It does not contain their data. Obey the license of each database.

| Database                   | License and access                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| USDA SR Legacy, Foundation | Public domain. Download the CSV files from [FoodData Central][fdc]                               |
| Indian Nutrient Databank   | It had no license file on 2026-12-28. Do not publish its data. Download it from [its page][indb] |
| Healthify                  | Private. Crumb gives no download                                                                 |
| Any other database         | You make the food file                                                                           |

[fdc]: https://fdc.nal.usda.gov/download-datasets
[indb]: https://github.com/lindsayjaacks/Indian-Nutrient-Databank-INDB-

## USDA

The USDA names are long, for example "Bananas, raw". Thus a search for "banana" is not sure the first time. When you choose the food, Crumb learns the name.

USDA can give a changed food a new ID. Crumb keeps the IDs of each food in `food_keys.json` in the data folder. An old food key then finds the new food. If the name of the food also changed, Crumb does not connect the keys. The build report shows these foods in `nameChanged`. Do not delete `food_keys.json`.

## Indian Nutrient Databank

This database has about 1,000 Indian recipes.

1. Download `INDB.xlsx` from [its page][indb].
2. Open the file in a spreadsheet program.
3. Save the sheet "Nutrient Data" as a CSV file with commas and UTF-8.
4. Add the CSV file to `sources.yaml`.

- The database gives free sugar and not total sugar. Thus `sugar_g` is `null`, and the value is in `micros.free_sugar_g`.
- The database writes 0 for some values that are not known. Crumb reads a 0 in sodium and in micros as not known.
- Crumb calculates the weight of a serving from the values for 100 g and for one serving.

## The build report

The build shows a report in JSON. `missingKeys` shows saved food keys that the new catalog does not have. They come from learned names, recipes, saved meals and own foods. The log does not change, because each entry is a copy.

## Food file

A food file has one JSON object on each line. Each object is one food:

```json
{
  "food_key": "mydb:1",
  "name": "Plain Dal",
  "aliases": ["Boiled Dal"],
  "rank": 1,
  "nutrients": {"kcal": 87, "protein_g": 6.1},
  "serving_weights": [{"unit": "katori", "grams": 150}]
}
```

| Field             | Contents                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `food_key`        | `<prefix>:<id>` with small letters and digits. This field is necessary                                    |
| `name`            | The usual name. This field is necessary                                                                   |
| `aliases`         | Other names                                                                                               |
| `brand`           | The brand, or `null`                                                                                      |
| `rank`            | A whole number. A low number is a more common food. Crumb compares it only in one database                |
| `nutrients`       | Values for 100 g: `kcal`, `protein_g`, `carbs_g`, `fat_g`, `fibre_g`, `sugar_g`, `sodium_mg` and `micros` |
| `serving_weights` | The weight of each unit in grams                                                                          |
| `flags`           | Doubts about the values. A food with a flag is never sure. See [Search][flags]                            |
| `blocked`         | `true` hides the food from the search                                                                     |

[flags]: search.md#food-flags

- All foods in one file have the same prefix. Each database must have a different prefix.
- These prefixes are not permitted: `entry`, `water`, `image`, `own`, `recipe`, `meal` and `menu`.
- Do not change the ID of a food in a new version of the file. The log and the recipes use the food key.
- If you do not know a value, do not include it. Do not write 0.
- If a line is not correct, the build stops and shows the number of the line. The old catalog stays.

## Restaurant menus

Copy `data/menus/example.yaml` and change it. Then import the file:

```sh
npm run menu:import -- <file>
```

- The nutrients are for one serving, as printed on the menu.
- Each size has a source and the date of the check.
- If you do not know a value, do not include it.
- If you import the same file again, Crumb updates the items.

The kind of a source is `official`, `menu_photo`, `label`, `delivery_app` or `estimate`.
