/**
 * @fileoverview GBIF dataset resource — stable URI for dataset metadata.
 * @module mcp-server/resources/definitions/gbif-dataset
 */

import { resource, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  compactGeographicCoverages,
  isGbifUuid,
  projectContacts,
  projectTemporalCoverages,
  resolveDatasetRecordCount,
  stripHtml,
} from '@/mcp-server/tools/utils.js';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import type { RawDatasetRecord } from '@/services/gbif/types.js';

/**
 * Fixed contact cap for the resource. The resource has no contactLimit input (unlike
 * gbif_get_dataset), so it applies a constant cap while still reporting the full count.
 */
const CONTACT_CAP = 10;

export const gbifDatasetResource = resource('gbif://dataset/{datasetKey}', {
  name: 'gbif-dataset',
  title: 'GBIF Dataset',
  description:
    "Dataset metadata — title, description, version, publication date, registry modification date, possible duplicate (duplicateOfDatasetKey), citation, license, contacts, temporal and geographic coverage with its bounding boxes, the deletion timestamp of a dataset GBIF no longer publishes, and the publishing organization key that gbif_search_datasets takes as publishingOrg. Stable URI for provenance context. Use the dataset UUID from gbif_search_datasets or an occurrence record's datasetKey field.",
  mimeType: 'application/json',
  params: z.object({
    datasetKey: z.string().describe('Dataset UUID (8-4-4-4-12 hex).'),
  }),
  output: z.object({
    key: z.string().optional().describe('Dataset UUID.'),
    title: z.string().optional().describe('Dataset title.'),
    duplicateOfDatasetKey: z
      .string()
      .optional()
      .describe(
        'UUID of a dataset GBIF links as a possible duplicate. The records may overlap. Do not sum the counts. Links can be reciprocal and do not establish which copy supersedes the other.',
      ),
    version: z.string().optional().describe('Dataset version as GBIF reports it.'),
    pubDate: z.string().optional().describe('Dataset publication date.'),
    modified: z
      .string()
      .optional()
      .describe('Last change to the GBIF registry entry. The data itself may be unchanged.'),
    deleted: z
      .string()
      .optional()
      .describe(
        'When GBIF deleted the dataset, as the timestamp GBIF sends (e.g. 2026-11-10T20:11:45.006+00:00). A deleted dataset is no longer published or searchable, and GBIF indexes none of its occurrences. Absent on a published dataset.',
      ),
    type: z.string().optional().describe('Dataset type.'),
    description: z.string().optional().describe('Dataset description. May be absent.'),
    license: z.string().optional().describe('License identifier. May be absent.'),
    doi: z.string().optional().describe('DOI for citation. May be absent.'),
    citationText: z.string().optional().describe('Full citation text. May be absent.'),
    publishingCountry: z.string().optional().describe('Publishing organization country.'),
    publishingOrganizationKey: z
      .string()
      .optional()
      .describe(
        'UUID of the organization that published the dataset. Pass it to gbif_search_datasets as publishingOrg for every dataset this organization published. Absent when GBIF omits it.',
      ),
    recordCount: z
      .number()
      .optional()
      .describe(
        'Occurrence records GBIF has indexed for this dataset, matching the figure gbif_search_datasets reports. Spans every occurrenceStatus: absence records — surveys that looked for a taxon and did not find it — are counted alongside sightings, and on some datasets they are the overwhelming majority. gbif_count_occurrences with this datasetKey answers the other question, defaulting to occurrenceStatus PRESENT, so the two figures are expected to differ rather than one being wrong. Fetched separately because the detail endpoint omits it; absent when that lookup does not return in time.',
      ),
    recordCountNotice: z
      .string()
      .optional()
      .describe(
        'Explains an unavailable supplementary count and how to retry. Absent after a successful lookup or a declared count.',
      ),
    numConstituents: z.number().optional().describe('Number of sub-datasets. May be absent.'),
    contacts: z
      .array(
        z
          .object({
            type: z
              .string()
              .optional()
              .describe('Contact type (e.g., ADMINISTRATIVE_POINT_OF_CONTACT). May be absent.'),
            firstName: z.string().optional().describe('First name. May be absent.'),
            lastName: z.string().optional().describe('Last name. May be absent.'),
            organization: z.string().optional().describe('Organization name. May be absent.'),
            email: z
              .array(z.string())
              .optional()
              .describe('Contact email addresses. May be absent.'),
          })
          .describe('A dataset contact with role, name, organization, and email.'),
      )
      .optional()
      .describe('Dataset contacts, capped at 10. Absent when the dataset has no contacts.'),
    contactsTotal: z
      .number()
      .optional()
      .describe('Total contacts before the cap. Present when the dataset has any contacts.'),
    contactsReturned: z
      .number()
      .optional()
      .describe('Number of contacts included (≤ 10). Present when the dataset has any contacts.'),
    temporalCoverages: z
      .array(
        z
          .object({
            '@type': z
              .string()
              .optional()
              .describe(
                'GBIF coverage representation: range, single, or verbatim. May be absent on legacy ranges.',
              ),
            date: z
              .string()
              .optional()
              .describe('Single coverage date as supplied by GBIF. May be absent.'),
            period: z.string().optional().describe('Verbatim coverage period. May be absent.'),
            type: z.string().optional().describe('Verbatim period type. May be absent.'),
            start: z
              .string()
              .optional()
              .describe('Coverage start as an ISO 8601 date-time. May be absent.'),
            end: z
              .string()
              .optional()
              .describe('Coverage end as an ISO 8601 date-time. May be absent.'),
          })
          .describe('A temporal coverage range, single date, or verbatim period.'),
      )
      .optional()
      .describe(
        'Temporal coverage declared by the dataset, preserving supplied dates and verbatim periods. May be absent.',
      ),
    temporalCoverageNotice: z
      .string()
      .optional()
      .describe(
        'Discloses unsupported or unusable temporal entries omitted from the response. May be absent.',
      ),
    geographicCoverages: z
      .array(
        z
          .object({
            description: z
              .string()
              .optional()
              .describe('Geographic coverage description (e.g. "Worldwide"). May be absent.'),
            boundingBox: z
              .object({
                minLatitude: z.number().optional().describe('Southern bound in decimal degrees.'),
                maxLatitude: z.number().optional().describe('Northern bound in decimal degrees.'),
                minLongitude: z
                  .number()
                  .optional()
                  .describe("Western bound in decimal degrees — EML's westBoundingCoordinate."),
                maxLongitude: z
                  .number()
                  .optional()
                  .describe("Eastern bound in decimal degrees — EML's eastBoundingCoordinate."),
                globalCoverage: z
                  .boolean()
                  .optional()
                  .describe("GBIF's global-coverage flag for the box, as sent."),
              })
              .optional()
              .describe(
                'Bounding box the dataset declares, with every value as GBIF sends it. GBIF maps EML west and east bounds to minLongitude and maxLongitude, so a minLongitude above maxLongitude is a box crossing the antimeridian, not an error. May be absent.',
              ),
          })
          .describe('A geographic coverage entry: a description, a bounding box, or both.'),
      )
      .optional()
      .describe(
        'Geographic coverage declared by the dataset — descriptions and bounding boxes. May be absent.',
      ),
  }),

  errors: [
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The datasetKey UUID does not match any dataset in GBIF.',
      recovery:
        "Use gbif_search_datasets to find valid dataset keys, or check the UUID from an occurrence record's datasetKey field.",
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The URI segment is not a UUID, or GBIF rejected the request as malformed.',
      recovery:
        "Address the resource with the 8-4-4-4-12 hex UUID exactly as gbif_search_datasets returns it, or as it appears in an occurrence record's datasetKey field.",
    },
  ],

  async handler(params, ctx) {
    ctx.log.debug('Fetching dataset resource', { datasetKey: params.datasetKey });
    if (!isGbifUuid(params.datasetKey)) {
      throw ctx.fail(
        'invalid_filter',
        `datasetKey "${params.datasetKey}" is not a GBIF dataset UUID.`,
      );
    }

    let raw: RawDatasetRecord;
    try {
      raw = await getGbifService().getDataset(params.datasetKey, ctx);
    } catch (err) {
      // Map the upstream GBIF 404 envelope to a clean domain not_found, mirroring
      // gbif_get_dataset — the service throws before the !raw.key check can run.
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail('not_found', `Dataset ${params.datasetKey} not found in GBIF.`);
      }
      throw err;
    }

    if (!raw.key) {
      throw ctx.fail('not_found', `Dataset ${params.datasetKey} not found in GBIF.`);
    }

    return {
      key: raw.key,
      title: raw.title,
      duplicateOfDatasetKey: raw.duplicateOfDatasetKey ?? undefined,
      version: raw.version ?? undefined,
      pubDate: raw.pubDate ?? undefined,
      modified: raw.modified ?? undefined,
      deleted: raw.deleted,
      type: raw.type,
      description: raw.description ? stripHtml(raw.description) : undefined,
      license: raw.license,
      doi: raw.doi,
      citationText: raw.citation?.text,
      publishingCountry: raw.publishingCountry,
      publishingOrganizationKey: raw.publishingOrganizationKey,
      ...(await resolveDatasetRecordCount(raw, ctx)),
      numConstituents: raw.numConstituents,
      ...projectContacts(raw.contacts, CONTACT_CAP),
      ...projectTemporalCoverages(raw.temporalCoverages),
      geographicCoverages: compactGeographicCoverages(raw.geographicCoverages),
    };
  },
});
