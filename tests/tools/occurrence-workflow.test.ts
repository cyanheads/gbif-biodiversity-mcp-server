/**
 * @fileoverview Occurrence workflow contracts through the real GBIF transport.
 * @module tests/tools/occurrence-workflow.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gbifCountOccurrences } from '@/mcp-server/tools/definitions/gbif-count-occurrences.tool.js';
import { gbifGetOccurrence } from '@/mcp-server/tools/definitions/gbif-get-occurrence.tool.js';
import { gbifGetSpeciesChildren } from '@/mcp-server/tools/definitions/gbif-get-species-children.tool.js';
import { gbifOccurrenceFacets } from '@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js';
import { gbifSearchOccurrences } from '@/mcp-server/tools/definitions/gbif-search-occurrences.tool.js';
import { exactCoordinateMatchNotice } from '@/mcp-server/tools/utils.js';
import { initGbifService } from '@/services/gbif/gbif-service.js';
import {
  BACKBONE_CHECKLIST_KEY,
  COL_XR_CHECKLIST_KEY,
  ESTABLISHMENT_MEANS_VALUES,
  TYPE_STATUS_VALUES,
} from '@/services/gbif/types.js';
import { runToolContract } from '../helpers/tool-contract.js';

const calls = [
  {
    name: 'search',
    controls: { limit: 3, offset: 2 },
    run: (args: Record<string, unknown>) => runToolContract(gbifSearchOccurrences, args),
  },
  {
    name: 'count',
    controls: {},
    run: (args: Record<string, unknown>) => runToolContract(gbifCountOccurrences, args),
  },
  {
    name: 'facets',
    controls: { facetLimit: 2, facetOffset: 1 },
    run: (args: Record<string, unknown>) =>
      runToolContract(gbifOccurrenceFacets, { facet: 'BASIS_OF_RECORD', ...args }),
  },
];
let requests: URL[];
let bodies: unknown[];

beforeEach(() => {
  requests = [];
  bodies = [];
  initGbifService(
    { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
    {} as StorageService,
    { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 1000 },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requests.push(new URL(url));
      if (!bodies.length) return new Response('Unexpected request', { status: 400 });
      return new Response(JSON.stringify(bodies.shift()));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('occurrence names and key diagnostics', () => {
  it('checks only the first ten distinct keys and distinguishes 404 from failed or incomplete responses', async () => {
    const keyList = [0, 0, 999999999, 2147483648, 206094766, 4, 5, 6, 7, 8, 9, 10];
    const replies = [
      Response.json({ count: 0 }),
      Response.json({ key: 0, datasetKey: BACKBONE_CHECKLIST_KEY, nubKey: 0 }),
      new Response('', { status: 404 }),
      new Response('', { status: 400 }),
      Response.json({ key: 206094766, datasetKey: '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed' }),
      Response.json({ key: 4 }),
      new Response('', { status: 503 }),
      new Response('bad json'),
      Response.json({ key: 700, datasetKey: '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed' }),
      Response.json({ key: 8, datasetKey: BACKBONE_CHECKLIST_KEY }),
      Response.json({ key: 9, datasetKey: BACKBONE_CHECKLIST_KEY }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requests.push(new URL(url));
        return replies.shift();
      }),
    );
    const result = await runToolContract(gbifCountOccurrences, {
      taxonKey: keyList,
      checklistKey: BACKBONE_CHECKLIST_KEY,
    });
    expect(requests.slice(1).map((r) => r.pathname)).toEqual(
      [0, 999999999, 2147483648, 206094766, 4, 5, 6, 7, 8, 9].map((k) => `/v1/species/${k}`),
    );
    const notice = result.structuredContent?.notice;
    expect(notice).toContain('999999999 (HTTP 404)');
    expect(notice).toContain('206094766 belongs to checklist');
    expect(notice).toContain('no Backbone mapping');
    expect(notice).not.toMatch(/taxonKey (0|2147483648|[4-9]) /);
    expect(JSON.stringify(result.content)).toContain('999999999 (HTTP 404)');
  });
  it('only reports a confirmed Catalogue of Life miss and preserves numeric and dotted keys', async () => {
    bodies.push(
      { count: 0 },
      { usage: { key: '8288' } },
      { diagnostics: { matchType: 'NONE' } },
      {},
      { diagnostics: { matchType: 'NONE' }, usage: { key: 'SH0156900.10FU' } },
    );
    const keys = ['8288', 'ZZZZZZ', 'BOLD.ACV6643', 'SH0156900.10FU'];
    const result = await runToolContract(gbifSearchOccurrences, {
      checklistKey: COL_XR_CHECKLIST_KEY,
      checklistTaxonKey: keys,
    });
    expect(
      requests
        .slice(1)
        .map((r) => [
          r.pathname,
          r.searchParams.get('usageKey'),
          r.searchParams.get('checklistKey'),
        ]),
    ).toEqual(keys.map((key) => ['/v2/species/match', key, COL_XR_CHECKLIST_KEY]));
    expect(result.structuredContent?.notice).toContain('checklistTaxonKey ZZZZZZ');
    expect(result.structuredContent?.notice).not.toMatch(/8288|ACV6643|10FU/);
  });
  it.each(['TAXON_MATCH_HIGHERRANK', 'TAXON_MATCH_FUZZY', 'TAXON_MATCH_NONE'])(
    'checks the source for %s only on detail',
    async (issue) => {
      const row = { key: 5938033537, issues: [issue] };
      bodies.push({ count: 1, results: [row] }, row, {
        'http://rs.tdwg.org/dwc/terms/scientificName': 'Chauliognathus lugubris',
      });
      const search = await runToolContract(gbifSearchOccurrences, {});
      expect(JSON.stringify(search.content)).toContain('## Unknown taxon');
      const detail = await runToolContract(gbifGetOccurrence, { occurrenceKey: row.key });
      expect(detail.structuredContent?.verbatimScientificName).toBe('Chauliognathus lugubris');
      expect(JSON.stringify(detail.content)).toContain('## Chauliognathus lugubris');
      expect(requests.map((r) => r.pathname)).toEqual([
        '/v1/occurrence/search',
        '/v1/occurrence/5938033537',
        '/v1/occurrence/5938033537/verbatim',
      ]);
    },
  );
  it('does not replace an existing name or invent a missing Darwin Core term', async () => {
    const named = {
      key: 1,
      issues: ['TAXON_MATCH_NONE'],
      verbatimScientificName: 'A',
      canonicalName: 'A',
      scientificName: 'A',
    };
    bodies.push(
      named,
      { key: 2, issues: ['TAXON_ID_NOT_FOUND'] },
      { key: 3, issues: ['TAXON_MATCH_NONE'] },
      {},
    );
    const a = await runToolContract(gbifGetOccurrence, { occurrenceKey: 1 });
    expect(a.structuredContent).toMatchObject(named);
    expect(JSON.stringify(a.content)).toContain('**Canonical name:** A');
    for (const occurrenceKey of [2, 3]) {
      const result = await runToolContract(gbifGetOccurrence, { occurrenceKey });
      expect(result.structuredContent).toMatchObject({ key: occurrenceKey });
      expect(result.structuredContent?.verbatimScientificName).toBeUndefined();
      expect(result.structuredContent?.verbatimNameNotice).toBeUndefined();
    }
    expect(requests.map((r) => r.pathname)).toEqual([
      '/v1/occurrence/1',
      '/v1/occurrence/2',
      '/v1/occurrence/3',
      '/v1/occurrence/3/verbatim',
    ]);
  });
  it.each(['{', 'null', '{"http://rs.tdwg.org/dwc/terms/scientificName":5}'])(
    'keeps detail on unreadable verbatim data %s',
    async (body) => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(Response.json({ key: 1, issues: ['TAXON_MATCH_FUZZY'] }))
        .mockResolvedValueOnce(new Response(body));
      const result = await runToolContract(gbifGetOccurrence, { occurrenceKey: 1 });
      expect(result.structuredContent).toMatchObject({
        key: 1,
        verbatimNameNotice: expect.stringContaining('Retry later'),
      });
      expect(JSON.stringify(result.content)).toContain('Retry later');
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );
  it.for([42, {}, [], '  '])('ignores unusable verbatim name %j', async (value) => {
    const row = { key: 1, scientificName: 'Sciurus', verbatimScientificName: value };
    bodies.push({ count: 1, results: [row] }, row);
    const search = await runToolContract(gbifSearchOccurrences, {});
    const detail = await runToolContract(gbifGetOccurrence, { occurrenceKey: 1 });
    expect(search.structuredContent?.occurrences).toMatchObject([{ key: 1 }]);
    expect(detail.structuredContent?.key).toBe(1);
    for (const result of [search, detail]) {
      expect(JSON.stringify(result.structuredContent)).not.toContain('verbatimScientificName');
      expect(JSON.stringify(result.content)).toContain('## Sciurus');
    }
  });
  it('keeps valid links and reasons beside invalid optional metadata', async () => {
    bodies.push(
      { key: 1 },
      {
        relatedOccurrences: [
          {
            occurrence: {
              gbifId: '2',
              year: '2001',
              catalogNumber: 123,
              recordedBy: ['A', null],
              institutionCode: 'B',
            },
            reasons: ['SAME_DATE'],
          },
          { occurrence: { gbifId: '3', recordedBy: 'invalid' }, reasons: ['SAME_SPECIMEN'] },
        ],
      },
    );
    const result = await runToolContract(gbifGetOccurrence, {
      occurrenceKey: 1,
      includeRelated: true,
    });
    expect(result.structuredContent?.relatedOccurrences).toEqual([
      { key: 2, reasons: ['SAME_DATE'], institutionCode: 'B' },
      { key: 3, reasons: ['SAME_SPECIMEN'] },
    ]);
    expect(JSON.stringify(result.content)).toContain('SAME_DATE');
    expect(JSON.stringify(result.content)).not.toMatch(/invalid|2001/);
  });
  it.each([400, 401, 403, 404, 422, 429, 503])(
    'keeps detail on a verbatim HTTP %s without retrying',
    async (status) => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(Response.json({ key: 1, issues: ['TAXON_MATCH_FUZZY'] }))
        .mockResolvedValueOnce(new Response('', { status }));
      const result = await runToolContract(gbifGetOccurrence, { occurrenceKey: 1 });
      expect(result.structuredContent).toMatchObject({
        key: 1,
        verbatimNameNotice: expect.stringContaining('Retry later'),
      });
      expect(JSON.stringify(result.content)).toContain('Retry later');
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );
  it('reads the verbatim record alongside related links and preserves sparse link metadata', async () => {
    const source = Promise.withResolvers<Response>();
    const link = {
      datasetKey: 'b5cdf794-8fa4-4a85-8b26-755d087bf531',
      scientificName: 'Quercus × sternbergii',
      basisOfRecord: 'PRESERVED_SPECIMEN',
      institutionCode: 'MNHN',
      collectionCode: 'P',
      catalogNumber: 'P00861407',
      countryCode: 'US',
      year: 2022,
    };
    const reasons = ['SAME_DATE'];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/verbatim')) {
          source.resolve(
            Response.json({
              'http://rs.tdwg.org/dwc/terms/scientificName': 'Quercus × sternbergii',
            }),
          );
          return source.promise;
        }
        if (url.endsWith('/related')) {
          await source.promise;
          return Response.json({
            relatedOccurrences: [
              {
                occurrence: {
                  gbifId: '4152910306',
                  ...link,
                  recordNumber: null,
                  recordedBy: ['Sternberg, G.', 'Richardson, D.'],
                  taxonKey: 'CDY2T',
                },
                reasons,
              },
              {
                occurrence: { gbifId: '4101546316', recordNumber: '20221009-5', recordedBy: [] },
                reasons,
              },
            ],
          });
        }
        return Response.json({ key: 4898035547, issues: ['TAXON_MATCH_NONE'] });
      }),
    );
    const result = await runToolContract(gbifGetOccurrence, {
      occurrenceKey: 4898035547,
      includeRelated: true,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.structuredContent?.verbatimScientificName).toBe('Quercus × sternbergii');
    expect(result.structuredContent?.relatedOccurrences).toEqual([
      { key: 4152910306, reasons, ...link, recordedBy: 'Sternberg, G.|Richardson, D.' },
      { key: 4101546316, reasons, recordNumber: '20221009-5' },
    ]);
    for (const value of [...Object.values(link), '20221009-5', 'Sternberg, G.&#124;Richardson, D.'])
      expect(JSON.stringify(result.content)).toContain(String(value));
  });
  it.each(['key', 'verbatim'])('propagates caller cancellation during %s lookup', async (kind) => {
    const controller = new AbortController();
    const reason = new Error('caller cancelled');
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        Response.json(kind === 'key' ? { count: 0 } : { key: 1, issues: ['TAXON_MATCH_NONE'] }),
      )
      .mockImplementationOnce(async () => {
        controller.abort(reason);
        throw reason;
      });
    const result =
      kind === 'key'
        ? gbifCountOccurrences.handler(
            gbifCountOccurrences.input.parse({ taxonKey: 1 }),
            createMockContext({ signal: controller.signal, errors: gbifCountOccurrences.errors }),
          )
        : gbifGetOccurrence.handler(
            gbifGetOccurrence.input.parse({ occurrenceKey: 1 }),
            createMockContext({ signal: controller.signal, errors: gbifGetOccurrence.errors }),
          );
    await expect(result).rejects.toBe(reason);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(calls)('$name makes no lookup for a nonzero total on an empty page', async ({ run }) => {
    bodies.push({ count: 3, results: [], facets: [] });
    const result = await run({ taxonKey: 0 });
    expect(result.isError).not.toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.searchParams.get('taxonKey')).toBe('0');
  });

  it.each(calls)('$name identifies foreign checklist keys on zero totals', async ({ run }) => {
    bodies.push(
      { count: 0, results: [], facets: [] },
      {
        key: 152543218,
        datasetKey: '6d9e952f-948c-4483-9807-575348147c7e',
        nubKey: 2498252,
      },
    );
    const result = await run({ taxonKey: 152543218 });
    expect(result.structuredContent?.notice).toContain('2498252');
    expect(JSON.stringify(result.content)).toContain('6d9e952f-948c-4483-9807-575348147c7e');
    expect(requests[1]?.pathname).toBe('/v1/species/152543218');
  });

  it('heads search and detail with the interpreted scientific name', async () => {
    const row = {
      key: 6450794310,
      scientificName: 'Exidia reflexa F.Wu',
      canonicalName: 'Exidia repleta',
      verbatimScientificName: 'Exidia repleta Spirin & Viner',
    };
    bodies.push(row, { count: 1, results: [row] });
    const detail = await runToolContract(gbifGetOccurrence, { occurrenceKey: row.key });
    const search = await runToolContract(gbifSearchOccurrences, { taxonKey: 12195675 });
    for (const response of [detail, search]) {
      expect(JSON.stringify(response.content)).toContain('## Exidia reflexa F.Wu');
      expect(JSON.stringify(response.content)).toContain('Exidia repleta Spirin &#38; Viner');
    }
    expect(detail.structuredContent).toMatchObject(row);
    expect(search.structuredContent).toMatchObject({ occurrences: [row] });
    expect(requests).toHaveLength(2);
  });
});

describe('occurrence filter parity', () => {
  it('normalizes alternate continent spellings and accepts numeric padding on days', async () => {
    population();
    const result = await runToolContract(gbifCountOccurrences, {
      continent: ['North America', 'north-america', 'NorthAmerica', 'South.America'],
      startDayOfYear: ' 10, 25 ',
    });
    expect(result.structuredContent?.scope).toMatchObject({
      continent: ['NORTH_AMERICA', 'NORTH_AMERICA', 'NORTH_AMERICA', 'SOUTH_AMERICA'],
    });
    expect(requests[0]?.searchParams.getAll('continent')).toEqual([
      'NORTH_AMERICA',
      'NORTH_AMERICA',
      'NORTH_AMERICA',
      'SOUTH_AMERICA',
    ]);
  });
  it.each(calls)(
    '$name sends and echoes the same normalized fields on GET and POST',
    async ({ run, controls }) => {
      const input = {
        q: 'road kill',
        verbatimScientificName: 'Name & author ',
        continent: ['europe', ' NORTH_AMERICA '],
        startDayOfYear: '*,150',
        lifeStage: ['larva', ' ADULT '],
        sex: ' female ',
      };
      const scope = {
        ...input,
        continent: ['EUROPE', 'NORTH_AMERICA'],
        lifeStage: ['Larva', 'Adult'],
        sex: 'Female',
        occurrenceStatus: 'PRESENT',
      };
      for (const taxonKey of [5133088, Array(300).fill(5133088)]) {
        population();
        const result = await run({ ...input, taxonKey, ...controls });
        expect(result.structuredContent).toMatchObject({
          scope: { ...scope, taxonKey },
          notice: expect.stringContaining('any term'),
        });
        for (const text of [
          'any term',
          'Absence records',
          'NORTH_AMERICA',
          'Larva',
          'Name & author ',
          'Female',
          '*,150',
          'road kill',
        ])
          expect(JSON.stringify(result.content)).toContain(text);
      }
      const params = requests[0]?.searchParams;
      for (const [field, value] of Object.entries(scope))
        expect(params?.getAll(field)).toEqual([value].flat());
      expect(requests[1]?.pathname).toBe('/v1/occurrence/search/predicate');
      const body = JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body));
      expect(body).toMatchObject({
        q: 'road kill',
        predicate: {
          type: 'and',
          predicates: expect.arrayContaining([
            { key: 'VERBATIM_SCIENTIFIC_NAME', type: 'equals', value: 'Name & author' },
            { key: 'CONTINENT', type: 'in', values: ['EUROPE', 'NORTH_AMERICA'] },
            { key: 'START_DAY_OF_YEAR', type: 'equals', value: '*,150' },
            { key: 'LIFE_STAGE', type: 'in', values: ['Larva', 'Adult'] },
            { key: 'SEX', type: 'equals', value: 'Female' },
          ]),
        },
      });
      expect(requests).toHaveLength(2);
    },
  );
  it.each(calls)('$name handles empty and invalid filters before dispatch', async ({ run }) => {
    for (const field of [
      'continent',
      'lifeStage',
      'sex',
      'q',
      'verbatimScientificName',
      'startDayOfYear',
    ]) {
      const invalid = ['continent', 'lifeStage', 'sex'].includes(field)
        ? [[' '], ['invalid']]
        : [' '];
      for (const member of invalid) {
        const result = await run({ [field]: member });
        const path = Array.isArray(member) ? `${field}[0]` : field;
        expect(result.structuredContent?.error).toMatchObject({
          message: expect.stringContaining(path),
          data: {
            reason: 'invalid_filter',
            recovery: { hint: expect.stringContaining('startDayOfYear') },
          },
        });
        expect(JSON.stringify(result.content)).toContain(field);
      }
    }
    expect(requests).toHaveLength(0);
    population();
    const empty = await run({
      continent: '',
      lifeStage: '',
      sex: '',
      q: '',
      verbatimScientificName: '',
      startDayOfYear: '',
    });
    expect(empty.structuredContent?.scope).toEqual({ occurrenceStatus: 'PRESENT' });
  });
  it.each(['road kill', '"road kill"', 'road-kill', 'Doñana Málaga', '木-花'])(
    'warns on several terms in %s',
    async (q) => {
      bodies.push({ count: 0 });
      const result = await runToolContract(gbifCountOccurrences, { q, occurrenceStatus: 'ANY' });
      expect(result.structuredContent?.notice).toContain('any term');
    },
  );
  it.each(['  roadkill  ', '"roadkill"', 'Doñana', '  -  '])(
    'does not infer multiple terms in %s',
    async (q) => {
      population();
      const result = await runToolContract(gbifCountOccurrences, { q, occurrenceStatus: 'ANY' });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.notice).toBeUndefined();
    },
  );
  it('keeps q alone at the root and scientificName on GET', async () => {
    const q = 'roadkill '.repeat(500);
    population();
    population();
    await runToolContract(gbifCountOccurrences, { q, occurrenceStatus: 'ANY' });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toEqual({
      q,
      limit: 0,
      offset: 0,
    });
    await runToolContract(gbifCountOccurrences, { q, scientificName: 'Erinaceus europaeus' });
    expect(requests[1]?.pathname).toBe('/v1/occurrence/search');
    expect(requests[1]?.searchParams.get('q')).toBe(q);
    expect(requests[1]?.searchParams.get('scientificName')).toBe('Erinaceus europaeus');
  });
  it.each([1, 366, '001', '60,150', '*,150', '60,*', '1,366', '2,2'])(
    'accepts day %s',
    async (startDayOfYear) => {
      population();
      const result = await runToolContract(gbifCountOccurrences, { startDayOfYear });
      expect(result.structuredContent?.scope).toMatchObject({ startDayOfYear });
      expect(requests[0]?.searchParams.get('startDayOfYear')).toBe(String(startDayOfYear));
    },
  );
  it.each([
    0,
    367,
    0.5,
    '0',
    '367',
    '150,60',
    '1.2',
    '1e2',
    '*',
    '*,*',
    '1,2,3',
    '1,',
    '*,367',
    '0,*',
    ' * ,2',
  ])('rejects day %s', async (startDayOfYear) => {
    const result = await runToolContract(gbifCountOccurrences, { startDayOfYear });
    expect(result.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_filter' });
    expect(requests).toHaveLength(0);
  });
  it.each([
    ['CONTINENT', 'continent', 'NORTH_AMERICA'],
    ['LIFE_STAGE', 'lifeStage', 'Caterpillar'],
    ['SEX', 'sex', 'Other'],
    ['START_DAY_OF_YEAR', 'startDayOfYear', '366'],
    ['VERBATIM_SCIENTIFIC_NAME', 'verbatimScientificName', 'a × b'],
  ])('pages and reapplies %s', async (facet, filter, name) => {
    bodies.push(
      {
        count: 20,
        facets: [
          {
            field: facet,
            counts: [
              { name, count: 12 },
              { name: 'other', count: 8 },
            ],
          },
        ],
      },
      { count: 12 },
      { count: 20, facets: [] },
    );
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet,
      facetLimit: 1,
      includeLabels: true,
      q: 'road kill',
    });
    expect(result.structuredContent).toMatchObject({
      truncated: true,
      notice: expect.stringContaining('any term'),
      counts: [{ name, count: 12 }],
    });
    expect(JSON.stringify(result.content)).toContain(name);
    const page = gbifOccurrenceFacets.output.parse(result.structuredContent);
    await runToolContract(gbifCountOccurrences, { [filter]: page.counts[0]?.name });
    expect(requests[1]?.searchParams.get(filter)).toBe(name);
    const past = await runToolContract(gbifOccurrenceFacets, { facet, facetOffset: 5 });
    expect(past.structuredContent?.notice).toContain('facetOffset 5');
    expect(requests).toHaveLength(3);
  });
});

function population() {
  bodies.push({
    count: 31,
    results: [],
    facets: [{ field: 'BASIS_OF_RECORD', counts: [{ name: 'HUMAN_OBSERVATION', count: 31 }] }],
  });
}

it('explains cluster exclusion and how to inspect candidates on each occurrence filter', () => {
  for (const tool of [gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets]) {
    const guidance = tool.input.shape.isInCluster.description;
    expect(guidance).toMatch(/false.*every.*representative/i);
    expect(guidance).toContain('includeRelated');
  }
});

describe('country aliases and record-level IUCN scope', () => {
  it('keeps country and IUCN notices when a facet page is clamped and truncated', async () => {
    bodies.push({
      count: 1000,
      facets: [
        {
          field: 'YEAR',
          counts: Array.from({ length: 1000 }, (_, index) => ({
            name: String(1900 + index),
            count: 1,
          })),
        },
      ],
    });
    const result = await runToolContract(gbifOccurrenceFacets, {
      country: 'Costa Rica',
      facet: 'YEAR',
      facetLimit: 1000,
      iucnRedListCategory: 'NE',
    });
    expect(result.structuredContent).toMatchObject({
      facetLimit: 999,
      truncated: true,
      scope: { country: 'CR', iucnRedListCategory: 'NE' },
    });
    expect(requests[0]?.searchParams.get('facetLimit')).toBe('1000');
    for (const notice of ['Normalized country to CR', 'synonym can carry NE', 'facetOffset 999']) {
      expect(result.structuredContent?.notice).toEqual(expect.stringContaining(notice));
      expect(result.content).toContainEqual({
        type: 'text',
        text: expect.stringContaining(notice),
      });
    }
  });

  it.each(calls)(
    '$name sends and echoes canonical codes after resolving every alias',
    async ({ run }) => {
      population();
      const result = await run({
        country: ['Romania', 'rOu', 'pt', 'UNITED_KINGDOM', 'ZZ'],
        publishingCountry: 'aAa',
      });
      expect(result.isError).not.toBe(true);
      const countries = ['RO', 'RO', 'PT', 'GB', 'ZZ'];
      expect(requests[0]?.searchParams.getAll('country')).toEqual(countries);
      expect(requests[0]?.searchParams.get('publishingCountry')).toBe('AA');
      expect(result.structuredContent).toMatchObject({
        scope: { country: countries, publishingCountry: 'AA' },
        notice: expect.stringContaining('Normalized publishingCountry to AA'),
      });
      expect(result.content).toContainEqual({
        type: 'text',
        text: expect.stringContaining('Normalized publishingCountry to AA'),
      });
    },
  );

  it.each(calls)(
    '$name preserves the scope and explains a category-filtered zero',
    async ({ run }) => {
      bodies.push({ count: 0, results: [], facets: [] });
      const result = await run({ country: 'CR', iucnRedListCategory: 'CR' });
      expect(requests[0]?.searchParams.get('iucnRedListCategory')).toBe('CR');
      expect(result.structuredContent).toMatchObject({
        scope: { country: 'CR', iucnRedListCategory: 'CR' },
        notice: expect.stringContaining('synonym can carry NE'),
      });
      expect(result.structuredContent?.notice).toEqual(expect.stringContaining('Absence records'));
      expect(result.content).toContainEqual({
        type: 'text',
        text: expect.stringContaining('synonym can carry NE'),
      });
    },
  );
});

describe('existing occurrence behavior', () => {
  it.each(calls)('$name preserves country, verbatim filters and absence scope', async ({ run }) => {
    population();
    const result = await run({
      taxonKey: 0,
      country: 'GB',
      publishingCountry: 'US',
      stateProvince: ' England ',
      year: '2020,2024',
      occurrenceStatus: 'ABSENT',
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ occurrenceStatus: 'ABSENT' });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('Only absence records'),
        }),
      ]),
    );
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]!.searchParams)).toMatchObject({
      taxonKey: '0',
      country: 'GB',
      publishingCountry: 'US',
      stateProvince: ' England ',
      year: '2020,2024',
      occurrenceStatus: 'ABSENT',
    });
    expect(bodies).toHaveLength(0);
  });
  it.each([
    'HUMAN_OBSERVATION',
    'MACHINE_OBSERVATION',
    'PRESERVED_SPECIMEN',
    'LIVING_SPECIMEN',
    'MATERIAL_SAMPLE',
    'MATERIAL_CITATION',
    'OCCURRENCE',
    'LITERATURE',
  ])('search and facets preserve existing basis %s', async (basisOfRecord) => {
    for (const { run } of calls) {
      population();
      expect((await run({ basisOfRecord, occurrenceStatus: 'ANY' })).isError).not.toBe(true);
      expect(requests.at(-1)!.searchParams.get('basisOfRecord')).toBe(basisOfRecord);
      expect(requests.at(-1)!.searchParams.has('occurrenceStatus')).toBe(false);
    }
  });
});

describe('closed occurrence vocabularies', () => {
  const lists = {
    mediaType: ['Sound', 'MovingImage'],
    typeStatus: ['Holotype', 'Isotype'],
    establishmentMeans: ['introduced', 'native'],
    license: ['CC0_1_0', 'CC_BY_4_0'],
    iucnRedListCategory: ['CR', 'EN'],
  };

  it.each(calls)(
    '$name preserves scalar scope and accepts a union in each vocabulary',
    async ({ run }) => {
      const scalars = {
        mediaType: 'Sound',
        typeStatus: 'Holotype',
        establishmentMeans: 'native',
        license: 'CC0_1_0',
        iucnRedListCategory: 'VU',
      };
      for (const [args, applied] of [
        [scalars, scalars],
        [
          { mediaType: 'stillimage', license: 'cc_by_4_0' },
          { mediaType: 'StillImage', license: 'CC_BY_4_0' },
        ],
        [
          { mediaType: ' StillImage ', license: ' CC_BY_4_0 ' },
          { mediaType: 'StillImage', license: 'CC_BY_4_0' },
        ],
        [
          {
            ...lists,
            typeStatus: ['holotype', ' Isotype '],
            establishmentMeans: [' INTRODUCED ', 'Native'],
          },
          lists,
        ],
        [{ typeStatus: [' Type '] }, { typeStatus: ['Type'] }],
      ] as const) {
        population();
        const result = await run(args);
        expect(result.structuredContent?.scope).toEqual({
          ...applied,
          occurrenceStatus: 'PRESENT',
        });
        const text = result.content
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join('\n');
        for (const [field, values] of Object.entries(applied)) {
          expect(requests.at(-1)?.searchParams.getAll(field)).toEqual([values].flat());
          expect(text).toContain(`"${field}":${JSON.stringify(values)}`);
        }
      }
      expect(requests).toHaveLength(5);
    },
  );

  it.each(calls)(
    '$name rejects the whole list before dispatch on an invalid member',
    async ({ run }) => {
      for (const field of Object.keys(lists)) {
        const empty = await run({ [field]: [] });
        expect(empty.structuredContent?.error).toMatchObject({
          data: { reason: 'invalid_arguments' },
        });
        expect(JSON.stringify(empty.content)).toContain(field);
      }
      for (const [field, values] of [
        ['mediaType', ['Sound', 'Video']],
        ['license', ['CC0_1_0', 'BY']],
        ['iucnRedListCategory', ['CR', 'XX']],
      ] as const) {
        const invalid = await run({ [field]: values });
        expect(invalid.structuredContent?.error).toMatchObject({
          data: { reason: 'invalid_arguments' },
        });
        expect(JSON.stringify(invalid.content)).toContain(field);
      }
      for (const [field, values] of [
        ['typeStatus', ['Holotype', 'Holotipo']],
        ['establishmentMeans', ['introduced', ' ']],
      ] as const) {
        const invalid = await run({ [field]: values });
        const path = `${field}[1]`;
        expect(invalid.structuredContent?.error).toMatchObject({
          message: expect.stringContaining(path),
          data: { reason: 'invalid_filter' },
        });
        expect(invalid.content).toContainEqual({
          type: 'text',
          text: expect.stringContaining(`${field}\\[1\\]`),
        });
      }
      expect(requests).toHaveLength(0);
    },
  );
});

describe('complete basis vocabulary (#60)', () => {
  it.each(['FOSSIL_SPECIMEN', 'OBSERVATION', 'UNKNOWN'])(
    'round-trips returned %s without changing status scope',
    async (basisOfRecord) => {
      for (const { run } of calls) {
        bodies.push({
          count: 7,
          results: [{ key: 1, basisOfRecord }],
          facets: [{ field: 'BASIS_OF_RECORD', counts: [{ name: basisOfRecord, count: 7 }] }],
        });
        const result = await run({ basisOfRecord, occurrenceStatus: 'ABSENT' });
        expect(result.isError).not.toBe(true);
        expect(JSON.stringify(result.structuredContent)).toContain(basisOfRecord);
        expect(JSON.stringify(result.content)).toContain(basisOfRecord);
        expect(requests.at(-1)!.searchParams.get('basisOfRecord')).toBe(basisOfRecord);
        expect(requests.at(-1)!.searchParams.get('occurrenceStatus')).toBe('ABSENT');
      }
    },
  );
  it.each(calls)('$name rejects unknown vocabulary without a request', async ({ run }) => {
    expect((await run({ basisOfRecord: 'INVENTED' })).isError).toBe(true);
    expect(requests).toHaveLength(0);
  });
});

describe('exact pagination (#62)', () => {
  // Captured YEAR ranking for lion, ZA, 2020–2024 (total 1759).
  const years = [
    { name: '2024', count: 567 },
    { name: '2023', count: 444 },
    { name: '2022', count: 393 },
    { name: '2021', count: 196 },
    { name: '2020', count: 159 },
  ];
  it('walks first, second, final and past-end ranked slices without losing the lookahead', async () => {
    for (const [offset, upstream, names, truncated] of [
      [0, years.slice(0, 3), ['2024', '2023'], true],
      [2, years.slice(2, 5), ['2022', '2021'], true],
      [4, years.slice(4), ['2020'], false],
      [6, [], [], false],
    ] as const) {
      bodies.push({ count: 1759, facets: [{ field: 'YEAR', counts: upstream }] });
      const result = await runToolContract(gbifOccurrenceFacets, {
        facet: 'YEAR',
        facetLimit: 2,
        facetOffset: offset,
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        counts: names.map((name) => ({ name })),
        facetOffset: offset,
        facetLimit: 2,
      });
      expect(result.structuredContent?.truncated).toBe(truncated ? true : undefined);
      expect(requests.at(-1)!.searchParams.get('facetLimit')).toBe('3');
      expect(requests.at(-1)!.searchParams.get('facetOffset')).toBe(String(offset));
      const text = JSON.stringify(result.content);
      if (truncated) expect(text).toContain(`facetOffset ${offset + 2}`);
      if (offset === 6) {
        expect(text).toContain('Reset facetOffset to 0');
        expect(text).not.toContain('may match zero');
      }
      expect(text.split('Absence records').length - 1).toBe(1);
    }
    expect(requests).toHaveLength(4);
  });
  it('does not claim an exact full final page continues', async () => {
    bodies.push({ count: 1759, facets: [{ field: 'YEAR', counts: years }] });
    const result = await runToolContract(gbifOccurrenceFacets, { facet: 'YEAR', facetLimit: 5 });
    expect(result.structuredContent?.counts).toHaveLength(5);
    for (const key of ['truncated', 'shown', 'cap'])
      expect(result.structuredContent).not.toHaveProperty(key);
    expect(JSON.stringify(result.content)).not.toContain('more may exist');
  });
  it('requests one lookahead for a page of 100', async () => {
    bodies.push({
      count: 101,
      facets: [
        {
          field: 'YEAR',
          counts: Array.from({ length: 101 }, (_, i) => ({ name: String(2026 - i), count: 1 })),
        },
      ],
    });
    const result = await runToolContract(gbifOccurrenceFacets, { facet: 'YEAR', facetLimit: 100 });
    expect(result.structuredContent?.counts).toHaveLength(100);
    expect(result.structuredContent).toMatchObject({ truncated: true, shown: 100, cap: 100 });
    expect(JSON.stringify(result.content)).toContain('facetOffset 100');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.searchParams.get('facetLimit')).toBe('101');
  });
  it.each([
    { count: 0, phrase: 'matched zero occurrences' },
    { count: 17, phrase: 'dimension has no data' },
  ])('distinguishes empty first page with count $count', async ({ count, phrase }) => {
    bodies.push({ count, facets: [] });
    const result = await runToolContract(gbifOccurrenceFacets, { facet: 'YEAR' });
    expect(result.structuredContent?.notice).toContain(phrase);
    expect(JSON.stringify(result.content)).toContain(phrase);
  });
  it('treats empty later children as an exhausted page after validating existence', async () => {
    bodies.push({ results: [], offset: 1000, limit: 3, endOfRecords: true }, { key: 2435194 });
    const result = await runToolContract(gbifGetSpeciesChildren, {
      taxonKey: 2435194,
      offset: 1000,
      limit: 3,
    });
    expect(result.structuredContent).toMatchObject({
      children: [],
      offset: 1000,
      endOfRecords: true,
    });
    expect(result.structuredContent?.notice).toContain('Reset offset to 0');
    expect(JSON.stringify(result.content)).not.toContain('no direct children');
    expect(requests.map((url) => url.pathname)).toEqual([
      '/v1/species/2435194/children',
      '/v1/species/2435194',
    ]);
  });
});

describe('independent location facts (#63)', () => {
  for (const coordinates of [
    { decimalLatitude: 0, decimalLongitude: 0 },
    { decimalLatitude: 0 },
    { decimalLongitude: 0 },
    {},
  ]) {
    for (const uncertainty of [
      { coordinateUncertaintyInMeters: 0 },
      { coordinateUncertaintyInMeters: 30069 },
      {},
    ]) {
      it(`renders ${JSON.stringify({ ...coordinates, ...uncertainty })} on both tools`, async () => {
        const record = { key: 6195383812, ...coordinates, ...uncertainty };
        for (const run of [
          () => runToolContract(gbifSearchOccurrences, {}),
          () => runToolContract(gbifGetOccurrence, { occurrenceKey: 6195383812 }),
        ]) {
          bodies.push(requests.length % 2 === 0 ? { count: 1, results: [record] } : record);
          const result = await run();
          expect(result.isError).not.toBe(true);
          const structured = result.structuredContent?.occurrences
            ? (result.structuredContent.occurrences as unknown[])[0]
            : result.structuredContent;
          expect(structured).toMatchObject(record);
          const text = JSON.stringify(result.content);
          if ('decimalLatitude' in coordinates)
            expect(text).toContain('Latitude:** 0 decimal degrees');
          if ('decimalLongitude' in coordinates)
            expect(text).toContain('Longitude:** 0 decimal degrees');
          if ('coordinateUncertaintyInMeters' in uncertainty)
            expect(text).toContain(
              `Coordinate uncertainty:** ${uncertainty.coordinateUncertaintyInMeters} m`,
            );
          else expect(text).not.toContain('Coordinate uncertainty:**');
          if (Object.keys(coordinates).length)
            expect(text).not.toContain('Coordinates:** Not available');
        }
        expect(requests).toHaveLength(2);
      });
    }
  }
});

describe('spatial intersection (#64)', () => {
  it('advertises intersection rather than precedence', () => {
    expect(gbifSearchOccurrences.input.shape.geometry.description).toContain('intersect');
    expect(gbifSearchOccurrences.input.shape.geometry.description).not.toContain('precedence');
  });
  const geometry = 'POLYGON((15 -35,35 -35,35 -20,15 -20,15 -35))';
  it.each([undefined, '-35,-20', '45,50'])(
    'preserves simultaneous forwarding for latitude %s',
    async (decimalLatitude) => {
      population();
      const result = await runToolContract(gbifSearchOccurrences, {
        geometry,
        decimalLatitude,
        decimalLongitude: '15,35',
      });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.searchParams.get('geometry')).toBe(geometry);
      expect(requests[0]!.searchParams.get('decimalLongitude')).toBe('15,35');
      expect(requests[0]!.searchParams.get('decimalLatitude')).toBe(decimalLatitude ?? null);
    },
  );
});

describe('equivalent population filters (#70)', () => {
  /** Every biological filter at once, each in a form a lossy forward would alter. */
  const everyFilter = {
    taxonKey: 0,
    scientificName: ' Panthera leo ',
    country: 'ZA',
    publishingCountry: 'US',
    stateProvince: ' Limpopo ',
    decimalLatitude: '-35,-20',
    decimalLongitude: '15,35',
    geometry: 'POLYGON((15 -35,35 -35,35 -20,15 -20,15 -35))',
    year: '2020,2024',
    month: 12,
    eventDate: '2025,2026-03',
    geoDistance: '38.17, -3.95, 25km',
    elevation: '-5,2000.5',
    depth: '*,200',
    basisOfRecord: 'FOSSIL_SPECIMEN',
    hasCoordinate: false,
    isInCluster: false,
    coordinateUncertaintyInMeters: '0,1000',
    datasetKey: '4fa7b334-ce0d-4e88-aaae-2e0c138d049e',
    occurrenceStatus: 'ABSENT',
    iucnRedListCategory: 'VU',
    gadmGid: 'ZAF.5_1',
    catalogNumber: 'l.1592880',
    institutionCode: 'clo',
    recordedBy: 'Darwin, C.',
    mediaType: 'Sound',
    publishingOrg: '061B4F20-F241-11DA-A328-B8A03C50A862',
    hasGeospatialIssue: false,
    typeStatus: 'Holotype',
    establishmentMeans: 'nativeEndemic',
    license: 'CC_BY_NC_4_0',
    checklistKey: BACKBONE_CHECKLIST_KEY,
  };
  it.each(calls)(
    '$name echoes and forwards the whole filter set unchanged',
    async ({ run, controls }) => {
      population();
      const result = await run({ ...everyFilter, ...controls });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.scope).toEqual(everyFilter);
      expect(requests).toHaveLength(1);
      expect(Object.fromEntries(requests[0]!.searchParams)).toMatchObject(
        Object.fromEntries(Object.entries(everyFilter).map(([key, value]) => [key, `${value}`])),
      );
    },
  );
  it('returns matching totals and scope across all three tools, allowing sparse facet dimensions', async () => {
    const args = {
      taxonKey: 5219404,
      country: 'ZA',
      year: '2020,2024',
      hasCoordinate: false,
      occurrenceStatus: 'ANY',
    };
    const outputs = [];
    for (const { run } of calls) {
      bodies.push({
        count: 1759,
        results: [],
        facets: [{ field: 'BASIS_OF_RECORD', counts: [{ name: 'FOSSIL_SPECIMEN', count: 7 }] }],
      });
      outputs.push((await run(args)).structuredContent);
    }
    expect(outputs[0]?.totalCount).toBe(1759);
    expect(outputs[1]?.count).toBe(1759);
    expect(outputs[2]?.totalOccurrences).toBe(1759);
    expect(outputs[2]?.counts).toEqual([{ name: 'FOSSIL_SPECIMEN', count: 7 }]);
    for (const output of outputs) expect(output?.scope).toEqual(args);
    expect(requests).toHaveLength(3);
    for (const url of requests)
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        taxonKey: '5219404',
        country: 'ZA',
        year: '2020,2024',
        hasCoordinate: 'false',
      });
  });
  const filters = [
    ['scientificName', ' Panthera leo ', 'Puma concolor'],
    ['decimalLatitude', '-35,-20', '45,50'],
    ['decimalLongitude', '15,35', '-125,-120'],
    [
      'geometry',
      'POLYGON((15 -35,35 -35,35 -20,15 -20,15 -35))',
      'POLYGON((-125 45,-120 45,-120 50,-125 50,-125 45))',
    ],
    ['month', 1, 12],
    // #97: each pair and the omitted control count three different Lynx, Quercus, or Gadus populations.
    ['eventDate', '2026-01-01,2026-06-30', '2025-01-01,2025-12-31'],
    ['geoDistance', '38.17,-3.95,25km', '37.0,-6.45,25km'],
    ['elevation', '2000,9000', '0,1999'],
    ['depth', '200,10000', '0,199'],
    ['basisOfRecord', 'FOSSIL_SPECIMEN', 'OBSERVATION'],
    ['hasCoordinate', false, true],
    ['isInCluster', false, true],
    ['coordinateUncertaintyInMeters', '0,1000', '1001,2000'],
    ['gadmGid', 'ESP.1_1', 'ESP.4_1'],
    ['catalogNumber', 'L.1592880', 'K001275042'],
    ['institutionCode', 'K', 'clo'],
    ['recordedBy', 'Charles Darwin', 'Darwin, C.'],
    ['mediaType', 'StillImage', 'Sound'],
    // #86: Kew vs the Field Museum on Quercus; the rest as the issue measured them.
    [
      'publishingOrg',
      '061b4f20-f241-11da-a328-b8a03c50a862',
      '7b8aff00-a9f8-11d8-944b-b8a03c50a862',
    ],
    ['hasGeospatialIssue', true, false],
    ['typeStatus', 'Holotype', 'Isotype'],
    ['establishmentMeans', 'introduced', 'native'],
    ['license', 'CC0_1_0', 'CC_BY_4_0'],
    // #90: with no taxon key, each checklist keeps only the records GBIF classified in it, not the omitted key's population.
    ['checklistKey', BACKBONE_CHECKLIST_KEY, COL_XR_CHECKLIST_KEY],
  ] as const;
  for (const [field, value, exclusive] of filters) {
    it.each(calls)(
      `$name forwards ${field} individually, exclusive and omitted`,
      async ({ run }) => {
        for (const supplied of [value, exclusive, undefined]) {
          population();
          const result = await run(supplied === undefined ? {} : { [field]: supplied });
          expect(result.isError).not.toBe(true);
          const scope =
            supplied === undefined
              ? { occurrenceStatus: 'PRESENT' }
              : { [field]: supplied, occurrenceStatus: 'PRESENT' };
          expect(result.structuredContent?.scope).toEqual(scope);
          const text = JSON.stringify(result.content);
          expect(text).toContain('scope');
          if (supplied !== undefined) expect(text).toContain(String(supplied));
          expect(requests.at(-1)!.searchParams.get(field)).toBe(
            supplied === undefined ? null : String(supplied),
          );
        }
        expect(requests).toHaveLength(3);
        expect(bodies).toHaveLength(0);
      },
    );
  }
  it.each(calls)(
    '$name reports only effective biological scope at the month boundaries',
    async ({ run, controls }) => {
      for (const month of [1, 12]) {
        population();
        const result = await run({
          taxonKey: 0,
          scientificName: ' Panthera leo ',
          month,
          hasCoordinate: false,
          isInCluster: false,
          occurrenceStatus: 'ANY',
          ...controls,
        });
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent?.scope).toEqual({
          taxonKey: 0,
          scientificName: ' Panthera leo ',
          month,
          hasCoordinate: false,
          isInCluster: false,
          occurrenceStatus: 'ANY',
        });
        expect(result.structuredContent?.occurrenceStatus).toBe('ANY');
        expect(requests.at(-1)!.searchParams.has('occurrenceStatus')).toBe(false);
        expect(requests.at(-1)!.searchParams.get('month')).toBe(String(month));
        expect(requests.at(-1)!.pathname).toBe('/v1/occurrence/search');
      }
      expect(requests).toHaveLength(2);
    },
  );
  it.each([
    { isGeoreferenced: false },
    { hasCoordinate: false },
    { isGeoreferenced: false, hasCoordinate: false },
    { isGeoreferenced: true, hasCoordinate: true },
  ])('count resolves alias %j', async (args) => {
    population();
    const result = await runToolContract(gbifCountOccurrences, args);
    const expected = args.hasCoordinate ?? args.isGeoreferenced;
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.scope).toEqual({
      hasCoordinate: expected,
      occurrenceStatus: 'PRESENT',
    });
    expect(requests[0]!.searchParams.get('hasCoordinate')).toBe(String(expected));
    expect(requests[0]!.searchParams.has('isGeoreferenced')).toBe(false);
    expect(requests[0]!.searchParams.get('limit')).toBe('0');
  });
  it.each([true, false])(
    'count rejects conflicting coordinate aliases %s with recovery',
    async (hasCoordinate) => {
      const result = await runToolContract(gbifCountOccurrences, {
        hasCoordinate,
        isGeoreferenced: !hasCoordinate,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'invalid_filter',
            recovery: { hint: expect.stringContaining('hasCoordinate') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain('hasCoordinate');
      expect(requests).toHaveLength(0);
    },
  );
  for (const field of [
    'scientificName',
    'decimalLatitude',
    'decimalLongitude',
    'geometry',
    'coordinateUncertaintyInMeters',
    'gadmGid',
    'catalogNumber',
    'institutionCode',
    'recordedBy',
    'publishingOrg',
    'typeStatus',
    'establishmentMeans',
    'checklistTaxonKey',
    'month',
    'eventDate',
    'geoDistance',
    'elevation',
    'depth',
  ]) {
    it.each(calls)(`$name rejects blank ${field} with recovery`, async ({ run }) => {
      for (const blank of ['\t', ' \n ']) {
        const result = await run({ [field]: blank });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            data: { reason: 'invalid_filter', recovery: { hint: expect.stringContaining('omit') } },
          },
        });
        expect(JSON.stringify(result.content)).toContain(field);
      }
      expect(requests).toHaveLength(0);
    });
  }
});

