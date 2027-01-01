/**
 * @fileoverview Search or browse the GBIF backbone taxonomy. The kingdom, family,
 * and genus filters are names over an endpoint that scopes by key alone, so each is
 * resolved through `/species/match` and the narrowest is forwarded as
 * `higherTaxonKey`.
 * @module mcp-server/tools/definitions/gbif-search-species
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { searchCount } from '@/services/gbif/search-count.js';
import {
  BACKBONE_CHECKLIST_KEY,
  type RawSpeciesMatch,
  type RawSpeciesSearchRecord,
  TAXONOMIC_STATUS_VALUES,
} from '@/services/gbif/types.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import { catalogueKey, catalogueKeyField } from '../species-key.js';
import {
  blankTextFilterViolation,
  escapeMarkdownText,
  isGbifUuid,
  kingdomMismatch,
  omitEmptyFilters,
} from '../utils.js';

/**
 * Largest `offset + limit` GBIF's `/species/search` serves, whatever the query,
 * scope, or checklist. A larger sum answers HTTP 500, and an offset of 100,000 or
 * more answers 400 `Max offset of 100000 exceeded.`; a retry changes neither, so
 * the sum is checked before any request, the scope lookups included.
 */
const SPECIES_SEARCH_CEILING = 100_000;

/** The three name filters, ordered broadest first, with the rank each one names. */
const SCOPE_RANKS = {
  kingdom: 'KINGDOM',
  family: 'FAMILY',
  genus: 'GENUS',
} as const;

type ScopeField = keyof typeof SCOPE_RANKS;

/** GBIF can include fuzzy, wrong-rank, and wrong-kingdom alternatives even on a strict match. */
function scopeAlternatives(
  alternatives: NonNullable<RawSpeciesMatch['alternatives']>,
  { name, rank, kingdom }: { name: string; rank: string; kingdom?: string },
  familyKey: number | undefined,
): string {
  const canonicalName = name.trim().toLowerCase();
  const kingdomName = kingdom?.trim().toLowerCase();
  const matching = [];
  const outside = [];
  for (const candidate of alternatives) {
    if (
      candidate.matchType !== 'EXACT' ||
      candidate.rank !== rank ||
      (!candidate.scientificName?.trim() && candidate.usageKey === undefined) ||
      candidate.canonicalName?.toLowerCase() !== canonicalName ||
      (familyKey !== undefined && candidate.familyKey !== familyKey)
    )
      continue;
    const actual = candidate.kingdom?.trim().toLowerCase();
    if (!kingdomName || actual === kingdomName) matching.push(candidate);
    else if (actual) outside.push(candidate);
  }
  const heading = matching.length
    ? 'Exact candidates'
    : 'Exact candidates outside the requested kingdom';
  const candidates = (matching.length ? matching : outside).map(
    (candidate) =>
      `- ${candidate.scientificName?.trim() ? candidate.scientificName : 'Unknown scientific name; look up the usage key with gbif_get_species'} (kingdom: ${candidate.kingdom || 'unknown'}, status: ${candidate.status || 'unknown'}, backbone usage key: ${candidate.usageKey ?? 'unknown'})`,
  );
  return candidates.length > 0 ? `\n\n${heading}:\n${candidates.join('\n')}` : '';
}

/**
 * Backbone key `/species/match` carries for the rank `field` names, or `undefined`
 * when the match did not reach that rank.
 *
 * The rank key rather than `usageKey`, because the two differ on a synonym and only
 * the rank key scopes anything: `Compositae` matches `usageKey` 6070956 with
 * `familyKey` 3065, and `higherTaxonKey=6070956` returns 0 names where
 * `higherTaxonKey=3065` returns 201,100. Reading the rank key is what makes an
 * alternative family name resolve to the taxon it is a synonym of.
 */
function rankKeyOf(field: ScopeField, match: RawSpeciesMatch): number | undefined {
  if (field === 'kingdom') return match.kingdomKey;
  if (field === 'family') return match.familyKey;
  return match.genusKey;
}

