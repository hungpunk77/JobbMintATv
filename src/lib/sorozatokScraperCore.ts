import * as cheerio from 'cheerio';
import type {
  EpisodeItem,
  GenreOption,
  MediaDetail,
  MediaItem,
  ResolvedVideo,
  SortOption,
} from '../types';
import {
  resolveVideoFromEmbedCore,
  type ExtractorContext,
} from './videaExtractorCore';

const BASE_URL = 'https://sorozatok.net';

const REQUEST_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  'Accept-Language': 'hu-HU,hu;q=0.9,en-US;q=0.8,en;q=0.7',
};

export const SOROZATOK_GENRES: GenreOption[] = [
  { slug: '2', label: 'Akció' },
  { slug: '11', label: 'Animációs' },
  { slug: '12', label: 'Családi' },
  { slug: '13', label: 'Dokumentum' },
  { slug: '3', label: 'Dráma' },
  { slug: '23', label: 'Életrajzi' },
  { slug: '15', label: 'Fantasy' },
  { slug: '10', label: 'Háborús' },
  { slug: '9', label: 'Horror' },
  { slug: '8', label: 'Kaland' },
  { slug: '7', label: 'Krimi' },
  { slug: '5', label: 'Misztikus' },
  { slug: '22', label: 'Musical' },
  { slug: '16', label: 'Reality-TV' },
  { slug: '4', label: 'Romantikus' },
  { slug: '26', label: 'Rövid' },
  { slug: '6', label: 'Sci-Fi' },
  { slug: '21', label: 'Sport' },
  { slug: '24', label: 'Talk-Show' },
  { slug: '14', label: 'Thriller' },
  { slug: '17', label: 'Történelmi' },
  { slug: '18', label: 'Valóságshow' },
  { slug: '1', label: 'Vígjáték' },
  { slug: '25', label: 'Western' },
  { slug: '19', label: 'Zenés' },
];

const SORT_TO_ORDER: Record<SortOption, string> = {
  friss: 'new',
  nepszeru: 'view_weekly',
  imdb: 'imdbr',
  ev: 'year',
  latogato: 'view',
  cim: 'abc',
};

interface SearchJsonEntry {
  cat_id: string | number;
  cat_name: string;
  cat_eng?: string;
  year?: string | number;
  url: string;
}

let cachedSearchEntries: SearchJsonEntry[] = [];
let cachedSearchAt = 0;

