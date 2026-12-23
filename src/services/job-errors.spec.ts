import { describe, expect, it } from 'vitest';
import { describeJobError } from './job-errors';

describe('describeJobError', () => {
  it.each([
    ['ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies', 'bot-check', false],
    ['MediaFire blocked by reCAPTCHA verification is required', 'human-check', false],
    ['Google Drive file is private or requires sign-in (anonymous download)', 'private', false],
    ['Google Drive download quota exceeded for this file', 'source-quota', false],
    ['googleapi: Error 403: storageQuotaExceeded', 'drive-full', false],
    ['Google Drive file not found or not publicly shared (HTTP 404)', 'gone', false],
    ['[ERROR] CUID#7 - errorCode=22 status=403', 'refused', false],
    ['Upload skipped 1 file(s) already existing at gdrive:Media: a.mkv', 'already-exists', false],
    ['1fichier free-tier cooldown active (wait 5 minutes)', 'busy', true],
    ['Insufficient VPS disk space (1.0 GB free; minimum 15 GB required)', 'disk-space', true],
    ['Could not resolve hostname: example.com', 'network', true],
    ['HTTP Error 503: Service Unavailable', 'network', true],
    ['spawn aria2c ENOENT', 'missing-tool', false],
    ['Required archive tool not found in PATH (tried: 7zz, 7z)', 'missing-tool', false],
    ['something nobody predicted', 'unknown', true],
  ])('%s -> %s', (message, code, retryable) => {
    expect(describeJobError(message)).toMatchObject({ code, retryable });
  });
});
