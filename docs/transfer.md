# Import and export

Run these commands in the project folder. Make a backup before an import.

## Food history

```sh
node src/transfer/transfer_command.ts history <csv> [--dry-run] [--skip-bad] [--fill-times]
```

The first row of the CSV file has the column names. Each other row is one food entry.

| Column                                      | Contents                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `date`                                      | The food day, as `YYYY-MM-DD`. This column is necessary                 |
| `meal`                                      | `breakfast`, `lunch`, `snack` or `dinner`. Necessary                    |
| `name`                                      | The name of the food. This column is necessary                          |
| `record_id`                                 | An ID that is different for each row. Necessary                         |
| `eaten_at`                                  | The time with an offset: `2026-01-31T13:05:00+05:30`                    |
| `brand`                                     | The brand. Crumb adds it to the name                                    |
| `quantity`, `unit`, `grams`                 | The amount                                                              |
| `kcal`                                      | The kcal value of the full amount                                       |
| `protein`, `carbs`, `fat`, `fibre`, `sugar` | Grams in the full amount                                                |
| `sodium`                                    | Milligrams in the full amount                                           |
| `micros`                                    | A JSON object with numbers                                              |
| `partial`                                   | A list of the values that are only a minimum: `["kcal"]`                |
| `food_ref`                                  | A [food key](api.md#food-keys). Crumb ignores other contents            |
| `time_assumed`                              | `true` if `eaten_at` is not a known time. Crumb then ignores `eaten_at` |
| `words` or `item_words`                     | The words of the user                                                   |
| `flags`                                     | A list of texts, for example `["estimate"]`                             |
| `source`                                    | The name of the old log. Crumb keeps it as a flag                       |

- If you do not know a value, leave the cell empty. Do not write 0.
- With `--dry-run`, Crumb shows the report but writes nothing. The report has the day totals before and after the import.
- If a row is not correct, Crumb writes no rows. With `--skip-bad`, Crumb writes the other rows.
- If you import the same file again, Crumb does not add the entries again. It uses `record_id` to find them. This applies also to the `food.csv` of an export.
- A row without a time gets the [usual time](data-rules.md#the-usual-time) of its meal, with the mark `time_assumed`.
- With `--fill-times`, Crumb replaces the usual time of a known entry with the time of the file. It changes no other value, and adds 1 to the version. The report shows the number as `times_filled`.

An entry without a food key is not a candidate of the food search. But `search_food` shows it in `past_foods`, and you can log it again. See [Past foods](search.md#past-foods).

To add old entries through the API, see [Add many old entries](api.md#add-many-old-entries).

## Learned names

```sh
node src/transfer/transfer_command.ts learned <json>
```

The JSON file connects words to a food:

```json
{
  "dal": [
    {
      "food_key": "mydb:1",
      "corrected": true,
      "count": 4,
      "quantity": 1,
      "measure": "katori",
      "last_used": "2026-01-31T13:00:00Z"
    }
  ]
}
```

Only `food_key` is necessary. Set `corrected` to `true` if the user chose the food. Crumb skips a name with more than six words or with more than one food. The report shows the number of these names.

## Export

```sh
node src/transfer/transfer_command.ts export <folder>
```

| File         | Contents                                                                         |
| ------------ | -------------------------------------------------------------------------------- |
| `food.csv`   | The food entries, with the columns of the history import and `id`                |
| `daily.csv`  | The totals of each day, the water, the values that are missing and the status    |
| `crumb.json` | All data, with the deleted items and the restaurant menus. It contains no tokens |
| `images/`    | The images that are not deleted, as WebP files                                   |

`daily.csv` has the column `status` at the end. It shows the status that applies to the day. A day with a status has a row, also without food or water. A fast day has 0 for each nutrient.

`crumb.json` has `day_status`, with the stored status and its version for each day, also if the status does not apply now. A cleared status is `null`. A range goal has `amount_max`.

In `crumb.json`, a recipe has `links` and `import_key`, an ingredient has `group`, and `partial` names the values that are only a minimum. `daily.csv` shows a day with a partial value in the column for missing values. `food.csv` has them in the column `partial`.

In `crumb.json`, each food and water entry has [`made_by`](api.md#the-call-that-made-an-entry). Each ingredient and each food of a saved meal has [`estimate`](data-rules.md#name-and-estimate-of-a-line).

`entry_versions` in `crumb.json` has the old versions of each food and water entry, with their image IDs. `food.csv` has the column `time_assumed` at the end.

An export contains your full food history. Keep it in a safe location. An export is not a backup. To restore a server, use a [backup](../deploy/README.md#backup).