/**
 * Name `/species/match` carries for the rank `field` names — the taxon the rank key
 * denotes, which is what the enrichment has to report.
 *
 * `scientificName` is the name that *matched*, not the taxon the key points at, and
 * on a synonym the two are different taxa: `Compositae` matches `scientificName`
 * "Compositae" while `familyKey` 3065 is Asteraceae. Reporting the matched name
 * there would echo the caller's own input back and hide the one resolution a caller
 * most needs to see.
 */
function rankNameOf(field: ScopeField, match: RawSpeciesMatch): string | undefined {
  if (field === 'kingdom') return match.kingdom;
  if (field === 'family') return match.family;
  return match.genus;
}

/**
 * Common name for one `/species/search` row.
 *
 * The endpoint leaves the singular `vernacularName` unset and puts a row's common
 * names in `vernacularNames[]`, every language mixed together, each tagged with an
 * ISO 639-2 `language` or with none. A singular name GBIF does send is kept as is.
 * Otherwise the English entries decide: the first one containing `q`, so a
 * vernacular search shows the name it matched on ("great tit" picks "Southern Great
 * Tit" over the row's first English name, "Cinereous Tit"), else the first one. An
 * entry with no language is not taken for English.
 *
 * The `q` match is skipped when `q` is part of the row's own scientific name, since
 * then the query was not a common name and the only English entry that contains it
 * is likely a scientific name GBIF tagged `eng`: on Lynx pardinus (2435261), 22
 * English entries open with "Iberian lynx", and the 17th, "Lynx pardinus pardinus",
 * is the one that contains "Lynx pardinus".
 */
function commonNameOf(row: RawSpeciesSearchRecord, q: string | undefined): string | undefined {
  if (row.vernacularName) return row.vernacularName;
  const english = (row.vernacularNames ?? []).flatMap((entry) =>
    entry.language === 'eng' && entry.vernacularName ? [entry.vernacularName] : [],
  );
  const term = q?.trim().toLowerCase();
  const contains = (name: string | undefined) =>
    term !== undefined && name?.toLowerCase().includes(term) === true;
  if (contains(row.canonicalName) || contains(row.scientificName)) return english[0];
  return english.find(contains) ?? english[0];
}

/** Empty-result and pagination-overshoot guidance. */
function buildNotice(args: {
  totalCount: number;
  taxaCount: number;
  offset: number;
  scopedBy: ScopeField | undefined;
  datasetKey: string | undefined;
}): string | undefined {
  const { totalCount, taxaCount, offset, scopedBy, datasetKey } = args;
  if (totalCount === 0) {
    /**
     * A higher-taxon key is read inside one checklist rather than across all of
     * them, and the key this tool resolves is a GBIF backbone key — so pairing a
     * taxon scope with another checklist's datasetKey matches nothing by
     * construction, not because the checklist holds no such taxa. Measured:
     * `higherTaxonKey=9327` (Paridae) returns 641 names on the backbone and 0
     * against the 455-name "Checklist of alien birds of Belgium".
     */
    if (scopedBy && datasetKey && datasetKey.toLowerCase() !== BACKBONE_CHECKLIST_KEY) {
      return `No taxa matched. ${scopedBy} resolved to a GBIF backbone key, and GBIF applies a higher-taxon key only within the checklist that key belongs to — so a backbone key paired with another checklist's datasetKey matches nothing whatever that checklist holds. Drop datasetKey to browse the backbone under this ${scopedBy}, or drop ${scopedBy} to browse the checklist.`;
    }
    return 'No taxa matched the query. Try a shorter name fragment, drop the rank or status filter or the kingdom/family/genus scope, or use gbif_match_species for exact name lookup.';
  }
  if (taxaCount === 0 && offset > 0 && offset >= totalCount) {
    return `Offset ${offset} exceeds totalCount (${totalCount}). Reset offset to 0 or reduce it below ${totalCount} to page through results.`;
  }
  return;
}

/**
 * Guidance when more taxa match than the ceiling lets a caller page to, or
 * `undefined` when every match is reachable. Emitted on every page rather than at
 * the wall, since the choice between paging and narrowing is made on the first.
 * `endOfRecords` stays GBIF's value — the records exist — and this says why they
 * are out of reach.
 */
