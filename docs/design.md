# gbif-biodiversity-mcp-server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `gbif_match_species` | Match a scientific name against the GBIF backbone taxonomy, or with `checklistKey` the Catalogue of Life eXtended Release (common names go to `gbif_search_species`). Returns the best-matching taxon with full classification and a confidence score. The starting point for any workflow involving a species name. | `name`, `strict`, `kingdom`, `rank`, `checklistKey` | `readOnlyHint: true` |
| `gbif_bulk_match_species` | Match up to 50 scientific names, each a string or `{ name, kingdom }`, to backbone keys (or Catalogue of Life keys with `checklistKey`), preserving input order and isolating per-name failures. | `names`, `strict`, `checklistKey` | `readOnlyHint: true` |
| `gbif_get_species` | Read a usage, its classification, status and mapping, with one optional page of synonyms, vernacular names or distribution statements. | `taxonKey` or `checklistTaxonKey`, `related`, `limit`, `offset` | `readOnlyHint: true` |
| `gbif_search_species` | Search or browse the GBIF backbone taxonomy, or an explicitly selected checklist. Accepts scientific name fragments, rank and taxonomic status filters, and higher-taxon constraints. Returns matching species/genera/families with taxonomy, common names, and descendant counts. | `q`, `rank`, `status`, `kingdom`, `family`, `genus`, `isExtinct`, `datasetKey`, `limit`, `offset` | `readOnlyHint: true` |
| `gbif_get_species_classification` | Trace the usage’s own checklist from the root to its immediate parent. | `taxonKey` or `checklistTaxonKey` | `readOnlyHint: true` |
| `gbif_get_species_children` | List direct children of a taxon usage within its own checklist (e.g., species within a genus, genera within a family), each with its `datasetKey` and `nubKey`. Paginated. | `taxonKey` or `checklistTaxonKey`, `limit`, `offset` | `readOnlyHint: true` |
| `gbif_search_gadm_areas` | Find administrative units and their GIDs by name or enclosing area. | `q`, `within`, `level`, `limit`, `offset` | `readOnlyHint: true` |
| `gbif_search_occurrences` | Page through records matching text, taxonomic, geographic, temporal and Darwin Core filters. Defaults to presences. | `q`, `verbatimScientificName`, `continent`, `startDayOfYear`, `lifeStage`, `sex`, `taxonKey`, `checklistKey`, `checklistTaxonKey`, `scientificName`, `country`, `publishingCountry`, `stateProvince`, `decimalLatitude`, `decimalLongitude`, `geometry`, `geoDistance`, `year`, `month`, `eventDate`, `basisOfRecord`, `hasCoordinate`, `hasGeospatialIssue`, `isInCluster`, `coordinateUncertaintyInMeters`, `elevation`, `depth`, `datasetKey`, `publishingOrg`, `occurrenceStatus`, `iucnRedListCategory`, `gadmGid`, `catalogNumber`, `institutionCode`, `recordedBy`, `mediaType`, `typeStatus`, `establishmentMeans`, `license`, `includeMedia`, `limit`, `offset` | `readOnlyHint: true` |
| `gbif_count_occurrences` | Count occurrences matching a taxon + location filter without fetching records. Use for quick totals ("how many Aves records in Sweden?") or before deciding whether to paginate a full search. Applies the same presence/absence default as `gbif_search_occurrences`. | Every biological filter on `gbif_search_occurrences`, plus `isGeoreferenced` as an alias for `hasCoordinate` | `readOnlyHint: true` |
| `gbif_get_occurrence` | Fetch a single occurrence record by GBIF occurrence key — the Darwin Core record: coordinates with what the publisher withheld or generalized about them, elevation and depth, date and identification date, collector, the recorder's remarks, habitat, sampling protocol and organism quantity, the backbone key at every rank, accepted taxon, type status and establishment means, license and rights holder, the link to the source record, media, duplicate-cluster membership, dataset and publishing organization provenance. | `occurrenceKey`, `includeRelated` | `readOnlyHint: true` |
| `gbif_occurrence_facets` | Rank buckets by record count. Optionally label taxon, dataset, publisher and area keys. | Every occurrence filter, plus `facet`, `facetLimit`, `facetOffset`, `includeLabels` | `readOnlyHint: true` |
| `gbif_search_datasets` | Search GBIF datasets by metadata, DOI, type, publishing country, publishing organization, or hosting organization. Returns dataset title, description, license, record count, DOI, and the publishing organization's key and name. | `q`, `doi`, `type`, `publishingCountry`, `publishingOrg`, `hostingOrg`, `limit`, `offset` | `readOnlyHint: true` |
| `gbif_get_dataset` | Read metadata, citation, coverage, publisher, contacts, record count and optional survey methods by UUID. | `datasetKey`, `contactLimit`, `includeMethods` | `readOnlyHint: true` |
| `gbif_search_publishers` | Search organizations (publishers/institutions) that contribute data to GBIF by name or country. Returns organization name, country, and key for chaining into `gbif_search_datasets` (`publishingOrg` or `hostingOrg`). | `q`, `country`, `limit`, `offset` | `readOnlyHint: true` |

All 14 tools are read-only. Every tool listing `q` also accepts `query`. Facets additionally accept `dimension` for `facet` and `limit` for `facetLimit`. Only canonical names appear in `tools/list`. Supplying both spellings fails before dispatch even when the values agree.

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `gbif://species/{taxonKey}` | Numeric usage address for any checklist. Includes the Catalogue identifier where applicable and available IUCN data for current Backbone species. Related pages require the tool. | No |
| `gbif://dataset/{datasetKey}` | Default dataset metadata with homepage, publisher details and up to ten contacts. Request methods through the tool. | No |

### Skills

| Name | Description |
|:-----|:------------|
| `gbif-biodiversity-guide` | Agent guide: where each key comes from, which region filter selects which records, and the checks before quoting a count, a trend, or an absence. Installed with the Claude Code and Codex plugins and the `.mcpb`, and served over MCP at `skill://gbif-biodiversity-guide/SKILL.md`. |

### Prompts

None for v1. The server's data surface is facts-and-records, not templated reasoning tasks. Users and agents reach for species identification and occurrence retrieval via tools.

---

## Overview

gbif-biodiversity-mcp-server exposes GBIF’s public v1 API and the v2 Catalogue of Life matcher. GBIF aggregates species occurrence records from museums, citizen science platforms and research institutions worldwide.

Primary users are ecologists, conservation biologists, environmental assessors, and researchers who need to query where a species has been observed, how observation volumes vary by geography or time, or what the accepted taxonomy is for a given name.

The server is read-only. Every endpoint it calls is public and takes no credentials — GBIF issues no API key.

---

## Requirements

- Search species by scientific name, common name, or name fragment against the GBIF backbone taxonomy
- Match a name (including misspellings or synonyms) to the accepted taxon and return its taxon key for downstream use
- Return full taxonomic classification chain (kingdom → phylum → class → order → family → genus → species)
- Navigate a checklist by usage key, read a species assessment and page through related names or distribution statements
- Resolve administrative areas independently of occurrences and combine occurrence text, taxon, location, date, life stage, sex and collection filters
- Count occurrences for a filter without returning records
- Fetch a single occurrence record by key with its Darwin Core fields, including what the publisher withheld or generalized
- Aggregate occurrence counts by facet (country, year, basis of record, dataset, kingdom)
- Search and fetch dataset metadata, including citation and license
- Search publishing organizations by name or country
- Communicate pagination state clearly — GBIF serves occurrence offset+limit up to 100,001 (species search 100,000, dataset search 125,000, facet pages starting through offset 10,000) with no cursor or scroll; covering a larger result set means partitioning it by `datasetKey`, and retrieving one whole requires GBIF's account-only download API (out of scope)

---

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `GbifService` | GBIF API v1 (`api.gbif.org/v1`), plus `/v2/species/match` for the Catalogue of Life | All tools and resources |

One service handles all API communication. The GBIF REST API is a single base URL with clearly separated resource paths (`/species`, `/occurrence`, `/dataset`, `/organization`, `/geocode`); the one `/v2` route, Catalogue of Life matching, is derived from that base URL. No separate service per resource type.

---

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `GBIF_BASE_URL` | No | Override the GBIF API base URL. Defaults to `https://api.gbif.org/v1`. Keep the trailing `/v1`: `checklistKey` on the match tools, and `includeLabels` on a `gbif_occurrence_facets` taxon bucket under the Catalogue of Life `checklistKey`, call `/v2/species/match` at the base URL with that segment replaced by `/v2`, and a base URL not ending in `/v1` fails those calls as a `ConfigurationError`. |
| `GBIF_REQUEST_TIMEOUT_MS` | No | HTTP request timeout in milliseconds. Defaults to `10000`. |
| `GBIF_USER_AGENT` | No | `User-Agent` sent on every GBIF request. GBIF asks integrators to identify themselves with a contact URL or email. Defaults to the server name, version, and repository URL. |
| `GBIF_CLAMP_READ_LIMITS` | No | Defaults to `true`: oversized whole-number read limits clamp to the existing workload caps, with requested/applied notices, logs, and a counter. Bulk matching processes the first 50 names and returns the ordered remainder in `unprocessedNames`. `false` restores advertised and enforced rejecting maxima. Parsed with `z.stringbool()`; malformed values fail startup. |

---

## Implementation Order

1. Config — `src/config/server-config.ts` with base URL and request timeout
2. `GbifService` — base HTTP client, retry/backoff, response parsing, shared fetch utility
3. Taxonomy tools — `gbif_match_species`, `gbif_bulk_match_species`, `gbif_get_species`, `gbif_search_species`, `gbif_get_species_classification`, `gbif_get_species_children`
4. Area and occurrence tools — `gbif_search_gadm_areas`, `gbif_search_occurrences`, `gbif_count_occurrences`, `gbif_get_occurrence`, `gbif_occurrence_facets`
5. Dataset + publisher tools: `gbif_search_datasets`, `gbif_get_dataset`, `gbif_search_publishers`
6. Resources: `gbif://species/{taxonKey}`, `gbif://dataset/{datasetKey}`

Each step is independently testable. Taxonomy tools (Step 3) have no dependency on occurrence tools; they can be developed and field-tested before moving to Step 4.

---

## Domain Mapping

Nouns and the operations the API exposes, mapped to tools:

| Noun | Operations | Tools |
|:-----|:-----------|:------|
| Species (taxon usage in the backbone or another checklist) | match by name, get by key, search/browse, list children, get parent chain | `gbif_match_species`, `gbif_bulk_match_species`, `gbif_get_species`, `gbif_search_species`, `gbif_get_species_children`, `gbif_get_species_classification` |
| Administrative area | search by name or list within a GID | `gbif_search_gadm_areas` |
| Occurrence record | search (by taxon/location/date), count, get by key, aggregate by facet | `gbif_search_occurrences`, `gbif_count_occurrences`, `gbif_get_occurrence`, `gbif_occurrence_facets` |
| Dataset | search metadata or DOI, get by key | `gbif_search_datasets`, `gbif_get_dataset` |
| Publisher (organization) | search | `gbif_search_publishers` |
| Vernacular names, synonyms and distributions | page one list per usage | `gbif_get_species` with `related` |

Operations left out:

- Species distribution maps (image tiles, not useful to LLMs)
- Occurrence downloads (asynchronous job-based download API — requires a GBIF.org account, returns DwC archives; see decision 3)
- Literature/references per taxon (sparse data, low agent utility)
- GBIF node (country participant node) browsing (no agent use case)
- Name parser (`/parser/name`) — name matching via `gbif_match_species` covers the practical use case

---

## Tool Detail

### `gbif_match_species`

Match a scientific name to the Backbone by default or select the Catalogue of Life with `checklistKey`. Use the accepted key for occurrence queries and the matched key to inspect the synonym itself.

**Input schema:**

```ts
z.object({
  name: z.string()
    .describe('Scientific name to match. Examples: "Parus major", "Agaricus bisporus", "Homo sapiens". Fuzzy matching handles minor typos. Common names are not supported — use gbif_search_species.'),
  strict: z.boolean().default(false)
    .describe('When true, only return an exact match. When false (default), GBIF applies fuzzy matching — useful for minor spelling variations and abbreviated names. Set to true when you need a confirmed scientific name match.'),
  kingdom: z.string().optional()
    .describe('Narrow the match to a specific kingdom (e.g., "Animalia", "Plantae", "Fungi") to disambiguate names that appear in multiple kingdoms.'),
  rank: z.enum(['KINGDOM','PHYLUM','CLASS','ORDER','FAMILY','GENUS','SPECIES','SUBSPECIES']).optional()
    .describe('Expected taxonomic rank. Use to avoid matching a genus when you expect a species.'),
  checklistKey: z.enum(CHECKLIST_KEY_VALUES).optional()
    .describe('Taxonomy to match against. Omitted, or the Backbone key d7dddbf4-2cf0-4f39-9b2a-bb099caae36c, is the GBIF Backbone. 7ddf754f-d193-4cc9-b351-99906754a03b is the Catalogue of Life eXtended Release.'),
})
```

**Output:**

- `usageKey` (number | null) — the raw field from the API: the key of the name that matched, which for a synonym is the synonym's own key. Null when no match.
- `acceptedUsageKey` (number) — present only on a synonym match. The endpoint carries no accepted-*name* field, so the key alone identifies the accepted taxon; the handler reads its name from the match itself (below).
- The handler emits `taxonKey` = `acceptedUsageKey ?? usageKey`, plus `matchedTaxonKey` = `usageKey` when the two differ, so the key handed downstream is always the one the occurrence tools should filter on.
- `acceptedName` — the accepted taxon's canonical name (no authorship) on a synonym match, derived from the match response with no extra request: the classification field whose key equals `acceptedUsageKey` names it, so it is absent when the accepted taxon is infraspecific and no rank field holds its key (*Chrysanthemum leucanthemum*, whose accepted taxon is a subspecies); `gbif_get_species` with `taxonKey` then names it. See decision 24.
- Catalogue matches use `/v2/species/match` with `scientificName` and `taxonRank`. Read string keys from `usage` and `acceptedUsage`. Return the accepted `checklistTaxonKey` and, when distinct, `checklistMatchedTaxonKey`. Numeric match and rank keys stay absent. Pass `checklistTaxonKey` with the same `checklistKey` to occurrence queries or alone to species lookups (decision 33).
- `scientificName` — full name with authority
- `canonicalName` — name without authority
- `rank`, `status` (ACCEPTED | SYNONYM | DOUBTFUL; PROVISIONALLY_ACCEPTED too under the Catalogue of Life)
- `confidence` (0–100) — GBIF's match confidence; below 80 warrants user review. A `HIGHERRANK` fallback can score above 90 (a misspelled species falling back to its kingdom scored 92), so `matchType` is read first.
- `matchType` (EXACT | FUZZY | HIGHERRANK | NONE; VARIANT in place of FUZZY under the Catalogue of Life) — `HIGHERRANK` is disclosed in a `notice` naming the taxon and rank, and `taxonKey` covers that whole taxon — or, when that taxon is a synonym, its accepted taxon, named when the classification carries it under the same key (*Nyctea xyzzyqq* → genus *Nyctea*, accepted *Bubo* 5959091); the notice and the synonym disclosure compose into one. It is never rejected; see decision 18.
- Classification fields are returned **flat at the top level** (not nested): `kingdom`, `phylum`, `class`, `order`, `family`, `genus`, `species` and corresponding `kingdomKey`, `phylumKey`, `classKey`, `orderKey`, `familyKey`, `genusKey`, `speciesKey` fields (the keys are Backbone keys and absent under the Catalogue of Life). There is no nested `classification` object.
- Catalogue species matches with a sourced IUCN entry can include `iucnRedListCategory` and `iucnTaxonId` (decision 11).

**Errors:**

- `no_match` preserves GBIF’s `NONE` result. For a tie the message includes available exact alternatives from a verbose retry and suggests `rank` or `kingdom` according to the ambiguity (decision 18).
- `invalid_filter` covers whitespace-only `kingdom`. An empty string omits the hint. A blank `name` fails validation as `invalid_arguments`. A mismatch notice compares the hint with the returned kingdom and, for the Catalogue, every ancestor above it. Missing kingdom data cannot establish a mismatch.
- A `ConfigurationError`, outside the declared contract, when `checklistKey` selects the Catalogue of Life and `GBIF_BASE_URL` does not end in `/v1`; `gbif_occurrence_facets` raises it the same way for `includeLabels` on a taxon bucket under that `checklistKey`. On `gbif_bulk_match_species` it fails the call instead of filling every row with the same `ERROR`.

**Bulk variant.** `gbif_bulk_match_species` accepts strings and `{ name, kingdom }` entries. Check every name and hint before dispatch, including the unprocessed tail. Reject blank names and whitespace-only hints. Apply `strict` and `checklistKey` to the batch and `kingdom` to its entry alone. Per-name failures produce `ERROR` rows. A tied `NONE` row includes the same diagnostics as a single match. Retry a rank hint on `gbif_match_species` with the same checklist. `unprocessedNames` preserves original entries, order and duplicates.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `gbif_get_species`

Fetch a single taxon usage by key, from the backbone or any other checklist. Companion to `gbif_match_species` — call this when you need the full record (authorship, descendant count, synonymy status, vernacular name, publication reference) rather than just the classification summary that `gbif_match_species` returns. A usage `key` from `gbif_search_species` with a `datasetKey` resolves here too. See decision 33.

