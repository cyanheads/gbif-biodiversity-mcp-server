/** @fileoverview Shared GBIF dataset projection for detail tools and resources. */
import type { Context } from '@cyanheads/mcp-ts-core';
import { getGbifService } from '@/services/gbif/gbif-service.js';
import { optionalText, type RawDatasetRecord } from '@/services/gbif/types.js';
import {
  compactGeographicCoverages,
  projectTemporalCoverages,
  resolveDatasetRecordCount,
  stripHtml,
} from './utils.js';

async function resolvePublisher(raw: RawDatasetRecord, ctx: Context) {
  const publishingOrganizationKey = optionalText(raw.publishingOrganizationKey);
  const publishingCountry = optionalText(raw.publishingCountry);
  const publishingOrganizationTitle = optionalText(raw.publishingOrganizationTitle);
  const fields = { publishingOrganizationKey, publishingCountry, publishingOrganizationTitle };
  if (!publishingOrganizationKey || (publishingCountry && publishingOrganizationTitle))
    return fields;

  const publisher = await getGbifService().getDatasetPublisher(publishingOrganizationKey, ctx);
  const country = publishingCountry ?? optionalText(publisher?.country);
  const title = publishingOrganizationTitle ?? optionalText(publisher?.title);
  const unavailable =
    !publisher || (!country && publisher.country != null) || (!title && publisher.title != null);
  return {
    publishingOrganizationKey,
    publishingCountry: country,
    publishingOrganizationTitle: title,
    ...(unavailable && {
      publisherNotice:
        'The supplementary publisher lookup is unavailable for one or more fields. To check them, retry this dataset lookup.',
    }),
  };
}

/** Supplement the record in parallel. Contact limits and optional methods belong to the caller. */
export async function datasetDetail(raw: RawDatasetRecord, ctx: Context) {
  const [count, publisher] = await Promise.all([
    resolveDatasetRecordCount(raw, ctx),
    resolvePublisher(raw, ctx),
  ]);
  ctx.signal.throwIfAborted();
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
    homepage: optionalText(raw.homepage),
    citationText: raw.citation?.text,
    ...publisher,
    ...count,
    numConstituents: raw.numConstituents,
    ...projectTemporalCoverages(raw.temporalCoverages),
    geographicCoverages: compactGeographicCoverages(raw.geographicCoverages),
  };
}
