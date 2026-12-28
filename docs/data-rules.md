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

The food day can be different from the calendar date. For example, a snack at 01:30 can be part of the day before.

- The client can send `food_day`, `eaten_at` and `meal`. These values always win.
- Without `food_day`, Crumb uses `eaten_at` and the start of the food day.
- Without `eaten_at`, Crumb uses the current time for today. For a different day, the time stays blank.
- Without `meal`, Crumb uses the meal times. If the entry has no time, `meal` is necessary.
- The result shows each value that Crumb assumed.
- A new time does not move an entry to a different day. Send `food_day` to move it.

### Settings of the user

`save_settings` or `PUT /api/settings` changes these settings. An empty call of `save_settings` shows them. A change applies immediately, to new entries only.

- `day_start` is the local time when a new food day starts. The default is `00:00`. With `04:00`, a snack at 01:30 is part of the day before.
- `meal_times` is the full list of meal starts. The last meal of the list continues past midnight until the first start. Only snack can have more than one start.

These are the default meal times:

| Start | Meal      |
| ----- | --------- |
| 00:00 | Snack     |
| 05:00 | Breakfast |
| 11:00 | Lunch     |
| 16:00 | Snack     |
| 19:00 | Dinner    |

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

## Use counts

- `times_logged` counts each logged item once, also if it made several entries. Deleted entries do not count.
- Crumb counts the uses of a saved meal from version 0.4.0. Older entries do not show which saved meal they came from.

## Images

- Crumb turns the picture the correct way and makes it smaller. It keeps no metadata, thus no location and no camera data. It does not keep the original file.
- A copy of an entry has the same images. The entry of a logged recipe does not get the images of the recipe.
- Crumb removes an image that no item uses after 24 hours. It removes a deleted image after 30 days.
- An image of a deleted item stays, because you can restore the item.

## Water

- Only plain water is in the water log. Tea, milk and other drinks are food.
- The amount can be in ml, litres, glasses or bottles. The settings give the size of a glass and a bottle.

## Goals

- A goal is a target, a minimum or a maximum for one nutrient or for water.
- Each goal has a start date. A new goal does not change the days before that date.

## Averages

An average uses only the days with food in the log. The result shows the number of these days. A week starts on Monday.
