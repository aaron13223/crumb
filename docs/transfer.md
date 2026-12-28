# Import and export

Run these commands in the project folder. Make a backup before an import.

## Food history

```sh
node src/transfer/transfer_command.ts history <csv> [--dry-run] [--skip-bad]
```

The first row of the CSV file has the column names. Each other row is one food entry.

| Column                                      | Contents                                                     |
| ------------------------------------------- | ------------------------------------------------------------ |
| `date`                                      | The food day, as `YYYY-MM-DD`. This column is necessary      |
| `meal`                                      | `breakfast`, `lunch`, `snack` or `dinner`. Necessary         |
| `name`                                      | The name of the food. This column is necessary               |
| `record_id`                                 | An ID that is different for each row. Necessary              |
| `brand`                                     | The brand. Crumb adds it to the name                         |
| `quantity`, `unit`, `grams`                 | The amount                                                   |
| `kcal`                                      | The kcal value of the full amount                            |
| `protein`, `carbs`, `fat`, `fibre`, `sugar` | Grams in the full amount                                     |
| `sodium`                                    | Milligrams in the full amount                                |
| `micros`                                    | A JSON object with numbers                                   |
| `food_ref`                                  | A [food key](api.md#food-keys). Crumb ignores other contents |
| `words` or `item_words`                     | The words of the user                                        |
| `flags`                                     | A list of texts, for example `["estimate"]`                  |
| `source`                                    | The name of the old log. Crumb keeps it as a flag            |

- If you do not know a value, leave the cell empty. Do not write 0.
- With `--dry-run`, Crumb shows the report but writes nothing. The report has the day totals before and after the import.
- If a row is not correct, Crumb writes no rows. With `--skip-bad`, Crumb writes the other rows.
- If you import the same file again, Crumb does not add the entries again. It uses `record_id` to find them.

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
| `food.csv`   | The food entries, with the columns of the history import, `id` and `eaten_at`    |
| `daily.csv`  | The totals of each day, the water, and the values that are missing               |
| `crumb.json` | All data, with the deleted items and the restaurant menus. It contains no tokens |

An export contains your full food history. Keep it in a safe location. An export is not a backup. To restore a server, use a [backup](../deploy/README.md#backup).
