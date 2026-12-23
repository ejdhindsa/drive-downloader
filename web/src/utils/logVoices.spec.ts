import { describe, expect, it } from 'vitest';
import { LOG_VOICES, voiceLogLine } from './logVoices';

describe('voiceLogLine', () => {
  it('keeps the time and the facts in every voice', () => {
    for (const { id } of LOG_VOICES) {
      const error = voiceLogLine('[10:00:00] ERROR: HTTP 404 for a.zip', id);
      expect(error).toMatch(/^\[10:00:00\] /);
      expect(error).toContain('HTTP 404 for a.zip');
      expect(voiceLogLine('[10:00:00] Retry 2 of 5 in 30s', id)).toMatch(/2.*30/);
      expect(voiceLogLine('[10:00:00] Completed -> gdrive:Media/Movies', id)).toContain(
        'gdrive:Media/Movies',
      );
    }
  });

  it('leaves lines it does not know alone', () => {
    const line = '[10:00:00] [rclone] something odd';
    expect(voiceLogLine(line, 'forge')).toBe(line);
  });
});
