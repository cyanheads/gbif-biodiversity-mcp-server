/**
 * @fileoverview Tests for gbif_occurrence_facets tool.
 * @module tests/tools/gbif-occurrence-facets.tool.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gbifCountOccurrences } from '@/mcp-server/tools/definitions/gbif-count-occurrences.tool.js';
import { gbifOccurrenceFacets } from '@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js';
import { gbifSearchOccurrences } from '@/mcp-server/tools/definitions/gbif-search-occurrences.tool.js';

vi.mock('@/services/gbif/gbif-service.js', () => ({
  getGbifService: vi.fn(),
}));

import { getGbifService } from '@/services/gbif/gbif-service.js';

describe('gbifOccurrenceFacets', () => {
  const mockGetOccurrenceFacets = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getGbifService).mockReturnValue({
      getOccurrenceFacets: mockGetOccurrenceFacets,
    } as never);
  });

  it.each([
    ['RECORDED_BY', 'recordedBy', '* 3', '&#42; 3'],
    ['INSTITUTION_CODE', 'institutionCode', 'a_b', 'a&#95;b'],
    ['STATE_PROVINCE', 'stateProvince', 'A &amp; B', 'A &#38;amp; B'],
  ])(
    'renders literal %s buckets and reapplies their raw values',
    async (facet, filter, name, markdown) => {
      mockGetOccurrenceFacets.mockResolvedValue({
        count: 4,
        facets: [{ field: facet, counts: [{ name, count: 4 }] }],
      });
      const result = await runToolContract(gbifOccurrenceFacets, { facet });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ counts: [{ name, count: 4 }] });
      expect(JSON.stringify(result.content)).toContain(`- **${markdown}**: 4 (100.0% of total)`);

      const counts = gbifOccurrenceFacets.output.parse(result.structuredContent).counts;
      await runToolContract(gbifOccurrenceFacets, { facet, [filter]: counts[0]?.name });
      expect(mockGetOccurrenceFacets).toHaveBeenLastCalledWith(
        expect.objectContaining({ [filter]: name }),
        expect.anything(),
      );
    },
  );

  it('keeps a GADM key verbatim while escaping its label', () => {
    const content = gbifOccurrenceFacets.format?.({
      facet: 'GADM_LEVEL_1_GID',
      totalOccurrences: 4,
      counts: [{ name: 'ESP.1_1', label: 'A *region* &amp; B', count: 4 }],
    });
    expect(JSON.stringify(content)).toContain(
      '- **ESP.1_1** — A &#42;region&#42; &#38;amp; B: 4 (100.0% of total)',
    );
  });

  it('returns facet counts ranked by count and enriches facetLimit', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 5000000,
      facets: [
        {
          field: 'COUNTRY',
          counts: [
            { name: 'GB', count: 1200000 },
            { name: 'DE', count: 900000 },
            { name: 'US', count: 750000 },
          ],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY', taxonKey: 5231190 });
    const result = await gbifOccurrenceFacets.handler(input, ctx);

    expect(result.facet).toBe('COUNTRY');
    expect(result.totalOccurrences).toBe(5000000);
    expect(result.counts).toHaveLength(3);
    expect(result.counts[0]).toEqual({ name: 'GB', count: 1200000 });
    expect(result.counts[1]).toEqual({ name: 'DE', count: 900000 });

    const enrichment = getEnrichment(ctx);
    expect(enrichment.facetLimit).toBe(10); // default
    expect(enrichment.facetOffset).toBe(0); // default
    // 3 counts < facetLimit 10, so nothing was capped and no truncation is disclosed.
    expect(enrichment.truncated).toBeUndefined();
    expect(enrichment.shown).toBeUndefined();
    expect(enrichment.cap).toBeUndefined();
    // The PRESENT default is announced, so a populated aggregation still carries a notice.
    expect(enrichment.occurrenceStatus).toBe('PRESENT');
    expect(enrichment.notice).toContain('Absence records');
  });

  it('enriches with notice when no facet data returned', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'YEAR' });
    const result = await gbifOccurrenceFacets.handler(input, ctx);

    expect(result.counts).toHaveLength(0);
    expect(result.totalOccurrences).toBe(0);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('No facet values returned');
  });

  it('preserves canonical country array members and publisher codes in the scope and request', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });
    const r = await runToolContract(gbifOccurrenceFacets, {
      facet: 'COUNTRY',
      country: ['AA', 'XK', 'XZ', 'ZZ'],
      publishingCountry: 'ZZ',
    });
    expect(r.isError).not.toBe(true);
    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining({ country: ['AA', 'XK', 'XZ', 'ZZ'], publishingCountry: 'ZZ' }),
      expect.anything(),
    );
    expect(r.structuredContent).toMatchObject({
      scope: { country: ['AA', 'XK', 'XZ', 'ZZ'], publishingCountry: 'ZZ' },
      notice: expect.not.stringContaining('Normalized'),
    });
  });

  it('describes IUCN category scope even on an empty facet page', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 250, facets: [] });
    const r = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      iucnRedListCategory: 'CR',
      facetOffset: 90,
    });
    const notice = r.structuredContent?.notice;
    expect(notice).toEqual(expect.stringContaining('synonym'));
    expect(notice).toEqual(expect.stringContaining('facetOffset 90'));
    expect(r.content).toContainEqual({ type: 'text', text: expect.stringContaining('synonym') });
  });

  it('normalizes each country and echoes effective codes with both response surfaces', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });
    const r = await runToolContract(gbifOccurrenceFacets, {
      facet: 'COUNTRY',
      country: ['Romania', 'ESP', 'pt', 'ZZ'],
      publishingCountry: 'romania',
    });
    expect(r.isError).not.toBe(true);
    const effective = { country: ['RO', 'ES', 'PT', 'ZZ'], publishingCountry: 'RO' };
    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining(effective),
      expect.anything(),
    );
    const notice = r.structuredContent?.notice;
    expect(r.structuredContent).toMatchObject({ scope: effective });
    expect(notice).toEqual(expect.stringContaining('Normalized country'));
    for (const code of ['RO', 'ES', 'PT']) expect(notice).toEqual(expect.stringContaining(code));
    expect(notice).toEqual(expect.stringContaining('Normalized publishingCountry'));
    expect(r.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('Normalized publishingCountry to RO'),
    });
  });

  it('case-insensitive facet field matching', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 100,
      facets: [
        {
          field: 'country', // lowercase from API
          counts: [{ name: 'SE', count: 100 }],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY' });
    const result = await gbifOccurrenceFacets.handler(input, ctx);

    expect(result.counts).toHaveLength(1);
    expect(result.counts[0].name).toBe('SE');
  });

  it('returns empty counts when facet field not present in response', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 50,
      facets: [{ field: 'YEAR', counts: [{ name: '2024', count: 50 }] }],
    });

    const ctx = createMockContext();
    // Ask for COUNTRY but response only has YEAR
    const input = gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY' });
    const result = await gbifOccurrenceFacets.handler(input, ctx);

    expect(result.counts).toHaveLength(0);
  });

  it('handles null name and count in facet entries', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 10,
      facets: [
        {
          field: 'YEAR',
          counts: [{ name: null, count: null }],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'YEAR' });
    const result = await gbifOccurrenceFacets.handler(input, ctx);

    expect(result.counts[0].name).toBe('');
    expect(result.counts[0].count).toBe(0);
  });

  it('formats output with facet name and counts', () => {
    const output = {
      facet: 'COUNTRY',
      totalOccurrences: 5000000,
      counts: [
        { name: 'GB', count: 1200000 },
        { name: 'DE', count: 900000 },
      ],
    };
    const blocks = gbifOccurrenceFacets.format!(output);
    const text = blocks[0].type === 'text' ? blocks[0].text : '';
    expect(text).toContain('COUNTRY');
    expect(text).toContain('5000000');
    expect(text).toContain('GB');
    expect(text).toContain('1,200,000');
    expect(text).toContain('DE');
  });

  it('formats empty counts without error', () => {
    const blocks = gbifOccurrenceFacets.format!({ facet: 'YEAR', totalOccurrences: 0, counts: [] });
    const text = blocks[0].type === 'text' ? blocks[0].text : '';
    expect(text).toContain('YEAR');
    expect(text).toContain('0');
    // #39: "Top 0 values" read as a defect rather than an empty result.
    expect(text).not.toMatch(/Top 0/i);
    expect(text).toMatch(/No facet values/i);
  });

  /**
   * #39 — the rendered values are the top facetLimit only at facetOffset 0. Live check:
   * COUNTRY on taxonKey 5219404 unpaged gives ZA, KE, TZ, BW, NA, BJ; facetOffset=3 with
   * facetLimit=3 returns BW, NA, BJ — ranks 4-6, which "Top 3 values" misdescribes.
   */
  it('does not claim the rendered values are the top N (issue #39)', () => {
    const blocks = gbifOccurrenceFacets.format!({
      facet: 'COUNTRY',
      totalOccurrences: 19078,
      counts: [
        { name: 'BW', count: 1401 },
        { name: 'NA', count: 861 },
        { name: 'BJ', count: 682 },
      ],
    });
    const text = blocks[0].type === 'text' ? blocks[0].text : '';

    expect(text).not.toMatch(/Top 3 values/i);
    expect(text).toMatch(/facetOffset/i);
    expect(text).toContain('BW');
  });

  // #10: percentages use totalOccurrences, not maxCount, and label is "% of total"
  it('formats percentages as share of total, not share of top', () => {
    const output = {
      facet: 'YEAR',
      totalOccurrences: 1609491,
      counts: [
        { name: '2025', count: 117329 },
        { name: '2006', count: 51955 },
      ],
    };
    const blocks = gbifOccurrenceFacets.format!(output);
    const text = blocks[0].type === 'text' ? blocks[0].text : '';
    // 117329 / 1609491 ≈ 7.3%, not 100%
    expect(text).not.toContain('100%');
    expect(text).toContain('% of total');
    expect(text).not.toContain('% of top');
    // 51955 / 1609491 ≈ 3.2%, not 44%
    expect(text).not.toContain('44%');
  });

  // #11: STATE_PROVINCE is a valid facet dimension
  it('accepts STATE_PROVINCE as a facet dimension', () => {
    expect(() => gbifOccurrenceFacets.input.parse({ facet: 'STATE_PROVINCE' })).not.toThrow();
  });

  /**
   * #33 — the facet enum lists sixteen dimensions and gives no way to tell which of
   * them partition a scope without loss. That distinction decides whether a caller
   * splitting an over-cap result set covers it or silently drops records, so it has
   * to sit in the schema a client reads from `tools/list`, not only in a doc.
   */
  it('names DATASET_KEY as the partition dimension in the facet schema', () => {
    const described = gbifOccurrenceFacets.input.shape.facet.description ?? '';
    expect(described).toContain('DATASET_KEY');
    expect(described).toContain('first cut');
    expect(described).toContain('no gap or overlap');
    expect(described).toContain('drops that record');
    expect(described).toMatch(/YEAR/);
    expect(described).toMatch(/occurrenceStatus/);
  });

  /**
   * BASIS_OF_RECORD and PUBLISHING_COUNTRY are gap-free too — both sum to the whole
   * index exactly — so claiming DATASET_KEY is the *only* exhaustive dimension is
   * false, and it steers a caller away from the two dimensions that actually work as
   * a second axis on a bucket still over the cap. What separates DATASET_KEY is
   * cardinality, not coverage.
   */
  it('does not claim DATASET_KEY is the only gap-free dimension', () => {
    const described = gbifOccurrenceFacets.input.shape.facet.description ?? '';
    expect(described).not.toMatch(/only DATASET_KEY/i);
    expect(described).toContain('BASIS_OF_RECORD');
    expect(described).toContain('PUBLISHING_COUNTRY');
  });

  it('points the tool description at partitioning for over-cap result sets', () => {
    expect(gbifOccurrenceFacets.description).toContain('100,001');
    expect(gbifOccurrenceFacets.description).toContain('DATASET_KEY');
  });

  /**
   * #77, #78 — the dimensions the GADM, institution, media, and collector filters take
   * their values from. Bucket names are live values on the Lynx pardinus scope
   * (taxonKey 2435261, PRESENT).
   */
  it.each([
    { facet: 'GADM_LEVEL_0_GID', name: 'ESP', count: 1054 },
    { facet: 'GADM_LEVEL_1_GID', name: 'ESP.1_1', count: 787 },
    { facet: 'GADM_LEVEL_2_GID', name: 'ESP.1.5_1', count: 362 },
    { facet: 'GADM_LEVEL_3_GID', name: 'ESP.1.5.5_1', count: 338 },
    { facet: 'INSTITUTION_CODE', name: 'icnf', count: 685 },
    { facet: 'MEDIA_TYPE', name: 'StillImage', count: 373 },
    { facet: 'RECORDED_BY', name: 'P. Sarmento', count: 673 },
  ])(
    'aggregates by $facet and returns its buckets on both surfaces',
    async ({ facet, name, count }) => {
      mockGetOccurrenceFacets.mockResolvedValue({
        count: 2263,
        facets: [{ field: facet, counts: [{ name, count }] }],
      });

      const result = await runToolContract(gbifOccurrenceFacets, { facet, taxonKey: 2435261 });

      expect(result.isError).not.toBe(true);
      expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
        expect.objectContaining({ facet, taxonKey: 2435261 }),
        expect.anything(),
      );
      expect(result.structuredContent).toMatchObject({ facet, counts: [{ name, count }] });
      expect(JSON.stringify(result.content)).toContain(name);
    },
  );

  /** GADM_GID ranks every level in one list, so a level-0 bucket and its own level-1 buckets double-count. */
  it('leaves GADM_GID out of the dimensions', () => {
    expect(gbifOccurrenceFacets.input.safeParse({ facet: 'GADM_GID' }).success).toBe(false);
  });

  // #25: datasetKey scopes the aggregation and is passed to the service
  it('passes datasetKey to the service', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 3112676,
      facets: [{ field: 'COUNTRY', counts: [{ name: 'GB', count: 815887 }] }],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'COUNTRY',
      taxonKey: 9705453,
      datasetKey: '4fa7b334-ce0d-4e88-aaae-2e0c138d049e',
    });
    await gbifOccurrenceFacets.handler(input, ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining({ datasetKey: '4fa7b334-ce0d-4e88-aaae-2e0c138d049e' }),
      ctx,
    );
  });

  it('omits datasetKey when not provided', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY' });
    await gbifOccurrenceFacets.handler(input, ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.not.objectContaining({ datasetKey: expect.anything() }),
      ctx,
    );
  });

  /**
   * #53 — the guard used to fire on a non-blank value, so an empty string cleared it
   * and the forward alike and the buckets partitioned everything. Measured on the
   * built server: `taxonKey=212` faceted by COUNTRY with `datasetKey: ""` totals
   * 2,351,689,943, identical to the same call with no datasetKey. Aggregates hide the
   * substitution better than a record list does — nothing in the buckets says which
   * scope they cover.
   */
  it('rejects an empty datasetKey instead of aggregating every dataset', async () => {
    const ctx = createMockContext({ errors: gbifOccurrenceFacets.errors });
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'COUNTRY',
      taxonKey: 212,
      datasetKey: '',
    });
    expect(input.datasetKey).toBe('');

    const err = await gbifOccurrenceFacets.handler(input, ctx).catch((e: unknown) => e);

    expect(err).toMatchObject({ data: { reason: 'invalid_filter' } });
    expect((err as Error).message).toContain('datasetKey');
    expect(mockGetOccurrenceFacets).not.toHaveBeenCalled();
  });

  /**
   * #49 — this tool ranks PUBLISHING_COUNTRY and STATE_PROVINCE buckets, so it has
   * to take them back as scope filters too, or a caller can drill one level and no
   * further. Verified live on taxonKey=212 + country=GB + PRESENT: scoping by
   * publishingCountry=US moves the aggregation's total from 60,290,950 to 1,548,928
   * and its BASIS_OF_RECORD buckets sum to the narrowed figure.
   */
  it('passes publishingCountry and stateProvince to the service', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 1548928,
      facets: [
        { field: 'BASIS_OF_RECORD', counts: [{ name: 'HUMAN_OBSERVATION', count: 1548000 }] },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'BASIS_OF_RECORD',
      taxonKey: 212,
      country: 'GB',
      publishingCountry: 'US',
      stateProvince: 'England',
    });
    await gbifOccurrenceFacets.handler(input, ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining({
        country: 'GB',
        publishingCountry: 'US',
        stateProvince: 'England',
      }),
      ctx,
    );
  });

  it('omits publishingCountry and stateProvince when not provided', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });

    const ctx = createMockContext();
    await gbifOccurrenceFacets.handler(gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY' }), ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.not.objectContaining({ publishingCountry: expect.anything() }),
      ctx,
    );
    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.not.objectContaining({ stateProvince: expect.anything() }),
      ctx,
    );
  });

  /**
   * #54 — the forward tested `?.trim()`, so a blank stateProvince was dropped and the
   * buckets partitioned the whole surrounding scope. Measured on the built server:
   * `taxonKey=212` + `country=GB` + `occurrenceStatus=PRESENT` faceted by COUNTRY
   * totals 47,672,439 under `stateProvince: "England"` and 60,290,950 under `""` or a
   * whitespace-only value, matching the omitted-field call bucket for bucket. An
   * aggregation hides the substitution better than a record list does — nothing in
   * the buckets says which scope they cover.
   */
  it.each(['', '   '])(
    'rejects stateProvince "%s" instead of aggregating the whole scope',
    async (blank) => {
      const ctx = createMockContext({ errors: gbifOccurrenceFacets.errors });
      const input = gbifOccurrenceFacets.input.parse({
        facet: 'COUNTRY',
        taxonKey: 212,
        country: 'GB',
        stateProvince: blank,
      });
      expect(input.stateProvince).toBe(blank);

      const err = await gbifOccurrenceFacets.handler(input, ctx).catch((e: unknown) => e);

      expect(err).toMatchObject({ data: { reason: 'invalid_filter' } });
      expect((err as Error).message).toContain('stateProvince');
      expect(mockGetOccurrenceFacets).not.toHaveBeenCalled();
    },
  );

  /** Omitting is still the way to aggregate across every year and everywhere. */
  it('omits year and geometry when not provided', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });

    const ctx = createMockContext({ errors: gbifOccurrenceFacets.errors });
    await gbifOccurrenceFacets.handler(gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY' }), ctx);

    const sent = mockGetOccurrenceFacets.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('year');
    expect(sent).not.toHaveProperty('geometry');
  });

  it.each([
    [{ publishingCountry: '840' }, 'publishingCountry'],
    [{ country: 'Britain' }, 'country'],
    [{ country: ['GB', 'UK'] }, 'country[1]'],
    [{ country: ['GB', ''] }, 'country[1]'],
  ])('rejects an unresolved country in %j locally', async (filters, field) => {
    const r = await runToolContract(gbifOccurrenceFacets, { facet: 'COUNTRY', ...filters });
    expect(r.structuredContent).toMatchObject({
      error: {
        message: expect.stringContaining(field),
        data: { reason: 'invalid_filter', recovery: { hint: expect.stringContaining('GBIF') } },
      },
    });
    expect(r.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('invalid_filter'),
    });
    expect(mockGetOccurrenceFacets).not.toHaveBeenCalled();
  });

  it.each([[[]], [['GB', 1]]])(
    'rejects a structurally invalid country filter %j',
    async (country) => {
      const r = await runToolContract(gbifOccurrenceFacets, { facet: 'COUNTRY', country });
      expect(r.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_arguments' } },
      });
      expect(mockGetOccurrenceFacets).not.toHaveBeenCalled();
    },
  );

  /**
   * The empty-facet notice alone says the scope may match nothing — which is true but
   * does not tell a caller that a verbatim, case-sensitive stateProvince is the
   * likeliest reason, nor where to get the exact string.
   */
  it('flags an empty aggregation under a stateProvince filter as possibly a misspelling', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'YEAR',
      taxonKey: 212,
      stateProvince: 'england',
    });
    await gbifOccurrenceFacets.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('england');
    expect(notice).toContain('STATE_PROVINCE');
    expect(notice).toMatch(/case-sensitive/i);
  });

  it('leaves the stateProvince guidance off an aggregation that matched', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 47672439,
      facets: [{ field: 'YEAR', counts: [{ name: '2024', count: 100 }] }],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'YEAR',
      taxonKey: 212,
      stateProvince: 'England',
    });
    await gbifOccurrenceFacets.handler(input, ctx);

    expect(getEnrichment(ctx).notice as string).not.toMatch(/case-sensitive/i);
  });

  /**
   * #49 — the partition guidance ruled PUBLISHING_COUNTRY out as a split axis on the
   * grounds that no occurrence tool could filter on it. That is no longer true, and
   * the facet description is the surface a model reads from `tools/list`.
   */
  it('no longer calls PUBLISHING_COUNTRY undrillable in the facet schema', () => {
    const described = gbifOccurrenceFacets.input.shape.facet.description ?? '';
    expect(described).not.toMatch(/only BASIS_OF_RECORD/i);
    expect(described).toMatch(/both have a matching filter/i);
    // STATE_PROVINCE is filterable now but still drops records, so it stays disqualified.
    expect(described).toMatch(/MONTH, STATE_PROVINCE, SPECIES_KEY, [^;]*lose records/);
  });

  it('keeps country and publishingCountry apart in both descriptions', () => {
    const country = gbifOccurrenceFacets.input.shape.country.description ?? '';
    const publishing = gbifOccurrenceFacets.input.shape.publishingCountry.description ?? '';
    expect(country).toContain('publishingCountry');
    expect(publishing).toContain('country');
    expect(publishing).toMatch(/published/i);
  });

  // #32: facetOffset pages past the first facetLimit values
  it('passes facetOffset to the service and echoes it in enrichment', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 3112676,
      facets: [
        {
          field: 'DATASET_KEY',
          counts: [
            { name: 'ds-4', count: 4000 },
            { name: 'ds-5', count: 3000 },
            { name: 'ds-6', count: 2000 },
          ],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'DATASET_KEY',
      facetLimit: 3,
      facetOffset: 3,
    });
    await gbifOccurrenceFacets.handler(input, ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining({ facetLimit: 4, facetOffset: 3 }),
      ctx,
    );
    expect(getEnrichment(ctx).facetOffset).toBe(3);
  });

  it('defaults facetOffset to 0 and passes it to the service', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'DATASET_KEY' });
    await gbifOccurrenceFacets.handler(input, ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining({ facetOffset: 0 }),
      ctx,
    );
  });

  it('discloses truncation when the lookahead proves another bucket exists', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 3112676,
      facets: [
        {
          field: 'DATASET_KEY',
          counts: [
            { name: 'ds-1', count: 9000 },
            { name: 'ds-2', count: 8000 },
            { name: 'ds-3', count: 7000 },
            { name: 'ds-4', count: 6000 },
          ],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'DATASET_KEY', facetLimit: 3 });
    await gbifOccurrenceFacets.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.shown).toBe(3);
    expect(enrichment.cap).toBe(3);
  });

  it('does not disclose truncation when the page is not full', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 100,
      facets: [{ field: 'DATASET_KEY', counts: [{ name: 'ds-1', count: 100 }] }],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'DATASET_KEY', facetLimit: 3 });
    await gbifOccurrenceFacets.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBeUndefined();
    expect(enrichment.shown).toBeUndefined();
    expect(enrichment.cap).toBeUndefined();
  });

  it('names the next facetOffset in the truncation notice, advanced past the current page', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 3112676,
      facets: [
        {
          field: 'DATASET_KEY',
          counts: [
            { name: 'ds-4', count: 6000 },
            { name: 'ds-5', count: 5000 },
            { name: 'ds-6', count: 4000 },
            { name: 'ds-7', count: 3000 },
          ],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'DATASET_KEY',
      facetLimit: 3,
      facetOffset: 3,
    });
    await gbifOccurrenceFacets.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    // Advanced by the page actually returned, not blindly by facetLimit.
    expect(enrichment.notice).toContain('facetOffset 6');
    expect(enrichment.notice).toContain('more remain');
  });

  /**
   * `ctx.enrich.truncated({ guidance })` and `ctx.enrich.notice()` write the same key on a
   * last-wins basis, so a full page must not cost the caller the occurrenceStatus scope
   * warning — the handler composes one notice and writes it once.
   */
  it('keeps the occurrenceStatus notice when the page is also truncated', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 3112676,
      facets: [
        {
          field: 'DATASET_KEY',
          counts: [
            { name: 'ds-1', count: 9000 },
            { name: 'ds-2', count: 8000 },
            { name: 'ds-3', count: 7000 },
          ],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'DATASET_KEY', facetLimit: 2 });
    await gbifOccurrenceFacets.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.notice).toContain('Absence records');
    expect(enrichment.notice).toContain('Showing 2 facet values');
  });

  it('does not disclose truncation on an empty page, and keeps the empty-result notice', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 0,
      facets: [{ field: 'DATASET_KEY', counts: [] }],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'DATASET_KEY', facetLimit: 3 });
    await gbifOccurrenceFacets.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    // 0 counts < facetLimit 3 — an empty page is proof of exhaustion, not truncation.
    expect(enrichment.truncated).toBeUndefined();
    expect(enrichment.notice).toContain('No facet values returned');
  });

  it.each([
    {
      kind: 'a caller cancellation',
      reason: new DOMException('The operation was aborted.', 'AbortError'),
    },
    { kind: 'a plain Error', reason: new Error('facet request failed') },
  ])('rethrows $kind from the facet request at the offset limit', async ({ reason }) => {
    mockGetOccurrenceFacets.mockRejectedValueOnce(reason);
    const ctx = createMockContext({ errors: gbifOccurrenceFacets.errors });
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'SPECIES_KEY',
      facetOffset: 10_000,
      facetLimit: 100,
    });

    await expect(gbifOccurrenceFacets.handler(input, ctx)).rejects.toBe(reason);
  });

  /** #76 — a label follows its key; a bucket without one renders exactly as before. */
  it('renders a label after its key, escaped as text, and nothing for an unlabeled bucket', () => {
    const blocks = gbifOccurrenceFacets.format!({
      facet: 'SPECIES_KEY',
      totalOccurrences: 60290950,
      counts: [
        { name: '2495455', count: 2130519, label: 'Columba palumbus' },
        { name: '9999999', count: 10, label: '_Parus_ #1 `major`' },
        { name: '2492462', count: 1842224 },
      ],
    });
    const text = blocks[0]?.type === 'text' ? blocks[0].text : '';

    expect(text).toContain('- **2495455** — Columba palumbus: 2,130,519 (3.5% of total)');
    expect(text).toContain('- **9999999** — &#95;Parus&#95; &#35;1 &#96;major&#96;: 10');
    expect(text).toContain('- **2492462**: 1,842,224 (3.1% of total)');
  });

  it('keeps includeLabels off unless asked, and says what it names and costs', () => {
    expect(gbifOccurrenceFacets.input.parse({ facet: 'SPECIES_KEY' }).includeLabels).toBe(false);
    const described = gbifOccurrenceFacets.input.shape.includeLabels.description ?? '';
    for (const text of [
      'KINGDOM_KEY',
      'PHYLUM_KEY',
      'CLASS_KEY',
      'ORDER_KEY',
      'FAMILY_KEY',
      'GENUS_KEY',
      'SPECIES_KEY',
      'DATASET_KEY',
      'canonicalName',
      'title',
      'facetLimit',
      '10 s',
      'notice',
    ])
      expect(described).toContain(text);
    expect(gbifOccurrenceFacets.description).toContain('includeLabels');
  });

  /** #88, #90 — the GADM dimensions gain labels, and the checklist picks the taxon lookup. */
  it('says includeLabels names GADM GIDs and picks the taxon lookup by checklistKey', () => {
    const includeLabels = gbifOccurrenceFacets.input.shape.includeLabels.description ?? '';
    for (const text of [
      'GADM_LEVEL_0_GID',
      'GADM_LEVEL_3_GID',
      'Catalogue of Life',
      'checklistKey',
    ])
      expect(includeLabels).toContain(text);
    expect(includeLabels).not.toContain('Every other dimension ignores it');
    const label = gbifOccurrenceFacets.output.shape.counts.element.shape.label.description ?? '';
    expect(label).toContain('GADM');
    expect(gbifOccurrenceFacets.description).toContain('GADM');
    expect(gbifOccurrenceFacets.input.shape.facet.description).toContain(
      'Under checklistKey 7ddf754f-d193-4cc9-b351-99906754a03b',
    );
  });

  /** An unresolved scientificName empties a query that also carries taxonKey, the key's records included. */
  it('says an empty aggregation under taxonKey and scientificName was emptied by the name', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 0,
      facets: [{ field: 'COUNTRY', counts: [] }],
    });
    const ctx = createMockContext();
    await gbifOccurrenceFacets.handler(
      gbifOccurrenceFacets.input.parse({
        facet: 'COUNTRY',
        taxonKey: 2435261,
        scientificName: 'Zzzz zzzz',
      }),
      ctx,
    );

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('scientificName "Zzzz zzzz" was applied beside taxonKey');
    expect(notice).toContain('the taxonKey records included');
    expect(notice).not.toMatch(/does not distinguish/);
  });

  it.each([gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets])(
    '$name says an unresolved scientificName empties its union with taxonKey',
    (tool) => {
      const described = tool.input.shape.scientificName.description ?? '';
      expect(described).toMatch(/union/);
      expect(described).toContain('a name GBIF cannot resolve');
      expect(described).toContain('the taxonKey records included');
    },
  );
});

