import * as cheerio from 'cheerio';
import type {
  EpisodeItem,
  GenreOption,
  MediaDetail,
  MediaItem,
  MediaType,
  SortOption,
} from '../types';
import {
  resolveVideoFromEmbedCore,
  type ExtractedVideo,
  type ExtractorContext,
} from './videaExtractorCore';

const BASE_URL = 'https://jobbmintatv.pro';
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';

export const GENRES: GenreOption[] = [
  { slug: 'akcio', label: 'Akció' },
  { slug: 'vigjatek', label: 'Vígjáték' },
  { slug: 'drama', label: 'Dráma' },
  { slug: 'thriller', label: 'Thriller' },
  { slug: 'kaland', label: 'Kaland' },
  { slug: 'sci-fi', label: 'Sci-Fi' },
  { slug: 'horror', label: 'Horror' },
  { slug: 'romantikus', label: 'Romantikus' },
  { slug: 'animacio', label: 'Animáció' },
  { slug: 'anime', label: 'Anime' },
  { slug: 'csaladi', label: 'Családi' },
  { slug: 'bunugyi', label: 'Bűnügyi' },
  { slug: 'fantasy', label: 'Fantasy' },
  { slug: 'misztikus', label: 'Misztikus' },
  { slug: 'haborus', label: 'Háborús' },
  { slug: 'tortenelni', label: 'Történelmi' },
  { slug: 'dokumentum', label: 'Dokumentum' },
  { slug: 'eletrajzi', label: 'Életrajzi' },
  { slug: 'musical', label: 'Musical' },
  { slug: 'sport', label: 'Sport' },
  { slug: 'zene', label: 'Zene' },
  { slug: 'western', label: 'Western' },
  { slug: 'rovidfilm', label: 'Rövidfilm' },
  { slug: 'karacsonyi', label: 'Karácsonyi' },
  { slug: 'valosagshow', label: 'Valóságshow' },
  { slug: 'torok', label: 'Török' },
  { slug: 'feliratos', label: 'Feliratos' },
];

const SORT_MAP: Record<SortOption, string> = {
  friss: '1',
  imdb: '2',
  ev: '3',
  latogato: '4',
  nepszeru: '5',
  cim: '0',
};

function normalizeMediaUrl(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('/')) return `${BASE_URL}${trimmed}`;
  if (trimmed.startsWith('http://')) return trimmed.replace('http://', 'https://');
  return trimmed;
}

function toBigPoster(src: string): string {
  const full = normalizeMediaUrl(src);
  return full.replace('_lit.jpg', '_big.jpg').replace('_mid.jpg', '_big.jpg');
}

function toPosterUrl(src: string, useProxyUrls: boolean): string {
  const big = toBigPoster(src);
  if (!big) return '';
  return useProxyUrls ? `/api/image-proxy?url=${encodeURIComponent(big)}` : big;
}

