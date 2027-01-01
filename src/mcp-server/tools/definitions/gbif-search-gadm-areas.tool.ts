/**
 * @fileoverview Resolve administrative area names to GIDs for GBIF occurrence filters.
 * @module mcp-server/tools/definitions/gbif-search-gadm-areas
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { searchCount } from '@/services/gbif/search-count.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import {
  blankTextFilterViolation,
  escapeMarkdownText,
  GADM_KEY,
  omitEmptyFilters,
} from '../utils.js';

const region = z.object({
  gadmGid: z
    .string()
    .describe('GADM identifier to use as gadmGid on occurrence tools or within here.'),
  name: z.string().optional().describe('Area name as listed by GBIF. Some areas are unnamed.'),
});

function identify({ id, name }: { id: string; name?: string | null | undefined }) {
  return { gadmGid: id, ...(name != null && { name }) };
}

function label({ gadmGid, name }: z.infer<typeof region>) {
  return name === undefined ? gadmGid : `${escapeMarkdownText(name)} (${gadmGid})`;
}

/** Search the area index independently of whether an area has occurrence records. */
export const gbifSearchGadmAreas = tool('gbif_search_gadm_areas', {
  title: 'Search GADM Areas',
  description:
    'Find administrative areas by name or list them within a GADM GID. Supply q, within or both. Try local names without unit types (Bayern, King). Check the level and higherRegions for namesakes before passing gadmGid to an occurrence tool. Only records with coordinates can match that filter.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'q' },
  input: z.object({
    q: z
      .string()
      .optional()
      .describe(
        'Area name. For example, sao paulo finds São Paulo. Omit or leave empty to list areas within a GID.',
      ),
    within: z
      .string()
      .optional()
      .describe(
        'Uppercase GID for the area itself and its subdivisions, such as CRI or USA.48_1. Omit or leave empty to search by name worldwide.',
      ),
    level: z
      .number()
      .int()
      .min(0)
      .max(3)
      .optional()
      .describe(
        'Administrative level, from country or territory (0) through subdivisions (1–3). Omit for all levels.',
      ),
    limit: readLimitSchema(z.number().int().min(1), 1000)
      .default(20)
      .describe('Areas per page (default 20, max 1000).'),
    offset: z.number().int().min(0).default(0).describe('Number of areas to skip.'),
  }),
  output: z.object({
    areas: z
      .array(
        region
          .extend({
            level: z.number().int().describe('Administrative level of this match.'),
            type: z.array(z.string()).describe('English unit types as published by GBIF.'),
            variantNames: z.array(z.string()).describe('Other names GBIF lists for this area.'),
            higherRegions: z
              .array(region.describe('One enclosing GADM unit.'))
              .describe('Enclosing areas in GBIF order, starting at country level.'),
          })
          .describe('An administrative area and its place in the GADM hierarchy.'),
      )
      .describe('Matching administrative areas in this page.'),
  }),
  enrichment: {
    totalCount: z.number().describe('All matching areas before paging.'),
    offset: z.number().describe('Start of this page, counting from zero.'),
    limit: z.number().describe('Applied page size.'),
    endOfRecords: z.boolean().describe('Whether GBIF marks this as the final page.'),
    notice: z
      .string()
      .optional()
      .describe('Next offset, limit adjustment or guidance on an empty result.'),
  },
  errors: [
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Both q and within are missing, either is whitespace only, within is malformed or GBIF rejects a filter.',
      recovery:
        'Supply a local area name in q or a GADM GID in within. For example, set within to CRI and level to 1 for the provinces of Costa Rica.',
    },
  ],
  async handler(input, ctx) {
    const params = omitEmptyFilters(input);
    const { q, within } = params;
    const invalid = blankTextFilterViolation({ q, within });
    if (invalid) throw ctx.fail('invalid_filter', invalid);
    if (q === undefined && within === undefined)
      throw ctx.fail('invalid_filter', 'An area name (q) or containing GID (within) is required.');
    if (within !== undefined && !GADM_KEY.test(within))
      throw ctx.fail(
        'invalid_filter',
        'The within GID must start with an uppercase letter. Use only uppercase letters, digits, dots and underscores.',
      );
    const clamp = clampReadLimit(input.limit, 1000, 'gbif_search_gadm_areas', 'limit', ctx);
    const { count, limit, offset, endOfRecords, results } = await getGbifService().searchGadmAreas(
      { ...params, limit: clamp.applied },
      ctx,
    );
    ctx.enrich({ totalCount: searchCount(count, results.length), limit, offset, endOfRecords });
    const notices = [clamp.notice];
    if (count === 0) {
      notices.push(
        q === undefined
          ? 'No areas matched. Check the GID or search by name using q alone.'
          : 'No areas matched. Try the local name without the unit type, or list areas using within and level alone.',
      );
    } else if (!results.length) {
      notices.push('No areas on this page. Reset offset to 0 or try a smaller offset.');
    } else if (!endOfRecords) {
      notices.push(
        `More areas remain. Repeat the same filters with offset ${offset + results.length}.`,
      );
    }
    const notice = notices.filter(Boolean).join(' ');
    if (notice) ctx.enrich.notice(notice);
    return {
      areas: results.map((area) => ({
        ...identify(area),
        level: area.gadmLevel,
        type: area.englishType,
        variantNames: area.variantName,
        higherRegions: area.higherRegions.map(identify),
      })),
    };
  },
  format: ({ areas }) => {
    const lines = [`**Areas:** ${areas.length}`];
    for (const area of areas) {
      lines.push(`- ${label(area)} · level ${area.level}`);
      if (area.type.length)
        lines.push(`  Types: ${area.type.map((v) => escapeMarkdownText(v)).join(', ')}`);
      if (area.variantNames.length)
        lines.push(`  Variants: ${area.variantNames.map((v) => escapeMarkdownText(v)).join(', ')}`);
      if (area.higherRegions.length)
        lines.push(`  Within: ${area.higherRegions.map(label).join(' › ')}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
