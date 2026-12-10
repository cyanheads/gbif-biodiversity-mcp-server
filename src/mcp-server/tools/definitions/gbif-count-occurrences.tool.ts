/**
 * @fileoverview Count GBIF occurrences matching a filter without fetching records.
 * @module mcp-server/tools/definitions/gbif-count-occurrences
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { IUCN_RED_LIST_CATEGORY_VALUES, OCCURRENCE_STATUS_VALUES } from '@/services/gbif/types.js';
import { COUNTRY_FILTER_FORMS, countryValue, normalizeCountryFilters } from '../country-filters.js';
import {
  basisOfRecordFilter,
  countryFilter,
  exactCoordinateMatchNotice,
  IUCN_CATEGORY_FILTER_DESCRIPTION,
  IUCN_CATEGORY_NOTICE,
  occurrenceFilters,
  occurrenceFilterViolation,
  occurrenceNoMatchNotices,
  occurrenceScope,
  occurrenceScopeSchema,
  occurrenceStatusNotice,
  overPaginationCapNotice,
  sharedOccurrenceFilterFields,
  taxonKeyFilter,
} from '../utils.js';

export const gbifCountOccurrences = tool('gbif_count_occurrences', {
  title: 'Count Occurrences',
  description:
    'Count occurrences matching a taxon + location filter without fetching records. Use for quick totals ("how many Aves records in Sweden?") or before deciding whether to paginate a full search. Accepts taxonKey (or checklistTaxonKey with checklistKey, for a Catalogue of Life key), country, publishingCountry, stateProvince, gadmGid, scientificName, spatial ranges, geometry, and geoDistance (a radius around a point; all intersected), elevation and depth ranges, year, month or a month range, eventDate (a date or date range), basisOfRecord, hasCoordinate (alias isGeoreferenced), hasGeospatialIssue, isInCluster, coordinateUncertaintyInMeters, datasetKey, publishingOrg, catalogNumber, institutionCode, recordedBy, mediaType, typeStatus, establishmentMeans, license, occurrenceStatus, and iucnRedListCategory. country, basisOfRecord, taxonKey, and checklistTaxonKey each take one value or an array: values within one filter are OR-ed, and different filters still intersect, except that GBIF unions a taxon key with scientificName. Counts sightings only by default, matching gbif_search_occurrences — GBIF also indexes absence records, and for some taxa they are the overwhelming majority. A count above 100,001 is the signal to partition rather than page: gbif_search_occurrences cannot reach past that offset, so split the query by DATASET_KEY via gbif_occurrence_facets and search each dataset separately.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    scientificName: z
      .string()
      .optional()
      .describe(
        'Scientific name, which GBIF resolves to its accepted taxon, so a synonym counts the records of that taxon; a name shared across kingdoms, such as Oenanthe (a bird genus and a plant genus), counts zero — use taxonKey from gbif_match_species with kingdom set for one. With taxonKey GBIF takes their union (OR), not their intersection, yet a name GBIF cannot resolve (one shared across kingdoms, or one it does not know) counts zero for the combined query, the taxonKey records included. Omit to leave names unfiltered; blank or whitespace-only is rejected.',
      ),
    geometry: z
      .string()
      .optional()
      .describe(
        'WKT polygon in longitude latitude order. All supplied spatial filters intersect: decimalLatitude and decimalLongitude remain active and restrict results to the overlap. Omit to leave geometry unfiltered; blank or whitespace-only is rejected.',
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
    isInCluster: z
      .boolean()
      .optional()
      .describe(
        'True counts likely duplicates; false excludes them. Omit to include all records. GBIF exposes membership only, with no cluster identifier.',
      ),
    taxonKey: taxonKeyFilter()
      .optional()
      .describe(
        'GBIF backbone taxon key from gbif_match_species, or an array of up to 100 keys to count records of any of them. Matches the given taxon and all descendant taxa (subspecies, varieties, etc.). Rejected under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b — pass a Catalogue of Life key as checklistTaxonKey there.',
      ),
    country: countryFilter()
      .optional()
      .describe(
        `Where the occurrence was recorded. Use publishingCountry to filter by the publisher's country. Pass one country or an array to match any member. Use a value from a COUNTRY facet on gbif_occurrence_facets. ${COUNTRY_FILTER_FORMS}`,
      ),
    publishingCountry: countryValue
      .optional()
      .describe(
        `Country of the organization that published the record. Use country for where the occurrence was observed. Use a value from a PUBLISHING_COUNTRY facet on gbif_occurrence_facets. ${COUNTRY_FILTER_FORMS}`,
      ),
    stateProvince: z
      .string()
      .optional()
      .describe(
        'State, province, or first-level administrative division, matched as a verbatim string — exact and case-sensitive. GBIF stores what each dataset recorded without normalizing it, so there is no vocabulary to guess from: "England", "England - Greater London", and "Greater London" are three distinct values, and "england" is none of them. Take one from a STATE_PROVINCE facet on gbif_occurrence_facets scoped the same way and pass it back unchanged — an unmatched value counts zero rather than erroring. Omit the field to count across every state or province — a blank or whitespace-only value is rejected rather than dropped, because GBIF answers one with the unfiltered total.',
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
        'Filter to a specific dataset UUID (8-4-4-4-12 hex) from gbif_search_datasets. Omit the field to count across every dataset — an empty string is rejected rather than read as no filter, because GBIF answers a blank datasetKey with the unfiltered total. The result is not the recordCount the dataset tools and the gbif://dataset/{datasetKey} resource report for the same key: that figure spans every occurrenceStatus, while this count applies occurrenceStatus below, PRESENT by default.',
      ),
    occurrenceStatus: z
      .enum(OCCURRENCE_STATUS_VALUES)
      .default('PRESENT')
      .describe(
        "Presence/absence filter. Defaults to PRESENT: an ABSENT record documents a survey that looked for the taxon and did not find it, so counting one inflates the total with the opposite of a sighting. Use ANY for both (GBIF's own default), or ABSENT for non-observations alone. DETECTED and NOT_DETECTED, the spelling records and OCCURRENCE_STATUS facet buckets carry, select the same records as PRESENT and ABSENT and are sent as given. Matches the gbif_search_occurrences default, so the two tools agree.",
      ),
    iucnRedListCategory: z
      .enum(IUCN_RED_LIST_CATEGORY_VALUES)
      .optional()
      .describe(IUCN_CATEGORY_FILTER_DESCRIPTION),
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
        'Guidance when a country was normalized, iucnRedListCategory was applied, or the count is zero under a scientificName or an exact-match stateProvince, gadmGid, or recordedBy filter, a decimalLatitude, decimalLongitude, coordinateUncertaintyInMeters, elevation, or depth without a comma matched only that exact value, the count is larger than gbif_search_occurrences can page to, or a presence/absence filter narrowed it. Absent when none applies.',
      ),
  },

  enrichmentTrailer: { scope: { render: (scope) => `**scope:** ${JSON.stringify(scope)}` } },

  errors: [
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A string filter or a member of the country or checklistTaxonKey array was supplied blank or whitespace-only, hasCoordinate conflicts with isGeoreferenced, decimalLatitude, decimalLongitude, coordinateUncertaintyInMeters, elevation, depth, year, month, or eventDate is a bare "*", coordinateUncertaintyInMeters, year, month, elevation, or depth has whitespace between a "*" end and the comma, geoDistance is not latitude,longitude,distance with the distance in a lowercase km or m unit, datasetKey or publishingOrg is not an 8-4-4-4-12 hex UUID, gadmGid holds a character other than an uppercase letter, digit, dot, or underscore, a checklistTaxonKey key holds a character other than an uppercase letter or digit, taxonKey was supplied under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b or checklistTaxonKey without it, typeStatus or establishmentMeans names no concept in its GBIF vocabulary, country or publishingCountry names no country in the GBIF vocabulary, or GBIF rejected another filter value as malformed.',
      recovery:
        'A blank filter is not a way to skip one — omit the field instead. Supply hasCoordinate or its alias isGeoreferenced alone, or both with equal values. Otherwise correct the named filter: geometry is a closed WKT ring in longitude latitude order, geoDistance is latitude,longitude,distance with the distance ending in km or m ("38.17,-3.95,25km"), ranges are "min,max", where "*" may stand for an open end, written with no whitespace between the "*" and the comma ("*,1990"), but never for the whole value, datasetKey is a UUID from gbif_search_datasets, publishingOrg is an organization UUID from gbif_search_publishers, gadmGid is an uppercase GADM GID such as ESP.1_1 from a GADM_LEVEL_0_GID through GADM_LEVEL_3_GID facet or the gadm field of gbif_get_occurrence, taxonKey takes a Backbone key and checklistTaxonKey a Catalogue of Life key such as 3WSJV from gbif_match_species, the second only with checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b and the first only without it, typeStatus and establishmentMeans take a concept the message lists, and country and publishingCountry take a GBIF code, exact title, or enum name, ignoring case. Take a canonical code from a COUNTRY or PUBLISHING_COUNTRY facet on gbif_occurrence_facets.',
    },
  ],

  async handler(input, ctx) {
    ctx.log.info('Counting occurrences', {
      taxonKey: input.taxonKey,
      country: input.country,
    });

    const violation = occurrenceFilterViolation(input);
    if (violation) throw ctx.fail('invalid_filter', violation);

    const { notices: countryNotices, ...countries } = normalizeCountryFilters(input, (message) =>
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
      ...occurrenceNoMatchNotices(input, count),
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
