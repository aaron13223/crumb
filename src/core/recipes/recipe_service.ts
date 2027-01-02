/** @fileoverview Recipes: create, edit, copy, scale, log, remove and restore. */
import type Database from 'better-sqlite3';
import type {FoodKind, Nutrients} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {
  Ingredient,
  IngredientInput,
  NotRefreshed,
  NutrientChange,
  Recipe,
  SaveRecipeInput,
  SaveRecipeOutput,
  RecipeLink,
  Scale,
} from '../../schemas/recipes.ts';
import {recipeSchema} from '../../schemas/recipes.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {
  FindQuery,
  FoodLookup,
  PortionService,
  Replacements,
} from '../contracts/food_lookup.ts';
import type {
  ListQuery,
  Page,
  RecipeLogRequest,
  RecipeLogResult,
  RecipeService,
} from '../contracts/items.ts';
import type {Clock} from '../contracts/platform.ts';
import {newId} from '../db/ids.ts';
import {checkVersion} from '../db/versions.ts';
import {SqliteUsage} from '../history/usage.ts';
import {
  INCOMPLETE_NUTRITION,
  isIncompleteValue,
  scaleNutrients,
  sumNutrients,
  unknownNutrients,
} from '../nutrition/nutrients.ts';
import {listTextMatches, matchItems} from '../text/match.ts';
import {
  IngredientLines,
  cloneIngredient,
  hasEstimate,
  ingredientFromRow,
  scaleIngredient,
} from './ingredient_lines.ts';
import type {IngredientRow} from './ingredient_lines.ts';

