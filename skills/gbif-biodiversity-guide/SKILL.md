---
name: gbif-biodiversity-guide
description: Use with gbif_* tools to map where and when a taxon was recorded, list the species of a group in a region, reconcile a name list, or trace records to collections, datasets, and publishers. Covers where each key comes from, which region filter selects which records, and the checks to run before quoting a count, a trend, or an absence.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.4"
---

## Scope

GBIF indexes occurrence records (specimens, field observations, literature and survey records) from thousands of publishers, alongside the GBIF backbone taxonomy and other checklists. Access is keyless and read-only. Reach for it to answer where and when a taxon has been recorded, which collections hold it, what a group contains, and where a record came from.

Use occurrence `q` to look for mentions such as `roadkill`. GBIF can match any term, even inside quotes. Inspect the records before interpreting the count. For a name as published, use `verbatimScientificName` instead.

The area search covers administrative units. For other places, supply a GBIF country, a `stateProvince` taken from a facet, a latitude/longitude box, a radius (`geoDistance`), or a WKT polygon built from coordinates you already hold.

Record counts measure records. They do not estimate abundance.

## Identifiers

| Identifier | Where it comes from | Where it goes |
|:--|:--|:--|
| Backbone `taxonKey` | `taxonKey` from `gbif_match_species` or `gbif_bulk_match_species`; `nubKey` (not `key`) on `gbif_search_species` rows, `gbif_get_species`, `gbif_get_species_children`, and each `gbif_get_species_classification` entry; `taxonKey` on occurrence records and rows, with `acceptedTaxonKey` beside it (the accepted taxon when the record is filed under a synonym); `kingdomKey` … `speciesKey` on `gbif_get_occurrence`; a `KINGDOM_KEY` … `SPECIES_KEY` bucket's `name` under the default checklist | Occurrence tools, species tools. The occurrence tools take one key or an array of up to 1,000 keys by default (100 with clamping off) |
| Checklist usage key | `key` on `gbif_search_species`, `gbif_get_species`, `gbif_get_species_children`, and `gbif_get_species_classification` entries, with `datasetKey` naming the checklist; it equals `nubKey` only on a backbone usage | `gbif_get_species`, `gbif_get_species_children`, `gbif_get_species_classification`. For occurrences use the current `nubKey`. If `gbif_get_species` reports `deleted`, re-match the name first, even if the historical usage has a `nubKey` |
| `datasetKey` | `gbif_search_datasets`, an occurrence row, a `DATASET_KEY` bucket | Occurrence tools, `gbif_get_dataset` |
| Organization key | `gbif_search_publishers`; `publishingOrganizationKey` on the dataset tools, `gbif_get_occurrence`, and occurrence rows; a `PUBLISHING_ORG` bucket's `name` | `publishingOrg` on `gbif_search_datasets` and the occurrence tools |
| Catalogue of Life key | `checklistTaxonKey` on matches or Catalogue usages, `checklistTaxon.taxonKey` on a record, or a `KINGDOM_KEY` … `SPECIES_KEY` bucket under the Catalogue `checklistKey` | Supply `checklistTaxonKey` alone to `gbif_get_species`, `gbif_get_species_children` or `gbif_get_species_classification`. On occurrence tools also supply `checklistKey`. Preserve case, dots and digit strings. `"8288"` identifies *Tringa*, whereas `taxonKey: 8288` is an unrelated Backbone taxon. |
| Occurrence key | `gbif_search_occurrences` | `gbif_get_occurrence` |
| GADM GID (`ESP`, `ESP.1_1`) | `gbif_search_gadm_areas`, `gadm` on `gbif_get_occurrence`, or a `GADM_LEVEL_0_GID` … `GADM_LEVEL_3_GID` bucket (`includeLabels` names the area) | `gadmGid` on occurrence tools or `within` to list subdivisions |

Facet bucket names are strings. Under the default checklist, a `SPECIES_KEY` bucket named `"2878688"` is the backbone key 2878688: pass it as a number. When the facet call sets the Catalogue of Life `checklistKey`, the same buckets are Catalogue of Life keys: pass them as `checklistTaxonKey` strings, all-digit ones included, on a call that sets the same `checklistKey`.

## Gates

