/** @fileoverview Read-cap validation and bounded upstream workload contracts. */
import { z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gbifBulkMatchSpecies } from '@/mcp-server/tools/definitions/gbif-bulk-match-species.tool.js';
import { gbifCountOccurrences } from '@/mcp-server/tools/definitions/gbif-count-occurrences.tool.js';
import { gbifGetDataset } from '@/mcp-server/tools/definitions/gbif-get-dataset.tool.js';
import { gbifGetSpecies } from '@/mcp-server/tools/definitions/gbif-get-species.tool.js';
import { gbifGetSpeciesChildren } from '@/mcp-server/tools/definitions/gbif-get-species-children.tool.js';
import { gbifMatchSpecies } from '@/mcp-server/tools/definitions/gbif-match-species.tool.js';
import { gbifOccurrenceFacets } from '@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js';
import { gbifSearchDatasets } from '@/mcp-server/tools/definitions/gbif-search-datasets.tool.js';
import { gbifSearchGadmAreas } from '@/mcp-server/tools/definitions/gbif-search-gadm-areas.tool.js';
import { gbifSearchOccurrences } from '@/mcp-server/tools/definitions/gbif-search-occurrences.tool.js';
import { gbifSearchPublishers } from '@/mcp-server/tools/definitions/gbif-search-publishers.tool.js';
import { gbifSearchSpecies } from '@/mcp-server/tools/definitions/gbif-search-species.tool.js';
import { initGbifService } from '@/services/gbif/gbif-service.js';
import { required, runToolContract } from '../helpers/tool-contract.js';

const cases = [
  { tool: gbifSearchGadmAreas, field: 'limit', cap: 1000, input: { within: 'CRI' } },
  {
    tool: gbifGetSpecies,
    field: 'limit',
    cap: 1000,
    input: { taxonKey: 2435099, related: 'synonyms' },
  },
  { tool: gbifSearchOccurrences, field: 'limit', cap: 300, input: {} },
  { tool: gbifOccurrenceFacets, field: 'facetLimit', cap: 999, input: { facet: 'COUNTRY' } },
  {
    tool: gbifGetDataset,
    field: 'contactLimit',
    cap: 100,
    input: { datasetKey: '1d743188-1e65-4d99-a814-fa3fd51f1490' },
  },
  ...[gbifSearchSpecies, gbifSearchDatasets, gbifSearchPublishers, gbifGetSpeciesChildren].map(
    (tool) => ({
      tool,
      field: 'limit',
      cap: 1000,
      input: tool === gbifGetSpeciesChildren ? { taxonKey: 1 } : {},
    }),
  ),
];

/** Fresh definition modules, keyed by tool name, for the tests that change the clamp flag. */
const definitionModules = {
  gbif_get_species: () => import('@/mcp-server/tools/definitions/gbif-get-species.tool.js'),
  gbif_search_gadm_areas: () =>
    import('@/mcp-server/tools/definitions/gbif-search-gadm-areas.tool.js'),
  gbif_search_occurrences: () =>
    import('@/mcp-server/tools/definitions/gbif-search-occurrences.tool.js'),
  gbif_occurrence_facets: () =>
    import('@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js'),
  gbif_get_dataset: () => import('@/mcp-server/tools/definitions/gbif-get-dataset.tool.js'),
  gbif_search_species: () => import('@/mcp-server/tools/definitions/gbif-search-species.tool.js'),
  gbif_search_datasets: () => import('@/mcp-server/tools/definitions/gbif-search-datasets.tool.js'),
  gbif_search_publishers: () =>
    import('@/mcp-server/tools/definitions/gbif-search-publishers.tool.js'),
  gbif_get_species_children: () =>
    import('@/mcp-server/tools/definitions/gbif-get-species-children.tool.js'),
} as const;

async function loadDefinition(name: string): Promise<{ input: z.ZodObject }> {
  const module = await definitionModules[name as keyof typeof definitionModules]();
  const definition = Object.values(module).find((value) => value.name === name);
  if (!definition) throw new Error(`No definition named ${name}`);
  return definition;
}

/** The JSON Schema `tools/list` advertises for one input field. */
function jsonSchemaProperty(input: z.ZodObject, field: string) {
  return (z.toJSONSchema(input) as { properties: Record<string, unknown> }).properties[field];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  initGbifService(
    { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
    {} as StorageService,
    { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 1000 },
  );
});

