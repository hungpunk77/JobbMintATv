import * as cheerio from 'cheerio';
import type { VideoSource } from '../types';

export interface HttpFetchResponse {
  ok: boolean;
  status: number;
  contentType: string;
  bytes: Uint8Array;
  setCookies: string[];
  videaXs?: string;
  finalUrl?: string;
  location?: string;
}

export type HttpFetcher = (
  url: string,
  opts?: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    forceIpv4?: boolean;
    manualRedirect?: boolean;
  }
) => Promise<HttpFetchResponse>;

const CHROME_LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface ExtractorContext {
  fetchHttp: HttpFetcher;
  useProxyUrls: boolean;
}

export interface ExtractedVideo {
  provider: 'videa' | 'indavideo' | 'okru' | 'iframe' | 'unknown';
  title: string;
  posterUrl?: string;
  durationSeconds?: number;
  previewSpriteUrl?: string;
  sources: VideoSource[];
  embedUrl?: string;
}

const DEFAULT_VIDEA_SECRET = 'xHb0ZvME5q8CBcoQi6AngerDu3FGO9fkUlwPmLVY_RTzj2hJIS4NasXWKy1td7p';
let cachedVideaSecret = DEFAULT_VIDEA_SECRET;
let lastSecretFetch = 0;

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

function makeProxyOrDirectUrl(url: string, useProxyUrls: boolean): string {
  return useProxyUrls ? `/api/stream-proxy?url=${encodeURIComponent(url)}` : url;
}

function rc4(data: Uint8Array, key: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

function randomSessionId(len = 8): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let res = '';
  for (let i = 0; i < len; i++) {
    res += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return res;
}

async function getVideaSecret(ctx: ExtractorContext, forceRefresh = false): Promise<string> {
  if (!forceRefresh && Date.now() - lastSecretFetch < 1000 * 60 * 60) {
    return cachedVideaSecret;
  }
  try {
    const res = await ctx.fetchHttp(
      'https://videa.hu/static/uis/player/js/VideaPlayerClasses.min.js',
      {
        headers: { 'User-Agent': CHROME_LINUX_UA },
        timeoutMs: 8000,
        forceIpv4: true,
      }
    );
    if (res.ok) {
      const js = decodeUtf8(res.bytes);
      const match = js.match(/processEmbedParams\([^,]+,[^,]+,[^,]+,"([^"]+)"\)/);
      if (match?.[1] && match[1].length >= 40) {
        cachedVideaSecret = match[1];
        lastSecretFetch = Date.now();
      }
    }
  } catch {
    // Keep cached default secret
  }
  return cachedVideaSecret;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('http://')) return trimmed.replace('http://', 'https://');
  return trimmed;
}

export function extractVideaParam(embedUrl: string): { param: 'v' | 'f'; code: string } | null {
  try {
    const normalized = normalizeUrl(embedUrl);
    const parsed = new URL(normalized);
    if (!parsed.hostname.endsWith('videa.hu')) return null;
    const fParam = parsed.searchParams.get('f');
    if (fParam) return { param: 'f', code: fParam };
    const vParam = parsed.searchParams.get('v');
    if (vParam) return { param: 'v', code: vParam };
    const pathMatch = parsed.pathname.match(/\/(?:player\/v|v)\/([A-Za-z0-9_.-]+)/);
    if (pathMatch?.[1]) return { param: 'v', code: pathMatch[1] };
    return null;
  } catch {
    return null;
  }
}

async function decryptVideaXmlByParam(
  ctx: ExtractorContext,
  paramName: 'v' | 'f',
  code: string,
  secret: string,
  referer = 'https://jobbmintatv.pro/'
): Promise<string | null> {
  const playerUrl = `https://videa.hu/player?${paramName}=${encodeURIComponent(code)}`;
  const pRes = await ctx.fetchHttp(playerUrl, {
    headers: {
      'User-Agent': CHROME_LINUX_UA,
      Referer: referer,
    },
    timeoutMs: 10000,
    forceIpv4: true,
  });
  if (!pRes.ok) return null;
  const html = decodeUtf8(pRes.bytes);
  const xtMatch = html.match(/var\s+_xt\s*=\s*"([^"]+)"/);
  if (!xtMatch?.[1]) return null;
  const _xt = xtMatch[1];

  const sessionId = randomSessionId(8);
  const c: Record<string, string> = {};
  const keys1 = ['e', 'a', 'g', 'j', 'd', 'c', 'h', 'i', 'b', 'f'];
  const tChars = _xt.split('');
  for (let i = 0; i < tChars.length; i++) {
    const k = keys1[Math.floor(i / 8) + 1];
    if (!k) break;
    if (i % 8 === 0) c[k] = '';
    c[k] += tChars[i];
  }
  c[keys1[0]] = sessionId;

  const d = (c.a || '') + (c.g || '') + (c.j || '') + (c.d || '');
  const u = (c.c || '') + (c.h || '') + (c.i || '') + (c.b || '');
  let m = '';
  for (let i = 0; i < d.length; i++) {
    const idx = i - (secret.indexOf(d.charAt(i)) - 31);
    m += u.charAt(idx);
  }

  const keys2 = ['f', 'h', 'c', 'b', 'i'];
  for (let i = 0; i < m.length; i++) {
    const k = keys2[Math.floor(i / 8) + 1];
    if (!k) break;
    if (i % 8 === 0) c[k] = '';
    c[k] += m.charAt(i);
  }
  c[keys2[0]] = '';

  const xmlUrl = `https://videa.hu/player/xml?platform=desktop&${paramName}=${encodeURIComponent(code)}&_s=${encodeURIComponent(c.e || '')}&_t=${encodeURIComponent((c.h || '') + (c.c || ''))}`;
  const xRes = await ctx.fetchHttp(xmlUrl, {
    headers: {
      'User-Agent': CHROME_LINUX_UA,
      Referer: playerUrl,
    },
    timeoutMs: 10000,
    forceIpv4: true,
  });
  if (!xRes.ok) return null;

  const body = decodeUtf8(xRes.bytes);
  if (xRes.contentType.startsWith('text/xml') || body.trim().startsWith('<?xml')) {
    return body;
  }

  const xsHeader = (xRes as HttpFetchResponse & { videaXs?: string }).videaXs || '';
  const encryptedBytes = base64ToBytes(body);
  const rc4Key = new TextEncoder().encode((c.b || '') + (c.i || '') + (c.e || '') + xsHeader);
  const decrypted = rc4(encryptedBytes, rc4Key);
  const xmlText = decodeUtf8(decrypted);
  if (!xmlText.includes('<videa_video')) return null;
  return xmlText;
}

