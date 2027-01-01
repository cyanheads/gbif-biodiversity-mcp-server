/**
 * @fileoverview List direct children of a GBIF taxon usage within its own checklist.
 * @module mcp-server/tools/definitions/gbif-get-species-children
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import {
  catalogueKey,
  catalogueKeyField,
  oneUsageKey,
  resolveUsageKey,
  usageKeyFields,
} from '../species-key.js';
import { escapeMarkdownText } from '../utils.js';

/** An empty final page can belong to a historical usage, a leaf or an exhausted list. */
function buildNotice(offset: number, deleted: string | null | undefined): string {
  if (deleted != null)
    return `GBIF deleted this usage on ${deleted}. Resolve the name with gbif_match_species before looking up current children.`;
  if (offset > 0)
    return `No children in this page at offset ${offset}. Reset offset to 0 or reduce it to revisit earlier pages.`;
  return 'This taxon has no direct children in its source checklist.';
}

export const gbifGetSpeciesChildren = tool('gbif_get_species_children', {
  title: 'Get Species Children',
  description:
    "List direct children of a taxon usage within its own checklist — genera within a family, species within a genus, subspecies within a species. Each child is a usage of the parent's checklist: datasetKey names that checklist, key is its taxon usage key there, and nubKey is the mapped backbone key the occurrence tools take, absent where the backbone has no mapping. Paginated. Supply taxonKey or a Catalogue of Life checklistTaxonKey. Iterate with offset for large groups.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z
    .object({
      ...usageKeyFields,
      limit: readLimitSchema(z.number().int().min(1), 1000)
        .default(20)
        .describe('Number of children to return (default 20, max 1000).'),
      offset: z.number().int().min(0).default(0).describe('Pagination offset.'),
    })
    .strict()
    .refine(oneUsageKey, 'Supply exactly one of taxonKey or a nonblank checklistTaxonKey.'),
  output: z.object({
    children: z
      .array(
        z
          .object({
            key: z
              .number()
              .optional()
              .describe(
                'Taxon usage key within the source checklist; not necessarily a backbone key.',
              ),
            checklistTaxonKey: catalogueKeyField,
            datasetKey: z
              .string()
              .optional()
              .describe('Source checklist dataset UUID, when GBIF supplies it.'),
            nubKey: z
              .number()
              .optional()
              .describe(
                'Mapped backbone taxon key for occurrence queries, when GBIF supplies it. Otherwise resolve the name with gbif_match_species.',
              ),
            scientificName: z.string().optional().describe('Full scientific name with authorship.'),
            canonicalName: z.string().optional().describe('Scientific name without authorship.'),
            rank: z.string().optional().describe('Taxonomic rank.'),
            taxonomicStatus: z.string().optional().describe('ACCEPTED, SYNONYM, DOUBTFUL, etc.'),
            vernacularName: z.string().optional().describe('Common name when available.'),
            numOccurrences: z
              .number()
              .optional()
              .describe(
                "Occurrence record count, present only when GBIF supplies one. GBIF's children listing does not, so this is normally absent; for a count, pass nubKey as taxonKey to gbif_count_occurrences.",
              ),
            numDescendants: z
              .number()
              .optional()
              .describe('Count of descendant taxa under this node in its source checklist.'),
          })
          .describe(
            'A direct child taxon usage with its key, checklist, backbone mapping, name, rank, and status.',
          ),
      )
      .describe('Direct child taxa.'),
  }),

  // Pagination context and recovery guidance — reaches both structuredContent and content[].
  // GBIF's /species/{key}/children response carries no total count (only results, offset,
  // limit, endOfRecords), so no totalCount is surfaced — see issue #3.
  enrichment: {
    offset: z.number().describe('Current pagination offset.'),
    limit: z.number().describe('Records returned in this page.'),
    endOfRecords: z.boolean().describe('True when there are no more results after this page.'),
    truncated: z
      .boolean()
      .optional()
      .describe('True when more children exist beyond this page. Absent on the final page.'),
    shown: z
      .number()
      .optional()
      .describe('Children returned in this page when the result was truncated.'),
    cap: z
      .number()
      .optional()
      .describe('Limit applied when the result was truncated. Re-call with offset to page on.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Deletion timestamp for a historical parent on an empty final page, or guidance on empty results, pagination and limit adjustments.',
      ),
  },

  errors: [
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No usage matches the numeric taxonKey or the exact Catalogue of Life checklistTaxonKey.',
      recovery:
        'Use gbif_search_species to find a numeric usage key, or check the exact case of checklistTaxonKey.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'GBIF rejected the taxonKey as unparseable — a value outside the 32-bit signed integer range.',
      recovery:
        'GBIF taxon keys fit in a 32-bit signed integer; take one from gbif_match_species or gbif_search_species rather than constructing it.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const taxonKey = await resolveUsageKey(input, ctx);
    const clamp = clampReadLimit(input.limit, 1000, 'gbif_get_species_children', 'limit', ctx);
    input = { ...input, limit: clamp.applied };
    ctx.log.info('Fetching species children', { taxonKey });
    const raw = await getGbifService().getSpeciesChildren(
      taxonKey,
      { limit: input.limit, offset: input.offset },
      ctx,
    );

    const children = (raw.results ?? []).map((r) => ({
      key: r.key,
      // As GBIF sends them: an unmapped usage has no nubKey, and none is inferred from key.
      ...catalogueKey(r),
      datasetKey: r.datasetKey,
      nubKey: r.nubKey,
      scientificName: r.scientificName,
      canonicalName: r.canonicalName,
      rank: r.rank,
      taxonomicStatus: r.taxonomicStatus,
      vernacularName: r.vernacularName,
      numOccurrences: r.numOccurrences,
      numDescendants: r.numDescendants,
    }));

    const offset = raw.offset ?? input.offset;
    const limit = raw.limit ?? input.limit;
    const endOfRecords = raw.endOfRecords ?? true;

    // GBIF also returns [] for missing and deleted parents.
    let notice: string | undefined;
    if (children.length === 0 && endOfRecords) {
      try {
        const parent = await getGbifService().getSpecies(taxonKey, ctx);
        notice = buildNotice(offset, parent.deleted);
      } catch (err) {
        if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
          throw ctx.fail(
            'not_found',
            `Taxon key ${taxonKey} not found in GBIF: no checklist has a taxon usage with that key.`,
          );
        }
        throw err;
      }
    }

    ctx.enrich({ offset, limit, endOfRecords });
    // No upstream total exists for this endpoint (issue #3); disclose page truncation from
    // the authoritative endOfRecords flag instead of fabricating a count. The guidance
    // string replaces the framework default, which tells the caller to narrow with filters
    // — /species/{key}/children accepts none (it ignores a rank parameter outright), so
    // paging is the only continuation there is.
    if (!endOfRecords) {
      ctx.enrich.truncated({
        shown: children.length,
        cap: limit,
        guidance: [
          clamp.notice,
          `Showing ${children.length} children at offset ${offset}; more remain. Re-call with offset ${offset + children.length} for the next page, or raise limit (max 1000) to take a bigger page. This tool has no filters to narrow with.`,
        ]
          .filter(Boolean)
          .join(' '),
      });
    }
    const combinedNotice = [clamp.notice, notice].filter(Boolean).join(' ');
    if (endOfRecords && combinedNotice) ctx.enrich.notice(combinedNotice);

    return { children };
  },

  format: (result) => {
    const lines: string[] = [`**Results:** ${result.children.length}`];
    for (const child of result.children) {
      // GBIF leaves canonicalName null on backbone entries whose names are not parseable
      // binomials; fall through to scientificName rather than printing Unknown over a
      // name the record does carry. Same three-step fallback as the occurrence tools.
      const name = child.canonicalName ?? child.scientificName ?? 'Unknown';
      const sci =
        child.scientificName && child.scientificName !== name
          ? ` [${escapeMarkdownText(child.scientificName)}]`
          : '';
      lines.push(`\n- **${escapeMarkdownText(name)}**${sci}`);
      if (child.key != null) lines.push(`  Taxon usage key: ${child.key}`);
      if (child.checklistTaxonKey)
        lines.push(`  Checklist taxon key: ${escapeMarkdownText(child.checklistTaxonKey)}`);
      if (child.datasetKey != null) lines.push(`  Dataset key: ${child.datasetKey}`);
      if (child.nubKey != null) lines.push(`  Backbone key: ${child.nubKey}`);
      if (child.rank) lines.push(`  Rank: ${child.rank}`);
      if (child.taxonomicStatus) lines.push(`  Status: ${child.taxonomicStatus}`);
      if (child.vernacularName)
        lines.push(`  Common name: ${escapeMarkdownText(child.vernacularName)}`);
      if (child.numOccurrences != null) lines.push(`  Occurrences: ${child.numOccurrences}`);
      if (child.numDescendants != null) lines.push(`  Descendants: ${child.numDescendants}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
