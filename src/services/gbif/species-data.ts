/**
 * @fileoverview GBIF usage lookup, conservation status and related-list responses.
 * @module services/gbif/species-data
 */
import { z } from '@cyanheads/mcp-ts-core';

/** Exact identity must come from the row, never from the request parameters. */
export const catalogueUsages = z.object({
  endOfRecords: z.boolean(),
  results: z.array(
    z.object({ key: z.int().nonnegative(), datasetKey: z.string(), taxonID: z.string() }),
  ),
});

const text = z
  .string()
  .nullish()
  .transform((value) => (value?.trim() ? value : undefined));

/** An explicit NE may be the only evidence GBIF supplies. */
export const iucnCategory = z.object({ code: text, iucnTaxonID: text });

const paging = z.object({
  offset: z.int().nonnegative(),
  limit: z.int().positive(),
  endOfRecords: z.boolean(),
});
const synonyms = paging.extend({
  results: z.array(
    z.object({
      key: z.int().optional(),
      datasetKey: text,
      taxonID: text,
      nubKey: z.int().optional(),
      scientificName: text,
      canonicalName: text,
      taxonomicStatus: text,
    }),
  ),
});
const vernacularNames = paging.extend({
  results: z.array(z.object({ vernacularName: text, language: text, country: text, source: text })),
});
const distributions = paging.extend({
  results: z.array(
    z.object({
      locality: text,
      locationId: text,
      country: text,
      establishmentMeans: text,
      status: text,
      source: text,
    }),
  ),
});

/** Path segments accepted under a single species usage. */
export const RELATED_LISTS = ['synonyms', 'vernacularNames', 'distributions'] as const;
export type RelatedList = (typeof RELATED_LISTS)[number];

/** Preserve an empty page but reject a missing page or missing completion flag. */
export function relatedSpeciesPage(related: RelatedList, body: unknown) {
  switch (related) {
    case 'synonyms':
      return { related, ...synonyms.parse(body) };
    case 'vernacularNames':
      return { related, ...vernacularNames.parse(body) };
    case 'distributions':
      return { related, ...distributions.parse(body) };
  }
}
