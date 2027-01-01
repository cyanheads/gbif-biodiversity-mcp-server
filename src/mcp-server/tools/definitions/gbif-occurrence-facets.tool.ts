/**
 * @fileoverview Aggregate GBIF occurrence counts by a facet dimension.
 * @module mcp-server/tools/definitions/gbif-occurrence-facets
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { searchCount } from '@/services/gbif/search-count.js';
import {
  COL_XR_CHECKLIST_KEY,
  type FacetLabelKind,
  OCCURRENCE_STATUS_VALUES,
} from '@/services/gbif/types.js';
import { COUNTRY_FILTER_FORMS, countryValue } from '../country-filters.js';
import { occurrenceQueryNotices } from '../occurrence-query-notices.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import {
  basisOfRecordFilter,
  countryFilter,
  escapeMarkdownText,
  exactCoordinateMatchNotice,
  GADM_KEY,
  IUCN_CATEGORY_NOTICE,
  isColTaxonKey,
  isGbifUuid,
  occurrenceFilters,
  occurrenceScope,
  occurrenceScopeSchema,
  occurrenceStatusNotice,
  omitEmptyFilters,
  sharedOccurrenceFilterFields,
  TAXON_KEY_LIMIT,
  taxonKeyFilter,
  validateOccurrenceFilters,
} from '../utils.js';

const FACET_VALUES = [
  'CONTINENT',
  'START_DAY_OF_YEAR',
  'LIFE_STAGE',
  'SEX',
  'VERBATIM_SCIENTIFIC_NAME',
  'BASIS_OF_RECORD',
  'COUNTRY',
  'STATE_PROVINCE',
  'YEAR',
  'DATASET_KEY',
  'KINGDOM_KEY',
  'PHYLUM_KEY',
  'CLASS_KEY',
  'ORDER_KEY',
  'FAMILY_KEY',
  'GENUS_KEY',
  'SPECIES_KEY',
  'PUBLISHING_COUNTRY',
  'MONTH',
  'OCCURRENCE_STATUS',
  'IUCN_RED_LIST_CATEGORY',
  'GADM_LEVEL_0_GID',
  'GADM_LEVEL_1_GID',
  'GADM_LEVEL_2_GID',
  'GADM_LEVEL_3_GID',
  'INSTITUTION_CODE',
  'MEDIA_TYPE',
  'RECORDED_BY',
  'PUBLISHING_ORG',
  'TYPE_STATUS',
  'ESTABLISHMENT_MEANS',
  'LICENSE',
] as const;

/**
 * Dimensions whose buckets are keys `includeLabels` can name: registry keys, and the
 * GADM GIDs, which name nothing a caller can read (`ESP.11_1`). The rest are codes or
 * verbatim values that read as they are — country codes, years — and are never looked
 * up. A `taxon` dimension's kind turns `colTaxon` under the Catalogue of Life.
 */
const LABELED_FACETS: Partial<Record<(typeof FACET_VALUES)[number], FacetLabelKind>> = {
  KINGDOM_KEY: 'taxon',
  PHYLUM_KEY: 'taxon',
  CLASS_KEY: 'taxon',
  ORDER_KEY: 'taxon',
  FAMILY_KEY: 'taxon',
  GENUS_KEY: 'taxon',
  SPECIES_KEY: 'taxon',
  DATASET_KEY: 'dataset',
  PUBLISHING_ORG: 'organization',
  GADM_LEVEL_0_GID: 'gadm',
  GADM_LEVEL_1_GID: 'gadm',
  GADM_LEVEL_2_GID: 'gadm',
  GADM_LEVEL_3_GID: 'gadm',
};

/** A backbone taxon key as a facet bucket names it; anything else is not a `/species/{key}` segment. */
const TAXON_KEY = /^\d+$/;