const ISO_8859_2_MAP: Record<string, number> = {
  '\u00a0': 0xa0, '\u0104': 0xa1, '\u02d8': 0xa2, '\u0141': 0xa3, '\u00a4': 0xa4, '\u013d': 0xa5,
  '\u015a': 0xa6, '\u00a7': 0xa7, '\u00a8': 0xa8, '\u0160': 0xa9, '\u015e': 0xaa, '\u0164': 0xab,
  '\u0179': 0xac, '\u00ad': 0xad, '\u017d': 0xae, '\u017b': 0xaf,
  '\u00b0': 0xb0, '\u0105': 0xb1, '\u02db': 0xb2, '\u0142': 0xb3, '\u00b4': 0xb4, '\u013e': 0xb5,
  '\u015b': 0xb6, '\u02c7': 0xb7, '\u00b8': 0xb8, '\u0161': 0xb9, '\u015f': 0xba, '\u0165': 0xbb,
  '\u017a': 0xbc, '\u02dd': 0xbd, '\u017e': 0xbe, '\u017c': 0xbf,
  '\u0154': 0xc0, '\u00c1': 0xc1, '\u00c2': 0xc2, '\u0102': 0xc3, '\u00c4': 0xc4, '\u0139': 0xc5,
  '\u0106': 0xc6, '\u00c7': 0xc7, '\u010c': 0xc8, '\u00c9': 0xc9, '\u0118': 0xca, '\u00cb': 0xcb,
  '\u011a': 0xcc, '\u00cd': 0xcd, '\u00ce': 0xce, '\u010e': 0xcf,
  '\u0110': 0xd0, '\u0143': 0xd1, '\u0147': 0xd2, '\u00d3': 0xd3, '\u00d4': 0xd4, '\u0150': 0xd5,
  '\u00d6': 0xd6, '\u00d7': 0xd7, '\u0158': 0xd8, '\u016e': 0xd9, '\u00da': 0xda, '\u0170': 0xdb,
  '\u00dc': 0xdc, '\u00dd': 0xdd, '\u0162': 0xde, '\u00df': 0xdf,
  '\u0155': 0xe0, '\u00e1': 0xe1, '\u00e2': 0xe2, '\u0103': 0xe3, '\u00e4': 0xe4, '\u013a': 0xe5,
  '\u0107': 0xe6, '\u00e7': 0xe7, '\u010d': 0xe8, '\u00e9': 0xe9, '\u0119': 0xea, '\u00eb': 0xeb,
  '\u011b': 0xec, '\u00ed': 0xed, '\u00ee': 0xee, '\u010f': 0xef,
  '\u0111': 0xf0, '\u0144': 0xf1, '\u0148': 0xf2, '\u00f3': 0xf3, '\u00f4': 0xf4, '\u0151': 0xf5,
  '\u00f6': 0xf6, '\u00f7': 0xf7, '\u0159': 0xf8, '\u016f': 0xf9, '\u00fa': 0xfa, '\u0171': 0xfb,
  '\u00fc': 0xfc, '\u00fd': 0xfd, '\u0163': 0xfe, '\u02d9': 0xff,
};

function encodeIso88592(input: string): string {
  const normalized = input.normalize('NFC');
  let out = '';
  for (const ch of normalized) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      (code >= 0x30 && code <= 0x39) ||
      ch === '-' ||
      ch === '_' ||
      ch === '.' ||
      ch === '~'
    ) {
      out += ch;
    } else if (code < 0x80) {
      out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
    } else if (ISO_8859_2_MAP[ch] !== undefined) {
      out += `%${ISO_8859_2_MAP[ch].toString(16).toUpperCase().padStart(2, '0')}`;
    } else {
      out += encodeURIComponent(ch);
    }
  }
  return out;
}