1. **Read `matchType` before using a matched key.** On HIGHERRANK, use `taxonKey` only when the taxon its notice names is the one you meant. A species name that fell back to its genus or kingdom is not a match for that species. Check `notice` or the bulk row’s `note` even on EXACT. A kingdom hint can disagree with the returned kingdom. A matching ancestor above KINGDOM, including a DOMAIN or the unranked Viruses root, also satisfies the hint, and a missing kingdom gives no warning.
2. **Choose the region filter for the population you mean.** They select different records:
   - `country` is where the record was made, and includes records without coordinates. It takes an array, so a multi-country region is one call.
   - `stateProvince` is the string each dataset wrote, so it misses other spellings of the same region.
   - `gadmGid`, the latitude/longitude ranges, `geometry`, and `geoDistance` are computed from coordinates, so they drop every record that has none.
   - Use `gbif_search_gadm_areas` with the local name, dropping the unit type. For King County in Washington, `{"q":"King","within":"USA.48_1","level":2}` returns `USA.48.17_1`. Check `higherRegions` before picking a namesake. To browse from a country, start with `{"within":"CRI","level":1}` and pass a returned GID as `within` at the next level.

   In December 2026, GBIF listed 392 Iberian lynx records in Spain for `stateProvince` "Andalucía" and 836 for `gadmGid` `ESP.1_1`. Across Spain, 237 records lacked coordinates and fell outside every GID. Name the filter that defined the region whenever you report a regional count.
3. **A count is records, not organisms.** One specimen or sighting can be indexed by several datasets. `isInCluster` false drops every member of a likely-duplicate cluster, the original included, so it gives a lower bound rather than a deduplicated total. To inspect possible links, set `includeRelated` on `gbif_get_occurrence` and follow the returned keys. The experimental lookup gives reasons for each link. Compare the dataset, institution, collection and catalog number where supplied. A link on its own is insufficient to merge specimens. `individualCount` is per record and often absent. Say "records" when you quote a number.
4. **Record volume over time measures effort before it measures populations.** Digitization and citizen-science uptake drive the curve. In December 2026, GBIF listed 666,535 bird records from Sweden for 2000 and 5,451,408 for 2022 under the default presence filter. Before calling a trend, divide the taxon's yearly counts by those of a reference group (its family or class) under the same filters.
5. **Zero records is not absence.** The tools check up to ten distinct keys on zero totals. A failed lookup or a key beyond that set can go undiagnosed. Before saying a taxon is absent from an area, confirm the key came from a tool and names the taxon you meant (gate 1), since a `taxonKey` GBIF does not hold counts zero rather than erroring, and a `scientificName` GBIF cannot resolve, supplied beside `taxonKey`, empties the whole query. Then confirm the region filter did not exclude the records you expected (gate 2), and rerun with `occurrenceStatus` ANY to look for survey absences. A NOT_DETECTED record (the filter takes ABSENT or NOT_DETECTED for it) documents one survey at one place and time, not a range limit. Read the source protocol with `gbif_get_dataset` and `includeMethods: true` before interpreting what an absence means. Report the result as "no records in GBIF under these filters" and list the filters.
6. **YEAR buckets are ranked by count, not by year.** A ten-year *Parus major* series for Sweden lists 2016 ahead of 2017. Set `facetLimit` to at least the number of years, sort the buckets by year yourself, and read a year missing from a page with no `truncated` flag as zero records under that scope.

## Workflows

### Where and when a taxon was recorded

Match the name (gate 1), take a total with `gbif_count_occurrences`, then break it down with `gbif_occurrence_facets` on COUNTRY, a GADM level (`includeLabels` names each area), STATE_PROVINCE, or YEAR (gate 6). Pull example records with `gbif_search_occurrences`, and open one with `gbif_get_occurrence` for its full GADM chain, identifiers, and media.

For conservation status, open a current Backbone species with `gbif_get_species` or inspect a sourced Catalogue of Life match. GBIF’s Red List copy may differ from the category indexed on an occurrence. Treat missing status as unknown. For a known listed species, keep its accepted taxon key and omit `iucnRedListCategory` when counting all of its records. GBIF can assign `NE` to a record filed under a synonym. A category-filtered `SPECIES_KEY` ranking can therefore miss the species entirely.

For seasonality, request all 366 `START_DAY_OF_YEAR` buckets and sort numerically. A month-long survey can contribute its first day. Check the event dates before claiming an arrival date. For breeding evidence, inspect `lifeStage` and `sex` where recorded. A Caterpillar also counts under Larva, so adding the two buckets double-counts records.

### Species of a group in a region

Two questions that sound alike:

- **What the group contains taxonomically.** Walk `gbif_get_species_children` from the genus or family key, paging by offset, or list a genus's accepted species with `gbif_search_species` (`genus`, `rank` SPECIES, `status` ["ACCEPTED"]).
- **What has been recorded in the area.** Facet on SPECIES_KEY with the group's `taxonKey` and the region filter, then follow the continuation notice. GBIF allows pages to start through `facetOffset` 10,000. Ask for up to 999 keys per page, or 100 with label lookups. Check the notice for missing labels. If a labeled page at the last offset is truncated, repeat that offset without `includeLabels` and skip the overlap named in the notice. If the final page is still truncated, split the group by order or class and walk each part from zero. Count distinct species keys across the pages and partitions. For a threatened-species ranking, pass `iucnRedListCategory: ["CR", "EN", "VU"]` in one call so the categories share one ranking.

