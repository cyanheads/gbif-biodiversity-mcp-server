/** @fileoverview tests/tools/country-filters.test.ts — bounded country-name resolution. */
import { expect, it } from 'vitest';
import { normalizeCountryFilters } from '@/mcp-server/tools/country-filters.js';

function measure(country: string, batch: number) {
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 4; i++) {
    const start = process.threadCpuUsage();
    for (let j = 0; j < batch; j++) normalizeCountryFilters({ country }, Error);
    const cpu = process.threadCpuUsage(start);
    least = Math.min(least, (cpu.user + cpu.system) / batch);
  }
  return least;
}

it('resolves country names with linear thread CPU', () => {
  for (const separator of ['\u0315\u0300', ' \r\n ', '._-’', ' ']) {
    const name = (n: number) => `United${separator.repeat(n / separator.length)}\nStates`;
    let baseline = 0;
    for (let size = 5000; size <= 320000; size *= 2) {
      const country = name(size);
      expect(normalizeCountryFilters({ country }, Error).country).toBe('US');
      baseline = Math.max(baseline, measure(name(5000), 4));
      const cpu = measure(country, 1);
      expect(cpu).toBeLessThan(80_000);
      expect(cpu / baseline).toBeLessThan((4 * size) / 5000);
    }
  }
}, 0);
