import crypto from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Checksum, ChecksumAlgorithm } from '../types';

const HEX_LENGTHS: Record<ChecksumAlgorithm, number> = {
  md5: 32,
  sha1: 40,
  sha256: 64,
  sha512: 128,
};

/** Accepts `sha256:<hex>`, `SHA-256 <hex>` or a bare hash, whose length gives the algorithm. */
export function parseChecksum(raw: string | undefined): Checksum | undefined {
  const text = raw?.trim().toLowerCase();
  if (!text) return undefined;
  const match = /^(?:(md5|sha-?1|sha-?256|sha-?512)\s*[:= ]\s*)?([0-9a-f]+)$/.exec(text);
  const value = match?.[2] ?? '';
  const byLength = (Object.keys(HEX_LENGTHS) as ChecksumAlgorithm[]).find(
    (name) => HEX_LENGTHS[name] === value.length,
  );
  const named = match?.[1]?.replace('-', '') as ChecksumAlgorithm | undefined;
  if (!byLength || (named && named !== byLength)) {
    throw new Error('Checksum must be an MD5, SHA-1, SHA-256 or SHA-512 hash');
  }
  return { algorithm: byLength, value };
}

/** For hashes reported by a hoster, where a malformed value just means "no checksum". */
export function toChecksum(algorithm: ChecksumAlgorithm, raw: unknown): Checksum | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.toLowerCase();
  const valid = value.length === HEX_LENGTHS[algorithm] && /^[0-9a-f]+$/.test(value);
  return valid ? { algorithm, value } : undefined;
}

export async function verifyChecksum(
  filePath: string,
  expected: Checksum,
  signal: AbortSignal,
): Promise<void> {
  const hash = crypto.createHash(expected.algorithm);
  await pipeline(fs.createReadStream(filePath), hash, { signal }).catch((err) => {
    throw signal.aborted ? new Error('Cancelled') : err;
  });
  const actual = hash.digest('hex');
  if (actual !== expected.value) {
    throw new Error(
      `Checksum mismatch: expected ${expected.algorithm} ${expected.value}, got ${actual}`,
    );
  }
}
