/** @fileoverview Looks up a food from whichever provider owns its key kind. */
import type {FoodKind} from '../../schemas/common.ts';
import {FOOD_KINDS, isCatalogKey} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {FoodLookup, FoodProvider} from '../contracts/food_lookup.ts';

function kindOfKey(foodKey: string): FoodKind | null {
  if (isCatalogKey(foodKey)) return 'catalog';
  const colon = foodKey.indexOf(':');
  if (colon <= 0) return null;
  const kind = foodKey.slice(0, colon);
  return FOOD_KINDS.find(candidate => candidate === kind) ?? null;
}

/**
 * A lookup over all providers. The list is filled after construction because
 * recipes and saved meals use this lookup during their construction.
 */
export class ProviderFoodLookup implements FoodLookup {
  private readonly providers: FoodProvider[] = [];

  /** Adds a provider unless its food kinds are already covered. */
  add(provider: FoodProvider): void {
    const covered = this.providers.some(existing =>
      existing.kinds.some(kind => provider.kinds.includes(kind)),
    );
    if (!covered) this.providers.push(provider);
  }

  get(foodKey: string): FoodItem | null {
    const kind = kindOfKey(foodKey);
    if (kind === null) return null;
    const provider = this.providers.find(item => item.kinds.includes(kind));
    return provider?.get(foodKey) ?? null;
  }
}
