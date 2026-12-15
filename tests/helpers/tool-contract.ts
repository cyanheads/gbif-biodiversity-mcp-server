/** @fileoverview tests/helpers/tool-contract.ts — inspect the SDK's unknown wire payload in contract tests. */
import { z } from '@cyanheads/mcp-ts-core';
import { runToolContract as run } from '@cyanheads/mcp-ts-core/testing';

const envelope = z
  .looseObject({
    error: z
      .looseObject({ code: z.number(), message: z.string(), data: z.unknown().optional() })
      .optional(),
  })
  .optional();

/** Let the tool validate even deliberately malformed inputs. Preserve the original wire values. */
export async function runToolContract(...args: Parameters<typeof run>) {
  const result = await run(...args);
  const structuredContent = result.structuredContent;
  if (!isEnvelope(structuredContent))
    throw new Error('Expected a GBIF result object or an error envelope');
  return { ...result, structuredContent };
}

function isEnvelope(value: unknown): value is z.infer<typeof envelope> {
  return envelope.safeParse(value).success;
}

/** Fail on a missing or non-text first block, even for a negative text assertion. */
export function firstText([block]: Awaited<ReturnType<typeof run>>['content']): string {
  if (block?.type !== 'text') throw new Error('Expected a text block first');
  return block.text;
}

/** Require a fixture element or schema before making assertions about its fields. */
export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing expected test value');
  return value;
}
