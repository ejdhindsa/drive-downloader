import { describe, expect, it } from 'vitest';
import { parseChecksum, toChecksum } from './checksum';

const SHA256 = '239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5';

describe('parseChecksum', () => {
  it.each([
    [SHA256, 'sha256'],
    [`sha256:${SHA256.toUpperCase()}`, 'sha256'],
    [`SHA-256 ${SHA256}`, 'sha256'],
    ['d41d8cd98f00b204e9800998ecf8427e', 'md5'],
  ])('reads %s', (raw, algorithm) => {
    expect(parseChecksum(raw)?.algorithm).toBe(algorithm);
  });

  it('rejects unknown lengths and a name that contradicts the length', () => {
    expect(() => parseChecksum('abc123')).toThrow(/must be an MD5/);
    expect(() => parseChecksum(`md5:${SHA256}`)).toThrow(/must be an MD5/);
    expect(parseChecksum('  ')).toBeUndefined();
  });

  it('ignores malformed hashes from hosters', () => {
    expect(toChecksum('md5', 'nope')).toBeUndefined();
    expect(toChecksum('md5', undefined)).toBeUndefined();
  });
});
