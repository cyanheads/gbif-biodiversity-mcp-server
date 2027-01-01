/**
 * @fileoverview Taxonomy and media shared by occurrence search and detail.
 * @module mcp-server/tools/occurrence-projections
 */

import { z } from '@cyanheads/mcp-ts-core';
import { COL_XR_CHECKLIST_KEY, type RawOccurrenceRecord } from '@/services/gbif/types.js';
import { escapeMarkdownText, linkOrEscapedText } from './utils.js';

/** GBIF can supply a canonical name from a different identification than the Backbone match. */
export function formatOccurrenceNames(record: {
  scientificName?: string | undefined;
  canonicalName?: string | undefined;
  verbatimScientificName?: string | undefined;
}): string {
  const heading = record.scientificName ?? record.verbatimScientificName ?? 'Unknown taxon';
  const lines = [`## ${escapeMarkdownText(heading)}`];
  if (record.canonicalName !== undefined)
    lines.push(`**Canonical name:** ${escapeMarkdownText(record.canonicalName)}`);
  if (record.verbatimScientificName !== undefined)
    lines.push(
      `**Verbatim scientific name:** ${escapeMarkdownText(record.verbatimScientificName)}`,
    );
  return lines.join('\n');
}

/** Catalogue of Life keys are strings, including digit-only keys. */
export const checklistTaxonSchema = z.object({
  checklistKey: z
    .literal(COL_XR_CHECKLIST_KEY)
    .describe('Catalogue of Life eXtended Release UUID.'),
  taxonKey: z
    .string()
    .optional()
    .describe('Key of the name on this record, which may be a synonym.'),
  scientificName: z
    .string()
    .optional()
    .describe('Scientific name on the record, including authorship where supplied.'),
  rank: z.string().optional().describe('Rank of that name in the Catalogue of Life.'),
  taxonomicStatus: z
    .string()
    .optional()
    .describe('Status in the Catalogue of Life, such as ACCEPTED or SYNONYM.'),
  acceptedTaxonKey: z
    .string()
    .optional()
    .describe(
      'Accepted key for checklistTaxonKey under the same checklistKey. May equal taxonKey.',
    ),
  acceptedScientificName: z
    .string()
    .optional()
    .describe('Accepted scientific name, including authorship where supplied.'),
});

type ChecklistTaxon = z.infer<typeof checklistTaxonSchema>;

/** Ancestors alone do not establish a match for this record. */
export function checklistTaxon(record: RawOccurrenceRecord): ChecklistTaxon | undefined {
  const entry = record.classifications?.[COL_XR_CHECKLIST_KEY];
  if (!entry) return;
  const { usage, acceptedUsage, taxonomicStatus } = entry;
  const fields = {
    taxonKey: usage?.key ?? undefined,
    scientificName: usage?.name ?? undefined,
    rank: usage?.rank ?? undefined,
    taxonomicStatus: taxonomicStatus ?? undefined,
    acceptedTaxonKey: acceptedUsage?.key ?? undefined,
    acceptedScientificName: acceptedUsage?.name ?? undefined,
  };
  if (Object.values(fields).every((field) => field === undefined)) return;
  return { checklistKey: COL_XR_CHECKLIST_KEY, ...fields };
}

/** Keep each label with its value even when the corresponding name or key is absent. */
export function formatChecklistTaxon(taxon: ChecklistTaxon): string {
  const parts = [`**Catalogue of Life** (${taxon.checklistKey})`];
  if (taxon.taxonKey != null) parts.push(`key: ${escapeMarkdownText(taxon.taxonKey)}`);
  if (taxon.scientificName != null) parts.push(`name: ${escapeMarkdownText(taxon.scientificName)}`);
  if (taxon.rank != null) parts.push(`rank: ${escapeMarkdownText(taxon.rank)}`);
  if (taxon.taxonomicStatus != null)
    parts.push(`status: ${escapeMarkdownText(taxon.taxonomicStatus)}`);
  if (taxon.acceptedTaxonKey != null)
    parts.push(`accepted key: ${escapeMarkdownText(taxon.acceptedTaxonKey)}`);
  if (taxon.acceptedScientificName != null)
    parts.push(`accepted name: ${escapeMarkdownText(taxon.acceptedScientificName)}`);
  return parts.join(' · ');
}

/** Some publishers supply only the reference, others also link the file. */
export const mediaReferenceSchema = z
  .string()
  .optional()
  .describe('Publisher reference for this media item, often a photo page. May be the only link.');

/** Distinguish the media reference from both the direct file and the record reference. */
export function mediaLinks(item: {
  identifier?: string | undefined;
  references?: string | undefined;
}): string {
  const file = item.identifier ? `: ${linkOrEscapedText(item.identifier)}` : '';
  const reference =
    item.references != null ? ` · Reference: ${linkOrEscapedText(item.references)}` : '';
  return `${file}${reference}`;
}
