/**
 * @fileoverview Fetch a taxon usage record by GBIF taxon key, from the backbone or any
 * other checklist.
 * @module mcp-server/tools/definitions/gbif-get-species
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { RELATED_LISTS } from '@/services/gbif/species-data.js';
import type { RawSpeciesRecord } from '@/services/gbif/types.js';
import { clampReadLimit, readLimitSchema } from '../read-limits.js';
import {
  catalogueKey,
  catalogueKeyField,
  oneUsageKey,
  resolveUsageKey,
  usageKeyFields,
} from '../species-key.js';
import { speciesStatus, speciesStatusFields } from '../species-status.js';
import { escapeMarkdownText, stripHtml } from '../utils.js';

export const gbifGetSpecies = tool('gbif_get_species', {
  title: 'Get Species Record',
  description:
    'Fetch one usage by numeric taxonKey from any checklist or checklistTaxonKey from the Catalogue of Life. Current Backbone species also receive a best-effort IUCN Red List lookup. Select related for one page of synonyms, vernacular names or distribution statements. Returns full classification, authorship, taxonomic status, vernacular name, descendant count, and publication reference. Use after gbif_match_species when you need the complete record rather than the match summary, or on a taxon usage key from gbif_search_species. datasetKey names the checklist the record belongs to, and key and the rank, parent, and accepted keys are taxon usage keys of that checklist. For a current usage, pass the mapped backbone key (nubKey) to occurrence tools as taxonKey. If deleted is present or nubKey is missing, resolve the name with gbif_match_species first. When taxonomicStatus is SYNONYM, acceptedKey and accepted fields identify the accepted taxon. The extinct field is absent (not false) on most records — only present on explicitly flagged taxa.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z
    .object({
      ...usageKeyFields,
      related: z
        .enum(RELATED_LISTS)
        .optional()
        .describe(
          'Include one list for this usage, even when it is a synonym. Omit for the record alone. Distributions are individual source statements that can overlap or disagree.',
        ),
      limit: readLimitSchema(z.number().int().positive(), 1000)
        .optional()
        .describe('Related rows per page, default 100, maximum 1000. Requires related.'),
      offset: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Skip this many related rows, default 0. Requires related.'),
    })
    .strict()
    .refine(oneUsageKey, 'Supply exactly one of taxonKey or a nonblank checklistTaxonKey.')
    .refine(
      (input) =>
        input.related !== undefined || (input.limit === undefined && input.offset === undefined),
      'Choose a related list before supplying limit or offset.',
    ),
  output: z.object({
    key: z
      .number()
      .optional()
      .describe('Taxon usage key within the source checklist; not necessarily a backbone key.'),
    checklistTaxonKey: catalogueKeyField,
    ...speciesStatusFields,
    synonyms: z
      .array(
        z
          .object({
            key: z.number().optional().describe('Usage key of the synonym.'),
            datasetKey: z.string().optional().describe('Source checklist UUID.'),
            nubKey: z.number().optional().describe('Mapped Backbone key of the synonym.'),
            checklistTaxonKey: catalogueKeyField,
            scientificName: z.string().optional().describe('Full name with authorship.'),
            canonicalName: z.string().optional().describe('Name without authorship.'),
            taxonomicStatus: z.string().optional().describe('Status in the source checklist.'),
          })
          .describe('One synonym usage.'),
      )
      .optional()
      .describe('Requested page of synonyms.'),
    vernacularNames: z
      .array(
        z
          .object({
            vernacularName: z.string().optional().describe('Common name as supplied.'),
            language: z
              .string()
              .optional()
              .describe('Language code such as spa for Spanish. Absent when unknown.'),
            country: z.string().optional().describe('Country where this name is used.'),
            source: z.string().optional().describe('Source of this name.'),
          })
          .describe('One name in its source language.'),
      )
      .optional()
      .describe('Requested page of common names across languages.'),
    distributions: z
      .array(
        z
          .object({
            locality: z.string().optional().describe('Place named by the source.'),
            locationId: z.string().optional().describe('Source location identifier.'),
            country: z.string().optional().describe('Country code.'),
            establishmentMeans: z
              .string()
              .optional()
              .describe('For example NATIVE or INTRODUCED. Absence leaves origin unknown.'),
            status: z.string().optional().describe('Occurrence status stated by this source.'),
            source: z.string().optional().describe('Source of the distribution statement.'),
          })
          .describe('One source statement.'),
      )
      .optional()
      .describe('Requested page of distribution statements, including overlapping sources.'),
    datasetKey: z
      .string()
      .optional()
      .describe('Source checklist dataset UUID, when GBIF supplies it.'),
    nubKey: z
      .number()
      .optional()
      .describe(
        'Mapped backbone taxon key for occurrence queries, when GBIF supplies it. Otherwise resolve the name with gbif_match_species. For a deleted usage, resolve the name again even if nubKey is present.',
      ),
    deleted: z
      .string()
      .optional()
      .describe(
        'GBIF deletion timestamp. The usage is historical even when its taxonomic status is ACCEPTED.',
      ),
    scientificName: z.string().optional().describe('Full scientific name with authorship.'),
    canonicalName: z.string().optional().describe('Scientific name without authorship.'),
    authorship: z.string().optional().describe('Taxonomic authorship of the name.'),
    vernacularName: z.string().optional().describe('English common name when available.'),
    rank: z.string().optional().describe('Taxonomic rank (SPECIES, GENUS, FAMILY, etc.).'),
    taxonomicStatus: z
      .string()
      .optional()
      .describe(
        'ACCEPTED, SYNONYM, DOUBTFUL, etc. SYNONYM means acceptedKey/accepted are populated.',
      ),
    numDescendants: z
      .number()
      .optional()
      .describe(
        'Count of descendant taxa under this taxon in its source checklist. A deleted usage can retain a historical count.',
      ),
    numOccurrences: z
      .number()
      .optional()
      .describe(
        'Normally absent. For a current usage pass nubKey as taxonKey to gbif_count_occurrences. For a deleted usage first resolve the name with gbif_match_species.',
      ),
    publishedIn: z.string().optional().describe('Original description citation when available.'),
    extinct: z
      .boolean()
      .optional()
      .describe('True when the taxon is explicitly flagged as extinct. Absent on most records.'),
    kingdom: z.string().optional().describe('Kingdom classification.'),
    phylum: z.string().optional().describe('Phylum classification.'),
    class: z.string().optional().describe('Class classification.'),
    order: z.string().optional().describe('Order classification.'),
    family: z.string().optional().describe('Family classification.'),
    genus: z.string().optional().describe('Genus classification.'),
    species: z.string().optional().describe('Species canonical name.'),
    kingdomKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the kingdom, in the source checklist.'),
    phylumKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the phylum, in the source checklist.'),
    classKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the class, in the source checklist.'),
    orderKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the order, in the source checklist.'),
    familyKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the family, in the source checklist.'),
    genusKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the genus, in the source checklist.'),
    speciesKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the species, in the source checklist.'),
    acceptedKey: z
      .number()
      .optional()
      .describe(
        'Taxon usage key of the accepted taxon, in the source checklist, when this record is a synonym.',
      ),
    accepted: z
      .string()
      .optional()
      .describe('Scientific name of the accepted taxon when this record is a synonym.'),
    parentKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the immediate parent, in the source checklist.'),
    parent: z.string().optional().describe('Name of the immediate parent taxon.'),
  }),

  enrichment: {
    offset: z.number().optional().describe('Offset applied to the requested list.'),
    limit: z.number().optional().describe('Page size applied to the requested list.'),
    endOfRecords: z
      .boolean()
      .optional()
      .describe('Whether GBIF marks this as the final related page.'),
    nextOffset: z
      .number()
      .optional()
      .describe('Offset for the next related page when more remain.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance for historical usages, unavailable IUCN data, page limits and synonym lookups.',
      ),
  },

  errors: [
    {
      reason: 'related_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'GBIF returned the usage but did not provide a readable page of the requested list.',
      recovery:
        'Retry the list later or omit related and its paging fields to retrieve the usage alone.',
    },
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No usage matches the numeric taxonKey or the exact Catalogue of Life checklistTaxonKey.',
      recovery:
        'Use gbif_match_species to resolve a name to a valid backbone key, or gbif_search_species to browse.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'GBIF rejected the taxonKey as unparseable — a value outside the 32-bit signed integer range.',
      recovery:
        'GBIF taxon keys fit in a 32-bit signed integer; take one from gbif_match_species or gbif_search_species rather than constructing it.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const taxonKey = await resolveUsageKey(input, ctx);
    ctx.log.info('Fetching species record', { taxonKey });
    const notFoundMessage = `Taxon key ${taxonKey} not found in GBIF: no checklist has a taxon usage with that key.`;
    let raw: RawSpeciesRecord;
    try {
      raw = await getGbifService().getSpecies(taxonKey, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail('not_found', notFoundMessage);
      }
      throw err;
    }

    // Presence, not truthiness: key 0 is the backbone kingdom incertae sedis.
    if (raw.key == null) {
      throw ctx.fail('not_found', notFoundMessage);
    }

    const notices: string[] = [];
    if (raw.deleted != null) {
      notices.push(
        'This usage is historical. Resolve the name with gbif_match_species before counting occurrences.',
      );
    }
    const clamp =
      input.related && clampReadLimit(input.limit ?? 100, 1000, 'gbif_get_species', 'limit', ctx);
    const [assessment, page] = await Promise.all([
      speciesStatus(raw, ctx),
      input.related && clamp
        ? getGbifService()
            .getSpeciesRelated(taxonKey, input.related, clamp.applied, input.offset ?? 0, ctx)
            .catch((error: unknown) => {
              ctx.signal.throwIfAborted();
              if (error instanceof McpError && error.code === JsonRpcErrorCode.InvalidParams)
                throw error;
              if (
                !(
                  error instanceof McpError ||
                  error instanceof z.ZodError ||
                  error instanceof SyntaxError
                )
              )
                throw error;
              throw ctx.fail(
                'related_unavailable',
                `GBIF could not return ${input.related} for usage ${taxonKey}.`,
                undefined,
                { cause: error },
              );
            })
        : undefined,
    ]);
    const { notice, ...status } = assessment;
    if (notice) notices.push(notice);
    if (page) {
      const { offset, limit, endOfRecords, results } = page;
      ctx.enrich({ offset, limit, endOfRecords });
      if (clamp?.notice) notices.push(clamp.notice);
      if (raw.acceptedKey != null && raw.acceptedKey !== raw.key) {
        notices.push(
          `This usage is a synonym. Check acceptedKey ${raw.acceptedKey} with taxonKey for the accepted usage’s list.`,
        );
      }
      if (!endOfRecords) {
        if (!results.length)
          throw ctx.fail(
            'related_unavailable',
            'GBIF returned a non-final page without any rows to advance past.',
          );
        const nextOffset = offset + results.length;
        ctx.enrich({ nextOffset });
        notices.push(`More ${page.related} may remain. Repeat with offset ${nextOffset}.`);
      } else if (!results.length) {
        notices.push(`No ${page.related} rows at offset ${offset} for this usage.`);
      }
    }
    if (notices.length) ctx.enrich.notice(notices.join(' '));

    return {
      ...status,
      ...(page?.related === 'synonyms' && {
        synonyms: page.results.map(({ taxonID, ...row }) => ({
          ...row,
          ...catalogueKey({ datasetKey: row.datasetKey, taxonID }),
        })),
      }),
      ...(page?.related === 'vernacularNames' && { vernacularNames: page.results }),
      ...(page?.related === 'distributions' && { distributions: page.results }),
      key: raw.key,
      deleted: raw.deleted ?? undefined,
      // As GBIF sends them: an unmapped usage has no nubKey, and none is inferred from key.
      ...catalogueKey(raw),
      datasetKey: raw.datasetKey,
      nubKey: raw.nubKey,
      scientificName: raw.scientificName,
      canonicalName: raw.canonicalName,
      authorship: raw.authorship,
      vernacularName: raw.vernacularName,
      rank: raw.rank,
      taxonomicStatus: raw.taxonomicStatus,
      numDescendants: raw.numDescendants,
      numOccurrences: raw.numOccurrences,
      // GBIF embeds HTML (e.g. <em>) in the original-description citation; strip to plain text.
      publishedIn: raw.publishedIn ? stripHtml(raw.publishedIn) : undefined,
      kingdom: raw.kingdom,
      phylum: raw.phylum,
      class: raw.class,
      order: raw.order,
      family: raw.family,
      genus: raw.genus,
      species: raw.species,
      kingdomKey: raw.kingdomKey,
      phylumKey: raw.phylumKey,
      classKey: raw.classKey,
      orderKey: raw.orderKey,
      familyKey: raw.familyKey,
      genusKey: raw.genusKey,
      speciesKey: raw.speciesKey,
      acceptedKey: raw.acceptedKey,
      accepted: raw.accepted,
      parentKey: raw.parentKey,
      parent: raw.parent,
      ...(typeof raw.extinct === 'boolean' && { extinct: raw.extinct }),
    };
  },

  format: (rawResult) => {
    const result = {
      ...rawResult,
      canonicalName: rawResult.canonicalName && escapeMarkdownText(rawResult.canonicalName),
      scientificName: rawResult.scientificName && escapeMarkdownText(rawResult.scientificName),
      authorship: rawResult.authorship && escapeMarkdownText(rawResult.authorship),
      vernacularName: rawResult.vernacularName && escapeMarkdownText(rawResult.vernacularName),
      rank: rawResult.rank && escapeMarkdownText(rawResult.rank),
      taxonomicStatus: rawResult.taxonomicStatus && escapeMarkdownText(rawResult.taxonomicStatus),
      accepted: rawResult.accepted && escapeMarkdownText(rawResult.accepted),
      parent: rawResult.parent && escapeMarkdownText(rawResult.parent),
      publishedIn: rawResult.publishedIn && escapeMarkdownText(rawResult.publishedIn),
      kingdom: rawResult.kingdom && escapeMarkdownText(rawResult.kingdom),
      phylum: rawResult.phylum && escapeMarkdownText(rawResult.phylum),
      class: rawResult.class && escapeMarkdownText(rawResult.class),
      order: rawResult.order && escapeMarkdownText(rawResult.order),
      family: rawResult.family && escapeMarkdownText(rawResult.family),
      genus: rawResult.genus && escapeMarkdownText(rawResult.genus),
      species: rawResult.species && escapeMarkdownText(rawResult.species),
    };
    const lines: string[] = [];
    if (result.canonicalName || result.scientificName) {
      lines.push(`## ${result.canonicalName ?? result.scientificName}`);
    }
    if (result.iucnRedListCategory)
      lines.push(`**IUCN Red List:** ${escapeMarkdownText(result.iucnRedListCategory)}`);
    if (result.iucnTaxonId)
      lines.push(`**IUCN taxon ID:** ${escapeMarkdownText(result.iucnTaxonId)}`);
    if (result.deleted != null) lines.push(`**Deleted:** ${escapeMarkdownText(result.deleted)}`);
    if (result.key != null) lines.push(`**Taxon usage key:** ${result.key}`);
    if (result.checklistTaxonKey)
      lines.push(`**Checklist taxon key:** ${escapeMarkdownText(result.checklistTaxonKey)}`);
    if (result.datasetKey != null) lines.push(`**Dataset key:** ${result.datasetKey}`);
    if (result.nubKey != null) lines.push(`**Backbone key:** ${result.nubKey}`);
    if (result.scientificName) lines.push(`**Scientific name:** ${result.scientificName}`);
    if (result.authorship) lines.push(`**Authorship:** ${result.authorship}`);
    if (result.vernacularName) lines.push(`**Common name:** ${result.vernacularName}`);
    if (result.rank) lines.push(`**Rank:** ${result.rank}`);
    if (result.taxonomicStatus) lines.push(`**Status:** ${result.taxonomicStatus}`);
    if (result.accepted)
      lines.push(
        `**Accepted name:** ${result.accepted}${result.acceptedKey != null ? ` (key: ${result.acceptedKey})` : ''}`,
      );
    else if (result.acceptedKey != null) lines.push(`**Accepted key:** ${result.acceptedKey}`);
    if (result.parent)
      lines.push(
        `**Parent:** ${result.parent}${result.parentKey != null ? ` (key: ${result.parentKey})` : ''}`,
      );
    else if (result.parentKey != null) lines.push(`**Parent key:** ${result.parentKey}`);
    if (result.numDescendants != null) lines.push(`**Descendants:** ${result.numDescendants}`);
    if (result.numOccurrences != null) lines.push(`**Occurrences:** ${result.numOccurrences}`);
    if (typeof result.extinct === 'boolean') {
      lines.push(`**Extinct:** ${result.extinct ? 'Yes' : 'No'}`);
    }
    if (result.publishedIn) lines.push(`**Published in:** ${result.publishedIn}`);
    // Each rank renders "Name (key)" when the name is present, and a key-only entry when the
    // name is absent but GBIF still supplies the key (sparse records, e.g. Panthera leo's classKey
    // with no class name). Mirrors this file's accepted/parent key-only fallback so text-only
    // clients never lose the rank key that structuredContent already carries. Keys are tested
    // with `!= null`, never truthiness: key 0 is the backbone kingdom incertae sedis.
    const classificationParts: string[] = [];
    if (result.kingdom)
      classificationParts.push(
        `Kingdom: ${result.kingdom}${result.kingdomKey != null ? ` (${result.kingdomKey})` : ''}`,
      );
    else if (result.kingdomKey != null)
      classificationParts.push(`Kingdom key: ${result.kingdomKey}`);
    if (result.phylum)
      classificationParts.push(
        `Phylum: ${result.phylum}${result.phylumKey != null ? ` (${result.phylumKey})` : ''}`,
      );
    else if (result.phylumKey != null) classificationParts.push(`Phylum key: ${result.phylumKey}`);
    if (result.class)
      classificationParts.push(
        `Class: ${result.class}${result.classKey != null ? ` (${result.classKey})` : ''}`,
      );
    else if (result.classKey != null) classificationParts.push(`Class key: ${result.classKey}`);
    if (result.order)
      classificationParts.push(
        `Order: ${result.order}${result.orderKey != null ? ` (${result.orderKey})` : ''}`,
      );
    else if (result.orderKey != null) classificationParts.push(`Order key: ${result.orderKey}`);
    if (result.family)
      classificationParts.push(
        `Family: ${result.family}${result.familyKey != null ? ` (${result.familyKey})` : ''}`,
      );
    else if (result.familyKey != null) classificationParts.push(`Family key: ${result.familyKey}`);
    if (result.genus)
      classificationParts.push(
        `Genus: ${result.genus}${result.genusKey != null ? ` (${result.genusKey})` : ''}`,
      );
    else if (result.genusKey != null) classificationParts.push(`Genus key: ${result.genusKey}`);
    if (result.species)
      classificationParts.push(
        `Species: ${result.species}${result.speciesKey != null ? ` (${result.speciesKey})` : ''}`,
      );
    else if (result.speciesKey != null)
      classificationParts.push(`Species key: ${result.speciesKey}`);
    if (classificationParts.length > 0) {
      lines.push(`**Classification:** ${classificationParts.join(' › ')}`);
    }
    for (const [label, rows] of [
      ['Synonyms', result.synonyms],
      ['Vernacular names', result.vernacularNames],
      ['Distributions', result.distributions],
    ] as const) {
      if (!rows) continue;
      lines.push(`## ${label} (${rows.length})`);
      for (const row of rows) {
        const fields = Object.entries(row).flatMap(([key, value]) =>
          value == null ? [] : [`${key}: ${escapeMarkdownText(String(value))}`],
        );
        lines.push(`- ${fields.join(' · ') || 'No fields supplied'}`);
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
