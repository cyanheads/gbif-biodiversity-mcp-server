#!/usr/bin/env node
/**
 * @fileoverview gbif-biodiversity-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from './config/server-config.js';
// Resources
import { gbifDatasetResource } from './mcp-server/resources/definitions/gbif-dataset.resource.js';
import { gbifSpeciesResource } from './mcp-server/resources/definitions/gbif-species.resource.js';
import { gbifBulkMatchSpecies } from './mcp-server/tools/definitions/gbif-bulk-match-species.tool.js';
import { gbifCountOccurrences } from './mcp-server/tools/definitions/gbif-count-occurrences.tool.js';
import { gbifGetDataset } from './mcp-server/tools/definitions/gbif-get-dataset.tool.js';
import { gbifGetOccurrence } from './mcp-server/tools/definitions/gbif-get-occurrence.tool.js';
import { gbifGetSpecies } from './mcp-server/tools/definitions/gbif-get-species.tool.js';
import { gbifGetSpeciesChildren } from './mcp-server/tools/definitions/gbif-get-species-children.tool.js';
import { gbifGetSpeciesClassification } from './mcp-server/tools/definitions/gbif-get-species-classification.tool.js';
// Taxonomy tools
import { gbifMatchSpecies } from './mcp-server/tools/definitions/gbif-match-species.tool.js';
import { gbifOccurrenceFacets } from './mcp-server/tools/definitions/gbif-occurrence-facets.tool.js';
// Dataset and publisher tools
import { gbifSearchDatasets } from './mcp-server/tools/definitions/gbif-search-datasets.tool.js';
// Occurrence tools
import { gbifSearchOccurrences } from './mcp-server/tools/definitions/gbif-search-occurrences.tool.js';
import { gbifSearchPublishers } from './mcp-server/tools/definitions/gbif-search-publishers.tool.js';
import { gbifSearchSpecies } from './mcp-server/tools/definitions/gbif-search-species.tool.js';
import { initGbifService } from './services/gbif/gbif-service.js';

await createApp({
  name: 'gbif-biodiversity-mcp-server',
  title: 'gbif-biodiversity-mcp-server',
  instructions:
    'Use the gbif_* tools to query species taxonomy, occurrences, datasets, and publishers via the GBIF API. Keyless — these endpoints need no credentials. Resolve any name with gbif_match_species first — it returns the backbone taxonKey the occurrence tools expect, resolving a synonym to its accepted taxon and reporting the matched synonym key alongside as matchedTaxonKey; the raw scientificName filter also resolves a synonym, but a name shared across kingdoms, such as Oenanthe, matches nothing there, where a key names exactly one taxon. A matchType of HIGHERRANK means GBIF matched at a higher rank — a misspelled species can come back as its genus or kingdom — so that taxonKey covers the whole higher taxon; the notice on the result names it. gbif_bulk_match_species resolves such a name when its entry is { name, kingdom }. checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b (opt-in) selects the Catalogue of Life eXtended Release, the taxonomy GBIF now maintains: the match tools then return its case-sensitive string key as checklistTaxonKey, and the occurrence tools take one as checklistTaxonKey under the same checklistKey, where taxonKey is rejected and KINGDOM_KEY through SPECIES_KEY buckets are Catalogue of Life keys; either checklistKey value also leaves out the records GBIF has not matched to a taxon in that checklist. gbif_search_species defaults to the GBIF Backbone Taxonomy checklist d7dddbf4-2cf0-4f39-9b2a-bb099caae36c and honors an explicit datasetKey. Its key is the source checklist usage key; use the optional nubKey for occurrence queries, otherwise resolve the name with gbif_match_species; gbif_get_species, gbif_get_species_children, and gbif_get_species_classification return the same datasetKey and nubKey beside each usage key. The optional datasetKey identifies the source checklist. The kingdom, family, and genus filters on gbif_search_species take names and are resolved to backbone keys the same way before the search runs, since /species/search scopes by taxon key alone: the narrowest of the three supplied is what scopes, a name is matched by its exact spelling in any letter case, one that reaches no backbone taxon at that rank fails rather than widening the search, and pairing any of them with datasetKey matches nothing unless that checklist is the GBIF backbone. When a genus or family has several exact candidates, retry with the full scientific name and authorship from the error. gbif_search_species also takes status, one or more taxonomic statuses OR-ed, where SYNONYM matches only that exact status. gbif_search_species pages to offset+limit 100,000, gbif_search_datasets to 125,000, and gbif_occurrence_facets to a starting facetOffset of 10,000 (up to 100 exposed buckets on that page); past those a request fails as pagination_cap_exceeded, and the notice on a larger match names the filters that narrow it. Datasets and publishers are keyed by UUID, occurrences by integer key. Omit a filter you do not want rather than sending it blank: GBIF ignores a parameter it is given with no value and answers with the whole unfiltered scope, so every optional filter on these tools rejects a blank or whitespace-only value instead of quietly widening the query. That rejection is a typed invalid_filter with a recovery hint. A blank or unknown license on the occurrence tools fails at its enum as -32602 invalid_arguments. On the occurrence tools country and publishingCountry, and on gbif_search_datasets publishingCountry, supply an alpha-2 or alpha-3 code or an exact GBIF title or enum name, in any letter case. A notice names the effective alpha-2 code when normalization changes a value. gbif_search_publishers resolves country upstream against the organization registry. An organization key from gbif_search_publishers chains into gbif_search_datasets two ways: publishingOrg for the datasets that organization published, hostingOrg for the ones its own installation serves. publishingOrg is almost always the one meant — most organizations publish through an installation someone else runs, so hostingOrg matches nothing for them — and supplying both intersects the two rather than combining them. gbif_get_dataset, the gbif://dataset/{datasetKey} resource, and each gbif_search_datasets row also return the publishingOrganizationKey of the dataset, and gbif_get_occurrence and every gbif_search_occurrences row return it for the record, which goes into publishingOrg the same way. The occurrence tools take publishingOrg too, scoping to everything that organization published across its datasets; a PUBLISHING_ORG facet lists the organizations in a scope. On the occurrence tools country is where the record was observed and publishingCountry is the country of the organization that published it — different questions that disagree on most records, so pick deliberately; stateProvince is matched verbatim, exactly and case-sensitively, and an unrecognized value returns zero records rather than an error, so take one from a STATE_PROVINCE facet instead of guessing a spelling. gadmGid is the normalized alternative: a GADM GID (ESP.1_1) GBIF derives from the coordinates of each record, matched exactly and taken from a GADM_LEVEL_0_GID … GADM_LEVEL_3_GID facet or the gadm field of gbif_get_occurrence; records without coordinates carry none. catalogNumber and institutionCode match whole values case-insensitively, recordedBy matches one collector exactly and case-sensitively (take a spelling from a RECORDED_BY facet), and mediaType is one of StillImage, MovingImage, Sound, InteractiveResource. typeStatus and establishmentMeans name a GBIF vocabulary concept and match it and every narrower one (Type covers every kind of type). For records to map, pair hasGeospatialIssue false with hasCoordinate true: GBIF often strips the coordinates of a flagged record. GBIF indexes absence records — a documented survey that looked for a taxon and did not find it — alongside sightings, so gbif_search_occurrences, gbif_count_occurrences, and gbif_occurrence_facets all default occurrenceStatus to PRESENT and report the applied filter in their enrichment; pass ANY to include absences, or ABSENT for absences alone. Records, rows, and OCCURRENCE_STATUS buckets read DETECTED and NOT_DETECTED, the GBIF names for the same two states, and pass back unchanged as occurrenceStatus. For some taxa absences dominate: an unfiltered count can run five orders of magnitude above the sightings it appears to report. iucnRedListCategory selects each record by its matched name. A synonym can carry NE for a listed species. For all records of a known species, use its accepted taxonKey without the category filter, or its checklistTaxonKey with the same Catalogue of Life checklistKey. A category-filtered SPECIES_KEY facet misses species with no matching record in scope. The dataset recordCount on gbif_search_datasets, gbif_get_dataset, and the gbif://dataset/{datasetKey} resource spans every occurrenceStatus, so it can exceed a gbif_count_occurrences total for the same datasetKey. A deleted dataset keeps resolving through gbif_get_dataset with a deleted timestamp, and GBIF indexes none of its occurrences. Occurrence paging caps at offset+limit=100,001 and GBIF exposes no cursor or scroll, so a larger result set is reached only by partitioning it: gbif_occurrence_facets with facet DATASET_KEY splits a scope into buckets that sum to its full total, since every occurrence carries exactly one datasetKey, and each bucket is then searchable on its own; a facet on a dimension a record can lack — YEAR, MONTH, STATE_PROVINCE, SPECIES_KEY, INSTITUTION_CODE, MEDIA_TYPE, RECORDED_BY, TYPE_STATUS, ESTABLISHMENT_MEANS, and the GADM_LEVEL_0_GID … GADM_LEVEL_3_GID GIDs (records without coordinates or outside every GADM unit at that level) — leaves those records in no bucket, and MEDIA_TYPE, RECORDED_BY, TYPE_STATUS, and ESTABLISHMENT_MEANS buckets overlap (a TYPE_STATUS or ESTABLISHMENT_MEANS record counts under its concept and every broader one), so their sums can pass the total. Search, count and facets accept the same biological filters and echo only effective supplied filters in scope, always including occurrenceStatus; isGeoreferenced is a count alias for hasCoordinate and conflicting values fail as invalid_filter. Repeat every biological filter on the facet call and each partition search so bucket counts reconcile. All supplied spatial filters intersect, geoDistance included (a radius around a point, written "38.17,-3.95,25km" with a km or m unit), while taxonKey and scientificName combine with OR, so a scientificName GBIF cannot resolve empties the whole query. country, basisOfRecord, taxonKey, and checklistTaxonKey take one value or an array, OR-ed within the filter, so a multi-country region is one call. decimalLatitude, decimalLongitude, coordinateUncertaintyInMeters, elevation, and depth take "min,max", both ends inclusive; a value without a comma matches only that exact value, not values near it. year, month, and eventDate take one value or "min,max", and on those and on elevation, depth, and coordinateUncertaintyInMeters "*" opens one end of a range but a bare "*" is rejected, as is whitespace between a "*" end and the comma ("* ,1990") on all of those but eventDate. Key and GID buckets (KINGDOM_KEY through SPECIES_KEY, DATASET_KEY, PUBLISHING_ORG, GADM_LEVEL_0_GID through GADM_LEVEL_3_GID) are bare keys; includeLabels adds the name of each (the organization title for PUBLISHING_ORG, the area name for a GADM level) as label at one extra request per bucket, under a 10 s deadline, and notice counts any left unlabeled. Where content[] shows &#NN; in publisher-supplied text, that is a character reference standing for one character so the text stays literal in Markdown, never part of the value; structuredContent carries every string as GBIF sent it, so take a value to pass back as a filter from there. This server cannot retrieve a result set in bulk — the GBIF Download API needs a GBIF.org account and returns an archive asynchronously, and the monthly GBIF Parquet snapshot on AWS Open Data is a bulk dataset; both are routes to take outside this server. The gbif-biodiversity-guide skill (skill://gbif-biodiversity-guide/SKILL.md) carries the gates for choosing a region filter, reading counts and trends, reconciling a name list, tracing records to collections and publishers, and concluding a taxon is absent.',
  // Declared here rather than left to MCP_SESSION_MODE, so a source run and the
  // container resolve the same posture. No handler calls ctx.requestInput, so
  // nothing needs the stateful-only elicitation path a 2025-era client relies on.
  sessionMode: 'stateless',
  tools: [
    gbifMatchSpecies,
    gbifBulkMatchSpecies,
    gbifGetSpecies,
    gbifSearchSpecies,
    gbifGetSpeciesClassification,
    gbifGetSpeciesChildren,
    gbifSearchOccurrences,
    gbifCountOccurrences,
    gbifGetOccurrence,
    gbifOccurrenceFacets,
    gbifSearchDatasets,
    gbifGetDataset,
    gbifSearchPublishers,
  ],
  resources: [gbifSpeciesResource, gbifDatasetResource],
  prompts: [],
  // The published agent guide in root skills/, served over MCP as skill:// resources.
  skills: 'skills',
  // Public catalog — serve the full landing inventory regardless of auth mode.
  landing: { requireAuth: false },
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  setup(core) {
    const cfg = getServerConfig();
    initGbifService(core.config, core.storage, {
      baseUrl: cfg.baseUrl,
      timeoutMs: cfg.requestTimeoutMs,
      userAgent: cfg.userAgent,
    });
  },
});