async function resolveNoEmbedViaVideaPage(
  ctx: ExtractorContext,
  videaPageUrl: string,
  secret: string
): Promise<string | null> {
  try {
    const normalizedPage = normalizeUrl(videaPageUrl);
    const parsedPage = new URL(normalizedPage);
    if (!parsedPage.hostname.endsWith('videa.hu')) return null;

    const pageRes = await ctx.fetchHttp(normalizedPage, {
      headers: {
        'User-Agent': CHROME_LINUX_UA,
        Referer: 'https://videa.hu/',
      },
      timeoutMs: 10000,
      forceIpv4: true,
    });
    if (!pageRes.ok) return null;
    const pageHtml = decodeUtf8(pageRes.bytes);
    const $ = cheerio.load(pageHtml);
    const iframeSrc =
      $('iframe[src*="/player"]').first().attr('src') ||
      pageHtml.match(/\/player\?[vf]=[^"'\s&<>]+/)?.[0];

    if (!iframeSrc) return null;
    const fullIframe = iframeSrc.startsWith('http')
      ? iframeSrc
      : iframeSrc.startsWith('//')
      ? `https:${iframeSrc}`
      : `https://videa.hu${iframeSrc.startsWith('/') ? '' : '/'}${iframeSrc}`;

    const extracted = extractVideaParam(fullIframe);
    if (!extracted) return null;
    return await decryptVideaXmlByParam(ctx, extracted.param, extracted.code, secret, normalizedPage);
  } catch {
    return null;
  }
}

function parseVideaXml(
  xml: string,
  embedUrl: string,
  useProxyUrls: boolean
): ExtractedVideo | null {
  const $ = cheerio.load(xml, { xmlMode: true });
  const title = $('video > title').text().trim() || 'Videa videó';
  const durationStr = $('video > duration').text().trim();
  const durationSeconds = durationStr ? Number.parseInt(durationStr, 10) : undefined;
  const posterRaw = $('video > poster_src').text().trim();
  const posterUrl = posterRaw ? normalizeUrl(posterRaw) : undefined;
  const previewRaw = $('video > timeline_thumbnails_src').text().trim();
  const previewSpriteUrl = previewRaw ? normalizeUrl(previewRaw) : undefined;

  const globalExp = $('video_sources').attr('exp') || '';
  const hashMap: Record<string, string> = {};
  $('hash_values').children().each((_, el) => {
    const tag = el.tagName;
    if (tag?.startsWith('hash_value_')) {
      const qName = tag.replace('hash_value_', '');
      hashMap[qName] = $(el).text().trim();
    }
  });

  const sources: VideoSource[] = [];
  $('video_sources > video_source').each((_, el) => {
    const $el = $(el);
    const name = $el.attr('name') || '';
    const mimeType = $el.attr('mimetype') || 'video/mp4';
    const width = Number.parseInt($el.attr('width') || '0', 10) || undefined;
    const height =
      Number.parseInt($el.attr('height') || '0', 10) || Number.parseInt(name, 10) || 480;
    const exp = $el.attr('exp') || globalExp;
    const isHd = $el.attr('is_hd') === '1' || height >= 720;
    let rawSrc = normalizeUrl($el.text().trim());
    if (!rawSrc) return;

    const hash = hashMap[name];
    if (exp && hash && !rawSrc.includes('md5=')) {
      rawSrc += `${rawSrc.includes('?') ? '&' : '?'}md5=${encodeURIComponent(hash)}&expires=${encodeURIComponent(exp)}`;
    }

    sources.push({
      quality: name || `${height}p`,
      height,
      width,
      mimeType,
      url: rawSrc,
      proxyUrl: makeProxyOrDirectUrl(rawSrc, useProxyUrls),
      isHd,
    });
  });

  sources.sort((a, b) => {
    if (b.height !== a.height) return b.height - a.height;
    if (a.mimeType === 'video/mp4' && b.mimeType !== 'video/mp4') return -1;
    if (b.mimeType === 'video/mp4' && a.mimeType !== 'video/mp4') return 1;
    return 0;
  });

  if (sources.length === 0) return null;

  return {
    provider: 'videa',
    title,
    posterUrl,
    durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : undefined,
    previewSpriteUrl,
    sources,
    embedUrl,
  };
}

export async function extractVideaStreamsCore(
  ctx: ExtractorContext,
  embedUrl: string
): Promise<ExtractedVideo | null> {
  const normalized = normalizeUrl(embedUrl);
  let secret = await getVideaSecret(ctx, false);

  if (normalized.includes('videa.hu/videok/')) {
    const pageXml = await resolveNoEmbedViaVideaPage(ctx, normalized, secret);
    if (pageXml) {
      const parsed = parseVideaXml(pageXml, normalized, ctx.useProxyUrls);
      if (parsed) return parsed;
    }
    secret = await getVideaSecret(ctx, true);
    const retryXml = await resolveNoEmbedViaVideaPage(ctx, normalized, secret);
    if (retryXml) {
      const parsed = parseVideaXml(retryXml, normalized, ctx.useProxyUrls);
      if (parsed) return parsed;
    }
    return null;
  }

  const paramInfo = extractVideaParam(normalized);
  if (!paramInfo) return null;

  let xml = await decryptVideaXmlByParam(ctx, paramInfo.param, paramInfo.code, secret);
  if (!xml) {
    secret = await getVideaSecret(ctx, true);
    xml = await decryptVideaXmlByParam(ctx, paramInfo.param, paramInfo.code, secret);
  }
  if (!xml) return null;

  const $ = cheerio.load(xml, { xmlMode: true });
  const errorText = $('videa_video > error').text().trim();
  if ($('video_sources > video_source').length === 0 && errorText.includes('videa.hu/')) {
    const bypassedXml = await resolveNoEmbedViaVideaPage(ctx, errorText, secret);
    if (bypassedXml) {
      xml = bypassedXml;
    }
  }

  return parseVideaXml(
    xml,
    `https://videa.hu/player?${paramInfo.param}=${encodeURIComponent(paramInfo.code)}`,
    ctx.useProxyUrls
  );
}

function parseJsonpOrJson<T>(rawText: string): T | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildIndavideoStreamUrl(rawUrl: string, token?: string): string {
  const normalized = normalizeUrl(rawUrl);
  try {
    const u = new URL(normalized);
    const cleanParams = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      if (!k || k.startsWith('?')) continue;
      cleanParams.set(k, v);
    }
    if (token) {
      cleanParams.set('token', token);
    }
    const qs = cleanParams.toString();
    return qs ? `${u.origin}${u.pathname}?${qs}` : `${u.origin}${u.pathname}`;
  } catch {
    const cleaned = normalized.replace(/\?\?+&?/, '?').replace(/\?&+/, '?');
    if (token && !cleaned.includes('token=')) {
      return `${cleaned}${cleaned.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
    }
    return cleaned;
  }
}

export async function extractIndavideoStreamsCore(
  ctx: ExtractorContext,
  embedUrl: string
): Promise<ExtractedVideo | null> {
  try {
    const normalized = normalizeUrl(embedUrl);
    const parsed = new URL(normalized);
    if (!parsed.hostname.includes('indavideo.hu')) return null;

    let videoHash =
      parsed.pathname.match(/\/player\/video\/([A-Za-z0-9]+)/i)?.[1] ||
      parsed.searchParams.get('vID') ||
      parsed.searchParams.get('vid') ||
      undefined;

    if (!videoHash) {
      const pathVideoMatch = parsed.pathname.match(/\/video\/([^/?#]+)/i);
      const candidate = pathVideoMatch?.[1];
      if (candidate && /^[a-f0-9]{8,16}$/i.test(candidate)) {
        videoHash = candidate;
      } else {
        const pageRes = await ctx.fetchHttp(normalized, {
          headers: {
            'User-Agent': CHROME_LINUX_UA,
            Referer: 'https://indavideo.hu/',
          },
          timeoutMs: 10000,
          forceIpv4: true,
        });
        if (pageRes.ok) {
          const pageHtml = decodeUtf8(pageRes.bytes);
          videoHash =
            pageHtml.match(/(?:embed\.)?indavideo\.hu\/player\/video\/([a-f0-9]{6,20})/i)?.[1] ||
            pageHtml.match(/\bvar\s+hash\s*=\s*["']([a-f0-9]{6,20})["']/i)?.[1] ||
            undefined;
        }
      }
    }

    if (!videoHash) return null;

    const canonicalEmbedUrl = `https://embed.indavideo.hu/player/video/${encodeURIComponent(videoHash)}/`;
    const cb = `jQuery3510${Math.floor(Math.random() * 1e12)}_${Date.now()}`;
    const apiUrl = `https://amfphp.indavideo.hu/SYm0json.php/player.playerHandler.getVideoData/${encodeURIComponent(
      videoHash
    )}/12////?${encodeURIComponent('https://jobbmintatv.pro/')}&callback=${encodeURIComponent(cb)}&_=${Date.now()}`;

    const res = await ctx.fetchHttp(apiUrl, {
      headers: {
        'User-Agent': CHROME_LINUX_UA,
        Referer: canonicalEmbedUrl,
        Accept: '*/*',
        'Sec-Fetch-Dest': 'script',
        'Sec-Fetch-Mode': 'no-cors',
        'Sec-Fetch-Site': 'same-site',
      },
      timeoutMs: 10000,
      forceIpv4: true,
    });

    if (res.ok) {
      const json = parseJsonpOrJson<{
        data?: {
          title?: string;
          length?: number | string;
          video_file?: string;
          video_files?: Record<string, string> | string[];
          filesh?: Record<string, string>;
          video_img?: string;
        };
      }>(decodeUtf8(res.bytes));
      const data = json?.data;
      const rawFiles = data?.video_files ?? (data?.video_file ? [data.video_file] : undefined);
      if (rawFiles) {
        const sources: VideoSource[] = [];
        const seenHeights = new Set<number>();
        const hashObj = data?.filesh || {};
        const hashKeys = Object.keys(hashObj);

        const entries = Array.isArray(rawFiles)
          ? rawFiles.map((url) => {
              const resMatch = String(url).match(/\.(\d{3,4})\.mp4/i);
              return [resMatch?.[1] || (hashKeys.length === 1 ? hashKeys[0] : '360'), url] as const;
            })
          : Object.entries(rawFiles);

        for (const [resKey, rawUrl] of entries) {
          if (!rawUrl || typeof rawUrl !== 'string') continue;
          if (/\.flv(?:$|\?)/i.test(rawUrl)) continue;
          const h = Number.parseInt(resKey, 10) || (rawUrl.includes('720') ? 720 : 360);
          const token =
            hashObj[resKey] ||
            hashObj[String(h)] ||
            (hashKeys.length === 1 ? hashObj[hashKeys[0]] : undefined);
          const finalUrl = buildIndavideoStreamUrl(rawUrl, token);
          if (seenHeights.has(h)) continue;
          seenHeights.add(h);
          sources.push({
            quality: `${h}p`,
            height: h,
            mimeType: 'video/mp4',
            url: finalUrl,
            proxyUrl: makeProxyOrDirectUrl(finalUrl, ctx.useProxyUrls),
            isHd: h >= 720,
          });
        }

        sources.sort((a, b) => b.height - a.height);
        if (sources.length > 0) {
          return {
            provider: 'indavideo',
            title: data?.title || 'Indavideo videó',
            posterUrl: data?.video_img ? normalizeUrl(data.video_img) : undefined,
            durationSeconds: data?.length ? Number(data.length) : undefined,
            sources,
            embedUrl: normalized,
          };
        }
      }
    }

    return {
      provider: 'indavideo',
      title: 'Indavideo videó',
      sources: [],
      embedUrl: normalized,
    };
  } catch {
    return null;
  }
}

const OKRU_QUALITY_MAP: Record<string, { label: string; height: number }> = {
  ultra: { label: '2160p', height: 2160 },
  quad: { label: '1440p', height: 1440 },
  full: { label: '1080p', height: 1080 },
  hd: { label: '720p', height: 720 },
  sd: { label: '480p', height: 480 },
  low: { label: '360p', height: 360 },
  lowest: { label: '240p', height: 240 },
  mobile: { label: '144p', height: 144 },
};

export async function extractOkRuStreamsCore(
  ctx: ExtractorContext,
  embedUrl: string
): Promise<ExtractedVideo | null> {
  try {
    let normalized = normalizeUrl(embedUrl);
    const parsed = new URL(normalized);
    if (!parsed.hostname.includes('ok.ru') && !parsed.hostname.includes('odnoklassniki.ru')) {
      return null;
    }

    const vidMatch = parsed.pathname.match(/^\/video\/(\d+)/);
    if (vidMatch?.[1]) {
      normalized = `https://ok.ru/videoembed/${vidMatch[1]}`;
    }

    // Use desktop Chrome UA + IPv4 so okcdn.ru signs streams with srcAg=CHROME (HTTP 206 on BOTH Android phone WebView and Chromecast)
    const res = await ctx.fetchHttp(normalized, {
      headers: {
        'User-Agent': CHROME_LINUX_UA,
        Referer: 'https://jobbmintatv.pro/',
      },
      timeoutMs: 10000,
      forceIpv4: true,
    });
    if (!res.ok) return null;
    const html = decodeUtf8(res.bytes);
    const $ = cheerio.load(html);
    const rawOpts = $('[data-options]').attr('data-options');
    if (!rawOpts) return null;

    const opts = JSON.parse(rawOpts) as {
      flashvars?: { metadata?: string | Record<string, unknown> };
    };
    const metaRaw = opts.flashvars?.metadata;
    const meta = (typeof metaRaw === 'string' ? JSON.parse(metaRaw) : metaRaw) as {
      movie?: { title?: string; poster?: string; duration?: number };
      videos?: Array<{ name?: string; url?: string }>;
      hlsManifestUrl?: string;
      ondemandHls?: string;
    };

    const sources: VideoSource[] = [];
    for (const v of meta?.videos || []) {
      if (!v.url) continue;
      const qInfo = OKRU_QUALITY_MAP[v.name || ''] || { label: v.name || '480p', height: 480 };
      const cleanUrl = normalizeUrl(v.url);
      sources.push({
        quality: qInfo.label,
        height: qInfo.height,
        mimeType: 'video/mp4',
        url: cleanUrl,
        proxyUrl: makeProxyOrDirectUrl(cleanUrl, ctx.useProxyUrls),
        isHd: qInfo.height >= 720,
      });
    }

    sources.sort((a, b) => b.height - a.height);

    const rawHls = meta?.ondemandHls || meta?.hlsManifestUrl;
    if (rawHls && sources.length === 0) {
      const cleanHls = normalizeUrl(rawHls);
      sources.push({
        quality: 'Auto (HLS)',
        height: 720,
        mimeType: 'application/x-mpegURL',
        url: cleanHls,
        proxyUrl: cleanHls,
        isHd: true,
      });
    }

    if (sources.length === 0) return null;

    return {
      provider: 'okru',
      title: meta?.movie?.title || 'OK.ru videó',
      posterUrl: meta?.movie?.poster ? normalizeUrl(meta.movie.poster) : undefined,
      durationSeconds: meta?.movie?.duration,
      sources,
      embedUrl: normalized,
    };
  } catch {
    return null;
  }
}

async function extractVideoparkFallbackCore(
  ctx: ExtractorContext,
  embedUrl: string
): Promise<ExtractedVideo | null> {
  try {
    const res = await ctx.fetchHttp(embedUrl, {
      headers: {
        'User-Agent': CHROME_LINUX_UA,
        Referer: 'https://jobbmintatv.pro/',
      },
      timeoutMs: 10000,
      forceIpv4: true,
    });
    if (!res.ok) return null;
    const html = decodeUtf8(res.bytes);
    const sourcesMatch = html.match(/const\s+sources\s*=\s*(\[[\s\S]*?\]);/);
    if (!sourcesMatch?.[1]) {
      const $vp = cheerio.load(html);
      const innerIframe = $vp('iframe').first().attr('src');
      if (innerIframe) {
        return await resolveVideoFromEmbedCore(ctx, normalizeUrl(innerIframe));
      }
      return null;
    }
    const rawList = JSON.parse(sourcesMatch[1]) as Array<{
      url?: string;
      file?: string;
      label?: string;
      type?: string;
    }>;
    const sources: VideoSource[] = [];
    for (const item of rawList) {
      const u = normalizeUrl(item.url || item.file || '');
      if (!u) continue;
      const qLabel =
        item.label ||
        (u.includes('1080')
          ? '1080p'
          : u.includes('720')
          ? '720p'
          : u.includes('480')
          ? '480p'
          : '360p');
      const h = Number.parseInt(qLabel, 10) || 480;
      const mimeType =
        item.type ||
        (u.includes('webm') ||
        u.includes('/w720p/') ||
        u.includes('/w1080p/') ||
        u.includes('/w480p/')
          ? 'video/webm'
          : 'video/mp4');
      sources.push({
        quality: qLabel,
        height: h,
        mimeType,
        url: u,
        proxyUrl: makeProxyOrDirectUrl(u, ctx.useProxyUrls),
        isHd: h >= 720,
      });
    }
    sources.sort((a, b) => b.height - a.height);
    if (sources.length === 0) return null;
    const title = cheerio.load(html)('title').text().trim() || 'Videó';
    return {
      provider: 'videa',
      title,
      sources,
      embedUrl,
    };
  } catch {
    return null;
  }
}

function unwrapEmbeddedTarget(embedUrl: string): string {
  try {
    const parsed = new URL(embedUrl);
    for (const param of ['id', 'url', 'src', 'link']) {
      const val = parsed.searchParams.get(param);
      if (
        val &&
        (val.includes('videa.hu') ||
          val.includes('indavideo.hu') ||
          val.includes('ok.ru') ||
          val.includes('odnoklassniki.ru') ||
          val.includes('vk.ru') ||
          val.includes('vk.com') ||
          val.includes('vkvideo.ru') ||
          val.includes('vidara.') ||
          val.includes('vabiou.') ||
          val.includes('voe.') ||
          val.includes('streambot.') ||
          val.includes('sbot.cf'))
      ) {
        return normalizeUrl(val);
      }
    }
  } catch {
    // ignore
  }
  return embedUrl;
}

function isDecoyMediaUrl(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return (
    lower.includes('test-videos.co.uk') ||
    lower.includes('bigbuckbunny') ||
    lower.includes('/av1/') ||
    lower.includes('iframes-') ||
    lower.includes('/iframes') ||
    lower.includes('storyboard') ||
    lower.includes('trickplay')
  );
}

function decodeVoeJsonPayload(html: string): {
  source?: string;
  direct_access_url?: string;
  thumbnail?: string;
  title?: string;
  fallback?: Array<{ file?: string; type?: string; label?: string }>;
} | null {
  try {
    const $ = cheerio.load(html);
    const scripts = $('script[type="application/json"]');
    for (let i = 0; i < scripts.length; i++) {
      const raw = $(scripts[i]).text().trim();
      if (!raw.startsWith('[')) continue;
      let arr: unknown;
      try {
        arr = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!Array.isArray(arr) || typeof arr[0] !== 'string' || arr[0].length < 20) continue;

      const rot13 = arr[0].replace(/[a-zA-Z]/g, (ch) => {
        const code = ch.charCodeAt(0);
        const limit = ch <= 'Z' ? 90 : 122;
        const shifted = code + 13;
        return String.fromCharCode(shifted <= limit ? shifted : shifted - 26);
      });

      let cleaned = rot13;
      for (const token of ['@$', '^^', '~@', '#&', '!!', '*~', '%?', '_~']) {
        cleaned = cleaned.split(token).join('_');
      }
      cleaned = cleaned.split('_').join('');

      const b1Bytes = base64ToBytes(cleaned);
      let shifted = '';
      for (let k = 0; k < b1Bytes.length; k++) {
        shifted += String.fromCharCode((b1Bytes[k] - 3 + 256) % 256);
      }
      const reversed = shifted.split('').reverse().join('');
      const finalBytes = base64ToBytes(reversed);
      const jsonText = decodeUtf8(finalBytes);
      const parsed = JSON.parse(jsonText);
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    }
  } catch {
    // ignore malformed VOE JSON
  }
  return null;
}

async function extractVoeStreamsCore(
  ctx: ExtractorContext,
  embedUrl: string,
  initialReferer = 'https://jobbmintatv.pro/'
): Promise<ExtractedVideo | null> {
  try {
    let currentUrl = normalizeUrl(embedUrl);
    // Use Linux desktop Chrome UA so VOE CDN generates tokens accepted by Chromecast, Android TV, and mobile browsers alike.
    const ua =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    let referer = initialReferer;
    let cookies = '';
    let html = '';

    for (let hop = 0; hop < 3; hop++) {
      const res = await ctx.fetchHttp(currentUrl, {
        headers: {
          'User-Agent': ua,
          Referer: referer,
          ...(cookies ? { Cookie: cookies } : {}),
        },
        timeoutMs: 9000,
      });
      if (!res.ok) return null;
      if (res.setCookies.length > 0) {
        const nextCookies = res.setCookies.map((c) => c.split(';')[0]).filter(Boolean);
        if (nextCookies.length > 0) {
          cookies = cookies ? `${cookies}; ${nextCookies.join('; ')}` : nextCookies.join('; ');
        }
      }
      html = decodeUtf8(res.bytes);

      const redirMatch = html.match(
        /(?:window\.)?location(?:\.href\s*=\s*|\.replace\s*\()\s*['"]([^'"]+)['"]/i
      );
      if (redirMatch?.[1] && redirMatch[1].startsWith('http') && redirMatch[1] !== currentUrl) {
        referer = currentUrl;
        currentUrl = normalizeUrl(redirMatch[1]);
        continue;
      }
      break;
    }

    const sources: VideoSource[] = [];
    const seenUrls = new Set<string>();
    const pushSource = (src: VideoSource) => {
      if (!src.url || seenUrls.has(src.url) || isDecoyMediaUrl(src.url)) return;
      seenUrls.add(src.url);
      sources.push(src);
    };

    let customTitle = '';
    let posterUrl: string | undefined;

    const voePayload = decodeVoeJsonPayload(html);
    if (voePayload) {
      if (voePayload.title) {
        customTitle = voePayload.title.replace(/\.(mp4|mkv|avi)$/i, '').trim();
      }
      if (voePayload.thumbnail && voePayload.thumbnail.startsWith('http')) {
        posterUrl = voePayload.thumbnail;
      }

      if (Array.isArray(voePayload.fallback)) {
        for (const item of voePayload.fallback) {
          if (!item?.file) continue;
          const u = normalizeUrl(item.file);
          const heightMatch = String(item.label || '').match(/(\d{3,4})/);
          const h = heightMatch ? Number.parseInt(heightMatch[1], 10) : 720;
          pushSource({
            quality: `${h}p`,
            height: h,
            mimeType: item.type === 'mp4' || u.includes('.mp4') ? 'video/mp4' : 'application/x-mpegURL',
            url: u,
            proxyUrl: u,
            isHd: h >= 720,
          });
        }
      }

      if (voePayload.direct_access_url) {
        const u = normalizeUrl(voePayload.direct_access_url);
        pushSource({
          quality: sources.length > 0 ? '480p (Direkt)' : '720p',
          height: 480,
          mimeType: 'video/mp4',
          url: u,
          proxyUrl: u,
          isHd: false,
        });
      }

      if (voePayload.source) {
        const u = normalizeUrl(voePayload.source);
        pushSource({
          quality: 'Auto (HLS)',
          height: 720,
          mimeType: u.includes('.mp4') ? 'video/mp4' : 'application/x-mpegURL',
          url: u,
          proxyUrl: u,
          isHd: true,
        });
      }
    }

    if (sources.length === 0) {
      const decodeMaybeB64 = (val: string): string => {
        if (val.startsWith('http')) return val;
        try {
          const decoded = decodeUtf8(base64ToBytes(val));
          if (decoded.startsWith('http')) return decoded;
        } catch {
          // ignore
        }
        return '';
      };

      const hlsMatch =
        html.match(/['"]hls['"]\s*:\s*['"]([^'"]+)['"]/) ||
        html.match(/prompt\([^,]+,\s*['"](aHR0c[^'"]+)['"]\)/);
      const mp4Match = html.match(/['"]mp4['"]\s*:\s*['"]([^'"]+)['"]/);

      if (mp4Match?.[1]) {
        const url = normalizeUrl(decodeMaybeB64(mp4Match[1]));
        if (url) {
          pushSource({
            quality: '720p',
            height: 720,
            mimeType: 'video/mp4',
            url,
            proxyUrl: url,
            isHd: true,
          });
        }
      }
      if (hlsMatch?.[1]) {
        const url = normalizeUrl(decodeMaybeB64(hlsMatch[1]));
        if (url) {
          pushSource({
            quality: 'Auto (HLS)',
            height: 720,
            mimeType: 'application/x-mpegURL',
            url,
            proxyUrl: url,
            isHd: true,
          });
        }
      }
    }

    if (sources.length === 0) return null;
    const htmlTitle = cheerio.load(html)('title').text().trim();
    const title = customTitle || htmlTitle || 'VOE videó';
    return {
      provider: 'iframe',
      title,
      posterUrl,
      sources,
      embedUrl: normalizeUrl(embedUrl),
    };
  } catch {
    return null;
  }
}

function isVkHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'vk.ru' ||
    h.endsWith('.vk.ru') ||
    h === 'vk.com' ||
    h.endsWith('.vk.com') ||
    h === 'vkvideo.ru' ||
    h.endsWith('.vkvideo.ru')
  );
}

export async function extractVkStreamsCore(
  ctx: ExtractorContext,
  embedUrl: string
): Promise<ExtractedVideo | null> {
  try {
    const parsed = new URL(normalizeUrl(embedUrl));
    if (!isVkHost(parsed.hostname)) return null;

    let oid = parsed.searchParams.get('oid') || '';
    let id = parsed.searchParams.get('id') || '';
    const hash = parsed.searchParams.get('hash') || '';

    if (!oid || !id) {
      const pathMatch = parsed.pathname.match(/\/video(-?\d+)_(\d+)/);
      if (pathMatch) {
        oid = pathMatch[1];
        id = pathMatch[2];
      }
    }

    const hostOrigin = `https://${parsed.hostname}`;
    const targetUrl =
      parsed.pathname.includes('video_ext.php') || !oid || !id
        ? parsed.toString()
        : `${hostOrigin}/video_ext.php?oid=${encodeURIComponent(oid)}&id=${encodeURIComponent(id)}${
            hash ? `&hash=${encodeURIComponent(hash)}` : ''
          }`;

    const ua =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const res = await ctx.fetchHttp(targetUrl, {
      headers: {
        'User-Agent': ua,
        Referer: 'https://jobbmintatv.pro/',
      },
      timeoutMs: 10000,
      forceIpv4: true,
    });
    if (!res.ok) return null;

    const html = decodeUtf8(res.bytes);
    const tokenMatch = html.match(/"access_token"\s*:\s*"([^"]+)"/);
    const apiDomainMatch = html.match(/"apiDomain"\s*:\s*"([^"]+)"/);

    if (!oid || !id) {
      const videoParamMatch = html.match(/"video"\s*:\s*"(-?\d+)_(\d+)"/);
      if (videoParamMatch) {
        oid = videoParamMatch[1];
        id = videoParamMatch[2];
      }
    }

    const sources: VideoSource[] = [];
    const seenUrls = new Set<string>();
    const addSource = (src: VideoSource) => {
      if (!src.url || seenUrls.has(src.url)) return;
      seenUrls.add(src.url);
      sources.push(src);
    };

    let title = 'VK videó';
    let posterUrl: string | undefined;
    let durationSeconds: number | undefined;

    if (tokenMatch?.[1] && oid && id) {
      const apiDomain = apiDomainMatch?.[1] || `api.${parsed.hostname}`;
      const videoKey = `${oid}_${id}${hash ? `_${hash}` : ''}`;
      const qs = new URLSearchParams({
        videos: videoKey,
        extended: '1',
        access_token: tokenMatch[1],
        v: '5.291',
      }).toString();

      const apiRes = await ctx.fetchHttp(`https://${apiDomain}/method/video.get?${qs}`, {
        headers: {
          'User-Agent': ua,
          Origin: hostOrigin,
          Referer: `${hostOrigin}/`,
        },
        timeoutMs: 10000,
        forceIpv4: true,
      });

      if (apiRes.ok) {
        try {
          const json = JSON.parse(decodeUtf8(apiRes.bytes)) as {
            response?: {
              items?: Array<{
                title?: string;
                duration?: number;
                image?: Array<{ url?: string; width?: number }>;
                files?: Record<string, string>;
              }>;
            };
          };
          const item = json.response?.items?.[0];
          if (item) {
            if (item.title) title = item.title.trim();
            if (typeof item.duration === 'number' && item.duration > 0) {
              durationSeconds = Math.floor(item.duration);
            }
            if (Array.isArray(item.image) && item.image.length > 0) {
              const bestImg = item.image[item.image.length - 1]?.url;
              if (bestImg) posterUrl = normalizeUrl(bestImg);
            }
            const files = item.files || {};
            const mp4Heights = [2160, 1440, 1080, 720, 480, 360, 240, 144];
            for (const h of mp4Heights) {
              const rawFileUrl = files[`mp4_${h}`];
              if (!rawFileUrl) continue;
              const cleanUrl = normalizeUrl(rawFileUrl);
              addSource({
                quality: `${h}p`,
                height: h,
                mimeType: 'video/mp4',
                url: cleanUrl,
                proxyUrl: makeProxyOrDirectUrl(cleanUrl, ctx.useProxyUrls),
                isHd: h >= 720,
              });
            }
            if (files.hls) {
              const cleanHls = normalizeUrl(files.hls);
              addSource({
                quality: 'Auto (HLS)',
                height: 720,
                mimeType: 'application/x-mpegURL',
                url: cleanHls,
                proxyUrl: makeProxyOrDirectUrl(cleanHls, ctx.useProxyUrls),
                isHd: true,
              });
            }
          }
        } catch {
          // fall through to HTML fallback scan
        }
      }
    }

    // Legacy inline playerParams / JSON fallback
    if (sources.length === 0) {
      for (const h of [1080, 720, 480, 360, 240]) {
        const m = html.match(new RegExp(`"(?:url${h}|mp4_${h})"\\s*:\\s*"([^"]+)"`, 'i'));
        if (m?.[1]) {
          const cleanUrl = normalizeUrl(m[1].replace(/\\\//g, '/'));
          addSource({
            quality: `${h}p`,
            height: h,
            mimeType: 'video/mp4',
            url: cleanUrl,
            proxyUrl: makeProxyOrDirectUrl(cleanUrl, ctx.useProxyUrls),
            isHd: h >= 720,
          });
        }
      }
      const hlsMatch = html.match(/"hls"\s*:\s*"([^"]+)"/i);
      if (hlsMatch?.[1]) {
        const cleanHls = normalizeUrl(hlsMatch[1].replace(/\\\//g, '/'));
        addSource({
          quality: 'Auto (HLS)',
          height: 720,
          mimeType: 'application/x-mpegURL',
          url: cleanHls,
          proxyUrl: makeProxyOrDirectUrl(cleanHls, ctx.useProxyUrls),
          isHd: true,
        });
      }
    }

    if (sources.length === 0) return null;
    return {
      provider: 'iframe',
      title,
      posterUrl,
      durationSeconds,
      sources,
      embedUrl: parsed.toString(),
    };
  } catch {
    return null;
  }
}

function isVidaraHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'vidara.to' ||
    h.endsWith('.vidara.to') ||
    h === 'vidara.so' ||
    h.endsWith('.vidara.so') ||
    h === 'vabiou.com' ||
    h.endsWith('.vabiou.com')
  );
}

export async function extractVidaraStreamsCore(
  ctx: ExtractorContext,
  embedUrl: string
): Promise<ExtractedVideo | null> {
  try {
    const normalized = normalizeUrl(embedUrl);
    const parsed = new URL(normalized);
    if (!isVidaraHost(parsed.hostname)) return null;

    const pathParts = parsed.pathname.split('/').filter(Boolean);
    const filecode =
      parsed.searchParams.get('filecode') || pathParts[pathParts.length - 1] || '';
    if (!filecode) return null;

    const apiParams = new URLSearchParams(parsed.searchParams);
    apiParams.delete('filecode');
    const qs = apiParams.toString();
    const hostOrigin = `https://${parsed.hostname}`;
    const apiUrl = `${hostOrigin}/api/stream${qs ? `?${qs}` : ''}`;

    const res = await ctx.fetchHttp(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': CHROME_LINUX_UA,
        Origin: hostOrigin,
        Referer: normalized,
      },
      body: JSON.stringify({ filecode, device: 'web', codecs: [] }),
      timeoutMs: 10000,
      forceIpv4: true,
    });
    if (!res.ok) return null;

    const data = JSON.parse(decodeUtf8(res.bytes)) as {
      streaming_url?: string;
      thumbnail?: string;
      title?: string;
    };
    if (!data.streaming_url) return null;

    const cleanHls = normalizeUrl(data.streaming_url);
    return {
      provider: 'iframe',
      title: data.title?.trim() || 'Vidara videó',
      posterUrl: data.thumbnail ? normalizeUrl(data.thumbnail) : undefined,
      sources: [
        {
          quality: 'Auto (HLS)',
          height: 720,
          mimeType: cleanHls.includes('.mp4') ? 'video/mp4' : 'application/x-mpegURL',
          url: cleanHls,
          proxyUrl: cleanHls,
          isHd: true,
        },
      ],
      embedUrl: normalized,
    };
  } catch {
    return null;
  }
}

function decodeHunterBlocks(html: string): string[] {
  const results: string[] = [];
  const regex =
    /\(\s*"([^"]+)"\s*,\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    const [, h, , n, tStr, eStr] = m;
    const t = Number.parseInt(tStr, 10);
    const e = Number.parseInt(eStr, 10);
    if (!n || !Number.isFinite(e) || e <= 1 || e >= n.length) continue;
    const delim = n[e];
    let rawChars = '';
    let i = 0;
    while (i < h.length) {
      let s = '';
      while (i < h.length && h[i] !== delim) {
        s += h[i];
        i++;
      }
      i++;
      if (!s) continue;
      let digits = '';
      for (let k = 0; k < s.length; k++) {
        const idx = n.indexOf(s[k]);
        if (idx >= 0) digits += String(idx);
      }
      if (!digits) continue;
      const code = Number.parseInt(digits, e) - t;
      if (Number.isFinite(code) && code >= 0) {
        rawChars += String.fromCharCode(code);
      }
    }
    try {
      const bytes = Uint8Array.from(rawChars, (ch) => ch.charCodeAt(0) & 0xff);
      results.push(new TextDecoder('utf-8').decode(bytes));
    } catch {
      results.push(rawChars);
    }
  }
  return results;
}

function isStreambotHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'sbot.cf' ||
    h.endsWith('.sbot.cf') ||
    h === 'streambot.click' ||
    h.endsWith('.streambot.click') ||
    h.startsWith('streambot.')
  );
}