Supply exactly one `taxonKey` (nonnegative numeric usage key from any checklist, including Backbone 0) or `checklistTaxonKey` (case-sensitive Catalogue string). The same rule applies to children and classification. `related` selects one of `synonyms`, `vernacularNames` and `distributions`. Only a list request accepts integer `limit` (default 100, maximum 1,000) and `offset` (default 0).

**Output:**

- Full taxon usage record: `key`, `scientificName`, `canonicalName`, `authorship`, `rank`, `taxonomicStatus`, `kingdom`/`phylum`/`class`/`order`/`family`/`genus`/`species` + `*Key` fields
- `datasetKey` and `nubKey`, as GBIF sends them. `key`, the rank keys, `parentKey`, and `acceptedKey` are taxon usage keys of the `datasetKey` checklist; `nubKey` is the backbone key the occurrence tools take as `taxonKey`. On a backbone usage `nubKey` equals `key`; on a checklist usage the two differ, and `nubKey` is absent where the backbone has no mapping — nothing infers one from `key`
- `deleted` dates the retirement of a usage. Match its name again before counting occurrences. An old mapping can survive retirement. The parent chain alone does not disclose retirement.
- `vernacularName` — English common name if present (may be absent)
- `numDescendants` — count of descendant taxa in the source checklist
- `numOccurrences` — normally absent: GBIF's taxon record carries no occurrence count, so a count comes from `gbif_count_occurrences` with `nubKey` as `taxonKey`
- `taxonomicStatus` — `ACCEPTED`, `SYNONYM`, `DOUBTFUL`, etc. When `SYNONYM`, `acceptedKey` (number) and `accepted` (accepted name string) are also present. Note: there is no `synonym: boolean` field — use `taxonomicStatus === 'SYNONYM'` instead.
- `publishedIn` — original description citation if populated (may be absent)
- `extinct: boolean` — present only on taxa explicitly flagged as extinct; absent (not false) on most records

The record can carry its own `checklistTaxonKey` and, for a current Backbone species, `iucnRedListCategory` and `iucnTaxonId`. The requested list appears under its own name with applied `offset`, `limit`, `endOfRecords` and `nextOffset` when more rows remain. See decisions 6, 11 and 33.

Missing usages yield `not_found`. Out-of-range numeric keys can yield `invalid_filter`. Missing, mixed or blank identifiers and paging without a list fail input validation. A requested list that GBIF cannot supply is an error (`related_unavailable`), distinct from an empty final page.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `gbif_search_species`

Browses or searches the backbone taxonomy. The primary tool for exploring what species exist under a higher taxon — e.g., "list all families of Coleoptera" or "find all Quercus species in the backbone". Also handles simple name-fragment searches when `gbif_match_species` returns too narrow a result.

**Key inputs:** `q` (name fragment) and `datasetKey` (to scope to a specific checklist); `rank`; `status` (a non-empty array of taxonomic statuses); `kingdom`, `family`, `genus`, `isExtinct`, `limit` (integer, default 20, max 1000), `offset` (integer). For the five free-text filters, see decision 16. A kingdom paired with a genus or family is a hint. A mismatch adds a notice. For an ambiguous name, exact candidates outside that kingdom are identified as such only if no eligible candidate fits. `offset + limit` may not exceed 100,000, the deepest page `/species/search` serves; see decision 8. Whenever `totalCount` exceeds it, a notice on every page names the ceiling and the narrowing routes (`kingdom`, `family`, `genus`, `rank`, `status`, `isExtinct`, `q`, or `gbif_get_species_children`, which has no ceiling), while `endOfRecords` stays GBIF's value.

`kingdom`, `family`, and `genus` are name filters over an endpoint that scopes by key alone. Each is resolved through `/species/match`, matched by its exact spelling in any letter case and never fuzzily, and the narrowest one is forwarded as `higherTaxonKey`; the resolved scope is reported in the enrichment. See decision 17.

`status` takes one or more of `ACCEPTED`, `DOUBTFUL`, `SYNONYM`, `HETEROTYPIC_SYNONYM`, `HOMOTYPIC_SYNONYM`, `PROPARTE_SYNONYM`, and `MISAPPLIED`, sent as repeated `status` parameters that GBIF ORs. `SYNONYM` matches only names carrying exactly that status, not the heterotypic, homotypic, or pro parte forms, which have values of their own. It composes with the resolved scope, `rank`, `q`, and `datasetKey`, and the applied values come back in the enrichment as `status`, absent when the filter is omitted. See decision 32.

Each row includes the usage `key` and available `datasetKey`, `nubKey`, `checklistTaxonKey`, classification, common name and descendant count. Prefer GBIF’s `vernacularName`, then an English name containing `q` if neither scientific nor canonical name contains it, then the first English name. Omit the zero placeholder in `numOccurrences`. `datasetKey` defaults to the Backbone (`d7dddbf4-2cf0-4f39-9b2a-bb099caae36c`). Preserve explicit checklists. Use `nubKey` for Backbone occurrence queries or the Catalogue identifier under its own checklist (decision 33).

**Errors:** `pagination_cap_exceeded` when `offset + limit` on the applied `limit` passes 100,000, checked before any request, the scope lookups included; `invalid_filter` when a text filter contains only whitespace or `datasetKey` is not a UUID; `unresolved_taxon_scope` when a `kingdom`, `family`, or `genus` name cannot resolve to one backbone taxon at that rank; `conflicting_taxon_scope` when the supplied `family` and `genus` resolve into different lineages.

**Annotations:** `readOnlyHint: true`

---

### `gbif_get_species_classification`

Read `/species/{key}/parents` in the usage’s own checklist. Preserve GBIF’s order from the highest ancestor to the immediate parent, excluding the queried usage.

Supply `taxonKey` or `checklistTaxonKey` as for `gbif_get_species`.

`classification` lists each ancestor’s `key`, `rank`, `name`, `scientificName` and available `datasetKey`, `nubKey` and `checklistTaxonKey`. A root returns an empty array with a notice.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `gbif_get_species_children`

Lists direct children of a taxon usage within its own checklist — genera within a family, species within a genus, subspecies within a species. Paginated.

Supply `taxonKey` or `checklistTaxonKey` as for `gbif_get_species`. Integer `limit` defaults to 20 and caps at 1,000. Integer `offset` defaults to 0.

A paginated list of child taxon records with rank, canonical name, usage `key`, `datasetKey`, `nubKey`, available `checklistTaxonKey` and synonym status. Each child is a usage of the parent's checklist, and `nubKey` is the backbone key the occurrence tools take, absent where the backbone has no mapping. The response omits occurrence counts because `/species/{key}/children` sends none. See decision 33. An empty final page checks the parent. A retired parent gets a timestamp in the notice at any offset instead of leaf or pagination advice. An unknown parent fails as `not_found`.

**Annotations:** `readOnlyHint: true`

---

### `gbif_search_gadm_areas`

Supply `q`, `within` or both. `within` includes the named GID and its subdivisions. `level` selects one level from 0 through 3. Try a local name without the unit type (`King` within `USA.48_1`) or browse by parent and level (`CRI` at level 1). Missing both filters, whitespace alone or a malformed `within` gives `invalid_filter`.

`areas` preserves each `gadmGid`, `level`, optional `name`, all English `type` values, `variantNames` and ordered `higherRegions` with IDs and available names. Check parents before choosing between namesakes. `limit` defaults to 20 and caps at 1,000. `offset` starts at 0. Read `totalCount`, applied paging and `endOfRecords`. The notice distinguishes a miss from an overshot page and gives the next offset when more remain.

---

### `gbif_search_occurrences`

Search occurrence records by taxon, geography, time, publisher, specimen and other Darwin Core fields. The filters below also apply to count and facets. Search alone offers `includeMedia` and record paging (`limit` defaults to 20, maximum 300, `offset` defaults to 0).

**Important nuances:**
- `taxonKey` is the backbone key from `gbif_match_species`. Passing a raw name as `scientificName` also works and resolves a synonym to its accepted taxon (*Felis concolor* counts the same records as `taxonKey` 2435099, 32,150 `PRESENT` as of 2026-11-12), but a name shared across kingdoms matches nothing (`Oenanthe` counts 0) where a key names exactly one taxon — the backbone key is preferred. GBIF ORs the two rather than intersecting them, so passing both widens the result set instead of narrowing it (`taxonKey=212` alone and `taxonKey=212&scientificName=Puma concolor` differ by exactly the *Puma concolor* total). The union breaks one way: a name GBIF cannot resolve, whether shared across kingdoms or unknown, empties the whole query, the key's records included (`taxonKey` 2435261 counts 2,269 alone, 122,551 with "Lynx lynx" beside it, and 0 with "Zzzz zzzz" beside it; `checklistTaxonKey` 3WSJV under the Catalogue of Life behaves the same). A zero under both then says nothing about the key's own records, so the notice names the name as the likely cause and offers dropping it, or resolving it with `gbif_match_species` and adding the returned key to the key array in place of the name, as the way past; see decision 37.
- `q` searches for mentions across GBIF’s full-text index. GBIF can match any term, even with quotes or hyphens. Multi-term queries carry a notice. Accents can matter. Use `recordedBy` to select a collector exactly.
- `verbatimScientificName` matches the entire indexed publisher name ignoring case. Authorship matters, `×` differs from `x` and `*` does not expand. Pass back a `VERBATIM_SCIENTIFIC_NAME` bucket unchanged. A displayed name can differ from the indexed spelling.
- `continent`, `lifeStage` and `sex` use bundled GBIF codes or concepts. The handler trims and matches case-insensitively, then sends and echoes canonical values. A country can span continent buckets. `Larva` includes `Caterpillar`.
- `startDayOfYear` accepts an integer or digit string from 1 to 366, or an inclusive ascending range such as `60,150`, `*,150` or `60,*`. Only one end may be open. A month-long event can count on its first day.
- Pagination is capped: GBIF serves offset+limit up to 100,001 and answers `Max offset of 100001 exceeded` past it. There is no cursor, scroll, or search-after to continue from — and the endpoint ignores unrecognized parameter names with a 200, so probing for one returns the unchanged first page rather than an error. A result set larger than the cap is covered by partitioning on `datasetKey` (see decision 3), not by paging.
- WKT geometry accepts POLYGON and MULTIPOLYGON with coordinates as `lon lat` pairs.
- GBIF returns absence records by default. `occurrenceStatus` defaults to `PRESENT` here instead; `ANY` restores GBIF's behavior, and the applied value is reported in the enrichment either way. Records, rows, and `OCCURRENCE_STATUS` facet buckets read `DETECTED` or `NOT_DETECTED`, so the filter also takes those two, which select the same records as `PRESENT` and `ABSENT` and are sent and echoed as given; a bucket passes back unchanged.
- `/occurrence/search` silently ignores parameter names it does not recognize, answering 200 with the unfiltered total. A misspelled filter is a wrong answer, not an error.
- `country` selects observation location. `publishingCountry` selects the publisher’s country. Both use the same local lookup (decision 14).
- `stateProvince` matches the exact, case-sensitive value. `England` and `england` can select different records. An empty result points to `STATE_PROVINCE` for indexed spellings (decision 13).
- `gadmGid` selects a unit GBIF derives from coordinates. Records without coordinates cannot match. Resolve names with `gbif_search_gadm_areas` or reuse a per-level GADM bucket or record GID. The filter accepts the GID alphabet and matches case-sensitively (decision 20).
- `catalogNumber` and `institutionCode` match the whole value case-insensitively; `recordedBy` matches each name in a record's `|`-separated list exactly and case-sensitively, so one person written two ways is two values; `mediaType` is a closed enum (`StillImage`, `MovingImage`, `Sound`, `InteractiveResource`).
- `decimalLatitude`, `decimalLongitude`, `coordinateUncertaintyInMeters`, `elevation`, and `depth` are ranges only when the value holds a comma (`"min,max"`, both ends inclusive); a comma-less value is an exact match, so `decimalLatitude: "38"` matches 0 records where `"38,39"` matches 504, `coordinateUncertaintyInMeters: "1000"` matches 1 where `"0,1000"` matches 615 (one measured scope), and `elevation: "2000"` counts the 784 *Quercus* records `"2000,2000"` does. The value is still forwarded unchanged, since an exact match is a filter GBIF answers and a caller can mean it, and a notice on every result names each comma-less field, with an example range in that field's own unit (`decimalLatitude "38,39"`, `decimalLongitude "-4,-3"`, `coordinateUncertaintyInMeters "0,1000"` for within 1 km, `elevation "2000,*"` for 2,000 m and above, `depth "200,*"` for 200 m and deeper), listing only the fields it names. `*` stands for one open end (`"*,1000"`, `"2000,*"`); a bare `*`, padded or not, and a `*` end with whitespace between it and the comma are refused before any request (next bullet). The fields are declared once, in `sharedOccurrenceFilterFields`, so search, count, and facets describe and guard them identically.
- `year`, `month` and `eventDate` each select one period or an inclusive range. `month` takes 1–12, a string spelling one month or a range such as `3,5`. Split ranges that wrap past December. `eventDate` accepts calendar years, months or dates, including mixed precision in a range. GBIF rejects times of day, slash intervals and impossible dates. A field filter excludes records missing that field. See decisions 29–31.
- `geoDistance` is `latitude,longitude,distance`, latitude first, with the distance ending in a lowercase `km` or `m` (`"38.17,-3.95,25km"` and `"38.17,-3.95,25000m"` are the same circle, 256 *Lynx pardinus* records). The unit is required: those are the two units GBIF documents, and GBIF reads a bare number as meters, so `"38.17,-3.95,25"` is a 25 m circle (0 records) and nothing in its answer says so. A value that is not three numbers with a lowercase `km` or `m` fails as `invalid_filter`; out-of-range coordinates and a zero distance go to GBIF, whose 400 names them. It intersects with `geometry` and the latitude and longitude ranges.
- A bare `*` as `decimalLatitude`, `decimalLongitude`, `coordinateUncertaintyInMeters`, `elevation`, `depth`, `year`, `month`, or `eventDate` fails as `invalid_filter` before any request, naming the open-ended form where the field takes one (the two coordinate ranges offer none). GBIF answers every one but `eventDate` with an empty-bodied 404 that would reach the caller as a not-found with no reason, and `eventDate` with a 400 naming the value, refused here beside the others; see decision 29. A `*` end with whitespace between the `*` and the comma (`"* ,1990"`, `"2020, *"`) on `coordinateUncertaintyInMeters`, `year`, `month`, `elevation`, or `depth` fails as `invalid_filter` the same way, and the message gives the corrected form (`"*,1990"`), because GBIF answers that spacing with the same empty-bodied 404. Whitespace on the outer side of a `*` end (`" *,1990"`) or beside a number end (`"*, 1990"`, `"1990 ,*"`) is read by GBIF and forwarded, and `eventDate` with that spacing goes to GBIF, whose 400 names the value. Descending and non-numeric values go to GBIF, whose HTTP 400 names them.
- `publishingOrg` is the UUID of the organization that published the records, across all its datasets, and is checked like `datasetKey`. It is the occurrence-side counterpart of the `publishingOrg` filter on `gbif_search_datasets` and goes in from `gbif_search_publishers`, a dataset's `publishingOrganizationKey`, or a `PUBLISHING_ORG` facet bucket.
- `checklistKey` selects Backbone (`d7dddbf4-2cf0-4f39-9b2a-bb099caae36c`) or Catalogue of Life (`7ddf754f-d193-4cc9-b351-99906754a03b`). Explicit selection excludes records unclassified there. Omission keeps them and interprets `taxonKey` as a Backbone key. Use `checklistTaxonKey` only with the Catalogue. Rows keep Backbone fields and can add the record’s `checklistTaxon` under the Catalogue (decision 26).
- `country`, `continent`, `lifeStage`, `sex`, `basisOfRecord`, `taxonKey`, `checklistTaxonKey`, `mediaType`, `license`, `iucnRedListCategory`, `typeStatus` and `establishmentMeans` each accept one value or a nonempty array. Values in a filter form a union. Different filters intersect except for the `scientificName` and taxon key union. A facet ranks the combined population. Taxon lists accept up to 1,000 keys by default or 100 with clamping disabled (decision 31).
- `typeStatus` and `establishmentMeans` are matched case-insensitively and with surrounding whitespace ignored against GBIF's TypeStatus (51 concepts) and EstablishmentMeans (7) vocabularies in the handler, then sent and echoed in the concept's own spelling. GBIF matches them exactly and case-sensitively, and a value matching a concept matches every narrower one: `Type` covers every type, `Lectotype` covers `Isolectotype`, `native` covers `nativeEndemic` and `nativeReintroduced`, `introduced` covers `introducedAssistedColonisation`. A value naming no concept fails as `invalid_filter` listing the concepts; see decision 25.
- `license` accepts `CC0_1_0`, `CC_BY_4_0` and `CC_BY_NC_4_0`. An empty scalar omits the filter. Unknown codes fail as `-32602 invalid_arguments`.
- `hasGeospatialIssue` true keeps records GBIF flagged with a spatial issue while interpreting them; false keeps unflagged ones. GBIF often drops the coordinates of a flagged record, and a record without coordinates can carry either value, so records to map take `false` with `hasCoordinate: true`.
- An empty optional scalar filter restores its default. Whitespace alone, empty lists and blank members fail (decision 16).
- A zero total can trigger checks of the first ten distinct taxon keys. The tools append confirmed findings without replacing keys (decision 39).