/**
 * #75 — a fraction used to pass `z.number()` and reach GBIF, which replaced a
 * fractional limit or offset with its default and matched nothing for a fractional
 * taxonKey, both as successes; the rest drew an HTTP 400 after the round trip.
 * Every numeric input is now an integer at the schema, so each fails as
 * `invalid_arguments` before a request is built.
 */
describe('integer numeric inputs (#75)', () => {
  const [search, , facets] = calls;
  const rejected = [
    ...calls.flatMap(({ name, run }) => [
      { name, run, field: 'taxonKey', value: 2435261.5 },
      { name, run, field: 'taxonKey', value: -5 },
      { name, run, field: 'month', value: 1.5 },
      // #97 adds a string form for GBIF to read; a number stays a whole month 1–12.
      { name, run, field: 'month', value: 0 },
      { name, run, field: 'month', value: 13 },
    ]),
    { name: 'search', run: search!.run, field: 'limit', value: 2.5 },
    { name: 'search', run: search!.run, field: 'limit', value: 300.5 },
    { name: 'search', run: search!.run, field: 'offset', value: 1.5 },
    { name: 'facets', run: facets!.run, field: 'facetLimit', value: 2.5 },
    { name: 'facets', run: facets!.run, field: 'facetLimit', value: 100.5 },
    { name: 'facets', run: facets!.run, field: 'facetOffset', value: 1.5 },
  ];
  it.each(rejected)(
    '$name rejects $field $value at the schema before any request',
    async ({ run, field, value }) => {
      const result = await run({ [field]: value });
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toMatchObject({
        data: { reason: 'invalid_arguments' },
      });
      expect(JSON.stringify(result.content)).toContain(field);
      expect(requests).toHaveLength(0);
    },
  );

  /** The JSON Schema a client reads from `tools/list` for one input field. */
  const advertised = (tool: { input: z.ZodType }, field: string) =>
    (z.toJSONSchema(tool.input) as { properties: Record<string, unknown> }).properties[field];
  const MAX = Number.MAX_SAFE_INTEGER;
  it.each([
    ...[gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets].flatMap((tool) => [
      // One key, or an array of 1–1000 keys each held to the same bounds.
      {
        tool,
        field: 'taxonKey',
        schema: {
          anyOf: [
            { type: 'integer', minimum: 0, maximum: MAX },
            {
              type: 'array',
              items: { type: 'integer', minimum: 0, maximum: MAX },
              minItems: 1,
              maxItems: 1000,
            },
          ],
        },
      },
      /**
       * #97 — month also takes a string, a single month or a "min,max" range GBIF
       * reads and rejects by name when malformed; the number form keeps its bounds.
       */
      {
        tool,
        field: 'month',
        schema: { anyOf: [{ type: 'integer', minimum: 1, maximum: 12 }, { type: 'string' }] },
      },
    ]),
    {
      tool: gbifSearchOccurrences,
      field: 'limit',
      schema: { type: 'integer', minimum: 1, maximum: MAX, default: 20 },
    },
    {
      tool: gbifSearchOccurrences,
      field: 'offset',
      schema: { type: 'integer', minimum: 0, maximum: MAX, default: 0 },
    },
    {
      tool: gbifOccurrenceFacets,
      field: 'facetLimit',
      schema: { type: 'integer', minimum: 1, maximum: MAX, default: 10 },
    },
    {
      tool: gbifOccurrenceFacets,
      field: 'facetOffset',
      schema: { type: 'integer', minimum: 0, maximum: MAX, default: 0 },
    },
  ])('$tool.name advertises $field as an integer with its bounds', ({ tool, field, schema }) => {
    expect(advertised(tool, field)).toMatchObject(schema);
  });

  describe('with GBIF_CLAMP_READ_LIMITS=false', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    it('keeps the integer constraint beside the advertised workload maximum', async () => {
      vi.stubEnv('GBIF_CLAMP_READ_LIMITS', 'false');
      vi.resetModules();
      const { gbifSearchOccurrences: strictSearch } = await import(
        '@/mcp-server/tools/definitions/gbif-search-occurrences.tool.js'
      );
      const { gbifOccurrenceFacets: strictFacets } = await import(
        '@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js'
      );
      for (const { tool, field, cap, extra } of [
        { tool: strictSearch, field: 'limit', cap: 300, extra: {} },
        { tool: strictFacets, field: 'facetLimit', cap: 999, extra: { facet: 'COUNTRY' } },
      ]) {
        expect(tool.input.safeParse({ ...extra, [field]: cap }).success).toBe(true);
        expect(tool.input.safeParse({ ...extra, [field]: cap + 1 }).success).toBe(false);
        expect(tool.input.safeParse({ ...extra, [field]: cap - 0.5 }).success).toBe(false);
        expect(advertised(tool, field)).toMatchObject({
          type: 'integer',
          minimum: 1,
          maximum: cap,
        });
      }
    });

    it('refuses oversized label lookups before dispatch but allows codes and bare keys', async () => {
      vi.stubEnv('GBIF_CLAMP_READ_LIMITS', 'false');
      vi.resetModules();
      const { gbifOccurrenceFacets: strictFacets } = await import(
        '@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js'
      );
      const { initGbifService: init } = await import('@/services/gbif/gbif-service.js');
      init(
        { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
        {} as StorageService,
        { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 1000 },
      );
      const rejected = await runToolContract(strictFacets, {
        facet: 'DATASET_KEY',
        facetLimit: 101,
        includeLabels: true,
      });
      expect(rejected.structuredContent?.error).toMatchObject({
        data: { reason: 'invalid_filter' },
      });
      expect(JSON.stringify(rejected.content)).toContain('100');
      expect(requests).toHaveLength(0);
      for (const input of [
        { facet: 'COUNTRY', facetLimit: 500, includeLabels: true },
        { facet: 'DATASET_KEY', facetLimit: 999, includeLabels: false },
        { facet: 'GENUS_KEY', facetLimit: 100, includeLabels: true },
      ]) {
        bodies.push({ count: 0, facets: [] });
        const allowed = await runToolContract(strictFacets, input);
        expect(allowed.structuredContent?.facetLimit).toBe(input.facetLimit);
      }
      expect(requests.map((url) => url.searchParams.get('facetLimit'))).toEqual([
        '501',
        '1000',
        '101',
      ]);
    });
  });
});

