/**
 * @fileoverview Search GBIF publishing organizations by name or country.
 * @module mcp-server/tools/definitions/gbif-search-publishers
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { searchCount } from '@/services/gbif/search-count.js';
import { COUNTRY_FILTER_FORMS, countryValue, normalizeCountryFilters } from '../country-filters.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import { blankTextFilterViolation, escapeMarkdownText, omitEmptyFilters } from '../utils.js';

/** Empty-result and pagination-overshoot guidance. */
function buildNotice(args: {
  totalCount: number;
  publisherCount: number;
  offset: number;
}): string | undefined {
  const { totalCount, publisherCount, offset } = args;
  if (totalCount === 0) {
    return 'No publishers matched. Try a shorter name fragment or remove the country filter.';
  }
  if (publisherCount === 0 && offset > 0 && offset >= totalCount) {
    return `Offset ${offset} exceeds totalCount (${totalCount}). Reset offset to 0 or reduce it below ${totalCount} to page through results.`;
  }
  return;
}

export const gbifSearchPublishers = tool('gbif_search_publishers', {
  title: 'Search Publishers',
  description:
    'Search organizations registered with GBIF by name fragment or country. ' +
    'Returns organization key, title, and country — sufficient to chain into gbif_search_datasets ' +
    'as publishingOrg for the datasets an organization published, or as hostingOrg for the ones ' +
    'its own installation serves, or to understand who publishes data for a region. ' +
    'publishingOrg is the usual chain: most organizations publish through an installation ' +
    'someone else runs, so hostingOrg matches nothing for them.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'q' },
  input: z.object({
    q: z
      .string()
      .optional()
      .describe(
        'Name fragment to search for. Matches organization names. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    country: countryValue
      .optional()
      .describe(
        `Country of the publishing organization. ${COUNTRY_FILTER_FORMS} An empty string searches every country. Whitespace alone is invalid.`,
      ),
    limit: readLimitSchema(z.number().int().min(1), 1000)
      .default(20)
      .describe('Number of organizations to return (default 20, max 1000).'),
    offset: z.number().int().min(0).default(0).describe('Pagination offset.'),
  }),
  output: z.object({
    publishers: z
      .array(
        z
          .object({
            key: z
              .string()
              .optional()
              .describe(
                'Organization UUID. Chains into gbif_search_datasets as publishingOrg for the datasets this organization published, or as hostingOrg for the ones its own installation serves — publishingOrg is the usual one, since most organizations host nothing.',
              ),
            title: z.string().optional().describe('Organization name.'),
            country: z.string().optional().describe('ISO 3166-1 alpha-2 country code.'),
            city: z.string().optional().describe('City. May be absent.'),
          })
          .describe('A GBIF-registered publishing organization.'),
      )
      .describe('Matching organizations.'),
  }),

  // Pagination context and recovery guidance — reaches both structuredContent and content[].
  enrichment: {
    totalCount: z.number().describe('Total matching organizations before pagination.'),
    offset: z.number().describe('Current pagination offset.'),
    limit: z.number().describe('Organizations returned in this page.'),
    endOfRecords: z.boolean().describe('True when there are no more results after this page.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when the country was normalized, results are empty, paging overshot, or an oversized read limit was clamped. Absent when none applies.',
      ),
  },

  errors: [
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'q or country contains only whitespace, the country is unknown, or GBIF rejected a filter.',
      recovery: `To skip a text filter, omit it or send an empty string. ${COUNTRY_FILTER_FORMS} For example, use GB, GBR, UNITED_KINGDOM or United Kingdom instead of Britain or UK.`,
    },
  ],

  async handler(input, ctx) {
    const clamp = clampReadLimit(input.limit, 1000, 'gbif_search_publishers', 'limit', ctx);
    input = { ...omitEmptyFilters(input), limit: clamp.applied };
    ctx.log.info('Searching publishers', { q: input.q, country: input.country });
    const violation = blankTextFilterViolation({ q: input.q });
    if (violation) throw ctx.fail('invalid_filter', violation);

    const { country, notices } = normalizeCountryFilters({ country: input.country }, (message) =>
      ctx.fail('invalid_filter', message),
    );
    const raw = await getGbifService().searchPublishers(
      {
        ...(input.q !== undefined && { q: input.q }),
        ...(typeof country === 'string' && { country }),
        limit: input.limit,
        offset: input.offset,
      },
      ctx,
    );

    const publishers = (raw.results ?? []).map((r) => ({
      key: r.key,
      title: r.title,
      country: r.country,
      city: r.city,
    }));

    const totalCount = searchCount(raw.count, publishers.length);
    const offset = raw.offset ?? input.offset;
    const limit = raw.limit ?? input.limit;
    const endOfRecords = raw.endOfRecords ?? true;

    ctx.enrich({ totalCount, offset, limit, endOfRecords });
    const notice = buildNotice({ totalCount, publisherCount: publishers.length, offset });
    const combinedNotice = [clamp.notice, ...notices, notice].filter(Boolean).join(' ');
    if (combinedNotice) ctx.enrich.notice(combinedNotice);

    return { publishers };
  },

  format: (result) => {
    const lines: string[] = [`**Results:** ${result.publishers.length}`];
    for (const pub of result.publishers) {
      lines.push(`\n- **${escapeMarkdownText(pub.title ?? 'Unknown')}**`);
      if (pub.key) lines.push(`  Key: ${pub.key}`);
      const location: string[] = [];
      if (pub.city) location.push(escapeMarkdownText(pub.city));
      if (pub.country) location.push(pub.country);
      if (location.length > 0) lines.push(`  Location: ${location.join(', ')}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