**Output per record (normalized):**

- `key` — occurrence key for `gbif_get_occurrence` chaining
- `taxonKey`, `scientificName`, `verbatimScientificName`, `canonicalName`, `rank` — the heading uses the interpreted Backbone `scientificName`, then `verbatimScientificName`, then “Unknown taxon”. The separate `canonicalName` can reflect the publisher’s identification. Preserve all names independently, even when equal.
- `acceptedTaxonKey`, `acceptedScientificName` (may be absent) — the accepted taxon behind a record filed under a synonym; equal to `taxonKey` otherwise. `acceptedScientificName` carries authorship, unlike the canonical `acceptedName` on the match tools
- `decimalLatitude`, `decimalLongitude`, `coordinateUncertaintyInMeters` (may be absent)
- `elevation`, `depth` in meters (may be absent)
- `country`, `countryCode`, `stateProvince`, `locality` (may be absent)
- `taxonomicStatus` — whether the record was filed under an accepted name or a synonym
- `eventDate`, `eventTime` (time of day with UTC offset), `year`, `month`, `day`
- `basisOfRecord`, `occurrenceStatus` (`DETECTED` or `NOT_DETECTED`, as GBIF serves it), `iucnRedListCategory`, `individualCount`
- `typeStatus`, `establishmentMeans` (may be absent) — the concept names the filters of the same name take unchanged
- `datasetKey`, `datasetName`, `publishingCountry`, `publishingOrganizationKey` (GBIF's `publishingOrgKey`, under the name the dataset tools give the same key; goes into `publishingOrg`)
- `license` — the Creative Commons URL GBIF stores, passed through; the `license` filter takes the code form (`CC_BY_NC_4_0`), so each description names the other. `rightsHolder` (may be absent)
- `institutionCode`, `catalogNumber`, `recordNumber` (the collector's number; may be absent)
- `recordedBy` (may be absent)
- `media` — only with `includeMedia`: every media item of the record as `{ type, identifier, references, license, rightsHolder }`, in source order
- `issues` — array of GBIF quality flags

`content[]` escapes every publisher-supplied string on a row and renders a media `identifier` that is an http(s) URL as a link; see decision 36. Search rows do not carry the record-detail fields `gbif_get_occurrence` returns (decision 35).

**Pagination output:** `totalCount` (total matches), `endOfRecords`, `offset`, `limit`, the applied `occurrenceStatus` and `scope`, and an enrichment `notice` when the result set is empty, the offset overshot the total, or a presence/absence filter narrowed the result.

`pagination_cap_exceeded` covers pages past 100,001. `invalid_filter` covers invalid field values such as a malformed UUID, an incompatible checklist and key, an unknown vocabulary concept, an invalid day of year or a range GBIF rejects. Schema failures such as unknown license codes use `invalid_arguments`.

**Annotations:** `readOnlyHint: true`

---

### `gbif_count_occurrences`

Returns a single integer count, read from `/occurrence/search` at `limit=0` — no record payload, and the same filter set the search tool accepts. Use before `gbif_search_occurrences` when you only need the total, or to get counts for multiple filters in parallel.

**Key inputs:** every biological filter on `gbif_search_occurrences`, with the same types and constraints. `isGeoreferenced` is retained as an alias for `hasCoordinate`: either alone or both equal is accepted; conflicts fail as `invalid_filter`. An empty text field leaves that filter unset; see decision 16.

The result includes `count`, `scope`, the applied `occurrenceStatus` and applicable notices. These include the paging ceiling, full-text and exact-match caveats and the same zero-total diagnostics as search and facets.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `gbif_get_occurrence`

Fetches an occurrence record by its GBIF key. Returns the Darwin Core record — coordinates with what the publisher withheld or generalized about them, elevation and depth, administrative geography (GADM), dates and the identification date, collections metadata, collector identifiers and record number, the recorder's remarks, habitat, sampling protocol and organism quantity, type status and establishment means, the backbone key at every rank, the accepted taxon behind a synonym, license, rights holder, publishing organization, the source dataset's name, the link to the source record, media links with their rights holders, duplicate-cluster membership, and quality issue flags. See decision 35.

**Input:** `occurrenceKey: z.number().int().positive()` and `includeRelated: z.boolean().default(false)`.

**Output:** Full record with normalized key fields plus `gadm` (GADM administrative divisions, levels 0–3, each `gid` a value for the `gadmGid` filter), `taxonomicStatus`, `eventTime`, `occurrenceStatus` (`DETECTED` or `NOT_DETECTED`; a `NOT_DETECTED` record documents a survey that found nothing and still carries coordinates, a date, and a recorder), `iucnRedListCategory`, the fields the search rows gain (`acceptedTaxonKey`, `acceptedScientificName`, `publishingOrganizationKey`, `license`, `rightsHolder`, `recordNumber`, `elevation`, `depth`, `typeStatus`, `establishmentMeans`, each optional on both surfaces, and a record carrying none renders none and no placeholder), the fields only this tool returns, each optional and omitted when GBIF sends none (`informationWithheld` and `dataGeneralizations`, rendered beside the coordinates; `references`, `occurrenceRemarks`, `habitat`, `samplingProtocol`, `datasetName`; `organismQuantity` with its `organismQuantityType`; `dateIdentified`, as GBIF sends it, `YYYY-MM-DDTHH:MM:SS` with no offset and a date-only or year-only value padded to `T00:00:00` or `-01-01T00:00:00`; `isInCluster`, a boolean; and `kingdomKey`, `phylumKey`, `orderKey`, `familyKey`, `genusKey`, and `speciesKey` beside `classKey`, each absent where the backbone has no taxon at that rank), a `media` array whose items carry `rightsHolder`, and an `issues` array. Free text keeps its full length. `content[]` escapes it, and links `occurrenceID`, `references`, each media `identifier` and `references`, and each alternative identifier when the value is an http(s) URL, rendering any other value as escaped text.

Media `references` can be the only link for an item. Preserve it beside the optional file `identifier` and keep both separate from record `references`. Detail also includes the Catalogue of Life `checklistTaxon` when GBIF supplies it.

Names follow the search heading rule. If `verbatimScientificName` is missing and `issues` includes `TAXON_MATCH_HIGHERRANK`, `TAXON_MATCH_FUZZY` or `TAXON_MATCH_NONE`, detail checks the Darwin Core `scientificName` term in `/occurrence/{key}/verbatim` once. A missing term stays absent. An unavailable lookup adds `verbatimNameNotice`. Search makes no per-row request.

`includeRelated` runs the experimental lookup alongside any verbatim lookup after detail succeeds. Each `relatedOccurrences` entry keeps `key`, `reasons` and available `datasetKey`, `scientificName`, `basisOfRecord`, `institutionCode`, `collectionCode`, `catalogNumber`, `recordNumber`, `countryCode`, `year` and `recordedBy` (collectors joined by `|` in order). The name comes from the link and can differ from the detail interpretation. Temporary failure adds `relatedOccurrencesNotice` (decision 38).

**Errors:** `not_found` when the key doesn't exist. There is no `invalid_filter`: the schema rejects a non-positive or fractional key, and every positive safe-integer key answers 200 or 404.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `gbif_occurrence_facets`

Fetch one lookahead bucket (`facetLimit + 1`, including 1,000 at the public limit of 999) and expose at most `facetLimit`. Only an extra bucket sets `truncated`, `shown`, and `cap`; advance `facetOffset` by the exposed page size so the lookahead becomes the next page's first value. An exactly full final page has no continuation metadata. Empty later facet or child pages give offset-reset guidance instead of asserting missing biological data. At offset zero, empty facets distinguish zero occurrences from missing dimension data; empty children mean no direct children only after the current taxon check succeeds.

GBIF caps the starting `facetOffset` at 10,000. The tool applies this check independently of the page size and its lookahead bucket. Follow the continuation notice until the ranking is exhausted or a longer ranking needs to be split into narrower scopes. See decision 28.

Search, count and facets use the same filters and echo effective values in `scope`. `occurrenceStatus` always appears, even when `ANY` omits the upstream filter. The count alias resolves to `hasCoordinate`. Paging, projection and facet controls stay outside scope. See decision 31 for GET and predicate handling.

Set the upstream record limit to zero and request a single facet to aggregate the full filtered scope.

The `facet` enum includes `CONTINENT`, `START_DAY_OF_YEAR`, `LIFE_STAGE`, `SEX`, `VERBATIM_SCIENTIFIC_NAME`, `BASIS_OF_RECORD`, `COUNTRY`, `STATE_PROVINCE`, `YEAR`, `DATASET_KEY`, `KINGDOM_KEY`, `PHYLUM_KEY`, `CLASS_KEY`, `ORDER_KEY`, `FAMILY_KEY`, `GENUS_KEY`, `SPECIES_KEY`, `PUBLISHING_COUNTRY`, `MONTH`, `OCCURRENCE_STATUS`, `IUCN_RED_LIST_CATEGORY`, `GADM_LEVEL_0_GID`, `GADM_LEVEL_1_GID`, `GADM_LEVEL_2_GID`, `GADM_LEVEL_3_GID`, `INSTITUTION_CODE`, `MEDIA_TYPE`, `RECORDED_BY`, `PUBLISHING_ORG`, `TYPE_STATUS`, `ESTABLISHMENT_MEANS`, `LICENSE`.

Records missing a dimension contribute no bucket on that dimension. Multiple media types or collectors can put a record in several buckets. `LIFE_STAGE`, `TYPE_STATUS` and `ESTABLISHMENT_MEANS` also count narrower concepts under broader ones. Their sums can exceed `totalOccurrences`. To find the earliest indexed start day, request 366 buckets and compare day numbers. GBIF ranks by count.

Pass bucket names back unchanged to their corresponding filters, including lowercased `INSTITUTION_CODE` and `VERBATIM_SCIENTIFIC_NAME`, GIDs as `gadmGid`, and `DETECTED` or `NOT_DETECTED` as `occurrenceStatus`. Taxon buckets are Backbone `taxonKey` values unless the Catalogue is selected. Keep Catalogue keys as strings, including digit-only keys.

With `includeLabels`, resolve only the exposed page of taxon, dataset, publisher or GADM keys. Validate bucket shapes before lookup. The checklist determines the taxon route even for digit-only keys. A missing name, failed request or expired deadline leaves `label` absent and contributes to the notice. Cancellation propagates. Other dimensions require no label requests. See decisions 22, 26 and 28.

`facetLimit` defaults to 10 and caps at 999, or 100 for dimensions with label lookups enabled. `facetOffset` defaults to 0. The result contains `facet`, `totalOccurrences` and ranked `counts` entries with `name`, `count` and optional `label`. The full enum lives in `gbif-occurrence-facets.tool.ts`.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `gbif_search_datasets`

Search dataset metadata with `q` or an indexed dataset DOI with `doi`. `publishingCountry` describes the publisher. To find datasets with indexed records of a taxon, call `gbif_occurrence_facets` with its key, `facet: "DATASET_KEY"` and `includeLabels: true`. Follow paging notices for further keys, counts and available titles. Counts default to presences. Use `occurrenceStatus: "ANY"` to include absences.

`doi` accepts `10.<numeric registrant>/<suffix>`, a `doi:` prefix or an HTTP(S) resolver URL on `doi.org` or `dx.doi.org`. Trim the input and decode a URL path before sending the lowercase bare DOI, preserving suffix punctuation and internal slashes. Malformed identifiers fail as `invalid_filter`. All supplied filters intersect. A miss suggests removing extra filters when present and identifies `10.15468/dl.…` as a download DOI. A page past the end gets separate offset guidance.

Other inputs include `type` (`OCCURRENCE`, `CHECKLIST`, `METADATA`, `SAMPLING_EVENT`), `publishingCountry`, `publishingOrg` and `hostingOrg`. `limit` defaults to 20 and caps at 1,000. `offset` starts at 0. Their sum cannot exceed 125,000 (decisions 8, 14 and 15).

**Errors:** `pagination_cap_exceeded` when `offset + limit` on the applied `limit` passes 125,000, checked before any request; `invalid_filter` for a whitespace-only text filter, a malformed or uppercase organization key, or a value GBIF rejects. Whenever `totalCount` exceeds the ceiling, a notice on every page names it and the narrowing routes: `type` partitions the index with no gap or overlap, since every dataset carries exactly one of its four values, then `q`, `publishingCountry`, `publishingOrg`, and `hostingOrg`.

**Output per dataset:** `key`, `title`, `type`, `recordCount`, `publishingCountry`, `license`, `doi`, brief `description`, and optional `publishingOrganizationKey` (what `publishingOrg` takes) and `publishingOrganizationTitle`. `recordCount` is GBIF's own indexed occurrence total and spans every `occurrenceStatus` — see decision 12.

**Annotations:** `readOnlyHint: true`

---

### `gbif_get_dataset`

Full dataset metadata including title, description, citation text, contacts, license, DOI, `publishingOrganizationKey`, `numConstituents`, temporal coverage, geographic coverage with its bounding boxes, and `deleted` for a dataset GBIF no longer publishes. Use after `gbif_search_datasets` or when an occurrence record's `datasetKey` needs provenance detail.

Supply the dataset UUID as `datasetKey`. `contactLimit` defaults to 10 and caps at 100. Zero suppresses contacts while preserving the total. `includeMethods` defaults to false.

The tool and resource include `homepage` when supplied. Before interpreting absences or trends, request `includeMethods: true` on the tool. Any dataset type can supply `samplingDescription` with `studyExtent`, `sampling`, `qualityControl` and ordered `methodSteps`, plus independent `additionalInfo`. Read both from the existing response. Keep complete plain text and paragraphs, omitting empty fields, lists and objects.

The tool and resource preserve `deleted`, `duplicateOfDatasetKey`, `version`, `pubDate`, `modified` and `geographicCoverages` (decision 34). Publication and registry modification are different events. Reciprocal duplicate links alone cannot identify the primary dataset. `citationText` projects GBIF’s `citation.text`. `contactsTotal` and `contactsReturned` distinguish available and displayed contacts. `recordCount` spans all occurrence statuses (decision 12).

`publishingOrganizationKey` chains into `gbif_search_datasets` as `publishingOrg`. The tool and resource fill missing `publishingCountry` and `publishingOrganizationTitle` from one organization lookup alongside the count (decision 21).

The supplementary count uses one request per dataset, bounded by three seconds or the configured timeout if shorter. Operational failures preserve metadata with `recordCountNotice`; cancellation and invalid input or responses propagate. Declared counts, including zero, suppress the lookup.

Temporal coverage preserves optional `start`/`end` bounds, single `date`, and verbatim `period`/`type`, plus GBIF's `@type` discriminator. Unsupported or unusable entries produce `temporalCoverageNotice` rather than implying completeness. These additive fields preserve legacy ranges without inferring dates. The dataset resource uses the same projection.

Publisher HTML extraction decodes numeric and supported named character references once and preserves paragraph breaks. Structured text remains plain text; the dataset, species, and occurrence formatters escape publisher text at the CommonMark boundary so literal references and markup retain their meaning (decision 36).

**Errors:** `not_found` when the UUID doesn't match any dataset; `invalid_filter` when `datasetKey` is not a UUID or GBIF rejects the request as malformed.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `gbif_search_publishers`

Searches organizations registered with GBIF by name fragment or country. Returns organization key, title, and country — sufficient to chain into `gbif_search_datasets` as `publishingOrg` (the datasets the organization published) or `hostingOrg` (the ones its own installation serves), or to understand who publishes data for a region. `publishingOrg` is the usual chain; see decision 15.

`q` searches names. `country` uses the same local GBIF vocabulary as occurrence and dataset queries. `limit` defaults to 20 and caps at 1,000. `offset` starts at 0. See decisions 14 and 16.

**Output:** paginated list of `{ key, title, country, city }` per organization.

**Annotations:** `readOnlyHint: true`

---

## Workflow Analysis

### Workflow 1: Species distribution query

Typical agent task: "Where has *Dactylorhiza majalis* (marsh orchid) been observed in the British Isles?"

| # | Tool | Call |
|:--|:-----|:-----|
| 1 | `gbif_match_species` | `{ name: "Dactylorhiza majalis" }` → `taxonKey: 2839086` |
| 2 | `gbif_count_occurrences` | `{ taxonKey: 2839086, country: "GB" }` → total count for framing |
| 3 | `gbif_search_occurrences` | `{ taxonKey: 2839086, country: "GB", hasCoordinate: true, limit: 50 }` → paginated records |

Steps 2 and 3 are independent and can be called in parallel after step 1.

---

### Workflow 2: Taxonomic tree navigation

Typical agent task: "What families are in the order Coleoptera (beetles)?"

| # | Tool | Call |
|:--|:-----|:-----|
| 1 | `gbif_match_species` | `{ name: "Coleoptera", rank: "ORDER" }` → `taxonKey: 809` |
| 2 | `gbif_get_species_children` | `{ taxonKey: 809, limit: 100 }` → families |

For large orders with hundreds of families, iterate with offset.

---

### Workflow 3: Dataset provenance

Typical agent task: "This occurrence came from dataset `4fa7b334-...` — what's the citation?"

| # | Tool | Call |
|:--|:-----|:-----|
| 1 | `gbif_get_dataset` | `{ datasetKey: "4fa7b334-ce0d-4e88-aaae-2e0c138d049e" }` → full metadata with `citationText` |

---

### Workflow 4: Temporal trend analysis

Typical agent task: "How has the number of *Parus major* observation records changed over the past 10 years?"

| # | Tool | Call |
|:--|:-----|:-----|
| 1 | `gbif_match_species` | `{ name: "Parus major" }` → `taxonKey: 9705453` |
| 2 | `gbif_occurrence_facets` | `{ taxonKey: 9705453, facet: "YEAR", facetLimit: 15, year: "2015,2025" }` → year × count breakdown |

---

### Workflow 5: Environmental impact assessment — species list for a site

Typical agent task: "What vertebrate species have been recorded in a 50km radius of a proposed development site at 51.5°N, -2.1°E?"

| # | Tool | Call |
|:--|:-----|:-----|
| 1 | `gbif_search_occurrences` | `{ geoDistance: "51.5,-2.1,50km", basisOfRecord: "HUMAN_OBSERVATION", limit: 300 }` → records in area |
| 2 | `gbif_occurrence_facets` | `{ geoDistance: "51.5,-2.1,50km", basisOfRecord: "HUMAN_OBSERVATION", facet: "SPECIES_KEY", facetLimit: 100, includeLabels: true }` → named species list |

---

## Design Decisions

**1. Resolve scientific names before querying a taxon.** `gbif_match_species` handles synonyms and ambiguity explicitly. Prefer the accepted key for occurrence counts. A caller with a known key can use it directly. For records mentioning a name that fails to resolve, search the indexed publisher name (decision 40).

**2. `gbif_occurrence_facets` as a separate tool, not folded into `gbif_search_occurrences`.** Facet-only queries (`limit=0`) are a fundamentally different use pattern — no records returned, just aggregate counts. Exposing them as a separate tool makes the intent clear and avoids the cognitive overhead of understanding `limit=0` as a special mode. The tool names the facet dimensions explicitly via an enum, which is more discoverable than a free string parameter.

**3. No complete-retrieval path past the pagination cap, and the guidance says so.** `/occurrence/search` has no cursor, scroll, or search-after — `offset`/`limit` under 100,001 is its entire pagination surface, and it answers 200 while ignoring parameter names it does not recognize, so a probe for a continuation token looks like a success and returns the first page again. Three routes past the cap exist, and none can live in this server:

- **The Download API** (`POST /occurrence/download/request`) answers `403 Access is denied` unauthenticated. It authenticates with HTTP Basic against a GBIF.org username and password — there is no API-key mode — then queues a job the caller polls until `SUCCEEDED` and collects as a ZIP. Proxying it would mean one shared account's credentials, quota, and notification inbox serving every tenant of a keyless multi-tenant server, and the job/poll/archive shape has no synchronous MCP equivalent. The archive can hold tens of millions of rows, which no agent context can read regardless of transport.
- **The AWS Open Data snapshot** (`gbif-open-data-us-east-1`, keyless) is a monthly Parquet dump for DuckDB or Spark — a bulk analytical dataset, not a live filtered query.
- **Caller-side partitioning** is the only route that works through this surface, and `datasetKey` is the dimension for it: every occurrence carries exactly one, so `DATASET_KEY` facet buckets cover the scope with no gap and no overlap, and the dimension has the cardinality to cut a large scope into pageable pieces. Measured on `taxonKey=212` + `country=GB` + `occurrenceStatus=PRESENT` (60,290,950 records): 550 `DATASET_KEY` buckets summing to 60,290,950 exactly, against 224 `YEAR` buckets summing to 59,407,400 — 883,550 undated records in no bucket. `basisOfRecord` and `publishingCountry` are gap-free as well (both sum to the whole 3.9-billion-record index exactly, in 9 and 250 buckets; 9 and 41 within the measured scope, where `PUBLISHING_COUNTRY` buckets summed to the scope total with no gap), and both have a matching filter on all three occurrence tools, so either drives a further split of a bucket still over the cap — but at that cardinality neither reaches pageable pieces as a first cut. Partitioning does not close the gap on its own either: 29 of the 550 buckets individually exceed the cap, and splitting the largest (`4fa7b334-ce0d-4e88-aaae-2e0c138d049e`, 42,437,187 records) by year leaves 41 of its 165 sub-buckets still over. Recursion depth is data-dependent and unbounded, so this is a technique for the caller to apply, not a bounded tool call.

Search, count and facets accept the same biological filters. Repeat every effective filter on the facet call and each per-`datasetKey` search: bucket counts reconcile only for the same population. The shared `scope` echo makes this comparison explicit, excluding pagination/facet controls and resolving the count coordinate alias to `hasCoordinate`.

What ships instead is accurate guidance: the `pagination_cap_exceeded` recovery, the partition note on the `facet` description, an over-cap notice on `gbif_search_occurrences` and `gbif_count_occurrences`, and the server `instructions` all name the partition technique and state plainly that a bulk download is a route the caller takes outside this server.

**4. Project the selected classification.** Keep Backbone fields at the top level. On occurrence detail and on searches with Catalogue of Life selected, project the corresponding usage and accepted taxon from `classifications` into `checklistTaxon`. A record can have only ancestors in that taxonomy. Omit the object in that case. Using a queried genus or the last ancestor would misidentify the record.

**5. WKT geometry and lat/lon bounding box.** GBIF's occurrence search supports both — `decimalLatitude`/`decimalLongitude` ranges for simple bounding boxes, `geometry` for WKT polygons. Every supplied spatial filter remains active and results are their intersection: adding a disjoint latitude range to a matching polygon returns zero. The geometry does not override the ranges, and `geoDistance`, a radius around a point (decision 30), joins the intersection.

**6. Keep related pages on the requested usage.** A separate synonyms tool was deferred because the record already gives synonym status. Searching literature, finding names in other languages and tracing establishment now use one optional `related` page on `gbif_get_species`. This keeps the usage and its list together without fetching unrequested lists. A synonym’s own list can be empty. Report its `acceptedKey` for a separate lookup instead of silently changing usages.

Synonyms carry available names, `taxonomicStatus`, `key`, `datasetKey`, `nubKey` and `checklistTaxonKey`. Vernacular rows preserve `vernacularName`, `language`, `country` and `source` without guessing a missing language. Distributions keep `locality`, `locationId`, `country`, `establishmentMeans`, `status` and `source`. Statements can overlap or disagree. Missing establishment data leaves native status unknown. An empty non-final page cannot advance and fails as `related_unavailable`.

**7. Keep two data resources and the published `skill://` guide.** Species and dataset records provide stable context. Occurrence detail, publisher queries, GADM search and paged related lists stay on tools.

**8. Pagination ceilings enforced before the request, one per paged search endpoint.** GBIF rejects an `offset + limit` past each ceiling with an error a retry cannot change, which would otherwise burn the whole retry budget. `/occurrence/search` serves up to 100,001 and answers 400 past it; `/species/search` up to 100,000, answering 500 past it and 400 `Max offset of 100000 exceeded.` at an offset of 100,000 or more, whatever the query, scope, or checklist; `/dataset/search` up to 125,000, answering 500 past it at any offset. Each handler checks the sum on the applied (clamped) limit, so a clamped page that fits is still sent, and fails with `pagination_cap_exceeded` naming the boundary and the way past it: the partition technique from decision 3 for occurrences; for species, narrowing by `kingdom`, `family`, `genus`, `rank`, `status`, `isExtinct`, or `q`, or walking a subtree with `gbif_get_species_children`, which has no ceiling; for datasets, `type`, which partitions the index with no gap or overlap since every dataset has exactly one of its four values, then `q`, `publishingCountry`, `publishingOrg`, and `hostingOrg`. Facet paging has two ceilings of its own, recorded in decision 28. On species and datasets the same guidance rides every page as a notice whenever `totalCount` exceeds the ceiling, because the choice between paging and narrowing is made on the first page; `endOfRecords` stays GBIF's value, since the records exist.

**9. Presence/absence filtering defaults to `PRESENT` across every occurrence query tool.** A GBIF `ABSENT` record documents a survey that looked for a taxon and did not find it, yet it arrives with coordinates, a date, and a recorder — indistinguishable from a sighting. GBIF returns both by default, and for absence-heavy taxa the mix dominates: *Radicipes gracilis* (`taxonKey` 2263005) has 2,351,582 indexed records, 79 of them presences. `gbif_search_occurrences`, `gbif_count_occurrences`, and `gbif_occurrence_facets` therefore all default to `PRESENT` so they answer the question a caller actually asked and agree with each other on the same filters. The default is never silent: each tool reports the applied `occurrenceStatus` in its enrichment and emits a notice naming the opt-out. `ANY` is a server-side sentinel, not a GBIF term — it resolves to an omitted parameter, since GBIF's terms are `PRESENT` and `ABSENT` plus the `DETECTED` and `NOT_DETECTED` its records and `OCCURRENCE_STATUS` buckets read, and it rejects anything else with a 400. The filter takes all four, sent and echoed as given; `DETECTED` selects the same records as `PRESENT`, and `NOT_DETECTED` the same as `ABSENT`, so a value read off a record or bucket passes back unchanged.

**10. `gbif_count_occurrences` reads its total from `/occurrence/search?limit=0`, not `/occurrence/count`.** The dedicated count endpoint accepts a closed parameter set and answers `Invalid parameter name` for both `occurrenceStatus` and `iucnRedListCategory`, so decision 9 is unreachable through it and the count tool would contradict the search tool on the same question. The two report the same total, and where they diverge `/occurrence/count` is the stale side: its responses are edge-cached at `max-age=600` and served well past it, so an entry hours old trails the search figure by a few thousand records and matches exactly once it refreshes. Search is also self-consistent, its own `OCCURRENCE_STATUS` facet counts summing to its total. One parameter does not carry over: `/occurrence/search` has no `isGeoreferenced` and silently ignores it rather than rejecting it, so the service maps it to `hasCoordinate`, which returns identical figures in both directions. `/occurrence/count` is still used for the supplementary dataset record count, where no such filter applies.

**11. Distinguish species assessments from occurrence filters.** An unknown category can silently select zero records. The occurrence filter therefore accepts the ten indexed codes `CR`, `EN`, `VU`, `NT`, `LC`, `DD`, `EX`, `EW`, `CD` and `NE`. A record matched to a synonym can carry `NE` for a listed species. For every record of a known species, use its accepted key without the category filter.

Detail and the species resource request `/species/{key}/iucnRedListCategory` only for a current Backbone `SPECIES` usage, including a synonym under its own key. Read `code` and `iucnTaxonID` independently into `iucnRedListCategory` and `iucnTaxonId`. Preserve synonym suffixes and explicit `NE`. HTTP 204 leaves both absent. An unavailable lookup keeps the record with a notice. Cancellation propagates.

Both Catalogue match tools read the matched species’ `additionalStatus` in the existing response. Only an `IUCN` entry with a nonblank `sourceId` supplies the ID and any `statusCode`. An unsourced `NE` cannot establish an assessment.

**12. Dataset `recordCount` stays unfiltered and says so, rather than being narrowed to match decision 9.** It is GBIF's own figure for its own dataset — `/dataset/search` publishes it, and re-scoping it to presences would make `gbif_get_dataset` and the `gbif://dataset/{datasetKey}` resource disagree with both `gbif_search_datasets` and gbif.org, trading one inconsistency for a worse one. Surfacing a second presence-scoped figure alongside it is no better: `gbif_search_datasets` returns up to 1,000 datasets per page and cannot afford a per-dataset count call, so only the detail surfaces could carry it and the list surface would be the odd one out. What was actually missing is the scope label. Every surface carrying the figure — both dataset tools, the resource, and the server `instructions` — now states that it spans every `occurrenceStatus` and names `gbif_count_occurrences` as the presence-scoped alternative, in the field description *and* in the rendered `content[]` text, since a `content[]`-only client never reads an output schema. The gap is not hypothetical: dataset `b6b4502f-ffc8-4048-a91b-af502288faa8` reports 30,622,351 records against 61,357 presences, a factor of 499.

The same pass dropped the `type === 'OCCURRENCE'` condition on the supplementary lookup. `/dataset/search` reports `recordCount` for all four dataset types, and `SAMPLING_EVENT` and `METADATA` datasets carry indexed occurrences in the tens of millions — including that same `b6b4502f` dataset, a `SAMPLING_EVENT`. Gating on `type` left the detail surfaces silent on exactly the datasets the list surface counts, which contradicted their own claim to match it; a `CHECKLIST` now resolves to 0, which is what search reports for it.

**13. `publishingCountry` and `stateProvince` are filters on all three occurrence tools, guarded differently because their vocabularies differ.** `gbif_occurrence_facets` offered `PUBLISHING_COUNTRY` and `STATE_PROVINCE` as dimensions while no occurrence tool could filter on either, so those buckets were a dead end — a caller could read that England holds 47,672,439 of a scope's records and had no way to fetch them. Every other dimension in the enum already had a matching filter. Both go on all three tools rather than one: adding a filter to `gbif_search_occurrences` alone would recreate the search/count/facets disagreement decision 9 exists to prevent. `/occurrence/search` backs all three, so one verification covers them — measured on `taxonKey=212` + `country=GB` + `occurrenceStatus=PRESENT` (60,290,950 records), `publishingCountry=US` gives 1,548,928 and `stateProvince=England` gives 47,672,439, with the facet call's bucket sums tracking the narrowed total in each case.

The server resolves `publishingCountry` locally because GBIF can return zero for a valid country expressed in a different form. `stateProvince` has no controlled vocabulary. Case variants can have separate records, so a zero-match notice points to `STATE_PROVINCE` for exact values.

`publishingCountry` additionally repairs a gap decision 3 had to work around: `PUBLISHING_COUNTRY` is gap-free but was undrillable, so it could not serve as a second split axis. It can now. `stateProvince` does not gain that role — it stays lossy, so it partitions nothing.

The pre-existing `country` filter has the same silent-zero behavior; decision 14 closes it. The `stateProvince` notice also names `gadmGid`, the normalized alternative: a GADM unit GBIF derives from each record's coordinates, so it matches a region however datasets spell it; decision 20.

**14. Normalize countries once for every route.** Occurrence, dataset and publisher searches use the same local vocabulary for `country` and `publishingCountry`. Endpoint-specific parsing previously made a name work on one route and silently match nothing on another. Send uppercase alpha-2 codes and disclose each conversion. Preserve occurrence list order and echo the applied codes in `scope`.

Trim alpha-2 and alpha-3 codes and ignore case. For GBIF titles and enum names also ignore accents, spaces, underscores, hyphens, periods and straight or curly apostrophes. Apply separator folding only to names so `U.S.` cannot become a code. Reject conflicting aliases when constructing the vocabulary.

The checked-in vocabulary covers the 250 records in GBIF’s detailed country enumeration plus `AA` (user defined), `XZ` (international waters), and `ZZ` (unknown or invalid). The basic enumeration includes all 253 codes. In particular, `ZZ` selects indexed records.

Unrecognized text, numeric codes, and whitespace-only values fail with `invalid_filter` before a request. Omitting an optional field leaves the search unfiltered on that dimension.

**15. `gbif_search_datasets` exposes both organization filters `/dataset/search` offers, and every chaining surface names `publishingOrg` first.** `hostingOrg` was the only one, and it matches a dataset's `hostingOrganizationKey` — the organization running the installation the dataset is served from, which for most organizations is somebody else's. So the documented `gbif_search_publishers` → `gbif_search_datasets` chain answered a question almost no caller was asking and returned zero without saying why. Measured on the first 25 organizations `/organization?country=GB` lists: all 25 host no datasets, and 13 of them publish one or two that only `publishingOrg` reaches. The relationships are genuinely distinct rather than one being a better name for the other — Butterfly Conservation (`0d72dd7f-6f05-46af-85c2-8b6e77ce5534`) publishes 3 datasets and hosts none, the National Biodiversity Network (`07f617d0-c688-11d8-bf62-b8a03c50a862`) hosts 984 and publishes 1, and dataset `a86201a4-fa20-44e5-ade2-68ea3563cfa8` is one of the 3 the first published and one of the 984 the second serves.

Both stay. Dropping `hostingOrg` would break a published parameter that answers a real question — "what does this installation serve" — and gains nothing, since the fix is that the chain now points somewhere useful, not that the old target was meaningless. Two similar-sounding organization filters is the same hazard `country` and `publishingCountry` created on the occurrence tools, and it gets the same treatment: each description states what it matches, names the other one as the different question, and carries a measured figure showing how far apart they land, so a caller reading either field alone can tell which they want.

Supplied together, GBIF intersects them rather than combining them — `hostingOrg=07f617d0` (984) with `publishingOrg=28eb1a3f-1c15-4a95-931a-4af90ecb574d` (1) returns 0, and putting one key in both fields returns only what that organization published *and* serves, which for most organizations is nothing. That is a trap a caller falls into precisely when reaching for "everything about this organization," so it is stated in both field descriptions and again by name in the empty-result notice, which splits on whether both filters were applied.

Validate nonempty organization filters in the handler so a malformed UUID or invalid letter case receives `invalid_filter` and the field’s recovery hint.

These two parameters are matched case-sensitively, unlike every other UUID this server forwards: `publishingOrg=0D72DD7F-6F05-46AF-85C2-8B6E77CE5534` answers 200 with 0 where the same key lowercased answers 3, and `hostingOrg` upper-cased drops 984 to 0. `datasetKey` on `/occurrence/search`, `/occurrence/count`, and `/dataset/{key}` resolves either case, so the shared `isGbifUuid` check keeps its case-insensitive regex and only the organization fields add the lowercase requirement.

A handler guard over a Zod `pattern` for all three. The tradeoff runs the other way from decision 14's: a pattern is advertised in `tools/list` where a model reads it, but its rejection arrives as `-32602` under the framework's generic `invalid_arguments` reason, which no declared `recovery` hint can reach; a handler guard is not advertised, but it carries the typed reason and the contract's hint. Here the guard already has to cover the case rule, which a shape pattern alone would express awkwardly, and both field descriptions state the lowercase form — so the advertised half of the pattern's advantage is kept without giving up the actionable failure.

One case no guard reaches: a well-formed lowercase UUID belonging to no organization answers 200 with a count of 0. Nothing local can distinguish that from an organization with no datasets, so it stays the empty-result notice's job.

**16. An empty optional filter restores its default.** Form clients submit `""` for untouched controls. Omit empty scalar text and country filters before validation and dispatch. An empty optional `kingdom` hint is also omitted. Preserve the original unprocessed bulk entries.

Framework read-only argument repair applies the same rule to optional fixed vocabularies without expanding the advertised enums. Empty `license` leaves it unset and empty `occurrenceStatus` restores `PRESENT`. Whitespace alone, unknown codes, empty arrays and blank members still fail. Required fields such as `facet` and each submitted scientific name remain required, including names in the unprocessed tail.

All three occurrence queries share validation and effective scope. Publisher country uses decision 14. Omitting `datasetKey` on species search selects the Backbone.

**17. `kingdom`, `family`, and `genus` on `gbif_search_species` keep their names and are resolved to a backbone key, which is forwarded as the `higherTaxonKey` the endpoint actually implements.** The three were declared filters that filtered nothing. `/species/search` carries no `kingdom`, `family`, or `genus` parameter — nor `kingdomKey`, `familyKey`, `genusKey`, `phylumKey`, `taxonKey`, or `parentKey`, all of which were probed and all of which are equally unrecognized — and it ignores a name it does not know rather than rejecting it, so each answered 200 with the whole index. Measured at `limit=0`: 46,623,754 names with `family=Paridae`, with `genus=Quercus`, with `kingdom=Plantae`, with no parameters at all, and with a `bogusParam=zzz` invented for the control, against 558,589 for the implemented `rank=FAMILY`. The same holds on a narrowed base — `q=Aves` returns 4,972 on its own and 4,972 with each of the three appended, and `rank=GENUS` returns 4,018,720 either way. GBIF's own OpenAPI description of the operation lists the parameters it takes, and the three are not among them; `higherTaxonKey` is, described as filtering "by any of the higher Linnean rank keys," and it works: `higherTaxonKey=6` returns 2,101,916, `higherTaxonKey=9327` returns 641.

Resolved rather than removed. Removing the three would delete declared input fields, and the call that reaches for them is exactly the call that has been getting a wrong answer: after a removal that caller's next attempt is a `-32602` schema rejection under the framework's generic `invalid_arguments` reason, which no declared `recovery` hint can reach (the tradeoff decision 15 weighed). Resolving them answers the question instead, and it needs no new capability — `gbif_match_species` already turns a name into a backbone key, and the same `matchSpecies` service call does it here. A raw `higherTaxonKey` input was considered and left out: it would put a second, key-shaped way to express the same scope beside three name-shaped ones, and the endpoint's key is reachable through the existing tools for any rank the three do not name.

The narrowest supplied field is what scopes, and only it is sent. `/species/search` OR-s repeated `higherTaxonKey` values rather than intersecting them — keys 1 (Animalia) and 6 (Plantae) together return 6,534,100, exactly their sum — so a kingdom sent beside a family would widen what the family narrowed. The three nest, so the narrowest is the intersection once the broader ones are confirmed to contain it. Two checks confirm it. The kingdom is not resolved separately when something narrower was supplied; it is passed to that lookup as GBIF's own `kingdom` disambiguator, which both resolves a name several kingdoms share ("Prunella" matches nothing alone, the accentor genus 2495070 under Animalia, the self-heal genus 2926553 under Plantae) and rejects a contradiction upstream ("Paridae" under Plantae matches nothing). A `family` hint is *not* honored the same way — `/species/match` ignores it, returning the oak genus for `Quercus` under `family=Asteraceae` — so the family/genus pair is checked locally, against the genus match's own `familyKey`.

The rank key is forwarded, not `usageKey`, and that is what resolves a synonym: `Compositae` matches `usageKey` 6070956 with `familyKey` 3065, and `higherTaxonKey=6070956` returns 0 names where `higherTaxonKey=3065` returns 201,100 — the same figure `Asteraceae` gives. The returned rank is verified against the field's own rank before that key is read, because `/species/match` treats `rank` as a scoring hint rather than a constraint: unstrict, `Aves` asked for as a FAMILY comes back as the CLASS Aves at confidence 83, and `Parus major` asked for as a GENUS comes back as a SPECIES. Matching is strict for the same reason fuzzy matching is right for `q` and wrong for a scope — `Fagacae` fuzzy-matches Fagaceae at confidence 85, and `Quercus` under kingdom Animalia fuzzy-matches the leafhopper genus *Quernus*, a scope silently moved onto a taxon the caller never named. Strict answers NONE for both, and the strictness costs nothing on case, since strict matching ignores letter case: `paridae` and `pARidae` each resolve to Paridae (9327), `animalia` to Animalia, and `QUERCUS` to *Quercus*, while a misspelling such as `Quercuss` still fails.

Two failures are declared rather than folded into `invalid_filter`, because their recoveries differ. `unresolved_taxon_scope` covers a name that reached no backbone taxon at that rank — a misspelling, a name entered under the wrong rank, a cross-kingdom name with no kingdom beside it — and points at `gbif_match_species` to see what a name resolves to. For an ambiguous genus or family, exact alternatives at the requested rank and in the supplied kingdom identify the full authored scientific names available for a retry. `conflicting_taxon_scope` covers a family and genus that each resolved into different lineages, and names the family the genus actually belongs to. Both are handler guards, so both carry the tool's recovery hint.

One interaction is announced rather than guarded. GBIF reads a higher-taxon key inside the checklist that key belongs to, and the key resolved here is always a backbone key: `higherTaxonKey=9327` returns the same 641 names with and without the backbone `datasetKey`, and 0 against the 455-name "Checklist of alien birds of Belgium". So a taxon scope paired with another checklist's `datasetKey` matches nothing by construction. Nothing local can tell that apart from a checklist that genuinely holds no such taxa without a second lookup per call, so the empty-result notice names the rule and the two ways out.

The applied scope is reported in the enrichment on every scoped call — which field scoped, the backbone taxon its name resolved to, and that key — so a scope that resolved to something other than what the caller had in mind is visible in the response rather than inferred from the count. The taxon is named from the match's rank name rather than its `scientificName`, for the same reason the rank key is read rather than `usageKey`: on a synonym the two name different taxa, and `scientificName` is the name that matched. `Compositae` would otherwise report itself back beside key 3065, echoing the caller's input over the one resolution the field exists to surface.

**18. Keep higher-rank matches and expose ties.** `HIGHERRANK` can mean a legitimate genus match or a fallback from an unresolved species. The notice or bulk row note names the matched rank and explains the scope of its accepted key. Retry with `strict: true` to avoid falling back, or try `verbatimScientificName` without the higher key to find the publisher’s name.

A kingdom hint belongs to one name because applying it across a batch could move unrelated matches. Compare trimmed names case-insensitively. On the Catalogue, the classification through `KINGDOM` includes domains, realms and unranked roots such as Viruses. Any name through that rank satisfies the hint. A lower rank cannot. Skip the warning when no kingdom is available.

On “Multiple equal matches”, repeat the same lookup once with `verbose=true`. Report only `EXACT` alternatives with available authored name, rank, kingdom, status, usage key and any distinct accepted key. Never choose a candidate. Preserve `no_match` or the bulk `NONE` row if diagnostics fail. Cancellation propagates. Successful matches, including low-confidence ones, need no repeat. Retry cross-kingdom ambiguity with `kingdom` and cross-rank ambiguity with `rank` on `gbif_match_species` under the same checklist. Inspect unsupported ranks directly with `gbif_get_species`.

**19. Validate discrete numbers before dispatch.** Fractional keys and page bounds can silently select the wrong scope. Require integers for numeric usage and occurrence keys, page sizes, offsets, GADM levels and numeric months. Backbone `taxonKey` permits zero for *incertae sedis*. Occurrence keys must be positive. The handler validates `startDayOfYear` across numeric and string forms and rejects invalid days as `invalid_filter`.

**20. Keep place resolution separate from occurrence filtering.** `gbif_search_gadm_areas` reads the area index even when a place has no matching records. A place can have namesakes or span several units. Let the caller compare levels and parents before selecting a GID. The occurrence filter checks the alphabet `[A-Z0-9._]` because real GIDs vary in structure. The area lookup’s `within` and label lookups also require a leading uppercase letter. Per-level facets avoid counting a record at several levels in one ranking.

`mediaType` remains a closed four-value vocabulary. `institutionCode` accepts lowercased buckets. `recordedBy` matches a single collector exactly and case-sensitively, so take its spelling from `RECORDED_BY`.

**21. Fill only missing publisher fields.** The initial key-only design avoided a request on every dataset. A key alone leaves the publisher’s country unknown. When a key exists and the title or country is missing, detail and the resource now request `/organization/{key}` once alongside the count, each with a three-second budget and no retries. Retain supplied fields independently. GBIF supplies the organization key. If the lookup fails or returns unreadable data, preserve the dataset and any `recordCountNotice` and add `publisherNotice`. Caller cancellation and errors reading the dataset itself still propagate.

**22. Label only exposed buckets on request.** A bare page can contain 999 keys. Limit pages with active label lookups to 100 and skip the lookahead. One request per key reads a taxon’s canonical name, dataset or organization title, or area name. The service permits eight in flight and allows ten seconds for the page including queue time. Failed or late lookups leave a count in `notice`. Bare keys suffice for partitioning. A zero-total key check is independent of labeling (decision 39).

GADM buckets are the one code dimension it names, because a GID such as `ESP.1_1` is a bare code and telling which bucket is Andalucía otherwise took a `gbif_search_occurrences` call scoped to each GID plus a `gbif_get_occurrence` to read its `gadm` names. Each is labeled with the `name` from `/geocode/gadm/{gid}`, which answers every level (`ESP`, `ESP.1.5_1`, `ZAF.1.1.1_1`) and irregular GIDs (`Z01`, `CHN.HKG`), and answers a GID it does not hold with HTTP 200 and an empty body, not a 404. The empty body is that endpoint's not-found, so it leaves the bucket unlabeled and counted in `notice`; any other body that does not parse as JSON still fails the call, as it does on the taxon and dataset paths. A bucket becomes a path segment only in GID shape (the `gadmGid` alphabet, starting with a letter, so no segment resolves to `.` or `..`). The notice for an unlabeled GADM bucket points at `gadmGid` and the `gadm` field of `gbif_get_occurrence`. Taxon buckets take their lookup from `checklistKey`, never from the shape of the key; see decision 26.

**23. The published skill carries the cross-tool gates no single tool description owns; `instructions` keeps the identifier and filter contract.** Which region filter selects which records, records versus organisms, effort-driven trends, when to stop concluding a taxon is absent, and triaging a name list are judgments that span several tools, so no one description can hold them. They live in `skills/gbif-biodiversity-guide/SKILL.md`, delivered with the plugins and the `.mcpb` and served over MCP through `createApp({ skills: 'skills' })`. A client that connects directly may never load the skill, so the identifiers, filter semantics, and call order a client needs to avoid a wrong answer stay in `instructions` and the schemas.

**24. Opt into the Catalogue of Life eXtended Release with `checklistKey`.** The Backbone remains the default because existing chains expect numeric Backbone keys. For newer taxa, select the Catalogue (`7ddf754f-d193-4cc9-b351-99906754a03b`) and preserve its case-sensitive string keys even when all digits. Match tools derive `/v2/species/match` from the configured v1 base. A missing `/v1` suffix gives `ConfigurationError`. Read `acceptedName` from `acceptedUsage.canonicalName` for Catalogue synonyms or the matching classification rank for Backbone synonyms. Neither needs a second request. Use a Catalogue key with its checklist on occurrence queries (decision 26) or by itself for a usage lookup (decision 33).

**25. `typeStatus` and `establishmentMeans` are canonicalized in the handler against a bundled vocabulary, not declared as `z.enum`, and not checked against a live fetch.** GBIF matches both exactly and case-sensitively, and answers any other string (`holotype`, a translated label) with 200 and zero records, so an unchecked value is a confident wrong answer. The handler matches the caller's value ignoring case and surrounding whitespace against the TypeStatus (51 concepts) and EstablishmentMeans (7) lists and sends and echoes the concept's own spelling; a value naming no concept fails as `invalid_filter` listing every concept. A `z.enum` was rejected because a schema rejection arrives as `-32602 invalid_arguments` with no recovery hint, and it would force the exact spelling the handler is built to forgive; a live vocabulary fetch was rejected because it adds a second upstream request to every filtered call for a list that changes rarely. The bundled list costs nothing per call, a concept GBIF adds later stays reachable through its broader parent (a concept matches every narrower one), and a concept missing from the list fails loudly. `license` is the opposite case and takes `z.enum`: three codes every record carries, a closed set GBIF answers anything else for with HTTP 400, so there is no spelling to forgive. Validate every array member before dispatch. A misspelled concept otherwise silently contributes nothing to the union.

**26. The occurrence tools scope by a Catalogue of Life key through `checklistKey` plus a separate `checklistTaxonKey`, and `taxonKey` stays Backbone-only.** A name matched in the Catalogue of Life eXtended Release (decision 24) yields a key such as `3WSJV`, which a Backbone integer `taxonKey` cannot carry. `/occurrence/search` answers the same population for both taxonomies when given `checklistKey` with the key: `3WSJV` and `taxonKey` 2435261 (*Lynx pardinus*) each count 2,657 records, 2,268 of them `PRESENT`. The key goes in its own string input, `checklistTaxonKey`, which the handler sends as `taxonKey` beside `checklistKey` and never under its own name, because GBIF ignores an unknown parameter and `checklistTaxonKey=3WSJV` answers the whole 3,876,944,011-record index. A separate string field keeps decision 24's rule that a Catalogue of Life key never lands in a numeric Backbone slot, which would otherwise read as a Backbone key under one `checklistKey` and a Catalogue of Life key under the other.

Before dispatch reject `taxonKey` under the Catalogue, `checklistTaxonKey` without it and keys outside the occurrence grammar. This grammar allows uppercase letters and digits with optional separating dots (`BOLD.ACV6643`, `SH0156900.10FU`). Resolve facet labels by checklist because `8288` names unrelated taxa in the two systems. Catalogue labels use `/v2/species/match` with `usageKey`. A `NONE` leaves the bucket unlabeled. Species lookups use exact v1 identifiers (decision 33).

Supplying `checklistKey`, either value, also drops the records GBIF has not matched to a taxon in that checklist, which an omitted `checklistKey` keeps (`country=IS`: 2,707,757 omitted, 2,685,509 Backbone, 2,686,609 Catalogue of Life). The handler forwards it as sent rather than normalizing the Backbone value away, since the two calls ask different questions, and the `checklistKey` description says so. `checklistTaxonKey` takes one key or an array of up to 1,000 by default, each member checked as a single key is (decision 31). Use the record’s `checklistTaxon.taxonKey` for its usage, and `acceptedTaxonKey` for the accepted taxon when supplied. Both are strings and can be equal.

**27. Record license, rights holder, publisher, accepted taxon, and specimen fields are returned on `gbif_get_occurrence` and every search row; media on a search row is opt-in through `includeMedia`.** The record's reuse terms, attribution, and provenance were dropped while only media carried a license: `license` and `publishingOrgKey` are populated on every sampled record (300/300 on each scope), `rightsHolder` on 300/300 Swedish bird records but 40/300 *Quercus* specimens, and `recordNumber`, `elevation`, `depth`, `typeStatus`, and `establishmentMeans` on the specimen and marine records that use them. The search row needs `acceptedTaxonKey` and `acceptedScientificName` because a record filed under a synonym otherwise shows only the synonym (occurrence 6490801341 is under *Quercus tristis* 2879003, accepted *Quercus castanea* 2879127). All are optional and omitted, not placeholdered, when GBIF has none. Names follow the neighbors: `publishingOrganizationKey` is the name the dataset tools give the same key, `license` is the URL GBIF stores (the filter takes the code, and each description names the other form), and `acceptedScientificName` keeps authorship so it stays distinct from the canonical `acceptedName` on the match tools. `typeStatus` and `establishmentMeans` come back as the concept names the filters take (decision 25). Media on a search row is off by default (`includeMedia`): each item adds to both response surfaces, about 16 KB to `structuredContent` and 13 KB to `content[]` on a 20-row page carrying 78 items, so a caller who wants photos asks for them and pays the bytes; when on, every item of the record is returned whatever `mediaType` selected, since that filter picks records, not items. Media items gain `rightsHolder`, which CC BY attribution needs. Preserve a media item’s `references` independently of its file `identifier` because a publisher can supply only the former.

**28. GBIF limits the starting offset of a facet page to 10,000.** GET serves at most 1,000 buckets. Both routes expose 999 and reserve one for exact lookahead. Label lookups keep the 100-bucket cap under the shared 10 s deadline. A larger labeled request is clamped with disclosure or rejected as `invalid_filter` when clamping is disabled. For the last labeled page, a larger unlabeled page at the same offset extends the ranking. Tell the caller how many buckets overlap. If a full 999-bucket page starting at 10,000 still has a lookahead, keep `truncated` and suggest narrower scopes.

**29. A bare `*` is refused on every range filter before any request, and `*` still opens one end.** GBIF answers a bare `*` as `decimalLatitude`, `decimalLongitude`, `coordinateUncertaintyInMeters`, `year`, `month`, `elevation`, or `depth` with HTTP 404 and an empty body, which reaches the caller as a not-found with no reason or hint, and as `eventDate` with a 400 naming the value, refused here for consistency. It is not a range, and `*,1990`, `2020,*`, and `*,*` are: `year=*,1990` counts 46 and `2020,*` 466 on the *Lynx pardinus* scope (2,269 records), and `*,*` counts 1,124, since any value drops records lacking the field. A separate table maps each field to the open-ended form it takes, apart from the exact-match list, because a single `year`, `month`, or `eventDate` is a whole period and draws no exact-match notice. A `*` end with whitespace between it and the comma (`"* ,1990"`, `"2020, *"`) on `coordinateUncertaintyInMeters`, `year`, `month`, `elevation`, or `depth` is refused the same way, since GBIF answers it with the same empty-bodied 404, and the message gives the corrected form (`"*,1990"`); whitespace on the outer side of a `*` end or beside a number end is read by GBIF and forwarded, and `eventDate` with that spacing goes to GBIF, whose 400 names the value. Descending and non-numeric values keep reaching GBIF, whose 400 names them.

**30. `eventDate`, `geoDistance`, `elevation`, `depth`, and a `month` range are occurrence filters on all three tools; `geoDistance` requires a lowercase `km` or `m` unit.** The scopes had no filter: a day-precision window or a season (`month` `"3,5"` counts 163 against 59, 67, and 37 for its months, and a ranked facet cannot be summed), a radius around a site (`geoDistance` `38.17,-3.95,25km` counts 256 where a hand-built polygon only approximates it), and an elevation or depth band (`elevation` `2000,9000` counts 56,395 of 6,935,907 *Quercus*; `depth` `200,10000` counts 125,567 of 3,386,400 *Gadus morhua*; as of 2026-11-19). All five go into `sharedOccurrenceFilterFields`, so search, count, and facets describe, guard, forward, and echo them identically, and `year` and `month` move there from per-tool declarations. `month` stays an integer 1–12 and also takes a string, which GBIF reads, so a bad month fails by value upstream. `elevation` and `depth` join the exact-match notice, since a single value matches only that figure (`elevation=2000` counts 784, as `2000,2000`). `geoDistance` is checked for its unit locally because GBIF documents two, `km` and `m`, and reads a unit-less distance as meters without saying so: `25km` and `25000` each count 256 and `25` counts 0. The check requires three numbers ending in a lowercase unit and leaves out-of-range coordinates and a zero distance to GBIF, whose 400 names them. Empty text controls follow the same omission rule (decision 16).

**31. Validate a union before requesting one ranking.** Validate each member of the list filters documented under `gbif_search_occurrences`. Preserve order and duplicates in `scope`. Keep verbatim filters scalar because a bad member can silently contribute nothing to a union. Convert a spelled numeric Backbone key or single month only when its trimmed text equals the number’s decimal spelling.

Reject taxon lists beyond 1,000 keys by default or 100 with clamping disabled. Truncating or splitting a list could change a ranking or double-count overlapping taxa. Use a single predicate POST when the encoded GET URL exceeds 3,700 characters and all filters have equivalents. `scientificName` stays on GET because name resolution and union semantics differ. For an explicit checklist, `CHECKLIST_KEY` equality selects the population, `checklistKey` on `TAXON_KEY` interprets the keys and `parameters.CHECKLIST_KEY` selects the facet taxonomy.

Send `q` as a GET parameter or top-level POST field, including when no structured predicate remains. Strip outer ASCII padding from `equals` and `in` values to match GET, preserving internal whitespace, case, punctuation and nonbreaking spaces. Keep GBIF’s ordering on each route. Equivalent filters can return the same population in a different order.

**32. `gbif_search_species` filters by taxonomic status over the seven values `/species/search` parses.** Listing the accepted species of a genus was a paging job: `genus` Quercus at rank `SPECIES` returns 3,132 names, 966 of them `ACCEPTED`, 1,986 synonyms, and 180 `DOUBTFUL`, and `gbif_get_species_children` lists direct children only and mixes statuses. `status` is a non-empty array of an uppercase enum, as `rank` is, sent as repeated parameters that GBIF ORs (`ACCEPTED` plus `DOUBTFUL` returns 1,146, the sum). The seven are `ACCEPTED`, `DOUBTFUL`, `SYNONYM`, `HETEROTYPIC_SYNONYM`, `HOMOTYPIC_SYNONYM`, `PROPARTE_SYNONYM`, and `MISAPPLIED`: `AMBIGUOUS_SYNONYM` and `PROVISIONALLY_ACCEPTED`, though listed by `/enumeration/basic/TaxonomicStatus`, draw a 400 on this route, so offering them would only move a failure from the schema to GBIF. `SYNONYM` matches only that exact status, not the heterotypic, homotypic, or pro parte forms, which the description says. The applied values are their own `status` enrichment key, so `taxonScope` keeps describing the higher-taxon scope alone, and the empty-result notice and every narrowing route name `status`.

**33. Preserve both usage and checklist identity.** Species search, detail, children, classification and the numeric species resource keep usage, rank, parent and accepted keys in their source checklist. Use the supplied `nubKey` for Backbone occurrence queries. Never infer a missing mapping. Only Catalogue rows expose their own nonblank `taxonID` as `checklistTaxonKey`, even for synonyms.

The three species lookup tools also accept that exact string instead of a numeric usage key. Query `/species` with the Catalogue `datasetKey` and `sourceId`. GBIF can fold case, so require a complete response with one exact dataset and `taxonID` match. No exact match gives `not_found`. An incomplete or ambiguous response fails instead of selecting the first row. The v1 list and v2 matcher can cover different releases. A valid v1 identifier can be absent from v2.

**34. `gbif_get_dataset` and the dataset resource return `deleted` and coverage bounding boxes as GBIF sends them.** GBIF keeps serving `/dataset/{key}` for a deleted dataset, with a `deleted` timestamp that a published dataset omits, so a deleted dataset read as live and its `recordCount: 0` as an empty dataset. `deleted` is returned verbatim on both surfaces, with a rendered line saying the dataset is no longer published or searchable and GBIF indexes none of its occurrences. Each geographic coverage carries its `boundingBox` unchanged beside an optional `description`, and an entry with either is kept, where a box with no description used to vanish. Nothing validates or reorders a declared box: a `minLongitude` above `maxLongitude` is a box crossing the antimeridian under EML's west and east bounds. `gbif_search_datasets` rows are unchanged, since `/dataset/search` returns no deleted dataset and rows carry no coverage, and the record-count lookup still runs for a deleted dataset, whose `/occurrence/count` of 0 is accurate.

**35. `gbif_get_occurrence` returns the fields that change how a record is read; search rows do not.** `informationWithheld` says why coordinates are coarser than observed (230 of 300 sampled *Lynx pardinus* records carry "Coordinate uncertainty increased to 28300m to protect threatened taxon"), `dataGeneralizations` is its Darwin Core counterpart for rounded coordinates, `references` is the link to the source record (the only URL on 227 of 228 sampled *Quercus* specimens), and `occurrenceRemarks`, `habitat`, `samplingProtocol`, `datasetName`, `organismQuantity` with `organismQuantityType`, `dateIdentified`, `isInCluster` (a filter on three tools, never returned before), and the rank keys round it out. Each is optional and omitted when GBIF sends none, and free text keeps its full length (the longest sampled `occurrenceRemarks`, 2,203 characters, adds about 2.2 KB to each surface). `dateIdentified` is carried as sent, and its description says GBIF pads a date-only value to `T00:00:00` and a year-only one to `-01-01T00:00:00`. Search rows stay as they are: where `informationWithheld` says the uncertainty was increased, the row's `coordinateUncertaintyInMeters` already equals the stated radius (236 of 236 sampled), so the field would add the reason for about 9% more on each surface of a 20-row page.

**36. The occurrence formatters escape publisher text in `content[]` as the dataset and species formatters do, and render a URL-valued field as a link.** Occurrence text comes from publishers verbatim, so Markdown or character-reference syntax in a locality, remark, collector, or event time would render as formatting and not as the text a publisher wrote. Every string GBIF passes through as the publisher wrote it is escaped in both occurrence formatters; `structuredContent` keeps each as sent. Values GBIF writes itself — the heading and classification names, the dates it interprets, and its country, rank, status, basis-of-record, sex, life-stage, and issue terms — are not publisher text and render as GBIF writes them. A field that is usually a URL — `occurrenceID`, `references`, each media `identifier`, each alternative identifier — renders as a link to itself when it is an absolute http(s) URL on one line, and any other value (a URN, a catalog string, a `javascript:` or relative path) as escaped text, since escaping the character references in a real URL (`&` as `&#38;`) breaks it for a reader. The framework's `markdownLink` builds the link, escaping the label and wrapping the destination.

**37. An unresolvable `scientificName` beside a taxon key empties the combined query, and the notice says so instead of blaming the key.** GBIF ORs the two, but a name it cannot resolve, whether shared across kingdoms or unknown, matches nothing and empties the whole query (`taxonKey` 2435261 counts 2,269 alone, 122,551 with "Lynx lynx" beside it, 0 with "Zzzz zzzz"; `checklistTaxonKey` 3WSJV behaves the same under the Catalogue of Life). Left alone, the zero reads as a taxon with no records in scope. The no-match notice therefore names `scientificName` as the cause when a key was supplied too, says the zero does not show that the key has no records, and offers two ways past: drop the name, or resolve it with `gbif_match_species` and add the returned key to the call's `taxonKey` (or `checklistTaxonKey`) array in place of the name, which keeps the union (`taxonKey` `[2435261, 2492483]` counts 2,834,266 where 2492483 alone counts 2,831,997); the three `scientificName` descriptions state the same. The notice does not claim the name was unresolvable, since a resolvable name beside a key that has no records in scope also counts zero.

**38. Related records are opt-in.** GBIF can return an empty relationship list even for a nonexistent key. Check the record first, then request the experimental links once under a short deadline. An empty list means no links. Temporary unavailability leaves the list absent and adds a notice. Malformed responses and cancellation fail the call. Preserve each related key and the reasons in order. A relationship suggests a candidate, while `isInCluster: false` removes every member and retains no representative. The nested link already carries specimen identifiers and collector data. Project those fields without issuing a request per candidate.

**39. Diagnose only confirmed key problems.** Zero occurrences can mean a valid empty scope. A missing count cannot establish that, since a count-only request returns no rows even when the total is positive. Reject missing or invalid totals, totals smaller than the page, and a zero that contradicts a positive facet bucket. Buckets can overlap, so their sum need not equal the total. Each displayed bucket needs a name and count. On a zero total, search, count and facets check the first ten distinct supplied keys in order, once each under a shared three-second deadline. A positive total skips checks even on an empty page. Report numeric species 404s and foreign usage keys with their checklist and any `nubKey`. For Catalogue strings require v2 `NONE` with no usage. Append findings to existing notices. Never substitute keys, infer absence from failed checks or treat silence as confirmation. Propagate caller cancellation.

**40. Separate text, taxon and publisher identity.** `q` finds mentions. `scientificName` resolves a taxon. `verbatimScientificName` selects an indexed publisher identification even if GBIF matched only a genus. Keep the interpreted name first in headings because `canonicalName` can describe a different identification. For a missing publisher name, limit the supplementary lookup to flagged detail records so paging never incurs a request per row.

---

## Known Limitations

- **Pagination hard caps, with no complete-retrieval path here.** Occurrence search stops at offset+limit 100,001, species search at 100,000, and dataset search at 125,000 (decision 8); facet pages start at offsets through 10,000 (decision 28). GBIF's search API supports no cursor or scroll, so records past those offsets are unreachable through this server; species and datasets are narrowed (species also walked with `gbif_get_species_children`, which has no ceiling), occurrences partitioned, and a facet ranking split by narrowing its scope. Covering a larger result set means partitioning it on `datasetKey` and paging each part, which is exhaustive but data-dependent in depth; retrieving it in one piece means GBIF's account-only download API or the AWS Open Data snapshot, both outside this server. See decision 3.
- **Full-text precision.** Occurrence `q` can match any term even inside quotes. No phrase, Boolean or wildcard behavior is guaranteed. Inspect the records or use a structured filter.
- **Taxon keys.** Occurrence queries accept Backbone keys or Catalogue strings under the matching `checklistKey`. Other checklists require a Backbone mapping or a fresh match. Species lookups also accept exact Catalogue strings, subject to release differences (decisions 24, 26 and 33).
- **Match quality.** Read `matchType` before confidence. A `HIGHERRANK` fallback can score highly. Exact alternatives are best-effort diagnostics for ties only (decision 18).
- **Occurrence record sparsity.** Many fields in Darwin Core are optional. Coordinates, collector name, collection code, and locality may be absent, especially in older or museum-digitized records. Output schemas reflect this — most fields are optional.
- **Rate limiting is load-based, not credential-tiered.** GBIF throttles search traffic according to its own server load and returns 429 when a caller exceeds it; no credential raises the ceiling. Requests carry an identifying `User-Agent` (overridable via `GBIF_USER_AGENT`) so GBIF can make contact about problem traffic.
- **WKT geometry coordinate order.** GBIF expects `longitude latitude` order in WKT (matching GeoJSON convention, not GML). This is noted in the `geometry` parameter description.

---

## API Reference

### Base URL

`https://api.gbif.org/v1`; checklist-scoped name matching uses `https://api.gbif.org/v2/species/match`.

### Key endpoints

| Resource | Endpoint | Notes |
|:---------|:---------|:------|
| Species match | `GET /species/match` | `name`, `strict`, `kingdom`, `rank`. Verbose tie diagnostics read `alternatives`. |
| Catalogue match | `GET /v2/species/match` | `checklistKey` with `scientificName`, `strict`, `kingdom`, `taxonRank`. Read `usage`, `acceptedUsage`, `classification`, `additionalStatus` and `diagnostics`, including verbose `diagnostics.alternatives`. Use `usageKey` for labels and zero-total checks. |
| Catalogue usage | `GET /species` | Exact check of `datasetKey` and `taxonID` after filtering by `datasetKey` and `sourceId` |
| Species assessment | `GET /species/{key}/iucnRedListCategory` | Current Backbone species only. HTTP 204 carries no assessment. |
| Related species data | `GET /species/{key}/{related}` | One page of `synonyms`, `vernacularNames` or `distributions` |
| GADM search | `GET /geocode/gadm/search` | `q`, `gadmLevel` from `level`, `gadmGid` from `within`, `limit`, `offset` |
| GADM area | `GET /geocode/gadm/{gid}` | `name`, `gadmLevel`, `higherRegions` for a GID at any level; a GID it does not hold answers HTTP 200 with an empty body, not a 404 |
| Species get | `GET /species/{key}` | any checklist's taxon usage key; sends `datasetKey` and `nubKey` (the backbone key, absent where the backbone has no mapping) |
| Species search | `GET /species/search` | `q`, `rank`, `status` (repeated and OR-ed; reads the seven values `ACCEPTED`, `DOUBTFUL`, `SYNONYM`, `HETEROTYPIC_SYNONYM`, `HOMOTYPIC_SYNONYM`, `PROPARTE_SYNONYM`, `MISAPPLIED` in any letter case, and answers any other with a 400), `higherTaxonKey`, `datasetKey`, `limit`, `offset`; a blank `q` returns the whole index while a whitespace-only one returns nothing. `higherTaxonKey` is the only higher-taxon scope — it takes a key, is read within one checklist, and OR-s repeated values. `kingdom`, `family`, `genus`, and the `*Key` variants of them are **not implemented** — each answers identically to an invented parameter name, at every value. `offset + limit` is served up to 100,000; past it, HTTP 500, and an offset of 100,000 or more draws 400 `Max offset of 100000 exceeded.` |
| Species children | `GET /species/{key}/children` | paginated; each child carries `datasetKey` and `nubKey` |
| Species parents | `GET /species/{key}/parents` | returns array root→leaf; each node carries `datasetKey` and `nubKey` |
| Occurrence search | `GET /occurrence/search` | `q`, Darwin Core filters and optional facet. See decisions 26, 29–31 and 40. |
| Long occurrence queries | `POST /occurrence/search/predicate` | One population, page or facet ranking with equivalent filters (decision 31) |
| Related occurrences | `GET /occurrence/{key}/experimental/related` | Candidate links, reasons and specimen fields with `includeRelated` |
| Verbatim occurrence | `GET /occurrence/{key}/verbatim` | Darwin Core `scientificName` for a flagged detail record missing its publisher name |
| Occurrence count | Occurrence search with `limit=0` | Both GET and predicate POST support counts. `/occurrence/count` supplies only the supplementary dataset count. |
| Occurrence get | `GET /occurrence/{key}` | full DwC record |
| Dataset search | `GET /dataset/search` | `q`, `doi`, `type`, `publishingCountry`, `publishingOrg`, `hostingOrg`, `limit`, `offset`. Organization filters intersect. |
| Dataset detail | `GET /dataset/{uuid}` | Metadata including any homepage, survey methods, publisher fields, coverage and deletion timestamp |
| Organization detail | `GET /organization/{key}` | Fill missing publisher title or country on dataset detail, or label publisher buckets |
| Publisher search | `GET /organization` | `q`, canonical alpha-2 `country`, `limit`, `offset` |

### Pagination pattern

Search pages carry `offset`, `limit`, `endOfRecords`, `count` and `results`. Children and related lists use `endOfRecords` without requiring a total. Use returned paging values. The applied `offset + limit` ceiling is 100,001 for occurrences, 100,000 for species search and 125,000 for dataset search (decision 8).

### Facet query pattern

Add `facet=FIELD_NAME` to occurrence search, set `limit=0` to skip record fetching. The tool exposes `facetLimit=N` (default 10, max 999 or 100 with label lookups) and sends `N+1` upstream for exact continuation, returning at most N values. `facetOffset` advances by the exposed page size. Buckets are bare values; naming a taxon, dataset, organization, or GADM area costs one `/species/{key}` (`/v2/species/match` under the Catalogue of Life), `/dataset/{key}`, `/organization/{key}`, or `/geocode/gadm/{gid}` read per bucket (`includeLabels`). The upstream API also accepts `facetMincount` and multiple `facet` parameters. GBIF limits the starting offset to 10,000 regardless of page size (decision 28).

### Name matching confidence

| Confidence | Interpretation |
|:-----------|:---------------|
| 90–100 | High confidence for `EXACT`/`FUZZY`; a `HIGHERRANK` fallback can also score here, so read `matchType` first |
| 80–89 | Good match — minor differences (author, formatting) |
| 60–79 | Fuzzy match — verify before use |
| <60 | Low confidence — likely a different species |

### Auth

None. GBIF issues no API key, and the read endpoints this server calls take no credentials. GBIF's HTTP Basic auth — a GBIF.org username and password, with no API-key alternative — applies only to occurrence downloads and registry writes, neither of which is in this surface. Search traffic is throttled by GBIF's server load and returns 429 when it exceeds the current ceiling.

### Error shapes

For occurrence search, count, and facets, HTTP 414 identifies an oversized URI. An unexplained HTML 400 can also occur with a detailed polygon or many repeated filters. The service keeps that cause uncertain and suggests shortening those inputs. A specific GBIF validation message retains the recovery for the rejected filter. A long GET that returns `503 VCL failed` yields `invalid_filter` with shortening guidance. Ordinary 503 responses keep the retry policy on both routes.

```json
// 404
{ "timestamp": "...", "status": 404, "error": "", "message": "Entity not found for uri: /species/999" }

// Name match returning no match
{ "confidence": 0, "matchType": "NONE", "synonym": false }
```

---

## Decisions Log

Entries record the choice at the time. The numbered decisions above describe current behavior.

| Date | Decision | Rationale |
|:-----|:---------|:----------|
| 2026-05-23 | `gbif_match_species` as mandatory first step — returns backbone `taxonKey` required by downstream tools | Backbone key is the stable cross-API identifier; synonym resolution happens here so occurrence tools don't need to duplicate it |
| 2026-05-23 | `gbif_occurrence_facets` as a standalone tool, not a mode on `gbif_search_occurrences` | Facet-only queries (limit=0) are semantically different from record fetches — naming them separately makes intent clearer and avoids teaching agents the `limit=0` idiom |
| 2026-05-23 | No occurrence download tool | The Download API authenticates with a GBIF.org username and password (no API-key mode), so a keyless multi-tenant server would have to share one account's credentials, quota, and notification inbox; the job/poll/ZIP shape has no synchronous MCP equivalent, and the archive can hold tens of millions of rows no agent context can read |
| 2026-08-06 | No complete-retrieval path past the pagination cap — ship accurate guidance instead | `/occurrence/search` exposes no cursor or scroll and ignores unrecognized parameters with a 200, so nothing continues past offset+limit 100,001. Caller-side partitioning on `datasetKey` is the only route through this surface and needs unbounded, data-dependent recursion, so it belongs in the guidance rather than in a tool |
| 2026-08-06 | `DATASET_KEY` named as the partition dimension, in the `facet` description | Every occurrence carries exactly one `datasetKey`, so its buckets sum to the scope's total, and it is the only gap-free dimension with the cardinality to reach pageable pieces (`basisOfRecord` and `publishingCountry` are gap-free but far too coarse for a first cut — 9 and 41 buckets against 550 on the measured scope). `YEAR`, `MONTH`, `STATE_PROVINCE`, and `SPECIES_KEY` silently drop records missing the field (883,550 of 60,290,950 in the measured case). A caller cannot infer the difference from the facet list, and a doc-only note never reaches a model reading `tools/list` |
| 2026-08-06 | `publishingCountry` and `stateProvince` added as filters on all three occurrence tools | `PUBLISHING_COUNTRY` and `STATE_PROVINCE` were offered as facet dimensions with no matching filter anywhere, so those buckets were a dead end — and the partition guidance steers callers toward faceting in the first place. Adding them to only one of the three tools would recreate the search/count/facets disagreement the presence/absence default was fixed to remove, so all three take both. `publishingCountry` also makes `PUBLISHING_COUNTRY` a usable second split axis, which decision 3 previously had to rule out |
| 2026-08-06 | `publishingCountry` constrained by a `^[A-Z]{2}$` pattern; `stateProvince` left unconstrained but announced on an empty result | GBIF answers an unparseable country code with a 400 but a lowercase or alpha-3 form (`us`, `USA`) with 200 and zero records — a silent wrong answer. The vocabulary is closed, so a JSON Schema `pattern` turns every silent case into a local validation error a model can read from `tools/list`. `stateProvince` has no vocabulary to constrain against (`England`, `England - Greater London`, and `Greater London` are three distinct verbatim values), so the guard has to be a runtime notice instead: an empty result under a `stateProvince` filter says the match is verbatim and case-sensitive and points at the `STATE_PROVINCE` facet, which is what separates a misspelling from a genuinely empty region. The pre-existing `country` filter has the same silent-zero behavior and is deliberately left alone here — tightening an already-published parameter is its own change, tracked separately |
| 2026-08-06 | `^[A-Z]{2}$` extended to `country` on the three occurrence tools and to `publishingCountry` on `gbif_search_datasets`; `gbif_search_publishers` left unpatterned | The routes disagree. `/occurrence/search` parses the code then matches the verbatim string, so `gb`, `Us`, `USA`, and `gb ` all answer 200 with zero records where `GB` answers 60,290,950; `/dataset/search` does the same one layer up, where `gb`, `GBR`, and `USA` answer 0 against `GB`'s 2,416 — the last silent-zero filters left in the server, and worth the contract change that constraining a published parameter costs. `/organization` resolves the parsed country instead: `gb`, `gbr`, and `GBR` each return the same 223 organizations as `GB`, so the same pattern there would reject values that answer correctly. A shape check rather than the closed 253-code vocabulary (`/enumeration/basic/Country`) — enumerating it costs ~1KB of `tools/list` tokens per field, goes stale when GBIF adds a code, and the values it would additionally catch (`XX`, `QQ`) are the ones GBIF already rejects by name with a 400 the service tags `invalid_filter`, which reads better than a bare schema rejection. Rejecting rather than upper-casing follows `datasetKey`: no case fix rescues `USA` or `Britain`, and normalizing hides a caller-side defect. The empty string now fails too, instead of being dropped into an unfiltered query |
| 2026-08-06 | `publishingOrg` added to `gbif_search_datasets` alongside `hostingOrg`, and every chaining surface repointed at it | `hostingOrg` matches the organization running the installation a dataset is served from, which for most organizations is somebody else's, so the documented publishers → datasets chain returned zero: of the first 25 GB organizations the registry lists, all 25 host nothing while 13 publish one or two reachable only through `publishingOrg`. Both filters stay — "what does this installation serve" is a real question, and 984 datasets answer it for the National Biodiversity Network — so the pair gets the `country` / `publishingCountry` treatment: each description names the other as the different question and carries a measured figure. GBIF intersects the two when both are sent (984 ∩ 1 = 0), which is a trap for anyone reaching for "everything about this organization," so both descriptions and the empty-result notice say so. Both are validated in the handler against the lowercase 8-4-4-4-12 form whenever present, which covers the two silent classes on top of the malformed one GBIF answers with a 400: `/dataset/search?publishingOrg=` returns all 123,527 indexed datasets, and these two parameters alone are matched case-sensitively, so an upper-cased key returns 0 (984 → 0 on `hostingOrg`) where the lowercase one matches. `datasetKey` resolves either case upstream, so the shared `isGbifUuid` check is unchanged. A handler guard over a Zod `pattern` because a schema rejection arrives as `-32602` with empty `structuredContent`, out of reach of the contract's recovery hint; the descriptions carry the lowercase form instead |
| 2026-08-06 | Every optional filter guards on presence instead of on a non-blank value, so a blank or whitespace-only one fails as `invalid_filter` | Guard and forward both tested `?.trim()`, so a blank value cleared both and the tool answered the whole unfiltered scope while the caller believed it was scoped. On a `taxonKey=212` + `country=GB` + `occurrenceStatus=PRESENT` scope of 60,290,950 records, blank `stateProvince`, `year`, `geometry`, `decimalLatitude`, and `coordinateUncertaintyInMeters` each return all 60,290,950 against 47,672,439 for `England`, 4,179,801 for `2020`, 1,460,291 for a WKT box, 23,162,542 for `50,52`, and 5,898,755 for `0,1000`; `gbif_count_occurrences` on `taxonKey=212` returns the same 2,351,689,943 with `datasetKey: ""` as without it (a real key returns 1,775,781,186); `gbif_search_publishers` with `country: ""` returns all 3,561 organizations against 223 for `GB`; and `/species/match` drops a blank `kingdom`, resolving `Parus major` to 9705453 where `Plantae` resolves to 9711704. Whitespace behaves as blank throughout. The rule holds where the upstream answer is not the unfiltered scope either — `/dataset/search?q=` returns all 123,527 datasets while `?q=%20%20` returns none, and one space between the whole index and an empty page is not a boundary a caller can plan around. Each guard names the offending field via a shared `firstBlankFilter` helper and each handler throws its own `invalid_filter` so the tool's recovery hint rides along; `isGbifUuid` is unchanged and still untrimmed, so it covers blank, whitespace-only, and malformed keys at once, and letter case stays unchecked because those routes resolve a key either way. One carve-out, upstream behavior: `country` on `gbif_search_publishers` guards the empty string alone, since whitespace already draws a 400 naming the value. `kingdom`, `family`, and `genus` on `gbif_search_species` were a second one while they were inert, and joined the rule when decision 17 made them scope |
| 2026-08-06 | `kingdom`, `family`, and `genus` on `gbif_search_species` resolved to a backbone key and forwarded as `higherTaxonKey`, rather than removed | `/species/search` implements none of the three, and ignores an unrecognized name instead of rejecting it: `family=Paridae`, `genus=Quercus`, `kingdom=Plantae`, no parameters at all, and an invented `bogusParam=zzz` each return the same 46,623,754 names, against 558,589 for the implemented `rank=FAMILY`; on a `q=Aves` base all three leave 4,972 unchanged. GBIF's OpenAPI description of the operation omits them and lists `higherTaxonKey`, which does scope — `higherTaxonKey=9327` returns 641. Removing the three would turn the call that was already getting a wrong answer into a `-32602` schema rejection with empty `structuredContent`, out of reach of any recovery hint; resolving them answers it, reusing the `matchSpecies` call `gbif_match_species` already makes. Only the narrowest is sent, because repeated `higherTaxonKey` values are OR-ed (keys 1 and 6 together return 6,534,100, their exact sum) so a broader one beside a narrower would widen the search. The kingdom rides along as GBIF's own disambiguator instead ("Prunella" resolves to nothing alone, 2495070 under Animalia, 2926553 under Plantae) and rejects a contradiction upstream; the family/genus pair is checked locally against the genus match's `familyKey`, since `/species/match` ignores a `family` hint. The rank key is forwarded rather than `usageKey` — that is what resolves a synonym, `Compositae` carrying `familyKey` 3065 where `higherTaxonKey=6070956` returns 0 and 3065 returns 201,100 — and the returned rank is verified, because `rank` is a scoring hint upstream (`Aves` asked for as a FAMILY answers as a CLASS). Matched strictly: fuzzy shifts a scope onto a taxon nobody named (`Quercus` under Animalia matches the leafhopper genus *Quernus*). `unresolved_taxon_scope` and `conflicting_taxon_scope` are declared separately from `invalid_filter` because their recoveries differ, and a backbone key paired with another checklist's `datasetKey` matches nothing by construction, which the empty-result notice states |
| 2026-08-06 | Every partition surface states that the facet call must repeat the query's filters | Search, count, and facets accept the same biological filters, but a facet call that drops one (`month`, say, or `hasCoordinate`, which count also takes as `isGeoreferenced`) returns buckets that partition a wider scope than the caller asked about. Left unsaid, "the buckets sum to this total" is wrong exactly when the caller most needs to trust the arithmetic |
| 2026-05-23 | Normalized occurrence output (drop nested `classifications` object) | GBIF includes both CoL and legacy backbone entries per occurrence, creating deep nesting. Top-level Darwin Core fields cover the agent use cases, including the license, publisher, accepted-taxon, and specimen fields decision 27 adds; GADM levels, identifiers, and media titles and formats are on `gbif_get_occurrence` |
| 2026-05-23 | Deferred a separate `gbif_get_species_synonyms` tool | Most lookups needed synonym status only. Decision 6 covers enumeration on the existing usage tool. |
| 2026-05-23 | Two data resources only (species + dataset) | These are the only stable reference objects with real utility as injectable context; occurrence records are too numerous and publishers too rarely needed |
| 2026-05-23 | Pagination cap surfaced as an over-cap `notice` and a `pagination_cap_exceeded` error | GBIF silently returns no more data past the cap; the notice on an over-cap total and the error on an over-cap request prevent silent truncation in agent workflows |
| 2026-05-23 | Both WKT geometry and lat/lon ranges exposed as occurrence search params | WKT supports complex polygons (watersheds, protected area boundaries); lat/lon ranges are simpler for rectangular queries — both have clear agent use cases |
| 2026-08-06 | `gbif_match_species` / `gbif_bulk_match_species` return the **accepted** key as `taxonKey`, with the matched synonym key as `matchedTaxonKey` | The tool exists to hand the occurrence tools a key they can filter on; a synonym key returns only the records filed under that name (106 vs 18,961 for *Felis leo*) with nothing marking the gap. Surfacing the accepted key as a second field would have left the documented chain — "pass `taxonKey` to the occurrence tools" — still wrong by default |
| 2026-08-06 | No secondary lookup to resolve the accepted taxon's *name*; `acceptedName` is read from the match response itself | `/species/match` reports the accepted taxon as a bare `acceptedUsageKey`, so a lookup costs one extra request per match — 50 for a full bulk batch. The response's classification fields are the accepted taxon's, so the rank field whose key equals `acceptedUsageKey` names it at no request, and the Catalogue of Life answer carries `acceptedUsage.canonicalName`. It is absent when the accepted taxon is infraspecific and no rank field holds its key, where `gbif_get_species` with `taxonKey` names it |
| 2026-08-06 | `invalid_filter` on the match tools reaches only a locally rejected blank `kingdom`, on `gbif_match_species` and on any `gbif_bulk_match_species` entry | `/species/match` answers HTTP 200 for every schema-valid input, so no upstream 400 maps to the reason. Both tools declare it for the one input the handler rejects itself, a blank `kingdom`; the bulk tool checks every entry's before the first request and still reports a per-name lookup failure as an `ERROR` row |
| 2026-10-31 | `HIGHERRANK` matches are disclosed in a `notice` (`note` on bulk rows), never rejected; `kingdom` on `gbif_bulk_match_species` is per entry (`{ name, kingdom }`), never batch-wide | GBIF applies the label both to a misspelled species falling back to its genus or kingdom (a nonsense *Panthera* species came back as Animalia at confidence 92) and to a bare genus name matched at its own genus, so rejecting it would fail legitimate matches. The notice names the taxon and rank GBIF matched, what `taxonKey` covers (its accepted taxon when that taxon is a synonym), and the `strict: true` lever. A batch-wide `kingdom` re-targets names that exist in several kingdoms (*Parus major* under Plantae resolves to *Pyrus major*), so a kingdom applies to the one entry that carries it, which resolves a homonym such as *Oenanthe* without moving the rest |
| 2026-10-31 | Numeric inputs are integers at the schema; `taxonKey` is non-negative; `gbif_get_occurrence` drops `invalid_filter` | GBIF replaces a fractional value quietly (a default page size, a zero-match scope), which answers a question the caller did not ask. A fraction now fails as `-32602 invalid_arguments`; over-cap integers still clamp. Key 0 is a real taxon (*incertae sedis*), so `taxonKey` allows it. Every positive safe-integer occurrence key answers 200 or 404, leaving `invalid_filter` unreachable there |
| 2026-10-31 | `gadmGid` checks the GID alphabet rather than a grammar; no aggregate `GADM_GID` facet; `mediaType` is a closed four-value enum | Real GIDs are irregular (`Z01`, `CHN.HKG`, `GHA7_2`), so the check is `[A-Z0-9._]`. `GADM_GID` ranks every level in one list, so a level-0 bucket and its own level-1 buckets double-count; the four per-level facets are offered instead. An enum turns a misspelled media type into a schema error rather than a zero |
| 2026-10-31 | Initially kept publisher names on search rows and only the publisher key on detail | Avoided a second lookup for every record. Decision 21 covers conditional enrichment. |
| 2026-10-31 | `includeLabels` on `gbif_occurrence_facets` names taxon- and dataset-key buckets: opt-in, page-only, bounded, best-effort | A `SPECIES_KEY` or `DATASET_KEY` page is up to 100 bare keys and 100 follow-up calls. The 2026-08-06 "no secondary lookup" entry stands for the match tools, where the lookup would run on every call by default; here the caller opts in, lookups cover only the exposed page, and each is bounded (one attempt, 8 in flight server-wide, one 10 s deadline per page, since the facet request's own retries can take about 49 s of a client's 60 s). A failed or late lookup is disclosed in `notice`, not raised; the default stays one request |
| 2026-10-31 | A published skill, `gbif-biodiversity-guide`, carries the cross-tool gates; `instructions` keeps the identifier and filter contract | Region-filter populations, records versus organisms, effort-driven trends, the absence stop rule, and name-list reconciliation span several tools, so no single description can own them. A client connecting directly may never load the skill, so what it needs to avoid a wrong answer stays in `instructions` and the schemas |
| 2026-11-12 | `gbif_search_species` and `gbif_search_datasets` check `offset + limit` against 100,000 and 125,000 before the request and fail as `pagination_cap_exceeded`; a notice rides every page whose `totalCount` exceeds the ceiling | Past each ceiling GBIF answers an error no retry changes (500, or 400 `Max offset of 100000 exceeded.` on species), the same shape that decision 8 closed for occurrences. The check runs on the applied (clamped) limit so a page that fits is still sent. The notice goes on the first page, where the choice between paging and narrowing is made, and names the routes: `type` partitions datasets with no gap or overlap (four values, one per dataset), species narrow by name scope or walk `gbif_get_species_children`, which has no ceiling. `endOfRecords` stays GBIF's value, since the records exist |
| 2026-11-12 | The Catalogue of Life eXtended Release is matched through an opt-in `checklistKey` on the match tools, with string keys in `checklistTaxonKey` and `checklistMatchedTaxonKey` | The Backbone is the API default and no longer updated, so a recently described or revised name falls back to a higher taxon there; the Catalogue of Life can match it exactly. Opt-in because every numeric key field and every tool taking a `taxonKey` is Backbone-only, and a Catalogue of Life key is a case-sensitive string (a digit-only one names an unrelated Backbone taxon), so it travels only in new fields and never reaches a numeric slot. The `/v2` route is derived from `GBIF_BASE_URL` by replacing its trailing `/v1`, and a base URL without it fails with a `ConfigurationError` rather than guess. The occurrence tools take such a key as `checklistTaxonKey` with the same `checklistKey` (2026-11-12 entry below) |
| 2026-11-12 | `typeStatus` and `establishmentMeans` are canonicalized in the handler against a bundled vocabulary; `license` is a `z.enum` | GBIF matches the two exactly and case-sensitively and answers any other string with 200 and zero records. A `z.enum` would reject with `-32602` and no recovery hint and demand the exact spelling; a live vocabulary fetch would add a second upstream request to every filtered call. The handler forgives case and whitespace, sends the concept's own spelling, and fails an unknown value as `invalid_filter` listing the concepts. `license` has three codes every record carries and nothing to forgive, so an enum fits |
| 2026-11-12 | A comma-less `decimalLatitude`, `decimalLongitude`, or `coordinateUncertaintyInMeters` is forwarded unchanged and draws a notice on every result; a bare `*` fails as `invalid_filter` | GBIF reads those fields as a range only when the value holds a comma, and anything else as one exact value (`"38"` matches 0 records where `"38,39"` matches 504 on one scope), which reads as "near" or "within" and is neither. An exact match is a filter a caller can mean, so it is announced rather than refused. A bare `*` draws an empty-bodied HTTP 404 upstream, which would reach the caller as a not-found with no reason, so it is refused locally; `*` stays valid as one open end of an uncertainty range (`"*,1000"`) |
| 2026-11-12 | The occurrence tools scope by a Catalogue of Life key through `checklistKey` and a separate string `checklistTaxonKey`; `taxonKey` stays Backbone-only | `/occurrence/search` counts the same population for `3WSJV` under the Catalogue of Life and Backbone `taxonKey` 2435261 (2,657 records each). `checklistTaxonKey` is sent as `taxonKey` beside `checklistKey`, never under its own name, which GBIF ignores and answers with the whole 3,876,944,011-record index. `taxonKey` under the Catalogue of Life, `checklistTaxonKey` without it, and a key outside uppercase letters and digits fail as `invalid_filter` before any request, since a mismatched or invented key answers 200 with zero records. Facet buckets under the Catalogue of Life are its keys (`8288` is the genus *Tringa*, but `/v1/species/8288` is a family), so `includeLabels` picks its lookup from `checklistKey`, never from key shape |
| 2026-11-12 | `gbif_get_occurrence` and every search row return `license`, `rightsHolder`, `publishingOrganizationKey`, `acceptedTaxonKey`, `acceptedScientificName`, `recordNumber`, `elevation`, `depth`, `typeStatus`, and `establishmentMeans`; search rows carry media only with `includeMedia` | Only media carried a license, and a synonym record showed only the synonym. Each field is optional and omitted when GBIF has none; `license` stays the Creative Commons URL GBIF stores while the filter takes the code, `publishingOrganizationKey` matches the dataset tools' name for the key, and `acceptedScientificName` keeps authorship against the match tools' canonical `acceptedName`. Media is opt-in because each item adds to both response surfaces (about 16 KB to `structuredContent` and 13 KB to `content[]` on a 20-row page of 78 items) and `mediaType` picks records, so a row returns every item of its record when on |
| 2026-11-12 | The `occurrenceStatus` filter on the three occurrence tools also takes `DETECTED` and `NOT_DETECTED`, and the default stays `PRESENT` | GBIF serves `DETECTED` and `NOT_DETECTED` on records, rows, and `OCCURRENCE_STATUS` buckets, and accepts them as filter terms selecting the same records as `PRESENT` and `ABSENT`. A value read off a record or bucket passes back unchanged, sent and echoed as given, instead of needing a translation the caller would have to know |
| 2026-11-12 | `includeLabels` extends to `PUBLISHING_ORG` (organization title) and `GADM_LEVEL_0_GID` through `GADM_LEVEL_3_GID` (area name), and taxon buckets are looked up in the taxonomy `checklistKey` selects | Same bounds as the 2026-10-31 entry. A GADM bucket is labeled with the `name` from `/geocode/gadm/{gid}`, whose empty 200 body for a GID it does not hold leaves the bucket unlabeled rather than failing the call. A taxon bucket under the Catalogue of Life is read from `/v2/species/match` by `usageKey`, chosen by `checklistKey` and never by key shape, since a digit-only Catalogue of Life key names an unrelated Backbone taxon |
| 2026-11-19 | A facet window past 1,200,000 fails as `pagination_cap_exceeded` before any request; an empty-body 404 past 500,001 is classified as the same error after it | GBIF refuses a window whose deepest position, lookahead bucket included, passes 1,200,000 on every scope, so the check costs nothing and spends no request. The 500,001 edge applies only to a scope ranking more buckets than that: a shorter scope answers a deeper page with an accurate empty 200 (`taxonKey=2435261`, `facetOffset=600000`), so refusing before the request would block working pages. An empty-body 404 on a window past the edge is the cap, and on a window inside it stays unclassified. The page whose lookahead bucket is the 500,001st says no later page exists instead of naming a failing `facetOffset`, and a page whose next page at the same `facetLimit` would reach past it names the `facetLimit` that lands exactly on position 500,001 |
| 2026-11-19 | A bare `*` fails as `invalid_filter` on `year`, `month`, `eventDate`, `elevation`, and `depth`, beside the three coordinate fields; `*` still opens one end | GBIF answers a bare `*` on all but `eventDate` with an empty-body 404 that reaches the caller as a not-found with no reason, and `eventDate` with a 400 naming it. `*,1990` and `2020,*` work (46 and 466 *Lynx pardinus* records), and `*,*` keeps only records carrying the field. The refusal names the open-ended form the field takes. A `*` end with whitespace between it and the comma (`* ,1990`) on `coordinateUncertaintyInMeters`, `year`, `month`, `elevation`, or `depth` draws the same 404 and the same refusal, with the corrected form in the message |
| 2026-11-19 | `eventDate`, `geoDistance`, `elevation`, `depth`, and a `month` range join the shared occurrence filters; `geoDistance` requires a lowercase `km` or `m` unit | A day-precision window, a season, a radius, and an elevation or depth band had no filter, and a ranked facet cannot be summed across per-month calls. GBIF documents `km` and `m` and reads a unit-less distance as meters without saying so (`25km` and `25000` count 256, `25` counts 0), so the unit is checked locally. `elevation` and `depth` draw the exact-match notice; a single `month`, `year`, or `eventDate` is a whole period and does not |
| 2026-11-19 | `country`, `basisOfRecord`, `taxonKey`, and `checklistTaxonKey` take one value or a non-empty array, sent as repeated parameters in the order given; taxon-key arrays stop at 100 | GBIF ORs a repeated parameter, which turns a multi-country region into one call and one facet ranking. Each member passes the single value's check, since GBIF adds nothing for a bad member instead of erroring, and an empty array is refused because it sends nothing. GBIF refuses a URL near 3,800 characters, which 100 taxon keys stay under alone. Other filters stay scalar because a misspelled verbatim member adds zero to a non-empty union unseen |
| 2026-11-19 | A `taxonKey` or `month` sent as text that spells one number is read as that number | The framework's repair of a spelled number stops at a union that also takes an array or a string, which both fields are, so a client sending the key or month as text would be refused where the number is answered. The fields apply the framework's rule themselves: only a string whose trimmed form is the number's own decimal spelling converts |
| 2026-11-19 | `gbif_search_species` takes `status`, an array over the seven `TaxonomicStatus` values `/species/search` parses | Listing a genus's accepted species meant paging every row and filtering by hand (966 accepted of 3,132 names under *Quercus* at rank `SPECIES`). `AMBIGUOUS_SYNONYM` and `PROVISIONALLY_ACCEPTED` are listed by GBIF's enumeration but answer 400 on this route. `SYNONYM` matches that exact status only. The applied values return as `status`, apart from `taxonScope` |
| 2026-11-19 | The species detail tools and resource return `datasetKey` and `nubKey`, and describe `key` and the rank, parent, and accepted keys as checklist usage keys | A usage key from `gbif_search_species` was described as a backbone key and, passed on as `taxonKey`, counted zero. GBIF sends both fields on all three routes, so they are returned as sent, with `nubKey` absent where the backbone has no mapping and never inferred from `key` |
| 2026-11-19 | `gbif_get_dataset` and `gbif://dataset/{datasetKey}` return `deleted` and `geographicCoverages[].boundingBox` as sent | A deleted dataset read as live, with `recordCount: 0` as an empty dataset, and a coverage holding only a box vanished. Values are neither validated nor reordered, so a `minLongitude` above `maxLongitude` stays as the antimeridian-crossing box it is |
| 2026-11-19 | `gbif_get_occurrence` returns `informationWithheld`, `dataGeneralizations`, `references`, `occurrenceRemarks`, `habitat`, `samplingProtocol`, `datasetName`, `organismQuantity` and its type, `dateIdentified`, `isInCluster`, and every rank key; search rows do not | These change how a record is read: why coordinates are coarse, where the source record lives, what survey produced it. On a search row the coarsened `coordinateUncertaintyInMeters` already shows the effect, and the reason would add about 9% to each surface of a 20-row page |
| 2026-11-19 | Occurrence formatters escape publisher text in `content[]`, and an http(s) URL-valued field renders as a link | Markdown or character-reference syntax in publisher text rendered as formatting; the dataset and species formatters already escaped. A URL's own `&` and `_` would break if escaped, so a URL renders as a link and any other value as escaped text |
| 2026-11-19 | `iucnRedListCategory` accepts `NE` | `NE` is the second-largest bucket of the unscoped facet (1,312,931,788 `PRESENT` records), so excluding it made a bucket from `gbif_occurrence_facets` fail to pass back unchanged |
| 2026-12-10 | Resolve GBIF country identifiers before occurrence and dataset searches (decision 14). | The same country can match under different spellings on different endpoints. Sending its alpha-2 code avoids silent zero counts. A notice records the conversion. |
| 2026-12-10 | Apply the facet limit to the starting offset (decision 28). | GBIF rejects starting offsets above 10,000 even when the scope has fewer buckets. A page starting at 10,000 can still be full. |
| 2026-11-19 | `checklistKey`, either value, limits the occurrence scope to records GBIF has classified in that checklist, and the description says so | An omitted key keeps records neither taxonomy matched (`country=IS`: 2,707,757 omitted, 2,685,509 Backbone, 2,686,609 Catalogue of Life). The handler forwards the value as sent |
| 2026-11-19 | An unresolvable `scientificName` beside a taxon key is named in the no-match notice as the reason the whole query is empty | GBIF unions the two but empties the query for a name it cannot resolve (2,269 for the key alone, 122,551 with "Lynx lynx", 0 with "Zzzz zzzz"), so the zero says nothing about the key's records. The notice offers two ways out: drop the name, or resolve it with `gbif_match_species` and add the returned key to the `taxonKey` (or `checklistTaxonKey`) array in place of the name, which keeps the union (`[2435261, 2492483]` counts 2,834,266 where 2492483 alone counts 2,831,997) |
| 2026-11-19 | Scope names on `gbif_search_species` are described as matched by exact spelling in any letter case, and the publisher `country` recovery describes what `/organization` parses | Strict `/species/match` ignores case (`pARidae` resolves to 9327), and `/organization` resolves a code in any case or GBIF's enum name for the country but not `Britain`. The descriptions had stated stricter rules than GBIF applies. A misspelling still fails |
| 2026-12-15 | Empty optional text fields are omitted. Required names and array members reject blanks | Form clients submit untouched controls as empty strings. Keep whitespace validation and preserve unprocessed input (decision 16) |
| 2026-12-15 | Increase bare facet pages and taxon lists, accept vocabulary unions, and use one equivalent predicate for long queries | Keep exact lookahead and avoid double-counting overlapping groups (decisions 22, 28 and 31) |
| 2026-12-15 | Preserve historical usage and dataset provenance, kingdom mismatches, selected checklist interpretations, media pages and optional related keys | A historical mapping, a candidate relationship and a record’s own identification answer different questions (decisions 4, 18, 26, 27 and 38) |
| 2026-12-31 | Share country normalization and accept empty optional enums and unambiguous aliases | Form clients can omit unused filters consistently while conflicts and invalid members still fail (decisions 14 and 16). |
| 2026-12-31 | Expose exact tied candidates, check ancestry through kingdom and resolve Catalogue usage strings | A kingdom alone cannot resolve rank ties, and a numeric usage can name a different taxon from a string identifier (decisions 18 and 33). |
| 2026-12-31 | Read species assessments and opt into one related list per usage | Occurrence categories and a single common name cannot answer species-level status, synonym and distribution questions (decisions 6 and 11). |
| 2026-12-31 | Resolve administrative names independently of occurrence facets | Places without records still need identifiers, and namesakes require parent context (decision 20). |
| 2026-12-31 | Support full text, indexed publisher names, continent, event start day, life stage and sex across occurrence queries | Preserve one population across routes, including padded predicate values. Distinguish confirmed key problems from empty scopes (decisions 31, 39 and 40). |
| 2026-12-31 | Preserve linked specimen details and distinguish displayed and indexed names | A link’s identification can differ from the interpreted detail record (decisions 38 and 40). |
| 2026-12-31 | Resolve dataset DOIs, fill missing publisher fields and expose survey methods on request | Metadata text cannot identify indexed records for a taxon. Dataset facets answer that question, and survey protocols inform interpretation of absences (decision 21). |
