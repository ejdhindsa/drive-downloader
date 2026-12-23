import { readBoundedText, type SafeFetchOptions, safeFetch } from '../utils/security';
import type { MediaLookup, MediaMatch, ParsedMedia } from './media-naming';

const API_BASE = 'https://api.themoviedb.org/3';

interface SearchResult {
  id: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
}

function simplify(title: string): string {
  return title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Looks titles up on TMDB. Any failure means "no match", so naming falls back to the filename. */
export function createTmdbLookup(
  apiKey: string,
  opts: Pick<SafeFetchOptions, 'fetchFn' | 'lookupFn'> & { onError?: (message: string) => void } = {},
): MediaLookup {
  const cache = new Map<string, Promise<unknown>>();
  // v4 tokens are JWTs and go in a header; v3 keys go in the query.
  const isBearer = apiKey.startsWith('ey');

  function get<T>(endpoint: string, query: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${API_BASE}${endpoint}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const cacheKey = url.toString();
    const cached = cache.get(cacheKey);
    if (cached) return cached as Promise<T>;

    if (!isBearer) url.searchParams.set('api_key', apiKey);
    const request = (async () => {
      const { response } = await safeFetch(url.toString(), {
        headers: {
          Accept: 'application/json',
          ...(isBearer ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        timeoutMs: 8_000,
        fetchFn: opts.fetchFn,
        lookupFn: opts.lookupFn,
      });
      const text = await readBoundedText(response);
      if (!response.ok) throw new Error(`TMDB returned HTTP ${response.status}`);
      return JSON.parse(text) as T;
    })();
    request.catch(() => cache.delete(cacheKey));
    cache.set(cacheKey, request);
    return request;
  }

  async function search(media: ParsedMedia): Promise<SearchResult | null> {
    const isMovie = media.kind === 'movie';
    const { results = [] } = await get<{ results?: SearchResult[] }>(
      isMovie ? '/search/movie' : '/search/tv',
      {
        query: media.title,
        ...(media.year ? { [isMovie ? 'year' : 'first_air_date_year']: String(media.year) } : {}),
      },
    );
    const wanted = simplify(media.title);
    const exact = results.find((r) => simplify(r.title ?? r.name ?? '') === wanted);
    // A year narrows the search enough to trust the top hit; without one, only an exact title does.
    return exact ?? (media.year ? (results[0] ?? null) : null);
  }

  return async (media) => {
    try {
      const found = await search(media);
      if (!found) return null;
      const year = Number((found.release_date ?? found.first_air_date ?? '').slice(0, 4));
      const match: MediaMatch = {
        title: found.title ?? found.name ?? media.title,
        year: year || media.year,
      };
      if (media.kind === 'episode' && !media.lastEpisode) {
        const episode = await get<{ name?: string }>(
          `/tv/${found.id}/season/${media.season}/episode/${media.episode}`,
        ).catch(() => null);
        match.episodeTitle = episode?.name;
      }
      return match;
    } catch (err) {
      opts.onError?.((err as Error).message.replaceAll(apiKey, '[REDACTED]'));
      return null;
    }
  };
}
