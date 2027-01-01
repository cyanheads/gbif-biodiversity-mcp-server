/**
 * @fileoverview Area lookup through GBIF transport and the MCP renderer.
 * @module tests/tools/gbif-search-gadm-areas.tool.test
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gbifSearchGadmAreas } from '@/mcp-server/tools/definitions/gbif-search-gadm-areas.tool.js';
import { initGbifService } from '@/services/gbif/gbif-service.js';
import { firstText, required, runToolContract } from '../helpers/tool-contract.js';

const requests: URL[] = [];
const king = {
  id: 'USA.48.17_1',
  name: 'King',
  gadmLevel: 2,
  englishType: ['County'],
  variantName: [],
  higherRegions: [
    { id: 'USA', name: 'United States' },
    { id: 'USA.48_1', name: 'Washington' },
  ],
};
const page = { count: 1, offset: 0, limit: 20, endOfRecords: true, results: [king] };
function reply(body: unknown) {
  vi.stubGlobal('fetch', async (address: string) => {
    requests.push(new URL(address));
    return Response.json(body);
  });
}
beforeEach(() => {
  requests.length = 0;
  initGbifService(
    { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
    {} as StorageService,
    { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 1000 },
  );
  reply(page);
});
afterEach(() => vi.unstubAllGlobals());

it('intersects all filters and preserves ancestor order and IDs', async () => {
  const result = await runToolContract(gbifSearchGadmAreas, {
    query: 'King',
    within: 'USA.48_1',
    level: 2,
  });
  expect(requests).toHaveLength(1);
  const url = required(requests[0]);
  expect(url.pathname).toBe('/v1/geocode/gadm/search');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    q: 'King',
    gadmGid: 'USA.48_1',
    gadmLevel: '2',
    offset: '0',
    limit: '20',
  });
  expect(result.structuredContent).toMatchObject({
    totalCount: 1,
    endOfRecords: true,
    offset: 0,
    limit: 20,
    areas: [
      {
        gadmGid: 'USA.48.17_1',
        name: 'King',
        level: 2,
        type: ['County'],
        variantNames: [],
        higherRegions: [
          { gadmGid: 'USA', name: 'United States' },
          { gadmGid: 'USA.48_1', name: 'Washington' },
        ],
      },
    ],
  });
  for (const word of ['King', 'USA.48.17_1', 'County', 'United States', 'Washington', 'USA.48_1'])
    expect(firstText(result.content)).toContain(word);
});

it('keeps unnamed areas, multiple types, variant names and escaped markup', async () => {
  reply({
    ...page,
    count: 3,
    results: [
      { ...king, id: 'ARE.5.1_1', name: null, higherRegions: [{ id: 'ARE.5_1', name: null }] },
      {
        ...king,
        id: 'AGO.17.14_1',
        name: 'Sanza Pombo',
        englishType: ['Municpality', 'City Council'],
      },
      {
        ...king,
        name: 'A [B]',
        variantName: ['FL', 'Fla.', 'a|b'],
        englishType: [],
        higherRegions: [],
      },
    ],
  });
  const result = await runToolContract(gbifSearchGadmAreas, { q: 'area' });
  expect(result.structuredContent?.areas).toMatchObject([
    { gadmGid: 'ARE.5.1_1', higherRegions: [{ gadmGid: 'ARE.5_1' }] },
    { type: ['Municpality', 'City Council'] },
    { name: 'A [B]', variantNames: ['FL', 'Fla.', 'a|b'] },
  ]);
  expect(JSON.stringify(result.structuredContent)).not.toContain('"name":null');
  for (const value of [
    'ARE.5.1_1',
    'ARE.5_1',
    'Municpality',
    'City Council',
    'Fla.',
    'a&#124;b',
    'A &#91;B&#93;',
  ])
    expect(firstText(result.content)).toContain(value);
});

it('composes clamp and continuation guidance and keeps level zero', async () => {
  reply({
    count: 5,
    offset: 2,
    limit: 1000,
    endOfRecords: false,
    results: [{ ...king, id: 'CRI', name: 'Costa Rica', gadmLevel: 0, higherRegions: [] }],
  });
  const result = await runToolContract(gbifSearchGadmAreas, {
    q: '',
    within: 'CRI',
    level: 0,
    limit: 1001,
    offset: 2,
  });
  expect(Object.fromEntries(required(requests[0]).searchParams)).toEqual({
    gadmGid: 'CRI',
    gadmLevel: '0',
    limit: '1000',
    offset: '2',
  });
  expect(result.structuredContent).toMatchObject({
    areas: [{ level: 0 }],
    limit: 1000,
    offset: 2,
    endOfRecords: false,
  });
  for (const phrase of ['applied 1000', 'offset 3']) {
    expect(result.structuredContent?.notice).toContain(phrase);
    expect(JSON.stringify(result.content)).toContain(phrase);
  }
});

it.each([
  [0, 0, 'local name'],
  [7, 7, 'offset to 0'],
] as const)('distinguishes %i matches at offset %i', async (count, offset, hint) => {
  reply({ count, offset, limit: 20, endOfRecords: true, results: [] });
  const result = await runToolContract(gbifSearchGadmAreas, { q: 'Bavaria', within: '', offset });
  expect(result.structuredContent).toMatchObject({
    areas: [],
    totalCount: count,
    notice: expect.stringContaining(hint),
  });
  expect(JSON.stringify(result.content)).toContain(hint);
  expect(required(requests[0]).searchParams.has('gadmGid')).toBe(false);
});

it.each([
  {},
  { level: 1 },
  { q: '', within: '' },
  { q: '  ', within: 'CRI' },
  { q: 'King', within: ' ' },
  { within: '..' },
  { within: 'USA/48' },
])('rejects invalid scope %j before dispatch', async (args) => {
  const result = await runToolContract(gbifSearchGadmAreas, args);
  expect(result.structuredContent?.error?.data).toMatchObject({
    reason: 'invalid_filter',
    recovery: { hint: expect.stringContaining('within') },
  });
  expect(JSON.stringify(result.content)).toContain('within');
  expect(requests).toHaveLength(0);
});

it.each([
  { level: 4 },
  { level: -1 },
  { level: 1.5 },
  { offset: -1 },
  { limit: 0 },
  { query: 'King' },
])('rejects invalid controls %j before dispatch', async (args) => {
  const result = await runToolContract(gbifSearchGadmAreas, { q: 'King', ...args });
  expect(result.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_arguments' });
  expect(requests).toHaveLength(0);
});

it('never treats a malformed page as an empty search', async () => {
  reply({ results: [] });
  const result = await runToolContract(gbifSearchGadmAreas, { within: 'CRI' });
  expect(result.isError).toBe(true);
  expect(result.structuredContent?.error).toBeDefined();
  expect(requests).toHaveLength(1);
});
