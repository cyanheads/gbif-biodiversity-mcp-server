/**
 * @fileoverview Distinguish a confirmed GBIF zero from an incomplete search reply.
 * @module services/gbif/search-count
 */
import { serializationError } from '@cyanheads/mcp-ts-core/errors';

/** A missing or contradictory total cannot justify a no-match notice or a taxon lookup. */
export function searchCount(count: number | undefined, minimum = 0): number {
  if (count === undefined || !Number.isSafeInteger(count) || count < minimum) {
    throw serializationError(
      'GBIF did not supply a valid count. Retry the search before interpreting the result.',
    );
  }
  return count;
}
