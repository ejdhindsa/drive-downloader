import type { ResolvedTarget } from '../types';
import { sanitizeFilename, sanitizeHeaders, validatePublicUrl } from '../utils/security';
import { directResolver } from './direct';
import { BUILTIN_HOSTER_RESOLVERS } from './hosters';
import { ytDlpPageResolver } from './hosters/ytdlp';
import { categorizeFilename, scanWebpage } from './page-scanner';
import type { ResolverContext, ResolverOutput, UrlResolver } from './types';

export interface ResolveUrlResult {
  resolverId: string;
  resolverLabel: string;
  items: ResolvedTarget[];
  warnings: string[];
}

export interface InspectBatchResult {
  items: ResolvedTarget[];
  warnings: string[];
}

export type PageVideoFinder = (page: URL, ctx: ResolverContext) => Promise<ResolverOutput>;

const INSPECT_CONCURRENCY = 4;
const PAGE_TYPES = new Set(['text/html', 'application/xhtml+xml']);

function cleanFilename(raw: string | undefined): string | undefined {
  try {
    return sanitizeFilename(raw);
  } catch {
    return undefined;
  }
}

export class ResolverRegistry {
  private readonly resolvers: UrlResolver[];

  constructor(
    resolvers: UrlResolver[] = [],
    private readonly findPageVideos?: PageVideoFinder,
  ) {
    this.resolvers = resolvers;
  }

  listResolvers(): Array<{ id: string; label: string }> {
    return [...this.resolvers, directResolver].map((r) => ({ id: r.id, label: r.label }));
  }

  private pickResolver(url: URL): UrlResolver {
    for (const resolver of this.resolvers) {
      if (resolver.canHandle(url)) {
        return resolver;
      }
    }
    return directResolver;
  }

  isHosterUrl(rawUrl: string): boolean {
    try {
      return this.pickResolver(new URL(rawUrl)) !== directResolver;
    } catch {
      return false;
    }
  }

  async resolveUrl(rawUrl: string, ctx: ResolverContext): Promise<ResolveUrlResult> {
    const parsed = await validatePublicUrl(rawUrl, ctx.lookupFn);
    const resolver = this.pickResolver(parsed);
    ctx.onLog?.(`Resolving via ${resolver.label}...`);

    const output = await resolver.resolve(parsed, ctx);
    const warnings = [...(output.warnings ?? [])];
    const safeItems: ResolvedTarget[] = [];

    for (const item of output.items) {
      // Re-validate every resolved target URL to block SSRF from hoster redirects/APIs.
      const validatedTarget = await validatePublicUrl(item.downloadUrl, ctx.lookupFn);
      const safeHeaders = item.headers ? sanitizeHeaders(item.headers) : undefined;
      const safeFilename = cleanFilename(item.filename);

      safeItems.push({
        ...item,
        downloadUrl: validatedTarget.toString(),
        filename: safeFilename,
        headers: safeHeaders && safeHeaders.length > 0 ? safeHeaders : undefined,
        sourceUrl: item.sourceUrl ?? parsed.toString(),
        hoster: item.hoster || resolver.label,
        category:
          item.category ??
          categorizeFilename(safeFilename || validatedTarget.pathname, item.mimeType),
      });
    }

    const isPage = resolver === directResolver && PAGE_TYPES.has(safeItems[0]?.mimeType ?? '');
    if (isPage) {
      const [videos, links] = await Promise.all([
        this.findVideos(parsed, ctx),
        ctx.inspectOnly ? this.scanPage(parsed, ctx) : { items: [], warnings: [] },
      ]);
      const items = [...videos, ...links.items];
      if (items.length > 0) {
        return {
          resolverId: videos.length > 0 ? 'page-video' : 'page-scanner',
          resolverLabel: videos.length > 0 ? 'Page video' : 'Webpage Scan',
          items,
          warnings: [...warnings, ...links.warnings],
        };
      }
      warnings.push(...links.warnings);
    }

    if (safeItems.length === 0) {
      throw new Error(`${resolver.label} resolver returned no downloadable targets`);
    }

    return {
      resolverId: resolver.id,
      resolverLabel: resolver.label,
      items: safeItems,
      warnings,
    };
  }