/**
 * #77, #78 — the GADM, specimen-identity, collector, and media filters apply on all
 * three tools through the same validation and forwarding, so search, count, and
 * facets keep answering the same population. Forwarding, scope echo, and blank
 * rejection for each ride the equivalent-population tables above.
 */
describe('GADM, specimen, collector, and media filters (#77, #78)', () => {
  it.each(calls)(
    '$name rejects a gadmGid outside the GID alphabet before any request',
    async ({ run }) => {
      for (const gadmGid of ['esp.1_1', 'Andalucía', 'ESP 1_1', 'ESP-1', ' ESP']) {
        const result = await run({ gadmGid });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            data: { reason: 'invalid_filter', recovery: { hint: expect.stringContaining('GADM') } },
          },
        });
        expect(JSON.stringify(result.content)).toContain(`gadmGid \\"${gadmGid}\\"`);
      }
      expect(requests).toHaveLength(0);
    },
  );
  it.each(calls)('$name forwards every real GID shape unchanged', async ({ run }) => {
    for (const gadmGid of ['ESP', 'ESP.1.6.3_1', 'Z01', 'CHN.HKG', 'GHA7_2']) {
      population();
      expect((await run({ gadmGid })).isError).not.toBe(true);
      expect(requests.at(-1)!.searchParams.get('gadmGid')).toBe(gadmGid);
    }
    expect(requests).toHaveLength(5);
  });
  it.each(calls)(
    '$name rejects a mediaType outside the four GBIF values before any request',
    async ({ run }) => {
      for (const mediaType of ['Image', 'AUDIO', ' ']) {
        const result = await run({ mediaType });
        expect(result.isError).toBe(true);
        expect(result.structuredContent?.error).toMatchObject({
          data: { reason: 'invalid_arguments' },
        });
      }
      expect(requests).toHaveLength(0);
    },
  );
  for (const { field, empty, matched, facet } of [
    { field: 'gadmGid', empty: 'ESP.99_1', matched: 'ESP.1_1', facet: 'GADM_LEVEL_1_GID' },
    {
      field: 'recordedBy',
      empty: 'charles darwin',
      matched: 'Charles Darwin',
      facet: 'RECORDED_BY',
    },
  ]) {
    it.each(calls)(
      `$name names the ${facet} facet when ${field} matches nothing, and only then`,
      async ({ run }) => {
        bodies.push({ count: 0, results: [], facets: [] });
        const none = await run({ [field]: empty });
        expect(none.isError).not.toBe(true);
        expect(none.structuredContent?.notice).toContain(facet);
        expect(none.structuredContent?.notice).toContain(`${field} "${empty}"`);
        expect(JSON.stringify(none.content)).toContain(facet);
        population();
        const some = await run({ [field]: matched });
        expect(some.structuredContent?.notice ?? '').not.toContain(facet);
        expect(requests.map((url) => url.searchParams.get(field))).toEqual([empty, matched]);
      },
    );
  }
});