function fixture(count = 2) {
  const fetch = vi.fn().mockImplementation((address: string) => {
    const url = new URL(address);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 20);
    const registry = url.pathname.includes('/dataset') || url.pathname.includes('/organization');
    return Promise.resolve(
      new Response(
        JSON.stringify({
          count,
          offset,
          limit,
          endOfRecords: true,
          results:
            offset >= count
              ? []
              : [
                  {
                    key: registry ? '1d743188-1e65-4d99-a814-fa3fd51f1490' : 1,
                    canonicalName: 'Alpha',
                  },
                  {
                    key: registry ? '2d743188-1e65-4d99-a814-fa3fd51f1490' : 2,
                    canonicalName: 'Beta',
                  },
                ],
        }),
      ),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('matching inputs', () => {
  it('preserves padded names through both lookup forms and reports genuine misses', async () => {
    const fetch = vi.fn(async (_address: string) => Response.json({ matchType: 'NONE' }));
    vi.stubGlobal('fetch', fetch);
    const name = ' Fagus sylvatica ';
    const single = await runToolContract(gbifMatchSpecies, { name });
    expect(single.structuredContent?.error).toMatchObject({ data: { reason: 'no_match' } });
    expect(JSON.stringify(single.content)).toContain('no_match');
    const bulk = await runToolContract(gbifBulkMatchSpecies, { names: [name, { name }] });
    expect(bulk.structuredContent?.results).toEqual([
      { name, matchType: 'NONE' },
      { name, matchType: 'NONE' },
    ]);
    expect(JSON.stringify(bulk.content)).toContain('NONE');
    expect(fetch.mock.calls.map(([address]) => new URL(address).searchParams.get('name'))).toEqual([
      name,
      name,
      name,
    ]);
  });
});

describe('unknown search totals', () => {
  it.each([
    { tool: gbifCountOccurrences, args: { taxonKey: 0 }, row: { key: 12 } },
    { tool: gbifSearchOccurrences, args: { taxonKey: 0 }, row: { key: 12 } },
    { tool: gbifSearchSpecies, args: { q: 'Puma' }, row: { key: 2435099 } },
    { tool: gbifSearchDatasets, args: {}, row: { key: '4fa7b334-ce0d-4e88-aaae-2e0c138d049e' } },
    { tool: gbifSearchPublishers, args: {}, row: { key: 'e2e717bf-551a-4917-bdc9-4fa0f342c530' } },
    {
      tool: gbifSearchGadmAreas,
      args: { within: 'CRI' },
      row: { id: 'CRI', gadmLevel: 0, englishType: [], variantName: [], higherRegions: [] },
    },
  ])('rejects a zero contradicted by a returned row in $tool.name', async ({ tool, args, row }) => {
    const fetch = vi.fn(async () =>
      Response.json({ count: 0, offset: 0, limit: 1, endOfRecords: true, results: [row] }),
    );
    vi.stubGlobal('fetch', fetch);
    const result = await runToolContract(tool, args);
    expect(result.structuredContent?.error?.code).toBe(JsonRpcErrorCode.SerializationError);
    expect(JSON.stringify(result.content)).toContain('count');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('checks a zero against the facet lookahead without summing overlapping buckets', async () => {
    const page = (count: number) => {
      const counts = [
        { name: 'Larva', count },
        { name: 'Caterpillar', count: 1 },
      ];
      return Response.json({ count, results: [], facets: [{ field: 'LIFE_STAGE', counts }] });
    };
    const fetch = vi.fn().mockResolvedValueOnce(page(1)).mockResolvedValueOnce(page(0));
    vi.stubGlobal('fetch', fetch);
    const args = { facet: 'LIFE_STAGE', facetLimit: 1 };
    const valid = await runToolContract(gbifOccurrenceFacets, args);
    expect(valid.structuredContent).toMatchObject({
      totalOccurrences: 1,
      counts: [{ name: 'Larva', count: 1 }],
    });
    expect(JSON.stringify(valid.content)).toContain('Larva');
    const result = await runToolContract(gbifOccurrenceFacets, args);
    expect(result.structuredContent?.error?.code).toBe(JsonRpcErrorCode.SerializationError);
    expect(JSON.stringify(result.content)).toContain('count');
  });

  it.each([
    { tool: gbifSearchOccurrences, args: { taxonKey: 0 } },
    { tool: gbifCountOccurrences, args: { taxonKey: 0 } },
    { tool: gbifOccurrenceFacets, args: { taxonKey: 0, facet: 'YEAR' } },
    { tool: gbifSearchDatasets, args: { doi: '10.15468/aomfnb' } },
    { tool: gbifSearchPublishers, args: { country: 'US' } },
    { tool: gbifSearchSpecies, args: { q: 'Puma' } },
  ])(
    'keeps a missing count distinct from a confirmed zero in $tool.name',
    async ({ tool, args }) => {
      const fetch = vi.fn(async () =>
        Response.json({ results: [], facets: [], endOfRecords: true }),
      );
      vi.stubGlobal('fetch', fetch);
      const result = await runToolContract(tool, args);
      expect(result.structuredContent?.error?.code).toBe(JsonRpcErrorCode.SerializationError);
      expect(JSON.stringify(result.content)).toContain('count');
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
});

describe('argument aliases', () => {
  it.each([
    gbifSearchSpecies,
    gbifSearchDatasets,
    gbifSearchPublishers,
    gbifSearchGadmAreas,
    gbifCountOccurrences,
    gbifSearchOccurrences,
  ])('$name accepts query without advertising a second spelling', async (tool) => {
    const fetch = fixture(0);
    expect(tool.input.shape).not.toHaveProperty('query');
    const canonical = await runToolContract(tool, { q: 'museum' });
    expect(canonical.isError).not.toBe(true);
    for (const spelling of ['query', 'Query']) {
      const result = await runToolContract(tool, { [spelling]: 'museum' });
      expect(result.structuredContent).toEqual(canonical.structuredContent);
      expect(result.content).toEqual(canonical.content);
    }
    const conflict = await runToolContract(tool, { q: 'museum', query: 'museum' });
    expect(conflict.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_arguments' });
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [address] of fetch.mock.calls) {
      expect(new URL(address).searchParams.get('q')).toBe('museum');
    }
  });

  it('combines dimension and limit on a scoped facet and rejects duplicate keys', async () => {
    const fetch = fixture(0);
    const args = { country: 'SE', facet: 'YEAR', facetLimit: 2, q: 'roadkill' };
    const control = await runToolContract(gbifOccurrenceFacets, args);
    expect(control.structuredContent).toMatchObject({
      facet: 'YEAR',
      facetLimit: 2,
      scope: { country: 'SE' },
    });
    for (const aliases of [
      { dimension: 'YEAR', limit: 2 },
      { dimension: 'YEAR', facetLimit: 2 },
      { facet: 'YEAR', limit: 2 },
    ]) {
      const actual = await runToolContract(gbifOccurrenceFacets, {
        country: 'SE',
        query: 'roadkill',
        ...aliases,
      });
      expect(actual.structuredContent).toEqual(control.structuredContent);
      expect(actual.content).toEqual(control.content);
    }
    for (const duplicate of [{ dimension: 'YEAR' }, { limit: 2 }, { query: 'roadkill' }]) {
      const result = await runToolContract(gbifOccurrenceFacets, { ...args, ...duplicate });
      expect(result.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_arguments' });
    }
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(new Set(fetch.mock.calls.map(([address]) => address)).size).toBe(1);
  });
});

describe('form inputs', () => {
  const occurrence = [
    'q',
    'continent',
    'sex',
    'lifeStage',
    'startDayOfYear',
    'verbatimScientificName',
    'license',
    'mediaType',
    'basisOfRecord',
    'occurrenceStatus',
    'checklistKey',
    'iucnRedListCategory',
    'scientificName',
    'stateProvince',
    'geometry',
    'decimalLatitude',
    'decimalLongitude',
    'coordinateUncertaintyInMeters',
    'geoDistance',
    'elevation',
    'depth',
    'year',
    'month',
    'eventDate',
    'gadmGid',
    'catalogNumber',
    'institutionCode',
    'recordedBy',
    'datasetKey',
    'publishingOrg',
    'typeStatus',
    'establishmentMeans',
    'checklistTaxonKey',
    'country',
    'publishingCountry',
  ];
  it.each([
    { tool: gbifSearchOccurrences, fields: occurrence, extra: { limit: 301, offset: 4 } },
    {
      tool: gbifCountOccurrences,
      fields: occurrence,
      extra: { taxonKey: 0, hasCoordinate: false },
    },
    { tool: gbifOccurrenceFacets, fields: occurrence, extra: { facet: 'COUNTRY' } },
    {
      tool: gbifSearchSpecies,
      fields: ['q', 'kingdom', 'family', 'genus', 'datasetKey', 'rank'],
      extra: {},
    },
    {
      tool: gbifSearchDatasets,
      fields: ['q', 'publishingCountry', 'publishingOrg', 'hostingOrg', 'type', 'doi'],
      extra: {},
    },
    { tool: gbifSearchPublishers, fields: ['q', 'country'], extra: {} },
  ])(
    'omits untouched fields on $tool.name from requests and both surfaces',
    async ({ tool, fields, extra }) => {
      const fetch = fixture(0);
      const control = await runToolContract(tool, extra);
      expect(control.isError).not.toBe(true);
      const form = await runToolContract(tool, {
        ...extra,
        ...Object.fromEntries(fields.map((field) => [field, ''])),
      });
      expect(form.structuredContent).toEqual(control.structuredContent);
      expect(form.content).toEqual(control.content);
      // A zero under key 0 includes the same supplementary key check on both calls.
      const reads = tool === gbifCountOccurrences ? 2 : 1;
      expect(fetch).toHaveBeenCalledTimes(2 * reads);
      const urls = fetch.mock.calls.map(([address]) => address);
      expect(urls.slice(reads)).toEqual(urls.slice(0, reads));
      if (tool === gbifCountOccurrences)
        expect(new URL(required(urls[1])).pathname).toBe('/v1/species/0');
    },
  );

  it('omits empty match rank and checklist controls before calling GBIF', async () => {
    const fetch = vi.fn(async (_address: string) =>
      Response.json({
        matchType: 'EXACT',
        usageKey: 2882316,
        scientificName: 'Fagus sylvatica L.',
        rank: 'SPECIES',
        confidence: 99,
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const name = 'Fagus sylvatica';
    for (const [tool, input, blanks] of [
      [gbifMatchSpecies, { name }, { rank: '', checklistKey: '' }],
      [gbifBulkMatchSpecies, { names: [name] }, { checklistKey: '' }],
    ] as const) {
      fetch.mockClear();
      const control = await runToolContract(tool, input);
      expect(control.isError).not.toBe(true);
      const form = await runToolContract(tool, { ...input, ...blanks });
      expect(form.structuredContent).toEqual(control.structuredContent);
      expect(form.content).toEqual(control.content);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(required(fetch.mock.calls[1])[0]).toBe(required(fetch.mock.calls[0])[0]);
    }
  });

  it.each([{ facet: '' }, { license: [''] }, { basisOfRecord: [] }, { mediaType: ' ' }])(
    'rejects an invalid form value %j before any request',
    async (bad) => {
      const fetch = fixture();
      const result = await runToolContract(gbifOccurrenceFacets, { facet: 'COUNTRY', ...bad });
      expect(result.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_arguments' });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, '7ddf754f-d193-4cc9-b351-99906754a03b'])(
    'rejects blank names before matching on %s',
    async (checklistKey) => {
      const fetch = fixture();
      const options = { checklistKey, strict: true };
      for (const name of ['', ' \t\n']) {
        const single = await runToolContract(gbifMatchSpecies, { ...options, name });
        expect(single.structuredContent?.error).toMatchObject({
          data: {
            reason: 'invalid_arguments',
            recovery: { hint: expect.stringContaining('nonblank scientific name') },
          },
        });
        expect(JSON.stringify(single.content)).toContain('nonblank scientific name');
        for (const entry of [name, { name }]) {
          for (const index of [1, 50]) {
            const names = [...Array.from({ length: index }, () => 'Fagus sylvatica'), entry];
            const bulk = await runToolContract(gbifBulkMatchSpecies, { ...options, names });
            expect(bulk.structuredContent?.error).toMatchObject({
              data: {
                reason: 'invalid_arguments',
                recovery: { hint: expect.stringContaining('nonblank scientific name') },
              },
            });
            expect(JSON.stringify(bulk.content)).toContain(`names.${index}`);
            expect(JSON.stringify(bulk.content)).toContain('nonblank scientific name');
          }
        }
      }
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('keeps an empty kingdom in the remainder and omits it from lookups', async () => {
    const fetch = vi.fn(async (_address: string) =>
      Response.json({ matchType: 'NONE', note: 'Multiple equal matches for Oenanthe' }),
    );
    vi.stubGlobal('fetch', fetch);
    const entry = { name: 'Oenanthe', kingdom: '' };
    const single = await runToolContract(gbifMatchSpecies, entry);
    expect(single.structuredContent?.error?.message).toContain('Retry with kingdom');
    expect(JSON.stringify(single.content)).toContain('Retry with kingdom');
    const bulk = await runToolContract(gbifBulkMatchSpecies, {
      names: Array.from({ length: 51 }, () => entry),
    });
    expect(bulk.structuredContent?.unprocessedNames).toEqual([entry]);
    expect(JSON.stringify(bulk.content)).toContain('Oenanthe (kingdom: )');
    expect(JSON.stringify(bulk.structuredContent?.results)).toContain('Resubmit this name');
    expect(JSON.stringify(bulk.content)).toContain('Resubmit this name');
    // Each tie gets one verbose lookup. The unprocessed name gets neither call.
    expect(fetch).toHaveBeenCalledTimes(102);
    expect(
      fetch.mock.calls.filter(
        ([address]) => new URL(address).searchParams.get('verbose') === 'true',
      ),
    ).toHaveLength(51);
    for (const [address] of fetch.mock.calls)
      expect(new URL(address).searchParams.has('kingdom')).toBe(false);
  });
});

describe('read limit contract', () => {
  it.each([
    {
      name: 'species',
      run: (limit: number, offset: number) => runToolContract(gbifSearchSpecies, { limit, offset }),
      cap: 1000,
    },
    {
      name: 'datasets',
      run: (limit: number, offset: number) =>
        runToolContract(gbifSearchDatasets, { limit, offset }),
      cap: 1000,
    },
    {
      name: 'publishers',
      run: (limit: number, offset: number) =>
        runToolContract(gbifSearchPublishers, { limit, offset }),
      cap: 1000,
    },
    {
      name: 'children',
      run: (limit: number, offset: number) =>
        runToolContract(gbifGetSpeciesChildren, { taxonKey: 1, limit, offset }),
      cap: 1000,
    },
    {
      name: 'occurrences',
      run: (limit: number, offset: number) =>
        runToolContract(gbifSearchOccurrences, { limit, offset }),
      cap: 300,
    },
  ])('wires $name caps and composes past-end guidance on both surfaces', async ({ run, cap }) => {
    const fetch = fixture();
    const atCap = await run(cap, 0);
    expect(atCap.isError).not.toBe(true);
    expect(atCap.structuredContent?.notice ?? '').not.toContain('requested');
    const clamped = await run(cap + 1, 0);
    expect(clamped.isError).not.toBe(true);
    expect(clamped.structuredContent?.limit).toBe(cap);
    expect(clamped.structuredContent?.notice).toContain(`requested ${cap + 1}; applied ${cap}`);
    expect(JSON.stringify(clamped.content)).toContain(`requested ${cap + 1}; applied ${cap}`);
    const pastEnd = await run(cap + 1, 4);
    expect(pastEnd.isError).not.toBe(true);
    expect(pastEnd.structuredContent?.notice).toContain('Reset offset to 0');
    expect(pastEnd.structuredContent?.notice).toContain('requested');
    for (const [address] of fetch.mock.calls)
      expect(Number(new URL(address).searchParams.get('limit') ?? cap)).toBeLessThanOrEqual(cap);
    fixture(0);
    const empty = await run(cap + 1, 0);
    expect(empty.structuredContent?.notice).toContain('requested');
    expect(JSON.stringify(empty.content)).toContain('requested');
  });
  it('applies occurrence limit before checking the sum and preserves cap recovery', async () => {
    const fetch = fixture();
    const edge = await runToolContract(gbifSearchOccurrences, { limit: 301, offset: 99_701 });
    expect(edge.isError).not.toBe(true);
    expect(edge.structuredContent).toMatchObject({ limit: 300, offset: 99_701 });
    const past = await runToolContract(gbifSearchOccurrences, { limit: 301, offset: 99_702 });
    expect(past.isError).toBe(true);
    expect(past.structuredContent?.error).toMatchObject({
      data: {
        reason: 'pagination_cap_exceeded',
        recovery: { hint: expect.stringContaining('DATASET_KEY') },
      },
    });
    expect(JSON.stringify(past.content)).toContain('DATASET_KEY');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  /**
   * #84 — the species and dataset ceilings are checked on the limit the clamp
   * applied, so `limit` 1001 one page short of the ceiling is sent as 1,000 and
   * keeps working; one record further fails before any request, the species
   * kingdom/family/genus lookups included.
   */
  it.each([
    {
      name: 'species',
      tool: gbifSearchSpecies,
      ceiling: 100_000,
      filters: { kingdom: 'Plantae', family: 'Fagaceae', genus: 'Quercus' },
    },
    {
      name: 'datasets',
      tool: gbifSearchDatasets,
      ceiling: 125_000,
      filters: { q: 'bird', type: 'CHECKLIST' },
    },
  ])(
    'applies the $name limit before checking the offset ceiling',
    async ({ tool, ceiling, filters }) => {
      const fetch = fixture();
      const edge = await runToolContract(tool, { limit: 1001, offset: ceiling - 1000 } as never);
      expect(edge.isError).not.toBe(true);
      expect(edge.structuredContent).toMatchObject({ limit: 1000, offset: ceiling - 1000 });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(new URL(required(fetch.mock.calls[0])[0]).searchParams.get('limit')).toBe('1000');
      const past = await runToolContract(tool, {
        ...filters,
        limit: 1001,
        offset: ceiling - 999,
      } as never);
      expect(past.isError).toBe(true);
      expect(past.structuredContent?.error).toMatchObject({
        data: {
          reason: 'pagination_cap_exceeded',
          recovery: { hint: expect.stringContaining(ceiling.toLocaleString('en-US')) },
        },
      });
      expect(JSON.stringify(past.content)).toContain(
        `offset + limit (${ceiling + 1}) exceeds ${ceiling.toLocaleString('en-US')}`,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it('accepts a page at the maximum start offset and refuses larger offsets before fetching', async () => {
    const fetch = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ count: 2269, facets: [{ field: 'SPECIES_KEY', counts: [] }] }),
          ),
        ),
      );
    vi.stubGlobal('fetch', fetch);
    const input = { facet: 'SPECIES_KEY', taxonKey: 2435261 } as const;
    const edge = await runToolContract(gbifOccurrenceFacets, {
      ...input,
      facetLimit: 1000,
      facetOffset: 10_000,
    });
    expect(edge.isError).not.toBe(true);
    expect(edge.structuredContent).toMatchObject({ facetLimit: 999, facetOffset: 10_000 });
    expect(fetch).toHaveBeenCalledTimes(1);
    const sent = new URL(required(fetch.mock.calls[0])[0]).searchParams;
    expect(sent.get('facetLimit')).toBe('1000');
    expect(sent.get('facetOffset')).toBe('10000');
    for (const facetLimit of [100, 101, 999, 1000]) {
      const past = await runToolContract(gbifOccurrenceFacets, {
        ...input,
        facetLimit,
        facetOffset: 10_001,
      });
      expect(past.isError).toBe(true);
      expect(past.structuredContent?.error).toMatchObject({
        data: {
          reason: 'pagination_cap_exceeded',
          recovery: { hint: expect.stringContaining('10,000') },
        },
      });
      expect(JSON.stringify(past.content)).toContain('facetOffset 10001 exceeds 10,000');
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('uses applied facet size for lookahead, re-slicing and continuation', async () => {
    const fetch = vi.fn().mockImplementation((address: string) => {
      const url = new URL(address);
      expect(url.searchParams.get('facetLimit')).toBe('1000');
      const offset = Number(url.searchParams.get('facetOffset'));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            count: 1999,
            facets: [
              {
                field: 'RECORDED_BY',
                counts: Array.from({ length: 1999 }, (_, i) => ({
                  name: `Bucket ${i}`,
                  count: 1,
                })).slice(offset, offset + 1000),
              },
            ],
          }),
        ),
      );
    });
    vi.stubGlobal('fetch', fetch);
    for (const [offset, length, more] of [
      [0, 999, true],
      [999, 999, true],
      [1998, 1, false],
      [2997, 0, false],
    ] as const) {
      const result = await runToolContract(gbifOccurrenceFacets, {
        facet: 'RECORDED_BY',
        facetLimit: 1000,
        facetOffset: offset,
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.counts).toHaveLength(length);
      expect(result.structuredContent?.truncated).toBe(more ? true : undefined);
      expect(result.structuredContent?.facetLimit).toBe(999);
      expect(result.structuredContent?.notice).toContain('requested 1000; applied 999');
      expect(result.structuredContent?.notice).toContain('Absence records');
      if (more) expect(result.structuredContent?.notice).toContain(`facetOffset ${offset + 999}`);
      expect(JSON.stringify(result.content)).toContain('requested 1000; applied 999');
    }
  });
  it('reaches the final full page without skipping or repeating a bucket', async () => {
    const fetch = vi.fn(async (address: string) => {
      const query = new URL(address).searchParams;
      const offset = Number(query.get('facetOffset'));
      const limit = Number(query.get('facetLimit'));
      expect(offset).toBeLessThanOrEqual(10_000);
      return Response.json({
        count: 11_000,
        facets: [
          {
            field: 'SPECIES_KEY',
            counts: Array.from({ length: Math.min(limit, 11_000 - offset) }, (_, index) => ({
              name: String(offset + index),
              count: 1,
            })),
          },
        ],
      });
    });
    vi.stubGlobal('fetch', fetch);
    const seen: string[] = [];
    for (const [offset, limit, continuation] of [
      [9_850, 100, 'facetOffset 9950 and facetLimit 50'],
      [9_950, 50, 'facetOffset 10000 and facetLimit 999'],
      [10_000, 999, 'no later page can be fetched'],
    ] as const) {
      const page = await runToolContract(gbifOccurrenceFacets, {
        facet: 'SPECIES_KEY',
        facetLimit: limit,
        facetOffset: offset,
      });
      expect(page.isError).not.toBe(true);
      expect(page.structuredContent?.notice).toContain(continuation);
      expect(JSON.stringify(page.content)).toContain(continuation);
      expect(page.structuredContent?.truncated).toBe(true);
      const counts = z.array(z.object({ name: z.string() })).parse(page.structuredContent?.counts);
      expect(counts).toHaveLength(limit);
      seen.push(...counts.map((bucket) => bucket.name));
    }
    expect(seen).toEqual(Array.from({ length: 1149 }, (_, index) => String(9_850 + index)));
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('keeps contact totals and count-degradation disclosure with the clamp', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((address: string) =>
        Promise.resolve(
          address.includes('/occurrence/count')
            ? new Response('Unavailable', { status: 503 })
            : new Response(
                JSON.stringify({
                  key: '1d743188-1e65-4d99-a814-fa3fd51f1490',
                  contacts: Array.from({ length: 101 }, (_, i) => ({
                    firstName: `Contact ${i}`,
                  })),
                }),
              ),
        ),
      ),
    );
    const result = await runToolContract(gbifGetDataset, {
      datasetKey: '1d743188-1e65-4d99-a814-fa3fd51f1490',
      contactLimit: 101,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      contactsTotal: 101,
      contactsReturned: 100,
      cap: 100,
      recordCountNotice: expect.stringContaining('unavailable'),
    });
    expect(result.structuredContent?.notice).toContain('requested 101; applied 100');
    expect(result.structuredContent?.notice).toContain('Showing 100 of 101');
    expect(JSON.stringify(result.content)).toContain('Showing 100 of 101');
    expect(JSON.stringify(result.content)).toContain('unavailable');
  });
  it('returns the distinct ordered bulk tail, including duplicates, on both surfaces', async () => {
    const fetch = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ matchType: 'NONE' }))),
      );
    vi.stubGlobal('fetch', fetch);
    const prefix = Array.from({ length: 50 }, (_, i) => `Species ${i}`);
    const tail = [
      'Remainder A',
      'Remainder B',
      'Remainder A',
      '*literal* & <name>',
      '    leading',
      'trailing    ',
      '\ttab',
    ];
    const result = await runToolContract(gbifBulkMatchSpecies, { names: [...prefix, ...tail] });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.results).toEqual(
      prefix.map((name) => ({ name, matchType: 'NONE' })),
    );
    expect(result.structuredContent?.unprocessedNames).toEqual(tail);
    expect(result.structuredContent?.notice).toContain('requested 57; applied 50');
    expect(JSON.stringify(result.content)).toContain('Remainder A');
    expect(JSON.stringify(result.content)).toContain('&#42;literal&#42; &#38; &#60;name&#62;');
    expect(fetch).toHaveBeenCalledTimes(50);
    const invalid = await runToolContract(gbifBulkMatchSpecies, { names: [...prefix, ''] });
    expect(invalid.isError).toBe(true);
    expect(invalid.structuredContent?.error).toMatchObject({
      data: { reason: 'invalid_arguments' },
    });
    expect(fetch).toHaveBeenCalledTimes(50);
  });
  it.each(cases)(
    'admits oversized $tool.name requests for bounded processing',
    ({ tool, field, cap, input }) => {
      expect(tool.input.safeParse({ ...input, [field]: cap + 1 }).success).toBe(true);
    },
  );
  /**
   * #75 — clamping applies to whole numbers only. An over-cap fraction used to
   * clamp to the cap and run; it now fails at the schema like any other fraction,
   * before a request is built.
   */
  it.each(cases)(
    'rejects an over-cap fraction on $tool.name at the schema instead of clamping it',
    async ({ tool, field, cap, input }) => {
      const fetch = fixture();
      const result = await runToolContract(tool, { ...input, [field]: cap + 0.5 } as never);
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toMatchObject({
        data: { reason: 'invalid_arguments' },
      });
      expect(JSON.stringify(result.content)).toContain(field);
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it('admits a bulk remainder while still rejecting an invalid tail name', () => {
    const names = Array.from({ length: 51 }, (_, index) => `Species ${index}`);
    expect(gbifBulkMatchSpecies.input.safeParse({ names }).success).toBe(true);
    expect(gbifBulkMatchSpecies.input.safeParse({ names: [...names, ''] }).success).toBe(false);
  });
  /**
   * #81 — the remainder returns each entry as submitted, so resubmitting it sends the
   * kingdom an object entry carried rather than matching the bare name.
   */
  it('round-trips an object entry past the bulk cap with its kingdom', async () => {
    const fetch = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ matchType: 'NONE' }))),
      );
    vi.stubGlobal('fetch', fetch);
    const tail = { name: 'Prunella', kingdom: 'Plantae' };
    const names = [...Array.from({ length: 50 }, (_, i) => `Species ${i}`), tail];

    const result = await runToolContract(gbifBulkMatchSpecies, { names });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.unprocessedNames).toEqual([tail]);
    expect(JSON.stringify(result.content)).toContain('- Prunella (kingdom: Plantae)');
    expect(fetch).toHaveBeenCalledTimes(50);

    const next = await runToolContract(gbifBulkMatchSpecies, {
      names: result.structuredContent?.unprocessedNames as typeof names,
    });

    expect(next.isError).not.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(51);
    const sent = new URL(fetch.mock.calls[50]?.[0] as string);
    expect(sent.pathname).toBe('/v1/species/match');
    expect(Object.fromEntries(sent.searchParams)).toEqual({
      name: 'Prunella',
      strict: 'false',
      kingdom: 'Plantae',
    });
  });
  it.each(cases)(
    'preserves $tool.name cap, lower bound and integer type',
    ({ tool, field, cap, input }) => {
      expect(tool.input.safeParse({ ...input, [field]: cap }).success).toBe(true);
      expect(tool.input.safeParse({ ...input, [field]: -1 }).success).toBe(false);
      expect(tool.input.safeParse({ ...input, [field]: String(cap) }).success).toBe(false);
      expect(tool.input.safeParse({ ...input, [field]: 1.5 }).success).toBe(false);
      expect(jsonSchemaProperty(tool.input, field)).toMatchObject({ type: 'integer' });
    },
  );
  /**
   * `GBIF_CLAMP_READ_LIMITS=false` appends the workload maximum to the schema each
   * tool passes in, so the integer constraint has to survive that path too. The
   * flag is read when a definition module builds its schema, hence the fresh import.
   */
  it.each(cases)(
    'keeps $tool.name integer-only when read-limit clamping is off',
    async ({ tool, field, cap, input }) => {
      vi.stubEnv('GBIF_CLAMP_READ_LIMITS', 'false');
      vi.resetModules();
      const strict = await loadDefinition(tool.name);
      expect(strict.input.safeParse({ ...input, [field]: cap }).success).toBe(true);
      expect(strict.input.safeParse({ ...input, [field]: cap + 1 }).success).toBe(false);
      for (const fraction of [1.5, cap - 0.5, cap + 0.5])
        expect(strict.input.safeParse({ ...input, [field]: fraction }).success).toBe(false);
      expect(jsonSchemaProperty(strict.input, field)).toMatchObject({
        type: 'integer',
        maximum: cap,
      });
    },
  );
  it('preserves duplicate names and omission of an unprocessed remainder at the cap', async () => {
    initGbifService(
      { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
      {} as StorageService,
      { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 1000 },
    );
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(new Response(JSON.stringify({ matchType: 'NONE' }))),
        ),
    );
    const result = await runToolContract(gbifBulkMatchSpecies, {
      names: Array(50).fill('Panthera leo'),
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.results).toHaveLength(50);
    expect(result.structuredContent?.unprocessedNames).toBeUndefined();
  });
});