/**
 * The tool's half of each label kind; the service's `FACET_LABEL_LOOKUPS` holds the
 * request and the parse. `isKey` admits only bucket names shaped like the kind's
 * keys, because a name becomes a request path segment or parameter and bucket names
 * are upstream text; a name it refuses is never looked up and counts as unlabeled.
 * `lookup` says where an unlabeled bucket's name can be read instead.
 */
const LABEL_KINDS = {
  taxon: {
    isKey: (name) => TAXON_KEY.test(name),
    lookup: 'pass one as taxonKey to gbif_get_species for its name',
  },
  colTaxon: {
    isKey: isColTaxonKey,
    lookup:
      "pass one as checklistTaxonKey, with the same checklistKey, to gbif_search_occurrences, whose rows name each record's taxon",
  },
  dataset: { isKey: isGbifUuid, lookup: 'pass one as datasetKey to gbif_get_dataset for its name' },
  organization: {
    isKey: isGbifUuid,
    lookup:
      'pass one as publishingOrg to gbif_search_datasets, whose rows name it as publishingOrganizationTitle',
  },
  gadm: {
    isKey: (name) => GADM_KEY.test(name),
    lookup:
      'pass one as gadmGid to gbif_search_occurrences and read the gadm field of gbif_get_occurrence on a returned record for its name',
  },
} satisfies Record<FacetLabelKind, { isKey: (name: string) => boolean; lookup: string }>;

/**
 * Total budget for one call's label lookups, queue time included. The facet request
 * before them can take about 49 s at the default 10 s per attempt (four attempts
 * plus backoff), so the two together stay under the 60 s request timeout MCP SDK
 * clients apply.
 */
const LABEL_DEADLINE_MS = 10_000;
const LABEL_DEADLINE_SECONDS = LABEL_DEADLINE_MS / 1000;

/** GBIF rejects larger start offsets even if the requested page would be empty. */
const FACET_MAX_OFFSET = 10_000;
// GBIF serves at most 1,000 buckets on GET. Reserve the last one for lookahead on both routes.
const FACET_MAX_LIMIT = 999;
const LABELED_MAX_LIMIT = 100;
const FACET_NARROWING =
  'Narrow the scope and page each part from facetOffset 0 with the other filters unchanged. For GENUS_KEY or SPECIES_KEY, split by a class or order taxonKey from gbif_match_species (checklistTaxonKey under the Catalogue of Life checklistKey). To split by country, year, basisOfRecord, or a datasetKey from a DATASET_KEY facet, combine counts for buckets that recur across disjoint parts.';

/** Keep successive addresses contiguous where the next start is still reachable. */
function facetContinuation(offset: number, limit: number, maximum: number): string {
  const nextOffset = offset + limit;
  const prefix = `Showing ${limit} facet values; more remain.`;
  if (nextOffset >= FACET_MAX_OFFSET + FACET_MAX_LIMIT) {
    return `${prefix} GBIF limits facetOffset to 10,000 and no later page can be fetched. ${FACET_NARROWING}`;
  }
  if (nextOffset > FACET_MAX_OFFSET) {
    const overlap = nextOffset - FACET_MAX_OFFSET;
    const page =
      overlap === LABELED_MAX_LIMIT && maximum === LABELED_MAX_LIMIT
        ? `${FACET_MAX_LIMIT} without includeLabels`
        : String(maximum);
    return `${prefix} Re-call with facetOffset ${FACET_MAX_OFFSET} and facetLimit ${page} for the final reachable page. Its first ${overlap} values overlap this page.`;
  }
  const nextLimit =
    nextOffset === FACET_MAX_OFFSET ? maximum : Math.min(limit, FACET_MAX_OFFSET - nextOffset);
  const limitChange = nextLimit === limit ? '' : ` and facetLimit ${nextLimit}`;
  return `${prefix} Re-call with facetOffset ${nextOffset}${limitChange} for the next page.`;
}