interface RecipeRow {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly aliases_json: string;
  readonly steps_json: string;
  readonly prep_min: number | null;
  readonly cook_min: number | null;
  readonly servings: number | null;
  readonly cooked_grams: number | null;
  readonly tags_json: string;
  readonly notes: string | null;
  readonly source_url: string | null;
  readonly links_json: string;
  readonly import_key: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

const SELECT_RECIPE = `
  SELECT id, version, name, aliases_json, steps_json, prep_min, cook_min,
         servings, cooked_grams, tags_json, notes, source_url, links_json,
         import_key, created_at, updated_at, deleted_at
  FROM recipes
`;

function parseStrings(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function parseLinks(json: string): RecipeLink[] {
  return recipeSchema.shape.links.parse(JSON.parse(json));
}

function totalMinutes(
  prepMin: number | null,
  cookMin: number | null,
): number | null {
  if (prepMin === null && cookMin === null) return null;
  return (prepMin ?? 0) + (cookMin ?? 0);
}

function isRecipeId(id: string): boolean {
  return id.startsWith('recipe:') && id.length > 'recipe:'.length;
}

function requireRecipeId(id: string, field: string): void {
  if (!isRecipeId(id)) {
    throw new CrumbError(
      'invalid_input',
      `${field} must be a recipe ID like recipe:abc, got "${id}".`,
    );
  }
}

function requireRecipeName(name: string): void {
  if (name.trim() === '') {
    throw new CrumbError('invalid_input', 'A recipe must have a name.');
  }
}

function tagMatches(tags: readonly string[], wanted: string): boolean {
  const target = wanted.trim().toLowerCase();
  return tags.some(tag => tag.trim().toLowerCase() === target);
}

function recipeTargets(lines: readonly Ingredient[]): string[] {
  const targets: string[] = [];
  for (const line of lines) {
    if (line.food_key !== null && line.food_key.startsWith('recipe:')) {
      targets.push(line.food_key.slice('recipe:'.length));
    }
  }
  return targets;
}

/** Recipes in `main.db`. Also a provider for search over them. */
export class SqliteRecipeService implements RecipeService {
  readonly kinds: readonly FoodKind[] = ['recipe'];
  private readonly db: Database.Database;
  private readonly clock: Clock;
  private readonly lines: IngredientLines;
  private readonly usage: SqliteUsage;

  constructor(options: {
    db: Database.Database;
    clock: Clock;
    foods: FoodLookup;
    portions: PortionService;
    replacements: Replacements;
  }) {
    this.db = options.db;
    this.clock = options.clock;
    this.usage = new SqliteUsage(options.db);
    this.lines = new IngredientLines({
      foods: options.foods,
      portions: options.portions,
      replacements: options.replacements,
    });
  }

  save(input: SaveRecipeInput): SaveRecipeOutput {
    return this.db.transaction(() => this.saveInTransaction(input))();
  }

  view(id: string): Recipe {
    requireRecipeId(id, 'id');
    return this.loadOrThrow(id);
  }

  list(query: ListQuery): Page<Recipe> {
    const rows = this.db
      .prepare(`${SELECT_RECIPE} ORDER BY name COLLATE NOCASE ASC, id ASC`)
      .all() as RecipeRow[];
    const linesByRecipe = this.getRecipeLinesMany(rows.map(row => row.id));
    const matching = rows
      .map(row => this.buildRecipe(row, linesByRecipe.get(row.id) ?? []))
      .filter(recipe => query.include_deleted || !recipe.deleted)
      .filter(recipe =>
        listTextMatches(
          [
            recipe.name,
            ...recipe.aliases,
            ...recipe.tags,
            ...recipe.ingredients.map(line => line.name),
          ],
          query.text,
        ),
      )
      .filter(
        recipe => query.tag === undefined || tagMatches(recipe.tags, query.tag),
      );
    return this.usage.page(matching, query, 'food_key');
  }

  remove(id: string, version?: number): boolean {
    requireRecipeId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Recipe ${id} was not found.`);
      }
      if (row.deleted_at !== null) return false;
      checkVersion(`Recipe ${id}`, row.version, version);
      const now = this.now();
      this.db
        .prepare(
          'UPDATE recipes SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?',
        )
        .run(now, now, id);
      return true;
    })();
  }

  restore(id: string, version?: number): boolean {
    requireRecipeId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Recipe ${id} was not found.`);
      }
      if (row.deleted_at === null) return false;
      checkVersion(`Recipe ${id}`, row.version, version);
      const recipe = this.buildRecipe(row, this.getRecipeLines(id));
      this.assertNoCycle(id, recipeTargets(recipe.ingredients), recipe.name);
      this.db
        .prepare(
          'UPDATE recipes SET deleted_at = NULL, version = version + 1, updated_at = ? WHERE id = ?',
        )
        .run(this.now(), id);
      return true;
    })();
  }

  scale(id: string, scale: Scale): Recipe {
    requireRecipeId(id, 'id');
    const recipe = this.loadOrThrow(id);
    const factor = this.scaleFactor(recipe.servings, scale, recipe.name);
    return this.scaledRecipe(recipe, factor, scale.servings);
  }

  forLog(request: RecipeLogRequest): RecipeLogResult {
    requireRecipeId(request.id, 'id');
    const recipe = this.loadOrThrow(request.id);
    if (request.servings === undefined && request.grams === undefined) {
      throw new CrumbError(
        'invalid_input',
        'Give servings or cooked grams to log a recipe.',
      );
    }
    if (request.servings !== undefined && request.grams !== undefined) {
      throw new CrumbError(
        'invalid_input',
        'Give servings or cooked grams, not both.',
      );
    }
    let factor: number;
    let grams: number | null;
    if (request.servings !== undefined) {
      if (!(request.servings > 0)) {
        throw new CrumbError(
          'invalid_input',
          'To log by servings, send a positive number of servings.',
        );
      }
      if (recipe.servings === null) {
        throw new CrumbError(
          'yield_required',
          `Recipe "${recipe.name}" has no servings. Set servings before logging by servings.`,
        );
      }
      factor = request.servings / recipe.servings;
      grams =
        recipe.cooked_grams === null ? null : recipe.cooked_grams * factor;
    } else {
      if (request.grams === undefined) {
        throw new CrumbError(
          'invalid_input',
          'Give servings or cooked grams to log a recipe.',
        );
      }
      if (!(request.grams > 0)) {
        throw new CrumbError(
          'invalid_input',
          'To log by cooked grams, send a positive weight.',
        );
      }
      if (recipe.cooked_grams === null) {
        throw new CrumbError(
          'yield_required',
          `Recipe "${recipe.name}" has no cooked_grams. Set cooked weight before logging by grams.`,
        );
      }
      factor = request.grams / recipe.cooked_grams;
      grams = request.grams;
    }

    let lines = recipe.ingredients.map(cloneIngredient);
    if (request.changes !== undefined) {
      lines = this.lines.applyChanges(lines, request.changes);
    }
    if (lines.length === 0) {
      throw new CrumbError(
        'invalid_input',
        'A recipe log must have at least one ingredient. Do not remove every line.',
      );
    }
    const sum = sumNutrients(
      lines.map(line => ({name: line.name, nutrients: line.nutrients})),
    );
    return {
      name: recipe.name,
      grams,
      estimate: hasEstimate(lines),
      nutrition: {
        nutrients: scaleNutrients(sum.nutrients, factor),
        missing: sum.missing,
      },
    };
  }

  get(foodKey: string): FoodItem | null {
    if (!isRecipeId(foodKey)) return null;
    const recipe = this.load(foodKey);
    return recipe === null ? null : this.toFoodItem(recipe);
  }

  find(query: FindQuery): FoodItem[] {
    const rows = this.db
      .prepare(
        `${SELECT_RECIPE} WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE ASC, id ASC`,
      )
      .all() as RecipeRow[];
    const items = rows
      .map(row => this.buildRecipe(row, this.getRecipeLines(row.id)))
      .map(recipe => this.toFoodItem(recipe));
    return matchItems(items, query);
  }

  private saveInTransaction(input: SaveRecipeInput): SaveRecipeOutput {
    if (input.id !== undefined && input.copy_from !== undefined) {
      throw new CrumbError(
        'invalid_input',
        'Give either id (to edit) or copy_from (to copy), not both.',
      );
    }
    if (input.id === undefined && input.copy_from === undefined) {
      if (input.scale !== undefined) {
        throw new CrumbError(
          'invalid_input',
          'Use scale only with copy_from. Save the recipe first.',
        );
      }
    }
    if (input.refresh_nutrients === true && input.id === undefined) {
      throw new CrumbError(
        'invalid_input',
        'To use refresh_nutrients, send the id of the recipe.',
      );
    }
    if (input.import_key !== undefined) {
      if (input.id !== undefined || input.copy_from !== undefined) {
        throw new CrumbError(
          'invalid_input',
          'import_key works only for a new recipe. Remove import_key, or remove id and copy_from.',
        );
      }
      const known = this.db
        .prepare('SELECT id FROM recipes WHERE import_key = ?')
        .get(input.import_key) as {readonly id: string} | undefined;
      if (known !== undefined) {
        return {
          recipe: this.loadOrThrow(known.id),
          already_there: true,
          changes: [],
          not_refreshed: [],
        };
      }
    }
    this.validateNumbers(input);
    if (input.id !== undefined) return this.saveEdit(input, input.id);
    if (input.copy_from !== undefined) {
      return this.saveCopy(input, input.copy_from);
    }
    return this.saveCreate(input);
  }

  private saveCreate(input: SaveRecipeInput): SaveRecipeOutput {
    if (input.name === undefined) {
      throw new CrumbError(
        'invalid_input',
        'A new recipe must have a name and at least one ingredient.',
      );
    }
    requireRecipeName(input.name);
    if (input.ingredients === undefined || input.ingredients.length === 0) {
      throw new CrumbError(
        'invalid_input',
        'A new recipe must have a name and at least one ingredient.',
      );
    }
    const id = newId('recipe');
    const now = this.now();
    const lines = this.lines.build(input.ingredients, []);
    this.assertNoCycle(id, recipeTargets(lines), input.name);
    this.insertRecipe({
      id,
      version: 1,
      name: input.name,
      aliases: input.aliases === undefined ? [] : [...input.aliases],
      steps: input.steps === undefined ? [] : [...input.steps],
      prepMin: input.prep_min ?? null,
      cookMin: input.cook_min ?? null,
      servings: input.servings ?? null,
      cookedGrams: input.cooked_grams ?? null,
      tags: input.tags === undefined ? [] : [...input.tags],
      notes: input.notes ?? null,
      sourceUrl: input.source_url ?? null,
      links: input.links ?? [],
      importKey: input.import_key ?? null,
      createdAt: now,
      updatedAt: now,
    });
    this.replaceLines(id, lines);
    return {
      recipe: this.loadOrThrow(id),
      already_there: false,
      changes: [],
      not_refreshed: [],
    };
  }

  private saveEdit(input: SaveRecipeInput, id: string): SaveRecipeOutput {
    requireRecipeId(id, 'id');
    if (input.version === undefined) {
      throw new CrumbError(
        'invalid_input',
        `To edit recipe ${id}, send the version that you read.`,
      );
    }
    if (!Number.isInteger(input.version)) {
      throw new CrumbError(
        'invalid_input',
        'version must be the whole number you read.',
      );
    }
    const row = this.getRow(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Recipe ${id} was not found.`);
    }
    if (row.deleted_at !== null) {
      throw new CrumbError(
        'deleted',
        `Recipe "${row.name}" is deleted. Restore it before editing.`,
      );
    }
    if (row.version !== input.version) {
      throw new CrumbError(
        'version_conflict',
        `Recipe ${id} is at version ${row.version}. You sent ${input.version}. Read it again.`,
        {version: row.version},
      );
    }

    const existing = this.buildRecipe(row, this.getRecipeLines(id));
    const name = input.name === undefined ? existing.name : input.name;
    requireRecipeName(name);
    const aliases =
      input.aliases === undefined ? [...existing.aliases] : [...input.aliases];
    const steps =
      input.steps === undefined ? [...existing.steps] : [...input.steps];
    const prepMin =
      input.prep_min === undefined ? existing.prep_min : input.prep_min;
    const cookMin =
      input.cook_min === undefined ? existing.cook_min : input.cook_min;
    const servings =
      input.servings === undefined ? existing.servings : input.servings;
    const cookedGrams =
      input.cooked_grams === undefined
        ? existing.cooked_grams
        : input.cooked_grams;
    const tags =
      input.tags === undefined ? [...existing.tags] : [...input.tags];
    const notes = input.notes === undefined ? existing.notes : input.notes;
    const sourceUrl =
      input.source_url === undefined ? existing.source_url : input.source_url;

    let lines = existing.ingredients.map(cloneIngredient);
    let ingredientsChanged = false;
    if (input.ingredients !== undefined) {
      if (input.ingredients.length === 0) {
        throw new CrumbError(
          'invalid_input',
          'A recipe must have at least one ingredient.',
        );
      }
      const targets = this.proposedTargets(
        input.ingredients,
        existing.ingredients,
      );
      this.assertNoCycle(id, targets, name);
      lines = this.lines.build(input.ingredients, existing.ingredients);
      ingredientsChanged = true;
    }

    let changes: NutrientChange[] = [];
    let notRefreshed: NotRefreshed[] = [];
    if (input.refresh_nutrients === true) {
      const refreshed = this.lines.refresh(lines);
      lines = refreshed.lines;
      changes = refreshed.changes;
      notRefreshed = refreshed.not_refreshed;
    }

    this.db
      .prepare(
        `UPDATE recipes
         SET version = ?, name = ?, aliases_json = ?, steps_json = ?,
             prep_min = ?, cook_min = ?, servings = ?, cooked_grams = ?,
             tags_json = ?, notes = ?, source_url = ?, links_json = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        existing.version + 1,
        name,
        JSON.stringify(aliases),
        JSON.stringify(steps),
        prepMin,
        cookMin,
        servings,
        cookedGrams,
        JSON.stringify(tags),
        notes,
        sourceUrl,
        JSON.stringify(input.links ?? existing.links),
        this.now(),
        id,
      );
    if (ingredientsChanged || input.refresh_nutrients === true) {
      this.replaceLines(id, lines);
    }
    return {
      recipe: this.loadOrThrow(id),
      already_there: false,
      changes,
      not_refreshed: notRefreshed,
    };
  }

  private saveCopy(input: SaveRecipeInput, sourceId: string): SaveRecipeOutput {
    requireRecipeId(sourceId, 'copy_from');
    const sourceRow = this.getRow(sourceId);
    if (sourceRow === undefined) {
      throw new CrumbError('not_found', `Recipe ${sourceId} was not found.`);
    }
    const source = this.buildRecipe(sourceRow, this.getRecipeLines(sourceId));
    const name = input.name ?? `${source.name} (copy)`;
    requireRecipeName(name);
    let lines: Ingredient[];
    if (input.ingredients !== undefined) {
      if (input.ingredients.length === 0) {
        throw new CrumbError(
          'invalid_input',
          'A recipe must have at least one ingredient.',
        );
      }
      lines = this.lines.build(input.ingredients, source.ingredients, true);
    } else {
      lines = this.lines.copy(source.ingredients);
    }
    let servings =
      input.servings === undefined ? source.servings : input.servings;
    let cookedGrams =
      input.cooked_grams === undefined
        ? source.cooked_grams
        : input.cooked_grams;
    if (input.scale !== undefined) {
      const factor = this.scaleFactor(servings, input.scale, source.name);
      lines = lines.map(line => scaleIngredient(line, factor));
      servings =
        input.scale.servings === undefined
          ? servings === null
            ? null
            : servings * factor
          : input.scale.servings;
      cookedGrams = cookedGrams === null ? null : cookedGrams * factor;
    }
    const id = newId('recipe');
    this.assertNoCycle(id, recipeTargets(lines), name);
    const now = this.now();
    this.insertRecipe({
      id,
      version: 1,
      name,
      aliases:
        input.aliases === undefined ? [...source.aliases] : [...input.aliases],
      steps: input.steps === undefined ? [...source.steps] : [...input.steps],
      prepMin: input.prep_min === undefined ? source.prep_min : input.prep_min,
      cookMin: input.cook_min === undefined ? source.cook_min : input.cook_min,
      servings,
      cookedGrams,
      tags: input.tags === undefined ? [...source.tags] : [...input.tags],
      notes: input.notes === undefined ? source.notes : input.notes,
      sourceUrl:
        input.source_url === undefined ? source.source_url : input.source_url,
      links: input.links ?? source.links,
      importKey: null,
      createdAt: now,
      updatedAt: now,
    });
    this.replaceLines(id, lines);
    return {
      recipe: this.loadOrThrow(id),
      already_there: false,
      changes: [],
      not_refreshed: [],
    };
  }

  private proposedTargets(
    inputs: readonly IngredientInput[],
    oldLines: readonly Ingredient[],
  ): string[] {
    const oldById = new Map(oldLines.map(line => [line.id, line]));
    const targets: string[] = [];
    for (const input of inputs) {
      let foodKey = input.food_key;
      if (foodKey === undefined && input.id !== undefined) {
        foodKey = oldById.get(input.id)?.food_key ?? undefined;
      }
      if (foodKey !== undefined && foodKey.startsWith('recipe:')) {
        targets.push(foodKey.slice('recipe:'.length));
      }
    }
    return targets;
  }

  private scaledRecipe(
    recipe: Recipe,
    factor: number,
    targetServings?: number,
  ): Recipe {
    const ingredients = recipe.ingredients.map(line =>
      scaleIngredient(line, factor),
    );
    const servings =
      targetServings ??
      (recipe.servings === null ? null : recipe.servings * factor);
    const cookedGrams =
      recipe.cooked_grams === null ? null : recipe.cooked_grams * factor;
    const total = sumNutrients(
      ingredients.map(line => ({name: line.name, nutrients: line.nutrients})),
    );
    return {
      ...recipe,
      ingredients,
      servings,
      cooked_grams: cookedGrams,
      total,
      per_serving:
        servings === null
          ? null
          : scaleNutrients(total.nutrients, 1 / servings),
      per_100g:
        cookedGrams === null
          ? null
          : scaleNutrients(total.nutrients, 100 / cookedGrams),
    };
  }

  private scaleFactor(
    currentServings: number | null,
    scale: Scale,
    label: string,
  ): number {
    if ((scale.servings === undefined) === (scale.factor === undefined)) {
      throw new CrumbError(
        'invalid_input',
        'Give either servings or factor to scale a recipe, not both.',
      );
    }
    if (scale.factor !== undefined) {
      if (!(scale.factor > 0)) {
        throw new CrumbError(
          'invalid_input',
          'The scale factor must be positive.',
        );
      }
      return scale.factor;
    }
    if (scale.servings === undefined) {
      throw new CrumbError(
        'invalid_input',
        'Give either servings or factor to scale a recipe.',
      );
    }
    if (!(scale.servings > 0)) {
      throw new CrumbError(
        'invalid_input',
        'The target servings must be positive.',
      );
    }
    if (currentServings === null) {
      throw new CrumbError(
        'yield_required',
        `Recipe "${label}" has no servings. Set servings before scaling by servings, or use a factor.`,
      );
    }
    return scale.servings / currentServings;
  }

  private assertNoCycle(
    recipeId: string,
    directTargets: readonly string[],
    label: string,
  ): void {
    const strip = (id: string): string =>
      id.startsWith('recipe:') ? id.slice('recipe:'.length) : id;
    const rows = this.db
      .prepare(
        `SELECT recipe_id, food_key
         FROM ingredient_lines
         WHERE recipe_id IS NOT NULL AND food_key LIKE 'recipe:%'`,
      )
      .all() as Array<{recipe_id: string | null; food_key: string | null}>;
    const adjacency = new Map<string, Set<string>>();
    for (const row of rows) {
      if (
        row.recipe_id === null ||
        row.food_key === null ||
        !row.food_key.startsWith('recipe:')
      ) {
        continue;
      }
      const source = strip(row.recipe_id);
      const target = strip(row.food_key);
      const current = adjacency.get(source) ?? new Set<string>();
      current.add(target);
      adjacency.set(source, current);
    }
    const currentId = strip(recipeId);
    const targets = directTargets.map(strip);
    adjacency.set(currentId, new Set(targets));

    const stack = [...targets];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const node = stack.pop();
      if (node === undefined) continue;
      if (node === currentId) {
        throw new CrumbError(
          'circular_recipe',
          `Recipe "${label}" cannot contain itself, directly or through another recipe. Remove the circular ingredient.`,
        );
      }
      if (seen.has(node)) continue;
      seen.add(node);
      for (const next of adjacency.get(node) ?? []) stack.push(next);
    }
  }

  private buildRecipe(row: RecipeRow, ingredients: Ingredient[]): Recipe {
    const total = sumNutrients(
      ingredients.map(line => ({name: line.name, nutrients: line.nutrients})),
    );
    const servings = row.servings;
    const cookedGrams = row.cooked_grams;
    return {
      id: row.id,
      version: row.version,
      name: row.name,
      aliases: parseStrings(row.aliases_json),
      ingredients,
      steps: parseStrings(row.steps_json),
      prep_min: row.prep_min,
      cook_min: row.cook_min,
      total_min: totalMinutes(row.prep_min, row.cook_min),
      servings,
      cooked_grams: cookedGrams,
      tags: parseStrings(row.tags_json),
      notes: row.notes,
      source_url: row.source_url,
      links: parseLinks(row.links_json),
      import_key: row.import_key,
      total,
      per_serving:
        servings === null
          ? null
          : scaleNutrients(total.nutrients, 1 / servings),
      per_100g:
        cookedGrams === null
          ? null
          : scaleNutrients(total.nutrients, 100 / cookedGrams),
      images: [],
      times_logged: 0,
      last_logged: null,
      deleted: row.deleted_at !== null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  private toFoodItem(recipe: Recipe): FoodItem {
    let basis: 'per_serving' | 'per_100g';
    let nutrients: Nutrients;
    if (recipe.servings !== null) {
      basis = 'per_serving';
      nutrients =
        recipe.per_serving ??
        scaleNutrients(recipe.total.nutrients, 1 / recipe.servings);
    } else if (recipe.cooked_grams !== null) {
      basis = 'per_100g';
      nutrients =
        recipe.per_100g ??
        scaleNutrients(recipe.total.nutrients, 100 / recipe.cooked_grams);
    } else {
      basis = 'per_serving';
      nutrients = unknownNutrients();
    }
    const flags: string[] = [];
    if (recipe.deleted) flags.push('deleted');
    if (isIncompleteValue(recipe.total.nutrients, 'kcal')) {
      flags.push(INCOMPLETE_NUTRITION);
    }
    return {
      food_key: recipe.id,
      kind: 'recipe',
      name: recipe.name,
      aliases: [...recipe.aliases],
      brand: null,
      basis,
      serving_grams:
        recipe.servings !== null && recipe.cooked_grams !== null
          ? recipe.cooked_grams / recipe.servings
          : null,
      nutrients,
      serving_weights: [],
      estimate: hasEstimate(recipe.ingredients),
      flags,
      source_note: recipe.notes,
    };
  }

  private insertRecipe(recipe: {
    id: string;
    version: number;
    name: string;
    aliases: string[];
    steps: string[];
    prepMin: number | null;
    cookMin: number | null;
    servings: number | null;
    cookedGrams: number | null;
    tags: string[];
    notes: string | null;
    sourceUrl: string | null;
    links: readonly RecipeLink[];
    importKey: string | null;
    createdAt: string;
    updatedAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO recipes
          (id, version, name, aliases_json, steps_json, prep_min, cook_min,
           servings, cooked_grams, tags_json, notes, source_url, links_json,
           import_key, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        recipe.id,
        recipe.version,
        recipe.name,
        JSON.stringify(recipe.aliases),
        JSON.stringify(recipe.steps),
        recipe.prepMin,
        recipe.cookMin,
        recipe.servings,
        recipe.cookedGrams,
        JSON.stringify(recipe.tags),
        recipe.notes,
        recipe.sourceUrl,
        JSON.stringify(recipe.links),
        recipe.importKey,
        recipe.createdAt,
        recipe.updatedAt,
      );
  }

  private replaceLines(recipeId: string, lines: readonly Ingredient[]): void {
    this.db
      .prepare('DELETE FROM ingredient_lines WHERE recipe_id = ?')
      .run(recipeId);
    const insert = this.db.prepare(
      `INSERT INTO ingredient_lines
        (id, recipe_id, meal_id, position, food_key, name, amount, unit, grams,
         state, note, group_name, nutrients_json, estimate)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    lines.forEach((line, position) => {
      insert.run(
        line.id,
        recipeId,
        position,
        line.food_key,
        line.name,
        line.amount,
        line.unit,
        line.grams,
        line.state,
        line.note,
        line.group,
        JSON.stringify(line.nutrients),
        line.estimate ? 1 : 0,
      );
    });
  }

  private getRecipeLines(recipeId: string): Ingredient[] {
    const rows = this.db
      .prepare(
        `SELECT id, food_key, name, amount, unit, grams, state, note, group_name,
                nutrients_json, estimate
         FROM ingredient_lines
         WHERE recipe_id = ?
         ORDER BY position ASC`,
      )
      .all(recipeId) as IngredientRow[];
    return rows.map(ingredientFromRow);
  }

  private getRecipeLinesMany(
    recipeIds: readonly string[],
  ): Map<string, Ingredient[]> {
    const result = new Map<string, Ingredient[]>();
    if (recipeIds.length === 0) return result;
    const marks = recipeIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT recipe_id, id, food_key, name, amount, unit, grams, state, note, group_name,
                nutrients_json, estimate
         FROM ingredient_lines
         WHERE recipe_id IN (${marks})
         ORDER BY recipe_id ASC, position ASC`,
      )
      .all(...recipeIds) as Array<IngredientRow & {readonly recipe_id: string}>;
    for (const row of rows) {
      const lines = result.get(row.recipe_id);
      if (lines === undefined) {
        result.set(row.recipe_id, [ingredientFromRow(row)]);
      } else {
        lines.push(ingredientFromRow(row));
      }
    }
    return result;
  }

  private getRow(id: string): RecipeRow | undefined {
    return this.db.prepare(`${SELECT_RECIPE} WHERE id = ?`).get(id) as
      RecipeRow | undefined;
  }

  private load(id: string): Recipe | null {
    const row = this.getRow(id);
    if (row === undefined) return null;
    return this.buildRecipe(row, this.getRecipeLines(id));
  }

  private loadOrThrow(id: string): Recipe {
    const recipe = this.load(id);
    if (recipe === null) {
      throw new CrumbError('not_found', `Recipe ${id} was not found.`);
    }
    return this.usage.withUsage(recipe, 'food_key');
  }

  private validateNumbers(input: SaveRecipeInput): void {
    if (
      input.prep_min !== undefined &&
      input.prep_min !== null &&
      input.prep_min < 0
    ) {
      throw new CrumbError('invalid_input', 'prep_min cannot be negative.');
    }
    if (
      input.cook_min !== undefined &&
      input.cook_min !== null &&
      input.cook_min < 0
    ) {
      throw new CrumbError('invalid_input', 'cook_min cannot be negative.');
    }
    if (
      input.servings !== undefined &&
      input.servings !== null &&
      input.servings <= 0
    ) {
      throw new CrumbError('invalid_input', 'servings must be positive.');
    }
    if (
      input.cooked_grams !== undefined &&
      input.cooked_grams !== null &&
      input.cooked_grams <= 0
    ) {
      throw new CrumbError('invalid_input', 'cooked_grams must be positive.');
    }
  }

  private now(): string {
    return this.clock.now().toISOString();
  }
}
