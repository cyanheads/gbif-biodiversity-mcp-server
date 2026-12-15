/**
 * @fileoverview Tests for gbif_search_species tool.
 * @module tests/tools/gbif-search-species.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gbifGetSpecies } from '@/mcp-server/tools/definitions/gbif-get-species.tool.js';
import { gbifSearchSpecies } from '@/mcp-server/tools/definitions/gbif-search-species.tool.js';
import { firstText, required, runToolContract } from '../helpers/tool-contract.js';

vi.mock('@/services/gbif/gbif-service.js', () => ({
  getGbifService: vi.fn(),
}));

import { getGbifService } from '@/services/gbif/gbif-service.js';

/**
 * `/species/match` responses for the higher-taxon names the scope filters resolve.
 * Field-for-field as the live endpoint returns them, including the split between
 * `usageKey` and the rank key on a synonym.
 */
const MATCHES = {
  Paridae: {
    usageKey: 9327,
    scientificName: 'Paridae',
    rank: 'FAMILY',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Animalia',
    family: 'Paridae',
    kingdomKey: 1,
    familyKey: 9327,
  },
  Fagaceae: {
    usageKey: 4689,
    scientificName: 'Fagaceae',
    rank: 'FAMILY',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Plantae',
    family: 'Fagaceae',
    kingdomKey: 6,
    familyKey: 4689,
  },
  Asteraceae: {
    usageKey: 3065,
    scientificName: 'Asteraceae',
    rank: 'FAMILY',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Plantae',
    family: 'Asteraceae',
    kingdomKey: 6,
    familyKey: 3065,
  },
  /** An alternative family name: usageKey is the synonym, familyKey the accepted taxon. */
  Compositae: {
    usageKey: 6070956,
    acceptedUsageKey: 3065,
    scientificName: 'Compositae',
    rank: 'FAMILY',
    status: 'SYNONYM',
    matchType: 'EXACT',
    kingdom: 'Plantae',
    family: 'Asteraceae',
    kingdomKey: 6,
    familyKey: 3065,
  },
  Quercus: {
    usageKey: 2877951,
    scientificName: 'Quercus L.',
    rank: 'GENUS',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Plantae',
    family: 'Fagaceae',
    genus: 'Quercus',
    kingdomKey: 6,
    familyKey: 4689,
    genusKey: 2877951,
  },
  Animalia: {
    usageKey: 1,
    scientificName: 'Animalia',
    rank: 'KINGDOM',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Animalia',
    kingdomKey: 1,
  },
  Plantae: {
    usageKey: 6,
    scientificName: 'Plantae',
    canonicalName: 'Plantae',
    rank: 'KINGDOM',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Plantae',
    kingdomKey: 6,
  },
  /** `rank` is a scoring hint upstream, so "Aves" asked for as a family answers as a CLASS. */
  AvesAsClass: {
    usageKey: 212,
    scientificName: 'Aves',
    rank: 'CLASS',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Animalia',
    kingdomKey: 1,
  },
  /**
   * The same hint slipping the other way, and the harder case: "Parus major" asked
   * for as a GENUS answers as a SPECIES and still carries a `genusKey`, so reading
   * the rank key off it would scope to *Parus* — a taxon the caller never named.
   */
  ParusMajorAsSpecies: {
    usageKey: 9705453,
    scientificName: 'Parus major Linnaeus, 1758',
    rank: 'SPECIES',
    status: 'ACCEPTED',
    matchType: 'EXACT',
    kingdom: 'Animalia',
    family: 'Paridae',
    genus: 'Parus',
    kingdomKey: 1,
    familyKey: 9327,
    genusKey: 2487923,
  },
  none: { matchType: 'NONE', confidence: 100 },
} as const;

/** The input JSON Schema `tools/list` advertises; the SDK reads it from `~standard.jsonSchema`. */
function advertisedInput(definition: typeof gbifSearchSpecies) {
  return definition.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' }) as {
    properties: Record<string, Record<string, unknown>>;
  };
}

/**
 * A `/species/search` row in the live shape, trimmed: `numOccurrences` is the 0 the
 * endpoint sends on every row, the singular `vernacularName` is absent, and the
 * common names sit in `vernacularNames[]` across languages, some with no `language`.
 * The live row's first English entry is "Red Tiger".
 */
const PUMA_ROW = {
  key: 2435099,
  nubKey: 2435099,
  datasetKey: 'd7dddbf4-2cf0-4f39-9b2a-bb099caae36c',
  scientificName: 'Puma concolor (Linnaeus, 1771)',
  canonicalName: 'Puma concolor',
  rank: 'SPECIES',
  taxonomicStatus: 'ACCEPTED',
  numDescendants: 7,
  numOccurrences: 0,
  vernacularNames: [
    { vernacularName: 'Yawapitã' },
    { vernacularName: 'Puma, Tigre rouge', language: 'fra' },
    { vernacularName: 'Red Tiger', language: 'eng' },
    { vernacularName: 'Puma, Mountain Lion, Cougar', language: 'eng' },
    { vernacularName: 'Cougar', language: 'eng' },
  ],
};

/** English entries [Cinereous Tit, Southern Great Tit], after two entries that are not English. */
const TIT_NAMES = [
  { vernacularName: 'Great tit' },
  { vernacularName: 'Mésange charbonnière', language: 'fra' },
  { vernacularName: 'Cinereous Tit', language: 'eng' },
  { vernacularName: 'Southern Great Tit', language: 'eng' },
];

/**
 * `vernacularNames[]` of the live Lynx pardinus row (key 2435261), trimmed in its
 * original order. Its first English entry is "Iberian lynx"; "Lynx pardinus
 * pardinus" is a scientific name GBIF tags `eng`, and it is the only English entry
 * that contains the query "Lynx pardinus".
 */
const LYNX_NAMES = [
  { vernacularName: 'Iberian lynx', language: 'eng' },
  { vernacularName: 'Lynx pardelle', language: 'fra' },
  { vernacularName: 'Spanish lynx', language: 'eng' },
  { vernacularName: 'Lince' },
  { vernacularName: 'Pardel Lynx', language: 'eng' },
  { vernacularName: 'Lynx pardinus pardinus', language: 'eng' },
  { vernacularName: 'Iberian Lynx', language: 'eng' },
];

