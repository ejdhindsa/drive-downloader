import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertRealFile, findRiskyFiles } from './file-checks';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-checks-'));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

async function put(name: string, body: string | Buffer): Promise<string> {
  const file = path.join(dir, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
  return file;
}

describe('assertRealFile', () => {
  it.each([
    ['film.mkv', '<html><body>Not found</body></html>', /web page/],
    ['film.mkv', '\uFEFF<!-- x -->\n<!DOCTYPE html>', /web page/],
    ['film', '<!doctype html><title>Log in</title>', /web page/],
    ['pack.zip', '{"error":"expired"}', /error message/],
    ['film.mkv', '', /empty file/],
  ])('refuses %s holding %j', async (name, body, message) => {
    await expect(assertRealFile(await put(name, body))).rejects.toThrow(message);
  });

  it.each([
    ['saved.html', '<html></html>'],
    ['data.json', '{"a":1}'],
    ['film.mkv', '\x1aE\xdf\xa3 data'],
    ['notes.txt', 'About <html> tags'],
  ])('accepts %s', async (name, body) => {
    await expect(assertRealFile(await put(name, body))).resolves.toBeUndefined();
  });
});

describe('findRiskyFiles', () => {
  it('finds a program next to a film, but not in a software download', async () => {
    await put('Film/film.mkv', Buffer.alloc(5000));
    await put('Film/codec.exe', 'x');
    expect(await findRiskyFiles(dir)).toEqual(['Film/codec.exe']);

    await fs.rm(path.join(dir, 'Film'), { recursive: true });
    await put('App/setup.exe', Buffer.alloc(5000));
    await put('App/intro.mp4', Buffer.alloc(100));
    expect(await findRiskyFiles(dir)).toEqual([]);
  });

  it('finds a program that claims to be a film', async () => {
    await put('Dune.2021.1080p.exe', Buffer.alloc(100));
    expect(await findRiskyFiles(dir)).toEqual(['Dune.2021.1080p.exe']);
    expect(await findRiskyFiles(dir, { names: ['setup.exe'] })).toEqual(['Dune.2021.1080p.exe']);
  });
});