export async function extractStreambotStreamsCore(
  ctx: ExtractorContext,
  embedUrl: string,
  referer = 'https://sorozatok.net/'
): Promise<ExtractedVideo | null> {
  try {
    const normalized = normalizeUrl(embedUrl);
    const parsed = new URL(normalized);
    if (!isStreambotHost(parsed.hostname)) return null;

    const res = await ctx.fetchHttp(normalized, {
      headers: {
        'User-Agent': CHROME_LINUX_UA,
        Referer: referer,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      timeoutMs: 12000,
    });

    const resolvedLanding = res.finalUrl ? normalizeUrl(res.finalUrl) : normalized;
    if (resolvedLanding && resolvedLanding !== normalized) {
      try {
        const landingHost = new URL(resolvedLanding).hostname;
        if (!isStreambotHost(landingHost)) {
          return await resolveVideoFromEmbedCore(ctx, resolvedLanding, normalized);
        }
      } catch {
        // ignore
      }
    }

    if (!res.ok) return null;
    const landingCookies = res.setCookies
      .map((c) => c.split(';')[0])
      .filter(Boolean)
      .join('; ');
    const html = decodeUtf8(res.bytes);
    const decodedBlocks = decodeHunterBlocks(html);
    const corpus = `${decodedBlocks.join('\n')}\n${html}`;

    const vpMatch = corpus.match(
      /(?:https?:\/\/[^"'\s<>]+)?\/videoplayback\.php\?hash=[A-Za-z0-9_-]+/i
    );
    let nextTarget = '';

    if (vpMatch?.[0]) {
      const vpUrl = normalizeUrl(new URL(vpMatch[0], resolvedLanding).toString());
      const vpRes = await ctx.fetchHttp(vpUrl, {
        headers: {
          'User-Agent': CHROME_LINUX_UA,
          Referer: resolvedLanding,
          'Sec-Fetch-Dest': 'iframe',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin',
          ...(landingCookies ? { Cookie: landingCookies } : {}),
        },
        timeoutMs: 10000,
        manualRedirect: true,
      });

      if (vpRes.location) {
        nextTarget = normalizeUrl(new URL(vpRes.location, vpUrl).toString());
      } else if (
        vpRes.finalUrl &&
        !vpRes.finalUrl.includes('videoplayback.php') &&
        vpRes.finalUrl !== vpUrl
      ) {
        // Native httpFetch follows 302 even if the final VOE page returns HTTP 403 DDoS-Guard
        nextTarget = normalizeUrl(vpRes.finalUrl);
      } else if (vpRes.bytes.length > 0) {
        const vpHtml = decodeUtf8(vpRes.bytes);
        const vpRedir =
          vpHtml.match(/http-equiv=["']refresh["'][^>]+url=([^"'\s>]+)/i)?.[1] ||
          vpHtml.match(/<iframe[^>]+src=["']([^"']+)["']/i)?.[1] ||
          vpHtml.match(/(?:window\.)?location(?:\.href\s*=\s*|\.replace\s*\()\s*['"]([^'"]+)['"]/i)?.[1];
        if (vpRedir) {
          nextTarget = normalizeUrl(new URL(vpRedir.trim(), vpUrl).toString());
        }
      }
    }

    if (!nextTarget) {
      const iframeMatch = decodedBlocks
        .join('\n')
        .match(/<iframe[^>]+src=["']([^"']+)["']/i);
      if (iframeMatch?.[1] && !iframeMatch[1].includes('videoplayback.php')) {
        nextTarget = normalizeUrl(new URL(iframeMatch[1].trim(), resolvedLanding).toString());
      }
    }

    if (!nextTarget) return null;
    const nextHost = new URL(nextTarget).hostname;
    if (isStreambotHost(nextHost)) return null;

    return await resolveVideoFromEmbedCore(ctx, nextTarget, resolvedLanding);
  } catch {
    return null;
  }
}

export async function resolveVideoFromEmbedCore(
  ctx: ExtractorContext,
  embedUrl: string,
  referer = 'https://jobbmintatv.pro/'
): Promise<ExtractedVideo> {
  const normalized = normalizeUrl(embedUrl);
  const target = unwrapEmbeddedTarget(normalized);

  if (target.includes('sbot.cf') || target.includes('streambot.')) {
    const sb = await extractStreambotStreamsCore(ctx, target, referer);
    if (sb) return sb;
  }
  if (target.includes('videa.hu')) {
    const videa = await extractVideaStreamsCore(ctx, target);
    if (videa) return videa;
  }
  if (target.includes('indavideo.hu')) {
    const inda = await extractIndavideoStreamsCore(ctx, target);
    if (inda) return inda;
  }
  if (target.includes('ok.ru') || target.includes('odnoklassniki.ru')) {
    const okru = await extractOkRuStreamsCore(ctx, target);
    if (okru) return okru;
  }
  if (
    target.includes('vk.ru') ||
    target.includes('vk.com') ||
    target.includes('vkvideo.ru')
  ) {
    const vk = await extractVkStreamsCore(ctx, target);
    if (vk) return vk;
  }
  if (
    target.includes('vidara.') ||
    target.includes('vabiou.com')
  ) {
    const vidara = await extractVidaraStreamsCore(ctx, target);
    if (vidara) return vidara;
  }
  if (normalized.includes('videopark.top')) {
    const vp = await extractVideoparkFallbackCore(ctx, normalized);
    if (vp) return vp;
  }
  if (
    normalized.includes('youtube.com/embed') ||
    normalized.includes('youtube-nocookie.com/embed')
  ) {
    return {
      provider: 'iframe',
      title: 'YouTube lejátszó',
      sources: [],
      embedUrl: normalized,
    };
  }

  // Try VOE/mirror extraction for voe.* and unknown rotating mirror domains
  const voe = await extractVoeStreamsCore(ctx, normalized, referer);
  if (voe) return voe;

  return {
    provider: 'iframe',
    title: 'Külső lejátszó',
    sources: [],
    embedUrl: normalized,
  };
}
