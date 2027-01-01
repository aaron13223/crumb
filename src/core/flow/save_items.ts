/** @fileoverview Saves own foods, recipes and saved meals with their images. */
import type {OwnFood, SaveFoodInput} from '../../schemas/foods.ts';
import type {
  SavedMeal,
  SaveMealInput,
  SaveRecipeInput,
  SaveRecipeOutput,
} from '../../schemas/recipes.ts';
import type {CrumbDeps} from './flow_types.ts';
import {copyOrSetImageIds, fillImageItem, setImageIds} from './image_links.ts';

/** Saves an own food and its image links in one transaction. */
export function saveFood(deps: CrumbDeps, input: SaveFoodInput): OwnFood {
  return deps.repeatKeys.run('save_food', input.repeat_key, input, () => {
    const saved = deps.foods.save(input);
    if (input.copy_from !== undefined && input.copy_from.startsWith('own:')) {
      copyOrSetImageIds(deps, input.copy_from, saved.id, input.image_ids);
    } else {
      setImageIds(deps, saved.id, input.image_ids);
    }
    return fillImageItem(deps, saved);
  });
}

/** Saves a recipe and its image links in one transaction. */
export function saveRecipe(
  deps: CrumbDeps,
  input: SaveRecipeInput,
): SaveRecipeOutput {
  return deps.repeatKeys.run('save_recipe', input.repeat_key, input, () => {
    const output = deps.recipes.save(input);
    const target = output.recipe;
    if (output.already_there) {
      return {...output, recipe: fillImageItem(deps, target)};
    }
    if (input.copy_from !== undefined) {
      copyOrSetImageIds(deps, input.copy_from, target.id, input.image_ids);
    } else {
      setImageIds(deps, target.id, input.image_ids);
    }
    return {...output, recipe: fillImageItem(deps, target)};
  });
}

/** Saves a saved meal and its image links in one transaction. */
export function saveMeal(deps: CrumbDeps, input: SaveMealInput): SavedMeal {
  return deps.repeatKeys.run('save_meal', input.repeat_key, input, () => {
    const saved = deps.meals.save(input);
    if (input.copy_from !== undefined) {
      copyOrSetImageIds(deps, input.copy_from, saved.id, input.image_ids);
    } else {
      setImageIds(deps, saved.id, input.image_ids);
    }
    return fillImageItem(deps, saved);
  });
}
