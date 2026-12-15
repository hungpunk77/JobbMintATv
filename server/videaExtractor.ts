import {
  extractIndavideoStreamsCore,
  extractOkRuStreamsCore,
  extractVideaParam,
  extractVideaStreamsCore,
  resolveVideoFromEmbedCore,
  type ExtractedVideo,
  type ExtractorContext,
  type HttpFetcher,
} from '../src/lib/videaExtractorCore';
import type { VideoSource } from '../src/types';

export type ExtractedSource = VideoSource;
export type { ExtractedVideo };
export { extractVideaParam };

export const nodeHttpFetch: HttpFetcher = async (url, opts) => {
  const res = await fetch(url, {
    method: opts?.method || 'GET',
    headers: opts?.headers,
    body: opts?.body,
    redirect: opts?.manualRedirect ? 'manual' : 'follow',
    signal: AbortSignal.timeout(opts?.timeoutMs ?? 12000),
  });
  const ab = await res.arrayBuffer();
  return {
    ok: res.ok,
    status: res.status,
    contentType: res.headers.get('content-type') || '',
    bytes: new Uint8Array(ab),
    setCookies: res.headers.getSetCookie?.() || [],
    videaXs: res.headers.get('x-videa-xs') || undefined,
    finalUrl: res.url || undefined,
    location: res.headers.get('location') || undefined,
  };
};

const NODE_CTX: ExtractorContext = {
  fetchHttp: nodeHttpFetch,
  useProxyUrls: true,
};

export async function extractVideaStreams(embedUrl: string): Promise<ExtractedVideo | null> {
  return extractVideaStreamsCore(NODE_CTX, embedUrl);
}

export async function extractIndavideoStreams(embedUrl: string): Promise<ExtractedVideo | null> {
  return extractIndavideoStreamsCore(NODE_CTX, embedUrl);
}

export async function extractOkRuStreams(embedUrl: string): Promise<ExtractedVideo | null> {
  return extractOkRuStreamsCore(NODE_CTX, embedUrl);
}

export async function resolveVideoFromEmbed(embedUrl: string): Promise<ExtractedVideo> {
  return resolveVideoFromEmbedCore(NODE_CTX, embedUrl);
}
