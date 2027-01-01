/**
 * @fileoverview GBIF predicate equivalence at the filter translation boundary.
 * @module tests/services/occurrence-predicate.test
 */
import { describe, expect, it, vi } from 'vitest';
import { occurrencePredicate } from '@/services/gbif/occurrence-predicate.js';
import { BACKBONE_CHECKLIST_KEY, type OccurrenceFilters } from '@/services/gbif/types.js';

describe('occurrence predicates', () => {
  it.each([
    ['institutionCode', ' iNaturalist ', 'iNaturalist'],
    ['stateProvince', '\tEngland ', 'England'],
    ['stateProvince', '\u00a0England\u00a0', '\u00a0England\u00a0'],
    ['catalogNumber', ' B  10 0206633 ', 'B  10 0206633'],
    ['recordedBy', '  Charles Darwin ', 'Charles Darwin'],
    ['year', ' 2020 ', '2020'],
  ])('handles GET padding on %s', (field, value, expected) => {
    expect(occurrencePredicate({ [field]: value })).toMatchObject({
      predicate: { value: expected },
    });
  });
  it.each([
    [{ taxonKey: 2435261 }, 'TAXON_KEY', '2435261'],
    [{ country: 'US' }, 'COUNTRY', 'US'],
    [{ publishingCountry: 'PT' }, 'PUBLISHING_COUNTRY', 'PT'],
    [{ stateProvince: 'Arizona' }, 'STATE_PROVINCE', 'Arizona'],
    [{ gadmGid: 'ESP.14.2.1_1' }, 'GADM_GID', 'ESP.14.2.1_1'],
    [{ decimalLatitude: '34,35' }, 'DECIMAL_LATITUDE', '34,35'],
    [{ decimalLongitude: '-112,-111' }, 'DECIMAL_LONGITUDE', '-112,-111'],
    [{ year: '2001,*' }, 'YEAR', '2001,*'],
    [{ month: 1 }, 'MONTH', '1'],
    [{ eventDate: '2001-01,2001-04' }, 'EVENT_DATE', '2001-01,2001-04'],
    [{ basisOfRecord: 'HUMAN_OBSERVATION' }, 'BASIS_OF_RECORD', 'HUMAN_OBSERVATION'],
    [{ hasCoordinate: false }, 'HAS_COORDINATE', 'false'],
    [{ hasGeospatialIssue: false }, 'HAS_GEOSPATIAL_ISSUE', 'false'],
    [{ isInCluster: true }, 'IS_IN_CLUSTER', 'true'],
    [{ coordinateUncertaintyInMeters: '*,10' }, 'COORDINATE_UNCERTAINTY_IN_METERS', '*,10'],
    [{ elevation: '10,*' }, 'ELEVATION', '10,*'],
    [{ depth: '0' }, 'DEPTH', '0'],
    [
      { datasetKey: '98bceab6-3c3e-4163-945d-6ca10576ebf1' },
      'DATASET_KEY',
      '98bceab6-3c3e-4163-945d-6ca10576ebf1',
    ],
    [
      { publishingOrg: '814cdfb5-d4f8-4453-815f-ea5df98e76bf' },
      'PUBLISHING_ORG',
      '814cdfb5-d4f8-4453-815f-ea5df98e76bf',
    ],
    [{ catalogNumber: 'ASUL06633' }, 'CATALOG_NUMBER', 'ASUL06633'],
    [{ institutionCode: 'ASU' }, 'INSTITUTION_CODE', 'ASU'],
    [{ recordedBy: 'Charles Darwin' }, 'RECORDED_BY', 'Charles Darwin'],
    [{ mediaType: 'Sound' }, 'MEDIA_TYPE', 'Sound'],
    [{ typeStatus: 'Type' }, 'TYPE_STATUS', 'Type'],
    [{ establishmentMeans: 'native' }, 'ESTABLISHMENT_MEANS', 'native'],
    [{ license: 'CC0_1_0' }, 'LICENSE', 'CC0_1_0'],
    [{ occurrenceStatus: 'NOT_DETECTED' }, 'OCCURRENCE_STATUS', 'NOT_DETECTED'],
    [{ iucnRedListCategory: 'EN' }, 'IUCN_RED_LIST_CATEGORY', 'EN'],
  ] satisfies [OccurrenceFilters, string, string][])(
    'matches %o exactly',
    (filters, key, value) => {
      expect(occurrencePredicate(filters)).toEqual({ predicate: { type: 'equals', key, value } });
    },
  );

  it('combines the two spatial predicates and preserves each list as a union', () => {
    const geometry = 'POLYGON((-5 37,-3 37,-3 39,-5 39,-5 37))';
    expect(
      occurrencePredicate({
        country: ['ES', 'PT'],
        basisOfRecord: ['HUMAN_OBSERVATION', 'FOSSIL_SPECIMEN'],
        geometry,
        geoDistance: '38, -3, 50000m',
      }),
    ).toEqual({
      predicate: {
        type: 'and',
        predicates: [
          { type: 'in', key: 'COUNTRY', values: ['ES', 'PT'] },
          { type: 'within', geometry },
          { type: 'geoDistance', latitude: '38', longitude: '-3', distance: '50000m' },
          { type: 'in', key: 'BASIS_OF_RECORD', values: ['HUMAN_OBSERVATION', 'FOSSIL_SPECIMEN'] },
        ],
      },
    });
  });

  it('sends each closed vocabulary list as one IN predicate', () => {
    expect(
      occurrencePredicate({
        mediaType: ['Sound', 'MovingImage'],
        typeStatus: ['Holotype', 'Isotype'],
        establishmentMeans: ['native', 'introduced'],
        license: ['CC0_1_0', 'CC_BY_4_0'],
        iucnRedListCategory: ['CR', 'EN'],
      }),
    ).toEqual({
      predicate: {
        type: 'and',
        predicates: [
          { type: 'in', key: 'MEDIA_TYPE', values: ['Sound', 'MovingImage'] },
          { type: 'in', key: 'TYPE_STATUS', values: ['Holotype', 'Isotype'] },
          { type: 'in', key: 'ESTABLISHMENT_MEANS', values: ['native', 'introduced'] },
          { type: 'in', key: 'LICENSE', values: ['CC0_1_0', 'CC_BY_4_0'] },
          { type: 'in', key: 'IUCN_RED_LIST_CATEGORY', values: ['CR', 'EN'] },
        ],
      },
    });
  });

  it('binds a scalar key to an explicit Backbone checklist', () => {
    const checklistKey = BACKBONE_CHECKLIST_KEY;
    expect(occurrencePredicate({ taxonKey: 2435261, checklistKey })).toEqual({
      parameters: { CHECKLIST_KEY: [checklistKey] },
      predicate: {
        type: 'and',
        predicates: [
          { type: 'equals', key: 'TAXON_KEY', value: '2435261', checklistKey },
          { type: 'equals', key: 'CHECKLIST_KEY', value: checklistKey },
        ],
      },
    });
  });

  it('keeps name resolution and empty predicates on GET', () => {
    expect(occurrencePredicate({ scientificName: 'Panthera leo' })).toBeUndefined();
    expect(occurrencePredicate({})).toBeUndefined();
  });
});

it('strict deployments retain the 100-key maximum for both taxonomies', async () => {
  vi.stubEnv('GBIF_CLAMP_READ_LIMITS', 'false');
  vi.resetModules();
  try {
    const { taxonKeyFilter, sharedOccurrenceFilterFields } = await import(
      '@/mcp-server/tools/utils.js'
    );
    for (const [schema, value] of [
      [taxonKeyFilter(), 2435261],
      [sharedOccurrenceFilterFields().checklistTaxonKey, '3WSJV'],
    ] as const) {
      expect(schema.safeParse(Array(100).fill(value)).success).toBe(true);
      expect(schema.safeParse(Array(101).fill(value)).success).toBe(false);
    }
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});
