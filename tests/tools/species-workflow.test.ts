/**
 * @fileoverview Exercise taxonomy contracts at the GBIF HTTP boundary.
 * @module tests/tools/species-workflow.test
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gbifBulkMatchSpecies } from '@/mcp-server/tools/definitions/gbif-bulk-match-species.tool.js';
import { gbifCountOccurrences } from '@/mcp-server/tools/definitions/gbif-count-occurrences.tool.js';
import { gbifGetSpecies } from '@/mcp-server/tools/definitions/gbif-get-species.tool.js';
import { gbifGetSpeciesChildren } from '@/mcp-server/tools/definitions/gbif-get-species-children.tool.js';
import { gbifGetSpeciesClassification } from '@/mcp-server/tools/definitions/gbif-get-species-classification.tool.js';
import { gbifMatchSpecies } from '@/mcp-server/tools/definitions/gbif-match-species.tool.js';
import { gbifSearchSpecies } from '@/mcp-server/tools/definitions/gbif-search-species.tool.js';
import { initGbifService } from '@/services/gbif/gbif-service.js';
import {
  BACKBONE_CHECKLIST_KEY,
  COL_XR_CHECKLIST_KEY as checklistKey,
} from '@/services/gbif/types.js';
import { firstText, runToolContract } from '../helpers/tool-contract.js';

const requests: URL[] = [];
const bodies: unknown[] = [];

beforeEach(() => {
  requests.length = bodies.length = 0;
  initGbifService(
    { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
    {} as StorageService,
    { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 1000 },
  );
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(new URL(url));
    const body = bodies.shift();
    if (body === undefined) throw new Error(`Unexpected request ${url}`);
    return body instanceof Response ? body : Response.json(body);
  });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps a zero usage key and makes only the detail request for a Backbone root', async () => {
  bodies.push({ key: 0, datasetKey: BACKBONE_CHECKLIST_KEY, rank: 'KINGDOM' });
  const result = await runToolContract(gbifGetSpecies, { taxonKey: 0 });
  expect(result.structuredContent).toMatchObject({ key: 0 });
  expect(firstText(result.content)).toContain('Taxon usage key:** 0');
  expect(requests.map((r) => r.pathname)).toEqual(['/v1/species/0']);
});

const virus = {
  usage: { key: 'DQZRJ', name: 'Influenza A virus', rank: 'SPECIES', status: 'SYNONYM' },
  acceptedUsage: { key: 'BX8BY', canonicalName: 'Alphainfluenzavirus influenzae' },
  diagnostics: { matchType: 'EXACT' },
  classification: [
    { rank: 'UNRANKED', name: 'Viruses' },
    { rank: 'REALM', name: 'Riboviria' },
    { rank: 'KINGDOM', name: 'Orthornavirae' },
    { rank: 'PHYLUM', name: 'Negarnaviricota' },
  ],
};

it('accepts ancestors through kingdom while preserving the synonym notice', async () => {
  bodies.push(virus);
  const single = await runToolContract(gbifMatchSpecies, {
    name: 'Influenza A virus',
    kingdom: ' viruses ',
    checklistKey,
  });
  expect(single.structuredContent?.notice).toContain('BX8BY');
  expect(single.structuredContent?.notice).not.toContain('mismatch');
  expect(JSON.stringify(single.content)).not.toContain('mismatch');
  const names = ['Viruses', 'Riboviria', 'Orthornavirae', 'Negarnaviricota', 'Plantae'].map(
    (kingdom) => ({ name: 'Influenza A virus', kingdom }),
  );
  bodies.push(...names.map(() => virus));
  const bulk = await runToolContract(gbifBulkMatchSpecies, { names, checklistKey });
  const result = gbifBulkMatchSpecies.output.parse(bulk.structuredContent);
  expect(result.results.map((row) => Boolean(row.note))).toEqual([false, false, false, true, true]);
  expect(firstText(bulk.content).match(/Kingdom mismatch/g)).toHaveLength(2);
});

const tie = { matchType: 'NONE', note: 'Multiple equal matches for Amphibia' };
it('repeats only ties with the original parameters and shows exact alternatives', async () => {
  bodies.push(tie, {
    ...tie,
    alternatives: [
      {
        matchType: 'EXACT',
        usageKey: 131,
        scientificName: 'Amphibia',
        rank: 'CLASS',
        kingdom: 'Animalia',
        status: 'ACCEPTED',
      },
      {
        matchType: 'EXACT',
        usageKey: 2659299,
        acceptedUsageKey: 2661216,
        scientificName: 'Amphibia Stackhouse, 1809',
        rank: 'GENUS',
        kingdom: 'Plantae',
        status: 'SYNONYM',
      },
      { matchType: 'FUZZY', usageKey: 8011594, scientificName: 'Amphisia' },
    ],
  });
  const r = await runToolContract(gbifMatchSpecies, { name: 'Amphibia', strict: true });
  expect(requests.map((u) => Object.fromEntries(u.searchParams))).toEqual([
    { name: 'Amphibia', strict: 'true' },
    { name: 'Amphibia', strict: 'true', verbose: 'true' },
  ]);
  expect(r.structuredContent?.error?.data).toMatchObject({
    reason: 'no_match',
    recovery: { hint: expect.stringContaining('rank') },
  });
  for (const text of [r.structuredContent?.error?.message, firstText(r.content)]) {
    for (const value of [
      '131',
      'CLASS',
      'Animalia',
      'Stackhouse',
      '2659299',
      '2661216',
      'SYNONYM',
      'Plantae',
      'gbif_get_species',
    ])
      expect(text).toContain(value);
    expect(text).not.toContain('Amphisia');
  }
});

it.each(['BOLD.ACV6643', 'SH0156900.10FU'])(
  'forwards dotted key %s without changing scope',
  async (checklistTaxonKey) => {
    bodies.push({ count: 10, results: [] });
    const r = await runToolContract(gbifCountOccurrences, { checklistTaxonKey, checklistKey });
    expect(requests[0]?.searchParams.get('taxonKey')).toBe(checklistTaxonKey);
    expect(r.structuredContent?.scope).toMatchObject({ checklistTaxonKey });
    expect(JSON.stringify(r.content)).toContain(checklistTaxonKey);
  },
);

it('points higher-rank matches to the verbatim occurrence filter', async () => {
  const fallback = {
    matchType: 'HIGHERRANK',
    usageKey: 1,
    rank: 'KINGDOM',
    canonicalName: 'Animalia',
  };
  bodies.push(fallback, fallback);
  const name = 'Panthera xyzzyqq';
  for (const r of [
    await runToolContract(gbifMatchSpecies, { name }),
    await runToolContract(gbifBulkMatchSpecies, { names: [name] }),
  ]) {
    expect(JSON.stringify(r.structuredContent)).toContain('verbatimScientificName');
    expect(JSON.stringify(r.content)).toContain('verbatimScientificName');
  }
});

const colLynx = {
  key: 299463929,
  taxonID: '3WSJV',
  datasetKey: checklistKey,
  nubKey: 2435261,
  rank: 'SPECIES',
};
const usage = { key: 2435261, rank: 'SPECIES', datasetKey: BACKBONE_CHECKLIST_KEY };
const page = { offset: 0, limit: 100, endOfRecords: true };
const colLookup = { ...page, results: [colLynx] };

it('keeps v2 ties and sourced status on their respective rows', async () => {
  const species = { usage: { key: '3WSJV', rank: 'SPECIES' }, diagnostics: { matchType: 'EXACT' } };
  const listed = {
    ...species,
    additionalStatus: [
      { datasetAlias: 'OTHER', sourceId: '9' },
      { datasetAlias: 'IUCN', statusCode: 'VU', sourceId: '12520' },
    ],
  };
  bodies.push(
    { diagnostics: tie },
    listed,
    { ...species, additionalStatus: [{ datasetAlias: 'IUCN', sourceId: ' ', statusCode: 'NE' }] },
    {
      diagnostics: {
        ...tie,
        alternatives: [
          {
            usage: {
              key: '7M',
              name: 'Amphibia Stackhouse, 1809',
              status: 'SYNONYM',
              rank: 'GENUS',
            },
            acceptedUsage: { key: '3BSK' },
            classification: [{ rank: 'KINGDOM', name: 'Plantae' }],
            diagnostics: { matchType: 'EXACT' },
          },
          { usage: { key: 'IGNORED' }, diagnostics: { matchType: 'VARIANT' } },
        ],
      },
    },
  );
  const r = await runToolContract(gbifBulkMatchSpecies, {
    checklistKey,
    names: ['Amphibia', 'Lynx pardinus', 'Felis pardina'],
  });
  const { results } = gbifBulkMatchSpecies.output.parse(r.structuredContent);
  expect(results[0]).toMatchObject({ matchType: 'NONE' });
  for (const text of [results[0]?.note, firstText(r.content)]) {
    for (const value of ['7M', '3BSK', 'Stackhouse', 'Plantae', 'SYNONYM', 'rank'])
      expect(text).toContain(value);
    expect(text).not.toContain('IGNORED');
  }
  expect(results[1]).toMatchObject({ iucnRedListCategory: 'VU', iucnTaxonId: '12520' });
  expect(results[2]).not.toHaveProperty('iucnRedListCategory');
  expect(requests).toHaveLength(4);
  expect(Object.fromEntries(requests[3]!.searchParams)).toEqual({
    scientificName: 'Amphibia',
    strict: 'false',
    checklistKey,
    verbose: 'true',
  });
  bodies.push(listed);
  const single = await runToolContract(gbifMatchSpecies, { checklistKey, name: 'Lynx pardinus' });
  expect(single.structuredContent).toMatchObject({
    iucnRedListCategory: 'VU',
    iucnTaxonId: '12520',
  });
  for (const text of [firstText(single.content), firstText(r.content)]) {
    expect(text).toContain('12520');
    expect(text).toContain('VU');
  }
});

it('preserves the tie after a failed diagnostic without retrying or diagnosing low confidence', async () => {
  bodies.push(
    tie,
    { matchType: 'NONE', note: 'No match because of too little confidence' },
    new Response('', { status: 503 }),
  );
  const r = await runToolContract(gbifBulkMatchSpecies, { names: ['Amphibia', 'Actinopterygii'] });
  expect(requests).toHaveLength(3);
  expect(r.structuredContent?.results).toEqual([
    {
      name: 'Amphibia',
      matchType: 'NONE',
      note: expect.stringMatching(/rank.*alternatives could not be checked/),
    },
    {
      name: 'Actinopterygii',
      matchType: 'NONE',
      note: expect.stringContaining('too little confidence'),
    },
  ]);
});

it('uses the original v2 rank and kingdom for diagnostics and keeps recovery on failure', async () => {
  bodies.push({ diagnostics: tie }, new Response('invalid JSON'));
  const r = await runToolContract(gbifMatchSpecies, {
    name: 'Amphibia',
    rank: 'GENUS',
    kingdom: 'Animalia',
    checklistKey,
  });
  expect(Object.fromEntries(requests[1]!.searchParams)).toEqual({
    scientificName: 'Amphibia',
    taxonRank: 'GENUS',
    kingdom: 'Animalia',
    strict: 'false',
    checklistKey,
    verbose: 'true',
  });
  expect(r.structuredContent?.error).toMatchObject({
    message: expect.stringContaining('alternatives could not be checked'),
    data: { reason: 'no_match' },
  });
  expect(firstText(r.content)).toContain('rank');
});

it('uses only the unique exact source ID and keeps synonym identity through related pages', async () => {
  const syn = {
    key: 299463932,
    taxonID: '6HQTT',
    datasetKey: checklistKey,
    nubKey: 2435262,
    acceptedKey: 299463929,
  };
  bodies.push({ ...page, results: [{ ...colLynx, taxonID: '3wsjv' }, colLynx] }, colLynx, {
    ...page,
    results: [syn],
  });
  const r = await runToolContract(gbifGetSpecies, {
    checklistTaxonKey: '3WSJV',
    related: 'synonyms',
  });
  expect(requests.map((x) => x.pathname)).toEqual([
    '/v1/species',
    '/v1/species/299463929',
    '/v1/species/299463929/synonyms',
  ]);
  expect(Object.fromEntries(requests[0]!.searchParams)).toMatchObject({
    sourceId: '3WSJV',
    datasetKey: checklistKey,
  });
  expect(r.structuredContent).toMatchObject({
    checklistTaxonKey: '3WSJV',
    nubKey: 2435261,
    synonyms: [{ checklistTaxonKey: '6HQTT', key: 299463932, nubKey: 2435262 }],
  });
  for (const key of ['3WSJV', '6HQTT', '299463932', '2435262'])
    expect(firstText(r.content)).toContain(key);
});

it('traces two generations and keeps each child and parent ID on its own row', async () => {
  const child = { key: 328459201, datasetKey: checklistKey, taxonID: 'BOLD.ACV6643' };
  bodies.push(
    colLookup,
    { ...page, offset: 1, limit: 1, results: [child] },
    { ...page, results: [child] },
    [{ key: 299463850, datasetKey: checklistKey, taxonID: '5HR8' }, colLynx],
  );
  const c = await runToolContract(gbifGetSpeciesChildren, {
    checklistTaxonKey: '3WSJV',
    limit: 1,
    offset: 1,
  });
  expect(requests[1]?.pathname).toBe('/v1/species/299463929/children');
  expect(requests[1]?.searchParams.get('offset')).toBe('1');
  expect(c.structuredContent?.children).toMatchObject([{ checklistTaxonKey: 'BOLD.ACV6643' }]);
  expect(firstText(c.content)).toContain('BOLD.ACV6643');
  const p = await runToolContract(gbifGetSpeciesClassification, {
    checklistTaxonKey: 'BOLD.ACV6643',
  });
  expect(requests[3]?.pathname).toBe('/v1/species/328459201/parents');
  expect(p.structuredContent?.classification).toMatchObject([
    { checklistTaxonKey: '5HR8' },
    { checklistTaxonKey: '3WSJV' },
  ]);
  expect(firstText(p.content)).toMatch(/5HR8[\s\S]*3WSJV/);
});

it('projects only Catalogue IDs from real search rows', async () => {
  bodies.push({
    ...page,
    count: 3,
    results: [colLynx, { ...usage, taxonID: 'gbif:2435261' }, { key: 1, datasetKey: checklistKey }],
  });
  const r = await runToolContract(gbifSearchSpecies, { q: 'Lynx', datasetKey: checklistKey });
  const { taxa } = gbifSearchSpecies.output.parse(r.structuredContent);
  expect(taxa.map((x) => x.checklistTaxonKey)).toEqual(['3WSJV', undefined, undefined]);
  expect(firstText(r.content)).toContain('3WSJV');
  expect(firstText(r.content)).not.toContain('gbif:2435261');
});

it.each([
  {},
  { taxonKey: 0, checklistTaxonKey: '8288' },
  { checklistTaxonKey: ' ' },
  { checklistTaxonKey: '' },
])('rejects invalid usage inputs %j before lookup', async (input) => {
  for (const tool of [gbifGetSpecies, gbifGetSpeciesChildren, gbifGetSpeciesClassification]) {
    const r = await runToolContract(tool, input);
    expect(r.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_arguments' });
  }
  expect(requests).toHaveLength(0);
});

it.each([[], [colLynx], [{ ...colLynx, datasetKey: BACKBONE_CHECKLIST_KEY, taxonID: '3wsjv' }]])(
  'reports no exact case-sensitive checklist usage (%#)',
  async (...results) => {
    bodies.push({ ...page, results });
    const r = await runToolContract(gbifGetSpecies, { checklistTaxonKey: '3wsjv' });
    expect(r.structuredContent?.error?.data).toMatchObject({
      reason: 'not_found',
      recovery: { hint: expect.stringContaining('gbif_search_species') },
    });
    expect(firstText(r.content)).toContain('3wsjv');
    expect(requests).toHaveLength(1);
  },
);

it.each([
  { ...colLookup, endOfRecords: false },
  { ...page, results: [colLynx, colLynx] },
])('never chooses an ambiguous or incomplete answer (%#)', async (body) => {
  bodies.push(body);
  const r = await runToolContract(gbifGetSpecies, { checklistTaxonKey: '3WSJV' });
  expect(r.structuredContent?.error?.message).toContain('unique');
  expect(requests).toHaveLength(1);
});

it.each([
  { body: { code: 'NE' }, expected: { iucnRedListCategory: 'NE' } },
  { body: { iucnTaxonID: '12520_1' }, expected: { iucnTaxonId: '12520_1' } },
  { body: new Response(null, { status: 204 }), expected: {} },
])(
  'preserves independent IUCN fields and a real no-content response (%#)',
  async ({ body, expected }) => {
    bodies.push(usage, body);
    const r = await runToolContract(gbifGetSpecies, { taxonKey: 2435261 });
    expect(requests.map((x) => x.pathname)).toEqual([
      '/v1/species/2435261',
      '/v1/species/2435261/iucnRedListCategory',
    ]);
    expect(r.structuredContent).toEqual({ ...usage, ...expected });
    if (expected.iucnTaxonId) expect(firstText(r.content)).toContain('12520&#95;1');
    if (expected.iucnRedListCategory) expect(firstText(r.content)).toContain('IUCN Red List:** NE');
    expect(JSON.stringify(r.content)).not.toContain('unavailable');
  },
);

it.each([new Response('', { status: 503 }), new Response(''), { code: 9 }])(
  'keeps the record and discloses an unavailable assessment (%#)',
  async (body) => {
    bodies.push(usage, body);
    const r = await runToolContract(gbifGetSpecies, { taxonKey: 2435261 });
    expect(r.structuredContent).toMatchObject({
      key: 2435261,
      notice: expect.stringContaining('unavailable'),
    });
    expect(JSON.stringify(r.content)).toContain('unavailable');
    expect(requests).toHaveLength(2);
  },
);

it.each([
  { ...usage, deleted: '2020-01-01' },
  { ...usage, rank: 'GENUS' },
  { ...usage, rank: undefined },
  { ...usage, datasetKey: undefined },
  colLynx,
])('skips assessment without a current Backbone species (%#)', async (raw) => {
  bodies.push(raw);
  const r = await runToolContract(gbifGetSpecies, { taxonKey: raw.key });
  expect(r.structuredContent?.key).toBe(raw.key);
  expect(requests).toHaveLength(1);
});

it.each(['assessment', 'alternatives'])(
  'never degrades caller cancellation during %s',
  async (mode) => {
    const controller = new AbortController();
    const reason = new DOMException('Caller cancelled', 'AbortError');
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      if (++calls === 1) return Response.json(mode === 'assessment' ? usage : tie);
      controller.abort(reason);
      throw reason;
    });
    if (mode === 'assessment') {
      const ctx = createMockContext({ errors: gbifGetSpecies.errors, signal: controller.signal });
      await expect(gbifGetSpecies.handler({ taxonKey: usage.key }, ctx)).rejects.toBe(reason);
    } else {
      const ctx = createMockContext({
        errors: gbifBulkMatchSpecies.errors,
        signal: controller.signal,
      });
      await expect(
        gbifBulkMatchSpecies.handler({ names: ['Amphibia'], strict: false }, ctx),
      ).rejects.toBe(reason);
    }
  },
);

it('combines IUCN, paging and synonym guidance without following the accepted key', async () => {
  bodies.push({ ...usage, key: 2435262, acceptedKey: 2435261 }, new Response('', { status: 503 }), {
    ...page,
    offset: 1000,
    limit: 1000,
    results: [],
  });
  const r = await runToolContract(gbifGetSpecies, {
    taxonKey: 2435262,
    related: 'synonyms',
    limit: 1001,
    offset: 1000,
  });
  expect(requests[2]?.pathname).toBe('/v1/species/2435262/synonyms');
  expect(requests[2]?.searchParams.get('limit')).toBe('1000');
  expect(r.structuredContent).toMatchObject({
    synonyms: [],
    endOfRecords: true,
    offset: 1000,
    limit: 1000,
  });
  expect(r.structuredContent).not.toHaveProperty('nextOffset');
  for (const text of [r.structuredContent?.notice, JSON.stringify(r.content)]) {
    for (const value of ['1001', 'offset 1000', 'acceptedKey 2435261', 'unavailable'])
      expect(text).toContain(value);
  }
});

it('walks vernacular name pages using the returned offset and actual row count', async () => {
  const options = { taxonKey: colLynx.key, related: 'vernacularNames' };
  bodies.push(
    colLynx,
    {
      ...page,
      endOfRecords: false,
      results: [
        { vernacularName: 'Achu idné', language: '' },
        { vernacularName: 'Puma', language: 'spa', country: 'CO', source: 'A | B' },
      ],
    },
    colLynx,
    { ...page, offset: 2, results: [] },
  );
  const a = await runToolContract(gbifGetSpecies, options);
  expect(Object.fromEntries(requests[1]!.searchParams)).toEqual({ offset: '0', limit: '100' });
  expect(a.structuredContent).toMatchObject({ nextOffset: 2, endOfRecords: false, limit: 100 });
  expect(a.structuredContent?.vernacularNames).toEqual([
    { vernacularName: 'Achu idné' },
    { vernacularName: 'Puma', language: 'spa', country: 'CO', source: 'A | B' },
  ]);
  for (const value of ['Achu idné', 'Puma', 'spa', 'CO', 'A &#124; B', 'offset 2'])
    expect(JSON.stringify(a.content)).toContain(value);
  const b = await runToolContract(gbifGetSpecies, {
    ...options,
    offset: a.structuredContent?.nextOffset,
  });
  expect(requests[3]?.searchParams.get('offset')).toBe('2');
  expect(b.structuredContent).toMatchObject({ vernacularNames: [], endOfRecords: true });
  expect(firstText(b.content)).toContain('Vernacular names (0)');
});

it('does not collapse overlapping distributions or invent an establishment means', async () => {
  const results = [
    {
      locality: 'Belgium',
      locationId: 'BE',
      country: 'BE',
      establishmentMeans: 'NATIVE',
      source: 'A',
      status: 'PRESENT',
    },
    { locality: 'Belgium', source: 'B' },
  ];
  bodies.push(colLynx, { ...page, results });
  const r = await runToolContract(gbifGetSpecies, {
    taxonKey: colLynx.key,
    related: 'distributions',
  });
  expect(r.structuredContent?.distributions).toEqual(results);
  expect(firstText(r.content).match(/Belgium/g)).toHaveLength(2);
  expect(firstText(r.content).match(/NATIVE/g)).toHaveLength(1);
});

it.each([
  new Response('', { status: 404 }),
  { ...page },
  { ...page, endOfRecords: false, results: [] },
])('distinguishes unavailable lists from empty pages (%#)', async (response) => {
  bodies.push(colLynx, response);
  const r = await runToolContract(gbifGetSpecies, {
    taxonKey: colLynx.key,
    related: 'distributions',
  });
  expect(r.structuredContent?.error?.data).toMatchObject({
    reason: 'related_unavailable',
    recovery: { hint: expect.stringContaining('omit related') },
  });
  expect(firstText(r.content)).toContain('omit related');
});

it.each([
  { limit: 1 },
  { offset: 0 },
  { related: 'names' },
  { related: 'synonyms', limit: 0 },
  { related: 'synonyms', offset: -1 },
  { related: 'distributions', limit: 1.2 },
])('refuses invalid related paging %j', async (extra) => {
  const r = await runToolContract(gbifGetSpecies, { taxonKey: 1, ...extra });
  expect(r.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_arguments' });
  expect(requests).toHaveLength(0);
});

it('preserves the primary tie on malformed verbose alternatives', async () => {
  bodies.push(tie, { alternatives: { unexpected: true } });
  const r = await runToolContract(gbifMatchSpecies, { name: 'Amphibia' });
  expect(r.structuredContent?.error?.data).toMatchObject({ reason: 'no_match' });
  expect(firstText(r.content)).toContain('alternatives could not be checked');
});

it('distinguishes an unreadable Catalogue lookup from a missing key', async () => {
  bodies.push({ endOfRecords: true });
  const r = await runToolContract(gbifGetSpecies, { checklistTaxonKey: '3WSJV' });
  expect(r.structuredContent?.error).toMatchObject({
    code: JsonRpcErrorCode.SerializationError,
    data: { retryable: false },
  });
  expect(firstText(r.content)).toContain('unexpected structure');
  expect(requests).toHaveLength(1);
});
