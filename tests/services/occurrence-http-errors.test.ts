/**
 * @fileoverview Occurrence search, count and facet error contracts at the GBIF HTTP boundary.
 * @module tests/services/occurrence-http-errors.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gbifCountOccurrences } from '@/mcp-server/tools/definitions/gbif-count-occurrences.tool.js';
import { gbifGetDataset } from '@/mcp-server/tools/definitions/gbif-get-dataset.tool.js';
import { gbifOccurrenceFacets } from '@/mcp-server/tools/definitions/gbif-occurrence-facets.tool.js';
import { gbifSearchOccurrences } from '@/mcp-server/tools/definitions/gbif-search-occurrences.tool.js';
import { initGbifService } from '@/services/gbif/gbif-service.js';
import { runToolContract } from '../helpers/tool-contract.js';

const geometry = 'POLYGON ((-4 38, -3 38, -3 39, -4 39, -4 38))';
const html =
  '<!DOCTYPE html><html><head><title>Bad Request</title></head><body>internal proxy detail</body></html>';

function reply(body: string, status: number, contentType: string) {
  const fetch = vi.fn(
    async (_url: string) =>
      new Response(body, { status, headers: { 'Content-Type': contentType } }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const occurrenceCalls = [
  {
    name: 'count',
    run: (input: Record<string, unknown>) => runToolContract(gbifCountOccurrences, input),
  },
  {
    name: 'search',
    run: (input: Record<string, unknown>) => runToolContract(gbifSearchOccurrences, input),
  },
  {
    name: 'facets',
    run: (input: Record<string, unknown>) =>
      runToolContract(gbifOccurrenceFacets, { facet: 'COUNTRY', ...input }),
  },
];

beforeEach(() => {
  initGbifService(
    { mcpServerName: 'gbif-biodiversity-mcp-server', mcpServerVersion: 'test' } as AppConfig,
    {} as StorageService,
    { baseUrl: 'https://api.gbif.org/v1', timeoutMs: 1000 },
  );
});

afterEach(() => vi.unstubAllGlobals());

describe('occurrence request rejection', () => {
  it.each(occurrenceCalls)('stops a long GET on VCL failed for $name', async ({ run }) => {
    vi.useFakeTimers();
    try {
      const fetch = reply(
        '<!DOCTYPE html><html><head><title>503 VCL failed</title></head></html>',
        503,
        'text/html',
      );
      const pending = run({
        scientificName: 'Panthera leo',
        geometry: `POLYGON((${'1 2,'.repeat(1000)}1 2))`,
      });
      await vi.advanceTimersByTimeAsync(30000);
      const result = await pending;
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(result.structuredContent?.error).toMatchObject({
        data: {
          reason: 'invalid_filter',
          status: 503,
          recovery: { hint: expect.stringContaining('fewer polygon vertices') },
        },
      });
      expect(JSON.stringify(result.content)).toContain('fewer polygon vertices');
      expect(JSON.stringify(result)).not.toContain('Panthera leo');
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    ['GET', geometry, 'https://api.gbif.org/v1/occurrence/search?geometry=POLYGON'],
    [
      'POST',
      `POLYGON((${'1 2,'.repeat(1000)}1 2))`,
      'https://api.gbif.org/v1/occurrence/search/predicate',
    ],
  ])('withholds the reflected %s URL even for plain text', async (_, polygon, url) => {
    reply(`Rejected request to ${url}`, 400, 'text/plain');
    const result = await runToolContract(gbifCountOccurrences, { geometry: polygon });
    expect(result.structuredContent?.error).toMatchObject({
      data: { reason: 'invalid_filter', status: 400 },
    });
    expect(JSON.stringify(result)).not.toContain('api.gbif.org');
  });

  it('withholds a reflected JSON predicate on rejection', async () => {
    const geometry = `POLYGON((${'1 2,'.repeat(1000)}1 2))`;
    reply(JSON.stringify({ predicate: { type: 'within', geometry } }), 400, 'application/json');
    const result = await runToolContract(gbifCountOccurrences, { geometry });
    expect(result.structuredContent?.error).toMatchObject({
      data: { reason: 'invalid_filter', status: 400 },
    });
    expect(JSON.stringify(result)).not.toContain('POLYGON');
  });
  it.each(occurrenceCalls)(
    'keeps GBIF’s plain-text filter explanation for $name',
    async ({ run }) => {
      const explanation = 'Polygon rings must follow counterclockwise order.';
      const fetch = reply(explanation, 400, 'text/plain');
      const result = await run({ geometry });
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toMatchObject({
        message: expect.stringContaining(explanation),
        data: {
          reason: 'invalid_filter',
          status: 400,
          recovery: { hint: expect.stringContaining('geometry') },
        },
      });
      expect(JSON.stringify(result.content)).toContain(explanation);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps registry HTML errors on their existing recovery', async () => {
    reply(html, 400, 'text/html');
    const result = await runToolContract(gbifGetDataset, {
      datasetKey: '1d743188-1e65-4d99-a814-fa3fd51f1490',
    });
    expect(result.structuredContent?.error).toMatchObject({
      data: {
        reason: 'invalid_filter',
        status: 400,
        recovery: { hint: expect.stringContaining('UUID') },
      },
    });
    const wire = JSON.stringify(result);
    expect(wire).not.toContain('internal proxy detail');
    expect(wire).not.toContain('polygon vertices');
  });

  it.each(occurrenceCalls)('reports an uncertain HTML 400 for $name', async ({ run }) => {
    const fetch = reply(html, 400, 'text/html;charset=utf-8');
    const result = await run({ geometry, taxonKey: [2435261, 2498252], country: ['ES', 'PT'] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toMatchObject({
      message: expect.stringContaining('did not specify why'),
      data: {
        reason: 'invalid_filter',
        status: 400,
        recovery: { hint: expect.stringContaining('fewer polygon vertices') },
      },
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('did not specify why');
    expect(text).toContain('less coordinate precision');
    expect(text).toContain('fewer repeated filter values');
    const wire = JSON.stringify(result);
    expect(wire).not.toContain('internal proxy detail');
    expect(wire).not.toContain('api.gbif.org');
    expect(wire).not.toContain(geometry);
    expect(wire).not.toContain('2435261');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(occurrenceCalls)('reports explicit HTTP 414 for $name', async ({ run }) => {
    const fetch = reply(
      'Rejected URI https://api.gbif.org/v1/occurrence/search?taxonKey=2435261',
      414,
      'text/plain',
    );
    const result = await run({ taxonKey: [2435261, 2498252], country: ['ES', 'PT'] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toMatchObject({
      message: expect.stringContaining('URI was too long'),
      data: {
        reason: 'invalid_filter',
        status: 414,
        recovery: { hint: expect.stringContaining('fewer repeated filter values') },
      },
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('URI was too long');
    expect(text).toContain('fewer repeated filter values');
    const wire = JSON.stringify(result);
    expect(wire).not.toContain('did not specify why');
    expect(wire).not.toContain('api.gbif.org');
    expect(wire).not.toContain('2435261');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