describe('gbifSearchSpecies', () => {
  const mockSearchSpecies = vi.fn();
  const mockMatchSpecies = vi.fn();

  /** Answer each `/species/match` call from MATCHES, keyed on the name asked for. */
  const matchesByName = (names: Record<string, keyof typeof MATCHES>) => {
    mockMatchSpecies.mockImplementation((params: { name: string }) => {
      const fixture = names[params.name];
      return Promise.resolve(fixture ? MATCHES[fixture] : MATCHES.none);
    });
  };

  const emptyPage = { results: [], count: 0, offset: 0, limit: 20, endOfRecords: true };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getGbifService).mockReturnValue({
      searchSpecies: mockSearchSpecies,
      matchSpecies: mockMatchSpecies,
      getScopeAlternatives: vi.fn().mockResolvedValue([]),
    } as never);
  });

  it('preserves a sparse usage key without inventing mapping or provenance on either surface', async () => {
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, results: [{ key: 999 }], count: 1 });
    const result = await runToolContract(gbifSearchSpecies, {});
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ taxa: [{ key: 999 }] });
    const taxon = required(gbifSearchSpecies.output.parse(result.structuredContent).taxa[0]);
    expect(taxon.nubKey).toBeUndefined();
    expect(taxon.datasetKey).toBeUndefined();
    const text = JSON.stringify(result.content);
    expect(text).toContain('999');
    expect(text).not.toContain('Backbone key');
    expect(text).not.toContain('Dataset key');
  });

  it('preserves literal checklist and lineage names on both surfaces', async () => {
    const taxon = {
      key: 97,
      canonicalName: 'A *minor*',
      scientificName: 'A *minor* B &amp; C',
      kingdom: 'A *kingdom*',
      phylum: 'A *phylum*',
      class: 'A *class*',
      order: 'A *order*',
      family: 'A *family*',
      genus: 'A *genus*',
    };
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, results: [taxon], count: 1 });
    const result = await runToolContract(gbifSearchSpecies, {});
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ taxa: [taxon] });
    const text = JSON.stringify(result.content);
    expect(text).toContain('## A &#42;minor&#42; [A &#42;minor&#42; B &#38;amp; C]');
    expect(text).toContain(
      'Kingdom: A &#42;kingdom&#42; › Phylum: A &#42;phylum&#42; › Class: A &#42;class&#42; › Order: A &#42;order&#42; › Family: A &#42;family&#42; › Genus: A &#42;genus&#42;',
    );
  });

  it.each([
    { offset: 0, limit: 1000, count: 1001, endOfRecords: false, results: [{ key: 2878688 }] },
    { offset: 1000, limit: 1000, count: 1001, endOfRecords: true, results: [{ key: 2878688 }] },
    { offset: 2000, limit: 1000, count: 1001, endOfRecords: true, results: [] },
  ])('preserves pagination and identity through output parsing at offset $offset', async (page) => {
    mockSearchSpecies.mockResolvedValue(page);
    const result = await runToolContract(gbifSearchSpecies, {
      offset: page.offset,
      limit: page.limit,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      totalCount: 1001,
      offset: page.offset,
      limit: 1000,
      endOfRecords: page.endOfRecords,
      taxa: page.results,
    });
    expect(required(mockSearchSpecies.mock.calls[0])[0]).toMatchObject({
      datasetKey: 'd7dddbf4-2cf0-4f39-9b2a-bb099caae36c',
      offset: page.offset,
      limit: 1000,
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('1001');
    if (page.offset === 2000) {
      expect(result.structuredContent?.notice).toContain('Offset 2000 exceeds totalCount');
      expect(text).toContain('Offset 2000 exceeds totalCount');
    } else expect(text).toContain('2878688');
  });

  it('retains invalid_filter recovery on both surfaces for a whitespace-only checklist', async () => {
    const result = await runToolContract(gbifSearchSpecies, { datasetKey: ' ' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_filter' } },
    });
    expect(JSON.stringify(result.content)).toContain('omit it to search the backbone');
    expect(mockSearchSpecies).not.toHaveBeenCalled();
  });

  it('returns taxa and enrichment with pagination metadata', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [
        {
          key: 5231190,
          scientificName: 'Parus major Linnaeus, 1758',
          canonicalName: 'Parus major',
          rank: 'SPECIES',
          taxonomicStatus: 'ACCEPTED',
          kingdom: 'Animalia',
          phylum: 'Chordata',
          class: 'Aves',
          order: 'Passeriformes',
          family: 'Paridae',
          genus: 'Parus',
          vernacularName: 'Great Tit',
          numOccurrences: 5000000,
          numDescendants: 12,
        },
      ],
      count: 1000,
      offset: 0,
      limit: 20,
      endOfRecords: false,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ q: 'Parus major' });
    const result = await gbifSearchSpecies.handler(input, ctx);

    expect(result.taxa).toHaveLength(1);
    const taxon = required(result.taxa[0]);
    expect(taxon.key).toBe(5231190);
    expect(taxon.canonicalName).toBe('Parus major');
    expect(taxon.vernacularName).toBe('Great Tit');
    expect(taxon.class).toBe('Aves'); // read straight from GBIF's raw `class` field (#34)

    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(1000);
    expect(enrichment.endOfRecords).toBe(false);
    expect(enrichment.offset).toBe(0);
    expect(enrichment.limit).toBe(20);
    expect(enrichment.notice).toBeUndefined();
  });

  it('populates the class name from GBIF raw.class (#34)', async () => {
    // GBIF's /species/search returns the class name under `class` (not `clazz`, which is always
    // null). A mammal result must carry class Mammalia into the taxon output.
    mockSearchSpecies.mockResolvedValue({
      results: [{ key: 5219404, class: 'Mammalia' }],
      count: 1,
      offset: 0,
      limit: 1,
      endOfRecords: true,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({});
    const result = await gbifSearchSpecies.handler(input, ctx);

    expect(required(result.taxa[0]).class).toBe('Mammalia');
  });

  it('includes extinct when explicitly boolean', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [{ key: 200, extinct: true }],
      count: 1,
      offset: 0,
      limit: 1,
      endOfRecords: true,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ isExtinct: true });
    const result = await gbifSearchSpecies.handler(input, ctx);

    expect(required(result.taxa[0]).extinct).toBe(true);
  });

  it('enriches with notice on empty results', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [],
      count: 0,
      offset: 0,
      limit: 20,
      endOfRecords: true,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ q: 'nonexistent_name_xyz' });
    const result = await gbifSearchSpecies.handler(input, ctx);

    expect(result.taxa).toHaveLength(0);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(0);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('No taxa matched');
  });

  it('enriches with notice on pagination overshoot', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [],
      count: 5,
      offset: 10,
      limit: 20,
      endOfRecords: true,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ offset: 10 });
    await gbifSearchSpecies.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('Offset 10 exceeds totalCount');
  });

  it('passes the rank filter through unchanged', async () => {
    mockSearchSpecies.mockResolvedValue(emptyPage);

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ rank: 'FAMILY' });
    await gbifSearchSpecies.handler(input, ctx);

    expect(mockSearchSpecies).toHaveBeenCalledWith(
      expect.objectContaining({ rank: 'FAMILY' }),
      ctx,
    );
  });

  /**
   * #55 — `kingdom`, `family`, and `genus` were forwarded to `/species/search` under
   * their own names, and that endpoint implements none of the three: each answered
   * identically to a parameter name invented for the probe (46,623,754 names either
   * way, against `rank=FAMILY`'s 558,589), so a caller who narrowed a browse got the
   * whole index back with nothing saying the scope was dropped. `higherTaxonKey` is
   * the parameter the endpoint does implement, and it takes a key: `family: "Paridae"`
   * now resolves to backbone key 9327 and returns 641 names.
   */
  it('resolves a family name to its backbone key and scopes on higherTaxonKey (#55)', async () => {
    matchesByName({ Paridae: 'Paridae' });
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, count: 641 });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ family: 'Paridae' });
    await gbifSearchSpecies.handler(input, ctx);

    expect(mockMatchSpecies).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Paridae', rank: 'FAMILY', strict: true }),
      ctx,
    );
    const sent = mockSearchSpecies.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent.higherTaxonKey).toBe(9327);
    expect(sent).not.toHaveProperty('family');
    expect(getEnrichment(ctx).taxonScope).toContain('9327');
  });

  it.each([
    ['kingdom', 'Animalia', 'Animalia', 'KINGDOM', 1],
    ['genus', 'Quercus', 'Quercus', 'GENUS', 2877951],
  ] as const)(
    'resolves %s "%s" to its backbone key rather than forwarding the name',
    async (field, name, fixture, rank, key) => {
      matchesByName({ [name]: fixture });
      mockSearchSpecies.mockResolvedValue(emptyPage);

      const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
      const input = gbifSearchSpecies.input.parse({ [field]: name });
      await gbifSearchSpecies.handler(input, ctx);

      expect(mockMatchSpecies).toHaveBeenCalledWith(
        expect.objectContaining({ name, rank, strict: true }),
        ctx,
      );
      const sent = mockSearchSpecies.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(sent.higherTaxonKey).toBe(key);
      expect(sent).not.toHaveProperty(field);
    },
  );

  /**
   * The rank key, not `usageKey` — the two split on a synonym and only the rank key
   * scopes anything. `Compositae` matches usageKey 6070956 with familyKey 3065, and
   * live `higherTaxonKey=6070956` returns 0 names where `higherTaxonKey=3065` returns
   * 201,100.
   */
  it('scopes an alternative family name to the accepted family key', async () => {
    matchesByName({ Compositae: 'Compositae' });
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, count: 201100 });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ family: 'Compositae' });
    await gbifSearchSpecies.handler(input, ctx);

    const sent = mockSearchSpecies.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent.higherTaxonKey).toBe(3065);
    expect(sent.higherTaxonKey).not.toBe(6070956);
  });

  /**
   * The enrichment names the taxon the key denotes, which on a synonym is not the
   * name that matched: `Compositae` carries `scientificName` "Compositae" beside
   * `familyKey` 3065, Asteraceae. Reporting the matched name would echo the caller's
   * own input back on the one call whose resolution they most need to see — the
   * report would read as a scope on Compositae under a key that is not Compositae.
   */
  it('names the resolved taxon, not the synonym, in the reported scope', async () => {
    matchesByName({ Compositae: 'Compositae' });
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, count: 201100 });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    await gbifSearchSpecies.handler(gbifSearchSpecies.input.parse({ family: 'Compositae' }), ctx);

    const scope = getEnrichment(ctx).taxonScope as string;
    expect(scope).toContain('Asteraceae');
    expect(scope).toContain('3065');
    expect(scope).toMatch(/family "Compositae"/);
    // The taxon named after "backbone taxon" is the resolved one, never the input.
    expect(scope).not.toMatch(/backbone taxon Compositae/);
  });

  /**
   * `/species/search` OR-s repeated `higherTaxonKey` values rather than intersecting
   * them — keys 1 and 6 together return 6,534,100, their exact sum — so sending a
   * kingdom beside a genus would widen what the genus narrowed. The three nest, so
   * the narrowest one is the intersection.
   */
  it('sends only the narrowest of the three as the scope', async () => {
    matchesByName({ Fagaceae: 'Fagaceae', Quercus: 'Quercus' });
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, count: 6059 });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({
      kingdom: 'Plantae',
      family: 'Fagaceae',
      genus: 'Quercus',
    });
    await gbifSearchSpecies.handler(input, ctx);

    const sent = mockSearchSpecies.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent.higherTaxonKey).toBe(2877951);
    expect(getEnrichment(ctx).taxonScope).toContain('genus');
  });

  it.each([
    [{ genus: 'Quercus' }, 0, 0, 'No taxa matched'],
    [{ family: 'Fagaceae' }, 1, 2, 'Offset 2'],
    [{ family: 'Fagaceae', genus: 'Quercus' }, 100001, 0, 'ceiling'],
  ] as const)(
    'preserves paging guidance alongside a kingdom mismatch for %j',
    async (scope, count, offset, hint) => {
      matchesByName({ Quercus: 'Quercus', Fagaceae: 'Fagaceae' });
      mockSearchSpecies.mockResolvedValueOnce({ ...emptyPage, count, offset });
      const result = await runToolContract(gbifSearchSpecies, {
        ...scope,
        kingdom: 'Animlia',
        offset,
      });
      for (const surface of [
        String(result.structuredContent?.notice),
        JSON.stringify(result.content),
      ]) {
        expect(surface).toContain(hint);
        expect(surface.match(/Kingdom mismatch/g)).toHaveLength(1);
        expect(surface).toContain('Plantae');
      }
    },
  );

  it.each([false, true])(
    'offers only verified outside alternatives on a kingdom mismatch (family filter %s)',
    async (constrained) => {
      matchesByName({ Fagaceae: 'Fagaceae' });
      const candidate = {
        canonicalName: 'Prunella',
        matchType: 'EXACT',
        rank: 'GENUS',
        kingdom: 'Plantae',
        familyKey: 2497,
        scientificName: 'Prunella L.',
      };
      vi.mocked(getGbifService().getScopeAlternatives).mockResolvedValueOnce([
        candidate,
        {
          ...candidate,
          scientificName: 'Prunella Vieillot, 1816',
          kingdom: 'Animalia',
          familyKey: 9327,
        },
        {
          canonicalName: 'Prunella',
          matchType: 'EXACT',
          rank: 'GENUS',
          scientificName: 'Unverified',
        },
        { ...candidate, scientificName: 'Wrong rank', rank: 'SPECIES' },
        { ...candidate, scientificName: 'Wrong name', canonicalName: 'Prunellus' },
        { ...candidate, scientificName: 'Fuzzy', matchType: 'FUZZY' },
      ]);
      const result = await runToolContract(gbifSearchSpecies, {
        genus: 'Prunella',
        kingdom: 'Animlia',
        ...(constrained && { family: 'Fagaceae' }),
      });
      expect(result.structuredContent?.error?.data).toMatchObject({
        reason: 'unresolved_taxon_scope',
      });
      for (const surface of [
        String(result.structuredContent?.error?.message),
        JSON.stringify(result.content),
      ]) {
        expect(surface).not.toMatch(/Wrong|Unverified|Fuzzy/);
        if (constrained) {
          expect(surface).not.toMatch(/Prunella L|Vieillot|outside/);
        } else {
          expect(surface).toContain('outside the requested kingdom');
          expect(surface).toContain('Prunella L. (kingdom: Plantae');
          expect(surface).toContain('Prunella Vieillot, 1816 (kingdom: Animalia');
        }
      }
    },
  );

  /**
   * The kingdom rides along as GBIF's own disambiguator on the narrower lookup rather
   * than being resolved separately — it is what makes a name several kingdoms share
   * resolve at all ("Prunella" under Animalia matches the accentor genus 2495070,
   * under Plantae the self-heal genus 2926553, and alone matches nothing).
   */
  it('applies kingdom as the disambiguator on the narrower lookup', async () => {
    matchesByName({ Quercus: 'Quercus' });
    mockSearchSpecies.mockResolvedValue(emptyPage);

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ kingdom: 'Plantae', genus: 'Quercus' });
    await gbifSearchSpecies.handler(input, ctx);

    expect(mockMatchSpecies).toHaveBeenCalledTimes(1);
    expect(mockMatchSpecies).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Quercus', rank: 'GENUS', kingdom: 'Plantae' }),
      ctx,
    );
  });

  /**
   * Under `strict` a misspelling and a name several kingdoms share both answer
   * matchType NONE; letter case alone does not ("pARidae" matches Paridae). Failing
   * by name beats the old behavior, where the unmatched value was forwarded and
   * ignored and the whole index came back.
   */
  it('rejects a scope name that matches no backbone taxon', async () => {
    matchesByName({});
    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ family: 'Paridaee' });

    const err = await Promise.resolve(gbifSearchSpecies.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toMatchObject({ data: { reason: 'unresolved_taxon_scope' } });
    expect((err as Error).message).toContain('Paridaee');
    expect(mockSearchSpecies).not.toHaveBeenCalled();
  });

  /**
   * `/species/match` treats `rank` as a scoring hint rather than a constraint, so a
   * name can come back at another rank: unstrict, "Aves" asked for as a FAMILY
   * answers as the CLASS Aves, and "Parus major" asked for as a GENUS answers as a
   * SPECIES. The second is the case the rank check alone catches — that match does
   * carry a `genusKey` (2487923, *Parus*), so reading it off would scope to a taxon
   * the field never named rather than fail.
   */
  it.each([
    ['family', 'Aves', 'AvesAsClass'],
    ['genus', 'Parus major', 'ParusMajorAsSpecies'],
  ] as const)(
    'rejects %s "%s", which resolved at a different rank',
    async (field, name, fixture) => {
      matchesByName({ [name]: fixture });
      const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
      const input = gbifSearchSpecies.input.parse({ [field]: name });

      const err = await Promise.resolve(gbifSearchSpecies.handler(input, ctx)).catch(
        (e: unknown) => e,
      );

      expect(err).toMatchObject({ data: { reason: 'unresolved_taxon_scope' } });
      expect(mockSearchSpecies).not.toHaveBeenCalled();
    },
  );

  /**
   * Only the genus key is forwarded, so a family that names a different lineage would
   * otherwise go unapplied and unmentioned. GBIF cannot catch it — `/species/match`
   * ignores a `family` hint outright.
   */
  it('rejects a family and genus that name different lineages', async () => {
    matchesByName({ Asteraceae: 'Asteraceae', Quercus: 'Quercus' });
    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ family: 'Asteraceae', genus: 'Quercus' });

    const err = await Promise.resolve(gbifSearchSpecies.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toMatchObject({ data: { reason: 'conflicting_taxon_scope' } });
    expect((err as Error).message).toContain('Fagaceae');
    expect(mockSearchSpecies).not.toHaveBeenCalled();
  });

  it('accepts a family and genus that do nest', async () => {
    matchesByName({ Fagaceae: 'Fagaceae', Quercus: 'Quercus' });
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, count: 6059 });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ family: 'Fagaceae', genus: 'Quercus' });
    await gbifSearchSpecies.handler(input, ctx);

    const sent = mockSearchSpecies.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent.higherTaxonKey).toBe(2877951);
  });

  /** Omitting all three is still how a caller browses the whole backbone. */
  it('omits higherTaxonKey and taxonScope when no scope filter is supplied', async () => {
    mockSearchSpecies.mockResolvedValue({ ...emptyPage, count: 558589 });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    await gbifSearchSpecies.handler(gbifSearchSpecies.input.parse({ rank: 'FAMILY' }), ctx);

    expect(mockMatchSpecies).not.toHaveBeenCalled();
    expect(mockSearchSpecies).toHaveBeenCalledWith(
      expect.not.objectContaining({ higherTaxonKey: expect.anything() }),
      ctx,
    );
    expect(getEnrichment(ctx).taxonScope).toBeUndefined();
  });

  /**
   * GBIF reads a higher-taxon key inside the checklist that key belongs to, and the
   * key resolved here is a backbone key: live, `higherTaxonKey=9327` returns the same
   * 641 names with and without the backbone datasetKey, and 0 against the 455-name
   * "Checklist of alien birds of Belgium". An empty result under both filters is that
   * mismatch, not a statement about the checklist's contents.
   */
  it('explains an empty result when a taxon scope is paired with a checklist', async () => {
    matchesByName({ Quercus: 'Quercus' });
    mockSearchSpecies.mockResolvedValue(emptyPage);

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({
      genus: 'Quercus',
      datasetKey: 'e1c3be64-2799-4342-8312-49d076993132',
    });
    await gbifSearchSpecies.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('datasetKey');
    expect(notice).toContain('genus');
  });

  it('keeps the plain empty-result notice when no taxon scope was applied', async () => {
    mockSearchSpecies.mockResolvedValue(emptyPage);

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({
      q: 'nothing',
      datasetKey: 'e1c3be64-2799-4342-8312-49d076993132',
    });
    await gbifSearchSpecies.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toContain('No taxa matched the query');
  });

  it('passes datasetKey to the service', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [],
      count: 0,
      offset: 0,
      limit: 20,
      endOfRecords: true,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({
      q: 'Aves',
      datasetKey: '7ddf754f-d193-4cc9-b351-99906754a03b',
    });
    await gbifSearchSpecies.handler(input, ctx);

    expect(mockSearchSpecies).toHaveBeenCalledWith(
      expect.objectContaining({ datasetKey: '7ddf754f-d193-4cc9-b351-99906754a03b' }),
      ctx,
    );
  });

  /** Omitting the field is still how a caller searches the whole backbone. */
  it('defaults datasetKey to the GBIF backbone when not provided', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [],
      count: 4972,
      offset: 0,
      limit: 20,
      endOfRecords: false,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    await gbifSearchSpecies.handler(gbifSearchSpecies.input.parse({ q: 'Aves' }), ctx);

    expect(mockSearchSpecies).toHaveBeenCalledWith(
      expect.objectContaining({ datasetKey: 'd7dddbf4-2cf0-4f39-9b2a-bb099caae36c' }),
      ctx,
    );
  });

  it('preserves explicit checklist usage, mapping and provenance through output parsing and text', async () => {
    mockSearchSpecies.mockResolvedValue({
      ...emptyPage,
      count: 1,
      results: [
        {
          key: 206097493,
          nubKey: 2878688,
          datasetKey: '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed',
          canonicalName: 'Quercus robur',
        },
      ],
    });
    const result = await runToolContract(gbifSearchSpecies, {
      q: 'Quercus robur',
      datasetKey: '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed',
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      taxa: [
        { key: 206097493, nubKey: 2878688, datasetKey: '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed' },
      ],
    });
    expect(required(mockSearchSpecies.mock.calls[0])[0].datasetKey).toBe(
      '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed',
    );
    const text = JSON.stringify(result.content);
    for (const value of ['206097493', '2878688', '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed'])
      expect(text).toContain(value);
  });

  it.each([
    undefined,
    'd7dddbf4-2cf0-4f39-9b2a-bb099caae36c',
    'D7DDDBF4-2CF0-4F39-9B2A-BB099CAAE36C',
  ])('keeps backbone empty-scope guidance honest for datasetKey %s', async (datasetKey) => {
    matchesByName({ Quercus: 'Quercus' });
    mockSearchSpecies.mockResolvedValue(emptyPage);
    const result = await runToolContract(gbifSearchSpecies, { genus: 'Quercus', datasetKey });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.notice).toContain('No taxa matched the query');
    expect(JSON.stringify(result.content)).not.toContain('another checklist');
  });

  it.each(['\t', '   '])('rejects q "%s" instead of browsing the whole backbone', async (blank) => {
    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({ q: blank });
    expect(input.q).toBe(blank);

    const err = await Promise.resolve(gbifSearchSpecies.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toMatchObject({ data: { reason: 'invalid_filter' } });
    expect((err as Error).message).toContain('q');
    expect(mockSearchSpecies).not.toHaveBeenCalled();
  });

  /** Omitting the field is still how a caller browses without a name term. */
  it('omits q when not provided', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [],
      count: 558589,
      offset: 0,
      limit: 20,
      endOfRecords: false,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    await gbifSearchSpecies.handler(gbifSearchSpecies.input.parse({ rank: 'FAMILY' }), ctx);

    expect(mockSearchSpecies).toHaveBeenCalledWith(
      expect.not.objectContaining({ q: expect.anything() }),
      ctx,
    );
  });

  it('uses the default backbone for an empty datasetKey while preserving the name query', async () => {
    mockSearchSpecies.mockResolvedValue(emptyPage);
    const result = await runToolContract(gbifSearchSpecies, { q: 'Aves', datasetKey: '' });
    expect(result.isError).not.toBe(true);
    expect(mockSearchSpecies.mock.calls[0]?.[0]).toMatchObject({ q: 'Aves' });
    expect(mockSearchSpecies.mock.calls[0]?.[0]).toHaveProperty(
      'datasetKey',
      'd7dddbf4-2cf0-4f39-9b2a-bb099caae36c',
    );
  });

  it('handles sparse taxon records', async () => {
    mockSearchSpecies.mockResolvedValue({
      results: [{ key: 999 }],
      count: 1,
      offset: 0,
      limit: 1,
      endOfRecords: true,
    });

    const ctx = createMockContext({ errors: gbifSearchSpecies.errors });
    const input = gbifSearchSpecies.input.parse({});
    const result = await gbifSearchSpecies.handler(input, ctx);

    expect(required(result.taxa[0]).key).toBe(999);
    expect(required(result.taxa[0]).canonicalName).toBeUndefined();
    expect(required(result.taxa[0]).extinct).toBeUndefined();
  });

  it('formats output with key fields', () => {
    const output = {
      taxa: [
        {
          key: 5231190,
          canonicalName: 'Parus major',
          scientificName: 'Parus major Linnaeus, 1758',
          rank: 'SPECIES',
          taxonomicStatus: 'ACCEPTED',
          vernacularName: 'Great Tit',
          kingdom: 'Animalia',
          numOccurrences: 5000000,
        },
      ],
    };
    const blocks = gbifSearchSpecies.format!(output);
    const text = firstText(blocks);
    expect(text).toContain('5231190');
    expect(text).toContain('Parus major');
    expect(text).toContain('Great Tit');
  });

  /**
   * #39 — GBIF leaves canonicalName null on backbone entries whose names are not
   * parseable binomials (live: q=Coleoptera&rank=FAMILY returns key 220425367 with
   * scientificName "unclassified Coleoptera" and canonicalName null).
   */
  it('falls back to scientificName instead of printing Unknown (issue #39)', () => {
    const blocks = gbifSearchSpecies.format!({
      taxa: [{ key: 220425367, scientificName: 'unclassified Coleoptera', rank: 'FAMILY' }],
    });
    const text = firstText(blocks);

    expect(text).toContain('unclassified Coleoptera');
    expect(text).not.toContain('Unknown');
  });

  it('still prints Unknown when GBIF supplies no name at all', () => {
    const blocks = gbifSearchSpecies.format!({ taxa: [{ key: 999 }] });
    const text = firstText(blocks);

    expect(text).toContain('Unknown');
  });

  /**
   * On a checklist row the count is that checklist's, not the backbone's, and it counts
   * every descendant rather than only direct children — the reading gbif_get_species
   * already gives the same field.
   */
  it('describes numDescendants as gbif_get_species does, with no backbone or children claim', () => {
    const description =
      gbifSearchSpecies.output.shape.taxa.element.shape.numDescendants.description;
    expect(description).toBe('Count of descendant taxa under this taxon in its source checklist.');
    expect(gbifGetSpecies.output.shape.numDescendants.description).toBe(
      `${description} A deleted usage can retain a historical count.`,
    );
  });

  /**
   * #74 — `/species/search` sends `numOccurrences: 0` on every row as a placeholder
   * (Puma concolor reads 0 against a 31,853-record count), and carries common names
   * only in `vernacularNames[]`, leaving the singular field unset.
   */
  describe('row counts and common names (#74)', () => {
    it('drops the placeholder zero count and names the row from its English entries on both surfaces', async () => {
      mockSearchSpecies.mockResolvedValue({ ...emptyPage, count: 1, results: [PUMA_ROW] });

      const result = await runToolContract(gbifSearchSpecies, {
        q: 'Puma concolor',
        rank: 'SPECIES',
        limit: 1,
      });

      expect(result.isError).not.toBe(true);
      const taxon = required(gbifSearchSpecies.output.parse(result.structuredContent).taxa[0]);
      expect(taxon).not.toHaveProperty('numOccurrences');
      // q is the row's own name, so the first English entry names the row.
      expect(taxon.vernacularName).toBe('Red Tiger');
      expect(taxon.numDescendants).toBe(7);
      const text = JSON.stringify(result.content);
      expect(text).not.toContain('Occurrences');
      expect(text).toContain('**Common name:** Red Tiger');
    });

    it('keeps a positive count and drops zero or missing ones row by row within one page', async () => {
      mockSearchSpecies.mockResolvedValue({
        ...emptyPage,
        count: 3,
        results: [
          { key: 1, canonicalName: 'Zero', numOccurrences: 0 },
          { key: 2, canonicalName: 'Counted', numOccurrences: 31853 },
          { key: 3, canonicalName: 'Missing' },
        ],
      });

      const result = await runToolContract(gbifSearchSpecies, { q: 'a' });

      expect(result.isError).not.toBe(true);
      const { taxa } = gbifSearchSpecies.output.parse(result.structuredContent);
      expect(taxa.map((t) => t.key)).toEqual([1, 2, 3]);
      expect(taxa[0]).not.toHaveProperty('numOccurrences');
      expect(required(taxa[1]).numOccurrences).toBe(31853);
      expect(taxa[2]).not.toHaveProperty('numOccurrences');
      const text = JSON.stringify(result.content);
      expect(text).toContain('**Occurrences:** 31853');
      expect(text.match(/Occurrences/g)).toHaveLength(1);
    });

    it.each([
      {
        shape: 'q contained in the second English entry',
        q: 'great tit',
        row: { vernacularNames: TIT_NAMES },
        expected: 'Southern Great Tit',
      },
      {
        shape: 'no q',
        q: undefined,
        row: { vernacularNames: TIT_NAMES },
        expected: 'Cinereous Tit',
      },
      {
        shape: 'q in another letter case and with surrounding spaces',
        q: '  GREAT TIT ',
        row: {
          vernacularNames: [
            { vernacularName: 'Cinereous Tit', language: 'eng' },
            { vernacularName: 'Sardinian great tit', language: 'eng' },
          ],
        },
        expected: 'Sardinian great tit',
      },
      {
        shape: 'q in no English entry',
        q: 'Parus',
        row: { vernacularNames: TIT_NAMES },
        expected: 'Cinereous Tit',
      },
      {
        shape: 'only non-English and language-less entries, one containing q',
        q: 'great tit',
        row: { vernacularNames: TIT_NAMES.slice(0, 2) },
        expected: undefined,
      },
      {
        shape: 'a singular name upstream beside an English entry that contains q',
        q: 'southern',
        row: { vernacularName: 'Great Tit', vernacularNames: TIT_NAMES },
        expected: 'Great Tit',
      },
      {
        shape: 'an empty vernacularNames array',
        q: 'tit',
        row: { vernacularNames: [] },
        expected: undefined,
      },
      { shape: 'no vernacularNames field', q: 'tit', row: {}, expected: undefined },
      /**
       * A scientific-name query must not pick a scientific name GBIF tags `eng`: when q
       * is part of the row's own name, the q-match step is skipped.
       */
      {
        shape: "q equal to the row's canonical name",
        q: 'Lynx pardinus',
        row: {
          canonicalName: 'Lynx pardinus',
          scientificName: 'Lynx pardinus (Temminck, 1827)',
          vernacularNames: LYNX_NAMES,
        },
        expected: 'Iberian lynx',
      },
      {
        shape: "q a prefix of a subspecies row's canonical name, in another case and spacing",
        q: ' lynx PARDINUS ',
        row: {
          canonicalName: 'Lynx pardinus pardinus',
          scientificName: 'Lynx pardinus pardinus',
          rank: 'SUBSPECIES',
          vernacularNames: LYNX_NAMES,
        },
        expected: 'Iberian lynx',
      },
      {
        shape: 'a genus-only q the first English entry already contains',
        q: 'Lynx',
        row: {
          canonicalName: 'Lynx pardinus',
          scientificName: 'Lynx pardinus (Temminck, 1827)',
          vernacularNames: LYNX_NAMES,
        },
        expected: 'Iberian lynx',
      },
      {
        shape: 'a genus-only q a later English entry contains',
        q: 'Puma',
        row: {
          canonicalName: PUMA_ROW.canonicalName,
          scientificName: PUMA_ROW.scientificName,
          vernacularNames: PUMA_ROW.vernacularNames,
        },
        expected: 'Red Tiger',
      },
      {
        shape: 'q in the scientificName of a row with no canonicalName',
        q: 'great tit',
        row: {
          canonicalName: undefined,
          scientificName: 'Great tit siadenovirus A',
          vernacularNames: [
            { vernacularName: 'Siadenovirus', language: 'eng' },
            { vernacularName: 'Great tit siadenovirus', language: 'eng' },
          ],
        },
        expected: 'Siadenovirus',
      },
    ])('names the row from $shape', async ({ q, row, expected }) => {
      mockSearchSpecies.mockResolvedValue({
        ...emptyPage,
        count: 1,
        results: [{ key: 9705453, canonicalName: 'Parus major', ...row }],
      });

      const result = await runToolContract(gbifSearchSpecies, q === undefined ? {} : { q });

      expect(result.isError).not.toBe(true);
      const taxon = required(gbifSearchSpecies.output.parse(result.structuredContent).taxa[0]);
      expect(taxon.vernacularName).toBe(expected);
      const text = JSON.stringify(result.content);
      if (expected === undefined) expect(text).not.toContain('Common name');
      else expect(text).toContain(`**Common name:** ${expected}`);
    });

    it('renders a common name literally in content[] and verbatim in structuredContent', async () => {
      mockSearchSpecies.mockResolvedValue({
        ...emptyPage,
        count: 1,
        results: [{ key: 1, vernacularName: 'Great *tit* [x](y) <b>' }],
      });

      const result = await runToolContract(gbifSearchSpecies, {});

      expect(result.structuredContent).toMatchObject({
        taxa: [{ vernacularName: 'Great *tit* [x](y) <b>' }],
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('Great &#42;tit&#42; &#91;x&#93;&#40;y&#41; &#60;b&#62;');
      expect(text).not.toContain('*tit*');
    });

    it("states the own-name skip in vernacularName's description and no measured count in q's", () => {
      const vernacular = gbifSearchSpecies.output.shape.taxa.element.shape.vernacularName;
      expect(vernacular.description).toMatch(/canonicalName or scientificName/);
      expect(gbifSearchSpecies.input.shape.q.description).toContain('the whole name index');
      expect(gbifSearchSpecies.input.shape.q.description).not.toMatch(/\d,\d{3}/);
    });

    it('keeps both keys optional in the output schema', () => {
      const item = gbifSearchSpecies.output.shape.taxa.element;
      expect(item.shape).toHaveProperty('numOccurrences');
      expect(item.shape).toHaveProperty('vernacularName');
      expect(gbifSearchSpecies.output.safeParse({ taxa: [{}] }).success).toBe(true);
    });
  });

  /**
   * #75 — `limit` and `offset` were `z.number()`, so a fraction reached GBIF, which
   * replaces a fractional value with its default (20 rows from offset 0) and answers
   * 200, so the wrong page came back as a success.
   */
  describe('integer paging inputs (#75)', () => {
    it('advertises limit and offset as integers with their bounds and defaults', () => {
      const { properties } = advertisedInput(gbifSearchSpecies);
      expect(properties.limit).toMatchObject({
        type: 'integer',
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER,
        default: 20,
      });
      expect(properties.offset).toMatchObject({
        type: 'integer',
        minimum: 0,
        maximum: Number.MAX_SAFE_INTEGER,
        default: 0,
      });
    });

    it.each([
      { field: 'limit', args: { limit: 2.5 } },
      { field: 'offset', args: { offset: 1.5 } },
      { field: 'limit', args: { limit: 1000.5 } },
      { field: 'limit', args: { limit: 0 } },
      { field: 'offset', args: { offset: -1 } },
    ])('rejects $args at the schema before any request', async ({ field, args }) => {
      const result = await runToolContract(gbifSearchSpecies, { genus: 'Quercus', ...args });

      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_arguments' },
      });
      expect(JSON.stringify(result.content)).toContain(field);
      expect(mockMatchSpecies).not.toHaveBeenCalled();
      expect(mockSearchSpecies).not.toHaveBeenCalled();
    });

    it('sends the boundary integers unchanged', async () => {
      mockSearchSpecies.mockResolvedValue(emptyPage);

      const result = await runToolContract(gbifSearchSpecies, { limit: 1, offset: 0 });

      expect(result.isError).not.toBe(true);
      expect(required(mockSearchSpecies.mock.calls[0])[0]).toMatchObject({ limit: 1, offset: 0 });
    });

    it('holds the integer constraint with read-limit clamping off', async () => {
      vi.stubEnv('GBIF_CLAMP_READ_LIMITS', 'false');
      vi.resetModules();
      try {
        const { gbifSearchSpecies: strict } = await import(
          '@/mcp-server/tools/definitions/gbif-search-species.tool.js'
        );
        expect(strict.input.safeParse({ limit: 1000 }).success).toBe(true);
        expect(strict.input.safeParse({ limit: 1001 }).success).toBe(false);
        expect(strict.input.safeParse({ limit: 999.5 }).success).toBe(false);
        expect(strict.input.safeParse({ offset: 0.5 }).success).toBe(false);
        expect(advertisedInput(strict).properties.limit).toMatchObject({
          type: 'integer',
          minimum: 1,
          maximum: 1000,
        });
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    });
  });

  /**
   * #84 — `/species/search` serves `offset + limit` up to 100,000 under any query,
   * scope, or checklist. A larger sum answers HTTP 500, which the service retried
   * before failing, and an offset of 100,000 or more answers 400, which surfaced as
   * invalid_filter with the blank-filter hint. The sum is checked before any request
   * now, the kingdom/family/genus lookups included, and a match larger than the
   * ceiling says so on every page.
   */
  describe('offset ceiling (#84)', () => {
    const declaredRecovery = () =>
      gbifSearchSpecies.errors?.find((e) => e.reason === 'pagination_cap_exceeded')?.recovery;

    /** One `/species/search` page in the live shape of a Plantae browse. */
    const page = (overrides: Record<string, unknown> = {}) => ({
      results: [{ key: 2877951, canonicalName: 'Quercus', rank: 'GENUS' }],
      count: 2101916,
      offset: 0,
      limit: 20,
      endOfRecords: false,
      ...overrides,
    });

    it.each([
      [99_980, 20],
      [99_999, 1],
    ])('sends offset %i + limit %i, a sum at the ceiling', async (offset, limit) => {
      mockSearchSpecies.mockResolvedValue(page({ offset, limit }));

      const result = await runToolContract(gbifSearchSpecies, { offset, limit });

      expect(result.isError).not.toBe(true);
      expect(mockSearchSpecies).toHaveBeenCalledTimes(1);
      expect(required(mockSearchSpecies.mock.calls[0])[0]).toMatchObject({ offset, limit });
    });

    it.each([
      { offset: 99_981, limit: 20, scope: {} },
      { offset: 99_990, limit: 20, scope: { kingdom: 'Plantae' } },
      {
        offset: 100_000,
        limit: 1,
        scope: { kingdom: 'Plantae', family: 'Fagaceae', genus: 'Quercus' },
      },
      { offset: 100_000, limit: 20, scope: { q: 'Quercus robur', rank: 'SPECIES' } },
    ])(
      'refuses offset $offset + limit $limit with scope $scope before any lookup or search',
      async ({ offset, limit, scope }) => {
        matchesByName({ Plantae: 'Plantae', Fagaceae: 'Fagaceae', Quercus: 'Quercus' });
        mockSearchSpecies.mockResolvedValue(page({ offset, limit }));

        const result = await runToolContract(gbifSearchSpecies, { ...scope, offset, limit });

        expect(result.isError).toBe(true);
        expect(result.structuredContent?.error).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'pagination_cap_exceeded', recovery: { hint: declaredRecovery() } },
        });
        const text = JSON.stringify(result.content);
        expect(text).toContain(`offset + limit (${offset + limit}) exceeds 100,000`);
        expect(text).toContain('gbif_get_species_children');
        expect(mockMatchSpecies).not.toHaveBeenCalled();
        expect(mockSearchSpecies).not.toHaveBeenCalled();
      },
    );

    it('declares a recovery that names the ceiling and only routes this tool can take', () => {
      const recovery = declaredRecovery() ?? '';
      expect(recovery).toContain('100,000');
      expect(recovery).toContain('gbif_get_species_children');
      const inputs = Object.keys(gbifSearchSpecies.input.shape);
      for (const field of ['kingdom', 'family', 'genus', 'rank', 'status', 'isExtinct', 'q']) {
        expect(recovery).toContain(field);
        expect(inputs).toContain(field);
      }
      expect(
        gbifSearchSpecies.errors?.find((e) => e.reason === 'pagination_cap_exceeded')?.code,
      ).toBe(JsonRpcErrorCode.ValidationError);
    });

    it('states the ceiling in the tool, offset, and notice descriptions', () => {
      expect(gbifSearchSpecies.description).toContain('100,000');
      expect(gbifSearchSpecies.input.shape.offset.description).toContain('100,000');
      expect(gbifSearchSpecies.enrichment?.notice?.description).toContain('100,000');
    });

    /** Step 1 of #84: a scoped browse one page short of the ceiling, 2,101,916 names deep. */
    it('names the ceiling and the narrowing route on a match deeper than it, on both surfaces', async () => {
      matchesByName({ Plantae: 'Plantae' });
      mockSearchSpecies.mockResolvedValue(page({ offset: 99_980 }));

      const result = await runToolContract(gbifSearchSpecies, {
        kingdom: 'Plantae',
        offset: 99_980,
        limit: 20,
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        totalCount: 2101916,
        offset: 99_980,
        endOfRecords: false,
        taxonScope: expect.stringContaining('key 6'),
      });
      const notice = result.structuredContent?.notice as string;
      for (const text of ['2,101,916', '100,000', 'family', 'genus', 'gbif_get_species_children'])
        expect(notice).toContain(text);
      const content = JSON.stringify(result.content);
      expect(content).toContain('2,101,916 taxa match');
      expect(content).toContain('gbif_get_species_children');
    });

    it.each([
      [100_000, false],
      [100_001, true],
    ])('carries the ceiling notice at totalCount %i: %s', async (count, expected) => {
      mockSearchSpecies.mockResolvedValue(page({ count }));

      const result = await runToolContract(gbifSearchSpecies, {});

      expect(result.isError).not.toBe(true);
      const notice = result.structuredContent?.notice as string | undefined;
      if (expected) {
        expect(notice).toContain(`${count.toLocaleString('en-US')} taxa match`);
        expect(JSON.stringify(result.content)).toContain('100,000');
      } else {
        expect(notice).toBeUndefined();
        expect(JSON.stringify(result.content)).not.toContain('100,000');
      }
    });

    it('joins the ceiling notice with the clamp notice in one notice', async () => {
      mockSearchSpecies.mockResolvedValue(page({ limit: 1000 }));

      const result = await runToolContract(gbifSearchSpecies, { limit: 1001 });

      expect(result.isError).not.toBe(true);
      const notice = result.structuredContent?.notice as string;
      expect(notice).toContain('limit requested 1001; applied 1000.');
      expect(notice).toContain('2,101,916 taxa match');
      const content = JSON.stringify(result.content);
      expect(content).toContain('limit requested 1001; applied 1000.');
      expect(content).toContain('2,101,916 taxa match');
      expect(required(mockSearchSpecies.mock.calls[0])[0]).toMatchObject({ limit: 1000 });
    });

    /** A past-end page under the ceiling is still served, with the existing past-end notice. */
    it('serves a past-end page under the ceiling with the past-end notice only', async () => {
      mockSearchSpecies.mockResolvedValue(
        page({ results: [], count: 714, offset: 99_980, endOfRecords: true }),
      );

      const result = await runToolContract(gbifSearchSpecies, {
        q: 'Quercus robur',
        offset: 99_980,
        limit: 20,
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.notice).toBe(
        'Offset 99980 exceeds totalCount (714). Reset offset to 0 or reduce it below 714 to page through results.',
      );
      expect(required(mockSearchSpecies.mock.calls[0])[0]).toMatchObject({
        offset: 99_980,
        limit: 20,
      });
    });
  });

  /**
   * #96 — listing a genus's accepted species is the standard checklist question, and
   * without a status filter a caller pages every row and filters taxonomicStatus
   * itself: live, genus Quercus at rank SPECIES holds 3,132 names of which 966 are
   * ACCEPTED. `/species/search` takes `status` repeated and OR-s the values.
   */
  describe('taxonomic status filter (#96)', () => {
    const BACKBONE = 'd7dddbf4-2cf0-4f39-9b2a-bb099caae36c';
    const QUERCUS_ROBUR = {
      key: 2878688,
      nubKey: 2878688,
      datasetKey: BACKBONE,
      scientificName: 'Quercus robur L.',
      canonicalName: 'Quercus robur',
      rank: 'SPECIES',
      taxonomicStatus: 'ACCEPTED',
      kingdom: 'Plantae',
      family: 'Fagaceae',
      genus: 'Quercus',
      numDescendants: 3,
      numOccurrences: 0,
    };
    const quercusPage = (count: number) => ({
      results: [QUERCUS_ROBUR],
      count,
      offset: 0,
      limit: 20,
      endOfRecords: false,
    });

    /** Omitted, the request and both response surfaces are what they were before the filter. */
    it('sends and answers exactly as before when status is omitted', async () => {
      matchesByName({ Quercus: 'Quercus' });
      mockSearchSpecies.mockResolvedValue(quercusPage(3132));

      const result = await runToolContract(gbifSearchSpecies, {
        genus: 'Quercus',
        rank: 'SPECIES',
      });

      expect(required(mockSearchSpecies.mock.calls[0])[0]).toStrictEqual({
        rank: 'SPECIES',
        higherTaxonKey: 2877951,
        datasetKey: BACKBONE,
        limit: 20,
        offset: 0,
      });
      expect(JSON.parse(JSON.stringify(result.structuredContent))).toStrictEqual({
        taxa: [
          {
            key: 2878688,
            datasetKey: BACKBONE,
            nubKey: 2878688,
            scientificName: 'Quercus robur L.',
            canonicalName: 'Quercus robur',
            rank: 'SPECIES',
            taxonomicStatus: 'ACCEPTED',
            kingdom: 'Plantae',
            family: 'Fagaceae',
            genus: 'Quercus',
            numDescendants: 3,
          },
        ],
        totalCount: 3132,
        offset: 0,
        limit: 20,
        endOfRecords: false,
        taxonScope: 'genus "Quercus" scoped the search to backbone taxon Quercus (key 2877951).',
      });
      expect(result.content).toStrictEqual([
        {
          type: 'text',
          text: [
            '**Results:** 1',
            '\n## Quercus robur [Quercus robur L.]',
            '**Taxon usage key:** 2878688',
            `**Dataset key:** ${BACKBONE}`,
            '**Backbone key:** 2878688',
            '**Rank:** SPECIES',
            '**Status:** ACCEPTED',
            '**Classification:** Kingdom: Plantae › Family: Fagaceae › Genus: Quercus',
            '**Descendants:** 3',
          ].join('\n'),
        },
        {
          type: 'text',
          text: '\n\n**totalCount:** 3132\n**offset:** 0\n**limit:** 20\n**endOfRecords:** false\n**taxonScope:** `genus "Quercus" scoped the search to backbone taxon Quercus (key 2877951).`',
        },
      ]);
    });

    it('forwards status beside the scope and echoes it under its own key on both surfaces', async () => {
      matchesByName({ Quercus: 'Quercus' });
      mockSearchSpecies.mockResolvedValue(quercusPage(966));

      const result = await runToolContract(gbifSearchSpecies, {
        genus: 'Quercus',
        rank: 'SPECIES',
        status: ['ACCEPTED'],
      });

      expect(result.isError).not.toBe(true);
      expect(required(mockSearchSpecies.mock.calls[0])[0]).toMatchObject({
        rank: 'SPECIES',
        higherTaxonKey: 2877951,
        status: ['ACCEPTED'],
      });
      expect(result.structuredContent).toMatchObject({
        totalCount: 966,
        status: ['ACCEPTED'],
        taxonScope: 'genus "Quercus" scoped the search to backbone taxon Quercus (key 2877951).',
      });
      const trailer = result.content?.at(-1);
      expect(trailer?.type === 'text' && trailer.text).toContain('**status:** ["ACCEPTED"]');
    });

    /** GBIF OR-s repeated values: ACCEPTED plus DOUBTFUL returns 1,146 on the scope above, the sum of the two. */
    it('sends several statuses together, alongside q and a checklist datasetKey', async () => {
      mockSearchSpecies.mockResolvedValue(quercusPage(1146));

      const result = await runToolContract(gbifSearchSpecies, {
        q: 'Quercus',
        datasetKey: 'e1c3be64-2799-4342-8312-49d076993132',
        status: ['ACCEPTED', 'DOUBTFUL'],
      });

      expect(result.isError).not.toBe(true);
      expect(required(mockSearchSpecies.mock.calls[0])[0]).toMatchObject({
        q: 'Quercus',
        datasetKey: 'e1c3be64-2799-4342-8312-49d076993132',
        status: ['ACCEPTED', 'DOUBTFUL'],
      });
      expect(result.structuredContent?.status).toStrictEqual(['ACCEPTED', 'DOUBTFUL']);
      expect(JSON.stringify(result.content)).toContain('ACCEPTED\\",\\"DOUBTFUL');
    });

    it('accepts each status /species/search parses and keeps it through input parsing', () => {
      for (const status of [
        'ACCEPTED',
        'DOUBTFUL',
        'SYNONYM',
        'HETEROTYPIC_SYNONYM',
        'HOMOTYPIC_SYNONYM',
        'PROPARTE_SYNONYM',
        'MISAPPLIED',
      ]) {
        expect(gbifSearchSpecies.input.parse({ status: [status] }).status).toStrictEqual([status]);
      }
    });

    /**
     * `/species/search` answers anything outside its seven with HTTP 400 `Cannot parse
     * … into a known TaxonomicStatus` — AMBIGUOUS_SYNONYM and PROVISIONALLY_ACCEPTED
     * included, though `/enumeration/basic/TaxonomicStatus` lists both — and an empty
     * list would send no status at all. The schema stops each before any request.
     */
    it.each([
      [[]],
      [['AMBIGUOUS_SYNONYM']],
      [['PROVISIONALLY_ACCEPTED']],
      [['accepted']],
      [['ACCEPTED', 'UNKNOWN']],
      ['ACCEPTED'],
    ])('rejects status %j at the schema', (status) => {
      const parsed = gbifSearchSpecies.input.safeParse({ status });
      expect(parsed.success).toBe(false);
      // On the value itself, not as an undeclared key the strict input refuses.
      expect(parsed.error?.issues.map((i) => i.path[0])).toContain('status');
    });

    it('advertises status as a non-empty array of the seven statuses', () => {
      const status = advertisedInput(gbifSearchSpecies).properties.status as {
        type?: string;
        minItems?: number;
        items?: { enum?: string[] };
      };
      expect(status.type).toBe('array');
      expect(status.minItems).toBe(1);
      expect([...(status.items?.enum ?? [])].sort()).toStrictEqual([
        'ACCEPTED',
        'DOUBTFUL',
        'HETEROTYPIC_SYNONYM',
        'HOMOTYPIC_SYNONYM',
        'MISAPPLIED',
        'PROPARTE_SYNONYM',
        'SYNONYM',
      ]);
    });

    /** Live: SYNONYM alone returns 1,574 Quercus species and HETEROTYPIC_SYNONYM another 223. */
    it('says SYNONYM excludes the other synonym forms', () => {
      const description = gbifSearchSpecies.input.shape.status.description ?? '';
      for (const text of ['SYNONYM', 'heterotypic', 'homotypic', 'pro parte'])
        expect(description).toContain(text);
    });

    it('names status among the routes for an empty match', async () => {
      mockSearchSpecies.mockResolvedValue(emptyPage);

      const result = await runToolContract(gbifSearchSpecies, {
        q: 'Quercus',
        status: ['MISAPPLIED'],
      });

      expect(result.structuredContent?.notice).toContain('status');
      expect(JSON.stringify(result.content)).toContain('drop the rank or status filter');
    });

    it('names status among the narrowing routes past the ceiling', async () => {
      mockSearchSpecies.mockResolvedValue({
        ...emptyPage,
        results: [QUERCUS_ROBUR],
        count: 2101916,
      });

      const result = await runToolContract(gbifSearchSpecies, {});

      expect(result.structuredContent?.notice).toContain('rank, status, isExtinct, and q');
      expect(gbifSearchSpecies.input.shape.offset.description).toContain('status');
      expect(gbifSearchSpecies.description).toContain('status');
    });
  });
});
