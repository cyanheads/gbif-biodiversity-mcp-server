/** @fileoverview tests/tools/registry-contract.test.ts — GBIF filters and provenance over the HTTP boundary. */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gbifDatasetResource } from '@/mcp-server/resources/definitions/gbif-dataset.resource.js';
import { gbifCountOccurrences } from '@/mcp-server/tools/definitions/gbif-count-occurrences.tool.js';
import { gbifGetDataset } from '@/mcp-server/tools/definitions/gbif-get-dataset.tool.js';
import { gbifOccurrenceFacets } from '@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js';
import { gbifSearchDatasets } from '@/mcp-server/tools/definitions/gbif-search-datasets.tool.js';
import { gbifSearchOccurrences } from '@/mcp-server/tools/definitions/gbif-search-occurrences.tool.js';
import { gbifSearchPublishers } from '@/mcp-server/tools/definitions/gbif-search-publishers.tool.js';
import { initGbifService } from '@/services/gbif/gbif-service.js';
import { firstText, required, runToolContract } from '../helpers/tool-contract.js';

const datasetKey = '4fa7b334-ce0d-4e88-aaae-2e0c138d049e';
const publisher = 'e2e717bf-551a-4917-bdc9-4fa0f342c530';
const requests: URL[] = [];

function serve(reply: (url: URL, signal: AbortSignal) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', async (address: string, options: { signal: AbortSignal }) => {
    const url = new URL(address);
    requests.push(url);
    return reply(url, options.signal);
  });
}