/**
 * #36/#37 — two dimensions GBIF facets on but this tool did not offer, plus the
 * presence/absence scope that keeps the aggregation agreeing with
 * gbif_count_occurrences on the same filters.
 */
describe('gbifOccurrenceFacets occurrenceStatus and IUCN dimensions', () => {
  const mockGetOccurrenceFacets = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getGbifService).mockReturnValue({
      getOccurrenceFacets: mockGetOccurrenceFacets,
    } as never);
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });
  });

  it('accepts OCCURRENCE_STATUS and IUCN_RED_LIST_CATEGORY as dimensions', () => {
    expect(() => gbifOccurrenceFacets.input.parse({ facet: 'OCCURRENCE_STATUS' })).not.toThrow();
    expect(() =>
      gbifOccurrenceFacets.input.parse({ facet: 'IUCN_RED_LIST_CATEGORY' }),
    ).not.toThrow();
  });

  it('never calls a comma-less coordinate value a range in the invalid_filter recovery', () => {
    const recovery =
      gbifOccurrenceFacets.errors?.find((e) => e.reason === 'invalid_filter')?.recovery ?? '';
    expect(recovery).toContain('the coordinate ranges are "min,max"');
    expect(recovery).toContain('a value without a comma matches only that exact value');
    expect(recovery).not.toMatch(/coordinate ranges are a single value/);
  });

  it('names both occurrenceStatus spellings on the input and the echo', () => {
    const descriptions = [
      gbifOccurrenceFacets.input.shape.occurrenceStatus.description,
      gbifOccurrenceFacets.enrichment?.occurrenceStatus.description,
    ];
    for (const description of descriptions)
      for (const text of ['DETECTED', 'NOT_DETECTED', 'PRESENT', 'ABSENT'])
        expect(description).toContain(text);
  });

  it('scopes to PRESENT by default and announces it', async () => {
    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY', taxonKey: 5219404 });
    await gbifOccurrenceFacets.handler(input, ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining({ occurrenceStatus: 'PRESENT' }),
      ctx,
    );
    expect(getEnrichment(ctx).occurrenceStatus).toBe('PRESENT');
  });

  /**
   * The default would collapse an OCCURRENCE_STATUS aggregation to one bucket, so
   * ANY has to reach the service as an omitted parameter for the split to be
   * measurable in a single call.
   */
  it('omits the scope for ANY so both buckets are measurable in one call', async () => {
    mockGetOccurrenceFacets.mockResolvedValue({
      count: 2351582,
      facets: [
        {
          field: 'OCCURRENCE_STATUS',
          counts: [
            { name: 'ABSENT', count: 2351503 },
            { name: 'PRESENT', count: 79 },
          ],
        },
      ],
    });

    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'OCCURRENCE_STATUS',
      taxonKey: 2263005,
      occurrenceStatus: 'ANY',
    });
    const result = await gbifOccurrenceFacets.handler(input, ctx);

    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.not.objectContaining({ occurrenceStatus: expect.anything() }),
      ctx,
    );
    expect(result.counts).toHaveLength(2);
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('keeps the empty-facet guidance alongside the scope announcement', async () => {
    const ctx = createMockContext();
    const input = gbifOccurrenceFacets.input.parse({ facet: 'YEAR' });
    await gbifOccurrenceFacets.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('No facet values returned');
    expect(notice).toContain('Absence records');
  });

  it('passes iucnRedListCategory as a scope and omits it when unset', async () => {
    const ctx = createMockContext();
    await gbifOccurrenceFacets.handler(
      gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY', iucnRedListCategory: 'EN' }),
      ctx,
    );
    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.objectContaining({ iucnRedListCategory: 'EN' }),
      ctx,
    );

    vi.clearAllMocks();
    mockGetOccurrenceFacets.mockResolvedValue({ count: 0, facets: [] });
    const ctx2 = createMockContext();
    await gbifOccurrenceFacets.handler(
      gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY' }),
      ctx2,
    );
    expect(mockGetOccurrenceFacets).toHaveBeenCalledWith(
      expect.not.objectContaining({ iucnRedListCategory: expect.anything() }),
      ctx2,
    );
  });

  /**
   * GBIF answers an unrecognized category with a silent zero, so the enum is the
   * guard. NE is a bucket an IUCN_RED_LIST_CATEGORY facet returns, so it scopes.
   */
  it('rejects scope values GBIF would answer with a silent zero', () => {
    expect(() =>
      gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY', iucnRedListCategory: 'VULNERABLE' }),
    ).toThrow();
    expect(
      gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY', iucnRedListCategory: 'NE' })
        .iucnRedListCategory,
    ).toBe('NE');
    expect(() =>
      gbifOccurrenceFacets.input.parse({ facet: 'COUNTRY', occurrenceStatus: 'BOGUS' }),
    ).toThrow();
  });
});

