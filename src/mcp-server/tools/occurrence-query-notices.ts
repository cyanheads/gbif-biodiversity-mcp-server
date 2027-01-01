/**
 * @fileoverview Shared full-text guidance and zero-total key diagnostics.
 * @module mcp-server/tools/occurrence-query-notices
 */
import type { Context } from '@cyanheads/mcp-ts-core';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { type OccurrenceFilterInput, occurrenceNoMatchNotices } from './utils.js';

/** Keep multiple-word guidance on populated pages too. A page overshoot never triggers a key check. */
export async function occurrenceQueryNotices(
  input: OccurrenceFilterInput,
  total: number,
  ctx: Context,
) {
  const notices = occurrenceNoMatchNotices(input, total);
  if (input.q && /[\p{L}\p{M}\p{N}][^\p{L}\p{M}\p{N}]+[\p{L}\p{N}]/u.test(input.q))
    notices.push(
      'GBIF can match any term in q, even inside quotes. Inspect the records before interpreting the result as a phrase match.',
    );
  const { taxonKey, checklistTaxonKey } = input;
  if (total !== 0 || (taxonKey === undefined && checklistTaxonKey === undefined)) return notices;
  const keys = taxonKey !== undefined ? [taxonKey].flat() : [checklistTaxonKey ?? []].flat();
  for (const finding of await getGbifService().checkOccurrenceKeys(keys, ctx)) {
    if (finding.kind === 'foreign') {
      const mapping =
        finding.nubKey === undefined
          ? 'GBIF returned no Backbone mapping. Try gbif_match_species with the name.'
          : `Use its Backbone nubKey ${finding.nubKey} as taxonKey.`;
      notices.push(
        `taxonKey ${finding.key} belongs to checklist ${finding.datasetKey}. ${mapping}`,
      );
    } else if (typeof finding.key === 'number') {
      notices.push(
        `GBIF found no taxon for taxonKey ${finding.key} (HTTP 404). Check the Backbone key with gbif_match_species.`,
      );
    } else {
      notices.push(
        `GBIF found no Catalogue of Life match for checklistTaxonKey ${finding.key}. Check the key with gbif_match_species under the same checklistKey.`,
      );
    }
  }
  return notices;
}
