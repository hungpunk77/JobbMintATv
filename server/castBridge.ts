import type { Express, Request, Response } from 'express';
import os from 'os';
import { Client as CastClient, DefaultMediaReceiver } from 'castv2-client';
import multicastDns from 'multicast-dns';

export interface LanCastDevice {
  id: string;
  name: string;
  host: string;
  port: number;
  model?: string;
}

export interface LanCastStatus {
  connected: boolean;
  deviceId?: string;
  deviceName?: string;
  host?: string;
  port?: number;
  playerState: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
  idleReason: 'NONE' | 'FINISHED' | 'CANCELED' | 'INTERRUPTED' | 'ERROR';
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  mediaTitle?: string;
  posterUrl?: string;
}

const DISCOVERY_CACHE_MS = 15000;
const DISCOVERY_WINDOW_MS = 1800;

let cachedDevices: LanCastDevice[] = [];
let cachedDevicesAt = 0;
let discoveryPromise: Promise<LanCastDevice[]> | null = null;
const manualDevices = new Map<string, LanCastDevice>();

let activeClient: CastClient | null = null;
let activePlayer: DefaultMediaReceiver | null = null;
let activeDevice: LanCastDevice | null = null;
let lastStatus: LanCastStatus = {
  connected: false,
  playerState: 'IDLE',
  idleReason: 'NONE',
  currentTime: 0,
  duration: 0,
  volume: 0.75,
  muted: false,
};
let lastKnownPosition = 0;
let lastStatusUpdatedAt = 0;

function isLanCastEnabled(): boolean {
  if (process.env.ENABLE_LAN_CAST === 'false') return false;
  if (process.env.ENABLE_LAN_CAST === 'true') return true;
  // Auto-enable on self-hosted/local servers (e.g. Arch Linux), disable in Google Cloud Run
  return !process.env.K_SERVICE;
}

function isPrivateLanIpv4(rawIp: string): boolean {
  const parts = rawIp.trim().split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function pickLocalLanIp(targetDeviceIp?: string): string | null {
  const ifaces = os.networkInterfaces();
  const candidates: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateLanIpv4(entry.address)) {
        candidates.push(entry.address);
      }
    }
  }
  if (!candidates.length) return null;
  if (targetDeviceIp && isPrivateLanIpv4(targetDeviceIp)) {
    const targetPrefix = targetDeviceIp.split('.').slice(0, 3).join('.') + '.';
    const sameSubnet = candidates.find((ip) => ip.startsWith(targetPrefix));
    if (sameSubnet) return sameSubnet;
  }
  return candidates[0];
}

function resolveServerOriginForDevice(req: Request, port: number, targetHost?: string): string {
  const lanIp = pickLocalLanIp(targetHost);
  if (lanIp) {
    return `http://${lanIp}:${port}`;
  }
  const reqHost = String(req.headers.host || '').trim();
  const hostnameOnly = reqHost.split(':')[0];
  if (hostnameOnly && isPrivateLanIpv4(hostnameOnly)) {
    return `http://${reqHost}`;
  }
  return `http://127.0.0.1:${port}`;
}

