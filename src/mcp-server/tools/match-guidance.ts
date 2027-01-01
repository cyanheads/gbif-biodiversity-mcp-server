/**
 * @fileoverview Recovery for ambiguous and higher-rank GBIF matches.
 * @module mcp-server/tools/match-guidance
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { type ChecklistKey, COL_XR_CHECKLIST_KEY } from '@/services/gbif/types.js';
import {
  fromBackboneMatch,
  fromChecklistMatch,
  higherRankNote,
  isAmbiguousMatchNote,
  type MatchedTaxon,
} from './utils.js';

/** Keep occurrence advice distinct from the strict name retry. */
export function higherRankGuidance(name: string, taxon: MatchedTaxon, bulk: boolean) {
  const strict = bulk ? 'each name itself or answers NONE' : 'the name itself or answers no_match';
  return `${higherRankNote(name, taxon)} If a narrower taxon was meant, check the spelling. With strict: true GBIF matches ${strict}, never a taxon above it. To find records by the publisher’s whole name, try verbatimScientificName on the occurrence tools without the higher taxon key.`;
}

type MatchQuery = { name: string; strict: boolean; kingdom?: string; rank?: string };

// Verify the optional verbose response separately so malformed diagnostics cannot replace a tie.
const candidate = z.object({
  usageKey: z.number().nullish(),
  acceptedUsageKey: z.number().nullish(),
  usage: z.object({ key: z.string().nullish() }).nullish(),
  acceptedUsage: z.object({ key: z.string().nullish() }).nullish(),
  classification: z
    .array(z.object({ name: z.string().nullish(), rank: z.string().nullish() }))
    .nullish(),
  additionalStatus: z.array(z.object({ sourceId: z.string().nullish() })).nullish(),
});
const verboseAnswer = z.object({
  alternatives: z.array(candidate).nullish(),
  diagnostics: z.object({ alternatives: z.array(candidate).nullish() }).nullish(),
});

/** A verbose result is evidence for disambiguation only. Never promote a candidate to a match. */
export async function tieGuidance(
  note: string | undefined,
  query: MatchQuery,
  checklistKey: ChecklistKey | undefined,
  bulk: boolean,
  ctx: Context,
): Promise<string> {
  if (!isAmbiguousMatchNote(note)) return '';
  const advice = [];
  if (!query.kingdom) {
    advice.push(
      bulk
        ? 'Resubmit this name as an entry with kingdom set for a tie across kingdoms.'
        : 'Retry with kingdom set for a tie across kingdoms.',
    );
  }
  advice.push(
    'For a tie across ranks, use gbif_match_species with rank and the same checklist. To inspect an exact candidate directly, including an unsupported rank, use gbif_get_species with its key.',
  );
  const gbif = getGbifService();
  try {
    const verify = <T>(raw: T) => {
      verboseAnswer.parse(raw);
      return raw;
    };
    const alternatives =
      checklistKey === COL_XR_CHECKLIST_KEY
        ? verify(
            await gbif.matchChecklistSpecies({ ...query, checklistKey }, ctx, true),
          ).diagnostics?.alternatives?.map(fromChecklistMatch)
        : verify(await gbif.matchSpecies(query, ctx, true)).alternatives?.map(fromBackboneMatch);
    ctx.signal.throwIfAborted();
    for (const answer of alternatives ?? []) {
      if (answer.kind !== 'match' || answer.taxon.matchType !== 'EXACT') continue;
      const { scientificName, canonicalName, rank, classification, status, key } = answer.taxon;
      const identity = [
        scientificName ?? canonicalName,
        rank,
        classification.kingdom,
        status,
        `${key.field} ${key.matched ?? key.value}`,
        key.matched !== undefined && `accepted ${key.field} ${key.value}`,
      ].filter(Boolean);
      advice.push(`EXACT — ${identity.join(', ')}.`);
    }
  } catch (error) {
    ctx.signal.throwIfAborted();
    if (!(error instanceof McpError || error instanceof SyntaxError || error instanceof z.ZodError))
      throw error;
    advice.push('GBIF alternatives could not be checked.');
  }
  return ` ${advice.join(' ')}`;
}