function stripDiacritics(input: string): string {
  return input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function extractSlug(href?: string): string {
  if (!href) return '';
  const match = href.match(/\/online\/([^/?#]+)/);
  if (!match?.[1]) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function encodeSlugPath(slug: string): string {
  return encodeURIComponent(slug)
    .replace(/%2C/gi, ',')
    .replace(/%3A/gi, ':')
    .replace(/%21/gi, '!')
    .replace(/%28/gi, '(')
    .replace(/%29/gi, ')')
    .replace(/%27/gi, "'")
    .replace(/%2A/gi, '*')
    .replace(/%2B/gi, '+');
}

async function fetchHtml(ctx: ExtractorContext, pathOrUrl: string): Promise<string> {
  const target = pathOrUrl.startsWith('http') ? pathOrUrl : `${BASE_URL}${pathOrUrl}`;
  const res = await ctx.fetchHttp(target, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,*/*',
      'Accept-Language': 'hu-HU,hu;q=0.9,en;q=0.8',
    },
    timeoutMs: 12000,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${target}`);
  }
  if (res.contentType.toLowerCase().includes('utf-8')) {
    return new TextDecoder('utf-8').decode(res.bytes);
  }
  try {
    return new TextDecoder('iso-8859-2').decode(res.bytes);
  } catch {
    return new TextDecoder('utf-8').decode(res.bytes);
  }
}

function parseMetaSpan(text: string): {
  addedLabel?: string;
  viewsLabel?: string;
  imdb?: string;
  year?: string;
  subtitled: boolean;
} {
  const imdbMatch = text.match(/\[imdb:\s*([0-9.]+)\]/i);
  const yearMatch = text.match(/\b(19\d{2}|20\d{2})\b/);
  const subtitled = /feliratos/i.test(text);
  const viewsMatch = text.match(/([\d\s]+megtekintés)/i);

  let addedLabel: string | undefined;
  const beforeImdb = text.split('[imdb')[0]?.trim();
  if (beforeImdb && !/megtekintés/i.test(beforeImdb)) {
    addedLabel = beforeImdb;
  }

  return {
    addedLabel,
    viewsLabel: viewsMatch?.[1]?.trim(),
    imdb: imdbMatch?.[1] && imdbMatch[1] !== '0' ? imdbMatch[1] : undefined,
    year: yearMatch?.[1],
    subtitled,
  };
}

function parseCatalogGrid(
  html: string,
  useProxyUrls: boolean,
  forcedType?: MediaType
): MediaItem[] {
  const $ = cheerio.load(html);
  const items: MediaItem[] = [];
  const seen = new Set<string>();

  $('#eltesz_lista .eltesz_lista_bor').each((_, el) => {
    const $el = $(el);
    const $a = $el.find('a.kocka').first();
    const href = $a.attr('href') || '';
    const slug = extractSlug(href);
    if (!slug || seen.has(slug)) return;
    seen.add(slug);

    const imgSrc = $a.find('img').attr('src') || '';
    const title =
      $a.find('.cimk').text().trim() ||
      $a.find('img').attr('alt')?.trim() ||
      slug.replace(/_/g, ' ');
    const metaText = $el.find('.egyebekk').text().trim();
    const meta = parseMetaSpan(metaText);

    items.push({
      slug,
      title,
      type: forcedType || 'movie',
      posterUrl: toPosterUrl(imgSrc, useProxyUrls),
      year: meta.year,
      imdb: meta.imdb,
      subtitled: meta.subtitled,
      addedLabel: meta.addedLabel,
      url: normalizeMediaUrl(href),
    });
  });

  if (items.length === 0) {
    $('a.fckall, #tartalom > a[href*="/online/"]').each((_, el) => {
      const $a = $(el);
      const href = $a.attr('href') || '';
      const slug = extractSlug(href);
      if (!slug || seen.has(slug)) return;
      seen.add(slug);

      const $div = $a.find('div').first();
      const style = ($div.attr('style') || '').toLowerCase();
      const inferredType: MediaType =
        forcedType || (style.includes('#e5e5e5') ? 'movie' : 'series');
      const $img = $a.find('img').first();
      const title =
        $img.attr('alt')?.trim() ||
        $a.find('b').first().attr('title')?.trim() ||
        $a.find('b').first().text().trim() ||
        slug.replace(/_/g, ' ');
      const spanText = $a.find('span').text().trim();
      const meta = parseMetaSpan(spanText);

      const rawHtml = $div.html() || '';
      const parts = rawHtml.split(/<br\s*\/?>/i);
      const originalTitle = parts[1] ? cheerio.load(parts[1]).text().trim() : undefined;

      items.push({
        slug,
        title,
        originalTitle: originalTitle && originalTitle !== title ? originalTitle : undefined,
        type: inferredType,
        posterUrl: toPosterUrl($img.attr('src') || '', useProxyUrls),
        year: meta.year,
        imdb: meta.imdb,
        subtitled: meta.subtitled,
        addedLabel: meta.addedLabel,
        viewsLabel: meta.viewsLabel,
        url: normalizeMediaUrl(href),
      });
    });
  }

  return items;
}

export async function getHomeFeedCore(ctx: ExtractorContext): Promise<{
  fresh: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
}> {
  const [freshHtml, popMoviesHtml, popSeriesHtml] = await Promise.all([
    fetchHtml(ctx, '/ajax.php?kat=friss'),
    fetchHtml(ctx, '/filmek/5/1/'),
    fetchHtml(ctx, '/sorozatok/5/1/'),
  ]);

  return {
    fresh: parseCatalogGrid(freshHtml, ctx.useProxyUrls).slice(0, 24),
    popularMovies: parseCatalogGrid(popMoviesHtml, ctx.useProxyUrls, 'movie').slice(0, 24),
    popularSeries: parseCatalogGrid(popSeriesHtml, ctx.useProxyUrls, 'series').slice(0, 24),
  };
}

export async function getCatalogCore(
  ctx: ExtractorContext,
  params: {
    type: 'movie' | 'series' | 'all';
    genre?: string;
    sort?: SortOption;
    page?: number;
  }
): Promise<{ items: MediaItem[]; page: number; hasMore: boolean }> {
  const section =
    params.type === 'movie' ? 'filmek' : params.type === 'series' ? 'sorozatok' : 'mind';
  const sortCode = SORT_MAP[params.sort || 'friss'] || '1';
  const page = Math.max(1, params.page || 1);
  const genreSlug = params.genre ? encodeURIComponent(params.genre.trim()) : '';

  const path = genreSlug
    ? `/${section}/${sortCode}/${page}/${genreSlug}/////`
    : `/${section}/${sortCode}/${page}/`;

  const html = await fetchHtml(ctx, path);
  const forcedType = params.type === 'all' ? undefined : params.type;
  const items = parseCatalogGrid(html, ctx.useProxyUrls, forcedType);

  return {
    items,
    page,
    hasMore: items.length >= 20,
  };
}

function parseSearchResultsHtml(
  html: string,
  typeFilter: 'all' | 'movie' | 'series',
  useProxyUrls: boolean,
  seen: Set<string>,
  results: MediaItem[]
) {
  const $ = cheerio.load(html);
  $('a[href*="/online/"]').each((_, el) => {
    const $a = $(el);
    const href = $a.attr('href') || '';
    const slug = extractSlug(href);
    if (!slug || seen.has(slug)) return;
    seen.add(slug);

    const $div = $a.find('div').first();
    const style = ($div.attr('style') || '').toLowerCase();
    const itemType: MediaType = style.includes('#e5e5e5') ? 'movie' : 'series';
    if (typeFilter !== 'all' && itemType !== typeFilter) return;

    const $img = $a.find('img').first();
    const title =
      $img.attr('alt')?.trim() ||
      $a.find('b').first().attr('title')?.trim() ||
      $a.find('b').first().text().trim() ||
      $a.text().trim() ||
      slug.replace(/_/g, ' ');

    const rawHtml = $div.html() || '';
    const parts = rawHtml.split(/<br\s*\/?>/i);
    const originalTitle = parts[1] ? cheerio.load(parts[1]).text().trim() : undefined;
    const spanText = $a.find('span').text().trim();
    const meta = parseMetaSpan(spanText);
    const imgSrc = $img.attr('src') || `${BASE_URL}/borito/sorozat/${slug}_big.jpg`;

    results.push({
      slug,
      title,
      originalTitle: originalTitle && originalTitle !== title ? originalTitle : undefined,
      type: itemType,
      posterUrl: toPosterUrl(imgSrc, useProxyUrls),
      year: meta.year,
      imdb: meta.imdb,
      subtitled: meta.subtitled,
      viewsLabel: meta.viewsLabel,
      url: normalizeMediaUrl(href),
    });
  });
}

export async function searchCatalogCore(
  ctx: ExtractorContext,
  query: string,
  typeFilter: 'all' | 'movie' | 'series' = 'all'
): Promise<MediaItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const results: MediaItem[] = [];
  const seen = new Set<string>();
  const latin2Query = encodeIso88592(trimmed);

  const html = await fetchHtml(ctx, `/ajax.php?keres2=${latin2Query}`);
  parseSearchResultsHtml(html, typeFilter, ctx.useProxyUrls, seen, results);

  if (results.length === 0) {
    const quickHtml = await fetchHtml(ctx, `/ajax.php?keres=${latin2Query}`);
    parseSearchResultsHtml(quickHtml, typeFilter, ctx.useProxyUrls, seen, results);
  }

  const asciiQuery = stripDiacritics(trimmed);
  if (results.length === 0 && asciiQuery !== trimmed) {
    const asciiHtml = await fetchHtml(ctx, `/ajax.php?keres2=${encodeURIComponent(asciiQuery)}`);
    parseSearchResultsHtml(asciiHtml, typeFilter, ctx.useProxyUrls, seen, results);
  }

  return results.slice(0, 100);
}

function parseEpisodesFromHtml(html: string, seasonNum: number, slug: string): EpisodeItem[] {
  const $ = cheerio.load(html);
  const episodes: EpisodeItem[] = [];
  const seen = new Set<number>();
  const targetSlugLower = slug.toLowerCase();

  $(`a[href*="_evad/"][href*="_resz"]`).each((_, el) => {
    const $a = $(el);
    const href = $a.attr('href') || '';
    const linkSlug = extractSlug(href);
    if (linkSlug && linkSlug.toLowerCase() !== targetSlugLower) return;

    const match = href.match(/\/(\d+)_evad\/(\d+)_resz/);
    if (!match) return;
    const s = Number.parseInt(match[1], 10);
    const ep = Number.parseInt(match[2], 10);
    if (s !== seasonNum || seen.has(ep)) return;
    seen.add(ep);

    episodes.push({
      season: s,
      episode: ep,
      title: `${ep}. rész`,
      url: normalizeMediaUrl(href),
    });
  });

  if (episodes.length === 0) {
    episodes.push({
      season: seasonNum,
      episode: 1,
      title: '1. rész',
      url: `${BASE_URL}/online/${encodeSlugPath(slug)}/${seasonNum}_evad/1_resz/`,
    });
  }

  episodes.sort((a, b) => a.episode - b.episode);
  return episodes;
}

export async function getSeasonEpisodesCore(
  ctx: ExtractorContext,
  slug: string,
  season: number
): Promise<EpisodeItem[]> {
  const html = await fetchHtml(ctx, `/online/${encodeSlugPath(slug)}/${season}_evad/`);
  return parseEpisodesFromHtml(html, season, slug);
}

export async function getMediaDetailCore(
  ctx: ExtractorContext,
  slug: string
): Promise<MediaDetail> {
  const html = await fetchHtml(ctx, `/online/${encodeSlugPath(slug)}/`);
  const $ = cheerio.load(html);

  const isMoviePage = $('#sorozat_adatlap_film').length > 0 || $('#main_video').length > 0;
  const $infoRoot =
    $('#sorozat_adatlap_film').length > 0 ? $('#sorozat_adatlap_film') : $('#sorozat_adatlap');

  const headings = $infoRoot.find('h1');
  const title = headings.eq(0).text().trim() || slug.replace(/_/g, ' ');
  const originalTitle = headings.eq(1).text().trim() || undefined;
  const description = $infoRoot.find('p').first().text().trim() || 'Nincs elérhető leírás.';

  const posterSrc =
    $('#sorozat_borito img, #sorozat_borito_film img').first().attr('src') ||
    `${BASE_URL}/borito/sorozat/${slug}_big.jpg`;

  const seasonNums = new Set<number>();
  $('#navigacio2 .evadoks, #navigacio2 .aktiv_evads, #navigacio3 .evadok, #navigacio3 .aktiv_evad').each(
    (_, el) => {
      const href = $(el).attr('href') || '';
      const m = href.match(/\/(\d+)_evad/);
      if (m) seasonNums.add(Number.parseInt(m[1], 10));
      const evadAttr = $(el).attr('evad');
      if (evadAttr) {
        const n = Number.parseInt(evadAttr, 10);
        if (Number.isFinite(n) && n > 0) seasonNums.add(n);
      }
    }
  );
  const seasons = Array.from(seasonNums).sort((a, b) => a - b);
  const type: MediaType = seasons.length > 0 || !isMoviePage ? 'series' : 'movie';

  let year: string | undefined;
  let ageRating: string | undefined;
  let currentViewers: string | undefined;
  let totalViews: string | undefined;
  let updatedLabel: string | undefined;
  let imdb: string | undefined;
  let imdbUrl: string | undefined;
  const genres: GenreOption[] = [];
  const cast: string[] = [];
  let director: string | undefined;

  $('#adatlap_menu .adatl > div').each((_, el) => {
    const text = $(el).text().trim();
    if (text.startsWith('Évjárat:')) year = $(el).find('b').text().trim();
    else if (text.startsWith('Korhatár:')) ageRating = $(el).find('b').text().trim();
    else if (text.startsWith('Jelenleg nézik:')) currentViewers = $(el).find('b').text().trim();
    else if (text.startsWith('Látták:')) totalViews = $(el).find('b').text().trim();
    else if (text.startsWith('Frissítve:')) updatedLabel = $(el).find('b').text().trim();
    else if (text.includes('IMDb:')) {
      const m = text.match(/IMDb:\s*([0-9.]+)/i);
      if (m?.[1] && m[1] !== '0') imdb = m[1];
      imdbUrl = $(el).find('a').attr('href');
    }
  });

  $('#adatlap_menu .szin a').each((_, el) => {
    const label = $(el).text().trim();
    const href = $(el).attr('href') || '';
    const slugMatch = href.match(/\/([^/]+)\/?$/);
    if (label) {
      genres.push({ slug: slugMatch?.[1] || label.toLowerCase(), label });
    }
  });

  $('#adatlap_menu .adatl2 a[href*="/rendezo/"]').each((_, el) => {
    if (!director) director = $(el).text().trim();
  });
  $('#adatlap_menu .adatl2 a[href*="/szinesz/"]').each((_, el) => {
    const name = $(el).text().trim();
    if (name && cast.length < 12) cast.push(name);
  });

  const related: MediaItem[] = [];
  const relSeen = new Set<string>();
  $('.ajanlott .ajanlottdiv a').each((_, el) => {
    const $a = $(el);
    const href = $a.attr('href') || '';
    const rSlug = extractSlug(href);
    if (!rSlug || relSeen.has(rSlug)) return;
    relSeen.add(rSlug);

    const rImg = $a.find('img').attr('src') || '';
    const rTitle =
      $a.find('span').text().trim() ||
      $a.find('img').attr('alt')?.trim() ||
      rSlug.replace(/_/g, ' ');
    related.push({
      slug: rSlug,
      title: rTitle,
      type,
      posterUrl: toPosterUrl(rImg, ctx.useProxyUrls),
      url: normalizeMediaUrl(href),
    });
  });

  const episodesBySeason: Record<number, EpisodeItem[]> = {};
  if (type === 'series' && seasons.length > 0) {
    try {
      episodesBySeason[seasons[0]] = await getSeasonEpisodesCore(ctx, slug, seasons[0]);
    } catch {
      episodesBySeason[seasons[0]] = [];
    }
  }

  return {
    slug,
    title,
    originalTitle: originalTitle && originalTitle !== title ? originalTitle : undefined,
    type,
    posterUrl: toPosterUrl(posterSrc, ctx.useProxyUrls),
    year,
    imdb,
    url: `${BASE_URL}/online/${encodeSlugPath(slug)}/`,
    description,
    genres,
    director,
    cast,
    ageRating,
    currentViewers,
    totalViews,
    updatedLabel,
    imdbUrl,
    seasons,
    episodesBySeason,
    related: related.slice(0, 12),
  };
}

function classifyMirrorProvider(url: string): { provider: string; defaultLabel: string; primaryLabel: string } {
  const lower = url.toLowerCase();
  if (lower.includes('videa.hu') || lower.includes('videopark.top')) {
    return { provider: 'videa', defaultLabel: 'Videa tükör', primaryLabel: 'Videa (Elsődleges)' };
  }
  if (lower.includes('indavideo.hu')) {
    return { provider: 'indavideo', defaultLabel: 'Indavideo tükör', primaryLabel: 'Indavideo (Elsődleges)' };
  }
  if (lower.includes('ok.ru') || lower.includes('odnoklassniki.ru')) {
    return { provider: 'okru', defaultLabel: 'OK.ru tükör', primaryLabel: 'OK.ru (Elsődleges)' };
  }
  if (lower.includes('vk.ru') || lower.includes('vk.com') || lower.includes('vkvideo.ru')) {
    return { provider: 'vk', defaultLabel: 'VK Video tükör', primaryLabel: 'VK Video (Elsődleges)' };
  }
  if (lower.includes('vidara.') || lower.includes('vabiou.')) {
    return { provider: 'vidara', defaultLabel: 'Vidara tükör', primaryLabel: 'Vidara (Elsődleges)' };
  }
  if (lower.includes('voe.')) {
    return { provider: 'voe', defaultLabel: 'VOE tükör', primaryLabel: 'VOE (Elsődleges)' };
  }
  if (lower.includes('youtube.com/embed') || lower.includes('youtube-nocookie.com/embed')) {
    return { provider: 'youtube', defaultLabel: 'YouTube lejátszó', primaryLabel: 'YouTube (Elsődleges)' };
  }
  return { provider: 'külső', defaultLabel: 'Alternatív tükör', primaryLabel: 'Elsődleges lejátszó' };
}

function isNonVideoIframeUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('facebook.com/plugins') ||
    lower.includes('doubleclick.net') ||
    lower.includes('googlesyndication') ||
    lower.includes('googletagmanager') ||
    lower.includes('google.com/recaptcha') ||
    lower.includes('hcaptcha.com') ||
    lower.includes('disqus.com') ||
    lower.includes('gemius.') ||
    lower.includes('inmobi.com') ||
    lower.includes('consent') ||
    lower.startsWith('javascript:') ||
    lower === 'about:blank'
  );
}

export async function resolveMediaVideoCore(
  ctx: ExtractorContext,
  params: {
    slug?: string;
    season?: number;
    episode?: number;
    embedUrl?: string;
  }
): Promise<
  ExtractedVideo & {
    mirrors: { label: string; url: string; provider: string }[];
    trailerYoutubeId?: string;
  }
> {
  if (params.embedUrl) {
    const extracted = await resolveVideoFromEmbedCore(ctx, params.embedUrl);
    return { ...extracted, mirrors: [] };
  }

  if (!params.slug) {
    throw new Error('Missing slug or embedUrl');
  }

  const encodedSlug = encodeSlugPath(params.slug);
  const targetPath =
    params.season && params.episode
      ? `/online/${encodedSlug}/${params.season}_evad/${params.episode}_resz/`
      : `/online/${encodedSlug}/`;

  const html = await fetchHtml(ctx, targetPath);
  const $ = cheerio.load(html);

  const mirrors: { label: string; url: string; provider: string }[] = [];
  const seenUrls = new Set<string>();

  const addMirror = (rawUrl: string, label?: string) => {
    const url = normalizeMediaUrl(rawUrl);
    if (!url || seenUrls.has(url) || isNonVideoIframeUrl(url)) return;
    seenUrls.add(url);
    const info = classifyMirrorProvider(url);
    mirrors.push({ label: label || info.defaultLabel, url, provider: info.provider });
  };

  const primaryIframeSrc = $('#video iframe, #main_video iframe').first().attr('src') ||
    $('#video iframe, #main_video iframe').first().attr('data-src');
  if (primaryIframeSrc) {
    const normalizedPrimary = normalizeMediaUrl(primaryIframeSrc);
    addMirror(normalizedPrimary, classifyMirrorProvider(normalizedPrimary).primaryLabel);
  }

  $('#video iframe, #main_video iframe, #tartalom iframe, iframe').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    if (!src) return;
    const insideVideoContainer = $(el).closest('#video, #main_video').length > 0;
    if (
      insideVideoContainer ||
      src.includes('videa.hu') ||
      src.includes('videopark.top') ||
      src.includes('indavideo.hu') ||
      src.includes('ok.ru') ||
      src.includes('odnoklassniki.ru') ||
      src.includes('vk.ru') ||
      src.includes('vk.com') ||
      src.includes('vkvideo.ru') ||
      src.includes('vidara.') ||
      src.includes('vabiou.') ||
      src.includes('voe.') ||
      src.includes('youtube.com/embed') ||
      src.includes('youtube-nocookie.com/embed') ||
      src.includes('/player') ||
      src.includes('/embed') ||
      /\/e\/[A-Za-z0-9_-]+/.test(src)
    ) {
      addMirror(src);
    }
  });

  const videaMatches = html.match(/https?:\/\/videa\.hu\/player\?[^"'\s<>]+/gi) || [];
  videaMatches.forEach((u, idx) => addMirror(u, `Videa #${idx + 1}`));

  const videoBlockHtml = ($('#video').html() || '') + '\n' + ($('#main_video').html() || '');
  const extraEmbedMatches =
    videoBlockHtml.match(
      /(?:https?:)?\/\/(?:ok\.ru\/videoembed\/|embed\.indavideo\.hu\/player\/video\/|vk(?:video)?\.(?:ru|com)\/video_ext\.php\?|videopark\.top\/|vidara\.(?:to|so)\/e\/|vabiou\.com\/e\/|voe\.sx\/e\/)[^"'\s<>)]+/gi
    ) || [];
  extraEmbedMatches.forEach((u) => addMirror(u));

  const ytMatch = html.match(
    /(?:youtube\.com|youtube-nocookie\.com)\/embed\/([A-Za-z0-9_-]{6,})/
  );
  const trailerYoutubeId = ytMatch?.[1];

  const priority = (p: string) =>
    p === 'videa'
      ? 0
      : p === 'indavideo'
      ? 1
      : p === 'okru' || p === 'vk' || p === 'vidara'
      ? 2
      : p === 'voe' || p === 'külső'
      ? 3
      : 4;
  const sortedMirrors = [...mirrors].sort((a, b) => priority(a.provider) - priority(b.provider));

  let extracted: ExtractedVideo = {
    provider: 'unknown',
    title:
      $('#sorozat_adatlap_film h1, #sorozat_adatlap h1, h1').first().text().trim() ||
      params.slug.replace(/_/g, ' '),
    sources: [],
  };

  for (const mirror of sortedMirrors) {
    const res = await resolveVideoFromEmbedCore(ctx, mirror.url);
    if (res.sources.length > 0) {
      extracted = res;
      break;
    }
    if (!extracted.embedUrl && res.embedUrl) {
      extracted = res;
    }
  }

  if (extracted.sources.length === 0 && !extracted.embedUrl && trailerYoutubeId) {
    extracted = {
      provider: 'iframe',
      title: extracted.title,
      sources: [],
      embedUrl: `https://www.youtube.com/embed/${trailerYoutubeId}`,
    };
  }

  const resolvedYoutubeId =
    trailerYoutubeId ||
    extracted.embedUrl?.match(
      /(?:youtube\.com|youtube-nocookie\.com)\/embed\/([A-Za-z0-9_-]{6,})/
    )?.[1];

  return {
    ...extracted,
    mirrors,
    trailerYoutubeId: resolvedYoutubeId,
  };
}
