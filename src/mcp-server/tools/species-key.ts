/**
 * @fileoverview Keep GBIF usage keys and Catalogue identifiers in separate namespaces.
 * @module mcp-server/tools/species-key
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { notFound, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { COL_XR_CHECKLIST_KEY } from '@/services/gbif/types.js';

/** The numeric zero names the Backbone root incertae sedis. */
export const usageKeyFields = {
  taxonKey: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'GBIF taxon usage key from any checklist, such as key from gbif_search_species. Supply exactly one of taxonKey or checklistTaxonKey.',
    ),
  checklistTaxonKey: z
    .string()
    .optional()
    .describe(
      'Case-sensitive Catalogue of Life identifier such as 3WSJV or BOLD.ACV6643. Keep digit-only IDs like 8288 as strings. Supply instead of taxonKey. The GBIF usage list and name matcher may cover different releases.',
    ),
};
type UsageKey = { taxonKey?: number | undefined; checklistTaxonKey?: string | undefined };

/** Keep the advertised inputs flat for clients that cannot represent root unions. */
export function oneUsageKey({ taxonKey, checklistTaxonKey }: UsageKey) {
  return taxonKey === undefined
    ? Boolean(checklistTaxonKey?.trim())
    : checklistTaxonKey === undefined;
}

/** The sourceId lookup folds case and an empty sourceId lists unrelated taxa. */
export async function resolveUsageKey(input: UsageKey, ctx: Context): Promise<number> {
  if (input.taxonKey !== undefined) return input.taxonKey;
  const id = input.checklistTaxonKey;
  if (!id?.trim()) throw new Error('Missing validated Catalogue of Life key.');
  const page = await getGbifService().getCatalogueUsages(id, ctx);
  const exact = page.results.filter(
    (row) => row.datasetKey === COL_XR_CHECKLIST_KEY && row.taxonID === id,
  );
  if (!page.endOfRecords || exact.length > 1) {
    throw serializationError(
      'GBIF did not return a unique Catalogue of Life usage. Search by name with gbif_search_species and supply the numeric usage key.',
    );
  }
  const row = exact[0];
  if (!row)
    throw notFound(
      `No exact Catalogue of Life usage for checklistTaxonKey "${id}". Check case and spelling or search with gbif_search_species.`,
      { reason: 'not_found' },
    );
  return row.key;
}

/** Publisher IDs from other checklists are unrelated, even for the same taxon. */
export const catalogueKeyField = z
  .string()
  .optional()
  .describe(
    'This usage’s own Catalogue of Life identifier, including for a synonym. Pass as checklistTaxonKey to gbif_get_species. It can be missing from the name matcher’s release.',
  );

/** Only return an identifier supplied by the Catalogue itself. */
export function catalogueKey(row: {
  datasetKey?: string | undefined;
  taxonID?: string | undefined;
}) {
  return row.datasetKey === COL_XR_CHECKLIST_KEY && row.taxonID?.trim()
    ? { checklistTaxonKey: row.taxonID }
    : {};
}
