import { describe, expect, it } from 'vitest';
import { directResolver, parseContentDispositionFilename, parseContentSize } from './direct';
import { type PageVideoFinder, ResolverRegistry, createResolverRegistry } from './registry';
import type { UrlResolver } from './types';

const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34' }];

describe('directResolver & header parsing', () => {
  it('parses RFC 5987 filename* and quoted filename from Content-Disposition', () => {
    expect(
      parseContentDispositionFilename(
        `attachment; filename="fallback.mkv"; filename*=UTF-8''Movie%20%282024%29.mkv`,
      ),
    ).toBe('Movie (2024).mkv');
    expect(parseContentDispositionFilename(`attachment; filename="Show.S01E01.mkv"`)).toBe(
      'Show.S01E01.mkv',
    );
    expect(parseContentDispositionFilename(`attachment; filename=../../evil.txt`)).toBe('evil.txt');
    expect(parseContentDispositionFilename(null)).toBeUndefined();
  });

  it('extracts total size from Content-Range or Content-Length', () => {
    const rangeHeaders = new Headers({
      'content-length': '1',
      'content-range': 'bytes 0-0/4294967296',
    });
    expect(parseContentSize(rangeHeaders)).toBe(4294967296);

    const lenHeaders = new Headers({ 'content-length': '1048576' });
    expect(parseContentSize(lenHeaders)).toBe(1048576);
  });

  it('falls back from 405 HEAD to Range GET and collects metadata', async () => {
    const methods: string[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      methods.push(init?.method ?? 'GET');
      if (init?.method === 'HEAD') {
        return new Response(null, { status: 405 });
      }
      return new Response('x', {
        status: 206,
        headers: {
          'content-disposition': `attachment; filename="Archive.7z"`,
          'content-range': 'bytes 0-0/52428800',
          'content-type': 'application/x-7z-compressed; charset=binary',
        },
      });
    };

    const result = await directResolver.resolve(new URL('https://cdn.example.com/dl/123'), {
      headers: [],
      signal: new AbortController().signal,
      inspectOnly: true,
      fetchFn: mockFetch,
      lookupFn: PUBLIC_LOOKUP,
    });

    expect(methods).toEqual(['HEAD', 'GET']);
    expect(result.items).toEqual([
      {
        downloadUrl: 'https://cdn.example.com/dl/123',
        filename: 'Archive.7z',
        sizeBytes: 52428800,
        mimeType: 'application/x-7z-compressed',
        sourceUrl: 'https://cdn.example.com/dl/123',
        hoster: 'Direct',
        note: undefined,
      },
    ]);
  });
});

