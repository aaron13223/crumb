# API and MCP

The REST API and the MCP server use the same code. Only the REST API can upload images and add many old entries in one call. The server gives a full OpenAPI document at `/api/openapi.json`.

## Tokens

Send a token with each request: `Authorization: Bearer <token>`. A `read` token can read and search. A `write` token can also change data. Use a different token for each client.

## MCP

The URL is `/mcp`. The server uses the Streamable HTTP transport. This example shows a client configuration:

```json
{
  "mcpServers": {
    "crumb": {
      "type": "http",
      "url": "http://127.0.0.1:8484/mcp",
      "headers": {"Authorization": "Bearer <token>"}
    }
  }
}
```

## Functions

| MCP tool         | REST route                                     | Function                                 |
| ---------------- | ---------------------------------------------- | ---------------------------------------- |
| `search_food`    | `GET /api/foods/search`                        | Find foods                               |
| `get_item`       | `GET /api/items/{id}`, `GET /api/items`        | Read one item, or list one kind          |
| `log_food`       | `POST /api/log/food`                           | Log 1 to 15 foods                        |
| (none)           | `POST /api/log/import`                         | Add up to 500 old entries                |
| `log_water`      | `POST /api/log/water`                          | Log water                                |
| `update_entry`   | `PATCH /api/log/{id}`                          | Correct or move an entry                 |
| `copy_entries`   | `POST /api/log/copy`                           | Copy entries, a meal or a day            |
| `get_log`        | `GET /api/log`                                 | Read days, totals, goals and averages    |
| `get_metrics`    | `GET /api/metrics`                             | Read the figures of a period             |
| `set_day`        | `PUT /api/days/{food_day}`                     | Set or clear the status of a day         |
| `save_food`      | `POST /api/foods`, `PATCH /api/foods/{id}`     | Save an own food                         |
| `save_recipe`    | `POST /api/recipes`, `PATCH /api/recipes/{id}` | Save a recipe                            |
| `save_meal`      | `POST /api/meals`, `PATCH /api/meals/{id}`     | Save a meal                              |
| `save_menu_item` | `PUT /api/menu-items`                          | Save a restaurant menu item              |
| `set_goal`       | `GET /api/goals`, `PUT /api/goals`             | Read or set the daily goals              |
| `save_settings`  | `GET /api/settings`, `PUT /api/settings`       | Read or set the meal times and food day  |
| (none)           | `POST /api/images`, `PATCH /api/images/{id}`   | Add an image, or change its caption      |
| (none)           | `GET /api/images/{id}`                         | Read an image file                       |
| `delete_item`    | `DELETE /api/items/{id}`                       | Delete an item                           |
| `restore_item`   | `POST /api/items/{id}/restore`                 | Bring back a deleted item                |
| `list_sources`   | `GET /api/sources`                             | Read the food sources and their licenses |