/**
 * #76 — naming the taxa and datasets behind key-dimension buckets. Live values on
 * taxonKey 212 + country GB + PRESENT. The fetch fake routes by pathname, so the
 * requests a call makes — the facet search and each label lookup — are counted and
 * told apart, and any path it does not know answers 400.
 */
describe('facet bucket labels (#76)', () => {
  const DATASET = '4fa7b334-ce0d-4e88-aaae-2e0c138d049e';
  const speciesBuckets = [
    { name: '2495455', count: 2130519 },
    { name: '2492462', count: 1842224 },
    { name: '2490719', count: 1836967 },
  ];
  const speciesNames: Record<string, string> = {
    '2495455': 'Columba palumbus',
    '2492462': 'Erithacus rubecula',
    '2490719': 'Turdus merula',
  };
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const paths = () => requests.map((url) => url.pathname);
  let facetBody: unknown;
  let lookups: Map<string, (init?: RequestInit) => Response | Promise<Response>>;

  beforeEach(() => {
    // A per-attempt timeout past the 10 s label deadline, so only the deadline ends a lookup.
    initGbifService(
      { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
      {} as StorageService,
      { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 30_000 },
    );
    facetBody = { count: 60290950, facets: [{ field: 'SPECIES_KEY', counts: speciesBuckets }] };
    lookups = new Map(
      Object.entries(speciesNames).map(([key, canonicalName]) => [
        `/v1/species/${key}`,
        () => json({ key: Number(key), canonicalName }),
      ]),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (address: string, init?: RequestInit) => {
        const url = new URL(address);
        requests.push(url);
        if (url.hostname !== 'api.gbif.org')
          return new Response('Unexpected host', { status: 400 });
        if (url.pathname === '/v1/occurrence/search') return json(facetBody);
        return (
          lookups.get(url.pathname)?.(init) ?? new Response('Unexpected request', { status: 400 })
        );
      }),
    );
  });
  afterEach(() => vi.useRealTimers());

  it('makes exactly one request and leaves buckets unlabeled without includeLabels', async () => {
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      taxonKey: 212,
      country: 'GB',
      facetLimit: 2,
    });

    expect(result.isError).not.toBe(true);
    expect(requests.map((url) => url.pathname)).toEqual(['/v1/occurrence/search']);
    expect(result.structuredContent?.counts).toEqual(speciesBuckets.slice(0, 2));
    expect(JSON.stringify(result.content)).not.toContain('Columba palumbus');
  });

  it('names each SPECIES_KEY bucket on the page on both surfaces, never the lookahead', async () => {
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      taxonKey: 212,
      country: 'GB',
      facetLimit: 2,
      includeLabels: true,
    });

    expect(result.isError).not.toBe(true);
    expect(paths()).toEqual([
      '/v1/occurrence/search',
      '/v1/species/2495455',
      '/v1/species/2492462',
    ]);
    expect(result.structuredContent).toMatchObject({
      counts: [
        { ...speciesBuckets[0], label: 'Columba palumbus' },
        { ...speciesBuckets[1], label: 'Erithacus rubecula' },
      ],
      truncated: true,
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('**2495455** — Columba palumbus: 2,130,519');
    expect(text).toContain('**2492462** — Erithacus rubecula: 1,842,224');
    expect(result.structuredContent?.notice).not.toContain('carry no label');
  });

  it('names a DATASET_KEY bucket by title, rendering the title as text in content[]', async () => {
    const title = '*EOD* – [eBird](https://ebird.org) <Observation> Dataset';
    facetBody = {
      count: 60290950,
      facets: [{ field: 'DATASET_KEY', counts: [{ name: DATASET, count: 50556547 }] }],
    };
    lookups.set(`/v1/dataset/${DATASET}`, () => json({ key: DATASET, title }));

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'DATASET_KEY',
      taxonKey: 212,
      country: 'GB',
      includeLabels: true,
    });

    expect(paths()).toEqual(['/v1/occurrence/search', `/v1/dataset/${DATASET}`]);
    expect(result.structuredContent?.counts).toEqual([
      { name: DATASET, count: 50556547, label: title },
    ]);
    const text = (result.content as { text: string }[]).map((block) => block.text).join('\n');
    expect(text).toContain(
      `**${DATASET}** — &#42;EOD&#42; – &#91;eBird&#93;&#40;https://ebird.org&#41; &#60;Observation&#62; Dataset:`,
    );
    expect(text).not.toContain('[eBird](');
  });

  /**
   * The dimension decides, never the bucket's shape: every code dimension gets a
   * bucket named like a taxon key and still draws no lookup.
   */
  const LOOKUP_ROUTE: Record<string, string | undefined> = {
    KINGDOM_KEY: '/v1/species/',
    PHYLUM_KEY: '/v1/species/',
    CLASS_KEY: '/v1/species/',
    ORDER_KEY: '/v1/species/',
    FAMILY_KEY: '/v1/species/',
    GENUS_KEY: '/v1/species/',
    SPECIES_KEY: '/v1/species/',
    DATASET_KEY: '/v1/dataset/',
    PUBLISHING_ORG: '/v1/organization/',
    GADM_LEVEL_0_GID: '/v1/geocode/gadm/',
    GADM_LEVEL_1_GID: '/v1/geocode/gadm/',
    GADM_LEVEL_2_GID: '/v1/geocode/gadm/',
    GADM_LEVEL_3_GID: '/v1/geocode/gadm/',
  };
  it.each(gbifOccurrenceFacets.input.shape.facet.options)(
    '%s draws a label lookup only when it holds taxon, dataset, organization, or GADM keys and includeLabels is set',
    async (facet) => {
      const route = LOOKUP_ROUTE[facet];
      const name =
        route === '/v1/geocode/gadm/'
          ? 'ESP.1_1'
          : route === undefined || route === '/v1/species/'
            ? '2495455'
            : DATASET;
      facetBody = { count: 7, facets: [{ field: facet, counts: [{ name, count: 7 }] }] };
      lookups.set(`/v1/dataset/${DATASET}`, () =>
        json({ title: 'EOD – eBird Observation Dataset' }),
      );
      lookups.set(`/v1/organization/${DATASET}`, () => json({ title: 'Cornell Lab' }));
      lookups.set('/v1/geocode/gadm/ESP.1_1', () => json({ id: 'ESP.1_1', name: 'Andalucía' }));

      for (const includeLabels of [false, true]) {
        requests = [];
        const result = await runToolContract(gbifOccurrenceFacets, { facet, includeLabels });
        expect(result.isError).not.toBe(true);
        const looksUp = includeLabels && route !== undefined;
        expect(paths()).toEqual(
          looksUp ? ['/v1/occurrence/search', `${route}${name}`] : ['/v1/occurrence/search'],
        );
        const counts = result.structuredContent?.counts as { label?: string }[];
        expect(counts).toHaveLength(1);
        expect(counts[0]?.label !== undefined).toBe(looksUp);
        expect(result.structuredContent?.notice ?? '').not.toContain('carry no label');
      }
    },
  );

  it('counts unlabeled buckets in notice on both surfaces and retries no lookup', async () => {
    lookups.set('/v1/species/2492462', () => new Response('Entity not found', { status: 404 }));
    lookups.set('/v1/species/2490719', () => new Response('Unavailable', { status: 503 }));

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetLimit: 3,
      includeLabels: true,
    });

    expect(result.isError).not.toBe(true);
    expect(paths()).toEqual([
      '/v1/occurrence/search',
      '/v1/species/2495455',
      '/v1/species/2492462',
      '/v1/species/2490719',
    ]);
    expect(result.structuredContent?.counts).toEqual([
      { ...speciesBuckets[0], label: 'Columba palumbus' },
      speciesBuckets[1],
      speciesBuckets[2],
    ]);
    expect(result.structuredContent).not.toHaveProperty('truncated');
    const notice = result.structuredContent?.notice as string;
    expect(notice).toContain('2 of 3 buckets carry no label');
    expect(notice).toContain('pass one as taxonKey to gbif_get_species');
    expect(JSON.stringify(result.content)).toContain('2 of 3 buckets carry no label');
  });

  it('points an unlabeled dataset bucket at gbif_get_dataset', async () => {
    facetBody = {
      count: 9,
      facets: [{ field: 'DATASET_KEY', counts: [{ name: DATASET, count: 9 }] }],
    };
    lookups.set(`/v1/dataset/${DATASET}`, () => new Response('Unavailable', { status: 503 }));

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'DATASET_KEY',
      includeLabels: true,
    });

    expect(result.structuredContent?.notice).toContain(
      '1 of 1 buckets carry no label: the name lookup for each failed, found no name, or did not finish within the 10 s label deadline. The keys are exact; pass one as datasetKey to gbif_get_dataset for its name.',
    );
  });

  /**
   * #86 — live organization records: Kew and Cornell answer with their title, an
   * unknown UUID with HTTP 404 text/plain.
   */
  it('names PUBLISHING_ORG buckets by organization title, leaving a 404 unlabeled and pointing at gbif_search_datasets', async () => {
    const KEW = '061b4f20-f241-11da-a328-b8a03c50a862';
    const CORNELL = 'e2e717bf-551a-4917-bdc9-4fa0f342c530';
    const UNKNOWN = '00000000-0000-0000-0000-000000000000';
    facetBody = {
      count: 30,
      facets: [
        {
          field: 'PUBLISHING_ORG',
          counts: [
            { name: CORNELL, count: 17 },
            { name: KEW, count: 12 },
            { name: UNKNOWN, count: 1 },
          ],
        },
      ],
    };
    lookups.set(`/v1/organization/${KEW}`, () =>
      json({ key: KEW, title: 'Royal Botanic Gardens, Kew' }),
    );
    lookups.set(`/v1/organization/${CORNELL}`, () =>
      json({ key: CORNELL, title: 'Cornell Lab of Ornithology' }),
    );
    lookups.set(
      `/v1/organization/${UNKNOWN}`,
      () => new Response(`Entity not found for uri: /organization/${UNKNOWN}`, { status: 404 }),
    );

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'PUBLISHING_ORG',
      includeLabels: true,
    });

    expect(result.isError).not.toBe(true);
    expect(paths()).toEqual([
      '/v1/occurrence/search',
      `/v1/organization/${CORNELL}`,
      `/v1/organization/${KEW}`,
      `/v1/organization/${UNKNOWN}`,
    ]);
    expect(result.structuredContent?.counts).toEqual([
      { name: CORNELL, count: 17, label: 'Cornell Lab of Ornithology' },
      { name: KEW, count: 12, label: 'Royal Botanic Gardens, Kew' },
      { name: UNKNOWN, count: 1 },
    ]);
    const unlabeled =
      '1 of 3 buckets carry no label: the name lookup for each failed, found no name, or did not finish within the 10 s label deadline. The keys are exact; pass one as publishingOrg to gbif_search_datasets, whose rows name it as publishingOrganizationTitle.';
    expect(result.structuredContent?.notice).toContain(unlabeled);
    const text = JSON.stringify(result.content);
    expect(text).toContain(`**${KEW}** — Royal Botanic Gardens, Kew: 12`);
    expect(text).toContain('1 of 3 buckets carry no label');
  });

  it('composes the unlabeled count with the continuation and status guidance', async () => {
    lookups.set('/v1/species/2492462', () => new Response('Unavailable', { status: 503 }));

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetLimit: 2,
      includeLabels: true,
    });

    expect(result.structuredContent).toMatchObject({ truncated: true, shown: 2, cap: 2 });
    const notice = result.structuredContent?.notice as string;
    for (const sentence of [
      'Showing 2 facet values; more remain. Re-call with facetOffset 2',
      '1 of 2 buckets carry no label',
      'Absence records',
    ])
      expect(notice).toContain(sentence);
    expect(JSON.stringify(result.content)).toContain('1 of 2 buckets carry no label');
  });

  it.each([
    { boundary: 'an empty scope', facetOffset: 0, count: 0, phrase: 'matched zero occurrences' },
    {
      boundary: 'an offset past the end',
      facetOffset: 300,
      count: 60290950,
      phrase: 'Reset facetOffset to 0',
    },
  ])('looks nothing up on $boundary', async ({ facetOffset, count, phrase }) => {
    facetBody = { count, facets: [{ field: 'SPECIES_KEY', counts: [] }] };

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetOffset,
      includeLabels: true,
    });

    expect(paths()).toEqual(['/v1/occurrence/search']);
    expect(result.structuredContent?.counts).toEqual([]);
    expect(result.structuredContent?.notice).toContain(phrase);
    expect(result.structuredContent?.notice).not.toContain('carry no label');
  });

  it.each([100, 500])(
    'looks up only the hundred exposed buckets for a label request of %i',
    async (facetLimit) => {
      const keys = Array.from({ length: 101 }, (_, i) => String(5_000_000 + i));
      facetBody = {
        count: 101,
        facets: [{ field: 'SPECIES_KEY', counts: keys.map((name) => ({ name, count: 1 })) }],
      };
      lookups = new Map(
        keys.map((key) => [`/v1/species/${key}`, () => json({ canonicalName: `Taxon ${key}` })]),
      );

      const result = await runToolContract(gbifOccurrenceFacets, {
        facet: 'SPECIES_KEY',
        facetLimit,
        facetOffset: 10_000,
        includeLabels: true,
      });

      expect(result.structuredContent).toMatchObject({ truncated: true, shown: 100, cap: 100 });
      expect(result.structuredContent?.facetLimit).toBe(100);
      for (const surface of [result.structuredContent?.notice, JSON.stringify(result.content)]) {
        if (facetLimit === 500) expect(surface).toContain('requested 500; applied 100');
        else expect(surface).not.toContain('requested 100');
        expect(surface).toContain('facetOffset 10000 and facetLimit 999 without includeLabels');
        expect(surface).toContain('first 100 values overlap');
      }
      expect(paths()).toHaveLength(101);
      expect(paths()).not.toContain(`/v1/species/${keys[100]}`);
      expect(result.structuredContent?.counts).toEqual(
        keys.slice(0, 100).map((name) => ({ name, count: 1, label: `Taxon ${name}` })),
      );
    },
  );

  /** The framework repairs "true" and drops null before parsing, so neither is here. */
  it.each([1, 'yes', { on: true }])(
    'rejects includeLabels %j at the schema before any request',
    async (includeLabels) => {
      const result = await runToolContract(gbifOccurrenceFacets, {
        facet: 'SPECIES_KEY',
        includeLabels,
      } as Record<string, unknown> as { facet: 'SPECIES_KEY' });

      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toMatchObject({
        data: { reason: 'invalid_arguments' },
      });
      expect(JSON.stringify(result.content)).toContain('includeLabels');
      expect(requests).toHaveLength(0);
    },
  );

  /** Bucket names are upstream text; only the key shape the dimension holds becomes a path. */
  it.each([
    {
      facet: 'SPECIES_KEY' as const,
      valid: '2495455',
      hostile: ['../../occurrence/search', '2495455?limit=300', '2495455/children', ''],
    },
    {
      facet: 'DATASET_KEY' as const,
      valid: DATASET,
      hostile: ['not-a-uuid', `${DATASET}/../../species/1`, `${DATASET.toUpperCase()} `],
    },
    {
      facet: 'PUBLISHING_ORG' as const,
      valid: DATASET,
      hostile: ['Kew', `${DATASET}?limit=1`, `${DATASET}/../../dataset/${DATASET}`, ''],
    },
    /** #88 — `.` and `..` are in the GID alphabet but name no GID, and would move the path. */
    {
      facet: 'GADM_LEVEL_1_GID' as const,
      valid: 'ESP.1_1',
      hostile: ['..', '.', '.ESP', '1ESP', '_1', 'esp.1_1', 'ESP.1_1?limit=1', 'ESP/../..', ''],
    },
  ])(
    '$facet looks up only bucket names shaped like its keys',
    async ({ facet, valid, hostile }) => {
      facetBody = {
        count: 9,
        facets: [{ field: facet, counts: [valid, ...hostile].map((name) => ({ name, count: 1 })) }],
      };
      lookups.set(`/v1/dataset/${DATASET}`, () =>
        json({ title: 'EOD – eBird Observation Dataset' }),
      );
      lookups.set(`/v1/organization/${DATASET}`, () => json({ title: 'Cornell Lab' }));
      lookups.set('/v1/geocode/gadm/ESP.1_1', () => json({ id: 'ESP.1_1', name: 'Andalucía' }));

      const result = await runToolContract(gbifOccurrenceFacets, {
        facet,
        facetLimit: 10,
        includeLabels: true,
      });

      const route = {
        SPECIES_KEY: 'species',
        DATASET_KEY: 'dataset',
        PUBLISHING_ORG: 'organization',
        GADM_LEVEL_1_GID: 'geocode/gadm',
      };
      expect(paths()).toEqual(['/v1/occurrence/search', `/v1/${route[facet]}/${valid}`]);
      expect(
        requests.every((url) => url.search === '' || url.pathname === '/v1/occurrence/search'),
      ).toBe(true);
      expect(result.structuredContent?.notice).toContain(
        `${hostile.length} of ${hostile.length + 1} buckets carry no label`,
      );
    },
  );

  it('releases the call at the 10 s label deadline, leaving a lookup that never answered unlabeled', async () => {
    vi.useFakeTimers();
    lookups.set(
      '/v1/species/2492462',
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    let settled = false;

    const pending = runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      facetLimit: 2,
      includeLabels: true,
    }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.counts).toEqual([
      { ...speciesBuckets[0], label: 'Columba palumbus' },
      speciesBuckets[1],
    ]);
    expect(result.structuredContent?.notice).toContain('1 of 2 buckets carry no label');
  });

  it("ends the call with the caller's cancellation when it arrives during the label phase", async () => {
    const controller = new AbortController();
    const reason = new Error('caller stopped the facet call');
    lookups.set(
      '/v1/species/2495455',
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
          controller.abort(reason);
        }),
    );
    const input = gbifOccurrenceFacets.input.parse({
      facet: 'SPECIES_KEY',
      facetLimit: 2,
      includeLabels: true,
    });

    const ctx = createMockContext({
      signal: controller.signal,
      errors: gbifOccurrenceFacets.errors,
    });

    await expect(gbifOccurrenceFacets.handler(input, ctx)).rejects.toBe(reason);
    // The second lookup was never sent: the queue saw the cancellation first.
    expect(paths()).toEqual(['/v1/occurrence/search', '/v1/species/2495455']);
  });
});

