/**
 * @fileoverview Tests for gbif-species resource.
 * @module tests/resources/gbif-species.resource.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gbifSpeciesResource } from '@/mcp-server/resources/definitions/gbif-species.resource.js';
import { gbifSearchSpecies } from '@/mcp-server/tools/definitions/gbif-search-species.tool.js';
import { BACKBONE_CHECKLIST_KEY, COL_XR_CHECKLIST_KEY } from '@/services/gbif/types.js';
import { required } from '../helpers/tool-contract.js';
import { callWorker } from '../helpers/worker-request.js';

vi.mock('@/services/gbif/gbif-service.js', () => ({
  getGbifService: vi.fn(),
}));

import { getGbifService } from '@/services/gbif/gbif-service.js';

/** Exercise URI matching, output parsing, JSON rendering and declared recovery on the wire. */
function readSpecies(segment: string) {
  const uri = `gbif://species/${segment}`;
  return callWorker<{
    result?: { contents: { uri: string; text: string; mimeType: string }[] };
    error?: { code: number; message: string; data: { reason: string; recovery: { hint: string } } };
  }>(
    { name: 'gbif-species-test', resources: [gbifSpeciesResource] },
    'resources/read',
    { uri },
    uri,
  );
}

describe('gbifSpeciesResource', () => {
  const mockGetSpecies = vi.fn();
  const getIucnCategory = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getGbifService).mockReturnValue({
      getSpecies: mockGetSpecies,
      getIucnCategory,
    } as never);
  });

  it.each(['5219404', '05219404', '+5219404', '5219404%20'])(
    'preserves the existing valid alias %s through resource output parsing',
    async (segment) => {
      mockGetSpecies.mockResolvedValue({ key: 5219404, canonicalName: 'Panthera leo' });
      const body = await readSpecies(segment);
      expect(body.error).toBeUndefined();
      expect(required(body.result?.contents[0]).uri).toBe(`gbif://species/${segment}`);
      expect(required(body.result?.contents[0]).mimeType).toBe('application/json');
      expect(JSON.parse(required(body.result!.contents[0]).text)).toMatchObject({
        key: 5219404,
        canonicalName: 'Panthera leo',
      });
      expect(mockGetSpecies).toHaveBeenCalledWith(5219404, expect.anything());
    },
  );

  it.each([
    [10, '2016-04-13T15:53:47.951+00:00'],
    [24, '2021-03-03T06:31:19.090+00:00'],
  ] as const)('returns the original deletion timestamp for usage %i', async (key, deleted) => {
    const usage = { key, nubKey: key, deleted, taxonomicStatus: 'ACCEPTED' };
    mockGetSpecies.mockResolvedValue(usage);
    const body = await readSpecies(String(key));
    expect(JSON.parse(required(body.result?.contents[0]).text)).toEqual(usage);
  });

  it('returns the synonym ID or a lookup outage in resource JSON', async () => {
    mockGetSpecies.mockResolvedValue({
      key: 2435262,
      rank: 'SPECIES',
      datasetKey: BACKBONE_CHECKLIST_KEY,
      acceptedKey: 2435261,
    });
    getIucnCategory
      .mockResolvedValueOnce({ code: 'VU', iucnTaxonID: '12520_1' })
      .mockRejectedValueOnce(new McpError(JsonRpcErrorCode.Timeout, 'timeout'));
    const first = await readSpecies('2435262');
    expect(JSON.parse(required(first.result?.contents[0]).text)).toMatchObject({
      key: 2435262,
      acceptedKey: 2435261,
      iucnRedListCategory: 'VU',
      iucnTaxonId: '12520_1',
    });
    const second = await readSpecies('2435262');
    expect(JSON.parse(required(second.result?.contents[0]).text)).toMatchObject({
      key: 2435262,
      notice: expect.stringContaining('unavailable'),
    });
  });

  it('returns the Catalogue key on a numeric resource without an assessment request', async () => {
    mockGetSpecies.mockResolvedValue({
      key: 299463929,
      rank: 'SPECIES',
      datasetKey: COL_XR_CHECKLIST_KEY,
      taxonID: '3WSJV',
    });
    const body = await readSpecies('299463929');
    expect(JSON.parse(required(body.result?.contents[0]).text)).toMatchObject({
      key: 299463929,
      checklistTaxonKey: '3WSJV',
    });
    expect(getIucnCategory).not.toHaveBeenCalled();
  });

  it('returns species record for valid taxon key', async () => {
    mockGetSpecies.mockResolvedValue({
      key: 5231190,
      scientificName: 'Parus major Linnaeus, 1758',
      canonicalName: 'Parus major',
      authorship: 'Linnaeus, 1758',
      vernacularName: 'Great Tit',
      rank: 'SPECIES',
      taxonomicStatus: 'ACCEPTED',
      kingdom: 'Animalia',
      phylum: 'Chordata',
      class: 'Aves',
      order: 'Passeriformes',
      family: 'Paridae',
      genus: 'Parus',
      numDescendants: 12,
    });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '5231190' });
    const result = await gbifSpeciesResource.handler(params, ctx);

    expect(result.key).toBe(5231190);
    expect(result.canonicalName).toBe('Parus major');
    expect(result.vernacularName).toBe('Great Tit');
    expect(result.rank).toBe('SPECIES');
    expect(result.taxonomicStatus).toBe('ACCEPTED');
    // Read straight from GBIF's raw `class` field (#34).
    expect(result.class).toBe('Aves');
    expect(result.numDescendants).toBe(12);
  });

  it.each(['%35%32%31%39%34%30%34', '%2B5219404', '%20%095219404%0A', ' 5219404', '0005219404'])(
    'decodes valid alias %s once and selects the intended taxon',
    async (segment) => {
      mockGetSpecies.mockResolvedValue({ key: 5219404, canonicalName: 'Panthera leo' });
      const body = await readSpecies(segment);
      expect(body.error).toBeUndefined();
      expect(JSON.parse(required(body.result!.contents[0]).text)).toEqual({
        key: 5219404,
        canonicalName: 'Panthera leo',
      });
      expect(mockGetSpecies).toHaveBeenCalledWith(5219404, expect.anything());
    },
  );

  it('trims literal surrounding whitespace at the resource handler seam', async () => {
    mockGetSpecies.mockResolvedValue({ key: 5219404 });
    const ctx = createMockContext({ errors: gbifSpeciesResource.errors });
    await gbifSpeciesResource.handler({ taxonKey: ' \t+05219404\n ' }, ctx);
    expect(mockGetSpecies).toHaveBeenCalledWith(5219404, ctx);
  });

  it('bounds per-thread CPU across a 64-fold input span without losing line breaks', async () => {
    const ctx = createMockContext({ errors: gbifSpeciesResource.errors });
    for (const shape of ['decimal-suffix', 'trailing-break', 'embedded-breaks'] as const) {
      const measurements: number[] = [];
      for (const size of [5000, 10000, 20000, 40000, 80000, 160000, 320000]) {
        const segment =
          shape === 'decimal-suffix'
            ? `${'0'.repeat(size)}x`
            : shape === 'trailing-break'
              ? `${'0'.repeat(size)}5219404\n`
              : `0\n`.repeat(size / 2);
        // Warm each exact shape so regex tier transitions are outside the measured span.
        mockGetSpecies.mockResolvedValue({ key: 5219404 });
        for (let i = 0; i < 32; i++)
          await Promise.resolve(gbifSpeciesResource.handler({ taxonKey: segment }, ctx)).catch(
            (error: unknown) => error,
          );
        vi.clearAllMocks();
        const start = process.threadCpuUsage();
        for (let i = 0; i < 8; i++) {
          const result = await Promise.resolve(
            gbifSpeciesResource.handler({ taxonKey: segment }, ctx),
          ).catch((error: unknown) => error);
          if (shape === 'trailing-break') expect(result).toMatchObject({ key: 5219404 });
          else expect(result).toMatchObject({ data: { reason: 'invalid_filter' } });
        }
        const cpu = process.threadCpuUsage(start);
        const cpuUs = cpu.user + cpu.system;
        expect(cpuUs).toBeLessThan(250_000);
        measurements.push(cpuUs);
        vi.clearAllMocks();
      }
      expect(measurements.at(-1)! / Math.max(required(measurements[0]), 1)).toBeLessThan(256);
    }
  });

  it.each([
    '5219404garbage',
    '5219404.5',
    '5219404e2',
    '5219404%00',
    '5219404%2Fparents',
    '5219404%3Ffoo',
    '5219404%23foo',
    '5219404%2520',
    '%2535%2532',
    '%',
    '%GG',
    '%C0%AF',
    '52%209404',
    '52%0A9404',
    '0x4fa40c',
    '5_219_404',
    '2147483648',
    '-2147483649',
    '+',
    '%20',
  ])('rejects the entire malformed segment %s before fetching a shorter key', async (segment) => {
    mockGetSpecies.mockResolvedValue({ key: 5219404 });
    const body = await readSpecies(segment);
    expect(body.error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: {
        reason: 'invalid_filter',
        recovery: {
          hint: 'Address the resource with a whole taxon key as gbif_match_species or gbif_search_species returns it, rather than a constructed number.',
        },
      },
    });
    expect(body.result).toBeUndefined();
    expect(mockGetSpecies).not.toHaveBeenCalled();
  });

  /**
   * #80 — key 0 is a real backbone taxon, the kingdom incertae sedis, and /species/0
   * answers 200 with it. A truthiness check on `raw.key` read it as "no key".
   */
  it.each(['0', '+0', '-0', '000'])('returns the incertae sedis record for %s', async (segment) => {
    mockGetSpecies.mockResolvedValue({
      key: 0,
      scientificName: 'incertae sedis',
      canonicalName: 'incertae sedis',
      rank: 'KINGDOM',
      taxonomicStatus: 'DOUBTFUL',
      kingdom: 'incertae sedis',
      numDescendants: 3613,
    });
    const body = await readSpecies(segment);
    expect(body.error).toBeUndefined();
    expect(JSON.parse(required(body.result!.contents[0]).text)).toMatchObject({
      key: 0,
      canonicalName: 'incertae sedis',
      rank: 'KINGDOM',
    });
    expect(mockGetSpecies).toHaveBeenCalledWith(Number(segment), expect.anything());
    expect(JSON.parse(required(body.result?.contents[0]).text)).not.toHaveProperty('deleted');
  });

  it.each(['-2147483648', '2147483647', '-1', '999999999'])(
    'preserves clean not_found and recovery for well-formed key %s',
    async (segment) => {
      mockGetSpecies.mockRejectedValue(
        new McpError(JsonRpcErrorCode.NotFound, 'GBIF API returned HTTP 404 Not Found.'),
      );
      const body = await readSpecies(segment);
      expect(body.error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: {
          reason: 'not_found',
          recovery: {
            hint: 'Use gbif_match_species to resolve a name to a valid backbone key, or gbif_search_species to browse.',
          },
        },
      });
      expect(body.error?.message).not.toContain('HTTP 404');
      expect(mockGetSpecies).toHaveBeenCalledWith(Number(segment), expect.anything());
    },
  );

  it('populates the class name from GBIF raw.class (#34)', async () => {
    // GBIF's /species/{key} returns the class name under `class` (not `clazz`, which is always
    // null). Homo sapiens (2436436) has class Mammalia; it must reach the resource output.
    mockGetSpecies.mockResolvedValue({
      key: 2436436,
      canonicalName: 'Homo sapiens',
      class: 'Mammalia',
    });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '2436436' });
    const result = await gbifSpeciesResource.handler(params, ctx);

    expect(result.class).toBe('Mammalia');
  });

  it('rejects a non-numeric taxon key as invalid_filter without issuing a request', async () => {
    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: 'not-a-number' });

    const err = await Promise.resolve(gbifSpeciesResource.handler(params, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { reason: 'invalid_filter' },
    });
    expect((err as Error).message).toMatch(/Invalid taxon key/);
    expect(mockGetSpecies).not.toHaveBeenCalled();
  });

  it('throws not_found when key is missing from response', async () => {
    mockGetSpecies.mockResolvedValue({ key: undefined });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '9999999' });

    await expect(gbifSpeciesResource.handler(params, ctx)).rejects.toMatchObject({
      data: { reason: 'not_found' },
    });
  });

  it('maps an upstream GBIF 404 to a clean domain not_found', async () => {
    // The service throws the raw upstream envelope before the !raw.key check runs;
    // the resource must catch it and surface the same not_found the tool does.
    mockGetSpecies.mockRejectedValue(
      new McpError(JsonRpcErrorCode.NotFound, 'GBIF API returned HTTP 404 Not Found.', {
        url: 'https://api.gbif.org/v1/species/999999999',
        status: 404,
      }),
    );

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '999999999' });

    const err = await Promise.resolve(gbifSpeciesResource.handler(params, ctx)).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ data: { reason: 'not_found' } });
    expect((err as McpError).message).toMatch(/Taxon key 999999999 not found in GBIF/);
    expect((err as McpError).message).not.toMatch(/backbone/i);
    // Upstream HTTP envelope must not leak through.
    expect((err as McpError).message).not.toContain('HTTP 404');
  });

  it('re-throws non-NotFound service errors unchanged', async () => {
    const upstream = new McpError(JsonRpcErrorCode.ServiceUnavailable, 'GBIF API unavailable.');
    mockGetSpecies.mockRejectedValue(upstream);

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '5231190' });

    await expect(gbifSpeciesResource.handler(params, ctx)).rejects.toBe(upstream);
  });

  it('includes extinct when explicitly true', async () => {
    mockGetSpecies.mockResolvedValue({ key: 200, extinct: true });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '200' });
    const result = await gbifSpeciesResource.handler(params, ctx);

    expect(result.extinct).toBe(true);
  });

  it('omits extinct when not a boolean', async () => {
    mockGetSpecies.mockResolvedValue({ key: 300 });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '300' });
    const result = await gbifSpeciesResource.handler(params, ctx);

    expect(result.extinct).toBeUndefined();
  });

  it('includes synonym fields when present', async () => {
    mockGetSpecies.mockResolvedValue({
      key: 400,
      taxonomicStatus: 'SYNONYM',
      acceptedKey: 5231190,
      accepted: 'Parus major',
    });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '400' });
    const result = await gbifSpeciesResource.handler(params, ctx);

    expect(result.acceptedKey).toBe(5231190);
    expect(result.accepted).toBe('Parus major');
  });

  it('handles sparse upstream response', async () => {
    mockGetSpecies.mockResolvedValue({ key: 500 });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '500' });
    const result = await gbifSpeciesResource.handler(params, ctx);

    expect(result.key).toBe(500);
    expect(result.canonicalName).toBeUndefined();
    expect(result.vernacularName).toBeUndefined();
    expect(result.extinct).toBeUndefined();
  });

  // Security: injection via taxonKey path param
  it('rejects path traversal attempts in taxonKey', async () => {
    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '../../../etc/passwd' });

    await expect(gbifSpeciesResource.handler(params, ctx)).rejects.toThrow(/Invalid taxon key/);
  });

  it('rejects taxonKey with injected script tags', async () => {
    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({
      taxonKey: '<script>alert(1)</script>',
    });

    await expect(gbifSpeciesResource.handler(params, ctx)).rejects.toThrow(/Invalid taxon key/);
  });

  it('passes integer taxonKey to service correctly', async () => {
    mockGetSpecies.mockResolvedValue({ key: 5231190 });

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '5231190' });
    await gbifSpeciesResource.handler(params, ctx);

    expect(mockGetSpecies).toHaveBeenCalledWith(5231190, ctx);
  });

  /**
   * #94 — /species/{key} reads every checklist. Live /species/152543218 is a usage of
   * checklist 6d9e952f-… whose backbone key is nubKey 2498252; /species/206094766 sends
   * no nubKey at all, because the backbone has no mapping for it.
   */
  describe('checklist identity (#94)', () => {
    const CHECKLIST = '6d9e952f-948c-4483-9807-575348147c7e';

    it('returns the nubKey and datasetKey of a checklist usage through resources/read', async () => {
      mockGetSpecies.mockResolvedValue({
        key: 152543218,
        nubKey: 2498252,
        datasetKey: CHECKLIST,
        canonicalName: 'Alopochen aegyptiaca',
      });
      const body = await readSpecies('152543218');
      expect(body.error).toBeUndefined();
      expect(JSON.parse(required(body.result!.contents[0]).text)).toMatchObject({
        key: 152543218,
        nubKey: 2498252,
        datasetKey: CHECKLIST,
      });
    });

    it('infers no nubKey for an unmapped usage', async () => {
      mockGetSpecies.mockResolvedValue({
        key: 206094766,
        datasetKey: '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed',
        canonicalName: 'Septoria galinsogae',
      });
      const body = await readSpecies('206094766');
      const record = JSON.parse(required(body.result!.contents[0]).text);
      expect(record).toMatchObject({ datasetKey: '2c38cf8a-f981-4dfb-bc9d-dd2b6fc792ed' });
      expect(record).not.toHaveProperty('nubKey');
    });

    it('keeps search identity descriptions and qualifies nubKey for deleted usages', () => {
      const { shape } = gbifSpeciesResource.output!;
      const searchRow = gbifSearchSpecies.output.shape.taxa.element.shape;
      for (const field of ['key', 'datasetKey'] as const) {
        expect(shape[field].description, field).toBe(searchRow[field].description);
      }
      expect(shape.nubKey.description).toBe(
        `${searchRow.nubKey.description} For a deleted usage, resolve the name again even if nubKey is present.`,
      );
      for (const field of ['acceptedKey', 'numDescendants'] as const) {
        expect(shape[field].description, field).not.toMatch(/backbone/i);
      }
      expect(gbifSpeciesResource.description).toContain('nubKey');
      for (const entry of gbifSpeciesResource.errors ?? []) {
        expect(entry.when, entry.reason).not.toMatch(/backbone/i);
      }
      const invalid = gbifSpeciesResource.errors?.find((e) => e.reason === 'invalid_filter');
      expect(invalid?.recovery).not.toMatch(/backbone/i);
    });
  });

  /**
   * #47 — an upstream rejection of a well-formed key still carries the service's
   * invalid_filter reason; local grammar validation does not replace that path.
   */
  it('propagates the upstream invalid_filter reason for a well-formed key (issue #47)', async () => {
    mockGetSpecies.mockRejectedValue(
      new McpError(JsonRpcErrorCode.InvalidParams, 'GBIF API rejected the taxon key.', {
        status: 400,
        reason: 'invalid_filter',
      }),
    );

    const ctx = createMockContext({ tenantId: 'test-tenant', errors: gbifSpeciesResource.errors });
    const params = required(gbifSpeciesResource.params).parse({ taxonKey: '5231190' });

    const err = await Promise.resolve(gbifSpeciesResource.handler(params, ctx)).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ data: { reason: 'invalid_filter' } });
    expect(mockGetSpecies).toHaveBeenCalledWith(5231190, ctx);

    const declared = gbifSpeciesResource.errors?.find((e) => e.reason === 'invalid_filter');
    expect(declared?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(declared?.recovery).toBeTruthy();
  });
});