function validateAndResolveMediaUrl(
  rawUrl: string,
  serverOrigin: string,
  allowImageProxy = false
): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (
    trimmed.startsWith('/api/stream-proxy') ||
    (allowImageProxy && trimmed.startsWith('/api/image-proxy'))
  ) {
    try {
      return new URL(trimmed, serverOrigin).toString();
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    // Allow only our own LAN server's media/image proxy routes
    const serverHost = new URL(serverOrigin).hostname.toLowerCase();
    const isAllowedProxyPath =
      parsed.pathname.startsWith('/api/stream-proxy') ||
      (allowImageProxy && parsed.pathname.startsWith('/api/image-proxy'));
    if (host === serverHost && isAllowedProxyPath) {
      return parsed.toString();
    }
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('169.254.')
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function decodeTxtRecord(data: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const list = Array.isArray(data) ? data : data ? [data] : [];
  for (const item of list) {
    const str = Buffer.isBuffer(item) ? item.toString('utf8') : String(item || '');
    const eqIdx = str.indexOf('=');
    if (eqIdx > 0) {
      out[str.slice(0, eqIdx).trim().toLowerCase()] = str.slice(eqIdx + 1).trim();
    }
  }
  return out;
}

function scanMdnsDevices(): Promise<LanCastDevice[]> {
  return new Promise((resolve) => {
    const srvByName = new Map<string, { target: string; port: number }>();
    const txtByName = new Map<string, Record<string, string>>();
    const ipv4ByHost = new Map<string, string>();
    const castInstances = new Set<string>();

    let mdns: ReturnType<typeof multicastDns> | null = null;
    let settled = false;

    const finalize = () => {
      if (settled) return;
      settled = true;
      if (mdns) {
        try {
          mdns.destroy();
        } catch {
          // ignore
        }
        mdns = null;
      }

      const found: LanCastDevice[] = [];
      const seenHosts = new Set<string>();

      for (const instance of castInstances) {
        const srv = srvByName.get(instance);
        if (!srv?.target) continue;
        const ip = ipv4ByHost.get(srv.target.toLowerCase());
        if (!ip || !isPrivateLanIpv4(ip)) continue;
        const port = Number.isInteger(srv.port) && srv.port > 0 && srv.port <= 65535 ? srv.port : 8009;
        const key = `${ip}:${port}`;
        if (seenHosts.has(key)) continue;
        seenHosts.add(key);

        const txt = txtByName.get(instance) || {};
        const fallbackName = instance.replace(/\._googlecast\._tcp\.local\.?$/i, '');
        found.push({
          id: txt.id || `cast-${ip}`,
          name: txt.fn || fallbackName || `Chromecast (${ip})`,
          host: ip,
          port,
          model: txt.md || undefined,
        });
      }

      found.sort((a, b) => a.name.localeCompare(b.name, 'hu'));
      resolve(found);
    };

    try {
      mdns = multicastDns();
    } catch {
      resolve([]);
      return;
    }

    mdns.on('error', () => {
      finalize();
    });

    mdns.on('response', (packet) => {
      const records = [...(packet.answers || []), ...(packet.additionals || [])];
      for (const rec of records) {
        const type = String(rec.type || '').toUpperCase();
        const name = String(rec.name || '');
        if (type === 'PTR' && name.toLowerCase() === '_googlecast._tcp.local') {
          const val = Buffer.isBuffer(rec.data) ? rec.data.toString('utf8') : String(rec.data || '');
          if (val) castInstances.add(val);
        } else if (type === 'SRV' && rec.data && typeof rec.data === 'object' && !Buffer.isBuffer(rec.data)) {
          const srvData = rec.data as { target?: string; port?: number };
          if (srvData.target) {
            srvByName.set(name, {
              target: srvData.target,
              port: Number(srvData.port || 8009),
            });
          }
        } else if (type === 'TXT') {
          txtByName.set(name, {
            ...(txtByName.get(name) || {}),
            ...decodeTxtRecord(rec.data),
          });
        } else if (type === 'A') {
          const ip = Buffer.isBuffer(rec.data) ? rec.data.toString('utf8') : String(rec.data || '');
          if (isPrivateLanIpv4(ip)) {
            ipv4ByHost.set(name.toLowerCase(), ip);
          }
        }
      }
    });

    try {
      mdns.query([{ name: '_googlecast._tcp.local', type: 'PTR' }]);
      setTimeout(() => {
        try {
          mdns?.query([{ name: '_googlecast._tcp.local', type: 'PTR' }]);
        } catch {
          // ignore
        }
      }, 600);
    } catch {
      finalize();
      return;
    }

    setTimeout(finalize, DISCOVERY_WINDOW_MS);
  });
}

async function probeCastDeviceByIp(ip: string, port = 8009): Promise<LanCastDevice | null> {
  const cleanIp = ip.trim();
  if (!isPrivateLanIpv4(cleanIp)) return null;
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 8009;

  try {
    const res = await fetch(`http://${cleanIp}:8008/ssdp/device-desc.xml`, {
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      const xml = await res.text();
      const nameMatch = xml.match(/<friendlyName>([^<]+)<\/friendlyName>/i);
      const modelMatch = xml.match(/<modelName>([^<]+)<\/modelName>/i);
      const udnMatch = xml.match(/<UDN>uuid:([^<]+)<\/UDN>/i);
      const device: LanCastDevice = {
        id: udnMatch?.[1]?.trim() || `cast-${cleanIp}`,
        name: nameMatch?.[1]?.trim() || `Chromecast (${cleanIp})`,
        host: cleanIp,
        port: safePort,
        model: modelMatch?.[1]?.trim() || undefined,
      };
      manualDevices.set(cleanIp, device);
      return device;
    }
  } catch {
    // Some receivers restrict SSDP XML; fall back to direct IP entry
  }

  return null;
}

async function loadEnvConfiguredDevices(): Promise<void> {
  const raw = process.env.CAST_DEVICES || '';
  if (!raw.trim()) return;
  const ips = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => isPrivateLanIpv4(s));
  for (const ip of ips) {
    if (manualDevices.has(ip)) continue;
    const probed = await probeCastDeviceByIp(ip);
    if (!probed) {
      manualDevices.set(ip, {
        id: `cast-${ip}`,
        name: `Chromecast (${ip})`,
        host: ip,
        port: 8009,
      });
    }
  }
}

async function getDiscoveredDevices(forceRefresh = false): Promise<LanCastDevice[]> {
  if (!isLanCastEnabled()) return [];

  await loadEnvConfiguredDevices();

  if (!forceRefresh && cachedDevicesAt > 0 && Date.now() - cachedDevicesAt < DISCOVERY_CACHE_MS) {
    return mergeDevices(cachedDevices);
  }

  if (!discoveryPromise) {
    discoveryPromise = scanMdnsDevices()
      .then((list) => {
        cachedDevices = list;
        cachedDevicesAt = Date.now();
        return list;
      })
      .finally(() => {
        discoveryPromise = null;
      });
  }

  const mdnsList = await discoveryPromise;
  return mergeDevices(mdnsList);
}

function mergeDevices(mdnsList: LanCastDevice[]): LanCastDevice[] {
  const byHost = new Map<string, LanCastDevice>();
  for (const dev of mdnsList) {
    byHost.set(dev.host, dev);
  }
  for (const dev of manualDevices.values()) {
    if (!byHost.has(dev.host)) {
      byHost.set(dev.host, dev);
    }
  }
  return Array.from(byHost.values()).sort((a, b) => a.name.localeCompare(b.name, 'hu'));
}

function normalizePlayerState(raw?: string): LanCastStatus['playerState'] {
  switch (String(raw || '').toUpperCase()) {
    case 'PLAYING':
      return 'PLAYING';
    case 'PAUSED':
      return 'PAUSED';
    case 'BUFFERING':
    case 'LOADING':
      return 'BUFFERING';
    default:
      return 'IDLE';
  }
}

function normalizeIdleReason(raw?: string): LanCastStatus['idleReason'] {
  switch (String(raw || '').toUpperCase()) {
    case 'FINISHED':
      return 'FINISHED';
    case 'CANCELLED':
    case 'CANCELED':
      return 'CANCELED';
    case 'INTERRUPTED':
      return 'INTERRUPTED';
    case 'ERROR':
      return 'ERROR';
    default:
      return 'NONE';
  }
}

function applyMediaStatus(status: {
  playerState?: string;
  idleReason?: string;
  currentTime?: number;
  media?: { duration?: number; metadata?: { title?: string; images?: Array<{ url: string }> } };
} | null | undefined) {
  if (!status) return;
  const ps = normalizePlayerState(status.playerState);
  const idleReason = normalizeIdleReason(status.idleReason);
  lastStatus.playerState = ps;
  lastStatus.idleReason = idleReason;
  if (typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)) {
    lastStatus.currentTime = Math.max(0, status.currentTime);
    if (lastStatus.currentTime > 0) {
      lastKnownPosition = lastStatus.currentTime;
    }
  }
  if (typeof status.media?.duration === 'number' && Number.isFinite(status.media.duration)) {
    lastStatus.duration = Math.max(0, status.media.duration);
  }
  if (status.media?.metadata?.title) {
    lastStatus.mediaTitle = status.media.metadata.title;
  }
  if (status.media?.metadata?.images?.[0]?.url) {
    lastStatus.posterUrl = status.media.metadata.images[0].url;
  }
  lastStatusUpdatedAt = Date.now();
}

function disconnectActiveClient() {
  const prev = activeClient;
  activeClient = null;
  activePlayer = null;
  activeDevice = null;
  lastStatus = {
    ...lastStatus,
    connected: false,
    deviceId: undefined,
    deviceName: undefined,
    host: undefined,
    port: undefined,
    playerState: 'IDLE',
    idleReason: 'NONE',
  };
  if (prev) {
    try {
      prev.close();
    } catch {
      // ignore
    }
  }
}

function connectAndLoadMedia(params: {
  device: LanCastDevice;
  mediaUrl: string;
  title: string;
  subtitle?: string;
  posterUrl?: string;
  mimeType: string;
  positionSeconds: number;
  durationSeconds?: number;
}): Promise<LanCastStatus> {
  return new Promise((resolve, reject) => {
    disconnectActiveClient();

    const client = new CastClient();
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      disconnectActiveClient();
      reject(new Error('A Chromecast nem válaszolt időben. Ellenőrizd, hogy ugyanazon a Wi-Fi-n van-e.'));
    }, 15000);

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      disconnectActiveClient();
      const msg = err instanceof Error ? err.message : 'Nem sikerült csatlakozni a Chromecasthoz.';
      reject(new Error(msg));
    };

    client.on('error', (err) => {
      if (!settled) {
        fail(err);
      } else if (activeClient === client) {
        disconnectActiveClient();
      }
    });

    client.on('close', () => {
      if (activeClient === client) {
        disconnectActiveClient();
      }
    });

    client.connect({ host: params.device.host, port: params.device.port }, () => {
      activeClient = client;
      activeDevice = params.device;

      client.launch(DefaultMediaReceiver, (launchErr, player) => {
        if (launchErr || !player) {
          fail(launchErr || new Error('Nem sikerült elindítani a Chromecast lejátszót.'));
          return;
        }
        activePlayer = player;
        player.on('status', (st) => {
          applyMediaStatus(st);
        });

        const metadata: Record<string, unknown> = {
          type: 0,
          metadataType: 1, // Movie
          title: params.title || 'JobbMintATv',
        };
        if (params.subtitle) {
          metadata.subtitle = params.subtitle;
        }
        if (params.posterUrl) {
          metadata.images = [{ url: params.posterUrl }];
        }

        const mediaPayload: Record<string, unknown> = {
          contentId: params.mediaUrl,
          contentType: params.mimeType || 'video/mp4',
          streamType: 'BUFFERED',
          metadata,
        };
        if (params.durationSeconds && params.durationSeconds > 0) {
          mediaPayload.duration = params.durationSeconds;
        }
        const lowerMime = (params.mimeType || '').toLowerCase();
        const lowerUrl = params.mediaUrl.toLowerCase();
        if (lowerMime.includes('mpegurl') || lowerUrl.includes('.m3u8')) {
          mediaPayload.hlsSegmentFormat = 'ts';
          mediaPayload.hlsVideoSegmentFormat = 'mpeg2_ts';
        }

        player.load(
          mediaPayload,
          { autoplay: true, currentTime: Math.max(0, Math.floor(params.positionSeconds || 0)) },
          (loadErr, st) => {
            if (loadErr) {
              fail(new Error('A Chromecast nem tudta elindítani ezt a videóformátumot.'));
              return;
            }
            if (settled) return;
            settled = true;
            clearTimeout(timeout);

            lastKnownPosition = Math.max(0, Math.floor(params.positionSeconds || 0));
            lastStatus = {
              connected: true,
              deviceId: params.device.id,
              deviceName: params.device.name,
              host: params.device.host,
              port: params.device.port,
              playerState: normalizePlayerState(st?.playerState || 'PLAYING'),
              idleReason: normalizeIdleReason(st?.idleReason),
              currentTime: lastKnownPosition,
              duration:
                typeof st?.media?.duration === 'number'
                  ? st.media.duration
                  : params.durationSeconds || 0,
              volume: lastStatus.volume,
              muted: lastStatus.muted,
              mediaTitle: params.title,
              posterUrl: params.posterUrl,
            };
            applyMediaStatus(st);
            lastStatusUpdatedAt = Date.now();

            client.getVolume((volErr, vol) => {
              if (!volErr && vol) {
                if (typeof vol.level === 'number') lastStatus.volume = vol.level;
                if (typeof vol.muted === 'boolean') lastStatus.muted = vol.muted;
              }
            });

            resolve({ ...lastStatus });
          }
        );
      });
    });
  });
}

