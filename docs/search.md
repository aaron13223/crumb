# Search

## Order of the results

Crumb looks in the sources in this order:

1. Learned names and foods that the user logged before
2. Own foods, recipes and saved meals
3. Restaurant menus
4. The catalog

In each source, an exact name comes first. Then come the names that contain all the words. If Crumb finds no word match, it looks for names with similar letters. This search finds words with typing errors.

A plain food comes before a food with a brand, unless the request contains the brand. The file `data/synonyms.yaml` connects names such as "dahi" and "curd".

## When a match is sure

A match is sure only if all these conditions are true:

1. The food name or one of its other names has each word of the request.
2. The food name has no word that the request does not explain. Words such as "plain" and "fresh" are permitted.
3. If the food has a brand, the request contains the brand.
4. No other near match has a different kcal value.
5. The kcal value and the portion are known.
6. The food has no flag. An estimate or a match from similar letters is never sure.

If a match is not sure, `not_sure_because` gives the reasons. The client must then choose a candidate or ask the user.

"Sure" applies to the name of the food. The true portion of the user can be different from the usual weight.

## Learned names

When the user corrects a match, Crumb keeps the words and the food. The next search for the same words is sure.

## Portions

Crumb finds the weight of a unit in this order:

1. The unit weights of the food
2. The rules for one type of food in `data/portions.yaml`, for example one piece of roti
3. The general unit weights in the same file

A number without a unit means pieces, for example "10 almonds". The result shows the weight that Crumb assumed.

## Food flags

| Flag                   | Meaning                                                       |
| ---------------------- | ------------------------------------------------------------- |
| `dry_values`           | The values are for the raw, dry food, not for the cooked dish |
| `kcal_macros_disagree` | The kcal value does not agree with protein, carbs and fat     |

An estimated value is not a food flag. The log entry gets the flag `estimate`.
