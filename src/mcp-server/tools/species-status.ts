/**
 * @fileoverview IUCN data supplied by GBIF for one species usage.
 * @module mcp-server/tools/species-status
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { BACKBONE_CHECKLIST_KEY, type RawSpeciesRecord } from '@/services/gbif/types.js';

/** IDs are opaque strings, including synonym suffixes. */
export const speciesStatusFields = {
  iucnRedListCategory: z
    .string()
    .optional()
    .describe(
      'IUCN Red List code from GBIF for this species usage. Individual occurrence records can carry a different code. Absence means unknown.',
    ),
  iucnTaxonId: z
    .string()
    .optional()
    .describe(
      'IUCN identifier for this usage in GBIF’s Red List copy. A synonym can have its own ID.',
    ),
};

/** Only the Backbone species endpoint supports this secondary lookup. */
export async function speciesStatus(raw: RawSpeciesRecord, ctx: Context) {
  if (
    raw.datasetKey !== BACKBONE_CHECKLIST_KEY ||
    raw.deleted != null ||
    raw.rank !== 'SPECIES' ||
    raw.key == null
  )
    return {};
  try {
    const category = await getGbifService().getIucnCategory(raw.key, ctx);
    ctx.signal.throwIfAborted();
    return {
      ...(category?.code && { iucnRedListCategory: category.code }),
      ...(category?.iucnTaxonID && { iucnTaxonId: category.iucnTaxonID }),
    };
  } catch (error) {
    ctx.signal.throwIfAborted();
    if (!(error instanceof McpError || error instanceof SyntaxError || error instanceof z.ZodError))
      throw error;
    return {
      notice:
        'GBIF’s IUCN Red List lookup was unavailable. Retry this usage to check its category.',
    };
  }
}
