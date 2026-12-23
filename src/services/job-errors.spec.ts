import { describe, expect, it } from 'vitest';
import { describeJobError } from './job-errors';
import { parseAria2ErrorLine } from './queue';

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

  // Captured from aria2c 1.37 in the Alpine image.
  it.each([
    ['-> [HttpSkipResponseCommand.cc:218] errorCode=3 Resource not found', 'gone'],
    ['-> [HttpSkipResponseCommand.cc:239] errorCode=22 The response status is not successful. status=410', 'gone'],
    ['-> [HttpSkipResponseCommand.cc:239] errorCode=22 The response status is not successful. status=403', 'refused'],
    ['-> [HttpSkipResponseCommand.cc:239] errorCode=22 The response status is not successful. status=429', 'busy'],
    ['-> [HttpSkipResponseCommand.cc:215] errorCode=24 Authorization failed.', 'private'],
    ['-> [HttpSkipResponseCommand.cc:231] errorCode=29 The response status is not successful. status=503', 'network'],
    ['-> [AbstractCommand.cc:789] errorCode=19 CUID#7 - Name resolution for x.invalid failed:Domain name not found', 'network'],
    ['Exception: [AbstractCommand.cc:340] errorCode=2 Timeout.', 'network'],
  ])('understands aria2c: %s', (line, code) => {
    expect(describeJobError(parseAria2ErrorLine(line)!).code).toBe(code);
  });

  it('keeps URLs out of aria2c errors and ignores other output', () => {
    const line = 'Exception: [AbstractCommand.cc:351] errorCode=3 URI=https://x.test/f?token=secret';
    expect(parseAria2ErrorLine(line)).toBe('errorCode=3');
    expect(parseAria2ErrorLine('[#1a2b3c 45MiB/100MiB(45%) CN:16 DL:12.5MiB]')).toBeNull();
  });
});
