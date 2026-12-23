import { describe, expect, it } from 'vitest';
import { GIB } from '../consts';
import { planUpload } from './upload-memory';

describe('planUpload', () => {
  const plan = (freeGb: number, files: number, maxUploads = 2) => {
    const { chunkMib, transfers } = planUpload(freeGb * GIB, { files, maxUploads });
    return [chunkMib, transfers];
  };

  it('shrinks chunks, then files at once, as memory runs out', () => {
    expect(plan(16, 10)).toEqual([64, 4]);
    expect(plan(4, 10)).toEqual([32, 4]);
    expect(plan(2, 10)).toEqual([16, 4]);
    expect(plan(4, 1)).toEqual([64, 1]);
    expect(plan(0.5, 10)).toEqual([8, 1]);
    expect(plan(0, 10)).toEqual([8, 1]);
  });
});
