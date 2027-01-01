/**
 * @fileoverview GBIF species resource — stable URI for taxon usage records from the
 * backbone or any other checklist.
 * @module mcp-server/resources/definitions/gbif-species
 */

import { resource, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import type { RawSpeciesRecord } from '@/services/gbif/types.js';
import { catalogueKey, catalogueKeyField } from '../../tools/species-key.js';
import { speciesStatus, speciesStatusFields } from '../../tools/species-status.js';

export const gbifSpeciesResource = resource('gbif://species/{taxonKey}', {
  name: 'gbif-species',
  title: 'GBIF Species Record',
  description:
    'Taxon usage record from the GBIF backbone or any other checklist — classification, authorship, synonymy status, vernacular name, Catalogue of Life identifier when available, GBIF’s IUCN status for current Backbone species, the source checklist (datasetKey), and the mapped backbone key (nubKey). A deleted timestamp marks a historical usage. Resolve its name with gbif_match_species before counting occurrences. The fields key and acceptedKey are taxon usage keys of that checklist. Stable URI for caching and injection as context.',
  mimeType: 'application/json',
  params: z.object({
    taxonKey: z
      .string()
      .describe(
        'Whole signed decimal GBIF taxon key within the signed 32-bit range. Leading plus, zero padding and surrounding whitespace are accepted; URI escapes are decoded once.',
      ),
  }),
  output: z.object({
    key: z
      .number()
      .optional()
      .describe('Taxon usage key within the source checklist; not necessarily a backbone key.'),
    checklistTaxonKey: catalogueKeyField,
    ...speciesStatusFields,
    notice: z.string().optional().describe('A secondary IUCN lookup was unavailable.'),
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
    authorship: z.string().optional().describe('Taxonomic authorship.'),
    vernacularName: z.string().optional().describe('English common name when available.'),
    rank: z.string().optional().describe('Taxonomic rank.'),
    taxonomicStatus: z.string().optional().describe('ACCEPTED, SYNONYM, DOUBTFUL, etc.'),
    kingdom: z.string().optional().describe('Kingdom classification.'),
    phylum: z.string().optional().describe('Phylum classification.'),
    class: z.string().optional().describe('Class classification.'),
    order: z.string().optional().describe('Order classification.'),
    family: z.string().optional().describe('Family classification.'),
    genus: z.string().optional().describe('Genus classification.'),
    numDescendants: z
      .number()
      .optional()
      .describe(
        'Count of descendant taxa under this taxon in its source checklist. A deleted usage can retain a historical count.',
      ),
    extinct: z.boolean().optional().describe('True when explicitly flagged as extinct.'),
    acceptedKey: z
      .number()
      .optional()
      .describe('Taxon usage key of the accepted taxon, in the source checklist, when synonym.'),
    accepted: z.string().optional().describe('Accepted name when synonym.'),
  }),

  errors: [
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No GBIF checklist has a taxon usage with this taxonKey.',
      recovery:
        'Use gbif_match_species to resolve a name to a valid backbone key, or gbif_search_species to browse.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The taxonKey segment has malformed URI escapes, is not a whole signed decimal integer after one decode and surrounding-whitespace trimming, or is outside the signed 32-bit integer range.',
      recovery:
        'Address the resource with a whole taxon key as gbif_match_species or gbif_search_species returns it, rather than a constructed number.',
    },
  ],

  async handler(params, ctx) {
    let decodedKey: string;
    try {
      decodedKey = decodeURIComponent(params.taxonKey).trim();
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      throw ctx.fail(
        'invalid_filter',
        `Invalid taxon key: "${params.taxonKey}". URI escapes must be valid.`,
      );
    }
    const taxonKey = Number(decodedKey);
    if (
      !/^[+-]?[0-9]+$/.test(decodedKey) ||
      !Number.isInteger(taxonKey) ||
      taxonKey < -2147483648 ||
      taxonKey > 2147483647
    ) {
      throw ctx.fail(
        'invalid_filter',
        `Invalid taxon key: "${params.taxonKey}". Must be a whole signed decimal key within the 32-bit signed integer range.`,
      );
    }
    ctx.log.debug('Fetching species resource', { taxonKey });
    const notFoundMessage = `Taxon key ${taxonKey} not found in GBIF: no checklist has a taxon usage with that key.`;
    let raw: RawSpeciesRecord;
    try {
      raw = await getGbifService().getSpecies(taxonKey, ctx);
    } catch (err) {
      // Map the upstream GBIF 404 envelope to a clean domain not_found, mirroring
      // gbif_get_species — the service throws before the missing-key check can run.
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail('not_found', notFoundMessage);
      }
      throw err;
    }

    // Presence, not truthiness: key 0 is the backbone kingdom incertae sedis.
    if (raw.key == null) {
      throw ctx.fail('not_found', notFoundMessage);
    }

    return {
      key: raw.key,
      deleted: raw.deleted ?? undefined,
      // As GBIF sends them: an unmapped usage has no nubKey, and none is inferred from key.
      ...(await speciesStatus(raw, ctx)),
      ...catalogueKey(raw),
      datasetKey: raw.datasetKey,
      nubKey: raw.nubKey,
      scientificName: raw.scientificName,
      canonicalName: raw.canonicalName,
      authorship: raw.authorship,
      vernacularName: raw.vernacularName,
      rank: raw.rank,
      taxonomicStatus: raw.taxonomicStatus,
      kingdom: raw.kingdom,
      phylum: raw.phylum,
      class: raw.class,
      order: raw.order,
      family: raw.family,
      genus: raw.genus,
      numDescendants: raw.numDescendants,
      acceptedKey: raw.acceptedKey,
      accepted: raw.accepted,
      ...(typeof raw.extinct === 'boolean' && { extinct: raw.extinct }),
    };
  },
});