beforeEach(() => {
  initGbifService(
    { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
    {} as StorageService,
    { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 10000 },
  );
  requests.length = 0;
  serve(() => Response.json({ count: 0, results: [], facets: [] }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function resource() {
  return required(gbifDatasetResource.output).parse(
    await gbifDatasetResource.handler(
      { datasetKey },
      createMockContext({ errors: gbifDatasetResource.errors }),
    ),
  );
}

describe('registry queries', () => {
  it('leaves a DOI citation in free text and preserves explicit publisher and host filters', async () => {
    const q = 'https://doi.org/10.15468/AOMFNB';
    const result = await runToolContract(gbifSearchDatasets, {
      q,
      publishingOrg: publisher,
      hostingOrg: publisher,
    });
    expect(Object.fromEntries(required(requests[0]).searchParams)).toEqual({
      q,
      publishingOrg: publisher,
      hostingOrg: publisher,
      limit: '20',
      offset: '0',
    });
    expect(result.structuredContent?.notice).toContain('intersects');
    expect(JSON.stringify(result.content)).toContain('intersects');
  });

  it('retains a supplied country and zero count without a publisher key', async () => {
    serve(() => Response.json({ key: datasetKey, publishingCountry: 'US', numRecords: 0 }));
    const result = await runToolContract(gbifGetDataset, { datasetKey });
    for (const row of [result.structuredContent, await resource()]) {
      expect(row).toMatchObject({ publishingCountry: 'US', recordCount: 0 });
    }
    expect(firstText(result.content)).toContain('**Publishing country:** US');
    expect(requests).toHaveLength(2);
  });

  it.each([400, 401, 403, 404, 422, 429, 503])(
    'keeps metadata and independent notices on HTTP %i for the publisher',
    async (status) => {
      serve(({ pathname }) => {
        if (pathname.startsWith('/v1/organization/'))
          return new Response('Unavailable', { status });
        if (pathname === '/v1/occurrence/count')
          return new Response('Unavailable', { status: 503 });
        return Response.json({
          key: datasetKey,
          title: 'Bird records',
          publishingOrganizationKey: publisher,
          publishingCountry: 'US',
          contacts: [{ firstName: 'A' }],
        });
      });
      const result = await runToolContract(gbifGetDataset, { datasetKey, contactLimit: 0 });
      for (const row of [result.structuredContent, await resource()]) {
        expect(row).toMatchObject({
          title: 'Bird records',
          publishingCountry: 'US',
          publisherNotice: expect.stringContaining('retry'),
          recordCountNotice: expect.stringContaining('retry'),
        });
        expect(row?.publishingOrganizationTitle).toBeUndefined();
      }
      for (const phrase of [
        'publisher lookup is unavailable',
        'count is unavailable',
        'Showing 0 of 1',
      ])
        expect(JSON.stringify(result.content)).toContain(phrase);
      expect(requests).toHaveLength(6);
    },
  );

  it.each([
    {
      declared: { publishingOrganizationTitle: 'Declared' },
      title: 'Declared',
      country: 'SE',
      calls: 2,
    },
    { declared: { publishingCountry: 'US' }, title: 'Registry', country: 'US', calls: 2 },
    {
      declared: { publishingCountry: 'US', publishingOrganizationTitle: 'Declared' },
      title: 'Declared',
      country: 'US',
      calls: 1,
    },
  ])(
    'fills only missing publisher details for $declared',
    async ({ declared, title, country, calls }) => {
      serve(({ pathname }) =>
        Response.json(
          pathname.startsWith('/v1/organization/')
            ? { title: 'Registry', country: 'SE' }
            : {
                key: datasetKey,
                recordCount: 0,
                publishingOrganizationKey: publisher,
                ...declared,
              },
        ),
      );
      const result = await runToolContract(gbifGetDataset, { datasetKey });
      expect(result.structuredContent).toMatchObject({
        publishingOrganizationTitle: title,
        publishingCountry: country,
        recordCount: 0,
      });
      expect(result.structuredContent?.publisherNotice).toBeUndefined();
      expect(requests).toHaveLength(calls);
    },
  );

  it('bounds both supplementary requests concurrently without retries', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    serve(({ pathname }, signal) => {
      if (pathname.startsWith('/v1/dataset/'))
        return Response.json({ key: datasetKey, publishingOrganizationKey: publisher });
      signals.push(signal);
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const result = resource();
    await vi.advanceTimersByTimeAsync(2999);
    expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({
      key: datasetKey,
      publisherNotice: expect.stringContaining('retry'),
      recordCountNotice: expect.stringContaining('retry'),
    });
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    expect(requests).toHaveLength(3);
  });

  it('propagates cancellation even when the organization lookup returns a missing response', async () => {
    const controller = new AbortController();
    const reason = new DOMException('Cancelled by caller', 'AbortError');
    serve(({ pathname }) => {
      if (pathname.startsWith('/v1/dataset/'))
        return Response.json({
          key: datasetKey,
          recordCount: 0,
          publishingOrganizationKey: publisher,
        });
      controller.abort(reason);
      return new Response(null, { status: 404 });
    });
    const result = gbifDatasetResource.handler(
      { datasetKey },
      createMockContext({ errors: gbifDatasetResource.errors, signal: controller.signal }),
    );
    await expect(result).rejects.toBe(reason);
    expect(requests).toHaveLength(2);
  });

  it.each(['{', 'null', '{"title":5}'])('keeps dataset on bad publisher %s', async (body) => {
    serve(({ pathname }) =>
      pathname.startsWith('/v1/dataset/')
        ? Response.json({ key: datasetKey, numRecords: 0, publishingOrganizationKey: publisher })
        : new Response(body),
    );
    const result = await runToolContract(gbifGetDataset, { datasetKey });
    for (const row of [result.structuredContent, await resource()]) {
      expect(row).toMatchObject({
        key: datasetKey,
        recordCount: 0,
        publisherNotice: expect.stringContaining('retry'),
      });
    }
    expect(firstText(result.content)).toContain('publisher lookup is unavailable');
    expect(requests).toHaveLength(4);
  });

  it.each([
    [{ country: 'US', title: 5 }, { publishingCountry: 'US' }, '**Publishing country:** US'],
    [
      { country: {}, title: 'Museum' },
      { publishingOrganizationTitle: 'Museum' },
      '**Publishing organization:** Museum',
    ],
  ] as const)('retains usable publisher fields from %j', async (reply, fields, text) => {
    serve(({ pathname }) =>
      Response.json(
        pathname.startsWith('/v1/dataset/')
          ? { key: datasetKey, numRecords: 0, publishingOrganizationKey: publisher }
          : reply,
      ),
    );
    const result = await runToolContract(gbifGetDataset, { datasetKey });
    for (const row of [result.structuredContent, await resource()]) {
      expect(row).toMatchObject({ ...fields, publisherNotice: expect.stringContaining('retry') });
    }
    expect(firstText(result.content)).toContain(text);
    expect(firstText(result.content)).toContain('retry');
  });

  it('propagates unexpected publisher exceptions', async () => {
    serve(({ pathname }) => {
      if (pathname.startsWith('/v1/dataset/'))
        return Response.json({
          key: datasetKey,
          numRecords: 0,
          publishingOrganizationKey: publisher,
        });
      throw new RangeError();
    });
    await expect(resource()).rejects.toBeInstanceOf(RangeError);
    expect(requests).toHaveLength(2);
  });

  it('keeps readable metadata beside invalid optional fields', async () => {
    serve(() =>
      Response.json({
        key: datasetKey,
        title: 'Survey',
        numRecords: 7,
        publishingOrganizationTitle: 123,
        homepage: {},
        additionalInfo: 12,
        samplingDescription: { studyExtent: 11, methodSteps: [{}, 'Count nests'] },
      }),
    );
    const result = await runToolContract(gbifGetDataset, { datasetKey, includeMethods: true });
    for (const row of [result.structuredContent, await resource()]) {
      expect(row).toMatchObject({ title: 'Survey', recordCount: 7 });
      expect(row?.homepage).toBeUndefined();
      expect(row?.publishingOrganizationTitle).toBeUndefined();
    }
    expect(result.structuredContent?.samplingDescription).toEqual({ methodSteps: ['Count nests'] });
    expect(result.structuredContent?.additionalInfo).toBeUndefined();
    expect(firstText(result.content)).toContain('Count nests');
    serve(() =>
      Response.json({
        key: datasetKey,
        numRecords: 0,
        samplingDescription: { sampling: 'Quadrats', methodSteps: 'not a list' },
      }),
    );
    const partial = await runToolContract(gbifGetDataset, { datasetKey, includeMethods: true });
    expect(partial.structuredContent?.samplingDescription).toEqual({ sampling: 'Quadrats' });
    expect(firstText(partial.content)).toContain('Quadrats');
  });

  it('omits empty methods while retaining standalone additional information and a literal homepage', async () => {
    serve(() =>
      Response.json({
        key: datasetKey,
        numRecords: 0,
        homepage: 'javascript:alert(1)',
        additionalInfo: 'Read me',
        samplingDescription: { sampling: null, qualityControl: '<p></p>', methodSteps: [null, ''] },
      }),
    );
    const result = await runToolContract(gbifGetDataset, { datasetKey, includeMethods: true });
    expect(result.structuredContent?.additionalInfo).toBe('Read me');
    expect(result.structuredContent?.samplingDescription).toBeUndefined();
    expect(firstText(result.content)).toContain('Read me');
    expect(firstText(result.content)).not.toContain('](<javascript:');
    expect(firstText(result.content)).not.toContain('Method step');
  });

  it('keeps complete method text on a partial checklist record', async () => {
    const studyExtent = 'A'.repeat(70000);
    serve(() =>
      Response.json({
        key: datasetKey,
        numRecords: 0,
        type: 'CHECKLIST',
        homepage: '  ',
        additionalInfo: null,
        samplingDescription: { studyExtent, methodSteps: [] },
      }),
    );
    const result = await runToolContract(gbifGetDataset, { datasetKey, includeMethods: true });
    expect(result.structuredContent?.samplingDescription).toEqual({ studyExtent });
    expect(result.structuredContent?.homepage).toBeUndefined();
    expect(result.structuredContent?.additionalInfo).toBeUndefined();
    expect(firstText(result.content)).toContain(studyExtent);
  });

  it.each([
    ['UnitedStates', 'US'],
    ['united-states', 'US'],
    ['UNITED.STATES', 'US'],
    [' swe ', 'SE'],
    ['gb ', 'GB'],
    [' GB', 'GB'],
    ['United Kingdom', 'GB'],
    ['Czechia', 'CZ'],
    ["Côte d'Ivoire", 'CI'],
    ['Côte d’Ivoire', 'CI'],
    ['Reunion', 'RE'],
    ['Curacao', 'CW'],
    ['Türkiye', 'TR'],
    ['Turkiye', 'TR'],
    ['Virgin Islands', 'VI'],
    ['Virgin Islands (British)', 'VG'],
    ['Congo', 'CG'],
    ['Congo Democratic Republic', 'CD'],
    ['Korea South', 'KR'],
  ])('accepts country %s as %s', async (country, code) => {
    const result = await runToolContract(gbifSearchPublishers, { country });
    expect(required(requests[0]).searchParams.get('country')).toBe(code);
    expect(result.structuredContent?.notice).toContain(`Normalized country to ${code}`);
    expect(JSON.stringify(result.content)).toContain(`Normalized country to ${code}`);
  });

  it.each(['England', 'Russia', 'South Korea', 'Laos', 'U.S.', 'N/A', 'US,CA', 'N-A', 'U S', '␣'])(
    'does not infer a code for %s',
    async (country) => {
      const result = await runToolContract(gbifSearchPublishers, { country });
      expect(result.structuredContent?.error?.data).toMatchObject({ reason: 'invalid_filter' });
      expect(requests).toHaveLength(0);
    },
  );

  it.each([
    ['10.48580/dc4f', '10.48580/dc4f'],
    [' HTTPS://doi.org/10.15468/AOMFNB ', '10.15468/aomfnb'],
    ['http://dx.doi.org/10.15468/aOmFnB?source=paper#text', '10.15468/aomfnb'],
    ['doi:10.1234/A/B+C.D(1)', '10.1234/a/b+c.d(1)'],
    ['https://doi.org/10.1234/A%2FB%23C', '10.1234/a/b#c'],
  ])('sends the bare DOI from %s with all other filters', async (doi, bare) => {
    serve(() => Response.json({ count: 1, results: [{ key: datasetKey, doi: bare }] }));
    const result = await runToolContract(gbifSearchDatasets, {
      doi,
      q: 'eBird',
      publishingCountry: 'United States',
      type: 'SAMPLING_EVENT',
      publishingOrg: publisher,
      hostingOrg: publisher,
      limit: 1,
    });
    expect(Object.fromEntries(required(requests[0]).searchParams)).toEqual({
      doi: bare,
      q: 'eBird',
      publishingCountry: 'US',
      type: 'SAMPLING_EVENT',
      publishingOrg: publisher,
      hostingOrg: publisher,
      limit: '1',
      offset: '0',
    });
    expect(result.structuredContent?.datasets).toMatchObject([{ key: datasetKey, doi: bare }]);
    expect(firstText(result.content)).toContain(datasetKey);
    expect(result.structuredContent?.notice).toContain('Normalized publishingCountry to US');
    expect(requests).toHaveLength(1);
  });

  it.each([
    ' ',
    '10./x',
    '10.abc/foo',
    '10.1234/',
    '10.1234/A B',
    'https://doi.org.evil.org/10.1234/a',
    'https://doi.org/10.1234/%GG',
    'doi:',
  ])('rejects malformed DOI %j without a registry request', async (doi) => {
    const result = await runToolContract(gbifSearchDatasets, { doi });
    expect(result.structuredContent?.error?.data).toMatchObject({
      reason: 'invalid_filter',
      recovery: { hint: expect.stringContaining('10.15468/aomfnb') },
    });
    expect(firstText(result.content)).toContain('10.15468/aomfnb');
    expect(requests).toHaveLength(0);
  });

  it('distinguishes an omitted DOI, inactive DOI, filtered download and overshot page', async () => {
    const omitted = await runToolContract(gbifSearchDatasets, { doi: '' });
    expect(required(requests[0]).searchParams.has('doi')).toBe(false);
    expect(omitted.structuredContent?.notice).toContain('No datasets matched');
    const miss = await runToolContract(gbifSearchDatasets, { doi: '10.46341/pi2026013' });
    expect(miss.structuredContent?.notice).toContain('No indexed dataset');
    expect(miss.structuredContent?.notice).not.toContain('Remove');
    const download = await runToolContract(gbifSearchDatasets, {
      doi: 'DOI:10.15468/DL.TEST',
      publishingOrg: publisher,
      hostingOrg: publisher,
      limit: 1001,
    });
    for (const phrase of ['1000', 'intersects', 'Remove the other filters', 'download DOIs']) {
      expect(download.structuredContent?.notice).toContain(phrase);
      expect(JSON.stringify(download.content)).toContain(phrase);
    }
    serve(() => Response.json({ count: 1, results: [] }));
    const page = await runToolContract(gbifSearchDatasets, { doi: '10.15468/aomfnb', offset: 1 });
    expect(page.structuredContent?.notice).toContain('Offset 1');
    expect(JSON.stringify(page.content)).not.toContain('No indexed dataset');
  });

  it.each([gbifSearchOccurrences, gbifCountOccurrences, gbifOccurrenceFacets])(
    'resolves country arrays and publisher names together on $name',
    async (definition) => {
      const result = await runToolContract(definition, {
        country: ['United States', ' GB '],
        publishingCountry: 'Czech Republic',
        ...(definition === gbifOccurrenceFacets && { facet: 'COUNTRY' }),
      });
      const params = required(requests[0]).searchParams;
      expect(params.getAll('country')).toEqual(['US', 'GB']);
      expect(params.get('publishingCountry')).toBe('CZ');
      expect(result.structuredContent?.scope).toMatchObject({
        country: ['US', 'GB'],
        publishingCountry: 'CZ',
      });
      for (const value of ['US', 'GB', 'CZ']) {
        expect(result.structuredContent?.notice).toContain(value);
        expect(JSON.stringify(result.content)).toContain(value);
      }
    },
  );

  it.each([
    [gbifSearchPublishers, 'country'],
    [gbifSearchDatasets, 'publishingCountry'],
  ] as const)(
    'normalizes the occurrence title on %s and combines notices',
    async (definition, field) => {
      const result = await runToolContract(definition, {
        [field]: 'United States of America',
        limit: 1001,
      });
      expect(required(requests[0]).searchParams.get(field)).toBe('US');
      for (const expected of [`Normalized ${field} to US`, '1000', 'matched']) {
        expect(result.structuredContent?.notice).toContain(expected);
        expect(JSON.stringify(result.content)).toContain(expected);
      }
    },
  );

  it('directs record discovery to the paged occurrence facet', () => {
    for (const part of [
      'gbif_occurrence_facets',
      'DATASET_KEY',
      'includeLabels',
      'taxonKey',
      'ANY',
      'publishingCountry',
      'page',
    ])
      expect(gbifSearchDatasets.description).toContain(part);
    expect(gbifSearchDatasets.input.shape).not.toHaveProperty('taxonKey');
  });

  it('resolves the publisher alongside the count on detail and resource', async () => {
    serve(({ pathname }) => {
      if (pathname === '/v1/occurrence/count') return Response.json(7);
      if (pathname === `/v1/organization/${publisher}`)
        return Response.json({ key: publisher, country: 'US', title: 'Cornell *Lab*' });
      return Response.json({ key: datasetKey, publishingOrganizationKey: publisher });
    });
    const result = await runToolContract(gbifGetDataset, { datasetKey });
    for (const row of [result.structuredContent, await resource()]) {
      expect(row).toMatchObject({
        publishingCountry: 'US',
        publishingOrganizationTitle: 'Cornell *Lab*',
        recordCount: 7,
      });
    }
    expect(firstText(result.content)).toContain('Cornell &#42;Lab&#42;');
    expect(firstText(result.content)).toContain('**Publishing country:** US');
    expect(requests).toHaveLength(6);
  });

  it('sends a normalized DOI alongside the other filters', async () => {
    const result = await runToolContract(gbifSearchDatasets, {
      doi: ' DOI: 10.15468/AOMFNB ',
      publishingCountry: 'SE',
      q: 'eBird',
    });
    expect(Object.fromEntries(required(requests[0]).searchParams)).toEqual({
      doi: '10.15468/aomfnb',
      q: 'eBird',
      publishingCountry: 'SE',
      limit: '20',
      offset: '0',
    });
    expect(result.structuredContent?.notice).toContain('filters');
    expect(JSON.stringify(result.content)).toContain('filters');
  });

  it('keeps the homepage by default and exposes survey text on request', async () => {
    const homepage = 'https://ebird.org/';
    serve(() =>
      Response.json({
        key: datasetKey,
        numRecords: 0,
        homepage,
        additionalInfo: 'A &amp; B',
        samplingDescription: {
          sampling: '<p>Plots</p><p>Next</p>',
          studyExtent: 'North',
          qualityControl: 'Review',
          methodSteps: ['One', ' ', '<b>Two</b> *end*'],
        },
      }),
    );
    const standard = await runToolContract(gbifGetDataset, { datasetKey });
    const off = await runToolContract(gbifGetDataset, { datasetKey, includeMethods: false });
    for (const row of [standard.structuredContent, off.structuredContent, await resource()]) {
      expect(row).toMatchObject({ homepage });
      expect(row).not.toHaveProperty('samplingDescription');
      expect(row).not.toHaveProperty('additionalInfo');
    }
    expect(firstText(standard.content)).toContain(`[${homepage}](<${homepage}>)`);
    expect(firstText(standard.content)).not.toContain('Plots');
    const result = await runToolContract(gbifGetDataset, { datasetKey, includeMethods: true });
    expect(result.structuredContent).toMatchObject({
      homepage,
      additionalInfo: 'A & B',
      samplingDescription: {
        sampling: 'Plots\n\nNext',
        studyExtent: 'North',
        qualityControl: 'Review',
        methodSteps: ['One', 'Two *end*'],
      },
    });
    for (const part of [
      'North',
      'Review',
      'Plots\n\nNext',
      'One',
      'Two &#42;end&#42;',
      'A &#38; B',
    ])
      expect(firstText(result.content)).toContain(part);
    expect(requests).toHaveLength(4);
  });
});
