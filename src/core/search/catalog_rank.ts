/** @fileoverview Private catalog rank and source metadata for rival checks. */
import type {FoodItem} from '../../schemas/foods.ts';

/** The rank of a catalog food and the priority position of its source. */
export interface CatalogRankInfo {
  /** Lower is more common. Null when the source has no rank. */
  readonly rank: number | null;
  /** Position of the source. 0 is first. */
  readonly sourcePosition: number;
}

const info = new WeakMap<FoodItem, CatalogRankInfo>();

/** Remembers the catalog rank and source without changing the public schema. */
export function rememberRank(
  food: FoodItem,
  rank: number | null,
  sourcePosition: number,
): void {
  info.set(food, {rank, sourcePosition});
}

/** The remembered catalog rank and source, or undefined for another food. */
export function rankOf(food: FoodItem): CatalogRankInfo | undefined {
  return info.get(food);
}

/**
 * Compares catalog ranks only when both foods come from the same source.
 * Returns null when the sources differ, because the ranks are not comparable.
 */
export function compareRank(
  left: CatalogRankInfo | undefined,
  right: CatalogRankInfo | undefined,
  fallback: number,
): number | null {
  if (left === undefined || right === undefined) return null;
  if (left.sourcePosition !== right.sourcePosition) return null;
  const leftRank = left.rank ?? fallback;
  const rightRank = right.rank ?? fallback;
  return leftRank === rightRank ? 0 : leftRank - rightRank;
}

/**
 * True when a food with a known rank is clearly more common than a peer.
 * In one source, the peer has no rank. In two sources, the earlier source
 * wins when the food has a rank.
 */
export function isMoreCommonRank(
  candidateRank: number | null,
  candidateSource: number,
  peerRank: number | null,
  peerSource: number,
): boolean {
  if (candidateRank === null) return false;
  if (candidateSource === peerSource) return peerRank === null;
  return candidateSource < peerSource;
}

/** True when a food is clearly more common than a peer with the same name. */
export function isMoreCommon(
  candidate: CatalogRankInfo | undefined,
  peer: CatalogRankInfo | undefined,
): boolean {
  if (candidate === undefined || peer === undefined) return false;
  return isMoreCommonRank(
    candidate.rank,
    candidate.sourcePosition,
    peer.rank,
    peer.sourcePosition,
  );
}
