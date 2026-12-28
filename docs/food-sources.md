# Food sources

Crumb does not depend on one food database. The catalog can contain one or more databases, and one search finds the foods of all of them. This repository contains no database. You build the catalog from files that you have.

```sh
npm run catalog:build -- \
  --usda-sr <folder> --usda-foundation <folder> --db <food file>
```

Give one or more databases. You can use `--db` more than one time. The option `--dir` changes the output folder.

| Database              | Option              | License and access                                                 |
| --------------------- | ------------------- | ------------------------------------------------------------------ |
| USDA SR Legacy        | `--usda-sr`         | Public domain. Download the CSV files from [FoodData Central][fdc] |
| USDA Foundation Foods | `--usda-foundation` | Public domain. Download the CSV files from [FoodData Central][fdc] |
| Any other database    | `--db`              | You make the food file. Obey the license of the database           |

[fdc]: https://fdc.nal.usda.gov/download-datasets

The USDA names are long, for example "Bananas, raw". Thus a search for "banana" is not sure the first time. When you choose the food, Crumb learns the name. The USDA data has few Indian dishes. For a dish that is not in the catalog, save an own food or a recipe.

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
| `rank`            | A number. A low number is a more common food                                                              |
| `nutrients`       | Values for 100 g: `kcal`, `protein_g`, `carbs_g`, `fat_g`, `fibre_g`, `sugar_g`, `sodium_mg` and `micros` |
| `serving_weights` | The weight of each unit in grams                                                                          |
| `flags`           | Doubts about the values. A food with a flag is never sure. See [Search][flags]                            |
| `blocked`         | `true` hides the food from the search                                                                     |

[flags]: search.md#food-flags

- All foods in one file have the same prefix. Each database must have a different prefix.
- These prefixes are not permitted: `entry`, `water`, `own`, `recipe`, `meal` and `menu`.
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