/**
 * #88, #90 — GADM GIDs named from `/geocode/gadm/{gid}`, and Catalogue of Life taxon
 * keys from `/v2/species/match?usageKey=`. Live values: Lynx pardinus (taxonKey 2435261,
 * PRESENT) by GADM_LEVEL_1_GID, and COL Scolopacidae (G4X) by GENUS_KEY. The fake
 * answers by path and usageKey; anything else is a 400.
 */
describe('GADM and Catalogue of Life bucket labels (#88, #90)', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const paths = () => requests.map((url) => url.pathname);
  const gadmBuckets = [
    { name: 'ESP.1_1', count: 828 },
    { name: 'PRT.3_1', count: 380 },
    { name: 'PRT.9_1', count: 225 },
    { name: 'ESP.4_1', count: 157 },
  ];
  const gidNames: Record<string, string> = {
    'ESP.1_1': 'Andalucía',
    'PRT.3_1': 'Beja',
    'PRT.9_1': 'Faro',
  };
  const genusBuckets = [
    { name: '8288', count: 17218313 },
    { name: '3F8J', count: 16488447 },
    { name: 'NT5', count: 6087707 },
    { name: '65VC', count: 4989398 },
  ];
  const genusNames: Record<string, string> = {
    '8288': 'Tringa',
    '3F8J': 'Calidris',
    NT5: 'Actitis',
  };
  const NONE = { diagnostics: { matchType: 'NONE' }, synonym: false };
  let facetBody: unknown;
  let respond: (url: URL) => Response | undefined;

  beforeEach(() => {
    initGbifService(
      { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
      {} as StorageService,
      { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 30_000 },
    );
    respond = (url) => {
      if (url.pathname === '/v1/occurrence/search') return json(facetBody);
      const gid = /^\/v1\/geocode\/gadm\/(.+)$/.exec(url.pathname)?.[1];
      if (gid !== undefined)
        return gidNames[gid] ? json({ id: gid, name: gidNames[gid] }) : new Response('');
      if (
        url.pathname === '/v2/species/match' &&
        url.searchParams.get('checklistKey') === COL_XR_CHECKLIST_KEY
      ) {
        const key = url.searchParams.get('usageKey') ?? '';
        return json(genusNames[key] ? { usage: { key, canonicalName: genusNames[key] } } : NONE);
      }
      return;
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (address: string) => {
        const url = new URL(address);
        requests.push(url);
        return respond(url) ?? new Response('Unexpected request', { status: 400 });
      }),
    );
  });

  it.each([
    'GADM_LEVEL_0_GID',
    'GADM_LEVEL_1_GID',
    'GADM_LEVEL_2_GID',
    'GADM_LEVEL_3_GID',
  ] as const)(
    '%s names each GID on the page, never the lookahead, and counts an empty answer as unlabeled',
    async (facet) => {
      facetBody = { count: 2269, facets: [{ field: facet, counts: gadmBuckets }] };

      const result = await runToolContract(gbifOccurrenceFacets, {
        facet,
        taxonKey: 2435261,
        facetLimit: 3,
        includeLabels: true,
      });

      expect(result.isError).not.toBe(true);
      expect(paths()).toEqual([
        '/v1/occurrence/search',
        '/v1/geocode/gadm/ESP.1_1',
        '/v1/geocode/gadm/PRT.3_1',
        '/v1/geocode/gadm/PRT.9_1',
      ]);
      expect(result.structuredContent?.counts).toEqual([
        { name: 'ESP.1_1', count: 828, label: 'Andalucía' },
        { name: 'PRT.3_1', count: 380, label: 'Beja' },
        { name: 'PRT.9_1', count: 225, label: 'Faro' },
      ]);
      const text = (result.content as { text: string }[]).map((block) => block.text).join('\n');
      expect(text).toContain('- **ESP.1_1** — Andalucía: 828');
      expect(text).toContain('- **PRT.9_1** — Faro: 225');
      expect(result.structuredContent?.notice ?? '').not.toContain('carry no label');
    },
  );

  it('leaves a GID the GADM route answers with an empty 200 unlabeled, pointing at the gadm field', async () => {
    facetBody = {
      count: 2269,
      facets: [
        {
          field: 'GADM_LEVEL_1_GID',
          counts: [{ name: 'ESP.99_1', count: 2 }, ...gadmBuckets.slice(0, 1)],
        },
      ],
    };

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GADM_LEVEL_1_GID',
      includeLabels: true,
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.counts).toEqual([
      { name: 'ESP.99_1', count: 2 },
      { name: 'ESP.1_1', count: 828, label: 'Andalucía' },
    ]);
    const unlabeled =
      '1 of 2 buckets carry no label: the name lookup for each failed, found no name, or did not finish within the 10 s label deadline. The keys are exact; pass one as gadmGid to gbif_search_occurrences and read the gadm field of gbif_get_occurrence on a returned record for its name.';
    expect(result.structuredContent?.notice).toContain(unlabeled);
    expect(JSON.stringify(result.content)).toContain('1 of 2 buckets carry no label');
  });

  it('fails the facet call when the GADM route answers with a non-empty body that is not JSON', async () => {
    facetBody = { count: 2269, facets: [{ field: 'GADM_LEVEL_1_GID', counts: gadmBuckets }] };
    const route = respond;
    respond = (url) =>
      url.pathname === '/v1/geocode/gadm/PRT.3_1' ? new Response('not JSON') : route(url);

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GADM_LEVEL_1_GID',
      includeLabels: true,
    });

    expect(result.isError).toBe(true);
  });

  it('leaves a GID unlabeled on a 404 or 503, retrying neither', async () => {
    facetBody = { count: 2269, facets: [{ field: 'GADM_LEVEL_1_GID', counts: gadmBuckets }] };
    const route = respond;
    respond = (url) =>
      url.pathname === '/v1/geocode/gadm/PRT.3_1'
        ? new Response('Not found', { status: 404 })
        : url.pathname === '/v1/geocode/gadm/PRT.9_1'
          ? new Response('Unavailable', { status: 503 })
          : route(url);

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GADM_LEVEL_1_GID',
      facetLimit: 3,
      includeLabels: true,
    });

    expect(paths()).toHaveLength(4);
    expect(result.structuredContent?.counts).toEqual([
      { name: 'ESP.1_1', count: 828, label: 'Andalucía' },
      { name: 'PRT.3_1', count: 380 },
      { name: 'PRT.9_1', count: 225 },
    ]);
    expect(result.structuredContent?.notice).toContain('2 of 3 buckets carry no label');
  });

  /**
   * The checklist decides the lookup, never the bucket's shape: 8288 is all digits, a
   * Backbone key's shape, and under the Backbone names the family Lagenismataceae.
   */
  it('names COL GENUS_KEY buckets through the v2 match route, never /v1/species', async () => {
    facetBody = { count: 58447212, facets: [{ field: 'GENUS_KEY', counts: genusBuckets }] };

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GENUS_KEY',
      checklistKey: COL_XR_CHECKLIST_KEY,
      checklistTaxonKey: 'G4X',
      facetLimit: 4,
      includeLabels: true,
    });

    expect(result.isError).not.toBe(true);
    const [search, ...lookups] = requests;
    expect(search!.searchParams.get('taxonKey')).toBe('G4X');
    expect(search!.searchParams.get('checklistKey')).toBe(COL_XR_CHECKLIST_KEY);
    expect(search!.searchParams.has('checklistTaxonKey')).toBe(false);
    expect(lookups.map((url) => `${url.pathname}?${url.searchParams}`)).toEqual(
      ['8288', '3F8J', 'NT5', '65VC'].map(
        (key) => `/v2/species/match?checklistKey=${COL_XR_CHECKLIST_KEY}&usageKey=${key}`,
      ),
    );
    expect(paths()).not.toContain('/v1/species/8288');
    expect(result.structuredContent?.counts).toEqual([
      { name: '8288', count: 17218313, label: 'Tringa' },
      { name: '3F8J', count: 16488447, label: 'Calidris' },
      { name: 'NT5', count: 6087707, label: 'Actitis' },
      { name: '65VC', count: 4989398 },
    ]);
    const notice = result.structuredContent?.notice as string;
    expect(notice).toContain('1 of 4 buckets carry no label');
    expect(notice).toContain(
      'pass one as checklistTaxonKey, with the same checklistKey, to gbif_search_occurrences',
    );
    expect(JSON.stringify(result.content)).toContain('**8288** — Tringa');
    expect(result.structuredContent?.scope).toEqual({
      checklistTaxonKey: 'G4X',
      checklistKey: COL_XR_CHECKLIST_KEY,
      occurrenceStatus: 'PRESENT',
    });
  });

  it('keeps Backbone GENUS_KEY buckets on /v1/species under an explicit Backbone checklistKey', async () => {
    facetBody = {
      count: 9,
      facets: [{ field: 'GENUS_KEY', counts: [{ name: '8288', count: 9 }] }],
    };
    const route = respond;
    respond = (url) =>
      url.pathname === '/v1/species/8288' ? json({ canonicalName: 'Lagenismataceae' }) : route(url);

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GENUS_KEY',
      checklistKey: BACKBONE_CHECKLIST_KEY,
      includeLabels: true,
    });

    expect(paths()).toEqual(['/v1/occurrence/search', '/v1/species/8288']);
    expect(result.structuredContent?.counts).toEqual([
      { name: '8288', count: 9, label: 'Lagenismataceae' },
    ]);
  });

  /** A page of digit-only COL keys looks exactly like a Backbone page; only checklistKey tells them apart. */
  it('reads a COL page of digit-only keys through the v2 match route', async () => {
    facetBody = {
      count: 9,
      facets: [{ field: 'GENUS_KEY', counts: [{ name: '8288', count: 9 }] }],
    };

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GENUS_KEY',
      checklistKey: COL_XR_CHECKLIST_KEY,
      includeLabels: true,
    });

    expect(paths()).toEqual(['/v1/occurrence/search', '/v2/species/match']);
    expect(result.structuredContent?.counts).toEqual([{ name: '8288', count: 9, label: 'Tringa' }]);
  });

  /** A root without `/v1` names no v2 route, so COL labels fail before the aggregation is spent. */
  it('refuses COL labels under a root without /v1 before any request', async () => {
    initGbifService(
      { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
      {} as StorageService,
      { baseUrl: 'https://gbif.example.org/proxy', timeoutMs: 30_000 },
    );
    facetBody = {
      count: 9,
      facets: [{ field: 'GENUS_KEY', counts: [{ name: '8288', count: 9 }] }],
    };

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GENUS_KEY',
      checklistKey: COL_XR_CHECKLIST_KEY,
      includeLabels: true,
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: -32008 } });
    expect(requests).toHaveLength(0);
  });

  /** Code and GADM dimensions keep their own lookups whatever checklist scopes the aggregation. */
  it('labels GADM and dataset buckets the same way under the Catalogue of Life', async () => {
    facetBody = { count: 2268, facets: [{ field: 'GADM_LEVEL_1_GID', counts: gadmBuckets }] };

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'GADM_LEVEL_1_GID',
      checklistKey: COL_XR_CHECKLIST_KEY,
      checklistTaxonKey: '3WSJV',
      facetLimit: 1,
      includeLabels: true,
    });

    expect(paths()).toEqual(['/v1/occurrence/search', '/v1/geocode/gadm/ESP.1_1']);
    expect(result.structuredContent?.counts).toEqual([
      { name: 'ESP.1_1', count: 828, label: 'Andalucía' },
    ]);
  });

  it('looks up only COL bucket names in the key alphabet', async () => {
    const hostile = ['3wsjv', '8288&usageKey=N', ' N', ''];
    facetBody = {
      count: 9,
      facets: [
        { field: 'SPECIES_KEY', counts: ['3F8J', ...hostile].map((name) => ({ name, count: 1 })) },
      ],
    };

    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'SPECIES_KEY',
      checklistKey: COL_XR_CHECKLIST_KEY,
      includeLabels: true,
    });

    expect(requests.slice(1).map((url) => url.searchParams.getAll('usageKey'))).toEqual([['3F8J']]);
    expect(result.structuredContent?.notice).toContain('4 of 5 buckets carry no label');
  });
});

