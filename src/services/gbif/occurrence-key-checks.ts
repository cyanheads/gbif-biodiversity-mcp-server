/**
 * @fileoverview Confirm missing or foreign taxon keys after an empty occurrence query.
 * @module services/gbif/occurrence-key-checks
 */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { BACKBONE_CHECKLIST_KEY } from './types.js';

const usage = z.object({
  key: z.int(),
  datasetKey: z.uuid(),
  nubKey: z.int().nonnegative().nullish(),
});
const noMatch = z.object({
  usage: z.null().optional(),
  diagnostics: z.object({ matchType: z.literal('NONE') }),
});

type Finding =
  | { kind: 'missing'; key: number | string }
  | { kind: 'foreign'; key: number; datasetKey: string; nubKey: number | undefined };

/** Inspect at most ten keys in request order, sharing one budget including queue time. */
export async function checkOccurrenceKeys(
  keys: number[] | string[],
  signal: AbortSignal,
  lookup: (key: number | string, deadline: AbortSignal) => Promise<unknown>,
): Promise<Finding[]> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
  const distinct = [...new Set<number | string>(keys)].slice(0, 10);
  const checks = await Promise.all(
    distinct.map(async (key): Promise<Finding | undefined> => {
      try {
        const response = await lookup(key, deadline);
        if (typeof key === 'string') {
          if (noMatch.safeParse(response).success) return { kind: 'missing', key };
          return;
        }
        const parsed = usage.safeParse(response);
        if (
          !parsed.success ||
          parsed.data.key !== key ||
          parsed.data.datasetKey === BACKBONE_CHECKLIST_KEY
        )
          return;
        return {
          kind: 'foreign',
          key,
          datasetKey: parsed.data.datasetKey,
          nubKey: parsed.data.nubKey ?? undefined,
        };
      } catch (error) {
        signal.throwIfAborted();
        if (deadline.aborted || error instanceof SyntaxError) return;
        if (!(error instanceof McpError)) throw error;
        if (
          typeof key === 'number' &&
          error.code === JsonRpcErrorCode.NotFound &&
          error.data?.status === 404
        )
          return { kind: 'missing', key };
        return;
      }
    }),
  );
  signal.throwIfAborted();
  return checks.filter((finding) => finding !== undefined);
}