Records identified only to genus land in no SPECIES_KEY bucket. A genus-level count from the same scope shows how many records that leaves out.

### Reconciling a name list

Remove blank names before submitting the list. One blank entry rejects the entire batch, even beyond the first 50. Send 50 names per call through `gbif_bulk_match_species` and sort the rows by match type.

- EXACT or FUZZY at confidence 80 or above: accept, and record `taxonKey`.
- FUZZY below 80: review before accepting.
- HIGHERRANK where the list named a species: unreconciled. The row's `note` names the genus or kingdom it fell back to.
- NONE: unreconciled. When the row carries a `note`, follow it: for a name shared across kingdoms, such as *Oenanthe*, it points at resubmitting that name as an entry with its own `kingdom`, which leaves the rest of the batch untouched. For ties across ranks, retry that entry with `gbif_match_species` and `rank` on the same checklist. For a rank the tool does not accept, open the exact candidate by key.
- ERROR: retry that name.

Then group the accepted rows by `taxonKey` (`checklistTaxonKey` in a Catalogue of Life rerun). Two names on the list that share a key are one species, whether as a synonym (`matchedTaxonKey` marks which name was the synonym, and `acceptedName` names the accepted taxon when GBIF's answer does) or as a misspelling GBIF matched fuzzily. For a single population matching several accepted keys, send them as one array of up to 1,000 keys by default (100 with clamping off). A genus can cover a species on the same list, so adding separate counts can count records twice.

GBIF no longer updates the backbone, so a name described or revised since its last build falls back to a higher taxon there (HIGHERRANK). Rerun those with `checklistKey` set to the Catalogue of Life eXtended Release to see whether it matches them exactly; its rows use VARIANT in place of FUZZY, can carry the status PROVISIONALLY_ACCEPTED, and return string keys. Use these unchanged for species navigation. GBIF’s v1 usage list and v2 matches can reflect different releases, so a key can resolve in only one of them. To count or list a rerun name's records, pass its key to the occurrence tools as `checklistTaxonKey` with the same `checklistKey`; records and rows keep their backbone `taxonKey`. Read `checklistTaxon` for the record’s Catalogue of Life interpretation, when present. A genus query can return a species, and a synonym can point to a different `acceptedTaxonKey`. Setting `checklistKey` to either checklist also leaves out the records GBIF has not matched to a taxon in it, which a call with no `checklistKey` keeps, so counts under the two can differ.

If both checklists miss the species, inspect a `VERBATIM_SCIENTIFIC_NAME` facet under the genus. Pass the chosen bucket as `verbatimScientificName` without the genus filter to look across classifications. Authorship can be part of the index even when the displayed name lacks it. Read `scientificName` for GBIF’s interpretation.

For older names, common names or evidence of introduction, request one `related` list on `gbif_get_species` and follow `nextOffset`. Check the accepted usage when a synonym’s list is empty. Select vernacular names by the row’s language (for example `spa`). Distribution rows are source statements and can disagree. Missing establishment information leaves native status unknown.

### Which collections hold a taxon

- Specimens are spread across several `basisOfRecord` values (PRESERVED_SPECIMEN, FOSSIL_SPECIMEN, LIVING_SPECIMEN, MATERIAL_SAMPLE), and the filter takes one value or an array of them. Facet on BASIS_OF_RECORD first to see which are present.
- An INSTITUTION_CODE facet names the holding institutions.
- A DATASET_KEY facet followed by `gbif_get_dataset` gives each source dataset's title and its publisher's organization key. A single record already carries that key as `publishingOrganizationKey`, with its `license`, `rightsHolder`, and `recordNumber` (the collector's number, how herbarium specimens are cited).
- Photos of a taxon: search with `mediaType` StillImage and `includeMedia` on, which returns every media item of each record in one call instead of one `gbif_get_occurrence` per row. Check the item’s `identifier` for the file and `references` for its page. Sometimes only the page is available. The record’s own `references` links to the observation. Check the item’s `license` and `rightsHolder` for reuse terms.

### What an organization publishes

Take the organization key from `gbif_search_publishers` and pass it as `publishingOrg` to `gbif_count_occurrences`, `gbif_search_occurrences`, or `gbif_occurrence_facets` to scope records to everything that organization published, across all its datasets. A PUBLISHING_ORG facet lists the organizations behind any scope. To see the datasets themselves, list them through `gbif_search_datasets` with the same `publishingOrg`, or facet on DATASET_KEY. `publishingOrg` is the organization whose data it is, not `publishingCountry` and not the installation hosting it.

Use `doi` on `gbif_search_datasets` to find a cited dataset. A search miss can reflect the other filters or a deleted record. For sources documenting a particular taxon, use a `DATASET_KEY` occurrence facet with `includeLabels` and follow the paging notices. Set `occurrenceStatus: "ANY"` to include survey absences.
