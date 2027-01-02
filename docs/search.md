# Search

## Order of the results

Crumb looks in all the sources and then puts the results in this order:

1. Learned names
2. Foods with the exact name
3. Foods that the user logged before
4. Own foods, then recipes, saved meals, restaurant menus and the catalog

If two foods of the catalog are an equal match, the order in `sources.yaml` decides. Two foods are equal if they agree in these points: exact name, extra words, brand, and a known kcal value.

If the request is an exact name of two foods from one source with an equal rank, the food with more names comes first. A usual food has more names than a rare one.

If an own food replaces a catalog food, the search gives the own food. The log history of the two foods counts together.

A plain food comes before a food with a brand, unless the request contains the brand. The file `data/synonyms.yaml` connects names such as "dahi" and "curd".

## Amounts and spelling

Crumb reads an amount and a unit from the request. It uses the units in `data/portions.yaml`. It removes the amount, the unit and filler words from the word match. If a food name explains the full request, that food stays first. A number can be part of a product name, for example "7 up".

If no food name explains the full request, Crumb searches with the other words. A size word such as "large" does not make a different food win.

Crumb repairs spelling in three cases. The cases are no word match, unexplained words in the best word match, or a rare request word in the catalog. Crumb repairs one word at a time and keeps the correct words. A good word match stays before a repaired match. A repaired match is never sure.

Crumb does not repair a word that is very different from the catalog word. For example, this can occur with a brand name. The client must then correct the spelling and search again. [Past foods](#past-foods) accepts more differences, but only for foods in the log.

Crumb also searches a joined or split form of the request. It does this only when no food name explains the full request. It uses words that the catalog has. A food that explains the full request comes before a food with extra words.

If the last word is not a full word with a good match, Crumb treats it as the start of a word. Crumb puts a plain, short, unbranded and well-known food first. A full word with a good match stays first. A match by the start of a word is never sure. This function finds only foods in the catalog.

## When a match is sure

A match is sure only if all these conditions are true:

1. The food name or one of its other names has each word of the request.
2. The food name has no word that the request does not explain. Words such as "plain" and "fresh" are permitted.
3. If a food from the catalog or a menu has a brand, the request contains the brand.
4. No other near match has a different kcal value.
5. The kcal value and the portion are known.
6. The food has no flag. An estimate, a repaired match or a word-beginning match is never sure. But your own recipe or saved meal with an estimated line can be sure.
7. No own food replaces the food. This applies only if the request does not permit own foods.

Condition 4 has an exception for a first food that has the exact name, a rank and no brand. Crumb then ignores the catalog foods from later sources in `sources.yaml`. The exception does not apply if the request is the main name of the near match, but only another name of the first food.

If Crumb removed an amount, a unit or a size word from the request, the main food name must explain the other words.

Crumb treats a joined or split form as the words of the request. A request of one word with three or four letters must not match only a rare name word.

If a match is not sure, `not_sure_because` gives the reasons. The client must then choose the correct candidate. If there is none, the client corrects the spelling or the name, and searches again. If the candidates are varieties with almost equal kcal, the client logs the plainest one. The client asks the user only if it cannot know the food.

"Sure" applies to the name of the food. The true portion of the user can be different from the usual weight.

## Learned names

When the client sends `words` and `food_key` together, Crumb keeps the words and the food. It does not learn `exact_words` then, because that can be a full message. The next search for the same words gives this food first. Conditions 1 to 4 do not apply to it. Thus the match is sure if the kcal value and the portion are known and the food has no flag.

## Past foods

`past_foods` in the answer has at most five foods of the log that match the request. It also finds entries without a food key, for example from an imported history.

- Each request word must be in the name, the brand or one of the other names of the food.
- If no food has all the words, Crumb accepts a similar spelling. Then `match` is `typo`. Double letters and letters with a similar sound are equal, for example "g" and "k". A long word can also have one incorrect letter.
- Entries with the same food key are one food. Entries without a food key are one food if they have the same name.
- An exact name comes first, and then the food with the most uses. The values are those of the newest entry.
- `past_foods` does not change `sure` or `candidates`.
- With `kinds`, the list has only foods with a food key of these kinds.

If `food_key` is not `null`, use it in `log_food`. If it is `null`, log the food again with `copy_entries` and `entry_id`. To change the amount of the copy, use `update_entry` with `amount` or `scale_to_kcal`.

## Portions

Crumb finds the weight of a unit in this order:

1. The unit weights of the food
2. The rules for one type of food in `data/portions.yaml`, for example one piece of roti. Crumb compares the main name first, and then the other names.
3. The general unit weights in the same file

A number without a unit means pieces, for example "10 almonds". The result shows the weight that Crumb assumed.

If there is no amount and no unit, Crumb uses the usual unit of the food. If one piece is less than 20 g, Crumb uses a serving, plate, bowl, katori, cup or handful, if the food has one.

If Crumb does not know the weight of one piece, or of a small, medium or large one, the weight and the nutrients are `null`. The portion is then not known, and `log_food` does not log the food. Send the weight in `grams`.

If the client sends no amount and unit, Crumb uses the amount from the request. If the client sends an amount or a unit, Crumb does not use the amount or the unit from the request. A protein value at the end of the request, for example "35g protein", is not an amount.

## Food flags

| Flag                   | Meaning                                                       |
| ---------------------- | ------------------------------------------------------------- |
| `dry_values`           | The values are for the raw, dry food, not for the cooked dish |
| `kcal_macros_disagree` | The kcal value does not agree with protein, carbs and fat     |
| `incomplete_nutrition` | A part of the recipe or saved meal has no known kcal value    |

A [food file](food-sources.md#food-file) can also have its own flags.

A log entry has `incomplete_nutrition` only if its own kcal is not complete.

An estimated value is not a food flag. The log entry gets the flag `estimate`.
