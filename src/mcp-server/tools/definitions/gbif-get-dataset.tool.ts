/**
 * @fileoverview Fetch full metadata for a GBIF dataset by key.
 * @module mcp-server/tools/definitions/gbif-get-dataset
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import type { RawDatasetRecord } from '@/services/gbif/types.js';
import { datasetDetail } from '../dataset-detail.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import {
  escapeMarkdownText,
  isGbifUuid,
  linkOrEscapedText,
  projectContacts,
  stripHtml,
} from '../utils.js';

function methodText(value: unknown) {
  return typeof value === 'string' ? stripHtml(value) || undefined : undefined;
}

function datasetMethods(raw: RawDatasetRecord) {
  const methods = raw.samplingDescription;
  const studyExtent = methodText(methods?.studyExtent);
  const sampling = methodText(methods?.sampling);
  const qualityControl = methodText(methods?.qualityControl);
  const methodSteps = Array.isArray(methods?.methodSteps)
    ? methods.methodSteps.map(methodText).filter((step) => step !== undefined)
    : undefined;
  return {
    additionalInfo: methodText(raw.additionalInfo),
    samplingDescription:
      studyExtent || sampling || qualityControl || methodSteps?.length
        ? {
            studyExtent,
            sampling,
            qualityControl,
            methodSteps: methodSteps?.length ? methodSteps : undefined,
          }
        : undefined,
  };
}

export const gbifGetDataset = tool('gbif_get_dataset', {
  title: 'Get Dataset',
  description:
    'Fetch dataset metadata by UUID from gbif_search_datasets or an occurrence record’s datasetKey. Returns title, description, homepage, version, publication and registry dates, possible duplicate (duplicateOfDatasetKey), citation, contacts, license, DOI, record count, numConstituents (sub-datasets), temporal and geographic coverage with bounding boxes, deletion timestamp and publisher key, title and country when available. Pass the publisher key to gbif_search_datasets as publishingOrg. Set includeMethods true before interpreting survey absences or trends. contactLimit defaults to 10. contactsTotal and contactsReturned report the full and displayed counts.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    datasetKey: z
      .string()
      .describe('Dataset UUID (8-4-4-4-12 hex) from gbif_search_datasets or an occurrence record.'),
    includeMethods: z
      .boolean()
      .default(false)
      .describe(
        'Include available study extent, sampling, quality control, method steps and additional information. Defaults to false.',
      ),
    contactLimit: readLimitSchema(z.number().int().min(0), 100)
      .default(10)
      .describe(
        'Maximum number of contacts to include (default 10, max 100). Set to 0 to omit contact detail while still reporting contactsTotal — useful when citation, license, and record count are all you need from a high-contact dataset like eBird.',
      ),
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
    type: z.string().optional().describe('Dataset type (OCCURRENCE, CHECKLIST, etc.).'),
    description: z.string().optional().describe('Full dataset description. May be absent.'),
    license: z.string().optional().describe('License identifier. May be absent.'),
    doi: z.string().optional().describe('DOI for citation. May be absent.'),
    homepage: z.string().optional().describe('Dataset homepage as supplied by GBIF.'),
    publishingOrganizationTitle: z
      .string()
      .optional()
      .describe('Name of the publishing organization.'),
    publisherNotice: z
      .string()
      .optional()
      .describe('Explains an unavailable publisher lookup and how to retry.'),
    samplingDescription: z
      .object({
        studyExtent: z.string().optional().describe('Scope and coverage of the study.'),
        sampling: z.string().optional().describe('Sampling design and procedures.'),
        qualityControl: z.string().optional().describe('Quality checks applied to the data.'),
        methodSteps: z.array(z.string()).optional().describe('Survey steps in the order supplied.'),
      })
      .optional()
      .describe('Survey methods supplied by GBIF when includeMethods is true.'),
    additionalInfo: z
      .string()
      .optional()
      .describe('Additional dataset information when includeMethods is true.'),
    citationText: z
      .string()
      .optional()
      .describe('Full citation text for academic reference. May be absent.'),
    publishingCountry: z
      .string()
      .optional()
      .describe('Country code of the publishing organization.'),
    publishingOrganizationKey: z
      .string()
      .optional()
      .describe(
        "UUID of the organization that published the dataset. Pass it to gbif_search_datasets as publishingOrg for every dataset this organization published; gbif_search_datasets rows also carry the organization's name. Absent when GBIF omits it.",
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
    numConstituents: z
      .number()
      .optional()
      .describe('Number of constituent sub-datasets. May be absent.'),
    contacts: z
      .array(
        z
          .object({
            type: z
              .string()
              .optional()
              .describe('Contact type (e.g., ADMINISTRATIVE_POINT_OF_CONTACT).'),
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
      .describe(
        'Dataset contacts, capped at contactLimit. Absent when the dataset has no contacts or contactLimit is 0.',
      ),
    contactsTotal: z
      .number()
      .optional()
      .describe(
        'Total contacts on the dataset before applying contactLimit. Present when the dataset has any contacts.',
      ),
    contactsReturned: z
      .number()
      .optional()
      .describe(
        'Number of contacts included in this response (≤ contactLimit). Present when the dataset has any contacts.',
      ),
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

  /**
   * Contact truncation, disclosed in the framework's canonical shape so a client reading
   * only the enrichment trailer learns the list was cut. `contactsTotal`/`contactsReturned`
   * on `output` carry the same fact for callers reading `structuredContent`; both are kept
   * because they are the tool's established output contract and `format()` renders them.
   */
  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when the dataset carries more contacts than contactLimit allowed through. Absent when every contact was returned.',
      ),
    shown: z
      .number()
      .optional()
      .describe('Contacts included in this response when the list was capped. Absent otherwise.'),
    cap: z
      .number()
      .optional()
      .describe(
        'contactLimit applied when the list was capped. Raise it (max 100) to see more. Absent otherwise.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'How to reach contacts held back, or requested/applied values when contactLimit was clamped. Absent when neither applies.',
      ),
  },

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
      when: 'datasetKey is not a UUID, or GBIF rejected the request as malformed.',
      recovery:
        'Supply the 8-4-4-4-12 hex UUID from gbif_search_datasets or an occurrence record’s datasetKey. To resolve a DOI, pass it as doi to gbif_search_datasets.',
    },
  ],

  async handler(input, ctx) {
    const clamp = clampReadLimit(input.contactLimit, 100, 'gbif_get_dataset', 'contactLimit', ctx);
    input = { ...input, contactLimit: clamp.applied };
    ctx.log.info('Fetching dataset record', { datasetKey: input.datasetKey });
    if (!isGbifUuid(input.datasetKey)) {
      throw ctx.fail(
        'invalid_filter',
        `datasetKey "${input.datasetKey}" is not a GBIF dataset UUID.`,
      );
    }

    let raw: RawDatasetRecord;
    try {
      raw = await getGbifService().getDataset(input.datasetKey, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail('not_found', `Dataset ${input.datasetKey} not found in GBIF.`);
      }
      throw err;
    }

    if (!raw.key) {
      throw ctx.fail('not_found', `Dataset ${input.datasetKey} not found in GBIF.`);
    }

    // contactLimit: 0 suppresses contact detail while projectContacts still reports
    // contactsTotal/contactsReturned, so callers learn the dataset has contacts.
    const contactFields = projectContacts(raw.contacts, input.contactLimit);

    // Disclosed off the projected counts rather than contactLimit alone, so a dataset with
    // fewer contacts than the cap is not reported as truncated.
    if (
      contactFields.contactsTotal !== undefined &&
      contactFields.contactsReturned !== undefined &&
      contactFields.contactsTotal > contactFields.contactsReturned
    ) {
      ctx.enrich.truncated({
        shown: contactFields.contactsReturned,
        cap: input.contactLimit,
        guidance: [
          clamp.notice,
          `Showing ${contactFields.contactsReturned} of ${contactFields.contactsTotal} dataset contacts. Raise contactLimit (max 100) to see more, or set it to 0 to drop contact detail entirely while still reading contactsTotal.`,
        ]
          .filter(Boolean)
          .join(' '),
      });
    } else if (clamp.notice) {
      ctx.enrich.notice(clamp.notice);
    }

    return {
      ...(await datasetDetail(raw, ctx)),
      ...(input.includeMethods && datasetMethods(raw)),
      ...contactFields,
    };
  },

  format: (rawResult) => {
    const result = {
      ...rawResult,
      title: escapeMarkdownText(rawResult.title ?? 'Dataset'),
      deleted: rawResult.deleted && escapeMarkdownText(rawResult.deleted),
      key: rawResult.key && escapeMarkdownText(rawResult.key),
      type: rawResult.type && escapeMarkdownText(rawResult.type),
      license: rawResult.license && escapeMarkdownText(rawResult.license),
      doi: rawResult.doi && escapeMarkdownText(rawResult.doi),
      publishingCountry:
        rawResult.publishingCountry && escapeMarkdownText(rawResult.publishingCountry),
      publishingOrganizationKey:
        rawResult.publishingOrganizationKey &&
        escapeMarkdownText(rawResult.publishingOrganizationKey),
      citationText: rawResult.citationText && escapeMarkdownText(rawResult.citationText),
      description: rawResult.description && escapeMarkdownText(rawResult.description, false),
      geographicCoverages: rawResult.geographicCoverages?.map((entry) => ({
        ...entry,
        description: entry.description && escapeMarkdownText(entry.description),
      })),
      contacts: rawResult.contacts?.map((contact) => ({
        type: contact.type && escapeMarkdownText(contact.type),
        firstName: contact.firstName && escapeMarkdownText(contact.firstName),
        lastName: contact.lastName && escapeMarkdownText(contact.lastName),
        organization: contact.organization && escapeMarkdownText(contact.organization),
        email: contact.email?.map((email) => escapeMarkdownText(email)),
      })),
    };
    const lines: string[] = [];
    lines.push(`## ${result.title ?? 'Dataset'}`);
    if (result.duplicateOfDatasetKey != null)
      lines.push(
        `**Possible duplicate of ${escapeMarkdownText(result.duplicateOfDatasetKey)}.** Records may overlap. Do not sum the counts. The link alone cannot establish which copy supersedes the other.`,
      );
    if (result.deleted)
      lines.push(
        `**Deleted:** ${result.deleted} — no longer published or searchable; GBIF indexes none of its occurrences.`,
      );
    if (result.key) lines.push(`**Key:** ${result.key}`);
    if (result.version != null) lines.push(`**Version:** ${escapeMarkdownText(result.version)}`);
    if (result.pubDate != null) lines.push(`**Published:** ${escapeMarkdownText(result.pubDate)}`);
    if (result.modified != null)
      lines.push(`**Registry entry modified:** ${escapeMarkdownText(result.modified)}`);
    if (result.type) lines.push(`**Type:** ${result.type}`);
    if (result.license) lines.push(`**License:** ${result.license}`);
    if (result.doi) lines.push(`**DOI:** ${result.doi}`);
    if (result.homepage) lines.push(`**Homepage:** ${linkOrEscapedText(result.homepage)}`);
    if (result.publishingOrganizationTitle)
      lines.push(
        `**Publishing organization:** ${escapeMarkdownText(result.publishingOrganizationTitle)}`,
      );
    if (result.publisherNotice) lines.push(result.publisherNotice);
    if (result.publishingCountry) lines.push(`**Publishing country:** ${result.publishingCountry}`);
    if (result.publishingOrganizationKey)
      lines.push(`**Publishing organization key:** ${result.publishingOrganizationKey}`);
    /**
     * The scope qualifier is rendered inline rather than left to the output
     * schema: a `content[]`-only client never reads the field's description, and
     * a bare figure five orders of magnitude above the sightings for the same key
     * is exactly what reads as a data error.
     */
    if (result.recordCount != null)
      lines.push(
        `**Records:** ${result.recordCount.toLocaleString()} — every indexed occurrence record, absences included. gbif_count_occurrences with this key counts sightings only by default.`,
      );
    if (result.numConstituents != null)
      lines.push(`**Constituent datasets:** ${result.numConstituents}`);
    if (result.recordCountNotice) lines.push(result.recordCountNotice);
    if (result.temporalCoverages?.length) {
      const ranges = result.temporalCoverages.map((t) =>
        Object.entries(t)
          .flatMap(([field, value]) =>
            value === undefined ? [] : [`${field}: ${escapeMarkdownText(value)}`],
          )
          .join(', '),
      );
      lines.push(`**Temporal coverage:** ${ranges.join('; ')}`);
    }
    if (result.temporalCoverageNotice) lines.push(result.temporalCoverageNotice);
    if (result.geographicCoverages?.length) {
      const entries = result.geographicCoverages
        .map(({ description, boundingBox }) => {
          // Every value as sent: a bound rendered through toLocaleString would round it.
          const box =
            boundingBox &&
            `bounding box in decimal degrees (${Object.entries(boundingBox)
              .flatMap(([field, value]) => (value === undefined ? [] : [`${field}: ${value}`]))
              .join(', ')})`;
          return [description, box].filter(Boolean).join(' — ');
        })
        .filter(Boolean);
      if (entries.length > 0) lines.push(`**Geographic coverage:** ${entries.join('; ')}`);
    }
    if (result.citationText) lines.push(`\n**Citation:**\n> ${result.citationText}`);
    if (result.description) lines.push(`\n${result.description}`);
    const methods = result.samplingDescription;
    if (methods?.studyExtent)
      lines.push(`\n**Study extent**\n\n${escapeMarkdownText(methods.studyExtent, false)}`);
    if (methods?.sampling)
      lines.push(`\n**Sampling**\n\n${escapeMarkdownText(methods.sampling, false)}`);
    if (methods?.qualityControl)
      lines.push(`\n**Quality control**\n\n${escapeMarkdownText(methods.qualityControl, false)}`);
    for (const [index, step] of methods?.methodSteps?.entries() ?? [])
      lines.push(`\n**Method step ${index + 1}**\n\n${escapeMarkdownText(step, false)}`);
    if (result.additionalInfo)
      lines.push(
        `\n**Additional information**\n\n${escapeMarkdownText(result.additionalInfo, false)}`,
      );
    if (result.contactsTotal != null) {
      lines.push(`\n**Contacts:** ${result.contactsReturned ?? 0} of ${result.contactsTotal}`);
      for (const c of result.contacts ?? []) {
        const name = [c.firstName, c.lastName].filter(Boolean).join(' ');
        const typeLabel = c.type ? ` [${c.type}]` : '';
        lines.push(`- ${name || '(unnamed)'}${typeLabel}`);
        if (c.organization) lines.push(`  Organization: ${c.organization}`);
        if (c.email?.length) lines.push(`  ${c.email.join(', ')}`);
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