The answer of `search_food` also has `past_foods`, the matching foods of the log. See [Past foods](search.md#past-foods).

`GET /health` shows if the server runs and if it has a catalog. It is the only route without a token.

## Instructions for an AI agent

[`skills/food-log/SKILL.md`](../skills/food-log/SKILL.md) is a starter skill. It tells an agent how to divide a message into foods, search, examine the result and log it. It also tells the agent when to ask the user. Copy the folder into the skill folder of your agent. Then change it for your user.

The tool descriptions contain the most important rules. Thus an agent without the skill can also use the tools.

In a test with 219 foods, a small model with this method found the correct food for 96%. When it used the first result of each search, it found 93%. When Crumb received the undivided text of a short request, it found 83%.

## Log a food

1. Send the words of the user with an amount and a unit.

   ```sh
   curl -X POST http://127.0.0.1:8484/api/log/food \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -d '{"items": [{"words": "banana", "amount": 1}]}'
   ```

2. Read `logged` in the answer. If it is `true`, the answer has the entries and the day total.
3. If it is `false`, Crumb wrote nothing. Choose a `food_key` from the candidates of each item that is not sure.
4. Send all items again. Send `words` and `food_key` together. Then Crumb learns the name.

`words` and `exact_words` are fields of an item. If `exact_words` is outside `items`, Crumb refuses the call and writes nothing.

If an item has `words`, Crumb learns `words`. It keeps `exact_words` with the entry, for example the full message of the user. If an item has `food_key` and `exact_words` but no `words`, Crumb learns `exact_words`. The usual conditions for a sure match then apply.

If you send only `words`, Crumb can read an amount from them, for example "2 katori dal". If you send a `food_key`, also send `amount` and `unit`. Crumb does not read an amount from the words then.

The call can have `food_day`, `eaten_at` and `meal`. Each item can also have its own:

- An item with its own `food_day` or `eaten_at` takes no day, time or meal from the call.
- An item with only `meal` takes the day and the time from the call.

Thus one call can log the dinner of yesterday and the breakfast of today. `days` in the answer has the total of each day that changed. `item_assumed` shows what Crumb assumed for each item.

### Log a stated kcal

The user can state the kcal of a known food, for example "the sandwich was 852 kcal". Send `scale_to_kcal` with a `food_key` or `words`:

```json
{
  "items": [{"food_key": "own:abc123", "unit": "piece", "scale_to_kcal": 852}]
}
```

- Crumb calculates the amount and scales all nutrients. The kcal of the entry is then exactly the stated value.
- `unit` is the unit of the calculated amount. Without `unit`, the amount is in grams or servings, as the values of the food are.
- Do not send `amount`, `grams`, `nutrients` or `changes` in the same item.
- For a saved meal, Crumb scales each food by the same factor.
- Crumb does not learn the calculated amount as the usual amount.
- If the kcal of the food is 0, partial or not known, Crumb gives the error `invalid_input` and writes nothing. This applies also to a recipe with an ingredient without kcal. Send `nutrients` with the values that you know.

`nutrients: {"kcal": 852}` is different. It changes only the kcal, and the other values stay as they are for the amount.

`update_entry` also accepts `scale_to_kcal`. It scales the amount and all nutrients of the entry, also if the entry has no `food_key`. If the entry has a stated kcal and old values for the other nutrients, send `food_key` too. Crumb then calculates all values again from the food.

### Mark an estimate

Send `estimate: true` in an item if the values are an estimate. The entry then has the flag `estimate`. `estimate: false` removes the flag.

- The value that you send wins over the mark of the food. Without it, the food decides.
- For a saved meal, it applies to each entry.
- The lines of recipes and saved meals have [their own mark](data-rules.md#name-and-estimate-of-a-line).
- `update_entry` and the import also accept `estimate`. An edit keeps the flag, but if it changes the food, the new food decides.
- Water has no estimate mark.

### Change a quantity

`update_entry`, an edit with `save_recipe` or `save_meal`, and `changes.set` use [one rule](data-rules.md#a-new-quantity-of-the-same-food) for a new quantity. With a `food_key`, `update_entry` calculates from that food. In a line, only a different `food_key` does this.

### Entries of one item

`log_group` is the same for all entries of one logged item, for example the foods of a saved meal. `logged_from` is the ID of that saved meal, or `null`.

### The call that made an entry

Each food and water entry has `made_by`: `{"repeat_key": "...", "item": 0}`, or `null`.

- `repeat_key` is the [repeat key](#repeated-calls) of the call that made the entry.
- `item` is the position in `items` or `entries`, from 0. It is 0 for `log_water` and for a copy with `entry_id`. It is `null` for a copy of a day or a meal.
- `made_by` is `null` without a repeat key, for an import, and for an entry from before version 0.11.0.
- An edit and `to_version` do not change it. A copy gets the key of its own call.

## Copy entries

`copy_entries` and `POST /api/log/copy` take one of `entry_id`, `from_day` or `entries`. `entry_id` copies the present version of one entry.

### Copy exact versions

`entries` is a list of 1 to 50 versions of food and water entries:

```json
{
  "entries": [
    {"id": "<id of an entry>", "version": 2},
    {"id": "<id of a water entry>", "version": 1}
  ],
  "to_day": "2026-01-31"
}
```

- Each `id` can be in the list only one time. `to_day`, `to_meal`, `eaten_at` and `repeat_key` can go with it.
- Crumb copies exactly that version, also if the entry changed, moved or was deleted later.
- Crumb refuses a version that is deleted. Send the version before it.
- A version that does not exist gives `not_found`. Crumb has no [old versions](#go-back-to-an-old-version) of changes before version 0.10.0.
- A copy has the images of its version. Deleted and removed images give the same `notes` as `to_version`.
- A copy keeps `logged_from` and the flags. Entries of one old `log_group` get one new group.
- If one entry has an error, Crumb copies nothing.

### Times of copies

A copy of a full day keeps the clock time of each food and water entry. If this time is later than now on the present day, the copy gets the present time. If you send `eaten_at`, each food gets that time. An entry with a [usual time](data-rules.md#the-usual-time) gets the usual time of the new day and meal.

A copy with `entry_id` or `entries`, or a copy of one meal, to the present day gets the present time. For a different day, it gets the usual time.

## Meal subtotals

Each day in the answer of `get_log` has `meals`, with the nutrients and the first and last time of each meal. A snack before a meal and a snack after it are two blocks. If Crumb knows no time of a meal, the first and last time are `null`. A [usual time](data-rules.md#the-usual-time) is not a known time. A filter does not change the subtotals.

## Goals and day status

`set_goal` and `PUT /api/goals` accept up to 10 goals. The answer has the goals of today in `goals`, and all dated goals in `history`.

```json
{
  "goals": [
    {"metric": "protein_g", "kind": "minimum", "amount": 80},
    {"metric": "kcal", "kind": "range", "amount": 1800, "amount_max": 2200}
  ]
}
```

Without `start_date`, a goal starts today. To stop a goal, send `amount: null`. [Data rules](data-rules.md#goals) describes the goal kinds.

A call without goals changes nothing and reads the goals. The MCP tool `set_goal` must have a `write` token, also for this call. A `read` token can use `GET /api/goals`.

`PUT /api/days/2026-01-31` sets the status of that day:

```json
{"status": "fast"}
```

The values are `complete`, `incomplete`, `fast` and `null`. `null` clears the status. The answer has the status that applies, its new `version` and the number of food entries. [Data rules](data-rules.md#day-status) gives the conditions.

## Metrics of a period

`get_metrics` and `GET /api/metrics` give the figures of a period. [Data rules](data-rules.md#which-days-count) tells you which days and values count.

```sh
curl -H "Authorization: Bearer <token>" \
  "http://127.0.0.1:8484/api/metrics?from=2026-01-01&to=2026-01-28&nutrients=kcal,protein_g&compare=previous"
```

- The default for `to` is yesterday. The default for `from` gives 7 days that end on `to`.
- `nutrients` has 1 to 12 names, for example `kcal`, `protein_g`, `iron_mg` or `water_ml`. REST takes a list with commas, and permits spaces after them. Without `nutrients`, you get the main nutrients, water and the nutrients with goals.
- `entries_without_value` also counts the entries with a [partial](data-rules.md#unknown-values) value.
- For each nutrient, the answer has `days_used`, `mean`, `median`, `sd`, `at_least` and the goal results.
- A name that no entry of the log has gives `null`, also on a fast day. Examine the spelling.
- It can also have `energy_percent` (protein, carbs, fat and saturated fat) or `per_1000_kcal` (fibre).
- `log_start` has `food` and `water`: the first day with an entry that is not deleted, or `null`. It does not depend on the period.
- `days` shows the number of days that count, the days that do not count with the reason, and `check_days`.
- `compare=previous` compares with the same number of days directly before `from`. `too_few_days` is `true` if one period has fewer than 14 days in the average of that nutrient.

`group_by` splits the period by `day`, `week`, `month`, `weekday` or `meal`. Each group has only `mean` and `days_used` for each nutrient. The mean of a meal uses only the days with that meal. Water has no meal, so its mean is `null` there. You cannot use `compare` with `group_by`.

`group_by=food` gives the foods that give one nutrient. Send exactly one nutrient, not `water_ml`. `limit` sets the number of foods, with a default of 10 and a maximum of 62.

```sh
curl -H "Authorization: Bearer <token>" \
  "http://127.0.0.1:8484/api/metrics?nutrients=sodium_mg&group_by=food&limit=5"
```

A period can have at most 366 days, and a result at most 62 groups. A group without a day that counts is not in the result and not in this limit. If there are more groups, use `week` or `month`.

## Add many old entries

`POST /api/log/import` adds up to 500 food and water entries in one call. There is no MCP tool for it.

```json
{
  "dry_run": true,
  "entries": [
    {
      "client_id": "old-log-1",
      "food_day": "2026-01-31",
      "meal": "lunch",
      "name": "Tomato soup",
      "nutrients": {"kcal": 90}
    },
    {
      "client_id": "old-log-2",
      "eaten_at": "2026-01-31T14:00:00+05:30",
      "water": {"amount": 1, "unit": "glass"}
    }
  ]
}
```

- `client_id` is your own ID of the entry. If you send the same entry again, the status is `already_there`, also if the entry is deleted. If the contents are different, the entry has an error.
- `food_day` or `eaten_at` is necessary. If a food has no `eaten_at`, `meal` is also necessary. The entry then gets the [usual time](data-rules.md#the-usual-time) of the meal.
- The food fields are the same as in `log_food`, also `scale_to_kcal`. At most 50 entries can have `words` without a `food_key`, because each search takes time.
- Crumb writes all entries or none. The answer shows all problems together, with at most three candidates for each entry that is not sure.
- `dry_run: true` gives the same report and writes nothing.
- Crumb learns names from this call only with `learn: true`.

The server does not answer other requests while it does the import. In a test, 500 entries with 50 searches took approximately 1.5 seconds.

## Import recipes

Send each recipe to `POST /api/recipes` with your own ID in `import_key`:

```json
{
  "import_key": "old-notes-1",
  "name": "Vegetable wrap",
  "servings": 2,
  "source_url": "https://example.com/wrap",
  "links": [{"url": "https://example.com/video", "title": "Video"}],
  "ingredients": [
    {"name": "Beans", "group": "Filling", "nutrients": {"kcal": 300}},
    {"name": "Yogurt", "group": "Dip"}
  ]
}
```

- If a recipe has this key, Crumb writes nothing. The answer has that recipe and `already_there: true`.
- This applies also if the user changed or deleted the recipe. Crumb does not compare the contents.
- To change an imported recipe, send its `id` and `version` without `import_key`.
- A copy of a recipe has no import key.
- An ingredient without a kcal value makes the kcal of the recipe [partial](data-rules.md#unknown-values).
- `GET /api/items?list=recipe` gives the recipes with their groups, links and partial values. A `read` token is sufficient.

The MCP tool `save_recipe` has the same fields.

## Images

A recipe, an own food, a saved meal and a food entry can have up to ten images.

1. Send the bytes of a JPEG, PNG or WebP file. The maximum is 10 MB and 50 megapixels.

   ```sh
   curl -X POST http://127.0.0.1:8484/api/images \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: image/jpeg" \
     --data-binary @photo.jpg
   ```

2. Send the `id` of the answer in `image_ids` when you save or log an item. An AI agent can also send `image_ids`, but it cannot upload a file through MCP.

- `image_ids` is the full list in order. The first image is the cover. To remove or move an image, send the new list. Without `image_ids`, nothing changes.
- In `log_food`, the images of the call go to all its entries. The images of an item go to the entries of that item.
- `GET /api/images/{id}` gives a WebP file of at most 2048 pixels. With `?size=preview`, it gives a file of at most 400 pixels. Each request must have a token.
- To send an upload again, use the same `Idempotency-Key` header. See [Repeated calls](#repeated-calls).
- `PATCH /api/images/{id}` changes the caption. `DELETE` and `POST /api/images/{id}/restore` work as for other items.

[Data rules](data-rules.md#images) tells you how Crumb keeps the images.

## Sort and filter a list

`get_item` with `list` can sort own foods, recipes and saved meals. The values of `sort` are `name`, `newest`, `last_eaten` and `most_eaten`. For recipes, `tag` gives only the recipes with that tag.

Each of these items has `times_logged` and `last_logged`. `last_logged` is the time when you last ate it, or the food day if the time is not known.

## Food keys

| Key                                          | Item                   |
| -------------------------------------------- | ---------------------- |
| `<database>:<id>`, for example `usda:173944` | A food in the catalog  |
| `own:<id>`                                   | An own food            |
| `recipe:<id>`, `meal:<id>`                   | A recipe, a saved meal |
| `menu:<restaurant>/<item>/<size>`            | A size of a menu item  |

The key of a USDA food can change in a new release. The old key then finds the same food. See [Food sources](food-sources.md#usda).

## Repeated calls

Send `repeat_key` in the body, or the `Idempotency-Key` header with REST. Use a new unique key for each new action, for example a UUID. Send the same key only to send that action again. A key has 1 to 200 characters and does not expire.

- With the same key and the same content, Crumb gives the first answer again and writes nothing. This applies also if the item changed or was deleted after that.
- With the same key and different content, or for a different call, Crumb gives the error `repeat_conflict`.
- If Crumb gives an error, or if `logged` is `false`, you can use the key again.

These calls accept a key:

- `log_food`, `log_water`, `update_entry` and `copy_entries`
- `save_food`, `save_recipe` and `save_meal`
- `set_day`, `delete_item` and `restore_item`
- `POST /api/images`, only with the header

Menu items refuse a key. `POST /api/log/import` uses `client_id`, and `save_recipe` also has `import_key`. The other calls ignore a correct header. Each REST route refuses an empty header, or one with more than 200 characters.

For an image, Crumb compares the bytes. A repeat gives the present data of the image, also if the image is deleted. If Crumb removed the image, the same key uploads it again.

## Versions

Two clients can change the same item. Send `version` with a change, and Crumb refuses the change if the item is not the one that you read.

- Entries, water, own foods, recipes and saved meals have a `version`. Each edit, delete and restore adds 1.
- If you send an old `version`, Crumb gives the error `version_conflict` and writes nothing. `details.version` has the present version. Read the item again.
- `version` is necessary only to edit a recipe or a saved meal. Without it, the other changes always apply.
- For `DELETE /api/items/{id}` and `POST /api/items/{id}/restore`, send it in the query: `?version=3`.
- If an item is already deleted or already restored, the answer has `changed: false`, also with an old version.
- Images and menu items have no version and refuse it.

For a day status, send the `status_version` of the day as `version` in `set_day`. A day that never had a status has the version 0. `get_log` also lists a day without food and water if its status was cleared.

### Go back to an old version

`update_entry` with `to_version` brings back the content and the images of an old version:

```json
{"to_version": 2, "version": 5}
```

- Only `id`, `version` and `repeat_key` can go with it.
- It is a normal change. It adds 1 to the version, and you can go back from it.
- If the entry is deleted, restore it first.
- If an image of the old version is deleted, Crumb links it, but it stays hidden until you restore it. If Crumb removed the image, the entry does not get it. `notes` tells you this.
- It does not change a food name that Crumb learned from the edit.
- Crumb has old versions only of changes that you made with version 0.10.0 or later.

## Clients that work offline

A client can keep changes and send them days later. Obey these rules:

1. Give each action its own repeat key when the user does it. Keep the key until you have an answer.
2. Send `food_day` and `eaten_at` with each entry. Send `meal` with each food, and `to_day` with each copy. If the user gives no time, send the time when the user logged the food. Crumb only knows when the call arrives.
3. If the item has a version, send it with each edit, delete and restore. Send the `status_version` with a day status.
4. Send the calls in the order of the actions.
5. If you get `version_conflict`, read the item again. Then ask the user.
6. If you lose an answer, you can find your entries in the log with [`made_by`](#the-call-that-made-an-entry).
7. Upload a photo directly before the entry that uses it. Crumb removes an image that no item uses after 24 hours.

`GET /api/settings` gives `time_zone`, `glass_ml` and `bottle_ml` with the meal times. These three are read only, because the server configuration sets them.

## Errors

A REST error has this form:

```json
{"error": {"code": "not_found", "message": "...", "details": null}}
```

An MCP error is a tool result with `isError`. The message tells the client how to correct the call.

| Code               | HTTP status | Meaning                                           |
| ------------------ | ----------- | ------------------------------------------------- |
| `invalid_input`    | 400, 415    | The input is not correct                          |
| `not_found`        | 404         | The item does not exist                           |
| `deleted`          | 409         | The item is deleted                               |
| `version_conflict` | 409         | A different client changed the item               |
| `repeat_conflict`  | 409         | The key has different content or a different call |
| `slug_conflict`    | 409         | A different item has this slug                    |
| `yield_required`   | 422         | The recipe has no servings or cooked weight       |
| `circular_recipe`  | 422         | The recipe contains itself                        |
| `meal_required`    | 422         | The entry has no time. Send the meal              |
| `use_log_water`    | 422         | Log plain water with the water function           |
| `unknown_unit`     | 422         | The food does not have this unit                  |
| `catalog_missing`  | 503         | There is no catalog. Build it first               |

Before the request gets to Crumb, the server can also give these errors:

- `unauthorized` (401): the token is missing or incorrect.
- `forbidden` (403): the route must have a `write` token.
- `invalid_host`, `invalid_origin` (403): the server does not permit the `Host` or the `Origin`.
- `not_found` (404): there is no such route.
- `payload_too_large` (413): the body is too large.

The code `internal_error` (500) shows an unexpected error. Read the server log.
