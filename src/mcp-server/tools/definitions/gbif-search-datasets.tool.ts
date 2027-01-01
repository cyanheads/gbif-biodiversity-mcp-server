/**
 * @fileoverview Search GBIF datasets by DOI, keyword, type, country, publishing
 * organization, or hosting organization.
 * @module mcp-server/tools/definitions/gbif-search-datasets
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { searchCount } from '@/services/gbif/search-count.js';
import { COUNTRY_FILTER_FORMS, countryValue, normalizeCountryFilters } from '../country-filters.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import {
  blankTextFilterViolation,
  escapeMarkdownText,
  isGbifUuid,
  omitEmptyFilters,
  stripHtml,
} from '../utils.js';

/**
 * Largest `offset + limit` GBIF's `/dataset/search` serves, whatever the filter. A
 * larger sum answers HTTP 500 at any offset, which a retry cannot change, so the
 * sum is checked before the request.
 */
const DATASET_SEARCH_CEILING = 125_000;

/** The index matches bare lowercase identifiers. Only resolver URLs carry URL encoding. */
function datasetDoi(value: string): string | undefined {
  let doi = value.trim();
  const resolver = /^https?:\/\/(?:dx\.)?doi\.org\//i.exec(doi);
  if (resolver) {
    try {
      doi = decodeURIComponent(doi.slice(resolver[0].length).split(/[?#]/, 1)[0] ?? '');
    } catch (error) {
      if (error instanceof URIError) return;
      throw error;
    }
  } else {
    doi = doi.replace(/^doi:/i, '').trimStart();
  }
  return /^10\.\d+\/\S+$/.test(doi) ? doi.toLowerCase() : undefined;
}

/**
 * Guidance when more datasets match than the ceiling lets a caller page to, or
 * `undefined` when every match is reachable. Emitted on every page rather than at
 * the wall, since the choice between paging and narrowing is made on the first.
 *
 * `type` leads the narrowing route because it partitions: every dataset carries
 * exactly one of the four types the filter accepts, so the four type totals sum to
 * the unfiltered total with nothing dropped and nothing counted twice.
 */
function overCeilingNotice(totalCount: number): string | undefined {
  if (totalCount <= DATASET_SEARCH_CEILING) return;
  return `${totalCount.toLocaleString('en-US')} datasets match, past the offset+limit ceiling of ${DATASET_SEARCH_CEILING.toLocaleString('en-US')} that GBIF's dataset search serves, so datasets deeper than that cannot be paged to. Narrow the search until it fits — type splits the index with no gap or overlap, since every dataset has exactly one of the four types, and q, publishingCountry, publishingOrg, and hostingOrg narrow it further.`;
}

/**
 * Empty-result and pagination-overshoot guidance.
 *
 * The empty case splits on whether both organization filters were applied.
 * GBIF intersects them, so a caller who put one organization key in both fields
 * asked for the datasets that organization published *and* hosts — usually
 * nothing, since most organizations run no installation of their own. Naming the
 * intersection is what separates that from a genuinely empty search.
 */
function buildNotice(args: {
  totalCount: number;
  datasetCount: number;
  offset: number;
  bothOrgFilters: boolean;
  doi: string | undefined;
  hasOtherFilters: boolean;
}): string | undefined {
  const { totalCount, datasetCount, offset, bothOrgFilters } = args;
  if (totalCount === 0) {
    if (args.doi) {
      const guidance = ['No indexed dataset matched this DOI under the supplied filters.'];
      if (args.doi.startsWith('10.15468/dl.'))
        guidance.push('GBIF download DOIs identify downloads, which this tool cannot open.');
      if (args.hasOtherFilters) guidance.push('Remove the other filters to search by DOI alone.');
      if (bothOrgFilters)
        guidance.push('GBIF intersects publishingOrg and hostingOrg, so both must match.');
      return guidance.join(' ');
    }
    return bothOrgFilters
      ? 'No datasets matched, and publishingOrg and hostingOrg were both applied. GBIF intersects them, so only a dataset one organization published and the other serves can match — drop whichever of the two is not the question. Otherwise try a shorter keyword or remove the type or country filter.'
      : 'No datasets matched. Try a shorter keyword, remove the type or country filter, or drop the organization filter — publishingOrg matches only datasets an organization published, hostingOrg only those its installation serves.';
  }
  if (datasetCount === 0 && offset > 0 && offset >= totalCount) {
    return `Offset ${offset} exceeds totalCount (${totalCount}). Reset offset to 0 or reduce it below ${totalCount} to page through results.`;
  }
  return;
}

export const gbifSearchDatasets = tool('gbif_search_datasets', {
  title: 'Search Datasets',
  description:
    'Search dataset metadata by DOI, keyword, type or organization. publishingCountry identifies the publisher’s country, not where observations were made. Use publishingOrg for the publisher’s key from gbif_search_publishers and hostingOrg for the organization serving the dataset. Returns dataset key, title, description, license, record count, DOI and publisher details. For datasets with indexed records of a taxon, call gbif_occurrence_facets with taxonKey, facet DATASET_KEY and includeLabels true. Each ranked page gives dataset keys, counts and available titles. Counts default to presences. Set occurrenceStatus to ANY to include absences and follow paging notices.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'q' },
  input: z.object({
    q: z
      .string()
      .optional()
      .describe(
        'Free-text metadata search across dataset title and description. Use doi for a dataset DOI. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    doi: z
      .string()
      .optional()
      .describe(
        'Dataset DOI such as 10.15468/aomfnb, optionally prefixed with doi: or supplied as a doi.org or dx.doi.org URL. Sent as a bare lowercase DOI and intersected with other filters. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    type: z
      .enum(['OCCURRENCE', 'CHECKLIST', 'METADATA', 'SAMPLING_EVENT'])
      .optional()
      .describe(
        'Filter by dataset type. OCCURRENCE for observation records, CHECKLIST for species lists.',
      ),
    publishingCountry: countryValue
      .optional()
      .describe(
        `Country of the organization that published the dataset. Use a value from a PUBLISHING_COUNTRY facet on gbif_occurrence_facets. ${COUNTRY_FILTER_FORMS} An empty string leaves this filter unset. Whitespace alone is invalid.`,
      ),
    publishingOrg: z
      .string()
      .optional()
      .describe(
        'UUID (8-4-4-4-12 hex, lowercase — GBIF matches these two keys case-sensitively, so an upper-cased rendering of a real key matches nothing) of the organization that published the dataset — the organization whose data it is, and the question a key from gbif_search_publishers is usually asking. The organization that serves it is hostingOrg, which matches a different set. Supplied together the two filters are intersected, not combined, so the same key in both fields returns only what that organization both published and serves. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    hostingOrg: z
      .string()
      .optional()
      .describe(
        'UUID (8-4-4-4-12 hex, lowercase — matched case-sensitively, as publishingOrg is) of the organization whose installation serves the dataset — distinct from the organization that published it, which is publishingOrg. Most organizations publish through an installation someone else runs, so a key from gbif_search_publishers matches nothing here for them. Supplied together the two filters are intersected, not combined. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    limit: readLimitSchema(z.number().int().min(1), 1000)
      .default(20)
      .describe('Number of datasets to return (default 20, max 1000).'),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        "Pagination offset. offset + limit may not exceed 125,000, the deepest page GBIF's dataset search serves; narrow a larger match with type, q, publishingCountry, publishingOrg, or hostingOrg instead of paging past it.",
      ),
  }),
  output: z.object({
    datasets: z
      .array(
        z
          .object({
            key: z.string().optional().describe('Dataset UUID for gbif_get_dataset chaining.'),
            title: z.string().optional().describe('Dataset title.'),
            type: z.string().optional().describe('Dataset type (OCCURRENCE, CHECKLIST, etc.).'),
            description: z
              .string()
              .optional()
              .describe('Brief description, truncated to a 300-character preview. May be absent.'),
            descriptionTruncated: z
              .boolean()
              .optional()
              .describe(
                'True when the description was shortened to the 300-char preview; call gbif_get_dataset with this key for the full text. Omitted when the dataset has no description.',
              ),
            license: z.string().optional().describe('License identifier. May be absent.'),
            doi: z.string().optional().describe('DOI for citation. May be absent.'),
            publishingCountry: z.string().optional().describe('Country code of the publisher.'),
            publishingOrganizationKey: z
              .string()
              .optional()
              .describe(
                'UUID of the organization that published the dataset. Pass it back to gbif_search_datasets as publishingOrg for every dataset this organization published. Absent when GBIF omits it.',
              ),
            publishingOrganizationTitle: z
              .string()
              .optional()
              .describe(
                'Name of the organization that published the dataset, as GBIF records it. Absent when GBIF omits it.',
              ),
            recordCount: z
              .number()
              .optional()
              .describe(
                'Occurrence records GBIF has indexed for this dataset, spanning every occurrenceStatus: absence records — surveys that looked for a taxon and did not find it — are counted alongside sightings, and on some datasets they are the overwhelming majority. For the sightings-only figure, call gbif_count_occurrences with this key; it defaults to occurrenceStatus PRESENT, so the two figures are expected to differ rather than one being wrong.',
              ),
          })
          .describe('A GBIF dataset with key, title, type, license, and record count.'),
      )
      .describe('Matching datasets.'),
  }),

  // Pagination context and recovery guidance — reaches both structuredContent and content[].
  enrichment: {
    totalCount: z.number().describe('Total matching datasets before pagination.'),
    offset: z.number().describe('Current pagination offset.'),
    limit: z.number().describe('Datasets returned in this page.'),
    endOfRecords: z.boolean().describe('True when there are no more results after this page.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when results are empty, a publishing country was normalized, paging overshot, an oversized read limit was clamped, or more datasets match than the 125,000 offset+limit ceiling lets a caller page to. Absent when none applies.',
      ),
  },

  errors: [
    {
      reason: 'pagination_cap_exceeded',
      code: JsonRpcErrorCode.ValidationError,
      when: "offset + limit exceeds 125,000, the deepest page GBIF's dataset search serves.",
      recovery:
        'Reduce offset or limit so their sum is at most 125,000; datasets past it cannot be paged to from this search. To reach a larger match, narrow it until it fits: type splits the index with no gap or overlap, since every dataset has exactly one of the four types, so page each type separately; q, publishingCountry, publishingOrg, and hostingOrg narrow it further.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A string filter contains only whitespace, doi is malformed, publishingOrg or hostingOrg is not a lowercase 8-4-4-4-12 hex UUID, publishingCountry names no country in the GBIF vocabulary, or GBIF rejected another filter value as malformed.',
      recovery: `To skip a text filter, omit it or send an empty string. Use a dataset doi such as 10.15468/aomfnb. Supply publishingOrg and hostingOrg exactly as gbif_search_publishers returns them in its key field, in lowercase 8-4-4-4-12 hex. For publishingCountry, take a code from a PUBLISHING_COUNTRY facet on gbif_occurrence_facets. ${COUNTRY_FILTER_FORMS}`,
    },
  ],

  async handler(input, ctx) {
    const clamp = clampReadLimit(input.limit, 1000, 'gbif_search_datasets', 'limit', ctx);
    input = { ...omitEmptyFilters(input), limit: clamp.applied };
    ctx.log.info('Searching datasets', { q: input.q, type: input.type });

    // On the applied limit, so a clamped page that fits is still sent.
    if (input.offset + input.limit > DATASET_SEARCH_CEILING) {
      throw ctx.fail(
        'pagination_cap_exceeded',
        `offset + limit (${input.offset + input.limit}) exceeds ${DATASET_SEARCH_CEILING.toLocaleString('en-US')}, the deepest page GBIF's dataset search serves. Reduce offset or limit, or narrow the search.`,
      );
    }

    const violation = blankTextFilterViolation({ q: input.q });
    if (violation) throw ctx.fail('invalid_filter', violation);
    const doi = input.doi === undefined ? undefined : datasetDoi(input.doi);
    if (input.doi !== undefined && doi === undefined)
      throw ctx.fail(
        'invalid_filter',
        'Expected doi in the form 10.<numeric registrant>/<suffix>, optionally prefixed with doi: or wrapped in a doi.org or dx.doi.org URL.',
      );

    // Unlike occurrence UUIDs, the registry matches organization keys case-sensitively.
    for (const [field, value] of [
      ['publishingOrg', input.publishingOrg],
      ['hostingOrg', input.hostingOrg],
    ] as const) {
      if (value !== undefined && !(isGbifUuid(value) && value === value.toLowerCase())) {
        throw ctx.fail(
          'invalid_filter',
          `${field} "${value}" is not a GBIF organization UUID in lowercase 8-4-4-4-12 hex form.`,
        );
      }
    }

    const { publishingCountry, notices: countryNotices } = normalizeCountryFilters(
      { publishingCountry: input.publishingCountry },
      (message) => ctx.fail('invalid_filter', message),
    );
    const raw = await getGbifService().searchDatasets(
      {
        ...(input.q !== undefined && { q: input.q }),
        ...(doi !== undefined && { doi }),
        ...(input.type && { type: input.type }),
        ...(publishingCountry !== undefined && { publishingCountry }),
        ...(input.publishingOrg !== undefined && { publishingOrg: input.publishingOrg }),
        ...(input.hostingOrg !== undefined && { hostingOrg: input.hostingOrg }),
        limit: input.limit,
        offset: input.offset,
      },
      ctx,
    );

    const datasets = (raw.results ?? []).map((r) => {
      const stripped = r.description ? stripHtml(r.description) : undefined;
      return {
        key: r.key,
        title: r.title,
        type: r.type,
        description: stripped?.slice(0, 300),
        ...(stripped !== undefined && { descriptionTruncated: stripped.length > 300 }),
        license: r.license,
        doi: r.doi,
        publishingCountry: r.publishingCountry,
        publishingOrganizationKey: r.publishingOrganizationKey,
        publishingOrganizationTitle: r.publishingOrganizationTitle,
        recordCount: r.numRecords ?? r.recordCount,
      };
    });

    const totalCount = searchCount(raw.count, datasets.length);
    const offset = raw.offset ?? input.offset;
    const limit = raw.limit ?? input.limit;
    const endOfRecords = raw.endOfRecords ?? true;

    ctx.enrich({ totalCount, offset, limit, endOfRecords });
    const notice = buildNotice({
      totalCount,
      datasetCount: datasets.length,
      offset,
      bothOrgFilters: input.publishingOrg !== undefined && input.hostingOrg !== undefined,
      doi,
      hasOtherFilters: Boolean(
        input.q || input.type || publishingCountry || input.publishingOrg || input.hostingOrg,
      ),
    });
    const combinedNotice = [clamp.notice, ...countryNotices, notice, overCeilingNotice(totalCount)]
      .filter(Boolean)
      .join(' ');
    if (combinedNotice) ctx.enrich.notice(combinedNotice);

    return { datasets };
  },

  format: (result) => {
    const lines: string[] = [`**Results:** ${result.datasets.length}`];
    /**
     * Stated once per page rather than per row, and only when a figure is
     * actually rendered. A `content[]`-only client never reads the field's
     * description, so without this the per-dataset totals arrive unscoped.
     */
    if (result.datasets.some((ds) => ds.recordCount != null)) {
      lines.push(
        'Record counts span every occurrenceStatus, absences included. gbif_count_occurrences with a dataset key counts sightings only by default.',
      );
    }
    for (const raw of result.datasets) {
      const ds = {
        ...raw,
        title: raw.title && escapeMarkdownText(raw.title),
        key: raw.key && escapeMarkdownText(raw.key),
        type: raw.type && escapeMarkdownText(raw.type),
        license: raw.license && escapeMarkdownText(raw.license),
        doi: raw.doi && escapeMarkdownText(raw.doi),
        publishingCountry: raw.publishingCountry && escapeMarkdownText(raw.publishingCountry),
        publishingOrganizationKey:
          raw.publishingOrganizationKey && escapeMarkdownText(raw.publishingOrganizationKey),
        publishingOrganizationTitle:
          raw.publishingOrganizationTitle && escapeMarkdownText(raw.publishingOrganizationTitle),
        description: raw.description && escapeMarkdownText(raw.description, false),
      };
      lines.push(`\n## ${ds.title ?? 'Untitled dataset'}`);
      if (ds.key) lines.push(`**Key:** ${ds.key}`);
      if (ds.type) lines.push(`**Type:** ${ds.type}`);
      if (ds.license) lines.push(`**License:** ${ds.license}`);
      if (ds.doi) lines.push(`**DOI:** ${ds.doi}`);
      if (ds.publishingCountry) lines.push(`**Publishing country:** ${ds.publishingCountry}`);
      if (ds.publishingOrganizationTitle)
        lines.push(`**Publishing organization:** ${ds.publishingOrganizationTitle}`);
      if (ds.publishingOrganizationKey)
        lines.push(`**Publishing organization key:** ${ds.publishingOrganizationKey}`);
      if (ds.recordCount != null) lines.push(`**Records:** ${ds.recordCount.toLocaleString()}`);
      if (ds.description)
        lines.push(
          ds.descriptionTruncated
            ? `${ds.description}… (description truncated — full text via \`gbif_get_dataset\`)`
            : ds.description,
        );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