function overCeilingNotice(totalCount: number): string | undefined {
  if (totalCount <= SPECIES_SEARCH_CEILING) return;
  return `${totalCount.toLocaleString('en-US')} taxa match, past the offset+limit ceiling of ${SPECIES_SEARCH_CEILING.toLocaleString('en-US')} that GBIF's species search serves, so taxa deeper than that cannot be paged to. Narrow the search until it fits — kingdom, family, or genus scopes it to a higher taxon, and rank, status, isExtinct, and q cut it further — or walk a subtree with gbif_get_species_children, which lists a taxon's direct children without this ceiling.`;
}

export const gbifSearchSpecies = tool('gbif_search_species', {
  title: 'Search Species Taxonomy',
  description:
    'Search or browse the GBIF backbone taxonomy by default, or an explicit checklist datasetKey. Accepts scientific name fragments, rank and taxonomic status filters, and higher-taxon constraints — status ["ACCEPTED"] with rank SPECIES under a genus lists only that genus\'s accepted species. Useful for exploring what species exist under a higher taxon (e.g., "list all families of Coleoptera"), for simple name-fragment searches, or when gbif_match_species returns too narrow a result. The narrowest of kingdom, family and genus scopes the search by backbone key. With family or genus, kingdom is a hint and notice flags a different returned kingdom. Scope names require exact spelling in any letter case. A synonym scopes to its accepted taxon. An unresolved scope fails the call. Paginated — use limit and offset to walk through results, up to an offset + limit of 100,000.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'q' },
  input: z.object({
    q: z
      .string()
      .optional()
      .describe(
        'Name fragment to search for. Matches scientific and vernacular names. Omit or send an empty string to browse the whole name index within the chosen scope. Whitespace alone is invalid.',
      ),
    rank: z
      .enum(['KINGDOM', 'PHYLUM', 'CLASS', 'ORDER', 'FAMILY', 'GENUS', 'SPECIES', 'SUBSPECIES'])
      .optional()
      .describe('Filter to a specific taxonomic rank.'),
    status: z
      .array(z.enum(TAXONOMIC_STATUS_VALUES))
      .min(1)
      .optional()
      .describe(
        'Filter by taxonomic status. A name matches when it carries any of the listed values, so ["ACCEPTED", "DOUBTFUL"] returns both. SYNONYM matches only names whose status is exactly SYNONYM, not the heterotypic, homotypic, or pro parte forms, which have values of their own. Omit the field to return every status; an empty list is rejected.',
      ),
    kingdom: z
      .string()
      .optional()
      .describe(
        'Alone, scope to a kingdom by its exact name in any letter case, such as "Animalia", "Plantae" or "Fungi". With family or genus, this is a hint to distinguish names shared across kingdoms, such as "Prunella". GBIF can return another kingdom. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    family: z
      .string()
      .optional()
      .describe(
        'Scope the search to a family, by name — "Paridae", "Fagaceae". Resolved to its backbone key before the search runs, so an alternative family name lands on the taxon it is a synonym of ("Compositae" scopes to Asteraceae). Matched by its exact spelling in any letter case, never fuzzily. If an unresolved name has exact candidates, retry with the full scientific name of the intended family shown in the error, including its authorship. Supplied with genus, it must be that genus\'s own family. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    genus: z
      .string()
      .optional()
      .describe(
        'Scope the search to a genus, by name — "Quercus", "Parus". Resolved to its backbone key before the search runs, and it is the narrowest of the three, so it is what scopes when kingdom or family is supplied too. Matched by its exact spelling in any letter case, never fuzzily. Use kingdom to distinguish a name shared across kingdoms, such as "Prunella". If an unresolved name has exact candidates, retry with the full scientific name of the intended genus shown in the error, including its authorship. An empty string leaves this filter unset. Whitespace alone is invalid.',
      ),
    isExtinct: z.boolean().optional().describe('Filter to extinct (true) or extant (false) taxa.'),
    datasetKey: z
      .string()
      .optional()
      .describe(
        'Scope to a specific checklist dataset UUID (8-4-4-4-12 hex). An empty string selects the default GBIF backbone. Whitespace alone is invalid.',
      ),
    limit: readLimitSchema(z.number().int().min(1), 1000)
      .default(20)
      .describe('Number of records to return (default 20, max 1000).'),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        "Pagination offset. offset + limit may not exceed 100,000, the deepest page GBIF's species search serves; narrow a larger match with kingdom, family, genus, rank, status, isExtinct, or q, or walk a subtree with gbif_get_species_children, which has no ceiling, instead of paging past it.",
      ),
  }),
  output: z.object({
    taxa: z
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
            kingdom: z.string().optional().describe('Kingdom classification.'),
            phylum: z.string().optional().describe('Phylum classification.'),
            class: z.string().optional().describe('Class classification.'),
            order: z.string().optional().describe('Order classification.'),
            family: z.string().optional().describe('Family classification.'),
            genus: z.string().optional().describe('Genus classification.'),
            vernacularName: z
              .string()
              .optional()
              .describe(
                "Common name. GBIF's own vernacularName when the row carries one. Otherwise one of the row's English (eng) vernacular names: the first that contains q, case-insensitively, when q is set and does not occur in the row's canonicalName or scientificName; else the first English one. Absent when the row carries neither.",
              ),
            numOccurrences: z
              .number()
              .optional()
              .describe(
                "Occurrence record count, present only when GBIF supplies a positive value. GBIF's species search sends 0 on every row as a placeholder, so this is normally absent; for a count, pass nubKey as taxonKey to gbif_count_occurrences, or facet by SPECIES_KEY with gbif_occurrence_facets.",
              ),
            numDescendants: z
              .number()
              .optional()
              .describe('Count of descendant taxa under this taxon in its source checklist.'),
            extinct: z.boolean().optional().describe('True when explicitly flagged as extinct.'),
          })
          .describe(
            'A checklist taxon usage with classification, status, common name, and descendant count.',
          ),
      )
      .describe('Matching taxa.'),
  }),

  // Pagination context and recovery guidance — reaches both structuredContent and content[].
  enrichment: {
    totalCount: z.number().describe('Total matches before pagination.'),
    offset: z.number().describe('Current pagination offset.'),
    limit: z.number().describe('Records returned in this page.'),
    endOfRecords: z.boolean().describe('True when there are no more results after this page.'),
    taxonScope: z
      .string()
      .optional()
      .describe(
        'The higher-taxon scope actually applied — which of kingdom, family, or genus scoped the search, the backbone taxon its name resolved to, and that taxon key. Absent when none of the three was supplied.',
      ),
    status: z
      .array(z.enum(TAXONOMIC_STATUS_VALUES))
      .optional()
      .describe(
        'The taxonomic statuses the search was filtered to, as sent. Absent when status was not supplied.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Flags a kingdom mismatch on a family or genus lookup, empty results, paging overshoot, a clamped read limit or more matches than the 100,000 offset+limit ceiling allows. Absent when none applies.',
      ),
  },
  enrichmentTrailer: { status: { render: (status) => `**status:** ${JSON.stringify(status)}` } },

  errors: [
    {
      reason: 'pagination_cap_exceeded',
      code: JsonRpcErrorCode.ValidationError,
      when: "offset + limit exceeds 100,000, the deepest page GBIF's species search serves.",
      recovery:
        "Reduce offset or limit so their sum is at most 100,000; taxa past it cannot be paged to from this search. To reach a larger match, narrow it until it fits: kingdom, family, or genus scopes it to a higher taxon, and rank, status, isExtinct, and q cut it further. To cover a whole subtree, walk it with gbif_get_species_children, which lists a taxon's direct children without this ceiling.",
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'q, kingdom, family, genus, or datasetKey contains only whitespace, datasetKey is not an 8-4-4-4-12 hex UUID, or GBIF rejected another filter value as malformed.',
      recovery:
        'To skip a text filter, omit it or send an empty string. Otherwise supply datasetKey as the 8-4-4-4-12 hex UUID of a checklist dataset from gbif_search_datasets with type CHECKLIST, or omit it to search the backbone.',
    },
    {
      reason: 'unresolved_taxon_scope',
      code: JsonRpcErrorCode.NotFound,
      when: 'kingdom, family, or genus did not resolve to a GBIF backbone taxon at that rank. Causes include a misspelling, the wrong rank, and a family or genus name shared across kingdoms or among several taxa within one kingdom.',
      recovery:
        'If the error lists a candidate name, retry with its full scientific name including authorship and any year. Correct or omit kingdom if it differs from the candidate’s kingdom. Supply kingdom if the same genus or family name occurs across kingdoms. Otherwise check the spelling, which must be exact in any letter case, and use gbif_match_species to confirm the name belongs to the requested rank.',
    },
    {
      reason: 'conflicting_taxon_scope',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The supplied family and genus each resolved, but to taxa in different lineages — the genus does not sit in that family.',
      recovery:
        'Drop one of the two: genus alone already scopes to everything below it, and the failure message names the family the genus actually belongs to. Use gbif_get_species_classification on a taxon key to read a lineage before pairing filters.',
    },
  ],

  async handler(input, ctx) {
    const clamp = clampReadLimit(input.limit, 1000, 'gbif_search_species', 'limit', ctx);
    input = { ...omitEmptyFilters(input), limit: clamp.applied };
    ctx.log.info('Searching species taxonomy', { q: input.q, rank: input.rank });

    // On the applied limit, so a clamped page that fits is still sent.
    if (input.offset + input.limit > SPECIES_SEARCH_CEILING) {
      throw ctx.fail(
        'pagination_cap_exceeded',
        `offset + limit (${input.offset + input.limit}) exceeds ${SPECIES_SEARCH_CEILING.toLocaleString('en-US')}, the deepest page GBIF's species search serves. Reduce offset or limit, or narrow the search.`,
      );
    }

    const violation = blankTextFilterViolation({
      q: input.q,
      kingdom: input.kingdom,
      family: input.family,
      genus: input.genus,
    });
    if (violation) throw ctx.fail('invalid_filter', violation);

    if (input.datasetKey !== undefined && !isGbifUuid(input.datasetKey)) {
      throw ctx.fail(
        'invalid_filter',
        `datasetKey "${input.datasetKey}" is not a GBIF dataset UUID.`,
      );
    }

    const service = getGbifService();

    /**
     * `kingdom`, `family`, and `genus` are name filters over an endpoint that
     * scopes by key alone, so each is resolved through `/species/match` and the
     * narrowest one is forwarded as `higherTaxonKey`. Forwarding all three is not
     * an option: `/species/search` OR-s repeated `higherTaxonKey` values rather
     * than intersecting them (keys 1 and 6 together return 6,534,100, their exact
     * sum), so a kingdom sent beside a family would widen the search the family
     * narrowed. The genus must belong to the supplied family.
     *
     * The kingdom rides along as GBIF's own disambiguator on the narrower lookups
     * instead of being resolved separately: it is what makes a name several
     * kingdoms share resolve at all ("Prunella" with kingdom Animalia matches the
     * accentor genus 2495070, with Plantae the self-heal genus 2926553, and alone
     * matches nothing). Even strict matches can disagree with this hint, so
     * disclose the returned kingdom when they do.
     *
     * Matched strictly. Fuzzy matching is right for a search term and wrong for a
     * scope: `Fagacae` fuzzy-matches Fagaceae at confidence 85, and `Quercus`
     * under kingdom Animalia fuzzy-matches the leafhopper genus *Quernus* — a
     * scope silently shifted onto a taxon the caller never named. Under `strict`
     * both answer NONE and fail here by name.
     */
    const requested = (['kingdom', 'family', 'genus'] as const).flatMap((field) => {
      const name = input[field];
      return name === undefined ? [] : [{ field, name }];
    });
    const toResolve =
      requested.length > 1 ? requested.filter((f) => f.field !== 'kingdom') : requested;

    const resolved = await Promise.all(
      toResolve.map(async ({ field, name }) => {
        const params = {
          name,
          rank: SCOPE_RANKS[field],
          strict: true,
          ...(field !== 'kingdom' && input.kingdom !== undefined && { kingdom: input.kingdom }),
        };
        return { field, params, match: await service.matchSpecies(params, ctx) };
      }),
    );

    /**
     * The rank is verified, not assumed. `/species/match` treats `rank` as a
     * scoring hint rather than a constraint — unstrict, `Aves` at rank FAMILY
     * comes back as the CLASS Aves and `Parus major` at rank GENUS as a SPECIES —
     * and reading `familyKey` or `genusKey` off such a match would scope to a
     * taxon the field never named. A matchType of NONE needs no separate test: it
     * carries neither a rank nor a key, so both conditions already hold.
     */
    const underKingdom = input.kingdom === undefined ? '' : ` under kingdom "${input.kingdom}"`;
    const scoped = [];
    for (const { field, params, match } of resolved) {
      const taxonKey = rankKeyOf(field, match);
      if (match.rank !== params.rank || taxonKey === undefined) {
        // A resolved companion scope still constrains which retries can succeed.
        const companion = resolved.find(
          (entry) => entry.field === (field === 'family' ? 'genus' : 'family'),
        );
        const familyKey =
          companion && companion.match.rank === companion.params.rank
            ? companion.match.familyKey
            : undefined;
        const alternatives =
          field === 'kingdom' ? [] : await service.getScopeAlternatives(params, ctx);
        const candidates = alternatives
          ? scopeAlternatives(alternatives, params, familyKey)
          : ' Exact alternatives could not be checked.';
        throw ctx.fail(
          'unresolved_taxon_scope',
          `${field} "${params.name}" matched no GBIF backbone ${field}${field === 'kingdom' ? '' : underKingdom}.${candidates}`,
        );
      }
      scoped.push({ field, name: params.name, match, taxonKey });
    }

    /**
     * A family and a genus that both resolve can still name disjoint lineages, and
     * GBIF does not catch it: `/species/match` ignores a `family` hint outright
     * (`Quercus` under family Asteraceae still matches the oak genus). Only the
     * genus key would be forwarded, so an unchecked pair would answer the genus
     * question under the caller's belief that the family narrowed it too.
     */
    const familyScope = scoped.find((s) => s.field === 'family');
    const genusScope = scoped.find((s) => s.field === 'genus');
    if (familyScope && genusScope && genusScope.match.familyKey !== familyScope.taxonKey) {
      throw ctx.fail(
        'conflicting_taxon_scope',
        `genus "${genusScope.name}" sits in family ${genusScope.match.family ?? 'a different family'}, not "${familyScope.name}" — the two filters name different lineages, so nothing satisfies both.`,
      );
    }

    // Ordered broadest first, so the last entry is the narrowest scope supplied.
    const scope = scoped.at(-1);

    const raw = await service.searchSpecies(
      {
        ...(input.q !== undefined && { q: input.q }),
        ...(input.rank && { rank: input.rank }),
        ...(input.status && { status: input.status }),
        ...(scope && { higherTaxonKey: scope.taxonKey }),
        ...(input.isExtinct !== undefined && { isExtinct: input.isExtinct }),
        datasetKey: input.datasetKey ?? BACKBONE_CHECKLIST_KEY,
        limit: input.limit,
        offset: input.offset,
      },
      ctx,
    );

    const taxa = (raw.results ?? []).map((r) => ({
      key: r.key,
      ...catalogueKey(r),
      datasetKey: r.datasetKey,
      nubKey: r.nubKey,
      scientificName: r.scientificName,
      canonicalName: r.canonicalName,
      rank: r.rank,
      taxonomicStatus: r.taxonomicStatus,
      kingdom: r.kingdom,
      phylum: r.phylum,
      class: r.class,
      order: r.order,
      family: r.family,
      genus: r.genus,
      vernacularName: commonNameOf(r, input.q),
      // A 0 here is GBIF's placeholder on every search row, not a count of zero records.
      ...(typeof r.numOccurrences === 'number' &&
        r.numOccurrences > 0 && { numOccurrences: r.numOccurrences }),
      numDescendants: r.numDescendants,
      ...(typeof r.extinct === 'boolean' && { extinct: r.extinct }),
    }));

    const totalCount = searchCount(raw.count, taxa.length);
    const offset = raw.offset ?? input.offset;
    const limit = raw.limit ?? input.limit;
    const endOfRecords = raw.endOfRecords ?? true;

    ctx.enrich({
      totalCount,
      offset,
      limit,
      endOfRecords,
      ...(scope && {
        taxonScope: `${scope.field} "${scope.name}" scoped the search to backbone taxon ${rankNameOf(scope.field, scope.match) ?? scope.name} (key ${scope.taxonKey}).`,
      }),
      ...(input.status && { status: input.status }),
    });
    const notice = buildNotice({
      totalCount,
      taxaCount: taxa.length,
      offset,
      scopedBy: scope?.field,
      datasetKey: input.datasetKey,
    });
    const mismatches = new Set(
      resolved.map(({ params, match }) => kingdomMismatch(params.kingdom, match.kingdom)),
    );
    const combinedNotice = [clamp.notice, notice, overCeilingNotice(totalCount), ...mismatches]
      .filter(Boolean)
      .join(' ');
    if (combinedNotice) ctx.enrich.notice(combinedNotice);

    return { taxa };
  },

  format: (result) => {
    const lines: string[] = [`**Results:** ${result.taxa.length}`];
    for (const t of result.taxa) {
      // GBIF leaves canonicalName null on backbone entries whose names are not parseable
      // binomials; fall through to scientificName rather than printing Unknown over a
      // name the record does carry. Same three-step fallback as the occurrence tools.
      const name = t.canonicalName ?? t.scientificName ?? 'Unknown';
      const sci =
        t.scientificName && t.scientificName !== name
          ? ` [${escapeMarkdownText(t.scientificName)}]`
          : '';
      lines.push(`\n## ${escapeMarkdownText(name)}${sci}`);
      if (t.key != null) lines.push(`**Taxon usage key:** ${t.key}`);
      if (t.checklistTaxonKey)
        lines.push(`**Checklist taxon key:** ${escapeMarkdownText(t.checklistTaxonKey)}`);
      if (t.datasetKey != null) lines.push(`**Dataset key:** ${t.datasetKey}`);
      if (t.nubKey != null) lines.push(`**Backbone key:** ${t.nubKey}`);
      if (t.rank) lines.push(`**Rank:** ${t.rank}`);
      if (t.taxonomicStatus) lines.push(`**Status:** ${t.taxonomicStatus}`);
      if (t.vernacularName) lines.push(`**Common name:** ${escapeMarkdownText(t.vernacularName)}`);
      const classificationParts: string[] = [];
      if (t.kingdom) classificationParts.push(`Kingdom: ${escapeMarkdownText(t.kingdom)}`);
      if (t.phylum) classificationParts.push(`Phylum: ${escapeMarkdownText(t.phylum)}`);
      if (t.class) classificationParts.push(`Class: ${escapeMarkdownText(t.class)}`);
      if (t.order) classificationParts.push(`Order: ${escapeMarkdownText(t.order)}`);
      if (t.family) classificationParts.push(`Family: ${escapeMarkdownText(t.family)}`);
      if (t.genus) classificationParts.push(`Genus: ${escapeMarkdownText(t.genus)}`);
      if (classificationParts.length > 0)
        lines.push(`**Classification:** ${classificationParts.join(' › ')}`);
      if (t.numOccurrences != null) lines.push(`**Occurrences:** ${t.numOccurrences}`);
      if (t.numDescendants != null) lines.push(`**Descendants:** ${t.numDescendants}`);
      if (typeof t.extinct === 'boolean') lines.push(`**Extinct:** ${t.extinct ? 'Yes' : 'No'}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