/**
 * #90 — a Catalogue of Life key scopes the occurrence tools through `checklistTaxonKey`
 * with `checklistKey` set to COL XR, sent upstream as `taxonKey`. Live: COL 3WSJV and
 * Backbone 2435261 (Lynx pardinus) both count 2,268 PRESENT records.
 */
describe('Catalogue of Life scope (#90)', () => {
  it('counts a COL key exactly as GBIF counts its Backbone twin, sending taxonKey and checklistKey', async () => {
    bodies.push({ count: 2268, results: [], facets: [] }, { count: 2268, results: [], facets: [] });

    const col = await runToolContract(gbifCountOccurrences, {
      checklistKey: COL_XR_CHECKLIST_KEY,
      checklistTaxonKey: '3WSJV',
    });
    const backbone = await runToolContract(gbifCountOccurrences, { taxonKey: 2435261 });

    expect(col.structuredContent?.count).toBe(backbone.structuredContent?.count);
    expect(col.structuredContent?.count).toBe(2268);
    expect(JSON.stringify(col.content)).toContain('2268');
    expect(requests[0]!.search).toContain(`taxonKey=3WSJV&checklistKey=${COL_XR_CHECKLIST_KEY}`);
    expect(requests[0]!.searchParams.has('checklistTaxonKey')).toBe(false);
    expect(requests[1]!.search).toBe('?taxonKey=2435261&occurrenceStatus=PRESENT&limit=0');
    expect(col.structuredContent?.scope).toEqual({
      checklistTaxonKey: '3WSJV',
      checklistKey: COL_XR_CHECKLIST_KEY,
      occurrenceStatus: 'PRESENT',
    });
    expect(JSON.stringify(col.content)).toContain('\\"checklistTaxonKey\\":\\"3WSJV\\"');
  });

  it.each(calls)(
    '$name sends a COL key as taxonKey and echoes it as checklistTaxonKey',
    async ({ run }) => {
      population();
      const result = await run({ checklistKey: COL_XR_CHECKLIST_KEY, checklistTaxonKey: '8288' });
      expect(result.isError).not.toBe(true);
      expect(requests[0]!.searchParams.getAll('taxonKey')).toEqual(['8288']);
      expect(requests[0]!.searchParams.get('checklistKey')).toBe(COL_XR_CHECKLIST_KEY);
      expect(result.structuredContent?.scope).toMatchObject({ checklistTaxonKey: '8288' });
    },
  );

  it.each(calls)(
    '$name rejects a key paired with the wrong checklist, or outside the COL alphabet, before any request',
    async ({ run }) => {
      for (const [args, phrase] of [
        [{ taxonKey: 2435261, checklistKey: COL_XR_CHECKLIST_KEY }, 'taxonKey 2435261'],
        [{ checklistTaxonKey: '3WSJV' }, 'checklistTaxonKey \\"3WSJV\\"'],
        [
          { checklistTaxonKey: '3WSJV', checklistKey: BACKBONE_CHECKLIST_KEY },
          'checklistTaxonKey \\"3WSJV\\"',
        ],
        [
          { checklistTaxonKey: '3wsjv', checklistKey: COL_XR_CHECKLIST_KEY },
          'checklistTaxonKey \\"3wsjv\\"',
        ],
      ] as const) {
        const result = await run(args);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            data: {
              reason: 'invalid_filter',
              recovery: { hint: expect.stringContaining('checklistTaxonKey') },
            },
          },
        });
        expect(JSON.stringify(result.content)).toContain(phrase);
      }
      expect(requests).toHaveLength(0);
    },
  );

  /** GBIF answers any other checklistKey with HTTP 404 and an empty body. */
  it.each(calls)(
    '$name rejects a checklistKey outside the two GBIF serves at the schema',
    async ({ run }) => {
      const result = await run({ checklistKey: '9ca92552-f23a-41a8-a140-01abaa31c931' });
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toMatchObject({
        data: { reason: 'invalid_arguments' },
      });
      expect(requests).toHaveLength(0);
    },
  );

  it.each([gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets])(
    '$name describes checklistKey, checklistTaxonKey, and which key each checklist takes',
    (tool) => {
      const { shape } = tool.input;
      expect(shape.checklistKey.description).toContain(COL_XR_CHECKLIST_KEY);
      expect(shape.checklistKey.description).toContain('checklistTaxonKey');
      expect(shape.checklistTaxonKey.description).toContain('8288');
      expect(shape.checklistTaxonKey.description).toContain('gbif_match_species');
      expect(shape.taxonKey.description).toContain('checklistTaxonKey');
      expect(tool.description).toContain('checklistTaxonKey');
      const contract = tool.errors?.find((entry) => entry.reason === 'invalid_filter');
      expect(contract?.when).toContain('checklistTaxonKey');
      expect(contract?.recovery).toContain('checklistTaxonKey');
    },
  );

  /**
   * Live, PRESENT: scientificName "Felis concolor" counts what the accepted Puma
   * concolor key does, not its synonym key, and "Oenanthe" — a bird genus and a plant
   * genus — counts 0 against two populated genera.
   */
  it.each([gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets])(
    '$name says scientificName resolves a synonym and misses a name shared across kingdoms',
    (tool) => {
      const described = tool.input.shape.scientificName.description ?? '';
      expect(described).not.toContain('does not match synonyms');
      expect(described).toContain('accepted taxon');
      expect(described).toContain('Oenanthe');
      expect(tool.description).not.toContain('resolves synonyms automatically');
      expect(tool.enrichment?.notice?.description).toContain('a scientificName or');
    },
  );

  /**
   * Live, PRESENT: scientificName "Oenanthe" counts 0 under the Catalogue of Life
   * checklistKey too, and taxonKey is refused beside it, so the notice on the empty
   * result names checklistTaxonKey as the route.
   */
  it.each(calls)(
    '$name routes an empty scientificName result through checklistTaxonKey under the Catalogue of Life',
    async ({ run }) => {
      bodies.push({ count: 0, results: [], facets: [] });
      const result = await run({ scientificName: 'Oenanthe', checklistKey: COL_XR_CHECKLIST_KEY });
      expect(result.isError).not.toBe(true);
      const notice = result.structuredContent?.notice as string;
      expect(notice).toContain('scientificName "Oenanthe"');
      expect(notice).toContain(
        `returned checklistTaxonKey, with checklistKey ${COL_XR_CHECKLIST_KEY}`,
      );
      expect(notice).not.toContain('returned taxonKey');
      expect(JSON.stringify(result.content)).toContain('returned checklistTaxonKey');
    },
  );

  /**
   * Live, PRESENT: taxonKey 2435261 counts 2,269 and 0 beside scientificName "Zzzz zzzz",
   * and checklistTaxonKey 3WSJV under the Catalogue of Life checklistKey does the same, so
   * the notice on that zero says the key's own records were emptied too. Key 0 is a key.
   */
  it.each(calls)(
    '$name says an unresolved scientificName beside taxonKey 0 or a checklistTaxonKey list empties the key records too',
    async ({ run }) => {
      for (const [args, key] of [
        [{ scientificName: 'Zzzz zzzz', taxonKey: 0 }, 'taxonKey'],
        [
          {
            scientificName: 'Zzzz zzzz',
            checklistKey: COL_XR_CHECKLIST_KEY,
            checklistTaxonKey: ['3WSJV', '6QR9T'],
          },
          'checklistTaxonKey',
        ],
      ] as const) {
        bodies.push({ count: 0, results: [], facets: [] });
        const result = await run(args);
        expect(result.isError).not.toBe(true);
        const applied = `was applied beside ${key}`;
        const included = `the ${key} records included`;
        expect(result.structuredContent?.notice).toContain(applied);
        expect(result.structuredContent?.notice).toContain(included);
        const text = JSON.stringify(result.content);
        expect(text).toContain(applied);
        expect(text).toContain(included);
      }
      expect(requests.map((r) => r.pathname)).toEqual([
        '/v1/occurrence/search',
        '/v1/species/0',
        '/v1/occurrence/search',
        '/v2/species/match',
        '/v2/species/match',
      ]);
    },
  );
});