export const gbifOccurrenceFacets = tool('gbif_occurrence_facets', {
  title: 'Occurrence Facet Aggregation',
  description:
    'Aggregate occurrence counts across a dimension (COUNTRY, STATE_PROVINCE, YEAR, BASIS_OF_RECORD, DATASET_KEY, KINGDOM_KEY, etc.). Returns one page of facet values ranked by count descending — the top facetLimit at facetOffset 0, a later slice of the same ranking past that. No record payloads returned. Core tool for distribution analysis and trend queries: "which countries have the most records for this species?", "how has observation volume changed since 2010?". Key and GADM dimensions (KINGDOM_KEY through SPECIES_KEY, DATASET_KEY, PUBLISHING_ORG, GADM_LEVEL_0_GID through GADM_LEVEL_3_GID) return bare keys; includeLabels names the taxon, dataset, publishing organization, or administrative area behind each one on the page. Scope the aggregation with taxonKey (or checklistTaxonKey with checklistKey, for a Catalogue of Life key), country, publishingCountry, stateProvince, q (full text), verbatimScientificName, continent, startDayOfYear, lifeStage, sex, gadmGid, year, month or a month range, eventDate (a date or date range), scientificName, latitude/longitude ranges, hasCoordinate, hasGeospatialIssue, isInCluster, coordinateUncertaintyInMeters, elevation and depth ranges, geometry and geoDistance (a radius around a point; all spatial filters intersect), basisOfRecord, datasetKey, publishingOrg, catalogNumber, institutionCode, recordedBy, mediaType, typeStatus, establishmentMeans, license, occurrenceStatus, or iucnRedListCategory filters. country, continent, lifeStage, sex, basisOfRecord, taxonKey, checklistTaxonKey, mediaType, typeStatus, establishmentMeans, license, and iucnRedListCategory each take one value or an array: values within one filter are OR-ed, so an array aggregates into one ranking, and different filters still intersect, except that GBIF unions a taxon key with scientificName. Also the way to split a result set too large for gbif_search_occurrences to page (offset+limit caps at 100,001): facet by DATASET_KEY, then search each datasetKey on its own. Aggregates sightings only by default, matching gbif_search_occurrences and gbif_count_occurrences; to measure the presence/absence split itself, pass facet OCCURRENCE_STATUS with occurrenceStatus ANY.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'q', dimension: 'facet', limit: 'facetLimit' },
  input: z.object({
    scientificName: z
      .string()
      .optional()
      .describe(
        'Scientific name, which GBIF resolves to its accepted taxon, so a synonym scopes the records of that taxon; a name shared across kingdoms, such as Oenanthe (a bird genus and a plant genus), matches nothing — use taxonKey from gbif_match_species with kingdom set for one. With taxonKey GBIF takes their union (OR), not their intersection, yet a name GBIF cannot resolve (one shared across kingdoms, or one it does not know) empties the combined aggregation, the taxonKey records included. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    hasCoordinate: z
      .boolean()
      .optional()
      .describe(
        'True includes records with coordinates; false only records without coordinates. Omit for both.',
      ),
    facet: z
      .enum(FACET_VALUES)
      .describe(
        'Dimension to aggregate by (e.g., COUNTRY, YEAR, BASIS_OF_RECORD, SPECIES_KEY, OCCURRENCE_STATUS, IUCN_RED_LIST_CATEGORY). CONTINENT, LIFE_STAGE, SEX, START_DAY_OF_YEAR and VERBATIM_SCIENTIFIC_NAME values pass back as continent, lifeStage, sex, startDayOfYear and verbatimScientificName. Records missing a value drop out. LIFE_STAGE buckets overlap because broader terms include narrower ones. To find the earliest indexed day, request all 366 day buckets and compare day numbers. A month-long event can count on its first day. DATASET_KEY is the first cut when a result set is too large to page: every occurrence carries exactly one datasetKey, so its buckets cover totalOccurrences with no gap or overlap. BASIS_OF_RECORD and PUBLISHING_COUNTRY are gap-free second cuts for a dataset bucket still too large; both have a matching filter on the occurrence tools. A dimension a record can lack drops that record from every bucket: YEAR loses undated records; MONTH, STATE_PROVINCE, SPECIES_KEY, INSTITUTION_CODE, MEDIA_TYPE, RECORDED_BY, TYPE_STATUS, and ESTABLISHMENT_MEANS lose records lacking that dimension; GADM_LEVEL_0_GID, GADM_LEVEL_1_GID, GADM_LEVEL_2_GID, and GADM_LEVEL_3_GID lose records without coordinates or outside every GADM unit at that level — each even where the occurrence tools can filter on it. MEDIA_TYPE and RECORDED_BY buckets also overlap: a record with two media types or two collectors counts in each, so their sums can exceed totalOccurrences. TYPE_STATUS and ESTABLISHMENT_MEANS buckets overlap the same way: a record counts under its concept and every broader one (an Isolectotype also under Lectotype and Type, a nativeReintroduced record also under native). GADM buckets are GIDs to pass back as gadmGid; INSTITUTION_CODE buckets come back lowercased and institutionCode takes them unchanged; RECORDED_BY buckets are the exact spellings recordedBy matches; PUBLISHING_ORG, TYPE_STATUS, ESTABLISHMENT_MEANS, and LICENSE buckets pass back unchanged as publishingOrg, typeStatus, establishmentMeans, and license. OCCURRENCE_STATUS buckets read DETECTED and NOT_DETECTED, the current GBIF names for PRESENT and ABSENT, and pass back unchanged as occurrenceStatus. KINGDOM_KEY through SPECIES_KEY buckets are Backbone keys to pass back as taxonKey. Under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b they are Catalogue of Life keys to pass back as checklistTaxonKey, some all digits (8288, the genus Tringa) yet never Backbone keys. IUCN_RED_LIST_CATEGORY counts categories indexed on records, including NE from some records matched to synonyms of listed species. A category-filtered SPECIES_KEY facet finds only species with a matching record in scope. Sums are comparable only across the same occurrenceStatus scope.',
      ),
    taxonKey: taxonKeyFilter()
      .optional()
      .describe(
        `Backbone taxon key to scope the aggregation, or an array of up to ${TAXON_KEY_LIMIT} keys to aggregate records of any of them into one ranking. Matches the given taxon and all descendant taxa (subspecies, varieties, etc.). Rejected under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b — scope by a Catalogue of Life key with checklistTaxonKey there.`,
      ),
    country: countryFilter()
      .optional()
      .describe(
        `Where the occurrence was recorded. Use publishingCountry to filter by the publisher's country. Pass one country or a nonempty array of nonblank countries to aggregate records from any member. Use a value from a COUNTRY facet to drill into that bucket. ${COUNTRY_FILTER_FORMS} An empty string leaves this filter unset. Whitespace alone is invalid.`,
      ),
    publishingCountry: countryValue
      .optional()
      .describe(
        `Country of the organization that published the record. Use country for where the occurrence was observed. Use a value from a PUBLISHING_COUNTRY facet to drill into that bucket. ${COUNTRY_FILTER_FORMS} An empty string leaves this filter unset. Whitespace alone is invalid.`,
      ),
    stateProvince: z
      .string()
      .optional()
      .describe(
        'State, province, or first-level administrative division, matched as a verbatim string — exact and case-sensitive. Pass back a value this tool returned under facet STATE_PROVINCE rather than a guessed one: GBIF stores what each dataset recorded without normalizing it, so "England", "England - Greater London", and "Greater London" are three distinct values, "england" is none of them, and an unmatched value aggregates zero records rather than erroring. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    basisOfRecord: basisOfRecordFilter()
      .optional()
      .describe(
        'Scope to a specific basis of record, or to any of an array of them (["PRESERVED_SPECIMEN", "FOSSIL_SPECIMEN"] aggregates both).',
      ),
    geometry: z
      .string()
      .optional()
      .describe(
        'WKT polygon to scope the aggregation to a geographic area (e.g., POLYGON((8 47, 9 47, 9 48, 8 48, 8 47))). Coordinates are longitude latitude. All supplied spatial filters intersect: decimalLatitude and decimalLongitude remain active and restrict results to the overlap. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    datasetKey: z
      .string()
      .optional()
      .describe(
        'Scope the aggregation to a single dataset by its GBIF dataset UUID (8-4-4-4-12 hex). Obtain one from gbif_search_datasets, gbif_get_dataset, a DATASET_KEY facet, or the datasetKey field on an occurrence record. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    occurrenceStatus: z
      .enum(OCCURRENCE_STATUS_VALUES)
      .default('PRESENT')
      .describe(
        'Presence/absence scope. Defaults to PRESENT so the aggregation counts sightings, not the surveys that looked and found nothing, and agrees with gbif_count_occurrences on the same filters. Use ANY for both — required to see both buckets when facet is OCCURRENCE_STATUS — or ABSENT for non-observations alone. DETECTED and NOT_DETECTED, the spelling records and OCCURRENCE_STATUS buckets carry, select the same records as PRESENT and ABSENT and are sent as given.',
      ),
    ...sharedOccurrenceFilterFields(),
    facetLimit: readLimitSchema(z.number().int().min(1), FACET_MAX_LIMIT)
      .default(10)
      .describe(
        `Maximum facet values to return (default 10, up to ${FACET_MAX_LIMIT}). On dimensions with label lookups, includeLabels limits the page to ${LABELED_MAX_LIMIT}. Larger requests are clamped with a notice or rejected when clamping is disabled.`,
      ),
    facetOffset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based start in the ranked facet values, from 0 through 10,000. Larger starting offsets fail as pagination_cap_exceeded. Follow the notice for the next facetOffset and any adjusted facetLimit. The page starting at 10,000 can return 999 values, or 100 with label lookups. Narrow the scope and start at 0 to reach buckets beyond that page.',
      ),
    includeLabels: z
      .boolean()
      .default(false)
      .describe(
        `True names what each bucket on the returned page identifies with a label: the canonicalName for a KINGDOM_KEY, PHYLUM_KEY, CLASS_KEY, ORDER_KEY, FAMILY_KEY, GENUS_KEY, or SPECIES_KEY bucket, read from the Catalogue of Life when checklistKey selects it and from the Backbone otherwise; the dataset title for a DATASET_KEY bucket; the organization title for a PUBLISHING_ORG bucket; the administrative area's name for a GADM_LEVEL_0_GID, GADM_LEVEL_1_GID, GADM_LEVEL_2_GID, or GADM_LEVEL_3_GID bucket. Costs one extra GBIF request per bucket, up to the applied facetLimit (at most ${LABELED_MAX_LIMIT} on a labeled page), all bounded by one ${LABEL_DEADLINE_SECONDS} s deadline; a bucket whose lookup fails, finds no name, or misses the deadline comes back without a label and is counted in notice. The other dimensions are codes or values that read as they are, and it looks nothing up for them. Leave it false when keys are enough, as when partitioning by DATASET_KEY.`,
      ),
  }),
  output: z.object({
    facet: z.string().describe('The facet dimension aggregated.'),
    totalOccurrences: z.number().describe('Total matching occurrences across all facet values.'),
    counts: z
      .array(
        z
          .object({
            name: z.string().describe('Facet value (country code, year, basisOfRecord, etc.).'),
            count: z.number().describe('Occurrence count for this facet value.'),
            label: z
              .string()
              .optional()
              .describe(
                'Name of the taxon (its canonicalName), dataset (its title), publishing organization (its title), or GADM administrative area (its name) the key identifies. Present only with includeLabels on a KINGDOM_KEY through SPECIES_KEY, DATASET_KEY, PUBLISHING_ORG, or GADM_LEVEL_0_GID through GADM_LEVEL_3_GID facet, and only when the lookup for this bucket found a name.',
              ),
          })
          .describe('A facet value with its occurrence count.'),
      )
      .describe(
        'Facet values ranked by count descending — one page of up to facetLimit entries starting at facetOffset, not necessarily the top ones.',
      ),
  }),

  // Agent-facing context — reaches both structuredContent and content[].
  enrichment: {
    scope: occurrenceScopeSchema,
    facetLimit: z.number().describe('Maximum facet values applied to this page after any clamp.'),
    facetOffset: z.number().describe('Zero-based offset applied to the ranked facet values.'),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'Present and true only when an extra upstream bucket proves more values exist, even if GBIF will not serve a later page. Absent when the scope is exhausted, including an exactly full page.',
      ),
    shown: z
      .number()
      .optional()
      .describe('Facet values returned in this page when the page was capped. Absent otherwise.'),
    cap: z
      .number()
      .optional()
      .describe(
        'facetLimit applied when the page was capped. Follow notice for the next page or to narrow the scope. Absent otherwise.',
      ),
    occurrenceStatus: z
      .string()
      .describe(
        'The presence/absence filter applied upstream, as sent — PRESENT or DETECTED for sightings, ABSENT or NOT_DETECTED for absences, or ANY when no filter was sent. Says what totalOccurrences and every bucket cover.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when q has multiple terms, a zero-total lookup finds an unknown or foreign key among the first ten distinct keys, or when no facet values were returned, a read limit was clamped, a lookahead bucket proves more remain (naming the next request within the 10,000 maximum start offset or advising narrower scopes when no later page can be fetched), includeLabels left buckets without a label, a scientificName or an exact-match stateProvince, gadmGid, or recordedBy filter matched nothing, a decimalLatitude, decimalLongitude, coordinateUncertaintyInMeters, elevation, or depth without a comma matched only that exact value, or a presence/absence filter narrowed the aggregation. Absent only when none applies.',
      ),
  },

  enrichmentTrailer: { scope: { render: (scope) => `**scope:** ${JSON.stringify(scope)}` } },

  errors: [
    {
      reason: 'pagination_cap_exceeded',
      code: JsonRpcErrorCode.ValidationError,
      when: 'facetOffset exceeds 10,000, the maximum start offset GBIF allows.',
      recovery: `Keep facetOffset at most 10,000. The final page can return up to ${FACET_MAX_LIMIT} buckets (${LABELED_MAX_LIMIT} with label lookups) starting at 10,000. ${FACET_NARROWING}`,
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'With clamping disabled, facetLimit exceeds 100 on a dimension with label lookups enabled. A string scope filter contains only whitespace or a country, continent, lifeStage, sex, typeStatus, establishmentMeans, or checklistTaxonKey array contains a blank member, decimalLatitude, decimalLongitude, coordinateUncertaintyInMeters, elevation, depth, year, month, or eventDate is a bare "*", coordinateUncertaintyInMeters, year, month, elevation, or depth has whitespace between a "*" end and the comma, geoDistance is not latitude,longitude,distance with the distance in a lowercase km or m unit, datasetKey or publishingOrg is not an 8-4-4-4-12 hex UUID, gadmGid holds a character other than an uppercase letter, digit, dot, or underscore, an invalid checklistTaxonKey, an invalid startDayOfYear, taxonKey was supplied under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b or checklistTaxonKey without it, a continent, lifeStage, sex, typeStatus or establishmentMeans value names no concept in its GBIF vocabulary, country or publishingCountry names no country in the GBIF vocabulary, or GBIF rejected another filter as malformed.',
      recovery:
        'The message names the rejected value. For a labeled page, set facetLimit to at most 100 or omit includeLabels. To skip a text filter, omit it or send an empty string. Remove blank array members. Otherwise correct that one filter: geometry is a closed WKT ring in longitude latitude order, geoDistance is latitude,longitude,distance with the distance ending in km or m ("38.17,-3.95,25km"), year, month, and eventDate are a single value or "min,max", where "*" may stand for an open end ("*,1990", "2020,*", written with no whitespace between the "*" and the comma) but never for the whole value, the coordinate ranges are "min,max" (a value without a comma matches only that exact value), and so are elevation and depth, datasetKey is a UUID from gbif_search_datasets, publishingOrg is an organization UUID from gbif_search_publishers, gadmGid is an uppercase GADM GID from gbif_search_gadm_areas or a value such as ESP.1_1 from a GADM_LEVEL_0_GID through GADM_LEVEL_3_GID facet or the gadm field of gbif_get_occurrence, taxonKey takes a Backbone key and checklistTaxonKey a Catalogue of Life key such as 3WSJV, BOLD.ACV6643 or SH0156900.10FU from gbif_match_species, the second only with checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b and the first with the Backbone or no checklistKey, and startDayOfYear takes days 1–366 or an ordered range. For continent, sex, lifeStage, typeStatus and establishmentMeans use a code or concept the message lists. For country and publishingCountry use GBIF codes, titles, or enum names. Codes ignore outer spaces and case. Titles and enum names also ignore accents, spaces, hyphens, periods, apostrophes and underscores. Take a canonical code from a COUNTRY or PUBLISHING_COUNTRY facet.',
    },
  ],

  async handler(input, ctx) {
    const {
      facet,
      facetLimit: requestedLimit,
      facetOffset,
      includeLabels,
      ...filters
    } = omitEmptyFilters(input);
    const facetKind = includeLabels ? LABELED_FACETS[facet] : undefined;
    const maximum = facetKind ? LABELED_MAX_LIMIT : FACET_MAX_LIMIT;
    if (facetKind && requestedLimit > maximum && !getServerConfig().clampReadLimits) {
      throw ctx.fail(
        'invalid_filter',
        `facetLimit ${requestedLimit} exceeds ${maximum} for ${facet} with includeLabels. Omit includeLabels to request up to ${FACET_MAX_LIMIT} values.`,
      );
    }
    const clamp = clampReadLimit(
      requestedLimit,
      maximum,
      'gbif_occurrence_facets',
      'facetLimit',
      ctx,
    );
    const facetLimit = clamp.applied;
    ctx.log.info('Fetching occurrence facets', { facet, taxonKey: filters.taxonKey });

    if (facetOffset > FACET_MAX_OFFSET) {
      throw ctx.fail(
        'pagination_cap_exceeded',
        `facetOffset ${facetOffset} exceeds 10,000, the maximum start offset GBIF allows.`,
      );
    }

    const { notices: countryNotices, ...countries } = validateOccurrenceFilters(
      filters,
      (message) => ctx.fail('invalid_filter', message),
    );
    const normalizedFilters = { ...filters, ...countries };
    const service = getGbifService();
    // The checklist says whose key a taxon bucket is, never its shape: 8288 is a COL genus and a Backbone family.
    const labelKind =
      facetKind === 'taxon' && filters.checklistKey === COL_XR_CHECKLIST_KEY
        ? 'colTaxon'
        : facetKind;
    // An unreachable label route is refused before the aggregation request is spent.
    if (labelKind) service.facetLabelRoot(labelKind);
    const raw = await service.getOccurrenceFacets(
      { ...occurrenceFilters(normalizedFilters), facet, facetLimit: facetLimit + 1, facetOffset },
      ctx,
    );

    const facetData = raw.facets?.find((f) => f.field?.toUpperCase() === facet);
    const buckets = facetData?.counts ?? [];
    // Buckets can overlap. One positive bucket, even in the lookahead, rules out a zero.
    const hasHits = buckets.some(({ count }) => count !== undefined && count > 0);
    const totalOccurrences = searchCount(raw.count, hasHits ? 1 : raw.results?.length);
    const page = buckets.slice(0, facetLimit).map(({ name, count }) => {
      if (typeof name !== 'string')
        throw serializationError(
          'GBIF returned a facet bucket without a name. Retry the facet request.',
        );
      return { name, count: searchCount(count) };
    });

    // Labels cover the exposed page only — never the lookahead bucket.
    const labels =
      labelKind &&
      (await service.getFacetLabels(
        {
          kind: labelKind,
          keys: page.map((c) => c.name).filter(LABEL_KINDS[labelKind].isKey),
          deadlineMs: LABEL_DEADLINE_MS,
        },
        ctx,
      ));
    const counts = page.map((c) => {
      const label = labels?.get(c.name);
      return label === undefined ? c : { ...c, label };
    });
    const unlabeled = labels ? counts.filter((c) => !('label' in c)).length : 0;

    ctx.enrich({
      facetLimit,
      facetOffset,
      occurrenceStatus: filters.occurrenceStatus,
      scope: occurrenceScope(normalizedFilters),
    });

    // One lookahead bucket proves continuation without advancing past an unexposed value.
    // Compose notices once: truncated guidance and notice share a last-wins key.
    const hasMore = buckets.length > facetLimit;
    const notice = [
      clamp.notice,
      clamp.notice &&
        labelKind &&
        `Omit includeLabels to request up to ${FACET_MAX_LIMIT} values per page.`,
      ...countryNotices,
      filters.iucnRedListCategory && IUCN_CATEGORY_NOTICE,
      counts.length === 0
        ? facetOffset > 0
          ? `No facet values returned at facetOffset ${facetOffset}. Reset facetOffset to 0 or reduce it to revisit earlier pages.`
          : totalOccurrences === 0
            ? 'No facet values returned. The filter combination matched zero occurrences.'
            : 'No facet values returned. The facet dimension has no data for the given scope.'
        : undefined,
      hasMore ? facetContinuation(facetOffset, counts.length, maximum) : undefined,
      labelKind && unlabeled > 0
        ? `${unlabeled} of ${counts.length} buckets carry no label: the name lookup for each failed, found no name, or did not finish within the ${LABEL_DEADLINE_SECONDS} s label deadline. The keys are exact; ${LABEL_KINDS[labelKind].lookup}.`
        : undefined,
      ...(await occurrenceQueryNotices(filters, totalOccurrences, ctx)),
      exactCoordinateMatchNotice(filters),
      occurrenceStatusNotice(filters.occurrenceStatus),
    ]
      .filter(Boolean)
      .join(' ');
    if (hasMore) {
      // `notice` always carries at least the continuation sentence on this branch.
      ctx.enrich.truncated({
        shown: counts.length,
        cap: facetLimit,
        guidance: notice,
      });
    } else if (notice) {
      ctx.enrich.notice(notice);
    }

    return { facet, totalOccurrences, counts };
  },

  format: (result) => {
    /**
     * The values rendered here are the top `facetLimit` only when `facetOffset` is 0 —
     * past that they are a later slice of the same ranking. `format()` receives `output`
     * alone, so the offset is not in scope; the header states what it can vouch for and
     * the facetOffset enrichment field below it fixes the page's position in the ranking.
     */
    const lines: string[] = [
      `## ${result.facet} Facet`,
      `**Total occurrences in scope:** ${result.totalOccurrences}`,
      result.counts.length === 0
        ? '**No facet values in this page.**'
        : `**Facet values in this page, ranked by count (${result.counts.length}, starting at facetOffset):**`,
    ];
    const total = result.totalOccurrences || 1;
    const verbatim =
      result.facet === 'VERBATIM_SCIENTIFIC_NAME' ||
      result.facet === 'RECORDED_BY' ||
      result.facet === 'INSTITUTION_CODE' ||
      result.facet === 'STATE_PROVINCE';
    for (const entry of result.counts) {
      const pct = ((entry.count / total) * 100).toFixed(1);
      const name = verbatim ? escapeMarkdownText(entry.name) : entry.name;
      const label = entry.label === undefined ? '' : ` — ${escapeMarkdownText(entry.label)}`;
      lines.push(`- **${name}**${label}: ${entry.count.toLocaleString()} (${pct}% of total)`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