function getInterpolatedStatus(): LanCastStatus {
  if (!activeClient || !activeDevice) {
    return {
      ...lastStatus,
      connected: false,
      playerState: 'IDLE',
    };
  }
  const copy = { ...lastStatus };
  if (copy.playerState === 'PLAYING' && lastStatusUpdatedAt > 0) {
    const elapsed = (Date.now() - lastStatusUpdatedAt) / 1000;
    if (elapsed > 0 && elapsed < 30) {
      copy.currentTime = copy.currentTime + elapsed;
      if (copy.duration > 0 && copy.currentTime > copy.duration) {
        copy.currentTime = copy.duration;
      }
    }
  }
  return copy;
}

export function registerCastBridgeRoutes(app: Express, port: number): void {
  app.get('/api/cast/devices', async (req: Request, res: Response) => {
    const enabled = isLanCastEnabled();
    const serverOrigin = resolveServerOriginForDevice(req, port);
    if (!enabled) {
      res.json({ available: false, reason: 'cloud', devices: [], serverOrigin });
      return;
    }
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const devices = await getDiscoveredDevices(refresh);
      res.json({ available: true, devices, serverOrigin });
    } catch (err) {
      console.error('Cast discovery error:', err);
      res.status(502).json({ available: true, devices: [], serverOrigin, error: 'Nem sikerült keresni a hálózati eszközöket.' });
    }
  });

  app.post('/api/cast/probe', async (req: Request, res: Response) => {
    if (!isLanCastEnabled()) {
      res.status(403).json({ error: 'A helyi Chromecast-híd csak otthoni hálózaton futó szerveren aktív.' });
      return;
    }
    const rawIp = String(req.body?.ip || '').trim();
    const rawPort = Number(req.body?.port || 8009);
    if (!isPrivateLanIpv4(rawIp)) {
      res.status(400).json({ error: 'Csak helyi Wi-Fi IPv4 cím adható meg (pl. 192.168.1.50).' });
      return;
    }
    const safePort = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 8009;
    const probed = await probeCastDeviceByIp(rawIp, safePort);
    const device: LanCastDevice = probed || {
      id: `cast-${rawIp}`,
      name: `Chromecast (${rawIp})`,
      host: rawIp,
      port: safePort,
    };
    manualDevices.set(rawIp, device);
    res.json({ device, probed: Boolean(probed) });
  });

  app.get('/api/cast/status', (_req: Request, res: Response) => {
    if (!isLanCastEnabled()) {
      res.json({ available: false, connected: false, playerState: 'IDLE', idleReason: 'NONE', currentTime: 0, duration: 0, volume: 0.75, muted: false });
      return;
    }
    if (activePlayer) {
      activePlayer.getStatus((err, st) => {
        if (!err && st) {
          applyMediaStatus(st);
        }
      });
    }
    res.json({
      available: true,
      ...getInterpolatedStatus(),
      lastKnownPositionSeconds: Math.floor(lastKnownPosition),
    });
  });

  app.post('/api/cast/load', async (req: Request, res: Response) => {
    if (!isLanCastEnabled()) {
      res.status(403).json({ error: 'A helyi Chromecast-híd csak otthoni hálózaton futó szerveren aktív.' });
      return;
    }
    const host = String(req.body?.host || '').trim();
    const rawPort = Number(req.body?.port || 8009);
    const deviceName = String(req.body?.deviceName || '').trim() || `Chromecast (${host})`;
    const rawUrl = String(req.body?.url || '').trim();
    const title = String(req.body?.title || 'JobbMintATv').trim().slice(0, 200);
    const subtitle = req.body?.subtitle ? String(req.body.subtitle).trim().slice(0, 200) : undefined;
    const rawPoster = req.body?.posterUrl ? String(req.body.posterUrl).trim() : '';
    const mimeType = String(req.body?.mimeType || 'video/mp4').trim().slice(0, 100);
    const positionSeconds = Math.max(0, Number(req.body?.positionSeconds || 0) || 0);
    const durationSeconds = Math.max(0, Number(req.body?.durationSeconds || 0) || 0);

    if (!isPrivateLanIpv4(host)) {
      res.status(400).json({ error: 'Érvénytelen Chromecast IP-cím.' });
      return;
    }
    const safePort = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 8009;
    const serverOrigin = resolveServerOriginForDevice(req, port, host);
    const resolvedMediaUrl = validateAndResolveMediaUrl(rawUrl, serverOrigin);
    if (!resolvedMediaUrl) {
      res.status(400).json({ error: 'Érvénytelen videóforrás cím.' });
      return;
    }
    const resolvedPosterUrl = rawPoster
      ? validateAndResolveMediaUrl(rawPoster, serverOrigin, true) || undefined
      : undefined;

    try {
      const device: LanCastDevice = {
        id: `cast-${host}`,
        name: deviceName,
        host,
        port: safePort,
      };
      const status = await connectAndLoadMedia({
        device,
        mediaUrl: resolvedMediaUrl,
        title,
        subtitle,
        posterUrl: resolvedPosterUrl,
        mimeType,
        positionSeconds,
        durationSeconds,
      });
      res.json({ ok: true, status });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nem sikerült elindítani a TV-s lejátszást.';
      res.status(502).json({ ok: false, error: msg });
    }
  });

  app.post('/api/cast/control', (req: Request, res: Response) => {
    if (!isLanCastEnabled()) {
      res.status(403).json({ error: 'A helyi Chromecast-híd csak otthoni hálózaton futó szerveren aktív.' });
      return;
    }
    const action = String(req.body?.action || '').trim();
    const allowedActions = new Set(['play', 'pause', 'stop', 'seek', 'volume', 'mute']);
    if (!allowedActions.has(action)) {
      res.status(400).json({ error: 'Érvénytelen vezérlési parancs.' });
      return;
    }

    if (action === 'stop') {
      const player = activePlayer;
      const client = activeClient;
      if (player && client) {
        try {
          client.stop(player, () => {
            disconnectActiveClient();
          });
        } catch {
          disconnectActiveClient();
        }
      } else {
        disconnectActiveClient();
      }
      res.json({ ok: true, status: getInterpolatedStatus() });
      return;
    }

    if (!activeClient) {
      res.status(409).json({ error: 'Nincs aktív Chromecast kapcsolat.' });
      return;
    }

    if (action === 'volume') {
      const vol = Number(req.body?.volume);
      if (!Number.isFinite(vol)) {
        res.status(400).json({ error: 'Érvénytelen hangerőérték.' });
        return;
      }
      const clamped = Math.max(0, Math.min(1, vol));
      lastStatus.volume = clamped;
      lastStatus.muted = clamped === 0;
      activeClient.setVolume({ level: clamped, muted: clamped === 0 }, () => {});
      res.json({ ok: true, status: getInterpolatedStatus() });
      return;
    }

    if (action === 'mute') {
      const muted = Boolean(req.body?.muted);
      lastStatus.muted = muted;
      activeClient.setVolume({ muted }, () => {});
      res.json({ ok: true, status: getInterpolatedStatus() });
      return;
    }

    if (!activePlayer) {
      res.status(409).json({ error: 'Nincs aktív lejátszó a TV-n.' });
      return;
    }

    if (action === 'play') {
      lastStatus.playerState = 'PLAYING';
      lastStatusUpdatedAt = Date.now();
      activePlayer.play(() => {});
    } else if (action === 'pause') {
      const current = getInterpolatedStatus().currentTime;
      lastStatus.currentTime = current;
      lastStatus.playerState = 'PAUSED';
      lastStatusUpdatedAt = Date.now();
      activePlayer.pause(() => {});
    } else if (action === 'seek') {
      const pos = Number(req.body?.positionSeconds);
      if (!Number.isFinite(pos) || pos < 0) {
        res.status(400).json({ error: 'Érvénytelen pozíció.' });
        return;
      }
      const clampedPos = lastStatus.duration > 0 ? Math.min(lastStatus.duration, pos) : pos;
      lastStatus.currentTime = clampedPos;
      lastKnownPosition = clampedPos;
      lastStatusUpdatedAt = Date.now();
      activePlayer.seek(clampedPos, () => {});
    }

    res.json({ ok: true, status: getInterpolatedStatus() });
  });
}