/**
 * #83 — GBIF reads a coordinate value without a comma as an exact match, not a
 * bound: on Lynx pardinus, decimalLatitude "38" matches 0 where "38,39" matches
 * 504, and coordinateUncertaintyInMeters "1000" matches 1 where "0,1000" matches
 * 615. The value is still forwarded unchanged, since it is a filter GBIF answers,
 * but never silently.
 */
describe('single-value coordinate filters (#83)', () => {
  const singles = [
    { decimalLatitude: '38' },
    { decimalLatitude: ' 38.16' },
    { decimalLongitude: '-3.8' },
    { coordinateUncertaintyInMeters: '1000' },
  ];
  it.each(calls)(
    '$name forwards a comma-less value byte-identically and answers it',
    async ({ run }) => {
      for (const filter of singles) {
        population();
        const result = await run(filter);
        expect(result.isError).not.toBe(true);
        const [[field, value]] = Object.entries(filter) as [[string, string]];
        expect(requests.at(-1)!.searchParams.get(field)).toBe(value);
        expect(result.structuredContent?.scope).toEqual({ ...filter, occurrenceStatus: 'PRESENT' });
      }
      expect(requests).toHaveLength(singles.length);
    },
  );
  it.each(calls)(
    '$name names each comma-less field as an exact match on a non-empty result, on both surfaces',
    async ({ run }) => {
      population();
      const result = await run({ decimalLatitude: '38', coordinateUncertaintyInMeters: '1000' });
      expect(result.isError).not.toBe(true);
      const notice = result.structuredContent?.notice as string;
      for (const text of [
        'decimalLatitude and coordinateUncertaintyInMeters',
        'no comma',
        'exact value',
        '"min,max"',
      ])
        expect(notice).toContain(text);
      expect(notice).not.toContain('decimalLongitude');
      // Joined with the status announcement the same call carries, not replacing it.
      expect(notice).toContain(
        exactCoordinateMatchNotice({
          decimalLatitude: '38',
          coordinateUncertaintyInMeters: '1000',
        }),
      );
      expect(notice).toContain('Absence records');
      expect(JSON.stringify(result.content)).toContain('no comma');
    },
  );
  /** population() serves search an empty page; the notice must also ride a page with rows. */
  it('search names a comma-less field on a page that carries rows', async () => {
    bodies.push({ count: 1, results: [{ key: 1, scientificName: 'Lynx pardinus' }] });
    const result = await runToolContract(gbifSearchOccurrences, { decimalLatitude: '38' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.occurrences).toHaveLength(1);
    expect(result.structuredContent?.notice).toContain('decimalLatitude has no comma');
    expect(JSON.stringify(result.content)).toContain('decimalLatitude has no comma');
  });
  /** A facet page with buckets past it carries its notices as truncation guidance instead. */
  it('facets names a comma-less field on a page with more buckets past it', async () => {
    bodies.push({
      count: 31,
      facets: [
        {
          field: 'COUNTRY',
          counts: [
            { name: 'ES', count: 20 },
            { name: 'PT', count: 11 },
          ],
        },
      ],
    });
    const result = await runToolContract(gbifOccurrenceFacets, {
      facet: 'COUNTRY',
      facetLimit: 1,
      decimalLatitude: '38',
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ truncated: true });
    expect(result.structuredContent?.notice).toContain('decimalLatitude has no comma');
    expect(JSON.stringify(result.content)).toContain('decimalLatitude has no comma');
  });
  it.each(calls)('$name never draws the exact-match notice for a range', async ({ run }) => {
    for (const filter of [
      { decimalLatitude: '38,39' },
      { decimalLatitude: '38 , 39' },
      { coordinateUncertaintyInMeters: '0,1000' },
      { coordinateUncertaintyInMeters: '*,1000' },
      { coordinateUncertaintyInMeters: '1000,*' },
    ]) {
      population();
      const result = await run(filter);
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.notice ?? '').not.toContain('no comma');
    }
  });
  /** GBIF answers a bare "*" on these fields with HTTP 404 and an empty body. */
  it.each(calls)(
    '$name rejects a bare "*" as invalid_filter before any request',
    async ({ run }) => {
      for (const field of ['decimalLatitude', 'decimalLongitude', 'coordinateUncertaintyInMeters'])
        for (const star of ['*', ' * ']) {
          const result = await run({ [field]: star });
          expect(result.isError).toBe(true);
          expect(result.structuredContent).toMatchObject({
            error: {
              data: {
                reason: 'invalid_filter',
                recovery: { hint: expect.stringContaining('"min,max"') },
              },
            },
          });
          const text = JSON.stringify(result.content);
          expect(text).toContain(field);
          expect(text).toContain('min,max');
        }
      expect(requests).toHaveLength(0);
    },
  );
  it.each(calls)('$name still forwards "*" as one end of an uncertainty range', async ({ run }) => {
    for (const range of ['*,1000', '1000,*']) {
      population();
      expect((await run({ coordinateUncertaintyInMeters: range })).isError).not.toBe(true);
      expect(requests.at(-1)!.searchParams.get('coordinateUncertaintyInMeters')).toBe(range);
    }
  });
});

/**
 * #93, #97 — the date, radius, and vertical range filters. GBIF answers a bare "*"
 * year with HTTP 404 and an empty body, so it is refused before any request; every
 * other value goes out byte-identically, and GBIF's own 400 names a malformed one.
 */
describe('date, radius, and vertical range filters (#93, #97)', () => {
  it.each(calls)(
    '$name rejects a bare "*" year as invalid_filter before any request',
    async ({ run }) => {
      for (const star of ['*', ' * ', '*\n']) {
        const result = await run({ year: star });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            data: {
              reason: 'invalid_filter',
              recovery: { hint: expect.stringContaining('"min,max"') },
            },
          },
        });
        const text = JSON.stringify(result.content);
        expect(text).toContain('year');
        expect(text).toContain('*,1990');
      }
      expect(requests).toHaveLength(0);
    },
  );
  it.each(calls)(
    '$name forwards an open-ended or single year byte-identically, with no exact-match notice',
    async ({ run }) => {
      for (const year of ['*,1990', '2020,*', '*,*', '2024']) {
        population();
        const result = await run({ year });
        expect(result.isError).not.toBe(true);
        expect(requests.at(-1)!.searchParams.get('year')).toBe(year);
        expect(result.structuredContent?.scope).toEqual({ year, occurrenceStatus: 'PRESENT' });
        expect(result.structuredContent?.notice ?? '').not.toContain('no comma');
      }
      expect(requests).toHaveLength(4);
    },
  );
  it.each(calls)(
    '$name rejects a bare "*" month string and a geoDistance without a lowercase km or m before any request',
    async ({ run }) => {
      for (const [field, value, named] of [
        ['month', ' * ', '*,5'],
        ['geoDistance', '38.17,-3.95,25', 'km or m'],
        ['geoDistance', '38.17,-3.95,25KM', 'km or m'],
      ] as const) {
        const result = await run({ [field]: value });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_filter', recovery: { hint: expect.any(String) } } },
        });
        const text = JSON.stringify(result.content);
        expect(text).toContain(field);
        expect(text).toContain(named);
      }
      expect(requests).toHaveLength(0);
    },
  );
  it.each(calls)(
    '$name forwards and echoes month 3 as 3 and "3,5" as "3,5"',
    async ({ run, controls }) => {
      for (const month of [3, '3,5']) {
        population();
        const result = await run({ month, ...controls });
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent?.scope).toEqual({ month, occurrenceStatus: 'PRESENT' });
        const text = (result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n');
        expect(text).toContain(`"month":${JSON.stringify(month)}`);
        expect(requests.at(-1)!.searchParams.get('month')).toBe(String(month));
      }
      expect(requests).toHaveLength(2);
    },
  );
  it.each(calls)(
    '$name answers a taxonKey or month sent as a numeric string as it answers the number',
    async ({ run, controls }) => {
      population();
      const result = await run({ taxonKey: '2435261', month: ' 3', ...controls });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.scope).toEqual({
        taxonKey: 2435261,
        month: 3,
        occurrenceStatus: 'PRESENT',
      });
      const sent = requests.at(-1)!.searchParams;
      expect(sent.getAll('taxonKey')).toEqual(['2435261']);
      expect(sent.get('month')).toBe('3');
      expect(requests).toHaveLength(1);
    },
  );
  it.each(calls)(
    '$name draws the exact-match notice for a single elevation or depth only',
    async ({ run }) => {
      population();
      const single = await run({ elevation: '2000', depth: '200,*' });
      expect(single.structuredContent?.notice).toContain('elevation has no comma');
      expect(single.structuredContent?.notice).not.toContain('depth');
      expect(JSON.stringify(single.content)).toContain('elevation has no comma');
      population();
      const periods = await run({
        year: '2024',
        month: '3',
        eventDate: '2026-03',
        geoDistance: '38.17,-3.95,25km',
      });
      expect(periods.isError).not.toBe(true);
      expect(periods.structuredContent?.notice ?? '').not.toContain('no comma');
    },
  );
});

/**
 * #86 — publisher, geospatial-issue, type-status, establishment-means, and license
 * filters and facets. Forwarding, scope echo, and blank rejection for each ride the
 * equivalent-population tables above; these cover what is particular to them.
 */
describe('publisher, geospatial issue, type status, establishment means, and license (#86)', () => {
  it.each(calls)(
    '$name sends and echoes the concept a typeStatus or establishmentMeans value names',
    async ({ run }) => {
      for (const [field, supplied, concept] of [
        ['typeStatus', ' holotype ', 'Holotype'],
        ['typeStatus', 'NOTATYPE', 'NotAType'],
        ['establishmentMeans', 'NativeEndemic', 'nativeEndemic'],
        ['establishmentMeans', 'INTRODUCEDASSISTEDCOLONISATION', 'introducedAssistedColonisation'],
      ] as const) {
        population();
        const result = await run({ [field]: supplied });
        expect(result.isError).not.toBe(true);
        expect(requests.at(-1)!.searchParams.get(field)).toBe(concept);
        expect(result.structuredContent?.scope).toEqual({
          [field]: concept,
          occurrenceStatus: 'PRESENT',
        });
        expect(JSON.stringify(result.content)).toContain(`\\"${field}\\":\\"${concept}\\"`);
      }
    },
  );
  it.each(calls)(
    '$name rejects a value naming no concept, listing the concepts, before any request',
    async ({ run }) => {
      for (const [field, value, concepts] of [
        ['typeStatus', 'Holotipo', TYPE_STATUS_VALUES],
        ['typeStatus', 'holo type', TYPE_STATUS_VALUES],
        ['establishmentMeans', 'exotic', ESTABLISHMENT_MEANS_VALUES],
      ] as const) {
        const result = await run({ [field]: value });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            data: {
              reason: 'invalid_filter',
              recovery: { hint: expect.stringContaining('concept the message lists') },
            },
          },
        });
        const text = JSON.stringify(result.content);
        expect(text).toContain(`${field} \\"${value}\\"`);
        for (const concept of concepts) expect(text).toContain(concept);
      }
      expect(requests).toHaveLength(0);
    },
  );
  it.each(calls)(
    '$name rejects a publishingOrg that is not an organization UUID before any request',
    async ({ run }) => {
      for (const publishingOrg of [
        'not-a-uuid',
        '061b4f20f24111daa328b8a03c50a862',
        ' 061b4f20-f241-11da-a328-b8a03c50a862',
        'Royal Botanic Gardens, Kew',
      ]) {
        const result = await run({ publishingOrg });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            data: {
              reason: 'invalid_filter',
              recovery: { hint: expect.stringContaining('gbif_search_publishers') },
            },
          },
        });
        expect(JSON.stringify(result.content)).toContain('is not a GBIF organization UUID');
      }
      expect(requests).toHaveLength(0);
    },
  );
  it.each(calls)(
    '$name rejects a license outside the three codes at the schema',
    async ({ run }) => {
      for (const license of [
        'CC_BY_SA_4_0',
        ' ',
        'http://creativecommons.org/licenses/by/4.0/legalcode',
      ]) {
        const result = await run({ license });
        expect(result.isError).toBe(true);
        expect(result.structuredContent?.error).toMatchObject({
          data: { reason: 'invalid_arguments' },
        });
        expect(JSON.stringify(result.content)).toContain('license');
      }
      expect(requests).toHaveLength(0);
    },
  );
  /** Live buckets: Quercus TYPE_STATUS, US ESTABLISHMENT_MEANS, the index-wide LICENSE and PUBLISHING_ORG. */
  it.each([
    {
      facet: 'PUBLISHING_ORG',
      field: 'publishingOrg',
      bucket: { name: 'e2e717bf-551a-4917-bdc9-4fa0f342c530', count: 1672931106 },
    },
    { facet: 'TYPE_STATUS', field: 'typeStatus', bucket: { name: 'Isolectotype', count: 379 } },
    {
      facet: 'ESTABLISHMENT_MEANS',
      field: 'establishmentMeans',
      bucket: { name: 'nativeReintroduced', count: 1 },
    },
    { facet: 'LICENSE', field: 'license', bucket: { name: 'CC_BY_NC_4_0', count: 678455784 } },
  ])(
    'a $facet bucket passed back as $field forwards unchanged and reproduces its count',
    async ({ facet, field, bucket }) => {
      bodies.push(
        { count: 3892835504, facets: [{ field: facet, counts: [bucket] }] },
        { count: bucket.count, results: [] },
      );
      const facets = await runToolContract(gbifOccurrenceFacets, {
        facet,
        occurrenceStatus: 'ANY',
      });
      expect(facets.structuredContent?.counts).toEqual([bucket]);
      expect(JSON.stringify(facets.content)).toContain(bucket.name);

      const count = await runToolContract(gbifCountOccurrences, {
        [field]: bucket.name,
        occurrenceStatus: 'ANY',
      });
      expect(count.isError).not.toBe(true);
      expect(count.structuredContent?.count).toBe(bucket.count);
      expect(requests[1]!.searchParams.get(field)).toBe(bucket.name);
      expect(count.structuredContent?.scope).toEqual({
        [field]: bucket.name,
        occurrenceStatus: 'ANY',
      });
    },
  );
  it.each([gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets])(
    '$name describes the five filters, and only license as an enum',
    (tool) => {
      for (const filter of [
        'publishingOrg',
        'hasGeospatialIssue',
        'typeStatus',
        'establishmentMeans',
        'license',
      ])
        expect(tool.description).toContain(filter);
      const { shape } = tool.input;
      expect(shape.typeStatus.description).toContain('narrower');
      expect(shape.typeStatus.description).toContain('TYPE_STATUS');
      expect(shape.establishmentMeans.description).toContain('nativeEndemic');
      expect(shape.hasGeospatialIssue.description).toContain('hasCoordinate');
      expect(shape.license.description).toContain('URL');
      expect(shape.publishingOrg.description).toContain('gbif_search_publishers');
      const advertised = (z.toJSONSchema(tool.input) as { properties: Record<string, unknown> })
        .properties;
      expect(advertised.typeStatus).not.toHaveProperty('enum');
      expect(advertised.establishmentMeans).not.toHaveProperty('enum');
      const codes = ['CC0_1_0', 'CC_BY_4_0', 'CC_BY_NC_4_0'];
      expect(advertised.license).toMatchObject({
        anyOf: [{ enum: codes }, { type: 'array', minItems: 1, items: { enum: codes } }],
      });
    },
  );
  it('describes the overlap of the concept facets and names PUBLISHING_ORG labels', () => {
    const facet = gbifOccurrenceFacets.input.shape.facet.description ?? '';
    for (const text of [
      'TYPE_STATUS',
      'ESTABLISHMENT_MEANS',
      'broader',
      'PUBLISHING_ORG',
      'LICENSE',
    ])
      expect(facet).toContain(text);
    expect(gbifOccurrenceFacets.input.shape.includeLabels.description).toContain('PUBLISHING_ORG');
  });
});

