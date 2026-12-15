/**
 * @fileoverview Translate an occurrence scope to GBIF's predicate search body only when every filter has a matching predicate.
 * @module services/gbif/occurrence-predicate
 */
import {
  OCCURRENCE_FILTER_KEYS,
  OCCURRENCE_FILTER_TABLE,
  type OccurrenceFilters,
} from './types.js';

/** Returns undefined to preserve GET semantics when any predicate would change the population. */
export function occurrencePredicate(filters: OccurrenceFilters) {
  const predicates = [];
  const { checklistKey } = filters;
  for (const field of OCCURRENCE_FILTER_KEYS) {
    const value = filters[field];
    if (value === undefined) continue;
    const key = OCCURRENCE_FILTER_TABLE[field];
    if (key === null) return;
    if (key === 'within') predicates.push({ type: key, geometry: value });
    else if (key === 'geoDistance') {
      const [latitude, longitude, distance] = String(value)
        .split(',')
        .map((part) => part.trim());
      predicates.push({ type: key, latitude, longitude, distance });
    } else {
      // GBIF's equals parser accepts the same exact values and comma ranges as GET, including open ends.
      predicates.push({
        key,
        ...(key === 'TAXON_KEY' && checklistKey && { checklistKey }),
        ...(Array.isArray(value)
          ? { type: 'in', values: value.map(String) }
          : { type: 'equals', value: String(value) }),
      });
    }
  }
  if (!predicates.length) return;
  return {
    predicate: predicates.length === 1 ? predicates[0] : { type: 'and', predicates },
    // CHECKLIST_KEY equality selects the population. The parameter independently selects facet taxonomy.
    ...(checklistKey && { parameters: { CHECKLIST_KEY: [checklistKey] } }),
  };
}
