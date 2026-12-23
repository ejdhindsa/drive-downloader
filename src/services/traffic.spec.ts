import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GIB } from '../consts';
import type { TrafficStatus } from '../types';
import { TrafficMeter } from './traffic';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-traffic-'));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe('traffic', () => {
  it('counts restarts of the counter, and skips what an earlier run counted', () => {
    const meter = new TrafficMeter(dir);
    const video = meter.follow('down');
    for (const bytes of [100, 300, 50, 80]) video(bytes);
    const resumed = meter.follow('down', true);
    for (const bytes of [1000, 1200]) resumed(bytes);
    meter.follow('up')(40);
    expect(meter.status()).toMatchObject({ downBytes: 580, upBytes: 40, countedBytes: 620, percent: null });
    meter.close();

    const next = new TrafficMeter(dir);
    expect(next.status().downBytes).toBe(580);
    next.close();
  });

  it('warns once per level and month', () => {
    const warnings: Array<number | null> = [];
    let now = new Date(2026, 0, 15);
    const open = () =>
      new TrafficMeter(dir, (status: TrafficStatus) => warnings.push(status.percent), () => now);
    const use = (gb: number) => {
      const meter = open();
      meter.add('up', gb * GIB);
      meter.close();
    };
    const setup = open();
    expect(() => setup.setLimit({ limitGb: -1 })).toThrow(/number of GB/);
    setup.setLimit({ limitGb: 100, counts: 'up' });
    setup.close();

    for (const gb of [70, 15, 1, 20, 5]) use(gb);
    expect(warnings).toEqual([85, 106]);
    now = new Date(2026, 1, 1);
    use(90);
    expect(warnings).toEqual([85, 106, 90]);
  });
});