function decodeHtml(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

function toProxiedImageUrl(rawSrc: string | undefined, useProxyUrls: boolean): string {
  if (!rawSrc) return '';
  const abs = rawSrc.startsWith('http')
    ? rawSrc.replace('http://', 'https://')
    : rawSrc.startsWith('//')
    ? `https:${rawSrc}`
    : `${BASE_URL}${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
  return useProxyUrls ? `/api/image-proxy?url=${encodeURIComponent(abs)}` : abs;
}

function sanitizeSeriesSlug(rawSlug: string): string {
  const clean = rawSlug.trim().replace(/^\/+|\/+$/g, '');
  if (
    !clean ||
    clean.includes('..') ||
    clean.includes('/') ||
    clean.includes('\\') ||
    clean.includes('?') ||
    clean.includes('#') ||
    /^https?:/i.test(clean)
  ) {
    throw new Error('Érvénytelen sorozat azonosító.');
  }
  return clean;
}

async function fetchHtml(ctx: ExtractorContext, url: string, referer = `${BASE_URL}/`): Promise<string> {
  const res = await ctx.fetchHttp(url, {
    headers: {
      ...REQUEST_HEADERS,
      Referer: referer,
    },
    timeoutMs: 12000,
  });
  if (!res.ok) {
    throw new Error(`Sorozatok.net hiba (${res.status}) a következőnél: ${url}`);
  }
  return decodeHtml(res.bytes);
}

function normalizeForSearch(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function parseSeriesCards(html: string, useProxyUrls: boolean): { items: MediaItem[]; hasMore: boolean } {
  const $ = cheerio.load(html);
  const items: MediaItem[] = [];
  const seen = new Set<string>();

  $('.sorozat-lista').each((_, el) => {
    const $card = $(el);
    const link = $card.find('a.clip-link').first();
    const href = link.attr('href') || $card.find('h4.video-title a').attr('href') || '';
    const slug = href.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|\/+$/g, '');
    if (!slug || slug.includes('watch.php') || seen.has(slug)) return;
    seen.add(slug);

    const rawTitle =
      $card.find('h4.video-title a').first().text().trim() ||
      link.attr('title')?.replace(/\s*online\s*sorozat\s*$/i, '').trim() ||
      slug;

    const img = $card.find('img').first();
    const imgSrc = img.attr('data-src') || img.attr('src');
    const posterUrl = toProxiedImageUrl(imgSrc, useProxyUrls);

    const imdbRaw = $card.find('.imdb_vote').text().trim();
    const imdbMatch = imdbRaw.match(/(\d+(?:[.,]\d+)?)/);
    const imdb = imdbMatch ? imdbMatch[1].replace(',', '.') : undefined;

    const yearRaw = $card.find('.timer').text().trim();
    const yearMatch = yearRaw.match(/(19\d{2}|20\d{2})/);
    const year = yearMatch ? yearMatch[1] : undefined;

    const viewsRaw = $card.find('.watched').text().replace(/\s+/g, ' ').trim() || undefined;

    items.push({
      slug,
      source: 'sorozatok',
      title: rawTitle,
      type: 'series',
      posterUrl,
      year,
      imdb,
      viewsLabel: viewsRaw,
      url: `${BASE_URL}/${slug}`,
    });
  });

  const hasMore = Boolean(
    $('.pagination a.next').length > 0 || $('.pagination li.active').next('li').find('a').length > 0
  );

  return { items, hasMore };
}

export async function getSorozatokHomeFeedCore(ctx: ExtractorContext): Promise<{
  fresh: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
}> {
  const [freshHtml, featuredHtml, weeklyHtml] = await Promise.all([
    fetchHtml(ctx, `${BASE_URL}/channels.php?order=new`),
    fetchHtml(ctx, `${BASE_URL}/channels.php?order=featured`),
    fetchHtml(ctx, `${BASE_URL}/channels.php?order=view_weekly`),
  ]);

  return {
    fresh: parseSeriesCards(freshHtml, ctx.useProxyUrls).items.slice(0, 18),
    popularMovies: parseSeriesCards(featuredHtml, ctx.useProxyUrls).items.slice(0, 18),
    popularSeries: parseSeriesCards(weeklyHtml, ctx.useProxyUrls).items.slice(0, 18),
  };
}

export async function getSorozatokCatalogCore(
  ctx: ExtractorContext,
  params: {
    type?: 'movie' | 'series' | 'all';
    genre?: string;
    sort?: SortOption;
    page?: number;
  }
): Promise<{ items: MediaItem[]; page: number; hasMore: boolean }> {
  const page = Math.max(1, params.page || 1);
  const order = params.sort ? SORT_TO_ORDER[params.sort] || 'new' : 'new';
  const qs = new URLSearchParams({ order });
  if (params.genre && /^\d+$/.test(params.genre.trim())) {
    qs.set('cat', params.genre.trim());
  }
  if (page > 1) {
    qs.set('page', String(page));
  }

  const html = await fetchHtml(ctx, `${BASE_URL}/channels.php?${qs.toString()}`);
  const { items, hasMore } = parseSeriesCards(html, ctx.useProxyUrls);
  return { items, page, hasMore };
}

async function getCachedSearchEntries(ctx: ExtractorContext): Promise<SearchJsonEntry[]> {
  if (cachedSearchEntries.length > 0 && Date.now() - cachedSearchAt < 10 * 60 * 1000) {
    return cachedSearchEntries;
  }
  const res = await ctx.fetchHttp(`${BASE_URL}/api/search.json`, {
    headers: {
      ...REQUEST_HEADERS,
      Referer: `${BASE_URL}/`,
    },
    timeoutMs: 12000,
  });
  if (!res.ok) {
    throw new Error(`Sorozatok.net keresési adatbázis hiba (${res.status})`);
  }
  const parsed = JSON.parse(new TextDecoder('utf-8').decode(res.bytes)) as SearchJsonEntry[];
  if (Array.isArray(parsed)) {
    cachedSearchEntries = parsed;
    cachedSearchAt = Date.now();
  }
  return cachedSearchEntries;
}

export async function searchSorozatokCatalogCore(
  ctx: ExtractorContext,
  query: string
): Promise<MediaItem[]> {
  const normQuery = normalizeForSearch(query);
  if (normQuery.length < 2) return [];

  const entries = await getCachedSearchEntries(ctx);
  const terms = normQuery.split(/\s+/).filter(Boolean);

  const exactMatches: SearchJsonEntry[] = [];
  const otherMatches: SearchJsonEntry[] = [];

  for (const entry of entries) {
    const hu = normalizeForSearch(entry.cat_name || '');
    const en = normalizeForSearch(entry.cat_eng || '');
    const yr = String(entry.year || '');
    const haystack = `${hu} ${en} ${yr}`;
    if (!terms.every((t) => haystack.includes(t))) continue;

    if (hu.startsWith(normQuery) || en.startsWith(normQuery)) {
      exactMatches.push(entry);
    } else {
      otherMatches.push(entry);
    }
  }

  return [...exactMatches, ...otherMatches].slice(0, 48).map((entry) => {
    const cleanUrlSlug = String(entry.url || '').replace(/^\/+|\/+$/g, '');
    const slug = cleanUrlSlug.endsWith('-online') ? cleanUrlSlug : `${cleanUrlSlug}-online`;
    const posterRaw = entry.cat_id ? `${BASE_URL}/opt_img/c_${entry.cat_id}-220x310.jpg` : '';
    return {
      slug,
      source: 'sorozatok',
      title: entry.cat_name || cleanUrlSlug,
      originalTitle: entry.cat_eng && entry.cat_eng !== entry.cat_name ? entry.cat_eng : undefined,
      type: 'series',
      posterUrl: posterRaw ? toProxiedImageUrl(posterRaw, ctx.useProxyUrls) : '',
      year: entry.year ? String(entry.year) : undefined,
      url: `${BASE_URL}/${slug}`,
    };
  });
}

function cleanEpisodeTitle(rawTitle: string, seasonNum: number, epNum: number): string {
  const stripped = rawTitle.replace(/\s*online\s*sorozat\s*$/i, '').trim();
  const epMatch = stripped.match(/(\d+(?:-\d+)?\.\s*(?:Epiz[oó]d|r[eé]sz).*)$/i);
  if (epMatch?.[1]) return epMatch[1].trim();
  const seasonIdx = stripped.search(new RegExp(`${seasonNum}\\.\\s*[Éé]vad`, 'i'));
  if (seasonIdx >= 0) {
    return stripped
      .slice(seasonIdx)
      .replace(new RegExp(`^${seasonNum}\\.\\s*[Éé]vad\\s*`, 'i'), '')
      .trim() || `${epNum}. Epizód`;
  }
  return stripped || `${epNum}. Epizód`;
}

export async function getSorozatokDetailCore(
  ctx: ExtractorContext,
  rawSlug: string
): Promise<MediaDetail> {
  const slug = sanitizeSeriesSlug(rawSlug);
  const url = `${BASE_URL}/${slug}`;
  const html = await fetchHtml(ctx, url);
  const $ = cheerio.load(html);

  const title = $('h4.profile-user').first().text().trim() || slug;
  const originalTitle = $('.profile-location').first().text().trim() || undefined;

  const posterSrc =
    $('img[src*="/opt_img/c_"]').first().attr('src') ||
    $('meta[property="og:image"]').attr('content');
  const posterUrl = toProxiedImageUrl(posterSrc, ctx.useProxyUrls);

  let description = '';
  let year: string | undefined;
  let imdbUrl: string | undefined;
  const genres: GenreOption[] = [];
  const seenGenres = new Set<string>();

  $('#panel-profile .panel-body p').each((_, el) => {
    const $p = $(el);
    const text = $p.text().replace(/\s+/g, ' ').trim();
    if (!text) return;

    if (/^IMDB:/i.test(text)) {
      const link = $p.find('a').attr('href');
      if (link && link.startsWith('http')) imdbUrl = link;
      const ratingMatch = text.match(/(\d+(?:[.,]\d+)?)/);
      if (ratingMatch) {
        // usually says LINK, skip unless numeric
      }
    } else if (/^Év:/i.test(text)) {
      const ym = text.match(/(19\d{2}|20\d{2})/);
      if (ym) year = ym[1];
    } else if (/^Kategória:/i.test(text)) {
      $p.find('a[href*="channels.php"]').each((__, aEl) => {
        const href = $(aEl).attr('href') || '';
        const catMatch = href.match(/cat=(\d+)/);
        const label = $(aEl).text().trim();
        const catId = catMatch?.[1] || label;
        if (label && !seenGenres.has(catId)) {
          seenGenres.add(catId);
          genres.push({
            slug: catId,
            label: label.charAt(0).toUpperCase() + label.slice(1),
          });
        }
      });
    } else if (/^Tartalom:/i.test(text)) {
      description = text.replace(/^Tartalom:\s*/i, '').trim();
    }
  });

  if (!description) {
    description = $('meta[name="description"]').attr('content')?.trim() || '';
  }

  const totalViews = $('.profile-stat-count').first().text().replace(/\s+/g, ' ').trim() || undefined;

  const episodesBySeason: Record<number, EpisodeItem[]> = {};
  const seasonSet = new Set<number>();

  $('h3.loop-heading').each((idx, el) => {
    const headingText = $(el).text().trim();
    const sMatch = headingText.match(/(\d+)\.\s*[Éé]vad/i);
    const seasonNum = sMatch ? Number.parseInt(sMatch[1], 10) : idx + 1;
    const container = $(el).nextAll('.loop-content').first();
    const eps: EpisodeItem[] = [];
    const seenEpUrls = new Set<string>();

    container.find('.video').each((epIdx, vEl) => {
      const $v = $(vEl);
      const rawHref =
        $v.find('h4.video-title a').attr('href') || $v.find('a.clip-link').attr('href') || '';
      if (!rawHref) return;
      const epUrl = rawHref.startsWith('http')
        ? rawHref
        : `${BASE_URL}${rawHref.startsWith('/') ? '' : '/'}${rawHref}`;
      if (seenEpUrls.has(epUrl)) return;
      seenEpUrls.add(epUrl);

      const rawEpTitle =
        $v.find('h4.video-title a').text().trim() ||
        $v.find('a.clip-link').attr('title') ||
        `${epIdx + 1}. Epizód`;
      const epMatch = rawEpTitle.match(/(\d+)(?:-\d+)?\.\s*(?:Epiz[oó]d|r[eé]sz)/i);
      const epNum = epMatch ? Number.parseInt(epMatch[1], 10) : epIdx + 1;

      eps.push({
        season: seasonNum,
        episode: epNum,
        title: cleanEpisodeTitle(rawEpTitle, seasonNum, epNum),
        url: epUrl,
      });
    });

    if (eps.length > 0) {
      eps.sort((a, b) => a.episode - b.episode);
      seasonSet.add(seasonNum);
      episodesBySeason[seasonNum] = eps;
    }
  });

  const seasons = Array.from(seasonSet).sort((a, b) => a - b);

  return {
    slug,
    source: 'sorozatok',
    title,
    originalTitle: originalTitle && originalTitle !== title ? originalTitle : undefined,
    type: 'series',
    posterUrl,
    year,
    description,
    genres,
    cast: [],
    totalViews,
    imdbUrl,
    seasons,
    episodesBySeason,
    related: [],
    url,
  };
}

export async function getSorozatokSeasonEpisodesCore(
  ctx: ExtractorContext,
  slug: string,
  season: number
): Promise<EpisodeItem[]> {
  const detail = await getSorozatokDetailCore(ctx, slug);
  return detail.episodesBySeason[season] || [];
}

function isAllowedSorozatokWatchUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      (parsed.hostname === 'sorozatok.net' || parsed.hostname.endsWith('.sorozatok.net'))
    );
  } catch {
    return false;
  }
}

function extractEmbedFromWatchHtml(html: string): string | undefined {
  const $ = cheerio.load(html);
  const iframeSrc =
    $('iframe.video-player').first().attr('src') ||
    $('#video-setup iframe').first().attr('src') ||
    $('iframe[src*="embed.php"]').first().attr('src');
  if (iframeSrc) {
    return iframeSrc.startsWith('//')
      ? `https:${iframeSrc}`
      : iframeSrc.startsWith('http')
      ? iframeSrc
      : `${BASE_URL}${iframeSrc.startsWith('/') ? '' : '/'}${iframeSrc}`;
  }
  return undefined;
}

export async function resolveSorozatokMediaVideoCore(
  ctx: ExtractorContext,
  params: {
    slug?: string;
    season?: number;
    episode?: number;
    episodeUrl?: string;
    embedUrl?: string;
  }
): Promise<ResolvedVideo> {
  if (params.embedUrl) {
    const extracted = await resolveVideoFromEmbedCore(ctx, params.embedUrl, `${BASE_URL}/`);
    return {
      ...extracted,
      mirrors: [{ label: 'Forrás 1', url: params.embedUrl, provider: extracted.provider }],
    };
  }

  let watchUrl = params.episodeUrl && isAllowedSorozatokWatchUrl(params.episodeUrl)
    ? params.episodeUrl
    : '';
  let fallbackPoster: string | undefined;
  let seriesTitle = 'Sorozat videó';

  if (!watchUrl && params.slug) {
    const detail = await getSorozatokDetailCore(ctx, params.slug);
    seriesTitle = detail.title;
    fallbackPoster = detail.posterUrl;
    const targetSeason = params.season || detail.seasons[0] || 1;
    const eps = detail.episodesBySeason[targetSeason] || [];
    const matched =
      (params.episode ? eps.find((e) => e.episode === params.episode) : undefined) || eps[0];
    if (matched?.url) {
      watchUrl = matched.url;
    }
  }

  if (!watchUrl) {
    throw new Error('Nem található lejátszható epizód ehhez a sorozathoz.');
  }

  const watchHtml = await fetchHtml(ctx, watchUrl);
  const watchTitle =
    cheerio.load(watchHtml)('h1').first().text().trim() || seriesTitle;
  const embedPhpUrl = extractEmbedFromWatchHtml(watchHtml);
  if (!embedPhpUrl) {
    throw new Error('Nem található videó beágyazás ezen az epizódlapon.');
  }

  const embedRes = await ctx.fetchHttp(embedPhpUrl, {
    headers: {
      ...REQUEST_HEADERS,
      Referer: watchUrl,
    },
    timeoutMs: 12000,
  });
  if (!embedRes.ok) {
    throw new Error(`Sorozatok.net hiba (${embedRes.status}) a beágyazási lapnál.`);
  }
  const embedCookies = embedRes.setCookies
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
  const embedHtml = decodeHtml(embedRes.bytes);
  const $e = cheerio.load(embedHtml);
  const goHref =
    $e('a[href*="go.php"]').first().attr('href') ||
    embedHtml.match(/\/go\.php\?[^"'\s<>]+/)?.[0];

  let targetHostUrl = '';
  if (goHref) {
    const goUrl = new URL(goHref, embedPhpUrl).toString();
    const goRes = await ctx.fetchHttp(goUrl, {
      headers: {
        ...REQUEST_HEADERS,
        Referer: embedPhpUrl,
        ...(embedCookies ? { Cookie: embedCookies } : {}),
      },
      timeoutMs: 12000,
      manualRedirect: true,
    });
    if (goRes.location) {
      targetHostUrl = new URL(goRes.location, goUrl).toString();
    } else if (goRes.finalUrl && !goRes.finalUrl.includes('go.php')) {
      targetHostUrl = goRes.finalUrl;
    } else if (goRes.bytes.length > 0) {
      const goHtml = decodeHtml(goRes.bytes);
      const metaOrJsRedir =
        goHtml.match(/http-equiv=["']refresh["'][^>]+url=([^"'\s>]+)/i)?.[1] ||
        goHtml.match(/(?:window\.)?location(?:\.href\s*=\s*|\.replace\s*\()\s*['"](https?:\/\/[^'"]+)['"]/i)?.[1] ||
        cheerio.load(goHtml)('iframe[src]').first().attr('src');
      if (metaOrJsRedir) {
        targetHostUrl = new URL(metaOrJsRedir.trim(), goUrl).toString();
      }
    }
  }

  // Fallback if embed.php contains a direct external iframe/link instead of go.php
  if (!targetHostUrl) {
    const directIframe = $e('iframe[src]').first().attr('src');
    if (directIframe) {
      targetHostUrl = new URL(directIframe.trim(), embedPhpUrl).toString();
    }
  }

  if (!targetHostUrl) {
    throw new Error('Nem sikerült követni a külső videóátirányítást.');
  }

  const resolved = await resolveVideoFromEmbedCore(ctx, targetHostUrl, embedPhpUrl);
  return {
    ...resolved,
    title: resolved.title && resolved.title !== 'Külső lejátszó' ? resolved.title : watchTitle,
    posterUrl: resolved.posterUrl || fallbackPoster,
    mirrors: [
      {
        label: 'Fő forrás',
        url: resolved.embedUrl || targetHostUrl,
        provider: resolved.provider,
      },
    ],
  };
}
