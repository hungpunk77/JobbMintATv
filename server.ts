import express from 'express';
import http from 'http';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { Readable, pipeline } from 'stream';
import {
  GENRES,
  getCatalog,
  getHomeFeed,
  getMediaDetail,
  getSeasonEpisodes,
  resolveMediaVideo,
  searchCatalog,
} from './server/jobbmintatvScraper';
import {
  SOROZATOK_GENRES,
  getSorozatokCatalog,
  getSorozatokDetail,
  getSorozatokHomeFeed,
  getSorozatokSeasonEpisodes,
  resolveSorozatokMediaVideo,
  searchSorozatokCatalog,
} from './server/sorozatokScraper';
import { registerCastBridgeRoutes } from './server/castBridge';
import type { ContentSource, SortOption } from './src/types';

const ALLOWED_PROXY_HOST_SUFFIXES = [
  'jobbmintatv.pro',
  'sorozatok.net',
  'streambot.click',
  'sbot.cf',
  'videa.hu',
  'indavideo.hu',
  'ok.ru',
  'okcdn.ru',
  'vk.ru',
  'vk.com',
  'vkvideo.ru',
  'vkuser.net',
  'userapi.com',
  'vidara.to',
  'vidara.so',
  'vabiou.com',
  'voe.sx',
  'filemoon.to',
];

function parseSource(raw: unknown): ContentSource {
  return raw === 'sorozatok' ? 'sorozatok' : 'jobbmintatv';
}

function isSafeSlug(slug: string): boolean {
  const clean = slug.trim();
  return (
    Boolean(clean) &&
    clean.length <= 200 &&
    !clean.includes('..') &&
    !clean.includes('/') &&
    !clean.includes('\\') &&
    !clean.includes('?') &&
    !clean.includes('#')
  );
}

function isAllowedUpstreamUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    // Block loopback, private, and link-local hosts
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    const allowed = ALLOWED_PROXY_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
    return allowed ? parsed : null;
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // CORS for Capacitor WebView, LAN PWA clients & Chromecast Default Media Receiver
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, app: 'JobbMintATv' });
  });

  registerCastBridgeRoutes(app, PORT);

  app.get('/api/genres', (req, res) => {
    const source = parseSource(req.query.source);
    res.json({ genres: source === 'sorozatok' ? SOROZATOK_GENRES : GENRES });
  });

  app.get('/api/home', async (req, res) => {
    try {
      const source = parseSource(req.query.source);
      const feed = source === 'sorozatok' ? await getSorozatokHomeFeed() : await getHomeFeed();
      res.json(feed);
    } catch (err) {
      console.error('Home feed error:', err);
      res.status(502).json({ error: 'Nem sikerült betölteni a főoldali kínálatot.' });
    }
  });

  app.get('/api/catalog', async (req, res) => {
    try {
      const source = parseSource(req.query.source);
      const typeParam = String(req.query.type || 'all');
      const type = typeParam === 'movie' || typeParam === 'series' ? typeParam : 'all';
      const genre = req.query.genre ? String(req.query.genre) : undefined;
      const sortParam = String(req.query.sort || 'friss') as SortOption;
      const page = Number.parseInt(String(req.query.page || '1'), 10) || 1;
      const data =
        source === 'sorozatok'
          ? await getSorozatokCatalog({ type, genre, sort: sortParam, page })
          : await getCatalog({ type, genre, sort: sortParam, page });
      res.json(data);
    } catch (err) {
      console.error('Catalog error:', err);
      res.status(502).json({ error: 'Nem sikerült lekérni a katalógust.' });
    }
  });

  app.get('/api/search', async (req, res) => {
    try {
      const source = parseSource(req.query.source);
      const q = String(req.query.q || '');
      const typeParam = String(req.query.type || 'all');
      const type = typeParam === 'movie' || typeParam === 'series' ? typeParam : 'all';
      const items =
        source === 'sorozatok'
          ? await searchSorozatokCatalog(q)
          : await searchCatalog(q, type);
      res.json({ items });
    } catch (err) {
      console.error('Search error:', err);
      res.status(502).json({ error: 'A keresés sikertelen volt.' });
    }
  });

  app.get('/api/detail/:slug', async (req, res) => {
    try {
      const slug = req.params.slug;
      if (!isSafeSlug(slug)) {
        res.status(400).json({ error: 'Érvénytelen azonosító.' });
        return;
      }
      const source = parseSource(req.query.source);
      const detail =
        source === 'sorozatok' ? await getSorozatokDetail(slug) : await getMediaDetail(slug);
      res.json(detail);
    } catch (err) {
      console.error('Detail error:', err);
      res.status(502).json({ error: 'Nem sikerült betölteni az adatlapot.' });
    }
  });

  app.get('/api/season/:slug/:season', async (req, res) => {
    try {
      const slug = req.params.slug;
      if (!isSafeSlug(slug)) {
        res.status(400).json({ error: 'Érvénytelen azonosító.' });
        return;
      }
      const source = parseSource(req.query.source);
      const season = Number.parseInt(req.params.season, 10) || 1;
      const episodes =
        source === 'sorozatok'
          ? await getSorozatokSeasonEpisodes(slug, season)
          : await getSeasonEpisodes(slug, season);
      res.json({ season, episodes });
    } catch (err) {
      console.error('Season error:', err);
      res.status(502).json({ error: 'Nem sikerült betölteni az évad részeit.' });
    }
  });

  app.get('/api/resolve', async (req, res) => {
    try {
      const source = parseSource(req.query.source);
      const slug = req.query.slug ? String(req.query.slug) : undefined;
      if (slug && !isSafeSlug(slug)) {
        res.status(400).json({ error: 'Érvénytelen azonosító.' });
        return;
      }
      const season = req.query.season ? Number.parseInt(String(req.query.season), 10) : undefined;
      const episode = req.query.episode ? Number.parseInt(String(req.query.episode), 10) : undefined;
      const episodeUrl = req.query.episodeUrl ? String(req.query.episodeUrl) : undefined;
      const embedUrl = req.query.embedUrl ? String(req.query.embedUrl) : undefined;

      if (episodeUrl) {
        const parsedEp = isAllowedUpstreamUrl(episodeUrl);
        if (!parsedEp || (!parsedEp.hostname.endsWith('sorozatok.net') && !parsedEp.hostname.endsWith('jobbmintatv.pro'))) {
          res.status(400).json({ error: 'Érvénytelen epizódcím.' });
          return;
        }
      }

      if (embedUrl && !isAllowedUpstreamUrl(embedUrl)) {
        res.status(400).json({ error: 'Érvénytelen beágyazási cím.' });
        return;
      }

      const resolved =
        source === 'sorozatok'
          ? await resolveSorozatokMediaVideo({ slug, season, episode, episodeUrl, embedUrl })
          : await resolveMediaVideo({ slug, season, episode, embedUrl });
      res.json(resolved);
    } catch (err) {
      console.error('Resolve video error:', err);
      res.status(502).json({ error: 'Nem sikerült feloldani a videóforrást.' });
    }
  });

  interface CachedImageEntry {
    buffer: Buffer;
    contentType: string;
    expiresAt: number;
  }

  const IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;
  const IMAGE_CACHE_MAX_ENTRIES = 160;
  const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
  const imageCache = new Map<string, CachedImageEntry>();
  const inflightImageFetches = new Map<string, Promise<CachedImageEntry | null>>();

  async function fetchImageBuffered(targetUrl: string, hostname: string): Promise<CachedImageEntry | null> {
    const referer =
      hostname === 'sorozatok.net' || hostname.endsWith('.sorozatok.net')
        ? 'https://sorozatok.net/'
        : 'https://jobbmintatv.pro/';
    const upstream = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36',
        Referer: referer,
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel().catch(() => {});
      return null;
    }
    const lenHeader = Number.parseInt(upstream.headers.get('content-length') || '0', 10);
    if (Number.isFinite(lenHeader) && lenHeader > IMAGE_MAX_BYTES) {
      await upstream.body.cancel().catch(() => {});
      return null;
    }
    const arrayBuf = await upstream.arrayBuffer();
    if (arrayBuf.byteLength > IMAGE_MAX_BYTES) {
      return null;
    }
    const entry: CachedImageEntry = {
      buffer: Buffer.from(arrayBuf),
      contentType: upstream.headers.get('content-type') || 'image/jpeg',
      expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
    };
    if (imageCache.size >= IMAGE_CACHE_MAX_ENTRIES) {
      const oldestKey = imageCache.keys().next().value;
      if (oldestKey) imageCache.delete(oldestKey);
    }
    imageCache.set(targetUrl, entry);
    return entry;
  }

  app.get('/api/image-proxy', async (req, res) => {
    const rawUrl = String(req.query.url || '');
    const parsed = isAllowedUpstreamUrl(rawUrl);
    if (!parsed) {
      res.status(400).end();
      return;
    }

    const targetUrl = parsed.toString();
    const cached = imageCache.get(targetUrl);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(cached.buffer);
      return;
    }
    if (cached) {
      imageCache.delete(targetUrl);
    }

    try {
      let pending = inflightImageFetches.get(targetUrl);
      if (!pending) {
        pending = fetchImageBuffered(targetUrl, parsed.hostname).finally(() => {
          inflightImageFetches.delete(targetUrl);
        });
        inflightImageFetches.set(targetUrl, pending);
      }

      const entry = await pending;
      if (res.writableEnded || res.destroyed) return;
      if (!entry) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', entry.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(entry.buffer);
    } catch {
      if (!res.headersSent) {
        res.status(502).end();
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.all('/api/stream-proxy', async (req, res) => {
    const rawUrl = String(req.query.url || '');
    const parsed = isAllowedUpstreamUrl(rawUrl);
    if (!parsed) {
      res.status(400).json({ error: 'Érvénytelen videóforrás.' });
      return;
    }

    const upstreamAbort = new AbortController();
    const connectTimeout = setTimeout(() => {
      upstreamAbort.abort(new DOMException('Stream connect timeout', 'TimeoutError'));
    }, 20000);

    const onEarlyClose = () => {
      if (!res.writableFinished) {
        clearTimeout(connectTimeout);
        upstreamAbort.abort();
      }
    };
    res.on('close', onEarlyClose);

    try {
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: parsed.hostname.includes('videa')
          ? 'https://videa.hu/'
          : parsed.hostname.includes('indavideo')
          ? 'https://indavideo.hu/'
          : parsed.hostname.includes('vk')
          ? 'https://vkvideo.ru/'
          : parsed.hostname.includes('ok')
          ? 'https://ok.ru/'
          : parsed.hostname.includes('voe.')
          ? 'https://voe.sx/'
          : parsed.hostname.includes('filemoon')
          ? 'https://filemoon.to/'
          : parsed.hostname.includes('sorozatok')
          ? 'https://sorozatok.net/'
          : 'https://jobbmintatv.pro/',
      };
      if (req.headers.range) {
        headers.Range = req.headers.range;
      }

      const upstream = await fetch(parsed.toString(), {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        signal: upstreamAbort.signal,
      });
      clearTimeout(connectTimeout);

      if (res.writableEnded) {
        await upstream.body?.cancel().catch(() => {});
        return;
      }

      res.status(upstream.status);
      const passthroughHeaders = [
        'content-type',
        'content-length',
        'content-range',
        'accept-ranges',
        'cache-control',
      ];
      for (const h of passthroughHeaders) {
        const val = upstream.headers.get(h);
        if (val) res.setHeader(h, val);
      }
      if (!upstream.headers.get('accept-ranges')) {
        res.setHeader('Accept-Ranges', 'bytes');
      }

      if (req.method === 'HEAD' || !upstream.body) {
        res.off('close', onEarlyClose);
        res.end();
        return;
      }

      const stream = Readable.fromWeb(upstream.body as never);
      stream.on('error', () => {
        // Error captured by pipeline callback to prevent unhandled 'error' events
      });
      res.on('error', () => {
        // Ignore downstream socket errors
      });

      const onStreamClose = () => {
        if (!res.writableFinished) {
          upstreamAbort.abort();
          stream.destroy();
        }
      };
      res.off('close', onEarlyClose);
      res.on('close', onStreamClose);

      pipeline(stream, res, (err) => {
        res.off('close', onStreamClose);
        if (
          err &&
          err.name !== 'AbortError' &&
          (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE'
        ) {
          console.error('Stream pipe error:', err);
        }
        if (!res.headersSent) {
          res.status(502).end();
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    } catch (err) {
      clearTimeout(connectTimeout);
      res.off('close', onEarlyClose);
      if ((err as Error)?.name !== 'AbortError') {
        console.error('Stream proxy error:', err);
      }
      if (!res.headersSent) {
        res.status(502).json({ error: 'Hiba a videóstream közvetítésekor.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { server: httpServer } },
      appType: 'spa',
    });

    const NOOP_VITE_CLIENT_JS = `
const sheetsMap = new Map();
let lastInsertedStyle;
export class ErrorOverlay extends HTMLElement {}
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style && style.parentNode) {
    style.parentNode.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}
`;

    app.get('/@vite/client', (req, res, next) => {
      const host = String(req.headers.host || '');
      const hmrDisabled =
        process.env.DISABLE_HMR === 'true' ||
        Boolean(process.env.K_SERVICE) ||
        host.includes('.run.app');
      if (!hmrDisabled) {
        next();
        return;
      }
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(NOOP_VITE_CLIENT_JS);
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`JobbMintATv server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