/** Run the real service at GBIF's maximum facet start offset. */
describe('gbifOccurrenceFacets at the maximum start offset', () => {
  const config = {
    mcpServerName: 'gbif-biodiversity-mcp-server',
    mcpServerVersion: 'test',
  } as AppConfig;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { GbifService } = await vi.importActual<typeof import('@/services/gbif/gbif-service.js')>(
      '@/services/gbif/gbif-service.js',
    );
    vi.mocked(getGbifService).mockReturnValue(
      new GbifService(config, {} as StorageService, {
        baseUrl: 'https://api.gbif.org/v1',
        timeoutMs: 1000,
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Stubs fetch to answer every request with a fresh `respond()`. */
  function upstream(respond: () => Response) {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(respond()));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  /** A ranked SPECIES_KEY page of `length` buckets, as GBIF returns one. */
  function speciesPage(length: number) {
    return () =>
      new Response(
        JSON.stringify({
          count: 3767722046,
          facets: [
            {
              field: 'SPECIES_KEY',
              counts: Array.from({ length }, (_, i) => ({ name: String(6520000 + i), count: 43 })),
            },
          ],
        }),
      );
  }

  const emptyNotFound = () => new Response('', { status: 404, statusText: 'Not Found' });

  it.each([
    { facetOffset: 0, facetLimit: 10 },
    { facetOffset: 10_000, facetLimit: 1 },
  ])(
    'leaves an empty-body 404 at facetOffset $facetOffset with facetLimit $facetLimit, a bare NotFound',
    async ({ facetOffset, facetLimit }) => {
      const fetch = upstream(emptyNotFound);
      const result = await runToolContract(gbifOccurrenceFacets, {
        facet: 'SPECIES_KEY',
        facetOffset,
        facetLimit,
      });

      expect(result.isError).toBe(true);
      const error = result.structuredContent?.error as {
        code: number;
        message: string;
        data?: { reason?: string };
      };
      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.message).toBe('GBIF API returned HTTP 404 Not Found.');
      expect(error.data?.reason).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
      const sent = new URL(fetch.mock.calls[0]?.[0] as string).searchParams;
      expect(sent.get('facetOffset')).toBe(String(facetOffset));
      expect(sent.get('facetLimit')).toBe(String(facetLimit + 1));
    },
  );

  it('leaves a 404 with a body at the offset limit a bare NotFound', async () => {
    upstream(() => new Response('Not found', { status: 404, statusText: 'Not Found' }));
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetOffset: 10_000,
      facetLimit: 100,
    });

    expect(result.isError).toBe(true);
    const error = result.structuredContent?.error as { code: number; data?: { reason?: string } };
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data?.reason).toBeUndefined();
  });

  it.each([
    {
      status: 400,
      statusText: 'Bad Request',
      code: JsonRpcErrorCode.InvalidParams,
      reason: 'invalid_filter',
    },
    {
      status: 429,
      statusText: 'Too Many Requests',
      code: JsonRpcErrorCode.RateLimited,
      reason: undefined,
    },
    {
      status: 502,
      statusText: 'Bad Gateway',
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: undefined,
    },
  ])(
    'keeps an upstream $status at the maximum offset distinct from the local cap',
    async ({ status, statusText, code, reason }) => {
      vi.useFakeTimers();
      upstream(() => new Response('', { status, statusText }));
      const pending = runToolContract(gbifOccurrenceFacets, {
        facet: 'SPECIES_KEY',
        facetOffset: 10_000,
        facetLimit: 100,
      });
      // A 429 or 502 is retried with backoff first; the fake clock runs the waits.
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(result.isError).toBe(true);
      const error = result.structuredContent?.error as {
        code: number;
        message: string;
        data?: { reason?: string };
      };
      expect(error.code).toBe(code);
      expect(error.message).toContain(`GBIF API returned HTTP ${status} ${statusText}.`);
      expect(error.data?.reason).toBe(reason);
      const text = JSON.stringify(result.content);
      expect(text).toContain(`HTTP ${status} ${statusText}`);
      expect(text).not.toContain('pagination_cap_exceeded');
    },
  );

  it('returns the exhausted page when the maximum offset has no buckets', async () => {
    const fetch = upstream(
      () =>
        new Response(
          JSON.stringify({ count: 2269, facets: [{ field: 'SPECIES_KEY', counts: [] }] }),
        ),
    );
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      taxonKey: 2435261,
      facetOffset: 10_000,
      facetLimit: 100,
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.counts).toEqual([]);
    expect(result.structuredContent?.totalOccurrences).toBe(2269);
    expect(result.structuredContent?.truncated).toBeUndefined();
    const exhausted =
      'No facet values returned at facetOffset 10000. Reset facetOffset to 0 or reduce it to revisit earlier pages.';
    expect(result.structuredContent?.notice).toContain(exhausted);
    expect(JSON.stringify(result.content)).toContain(exhausted);
    const sent = new URL(fetch.mock.calls[0]?.[0] as string).searchParams;
    expect(sent.get('facetOffset')).toBe('10000');
    expect(sent.get('facetLimit')).toBe('101');
  });

  it('names the next facetOffset on a full page whose next page also fits inside the edge', async () => {
    upstream(speciesPage(101));
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetOffset: 9_799,
      facetLimit: 100,
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.truncated).toBe(true);
    const continuation =
      'Showing 100 facet values; more remain. Re-call with facetOffset 9899 for the next page.';
    expect(result.structuredContent?.notice).toContain(continuation);
    expect(JSON.stringify(result.content)).toContain(continuation);
  });

  it('says GBIF serves no later page when a full page at the offset limit has a lookahead', async () => {
    upstream(speciesPage(101));
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetOffset: 10_000,
      facetLimit: 100,
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.counts).toHaveLength(100);
    // The lookahead proves that the ranking continues past the reachable page.
    expect(result.structuredContent?.truncated).toBe(true);
    const notice = result.structuredContent?.notice as string;
    expect(notice).not.toContain('Re-call with facetOffset');
    expect(notice).toContain('Showing 100 facet values; more remain');
    expect(notice).toContain('facetOffset to 10,000');
    expect(notice).toContain('no later page');
    for (const filter of ['taxonKey', 'country', 'year', 'datasetKey'])
      expect(notice).toContain(filter);
    const text = JSON.stringify(result.content);
    expect(text).toContain('facetOffset to 10,000');
    expect(text).not.toContain('Re-call with facetOffset');
  });

  it.each([
    { offset: 9_950, limit: 100, overlap: 50 },
    { offset: 10_000, limit: 3, overlap: 3 },
  ])(
    'discloses overlap if the requested $limit values at offset $offset already cross the start limit',
    async ({ offset, limit, overlap }) => {
      upstream(speciesPage(limit + 1));
      const result = await runToolContract(gbifOccurrenceFacets, {
        facet: 'SPECIES_KEY',
        facetOffset: offset,
        facetLimit: limit,
      });
      const continuation = 'Re-call with facetOffset 10000 and facetLimit 100';
      expect(result.structuredContent?.truncated).toBe(true);
      expect(result.structuredContent?.notice).toContain(continuation);
      expect(result.structuredContent?.notice).toContain(`first ${overlap} values overlap`);
      expect(JSON.stringify(result.content)).toContain(continuation);
      expect(JSON.stringify(result.content)).toContain(`first ${overlap} values overlap`);
    },
  );

  it('reports exhaustion on an exactly full page with no lookahead at the maximum offset', async () => {
    upstream(speciesPage(100));
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetOffset: 10_000,
      facetLimit: 100,
    });
    expect(result.structuredContent?.counts).toHaveLength(100);
    expect(result.structuredContent?.truncated).toBeUndefined();
    expect(result.structuredContent?.notice).not.toContain('more remain');
    expect(JSON.stringify(result.content)).not.toContain('Re-call with facetOffset');
  });

  it('declares the start offset limit and the continuation notice', () => {
    const contract = gbifOccurrenceFacets.errors?.find(
      (entry) => entry.reason === 'pagination_cap_exceeded',
    );
    expect(contract?.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(contract?.when).toContain('10,000');
    for (const text of ['10,000', 'gbif_match_species', 'DATASET_KEY'])
      expect(contract?.recovery).toContain(text);
    const facetOffset = gbifOccurrenceFacets.input.shape.facetOffset.description ?? '';
    for (const text of ['10,000', 'pagination_cap_exceeded']) expect(facetOffset).toContain(text);
    expect(gbifOccurrenceFacets.enrichment?.notice?.description).toContain('10,000');
    expect(gbifOccurrenceFacets.enrichment?.cap?.description).toContain('notice');
  });
});