  /** yt-dlp knows well over a thousand sites, so ask it before treating a page as a file. */
  private async findVideos(page: URL, ctx: ResolverContext): Promise<ResolvedTarget[]> {
    if (!this.findPageVideos) return [];
    ctx.onLog?.('Looking for a video on this page...');
    try {
      const { items } = await this.findPageVideos(page, ctx);
      return items;
    } catch (err) {
      const message = (err as Error).message;
      if (ctx.inspectOnly || ctx.signal.aborted || /unsupported url/i.test(message)) return [];
      throw err;
    }
  }

  private async scanPage(
    page: URL,
    ctx: ResolverContext,
  ): Promise<{ items: ResolvedTarget[]; warnings: string[] }> {
    ctx.onLog?.('Scanning HTML page for downloadable links...');
    const scanned = await scanWebpage(page, ctx, this.resolvers);
    const warnings = [...scanned.warnings];
    const hostCache = new Map<string, Promise<boolean>>();
    const isAllowed = (targetUrl: string): Promise<boolean> => {
      const host = new URL(targetUrl).hostname.toLowerCase();
      const known = hostCache.get(host);
      if (known) return known;
      const check = validatePublicUrl(targetUrl, ctx.lookupFn)
        .then(() => true)
        .catch(() => false);
      hostCache.set(host, check);
      return check;
    };

    const items: ResolvedTarget[] = [];
    for (const item of scanned.items) {
      if (!(await isAllowed(item.downloadUrl))) {
        warnings.push(`Blocked unsafe scanned link: ${item.downloadUrl}`);
        continue;
      }
      const filename = cleanFilename(item.filename);
      items.push({
        ...item,
        filename,
        sourceUrl: item.sourceUrl ?? page.toString(),
        category: item.category ?? categorizeFilename(filename || item.downloadUrl),
      });
    }
    if (items.length === 0) {
      warnings.push(
        scanned.items.length > 0
          ? 'No safe downloadable file or hoster links found on HTML page'
          : 'No downloadable file or hoster links found on HTML page',
      );
    }
    return { items, warnings };
  }

  async inspectUrls(rawUrls: string[], ctx: ResolverContext): Promise<InspectBatchResult> {
    const cleaned = rawUrls.map((u) => u.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      throw new Error('At least one URL is required');
    }
    if (cleaned.length > 50) {
      throw new Error('Cannot inspect more than 50 URLs at once');
    }

    const slots: Array<{ items: ResolvedTarget[]; warnings: string[] }> = new Array(cleaned.length);
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const idx = cursor;
        cursor += 1;
        if (idx >= cleaned.length) return;
        const targetUrl = cleaned[idx];
        try {
          const res = await this.resolveUrl(targetUrl, { ...ctx, inspectOnly: true });
          slots[idx] = { items: res.items, warnings: res.warnings };
        } catch (err) {
          slots[idx] = {
            items: [],
            warnings: [`${targetUrl}: ${(err as Error).message}`],
          };
        }
      }
    };

    const workerCount = Math.min(INSPECT_CONCURRENCY, cleaned.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const items: ResolvedTarget[] = [];
    const warnings: string[] = [];
    for (const slot of slots) {
      if (!slot) continue;
      items.push(...slot.items);
      warnings.push(...slot.warnings);
    }

    return { items, warnings };
  }
}

export function createResolverRegistry(
  customResolvers: UrlResolver[] = [],
  includeBuiltins = true,
): ResolverRegistry {
  const combined = includeBuiltins
    ? [...customResolvers, ...BUILTIN_HOSTER_RESOLVERS]
    : [...customResolvers];
  return new ResolverRegistry(combined, includeBuiltins ? ytDlpPageResolver : undefined);
}
