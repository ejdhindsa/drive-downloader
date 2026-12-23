import { expect, it } from 'vitest';
import { readRemoteSection } from './health';

it('finds the settings of one rclone remote', () => {
  const conf = '[other]\ntype = s3\nclient_id = x\n\n[gdrive]\ntype = drive\ntoken = {"a":"b=c"}\n';
  expect(readRemoteSection(conf, 'gdrive')?.get('type')).toBe('drive');
  expect(readRemoteSection(conf, 'gdrive')?.has('client_id')).toBe(false);
  expect(readRemoteSection(conf, 'missing')).toBeNull();
  expect(readRemoteSection('RCLONE_ENCRYPT_V0:\nabc', 'gdrive')).toBeNull();
});