/**
 * GBIF serves occurrenceStatus as DETECTED / NOT_DETECTED on rows, records, and
 * OCCURRENCE_STATUS buckets, and its filter takes those beside PRESENT / ABSENT,
 * selecting the same records. Live buckets: Lynx pardinus (2435261) under ANY.
 */
describe('occurrenceStatus as GBIF serves it', () => {
  it.each(calls)(
    '$name takes an OCCURRENCE_STATUS bucket back as occurrenceStatus, forwarded and echoed as sent',
    async ({ run, controls }) => {
      bodies.push({
        count: 2657,
        facets: [
          {
            field: 'OCCURRENCE_STATUS',
            counts: [
              { name: 'DETECTED', count: 2268 },
              { name: 'NOT_DETECTED', count: 389 },
            ],
          },
        ],
      });
      const facets = await runToolContract(gbifOccurrenceFacets, {
        facet: 'OCCURRENCE_STATUS',
        taxonKey: 2435261,
        occurrenceStatus: 'ANY',
      });
      const buckets = facets.structuredContent?.counts as { name: string; count: number }[];
      expect(buckets.map((bucket) => bucket.name)).toEqual(['DETECTED', 'NOT_DETECTED']);

      for (const [bucket, notice] of [
        [buckets[0]!, 'Absence records'],
        [buckets[1]!, 'Only absence records'],
      ] as const) {
        bodies.push({
          count: bucket.count,
          results: [],
          facets: [{ field: 'BASIS_OF_RECORD', counts: [] }],
        });
        const result = await run({ taxonKey: 2435261, occurrenceStatus: bucket.name, ...controls });
        expect(result.isError).not.toBe(true);
        expect(requests.at(-1)!.searchParams.getAll('occurrenceStatus')).toEqual([bucket.name]);
        expect(result.structuredContent).toMatchObject({
          occurrenceStatus: bucket.name,
          scope: { taxonKey: 2435261, occurrenceStatus: bucket.name },
        });
        expect(JSON.stringify(result.content)).toContain(notice);
        if (notice === 'Absence records')
          expect(JSON.stringify(result.content)).not.toContain('Only absence records');
      }
    },
  );
  it.each(calls)('$name still sends exactly PRESENT by default', async ({ run, controls }) => {
    population();
    const result = await run({ taxonKey: 2435261, ...controls });
    expect(result.isError).not.toBe(true);
    expect(requests[0]!.searchParams.getAll('occurrenceStatus')).toEqual(['PRESENT']);
    expect(result.structuredContent).toMatchObject({ occurrenceStatus: 'PRESENT' });
  });
  it('describes the bucket spelling on the facet dimension', () => {
    const facet = gbifOccurrenceFacets.input.shape.facet.description ?? '';
    for (const text of ['OCCURRENCE_STATUS', 'DETECTED', 'NOT_DETECTED', 'occurrenceStatus'])
      expect(facet).toContain(text);
  });
});

/**
 * #87 — the type status and establishment means a row carries go back into #86's
 * filters and select that record, while the row's license URL is not the filter's
 * input. Fixture: Quercus Holotype 4927526301 and introduced plant 6158811543.
 */
describe('row values passed back to the occurrence filters (#87)', () => {
  it('sends the default request byte for byte with or without includeMedia', async () => {
    for (const includeMedia of [undefined, false, true]) {
      bodies.push({ count: 0, results: [] });
      const result = await runToolContract(gbifSearchOccurrences, {
        taxonKey: 2435261,
        mediaType: 'StillImage',
        ...(includeMedia !== undefined && { includeMedia }),
      });
      expect(result.isError).not.toBe(true);
    }
    expect(requests.map((r) => r.pathname)).toEqual(
      Array(3).fill(['/v1/occurrence/search', '/v1/species/2435261']).flat(),
    );
    expect(
      new Set(requests.filter((r) => r.pathname === '/v1/occurrence/search').map(String)).size,
    ).toBe(1);
    expect(requests[0]!.searchParams.has('includeMedia')).toBe(false);
  });
  it.each([
    {
      field: 'typeStatus',
      row: {
        key: 4927526301,
        typeStatus: 'Holotype',
        license: 'http://creativecommons.org/publicdomain/zero/1.0/legalcode',
      },
    },
    {
      field: 'establishmentMeans',
      row: {
        key: 6158811543,
        establishmentMeans: 'introduced',
        license: 'http://creativecommons.org/publicdomain/zero/1.0/legalcode',
      },
    },
  ] as const)('a row $field passed back selects that record', async ({ field, row }) => {
    bodies.push({ count: 1, results: [row] }, { count: 1, results: [row] });
    const first = await runToolContract(gbifSearchOccurrences, {});
    const returned = (first.structuredContent!.occurrences as Record<string, string>[])[0]!;
    expect(returned[field]).toBe(row[field as keyof typeof row]);

    const again = await runToolContract(gbifSearchOccurrences, { [field]: returned[field] });
    expect(again.isError).not.toBe(true);
    expect(requests.at(-1)!.searchParams.get(field)).toBe(returned[field]);
    expect(again.structuredContent?.occurrences).toEqual([
      expect.objectContaining({ key: row.key, [field]: returned[field] }),
    ]);

    const license = await runToolContract(gbifSearchOccurrences, { license: returned.license });
    expect(license.isError).toBe(true);
    expect(license.structuredContent?.error).toMatchObject({
      data: { reason: 'invalid_arguments' },
    });
    expect(requests).toHaveLength(2);
  });
});

/**
 * #98 — country, basisOfRecord, taxonKey, and checklistTaxonKey take one value or a
 * non-empty array, sent as one repeated parameter per member, which GBIF ORs. Live,
 * PRESENT: Lynx pardinus (2435261) counts 1,348 in ES, 733 in PT, and 2,081 under
 * `country=ES&country=PT`; `country=ES&country=pt` counts 1,348.
 */
describe('several values in one filter (#98)', () => {
  it.each(calls)(
    '$name sends and echoes the entire taxon union once',
    async ({ run, controls, name }) => {
      for (const size of [101, 1000]) {
        const taxonKey = Array.from({ length: size }, (_, i) => 2435000 + i);
        for (const scope of [
          { taxonKey, occurrenceStatus: 'ANY' },
          {
            checklistTaxonKey: taxonKey.map(String),
            checklistKey: COL_XR_CHECKLIST_KEY,
            occurrenceStatus: 'ANY',
          },
        ]) {
          bodies.push({ count: 31, results: [], facets: [] });
          const result = await run({ ...scope, ...controls });
          expect(result.isError).not.toBe(true);
          expect(result.structuredContent?.scope).toEqual(scope);
          expect(result.content).toContainEqual({
            type: 'text',
            text: expect.stringContaining(`**scope:** ${JSON.stringify(scope)}`),
          });
          if (size === 101) {
            expect(requests.at(-1)?.searchParams.getAll('taxonKey')).toEqual(taxonKey.map(String));
            expect(requests.at(-1)?.searchParams.has('occurrenceStatus')).toBe(false);
          } else {
            expect(requests.at(-1)?.pathname).toBe('/v1/occurrence/search/predicate');
            const init = vi.mocked(fetch).mock.calls.at(-1)?.[1];
            expect(init?.method).toBe('POST');
            const body = JSON.parse(String(init?.body));
            expect(JSON.stringify(body)).not.toContain('OCCURRENCE_STATUS');
            expect(JSON.stringify(body)).toContain(JSON.stringify(taxonKey.map(String)));
            if (name === 'facets') expect(body).toMatchObject({ facetLimit: 3, facetOffset: 1 });
          }
        }
      }
      expect(requests).toHaveLength(4);
    },
  );

  /** Each tool's request for the same filters, with its controls, as GBIF receives it. */
  const wire = {
    search: (filters: string) => `?${filters}&limit=3&offset=2`,
    count: (filters: string) => `?${filters}&limit=0`,
    facets: (filters: string) =>
      `?limit=0&facet=BASIS_OF_RECORD&${filters}&facetLimit=3&facetOffset=1`,
  } as const;

  it.each(calls)(
    '$name sends and echoes a single value of each filter exactly as before',
    async ({ name, run, controls }) => {
      for (const [args, filters, trailer] of [
        [
          { taxonKey: 2435261, country: 'ES', basisOfRecord: 'PRESERVED_SPECIMEN' },
          'taxonKey=2435261&country=ES&basisOfRecord=PRESERVED_SPECIMEN&occurrenceStatus=PRESENT',
          '**scope:** {"taxonKey":2435261,"country":"ES","basisOfRecord":"PRESERVED_SPECIMEN","occurrenceStatus":"PRESENT"}',
        ],
        [
          { checklistTaxonKey: '3WSJV', checklistKey: COL_XR_CHECKLIST_KEY },
          `taxonKey=3WSJV&checklistKey=${COL_XR_CHECKLIST_KEY}&occurrenceStatus=PRESENT`,
          `**scope:** {"checklistTaxonKey":"3WSJV","checklistKey":"${COL_XR_CHECKLIST_KEY}","occurrenceStatus":"PRESENT"}`,
        ],
      ] as const) {
        population();
        const result = await run({ ...args, ...controls });
        expect(result.isError).not.toBe(true);
        expect(requests.at(-1)!.search).toBe(wire[name as keyof typeof wire](filters));
        expect(result.structuredContent?.scope).toEqual({ ...args, occurrenceStatus: 'PRESENT' });
        expect(JSON.stringify(result.content)).toContain(JSON.stringify(trailer).slice(1, -1));
      }
      expect(requests).toHaveLength(2);
    },
  );

  it.each(calls)(
    '$name sends each array member as a repeated parameter and echoes the array on both surfaces',
    async ({ name, run, controls }) => {
      for (const [args, filters, trailer] of [
        [
          {
            taxonKey: [2435261, 2435246],
            country: ['ES', 'PT'],
            basisOfRecord: ['PRESERVED_SPECIMEN', 'FOSSIL_SPECIMEN'],
          },
          'taxonKey=2435261&taxonKey=2435246&country=ES&country=PT&basisOfRecord=PRESERVED_SPECIMEN&basisOfRecord=FOSSIL_SPECIMEN&occurrenceStatus=PRESENT',
          '**scope:** {"taxonKey":[2435261,2435246],"country":["ES","PT"],"basisOfRecord":["PRESERVED_SPECIMEN","FOSSIL_SPECIMEN"],"occurrenceStatus":"PRESENT"}',
        ],
        [
          { checklistTaxonKey: ['3WSJV', '6QR9T'], checklistKey: COL_XR_CHECKLIST_KEY },
          `taxonKey=3WSJV&taxonKey=6QR9T&checklistKey=${COL_XR_CHECKLIST_KEY}&occurrenceStatus=PRESENT`,
          `**scope:** {"checklistTaxonKey":["3WSJV","6QR9T"],"checklistKey":"${COL_XR_CHECKLIST_KEY}","occurrenceStatus":"PRESENT"}`,
        ],
        [
          { country: ['ES'] },
          'country=ES&occurrenceStatus=PRESENT',
          '**scope:** {"country":["ES"],"occurrenceStatus":"PRESENT"}',
        ],
      ] as const) {
        population();
        const result = await run({ ...args, ...controls });
        expect(result.isError).not.toBe(true);
        expect(requests.at(-1)!.search).toBe(wire[name as keyof typeof wire](filters));
        expect(result.structuredContent?.scope).toEqual({ ...args, occurrenceStatus: 'PRESENT' });
        expect(JSON.stringify(result.content)).toContain(JSON.stringify(trailer).slice(1, -1));
      }
      expect(requests).toHaveLength(3);
    },
  );

  it.each(calls)(
    '$name rejects an empty array, a bad member, or too many keys before any request',
    async ({ run }) => {
      const keys = Array.from({ length: 1001 }, (_, i) => 2435000 + i);
      for (const [args, reason, field, phrase] of [
        [{ country: [] }, 'invalid_arguments', 'country', 'country'],
        [{ country: ['ES', 'UK'] }, 'invalid_filter', 'country', 'country[1]'],
        [
          { basisOfRecord: ['PRESERVED_SPECIMEN', 'SPECIMEN'] },
          'invalid_arguments',
          'basisOfRecord',
          'basisOfRecord',
        ],
        [{ taxonKey: keys }, 'invalid_arguments', 'taxonKey', 'taxonKey'],
        [
          { checklistTaxonKey: keys.map(String), checklistKey: COL_XR_CHECKLIST_KEY },
          'invalid_arguments',
          'checklistTaxonKey',
          'checklistTaxonKey',
        ],
        [
          { checklistTaxonKey: ['3WSJV', ' '], checklistKey: COL_XR_CHECKLIST_KEY },
          'invalid_filter',
          'checklistTaxonKey',
          'checklistTaxonKey[1] was supplied blank',
        ],
        [
          { taxonKey: [2435261, 2435246], checklistKey: COL_XR_CHECKLIST_KEY },
          'invalid_filter',
          'taxonKey 2435261 is a Backbone key',
          'taxonKey 2435261 is a Backbone key',
        ],
      ] as const) {
        const result = await run(args);
        expect(result.isError, JSON.stringify(args)).toBe(true);
        expect(result.structuredContent?.error).toMatchObject({
          message: expect.stringContaining(phrase),
          data: { reason },
        });
        expect(JSON.stringify(result.content)).toContain(field);
      }
      expect(requests).toHaveLength(0);
    },
  );

  it.each([gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets])(
    '$name says values within one filter are OR-ed and different filters intersect',
    (tool) => {
      expect(tool.description).toContain('values within one filter are OR-ed');
      expect(tool.description).toContain('different filters still intersect');
      const { shape } = tool.input;
      for (const field of ['country', 'basisOfRecord', 'taxonKey', 'checklistTaxonKey'] as const)
        expect(shape[field].description, field).toContain('array');
      const contract = tool.errors?.find((entry) => entry.reason === 'invalid_filter');
      expect(contract?.when).toContain('checklistTaxonKey array');
    },
  );

  it.each(calls)(
    '$name rejects unrecognized country names locally and names the supported forms',
    async ({ run }) => {
      for (const field of ['country', 'publishingCountry'] as const) {
        const result = await run({ [field]: 'Britain' });
        expect(result.structuredContent?.error).toMatchObject({
          message: expect.stringContaining(`${field} "Britain"`),
          data: {
            reason: 'invalid_filter',
            recovery: { hint: expect.stringMatching(/titles, or enum names.*ignore accents/) },
          },
        });
        expect(result.content).toContainEqual({
          type: 'text',
          text: expect.stringContaining('alpha-3 code such as ROU'),
        });
      }
      expect(requests).toHaveLength(0);
    },
  );
});