describe('ResolverRegistry', () => {
  it('dispatches to matching hoster resolver and falls back to Direct', async () => {
    const customResolver: UrlResolver = {
      id: 'fakehost',
      label: 'FakeHost',
      canHandle: (url) => url.hostname === 'fakehost.example',
      resolve: async (url) => ({
        items: [
          {
            downloadUrl: `https://cdn.fakehost.example/raw${url.pathname}`,
            filename: 'Episode.01.mkv',
            sizeBytes: 1_500_000_000,
            hoster: 'FakeHost',
          },
        ],
      }),
    };

    const mockFetch: typeof fetch = async () =>
      new Response(null, {
        status: 200,
        headers: { 'content-length': '2048', 'content-type': 'video/x-matroska' },
      });

    const registry = createResolverRegistry([customResolver]);
    const batch = await registry.inspectUrls(
      ['https://fakehost.example/file/abc', 'https://files.example.com/clip.mkv'],
      {
        headers: [],
        signal: new AbortController().signal,
        fetchFn: mockFetch,
        lookupFn: PUBLIC_LOOKUP,
      },
    );

    expect(batch.warnings).toEqual([]);
    expect(batch.items).toHaveLength(2);
    expect(batch.items[0].hoster).toBe('FakeHost');
    expect(batch.items[0].downloadUrl).toBe('https://cdn.fakehost.example/raw/file/abc');
    expect(batch.items[1].hoster).toBe('Direct');
    expect(batch.items[1].filename).toBe('clip.mkv');
  });

  it('blocks SSRF when a resolver attempts to return a private IP downloadUrl', async () => {
    const maliciousResolver: UrlResolver = {
      id: 'evil',
      label: 'Evil',
      canHandle: (url) => url.hostname === 'evil.example',
      resolve: async () => ({
        items: [
          {
            downloadUrl: 'http://127.0.0.1:8080/internal-secret',
            hoster: 'Evil',
          },
        ],
      }),
    };

    const registry = createResolverRegistry([maliciousResolver]);
    await expect(
      registry.resolveUrl('https://evil.example/a', {
        headers: [],
        signal: new AbortController().signal,
        lookupFn: PUBLIC_LOOKUP,
      }),
    ).rejects.toThrow(/Blocked private or reserved IP/);
  });

  it('collects per-URL failures as warnings during batch inspect without failing valid URLs', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(null, { status: 200, headers: { 'content-length': '1024' } });

    const registry = createResolverRegistry();
    const result = await registry.inspectUrls(
      ['http://127.0.0.1/private', 'https://cdn.example.com/ok.zip'],
      {
        headers: [],
        signal: new AbortController().signal,
        fetchFn: mockFetch,
        lookupFn: PUBLIC_LOOKUP,
      },
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].filename).toBe('ok.zip');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/Blocked private or reserved IP/);
  });

  it('registers all 10 built-in hoster resolvers plus Direct fallback and enforces SSRF on resolved targets', async () => {
    const registry = createResolverRegistry();
    const ids = registry.listResolvers().map((r) => r.id);

    expect(ids).toEqual([
      'pixeldrain',
      'gdrive',
      'gofile',
      'mediafire',
      'dropbox',
      'github',
      'huggingface',
      'archiveorg',
      'buzzheavier',
      'onefichier',
      'ytdlp',
      'direct',
    ]);

    const maliciousHosterFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: 'ok',
          data: { token: 'tok' },
        }),
        { status: 200 },
      );

    let step = 0;
    const ssrfGofileFetch: typeof fetch = async () => {
      step += 1;
      if (step === 1) return maliciousHosterFetch(new Request('https://api.gofile.io/accounts'));
      return new Response(
        JSON.stringify({
          status: 'ok',
          data: {
            children: {
              f1: {
                id: 'f1',
                type: 'file',
                name: 'evil.mkv',
                link: 'http://169.254.169.254/latest/meta-data/',
              },
            },
          },
        }),
        { status: 200 },
      );
    };

    await expect(
      registry.resolveUrl('https://gofile.io/d/Evil123', {
        headers: [],
        signal: new AbortController().signal,
        fetchFn: ssrfGofileFetch,
        lookupFn: PUBLIC_LOOKUP,
      }),
    ).rejects.toThrow(/Blocked private or reserved IP/);
  });

  it('scans HTML pages during inspectUrls only and filters out DNS-rebinding links', async () => {
    const lookupFn = async (host: string) => {
      if (host === 'rebind.example') return [{ address: '10.0.0.5' }];
      return [{ address: '93.184.216.34' }];
    };

    const htmlFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      expect(url).toBe('https://mirror.example/files/');
      return new Response(
        `<html><body>
          <a href="Movie.mkv">Movie.mkv</a>
          <a href="https://rebind.example/secret.zip">secret.zip</a>
        </body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    };

    const registry = createResolverRegistry();
    const inspected = await registry.inspectUrls(['https://mirror.example/files/'], {
      headers: [],
      signal: new AbortController().signal,
      fetchFn: htmlFetch,
      lookupFn,
    });

    expect(inspected.items).toEqual([
      {
        downloadUrl: 'https://mirror.example/files/Movie.mkv',
        filename: 'Movie.mkv',
        sizeBytes: undefined,
        sourceUrl: 'https://mirror.example/files/',
        hoster: 'Direct',
        category: 'video',
      },
    ]);
    expect(inspected.warnings).toEqual([
      'Blocked unsafe scanned link: https://rebind.example/secret.zip',
    ]);

    const directResolve = await registry.resolveUrl('https://mirror.example/files/', {
      headers: [],
      signal: new AbortController().signal,
      fetchFn: htmlFetch,
      lookupFn,
    });
    expect(directResolve.resolverId).toBe('direct');
    expect(directResolve.items[0].category).toBe('other');
  });
});

describe('videos on pages no resolver knows', () => {
  const page = 'https://news.example.com/story.html';
  const fetchFn = (async () =>
    new Response('<a href="/files/report.pdf">Report</a>', {
      headers: { 'content-type': 'text/html' },
    })) as typeof fetch;
  const video = { downloadUrl: page, filename: 'Clip.mp4', hoster: 'News', engine: 'yt-dlp' as const };
  const resolve = (find: PageVideoFinder, inspectOnly = false, url = page) =>
    new ResolverRegistry([], find).resolveUrl(url, {
      headers: [],
      signal: new AbortController().signal,
      inspectOnly,
      fetchFn,
      lookupFn: PUBLIC_LOOKUP,
    });

  it('downloads the video instead of the page, and lists it before links when inspecting', async () => {
    const find = async () => ({ items: [video] });
    expect((await resolve(find)).items).toEqual([video]);
    const names = (await resolve(find, true)).items.map((item) => item.filename);
    expect(names).toEqual(['Clip.mp4', 'report.pdf']);
  });

  it('falls back to the page when yt-dlp does not know it, but passes on real reasons', async () => {
    const fail = (message: string) => async () => {
      throw new Error(message);
    };
    const plain = await resolve(fail(`Unsupported URL: ${page}`));
    expect(plain.items[0]).toMatchObject({ hoster: 'Direct', mimeType: 'text/html' });
    await expect(resolve(fail('This post is private. Login required'))).rejects.toThrow(/private/);
  });

  it('looks at pages whose address ends like a file, as wikis have', async () => {
    const wiki = 'https://wiki.example.com/File:Fox.webm';
    const find = async (asked: URL) => ({ items: [{ ...video, downloadUrl: asked.toString() }] });
    expect((await resolve(find, false, wiki)).items[0]).toMatchObject({ downloadUrl: wiki, engine: 'yt-dlp' });
  });
});
