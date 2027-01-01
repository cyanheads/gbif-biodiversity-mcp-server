/**
 * @fileoverview Count GBIF occurrences matching a filter without fetching records.
 * @module mcp-server/tools/definitions/gbif-count-occurrences
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { OCCURRENCE_STATUS_VALUES } from '@/services/gbif/types.js';
import { COUNTRY_FILTER_FORMS, countryValue } from '../country-filters.js';
import { occurrenceQueryNotices } from '../occurrence-query-notices.js';
import {
  basisOfRecordFilter,
  countryFilter,
  exactCoordinateMatchNotice,
  IUCN_CATEGORY_NOTICE,
  occurrenceFilters,
  occurrenceScope,
  occurrenceScopeSchema,
  occurrenceStatusNotice,
  omitEmptyFilters,
  overPaginationCapNotice,
  sharedOccurrenceFilterFields,
  TAXON_KEY_LIMIT,
  taxonKeyFilter,
  validateOccurrenceFilters,
} from '../utils.js';

export const gbifCountOccurrences = tool('gbif_count_occurrences', {
  title: 'Count Occurrences',
  description:
    'Count occurrences matching a taxon + location filter without fetching records. Use for quick totals ("how many Aves records in Sweden?") or before deciding whether to paginate a full search. Accepts taxonKey (or checklistTaxonKey with checklistKey, for a Catalogue of Life key), country, publishingCountry, stateProvince, q (full text), verbatimScientificName, continent, startDayOfYear, lifeStage, sex, gadmGid, scientificName, spatial ranges, geometry, and geoDistance (a radius around a point; all intersected), elevation and depth ranges, year, month or a month range, eventDate (a date or date range), basisOfRecord, hasCoordinate (alias isGeoreferenced), hasGeospatialIssue, isInCluster, coordinateUncertaintyInMeters, datasetKey, publishingOrg, catalogNumber, institutionCode, recordedBy, mediaType, typeStatus, establishmentMeans, license, occurrenceStatus, and iucnRedListCategory. country, continent, lifeStage, sex, basisOfRecord, taxonKey, checklistTaxonKey, mediaType, typeStatus, establishmentMeans, license, and iucnRedListCategory each take one value or an array: values within one filter are OR-ed, and different filters still intersect, except that GBIF unions a taxon key with scientificName. Counts sightings only by default, matching gbif_search_occurrences — GBIF also indexes absence records, and for some taxa they are the overwhelming majority. A count above 100,001 is the signal to partition rather than page: gbif_search_occurrences cannot reach past that offset, so split the query by DATASET_KEY via gbif_occurrence_facets and search each dataset separately.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'q' },
  input: z.object({
    scientificName: z
      .string()
      .optional()
      .describe(
        'Scientific name, which GBIF resolves to its accepted taxon, so a synonym counts the records of that taxon; a name shared across kingdoms, such as Oenanthe (a bird genus and a plant genus), counts zero — use taxonKey from gbif_match_species with kingdom set for one. With taxonKey GBIF takes their union (OR), not their intersection, yet a name GBIF cannot resolve (one shared across kingdoms, or one it does not know) counts zero for the combined query, the taxonKey records included. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    geometry: z
      .string()
      .optional()
      .describe(
        'WKT polygon in longitude latitude order. All supplied spatial filters intersect: decimalLatitude and decimalLongitude remain active and restrict results to the overlap. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    basisOfRecord: basisOfRecordFilter()
      .optional()
      .describe(
        'Filter by how the occurrence was recorded, as one term or an array of terms to count records of any of them (["PRESERVED_SPECIMEN", "FOSSIL_SPECIMEN"] counts both); accepts every GBIF BasisOfRecord vocabulary member.',
      ),
    hasCoordinate: z
      .boolean()
      .optional()
      .describe(
        'True counts records with coordinates; false counts only records without coordinates. Omit for both. Alias isGeoreferenced may be supplied alone or with the same value; conflicts fail as invalid_filter.',
      ),
    taxonKey: taxonKeyFilter()
      .optional()
      .describe(
        `GBIF backbone taxon key from gbif_match_species, or an array of up to ${TAXON_KEY_LIMIT} keys to count records of any of them. Matches the given taxon and all descendant taxa (subspecies, varieties, etc.). Rejected under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b — pass a Catalogue of Life key as checklistTaxonKey there.`,
      ),
    country: countryFilter()
      .optional()
      .describe(
        `Where the occurrence was recorded. Use publishingCountry to filter by the publisher's country. Pass one country or a nonempty array of nonblank countries to match any member. Use a value from a COUNTRY facet on gbif_occurrence_facets. ${COUNTRY_FILTER_FORMS} An empty string leaves this filter unset. Whitespace alone is invalid.`,
      ),
    publishingCountry: countryValue
      .optional()
      .describe(
        `Country of the organization that published the record. Use country for where the occurrence was observed. Use a value from a PUBLISHING_COUNTRY facet on gbif_occurrence_facets. ${COUNTRY_FILTER_FORMS} An empty string leaves this filter unset. Whitespace alone is invalid.`,
      ),
    stateProvince: z
      .string()
      .optional()
      .describe(
        'State, province, or first-level administrative division, matched as a verbatim string — exact and case-sensitive. GBIF stores what each dataset recorded without normalizing it, so there is no vocabulary to guess from: "England", "England - Greater London", and "Greater London" are three distinct values, and "england" can select different records. Take one from a STATE_PROVINCE facet on gbif_occurrence_facets scoped the same way and pass it back unchanged — an unmatched value counts zero rather than erroring. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    isGeoreferenced: z
      .boolean()
      .optional()
      .describe(
        'Alias for hasCoordinate. True counts only georeferenced records; false only non-georeferenced records. Supplying both requires equal values.',
      ),
    datasetKey: z
      .string()
      .optional()
      .describe(
        'Filter to a specific dataset UUID (8-4-4-4-12 hex) from gbif_search_datasets. An empty string counts across every dataset. Whitespace alone is invalid. The result is not the recordCount the dataset tools and the gbif://dataset/{datasetKey} resource report for the same key: that figure spans every occurrenceStatus, while this count applies occurrenceStatus below, PRESENT by default.',
      ),
    occurrenceStatus: z
      .enum(OCCURRENCE_STATUS_VALUES)
      .default('PRESENT')
      .describe(
        "Presence/absence filter. Defaults to PRESENT: an ABSENT record documents a survey that looked for the taxon and did not find it, so counting one inflates the total with the opposite of a sighting. Use ANY for both (GBIF's own default), or ABSENT for non-observations alone. DETECTED and NOT_DETECTED, the spelling records and OCCURRENCE_STATUS facet buckets carry, select the same records as PRESENT and ABSENT and are sent as given. Matches the gbif_search_occurrences default, so the two tools agree.",
      ),
    ...sharedOccurrenceFilterFields(),
  }),
  output: z.object({
    count: z.number().describe('Total occurrences matching the supplied filters.'),
  }),

  // States which presence/absence filter produced the count — reaches both surfaces.
  enrichment: {
    scope: occurrenceScopeSchema,
    occurrenceStatus: z
      .string()
      .describe(
        'The presence/absence filter applied upstream, as sent — PRESENT or DETECTED for sightings, ABSENT or NOT_DETECTED for absences, or ANY when no filter was sent. Says what the count covers.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when q has multiple terms, a zero-total lookup finds an unknown or foreign key among the first ten distinct keys, or when a country was normalized, iucnRedListCategory was applied, or the count is zero under a scientificName or an exact-match stateProvince, gadmGid, or recordedBy filter, a decimalLatitude, decimalLongitude, coordinateUncertaintyInMeters, elevation, or depth without a comma matched only that exact value, the count is larger than gbif_search_occurrences can page to, or a presence/absence filter narrowed it. Absent when none applies.',
      ),
  },

  enrichmentTrailer: { scope: { render: (scope) => `**scope:** ${JSON.stringify(scope)}` } },

  errors: [
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A string filter contains only whitespace or a country, continent, lifeStage, sex, typeStatus, establishmentMeans, or checklistTaxonKey array contains a blank member, hasCoordinate conflicts with isGeoreferenced, decimalLatitude, decimalLongitude, coordinateUncertaintyInMeters, elevation, depth, year, month, or eventDate is a bare "*", coordinateUncertaintyInMeters, year, month, elevation, or depth has whitespace between a "*" end and the comma, geoDistance is not latitude,longitude,distance with the distance in a lowercase km or m unit, datasetKey or publishingOrg is not an 8-4-4-4-12 hex UUID, gadmGid holds a character other than an uppercase letter, digit, dot, or underscore, an invalid checklistTaxonKey, an invalid startDayOfYear, taxonKey was supplied under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b or checklistTaxonKey without it, a continent, lifeStage, sex, typeStatus or establishmentMeans value names no concept in its GBIF vocabulary, country or publishingCountry names no country in the GBIF vocabulary, or GBIF rejected another filter value as malformed.',
      recovery:
        'To skip a text filter, omit it or send an empty string. Supply hasCoordinate or its alias isGeoreferenced alone, or both with equal values. Otherwise correct the named filter: geometry is a closed WKT ring in longitude latitude order, geoDistance is latitude,longitude,distance with the distance ending in km or m ("38.17,-3.95,25km"), ranges are "min,max", where "*" may stand for an open end, written with no whitespace between the "*" and the comma ("*,1990"), but never for the whole value, datasetKey is a UUID from gbif_search_datasets, publishingOrg is an organization UUID from gbif_search_publishers, gadmGid is an uppercase GADM GID from gbif_search_gadm_areas or a value such as ESP.1_1 from a GADM_LEVEL_0_GID through GADM_LEVEL_3_GID facet or the gadm field of gbif_get_occurrence, taxonKey takes a Backbone key and checklistTaxonKey a Catalogue of Life key such as 3WSJV, BOLD.ACV6643 or SH0156900.10FU from gbif_match_species, the second only with checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b and the first with the Backbone or no checklistKey, and startDayOfYear takes days 1–366 or an ordered range. For continent, sex, lifeStage, typeStatus and establishmentMeans use a code or concept the message lists. For country and publishingCountry use GBIF codes, titles, or enum names. Codes ignore outer spaces and case. Titles and enum names also ignore accents, spaces, hyphens, periods, apostrophes and underscores. Take a canonical code from a COUNTRY or PUBLISHING_COUNTRY facet on gbif_occurrence_facets.',
    },
  ],

  async handler(input, ctx) {
    input = omitEmptyFilters(input);
    ctx.log.info('Counting occurrences', {
      taxonKey: input.taxonKey,
      country: input.country,
    });

    const { notices: countryNotices, ...countries } = validateOccurrenceFilters(input, (message) =>
      ctx.fail('invalid_filter', message),
    );
    input = { ...input, ...countries };

    if (
      input.hasCoordinate !== undefined &&
      input.isGeoreferenced !== undefined &&
      input.hasCoordinate !== input.isGeoreferenced
    ) {
      throw ctx.fail(
        'invalid_filter',
        'hasCoordinate and isGeoreferenced conflict. Supply one or give both the same value.',
      );
    }
    const { isGeoreferenced, ...supplied } = input;
    const filters = { ...supplied, hasCoordinate: supplied.hasCoordinate ?? isGeoreferenced };
    const count = await getGbifService().countOccurrences(occurrenceFilters(filters), ctx);

    ctx.enrich({ occurrenceStatus: input.occurrenceStatus, scope: occurrenceScope(filters) });
    const notice = [
      ...countryNotices,
      input.iucnRedListCategory && IUCN_CATEGORY_NOTICE,
      ...(await occurrenceQueryNotices(input, count, ctx)),
      exactCoordinateMatchNotice(input),
      overPaginationCapNotice(count),
      occurrenceStatusNotice(input.occurrenceStatus),
    ]
      .filter(Boolean)
      .join(' ');
    if (notice) ctx.enrich.notice(notice);

    return { count };
  },

  format: (result) => [{ type: 'text', text: `**Occurrence count:** ${result.count}` }],
});
