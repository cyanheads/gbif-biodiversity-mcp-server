/**
 * @fileoverview Controlled occurrence dimensions and day ranges.
 * @module mcp-server/tools/occurrence-dimensions
 */

/** GBIF Continent enumeration. */
export const CONTINENTS = [
  'AFRICA',
  'ANTARCTICA',
  'ASIA',
  'EUROPE',
  'NORTH_AMERICA',
  'OCEANIA',
  'SOUTH_AMERICA',
] as const;

/** GBIF /v1/vocabularies/LifeStage/concepts, including narrower concepts. */
export const LIFE_STAGES = [
  'Adult',
  'Juvenile',
  'Unknown',
  'Subadult',
  'Fledgling',
  'Nestling',
  'Larva',
  'Seedling',
  'Hatchling',
  'Immature',
  'Tadpole',
  'Pupa',
  'Nymph',
  'Neonate',
  'Nauplius',
  'Medusa',
  'Fruiting',
  'Flowering',
  'Fetus',
  'Embryo',
  'Egg',
  'Cyst',
  'Imago',
  'Polyp',
  'Caterpillar',
  'Veliger',
  'Cyprid',
  'Megalopa',
  'Zoea',
  'Furcilia',
  'Calyptopsis',
  'Metanauplius',
  'Deutonymph',
  'Eft',
  'Zygote',
  'Gametophyte',
  'Mature',
  'Vegetative',
  'Chick',
] as const;

/** GBIF /v1/vocabularies/Sex/concepts. */
export const SEXES = ['Indeterminate', 'Mixed', 'Male', 'Other', 'Female'] as const;

/** GBIF accepts both regional names with and without a separator. Preserve unknown input for diagnostics. */
export function continentCode(value: string): string {
  return value.trim().replace(/^(north|south)[ ._-]*america$/i, '$1_AMERICA') || value;
}

/** GBIF silently returns zero for out-of-range day numbers. Only one end may be open. */
export function validStartDay(value: string | number): boolean {
  const parts = String(value).split(',', 3);
  if (parts.length > 2) return false;
  const [first, last] = parts;
  const day = (part: string | undefined) =>
    part && /^\d+$/.test(part.trim()) ? Number(part) : Number.NaN;
  if (first === '*' && last === '*') return false;
  const start = first === '*' && last !== undefined ? 1 : day(first);
  const end = last === undefined ? start : last === '*' ? 366 : day(last);
  return start >= 1 && start <= end && end <= 366;
}
