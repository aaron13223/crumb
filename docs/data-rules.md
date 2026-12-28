# Data rules

## Unknown values

- `null` means "not known". It does not mean 0.
- A total adds only the known values. The result shows which entries have missing values. Such a total is a minimum.
- If no entry has a value, the total is `null`.

## Log entries

- An entry keeps a copy of the name, the amount and the nutrients. A change of the catalog, a menu or a recipe does not change it.
- A stated value always wins. For example, the user can read the kcal value on a package.
- A deleted entry stays in the database. You can restore it with the same ID.

## Food day, time and meal

The food day can be different from the calendar date. For example, a snack at 01:30 can be part of the day before. The client decides, because the client knows the user.

- The client can send `food_day`, `eaten_at` and `meal`. Crumb uses these values.
- Without `food_day`, Crumb uses the calendar date of `eaten_at` in the time zone of the settings.
- Without `eaten_at`, Crumb uses the current time for today. For a different day, the time stays blank.
- Without `meal`, Crumb uses the hour. If the entry has no time, `meal` is necessary.
- The result shows each value that Crumb assumed.
- A new time does not move an entry to a different day. Send `food_day` to move it.

| Hour          | Meal      |
| ------------- | --------- |
| 05:00 - 10:59 | Breakfast |
| 11:00 - 15:59 | Lunch     |
| 16:00 - 18:59 | Snack     |
| 19:00 - 23:59 | Dinner    |
| 00:00 - 04:59 | Snack     |

## Own foods

An own food has nutrients for 100 g or for one serving. It can also have a brand, other names, unit weights and a source.

To correct a food from the catalog, call `save_food` with these fields:

- `copy_from` and `replaces`, each with the key of the catalog food
- The correct values
- `flags: []`, if the food had a flag and its values are now correct

The search, the learned names and a recipe refresh then use the own food. If you delete the own food, the catalog food returns. Only one own food can replace a catalog food. If you log the key of the catalog food, Crumb logs the catalog food.

## Recipes

- A recipe must have a name and one ingredient. Steps, times, servings and the cooked weight are optional.
- Each ingredient keeps a copy of its nutrients. `refresh_nutrients` gets the new values and shows the differences. `not_refreshed` shows each ingredient whose food is missing or deleted. It keeps its old values.
- Each recipe has a version number. An edit of an old version is an error. Thus one client cannot remove the changes of a different client.
- To log a recipe, use servings or cooked grams. If the recipe has none of these values, Crumb gives an error and does not guess.
- One log call can remove, change or add ingredients. The recipe does not change.
- A recipe can contain a different recipe. It cannot contain itself.

## Saved meals

A saved meal is a list of foods with amounts, for example a usual breakfast. When you log it, each food becomes one entry. Thus you can correct each food alone.

## Water

- Only plain water is in the water log. Tea, milk and other drinks are food.
- The amount can be in ml, litres, glasses or bottles. The settings give the size of a glass and a bottle.

## Goals

- A goal is a target, a minimum or a maximum for one nutrient or for water.
- Each goal has a start date. A new goal does not change the days before that date.

## Averages

An average uses only the days with food in the log. The result shows the number of these days. A week starts on Monday.
