import type {
  CastSessionState,
  ContentSource,
  LanCastDevice,
  LastDroppedCast,
  MediaType,
  VideoSource,
} from '../types';
import { fetchMediaDetail, fetchSeasonEpisodes, getApiBase, resolveVideoStream } from './api';
import {
  loadAutoPlayNext,
  loadLastCastSnapshot,
  loadPreferredQuality,
  saveLastCastSnapshot,
  upsertWatchProgress,
} from './storage';

export interface CastMediaContext {
  slug?: string;
  source?: ContentSource;
  mediaType?: MediaType;
  season?: number;
  episode?: number;
  totalSeasons?: number;
  allSources?: VideoSource[];
}

interface ActiveCastJob {
  kind: 'source' | 'youtube' | 'embed';
  slug?: string;
  sourceName?: ContentSource;
  mediaType?: MediaType;
  season?: number;
  episode?: number;
  totalSeasons?: number;
  title: string;
  subtitle?: string;
  posterUrl?: string;
  durationSeconds?: number;
  source?: VideoSource;
  allSources?: VideoSource[];
  youtubeVideoId?: string;
  embedUrl?: string;
}

interface PluginListenerHandle {
  remove: () => Promise<void>;
}

declare global {
  interface Window {
    __onGCastApiAvailable?: (isAvailable: boolean) => void;
    cast?: {
      framework: {
        CastContext: {
          getInstance: () => {
            setOptions: (opts: { receiverApplicationId: string; autoJoinPolicy: string }) => void;
            requestSession: () => Promise<void>;
            endCurrentSession: (stopCasting: boolean) => void;
            getCurrentSession: () => {
              getCastDevice: () => { friendlyName?: string };
              getVolume: () => number;
              isMute: () => boolean;
              setVolume: (volume: number) => Promise<void>;
              setMute: (mute: boolean) => Promise<void>;
              loadMedia: (req: unknown) => Promise<void>;
              getMediaSession: () => {
                playerState?: string;
                idleReason?: string;
                getEstimatedTime?: () => number;
                media?: { duration?: number; metadata?: { title?: string } };
                play?: (req: unknown) => void;
                pause?: (req: unknown) => void;
                seek?: (req: unknown, successCb?: () => void, errorCb?: (err: unknown) => void) => void;
              } | null;
            } | null;
            addEventListener: (type: string, handler: () => void) => void;
          };
        };
        CastContextEventType: {
          SESSION_STATE_CHANGED: string;
          CAST_STATE_CHANGED: string;
        };
      };
    };
    chrome?: {
      cast?: {
        AutoJoinPolicy: { ORIGIN_SCOPED: string };
        media: {
          DEFAULT_MEDIA_RECEIVER_APP_ID: string;
          MediaInfo: new (contentId: string, contentType: string) => {
            metadata: unknown;
            streamType: string;
            duration?: number;
          };
          GenericMediaMetadata: new () => {
            title: string;
            subtitle?: string;
            images?: Array<{ url: string }>;
          };
          LoadRequest: new (mediaInfo: unknown) => {
            currentTime: number;
            autoplay: boolean;
          };
          SeekRequest: new () => {
            currentTime: number;
            resumeState?: string;
          };
          ResumeState?: {
            PLAYBACK_START: string;
            PLAYBACK_PAUSE: string;
          };
          StreamType: { BUFFERED: string };
        };
      };
    };
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: {
        JobbMintaCast?: {
          discoverAndCast: (opts: {
            url: string;
            title: string;
            subtitle?: string;
            posterUrl?: string;
            mimeType: string;
            positionSeconds?: number;
            durationSeconds?: number;
            forcePicker?: boolean;
            isAutoRetry?: boolean;
          }) => Promise<{ connected: boolean; deviceName?: string }>;
          resetSession?: () => Promise<void>;
          castYouTube?: (opts: {
            videoId: string;
            title: string;
            subtitle?: string;
            posterUrl?: string;
            positionSeconds?: number;
            durationSeconds?: number;
            forcePicker?: boolean;
            isAutoRetry?: boolean;
          }) => Promise<{ connected: boolean; deviceName?: string; dialLaunched?: boolean }>;
          extractAndCastEmbed?: (opts: {
            embedUrl: string;
            referer?: string;
            title: string;
            subtitle?: string;
            posterUrl?: string;
            positionSeconds?: number;
            durationSeconds?: number;
            forcePicker?: boolean;
            isAutoRetry?: boolean;
          }) => Promise<{ connected: boolean; deviceName?: string }>;
          extractEmbedStream?: (opts: {
            embedUrl: string;
            referer?: string;
          }) => Promise<{ url: string; mimeType: string }>;
          openExternalPlayer: (opts: { url: string; title: string; mimeType: string }) => Promise<void>;
          openExternalUrl?: (opts: { url: string; packageName?: string }) => Promise<void>;
          control: (opts: {
            action: 'play' | 'pause' | 'stop' | 'seek' | 'volume' | 'mute';
            positionSeconds?: number;
            volume?: number;
            muted?: boolean;
          }) => Promise<void>;
          getStatus?: () => Promise<{
            connected: boolean;
            deviceName?: string;
            playerState?: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
            idleReason?: 'NONE' | 'FINISHED' | 'CANCELED' | 'INTERRUPTED' | 'ERROR';
            currentTime?: number;
            lastKnownPositionSeconds?: number;
            duration?: number;
            volume?: number;
            muted?: boolean;
            reconnecting?: boolean;
            mediaTitle?: string;
          }>;
          addListener?: (
            eventName: string,
            listenerFunc: (data: Record<string, unknown>) => void
          ) => Promise<PluginListenerHandle> | PluginListenerHandle;
          httpFetch?: (opts: {
            url: string;
            method?: 'GET' | 'POST';
            headers?: Record<string, string>;
            body?: string;
            timeoutMs?: number;
            forceIpv4?: boolean;
            manualRedirect?: boolean;
          }) => Promise<{
            status: number;
            ok: boolean;
            contentType: string;
            videaXs?: string;
            bodyBase64: string;
            setCookies?: string[];
            finalUrl?: string;
            location?: string;
          }>;
          exitApp?: () => Promise<void>;
        };
      };
    };
  }
}

type Listener = (state: CastSessionState) => void;

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${m}:${String(rem).padStart(2, '0')}`;
}

class CastManager {
  private listeners = new Set<Listener>();
  private state: CastSessionState = {
    available: false,
    connected: false,
    connecting: false,
    reconnecting: false,
    deviceName: null,
    playerState: 'IDLE',
    currentTime: 0,
    duration: 0,
    volume: 0.75,
    muted: false,
    quality: '720p',
    mediaTitle: null,
    posterUrl: undefined,
    statusNotice: null,
    lastDroppedCast: null,
    lanCastAvailable: false,
    lanDevices: [],
    lanScanning: false,
    pendingAutoNext: null,
  };
  private initialized = false;
  private pollTimer: number | null = null;
  private noticeTimer: number | null = null;
  private autoNextTimer: number | null = null;
  private lanCastActive = false;

  private activeCastJob: ActiveCastJob | null = null;
  private lastValidTime = 0;
  private lastProgressSavedAt = 0;
  private markedWatchedForCurrent = false;
  private explicitlyStopped = false;
  private recoveryInFlight = false;
  private recoveryAttempts = 0;
  private lastRecoveryAtMs = 0;
  private healthyPlayingSinceMs = 0;
  private autoNextInFlight = false;
  private pendingNextEpisode: {
    season: number;
    episode: number;
    episodeUrl?: string;
    totalSeasons?: number;
  } | null = null;

  constructor() {
    this.init();
  }

  private emit() {
    const snapshot = { ...this.state };
    this.listeners.forEach((fn) => fn(snapshot));
  }

  private setTemporaryNotice(msg: string | null, autoClearMs = 5000) {
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.state.statusNotice = msg;
    this.emit();
    if (msg && autoClearMs > 0) {
      this.noticeTimer = window.setTimeout(() => {
        this.noticeTimer = null;
        if (this.state.statusNotice === msg) {
          this.state.statusNotice = null;
          this.emit();
        }
      }, autoClearMs);
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn({ ...this.state });
    return () => {
      this.listeners.delete(fn);
    };
  }

  getState(): CastSessionState {
    return { ...this.state };
  }

  isNativeAndroid(): boolean {
    return Boolean(
      typeof window !== 'undefined' &&
        window.Capacitor?.isNativePlatform?.() &&
        window.Capacitor?.Plugins?.JobbMintaCast
    );
  }

  init() {
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;

    const savedDropped = loadLastCastSnapshot();
    if (savedDropped) {
      this.state.lastDroppedCast = savedDropped;
    }

    const plugin = window.Capacitor?.Plugins?.JobbMintaCast;
    if (window.Capacitor?.isNativePlatform?.() && plugin) {
      this.state.available = true;
      this.emit();

      if (plugin.addListener) {
        try {
          plugin.addListener('castRecoveryNeeded', (data) => {
            if (this.explicitlyStopped) return;
            const pos =
              typeof data.positionSeconds === 'number'
                ? data.positionSeconds
                : Math.max(0, this.lastValidTime - 3);
            const reason = typeof data.reason === 'string' ? data.reason : 'INTERRUPTED';
            this.handleCastInterruption(pos, reason);
          });
          plugin.addListener('castStatus', (data) => {
            this.handleNativeCastStatusEvent(data);
          });
        } catch {
          // ignore
        }
      }

      // Check if Google Cast ReconnectionService already has an active session on startup
      if (plugin.getStatus) {
        plugin
          .getStatus()
          .then((status) => {
            if (status?.connected && status.playerState && status.playerState !== 'IDLE') {
              this.state.connected = true;
              this.state.deviceName = status.deviceName || 'Chromecast / Android TV';
              this.state.playerState = status.playerState;
              if (status.mediaTitle) this.state.mediaTitle = status.mediaTitle;
              if (typeof status.currentTime === 'number' && status.currentTime > 0) {
                this.lastValidTime = status.currentTime;
                this.state.currentTime = status.currentTime;
              }
              if (typeof status.duration === 'number') this.state.duration = status.duration;
              this.state.lastDroppedCast = null;
              this.startPolling();
              this.emit();
            }
          })
          .catch(() => {});
      }
    }

    const setupCastFramework = () => {
      try {
        if (!window.cast?.framework || !window.chrome?.cast) return;
        const ctx = window.cast.framework.CastContext.getInstance();
        ctx.setOptions({
          receiverApplicationId: window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
          autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
        });

        this.state.available = true;
        this.syncSessionState();
        this.emit();

        ctx.addEventListener(
          window.cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
          () => this.syncSessionState()
        );
        ctx.addEventListener(
          window.cast.framework.CastContextEventType.CAST_STATE_CHANGED,
          () => this.syncSessionState()
        );
      } catch {
        // Cast framework not supported in current browser
      }
    };

    if (window.cast?.framework && window.chrome?.cast) {
      setupCastFramework();
    } else {
      window.__onGCastApiAvailable = (isAvailable: boolean) => {
        if (isAvailable) {
          setupCastFramework();
        }
      };
    }

    // Check if running against a self-hosted home LAN server (e.g. Arch Linux) with Chromecast bridge
    if (!window.Capacitor?.isNativePlatform?.()) {
      void this.probeLanCastOnStartup();
    }
  }

  private async probeLanCastOnStartup() {
    try {
      const devices = await this.refreshLanDevices(false);
      if (!this.state.lanCastAvailable) return;
      const base = getApiBase();
      const res = await fetch(`${base}/api/cast/status`, {
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) return;
      const status = (await res.json()) as {
        connected?: boolean;
        deviceName?: string;
        playerState?: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
        currentTime?: number;
        duration?: number;
        volume?: number;
        muted?: boolean;
        mediaTitle?: string;
        posterUrl?: string;
      };
      if (status?.connected && status.playerState && status.playerState !== 'IDLE') {
        this.lanCastActive = true;
        this.state.connected = true;
        this.state.deviceName = status.deviceName || devices[0]?.name || 'Chromecast';
        this.state.playerState = status.playerState;
        if (status.mediaTitle) this.state.mediaTitle = status.mediaTitle;
        if (status.posterUrl) this.state.posterUrl = status.posterUrl;
        if (typeof status.currentTime === 'number' && status.currentTime > 0) {
          this.lastValidTime = status.currentTime;
          this.state.currentTime = status.currentTime;
        }
        if (typeof status.duration === 'number') this.state.duration = status.duration;
        if (typeof status.volume === 'number') this.state.volume = status.volume;
        if (typeof status.muted === 'boolean') this.state.muted = status.muted;
        this.startPolling();
        this.emit();
      }
    } catch {
      // ignore on cloud hosts or offline state
    }
  }

  async refreshLanDevices(force = false): Promise<LanCastDevice[]> {
    if (typeof window === 'undefined' || window.Capacitor?.isNativePlatform?.()) {
      return [];
    }
    this.state.lanScanning = true;
    this.emit();
    try {
      const base = getApiBase();
      const res = await fetch(`${base}/api/cast/devices${force ? '?refresh=1' : ''}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        this.state.lanCastAvailable = false;
        this.state.lanDevices = [];
        return [];
      }
      const data = (await res.json()) as {
        available?: boolean;
        devices?: LanCastDevice[];
      };
      const available = Boolean(data.available);
      const devices = Array.isArray(data.devices) ? data.devices : [];
      this.state.lanCastAvailable = available;
      this.state.lanDevices = devices;
      if (available) {
        this.state.available = true;
      }
      return devices;
    } catch {
      this.state.lanCastAvailable = false;
      this.state.lanDevices = [];
      return [];
    } finally {
      this.state.lanScanning = false;
      this.emit();
    }
  }

  async addLanDeviceByIp(
    ip: string
  ): Promise<{ ok: boolean; device?: LanCastDevice; message: string }> {
    const clean = ip.trim();
    if (!clean) {
      return { ok: false, message: 'Adj meg egy helyi Wi-Fi IP-címet (pl. 192.168.1.50).' };
    }
    try {
      const base = getApiBase();
      const res = await fetch(`${base}/api/cast/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: clean }),
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        device?: LanCastDevice;
        probed?: boolean;
        error?: string;
      };
      if (!res.ok || !data.device) {
        return {
          ok: false,
          message: data.error || 'Nem sikerült hozzáadni a Chromecast eszközt.',
        };
      }
      const prev = this.state.lanDevices || [];
      const next = [...prev.filter((d) => d.host !== data.device!.host), data.device].sort((a, b) =>
        a.name.localeCompare(b.name, 'hu')
      );
      this.state.lanCastAvailable = true;
      this.state.lanDevices = next;
      this.state.available = true;
      this.emit();
      return {
        ok: true,
        device: data.device,
        message: data.probed
          ? `Megtalálva: ${data.device.name}`
          : `Hozzáadva IP alapján: ${data.device.name}`,
      };
    } catch {
      return { ok: false, message: 'Hiba a szerver elérésekor.' };
    }
  }

  async castToLanDevice(params: {
    device: LanCastDevice;
    source: VideoSource;
    title: string;
    subtitle?: string;
    posterUrl?: string;
    startPosition?: number;
    durationSeconds?: number;
    mediaContext?: CastMediaContext;
  }): Promise<{ ok: boolean; message: string }> {
    const streamUrl = params.source.proxyUrl || params.source.url;
    const absolutePoster = params.posterUrl
      ? params.posterUrl.startsWith('http')
        ? params.posterUrl
        : new URL(params.posterUrl, window.location.origin).toString()
      : undefined;

    this.clearAutoNextTimers();
    this.explicitlyStopped = false;
    this.markedWatchedForCurrent = false;
    this.lastValidTime = Math.max(0, Math.floor(params.startPosition || 0));

    this.activeCastJob = {
      kind: 'source',
      slug: params.mediaContext?.slug,
      sourceName: params.mediaContext?.source,
      mediaType: params.mediaContext?.mediaType,
      season: params.mediaContext?.season,
      episode: params.mediaContext?.episode,
      totalSeasons: params.mediaContext?.totalSeasons,
      title: params.title,
      subtitle: params.subtitle,
      posterUrl: absolutePoster,
      durationSeconds: params.durationSeconds,
      source: params.source,
      allSources: params.mediaContext?.allSources || [params.source],
    };

    this.state.quality = params.source.quality;
    this.state.mediaTitle = params.title;
    this.state.posterUrl = absolutePoster;
    this.state.slug = params.mediaContext?.slug;
    this.state.mediaType = params.mediaContext?.mediaType;
    this.state.season = params.mediaContext?.season;
    this.state.episode = params.mediaContext?.episode;
    this.state.currentTime = this.lastValidTime;
    if (params.durationSeconds && params.durationSeconds > 0) {
      this.state.duration = Math.floor(params.durationSeconds);
    }
    this.state.connecting = true;
    this.emit();

    try {
      const base = getApiBase();
      const res = await fetch(`${base}/api/cast/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          host: params.device.host,
          port: params.device.port,
          deviceName: params.device.name,
          url: streamUrl,
          title: params.title,
          subtitle: params.subtitle,
          posterUrl: absolutePoster,
          mimeType: params.source.mimeType || 'video/mp4',
          positionSeconds: this.lastValidTime,
          durationSeconds: params.durationSeconds || 0,
        }),
        signal: AbortSignal.timeout(20000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        status?: {
          deviceName?: string;
          playerState?: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
          duration?: number;
          volume?: number;
          muted?: boolean;
        };
      };
      if (!res.ok || !data.ok) {
        this.lanCastActive = false;
        this.state.connecting = false;
        this.state.connected = false;
        this.state.playerState = 'IDLE';
        this.emit();
        return {
          ok: false,
          message: data.error || 'Nem sikerült elindítani a videót a Chromecaston.',
        };
      }

      this.lanCastActive = true;
      this.state.connecting = false;
      this.state.connected = true;
      this.state.deviceName = data.status?.deviceName || params.device.name;
      this.state.playerState = data.status?.playerState || 'PLAYING';
      if (typeof data.status?.duration === 'number' && data.status.duration > 0) {
        this.state.duration = data.status.duration;
      }
      if (typeof data.status?.volume === 'number') this.state.volume = data.status.volume;
      if (typeof data.status?.muted === 'boolean') this.state.muted = data.status.muted;
      this.state.lastDroppedCast = null;
      saveLastCastSnapshot(null);
      this.updateMediaSessionForCast();
      this.startPolling();
      this.emit();
      return {
        ok: true,
        message: `Elindítva a háttérben: ${this.state.deviceName} (${params.source.quality}). A telefont nyugodtan lezárhatod!`,
      };
    } catch (err) {
      this.lanCastActive = false;
      this.state.connecting = false;
      this.state.connected = false;
      this.state.playerState = 'IDLE';
      this.emit();
      return {
        ok: false,
        message: (err as Error).message || 'Nem sikerült elérni az otthoni Cast szervert.',
      };
    }
  }

  private saveProgressFromCast(force = false, markWatched = false, overridePos?: number) {
    const job = this.activeCastJob;
    if (!job?.slug) return;
    const now = Date.now();
    if (!force && !markWatched && now - this.lastProgressSavedAt < 4000) return;

    const pos = Math.max(
      0,
      Math.floor(overridePos !== undefined ? overridePos : this.lastValidTime || this.state.currentTime)
    );
    const dur = Math.floor(this.state.duration || job.durationSeconds || 0);
    if (!markWatched && pos <= 3) return;

    this.lastProgressSavedAt = now;
    if (markWatched) {
      this.markedWatchedForCurrent = true;
    }

    upsertWatchProgress({
      slug: job.slug,
      source: job.sourceName,
      title: job.title,
      posterUrl: job.posterUrl,
      type: job.mediaType || (job.season ? 'series' : 'movie'),
      season: job.season,
      episode: job.episode,
      positionSeconds: pos,
      durationSeconds: dur,
      totalSeasons: job.totalSeasons,
      markWatched,
    });
  }

  private buildDroppedSnapshot(positionSeconds: number, reason?: string): LastDroppedCast | null {
    const job = this.activeCastJob;
    if (!job) return null;
    return {
      slug: job.slug,
      source: job.sourceName,
      mediaType: job.mediaType,
      season: job.season,
      episode: job.episode,
      totalSeasons: job.totalSeasons,
      title: job.title,
      subtitle: job.subtitle,
      posterUrl: job.posterUrl,
      positionSeconds: Math.max(0, Math.floor(positionSeconds)),
      durationSeconds: Math.floor(this.state.duration || job.durationSeconds || 0),
      quality: this.state.quality || job.source?.quality || 'Auto',
      url: job.source?.url,
      mimeType: job.source?.mimeType,
      youtubeVideoId: job.youtubeVideoId,
      embedUrl: job.embedUrl,
      droppedAt: Date.now(),
      reason,
    };
  }

  private markDroppedAndSave(positionSeconds: number, reason: string) {
    const safePos = Math.max(0, Math.floor(positionSeconds));
    this.saveProgressFromCast(true, false, safePos);
    const snap = this.buildDroppedSnapshot(safePos, reason);
    if (snap) {
      saveLastCastSnapshot(snap);
      this.state.lastDroppedCast = snap;
    }
  }

  private handleNativeCastStatusEvent(data: Record<string, unknown>) {
    const idleReason = typeof data.idleReason === 'string' ? data.idleReason : '';
    const lastPos =
      typeof data.lastKnownPositionSeconds === 'number'
        ? data.lastKnownPositionSeconds
        : this.lastValidTime;
    const recoveryExhausted = Boolean(data.recoveryExhausted);

    if (idleReason === 'FINISHED') {
      this.handlePlaybackFinished();
      return;
    }
    if (idleReason === 'CANCELED') {
      this.clearAutoNextTimers();
      this.saveProgressFromCast(true, false, lastPos);
      this.state.connected = false;
      this.state.reconnecting = false;
      this.state.playerState = 'IDLE';
      this.stopPolling();
      this.emit();
      return;
    }
    if (recoveryExhausted && !this.explicitlyStopped) {
      const resumePos = Math.max(0, Math.floor(lastPos));
      this.recoveryInFlight = false;
      this.state.reconnecting = false;
      this.state.connected = Boolean(data.connected);
      this.state.playerState = 'IDLE';
      this.markDroppedAndSave(resumePos, idleReason || 'ERROR');
      this.setTemporaryNotice(
        resumePos > 5
          ? `A TV lejátszása megszakadt (${formatClock(resumePos)}). Koppints a Folytatás gombra!`
          : 'A TV lejátszása megszakadt.',
        0
      );
      this.stopPolling();
      return;
    }
    if (data.connected && data.playerState === 'PLAYING') {
      this.state.connected = true;
      this.state.reconnecting = false;
      this.state.playerState = 'PLAYING';
      this.state.lastDroppedCast = null;
      saveLastCastSnapshot(null);
      this.emit();
    }
  }

  private clearAutoNextTimers() {
    if (this.autoNextTimer !== null) {
      window.clearInterval(this.autoNextTimer);
      this.autoNextTimer = null;
    }
    this.autoNextInFlight = false;
    this.pendingNextEpisode = null;
    this.state.pendingAutoNext = null;
  }

  private handlePlaybackFinished() {
    this.saveProgressFromCast(true, true, Math.floor(this.state.duration || this.lastValidTime));
    if (
      loadAutoPlayNext() &&
      !this.explicitlyStopped &&
      !this.autoNextInFlight &&
      !this.state.pendingAutoNext &&
      this.activeCastJob?.mediaType === 'series' &&
      this.activeCastJob.slug &&
      this.activeCastJob.season &&
      this.activeCastJob.episode &&
      this.activeCastJob.kind !== 'youtube'
    ) {
      void this.prepareAutoNextSeriesEpisode();
      return;
    }
    this.finishPlaybackCleanly();
  }

  private async prepareAutoNextSeriesEpisode() {
    const job = this.activeCastJob;
    if (!job?.slug || !job.season || !job.episode) {
      this.finishPlaybackCleanly();
      return;
    }

    this.autoNextInFlight = true;
    this.stopPolling();
    this.state.playerState = 'IDLE';
    this.emit();

    try {
      const detail = await fetchMediaDetail(job.slug, job.sourceName);
      if (this.explicitlyStopped) {
        this.autoNextInFlight = false;
        return;
      }

      const currentSeason = job.season;
      const currentEpisode = job.episode;
      let currentEps = detail.episodesBySeason[currentSeason] || [];
      if (currentEps.length === 0) {
        currentEps = await fetchSeasonEpisodes(job.slug, currentSeason, job.sourceName).catch(
          () => []
        );
      }

      let nextSeason = currentSeason;
      let nextEpisode = 0;
      let nextEpUrl: string | undefined;

      const nextInSame =
        currentEps.find((e) => e.episode === currentEpisode + 1) ||
        currentEps.find((e) => e.episode > currentEpisode);

      if (nextInSame) {
        nextEpisode = nextInSame.episode;
        nextEpUrl = nextInSame.url || undefined;
      } else {
        const sIdx = detail.seasons.indexOf(currentSeason);
        if (sIdx !== -1 && sIdx + 1 < detail.seasons.length) {
          nextSeason = detail.seasons[sIdx + 1];
          let nextSeasonEps = detail.episodesBySeason[nextSeason] || [];
          if (nextSeasonEps.length === 0) {
            nextSeasonEps = await fetchSeasonEpisodes(job.slug, nextSeason, job.sourceName).catch(
              () => []
            );
          }
          if (nextSeasonEps.length > 0) {
            nextEpisode = nextSeasonEps[0].episode;
            nextEpUrl = nextSeasonEps[0].url || undefined;
          } else {
            nextEpisode = 1;
          }
        }
      }

      if (!nextEpisode || this.explicitlyStopped) {
        this.autoNextInFlight = false;
        if (!this.explicitlyStopped) {
          this.finishPlaybackCleanly();
        }
        return;
      }

      this.pendingNextEpisode = {
        season: nextSeason,
        episode: nextEpisode,
        episodeUrl: nextEpUrl,
        totalSeasons: detail.seasons.length || job.totalSeasons,
      };
      this.state.pendingAutoNext = {
        season: nextSeason,
        episode: nextEpisode,
        title: job.title,
        subtitle: `${nextSeason}. évad ${nextEpisode}. rész`,
        countdownSeconds: 5,
      };
      this.emit();

      if (this.autoNextTimer !== null) {
        window.clearInterval(this.autoNextTimer);
      }
      this.autoNextTimer = window.setInterval(() => {
        const pending = this.state.pendingAutoNext;
        if (!pending) {
          if (this.autoNextTimer !== null) {
            window.clearInterval(this.autoNextTimer);
            this.autoNextTimer = null;
          }
          return;
        }
        const nextSec = pending.countdownSeconds - 1;
        if (nextSec <= 0) {
          if (this.autoNextTimer !== null) {
            window.clearInterval(this.autoNextTimer);
            this.autoNextTimer = null;
          }
          void this.launchPendingAutoNext();
        } else {
          this.state.pendingAutoNext = { ...pending, countdownSeconds: nextSec };
          this.emit();
        }
      }, 1000);
    } catch {
      this.autoNextInFlight = false;
      this.finishPlaybackCleanly();
    }
  }

  private async launchPendingAutoNext() {
    const target = this.pendingNextEpisode;
    const job = this.activeCastJob;
    if (!target || !job?.slug || this.explicitlyStopped) {
      this.clearAutoNextTimers();
      this.finishPlaybackCleanly();
      return;
    }

    if (this.autoNextTimer !== null) {
      window.clearInterval(this.autoNextTimer);
      this.autoNextTimer = null;
    }
    this.pendingNextEpisode = null;
    this.state.pendingAutoNext = null;
    this.state.connecting = true;
    this.emit();

    const subtitle = `${target.season}. évad ${target.episode}. rész`;

    try {
      const resolved = await resolveVideoStream({
        slug: job.slug,
        season: target.season,
        episode: target.episode,
        episodeUrl: target.episodeUrl,
        source: job.sourceName,
      });

      if (this.explicitlyStopped) {
        this.autoNextInFlight = false;
        return;
      }

      if (resolved.sources.length > 0) {
        const prefQ = job.source?.quality || loadPreferredQuality();
        const chosen =
          resolved.sources.find((s) => s.quality === prefQ && s.mimeType.includes('mp4')) ||
          resolved.sources.find((s) => s.mimeType.includes('mp4')) ||
          resolved.sources.find((s) => !s.mimeType.includes('webm')) ||
          resolved.sources[0];

        this.autoNextInFlight = false;
        await this.castSource({
          source: chosen,
          title: job.title,
          subtitle,
          posterUrl: job.posterUrl || resolved.posterUrl,
          startPosition: 0,
          durationSeconds: resolved.durationSeconds,
          mediaContext: {
            slug: job.slug,
            source: job.sourceName,
            mediaType: 'series',
            season: target.season,
            episode: target.episode,
            totalSeasons: target.totalSeasons || job.totalSeasons,
            allSources: resolved.sources,
          },
        });
        return;
      }

      if (resolved.embedUrl && this.isNativeAndroid()) {
        this.autoNextInFlight = false;
        await this.castEmbed({
          embedUrl: resolved.embedUrl,
          title: job.title,
          subtitle,
          posterUrl: job.posterUrl || resolved.posterUrl,
          startPosition: 0,
          durationSeconds: resolved.durationSeconds,
          mediaContext: {
            slug: job.slug,
            source: job.sourceName,
            mediaType: 'series',
            season: target.season,
            episode: target.episode,
            totalSeasons: target.totalSeasons || job.totalSeasons,
          },
        });
        return;
      }

      this.autoNextInFlight = false;
      this.finishPlaybackCleanly();
      this.setTemporaryNotice('A következő rész nem tölthető be automatikusan TV-re.');
    } catch {
      this.autoNextInFlight = false;
      this.finishPlaybackCleanly();
      this.setTemporaryNotice('Nem sikerült betölteni a következő részt TV-re.');
    }
  }

  playNextCastNow() {
    if (!this.pendingNextEpisode) return;
    void this.launchPendingAutoNext();
  }

  cancelAutoNext() {
    this.stopCast();
  }

  private finishPlaybackCleanly() {
    this.clearAutoNextTimers();
    this.saveProgressFromCast(true, true, Math.floor(this.state.duration || this.lastValidTime));
    this.explicitlyStopped = true;
    this.recoveryInFlight = false;
    this.state.reconnecting = false;
    this.state.connected = false;
    this.state.deviceName = null;
    this.state.playerState = 'IDLE';
    this.state.lastDroppedCast = null;
    this.state.statusNotice = null;
    saveLastCastSnapshot(null);
    this.stopPolling();
    this.emit();
  }

  private async handleCastInterruption(rawResumePos: number, reason: string) {
    if (this.explicitlyStopped || this.recoveryInFlight) return;
    const now = Date.now();
    if (now - this.lastRecoveryAtMs < 4500) return;

    const resumePos = Math.max(0, Math.floor(rawResumePos));
    this.markDroppedAndSave(resumePos, reason);

    const job = this.activeCastJob;
    if (!job || this.recoveryAttempts >= 3) {
      this.state.reconnecting = false;
      this.state.connected = false;
      this.state.playerState = 'IDLE';
      this.stopPolling();
      this.setTemporaryNotice(
        resumePos > 5
          ? `Átküldés megszakadt (${formatClock(resumePos)}). Folytathatod TV-n innen.`
          : 'Az átküldés megszakadt.',
        0
      );
      return;
    }

    this.recoveryAttempts++;
    this.lastRecoveryAtMs = now;
    this.recoveryInFlight = true;
    this.state.reconnecting = true;
    this.setTemporaryNotice(
      `Kapcsolat megszakadt — folytatás innen: ${formatClock(resumePos)} (${this.recoveryAttempts}/3)...`,
      0
    );

    await new Promise((resolve) => window.setTimeout(resolve, 1100));
    if (this.explicitlyStopped) {
      this.recoveryInFlight = false;
      this.state.reconnecting = false;
      this.emit();
      return;
    }

    try {
      let ok = false;

      if (job.kind === 'source') {
        let chosenSource = job.source;
        let resolvedPoster = job.posterUrl;
        let resolvedDur = job.durationSeconds;

        // Re-resolve fresh stream links (critical for Videa CDN/token drops)
        if (job.slug) {
          try {
            const fresh = await resolveVideoStream({
              slug: job.slug,
              season: job.season,
              episode: job.episode,
              source: job.sourceName,
            });
            if (fresh.sources.length > 0) {
              job.allSources = fresh.sources;
              if (fresh.posterUrl) resolvedPoster = fresh.posterUrl;
              if (fresh.durationSeconds) resolvedDur = fresh.durationSeconds;
              const wantedQ = chosenSource?.quality || this.state.quality;
              const isCurrentWebm = chosenSource?.mimeType.includes('webm');
              // On 2nd+ drop of a WebM stream (frequent on Videa), fall back to MP4 if available
              if (this.recoveryAttempts >= 2 && isCurrentWebm) {
                chosenSource =
                  fresh.sources.find((s) => s.mimeType.includes('mp4')) ||
                  fresh.sources.find((s) => s.quality === wantedQ) ||
                  fresh.sources[0];
              } else {
                chosenSource =
                  fresh.sources.find(
                    (s) => s.quality === wantedQ && s.mimeType === chosenSource?.mimeType
                  ) ||
                  fresh.sources.find((s) => s.quality === wantedQ) ||
                  fresh.sources.find((s) => s.mimeType.includes('mp4')) ||
                  fresh.sources[0];
              }
            }
          } catch {
            // Keep existing source if re-resolve fails temporarily
            if (this.recoveryAttempts >= 2 && chosenSource?.mimeType.includes('webm') && job.allSources) {
              chosenSource = job.allSources.find((s) => s.mimeType.includes('mp4')) || chosenSource;
            }
          }
        }

        if (chosenSource) {
          const res = await this.castSource({
            source: chosenSource,
            title: job.title,
            subtitle: job.subtitle,
            posterUrl: resolvedPoster,
            startPosition: resumePos,
            durationSeconds: resolvedDur,
            isAutoRetry: true,
            mediaContext: {
              slug: job.slug,
              source: job.sourceName,
              mediaType: job.mediaType,
              season: job.season,
              episode: job.episode,
              totalSeasons: job.totalSeasons,
              allSources: job.allSources,
            },
          });
          ok = res.ok;
        }
      } else if (job.kind === 'youtube' && job.youtubeVideoId) {
        const res = await this.castYouTube({
          videoId: job.youtubeVideoId,
          title: job.title,
          subtitle: job.subtitle,
          posterUrl: job.posterUrl,
          startPosition: resumePos,
          durationSeconds: job.durationSeconds,
          isAutoRetry: true,
          mediaContext: {
            slug: job.slug,
            source: job.sourceName,
            mediaType: job.mediaType,
            season: job.season,
            episode: job.episode,
            totalSeasons: job.totalSeasons,
          },
        });
        ok = res.ok;
      } else if (job.kind === 'embed' && job.embedUrl) {
        const res = await this.castEmbed({
          embedUrl: job.embedUrl,
          title: job.title,
          subtitle: job.subtitle,
          posterUrl: job.posterUrl,
          startPosition: resumePos,
          durationSeconds: job.durationSeconds,
          mediaContext: {
            slug: job.slug,
            source: job.sourceName,
            mediaType: job.mediaType,
            season: job.season,
            episode: job.episode,
            totalSeasons: job.totalSeasons,
          },
        });
        ok = res.ok;
      }

      this.recoveryInFlight = false;
      this.state.reconnecting = false;

      if (ok) {
        this.state.lastDroppedCast = null;
        saveLastCastSnapshot(null);
        this.setTemporaryNotice(`Folytatva innen: ${formatClock(resumePos)}`, 5000);
      } else {
        this.state.connected = false;
        this.state.playerState = 'IDLE';
        this.stopPolling();
        this.setTemporaryNotice(
          `Átküldés megszakadt (${formatClock(resumePos)}). Koppints a Folytatásra!`,
          0
        );
      }
    } catch {
      this.recoveryInFlight = false;
      this.state.reconnecting = false;
      this.state.connected = false;
      this.state.playerState = 'IDLE';
      this.stopPolling();
      this.setTemporaryNotice(
        `Átküldés megszakadt (${formatClock(resumePos)}). Koppints a Folytatásra!`,
        0
      );
    }
  }

  private updateMediaSessionForCast() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!this.state.connected) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: this.state.mediaTitle || 'JobbMintATv',
        artist: this.state.deviceName || 'Chromecast / Android TV',
        artwork: this.state.posterUrl ? [{ src: this.state.posterUrl }] : [],
      });
      navigator.mediaSession.playbackState =
        this.state.playerState === 'PLAYING' ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => this.togglePlayPause());
      navigator.mediaSession.setActionHandler('pause', () => this.togglePlayPause());
      navigator.mediaSession.setActionHandler('seekbackward', () =>
        this.seekTo(this.state.currentTime - 15)
      );
      navigator.mediaSession.setActionHandler('seekforward', () =>
        this.seekTo(this.state.currentTime + 15)
      );
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') this.seekTo(details.seekTime);
      });
    } catch {
      // ignore
    }
  }

  private syncSessionState() {
    try {
      const ctx = window.cast?.framework?.CastContext?.getInstance();
      const session = ctx?.getCurrentSession();
      if (session) {
        const device = session.getCastDevice();
        const media = session.getMediaSession();
        this.state.connected = true;
        this.state.connecting = false;
        this.state.deviceName = device?.friendlyName || 'Chromecast / Android TV';
        const vol = session.getVolume?.();
        if (typeof vol === 'number' && !Number.isNaN(vol)) {
          this.state.volume = Math.max(0, Math.min(1, vol));
        }
        if (typeof session.isMute === 'function') {
          this.state.muted = Boolean(session.isMute());
        }
        if (media) {
          const ps = media.playerState || 'IDLE';
          this.state.playerState =
            ps === 'PLAYING' || ps === 'PAUSED' || ps === 'BUFFERING' ? ps : 'IDLE';
          const est = Math.floor(media.getEstimatedTime?.() || 0);
          if (ps !== 'IDLE' && est > 0) {
            this.lastValidTime = est;
            this.state.currentTime = est;
          }
          if (media.media?.duration) {
            this.state.duration = Math.floor(media.media.duration);
          }
          this.state.mediaTitle = media.media?.metadata?.title || this.state.mediaTitle;
        }
        this.updateMediaSessionForCast();
        this.startPolling();
      } else {
        const wasConnected = this.state.connected;
        this.state.connected = false;
        this.state.connecting = false;
        this.state.deviceName = null;
        this.state.playerState = 'IDLE';
        this.stopPolling();
        if (wasConnected && !this.explicitlyStopped && this.lastValidTime > 10) {
          const resumePos = Math.max(0, this.lastValidTime - 3);
          this.markDroppedAndSave(resumePos, 'SESSION_ENDED');
        }
      }
      this.emit();
    } catch {
      // ignore
    }
  }

  private startPolling() {
    if (this.pollTimer !== null) return;
    this.pollTimer = window.setInterval(async () => {
      if (!this.state.connected && !this.state.reconnecting) {
        this.stopPolling();
        return;
      }

      if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast?.getStatus) {
        try {
          const status = await window.Capacitor.Plugins.JobbMintaCast.getStatus();
          if (typeof status.reconnecting === 'boolean' && !this.recoveryInFlight) {
            this.state.reconnecting = status.reconnecting;
          }
          if (typeof status.lastKnownPositionSeconds === 'number' && status.lastKnownPositionSeconds > this.lastValidTime) {
            this.lastValidTime = status.lastKnownPositionSeconds;
          }

          if (!status.connected) {
            if (status.reconnecting || this.recoveryInFlight) {
              this.state.connected = false;
              this.state.playerState = 'IDLE';
              this.emit();
              return;
            }
            if (!this.explicitlyStopped && this.lastValidTime > 5) {
              const resumePos = Math.max(0, this.lastValidTime - 3);
              this.handleCastInterruption(resumePos, status.idleReason || 'DISCONNECTED');
              return;
            }
            this.state.connected = false;
            this.state.deviceName = null;
            this.state.playerState = 'IDLE';
            this.stopPolling();
            this.emit();
            return;
          }

          this.state.connected = true;
          if (status.deviceName) this.state.deviceName = status.deviceName;
          if (status.playerState) this.state.playerState = status.playerState;
          if (typeof status.duration === 'number' && status.duration > 0) {
            this.state.duration = status.duration;
          }
          if (typeof status.volume === 'number') this.state.volume = status.volume;
          if (typeof status.muted === 'boolean') this.state.muted = status.muted;

          if (status.playerState !== 'IDLE') {
            this.healthyPlayingSinceMs =
              status.playerState === 'PLAYING'
                ? this.healthyPlayingSinceMs || Date.now()
                : 0;
            if (
              status.playerState === 'PLAYING' &&
              this.healthyPlayingSinceMs > 0 &&
              Date.now() - this.healthyPlayingSinceMs > 15000
            ) {
              this.recoveryAttempts = 0;
            }

            if (typeof status.currentTime === 'number' && status.currentTime > 0) {
              this.lastValidTime = status.currentTime;
              this.state.currentTime = status.currentTime;
            }
            if (
              !this.markedWatchedForCurrent &&
              this.state.duration > 30 &&
              this.lastValidTime / this.state.duration >= 0.85
            ) {
              this.saveProgressFromCast(true, true, this.lastValidTime);
            } else {
              this.saveProgressFromCast(status.playerState === 'PAUSED', false);
            }
          } else {
            this.healthyPlayingSinceMs = 0;
            if (status.idleReason === 'FINISHED') {
              this.handlePlaybackFinished();
              return;
            }
            if (status.idleReason === 'CANCELED') {
              this.saveProgressFromCast(true, false, this.lastValidTime);
              this.explicitlyStopped = true;
              this.state.playerState = 'IDLE';
              this.emit();
              return;
            }
            if (
              (status.idleReason === 'ERROR' || status.idleReason === 'INTERRUPTED') &&
              !this.explicitlyStopped &&
              !this.recoveryInFlight
            ) {
              const resumePos = Math.max(
                0,
                Math.max(this.lastValidTime, status.lastKnownPositionSeconds || 0) - 3
              );
              this.handleCastInterruption(resumePos, status.idleReason);
              return;
            }
          }
          this.emit();
        } catch {
          // ignore
        }
        return;
      }

      if (this.lanCastActive) {
        try {
          const base = getApiBase();
          const res = await fetch(`${base}/api/cast/status`, {
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) return;
          const status = (await res.json()) as {
            connected?: boolean;
            deviceName?: string;
            playerState?: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
            idleReason?: 'NONE' | 'FINISHED' | 'CANCELED' | 'INTERRUPTED' | 'ERROR';
            currentTime?: number;
            duration?: number;
            volume?: number;
            muted?: boolean;
          };
          if (!status.connected) {
            this.lanCastActive = false;
            this.state.connected = false;
            this.state.deviceName = null;
            this.state.playerState = 'IDLE';
            this.stopPolling();
            this.emit();
            return;
          }
          this.state.connected = true;
          if (status.deviceName) this.state.deviceName = status.deviceName;
          if (status.playerState) this.state.playerState = status.playerState;
          if (typeof status.duration === 'number' && status.duration > 0) {
            this.state.duration = status.duration;
          }
          if (typeof status.volume === 'number') this.state.volume = status.volume;
          if (typeof status.muted === 'boolean') this.state.muted = status.muted;
          if (status.playerState !== 'IDLE') {
            if (typeof status.currentTime === 'number' && status.currentTime > 0) {
              this.lastValidTime = status.currentTime;
              this.state.currentTime = status.currentTime;
            }
            if (
              !this.markedWatchedForCurrent &&
              this.state.duration > 30 &&
              this.lastValidTime / this.state.duration >= 0.85
            ) {
              this.saveProgressFromCast(true, true, this.lastValidTime);
            } else {
              this.saveProgressFromCast(status.playerState === 'PAUSED', false);
            }
          } else if (status.idleReason === 'FINISHED') {
            this.handlePlaybackFinished();
            return;
          } else if (status.idleReason === 'CANCELED') {
            this.saveProgressFromCast(true, false, this.lastValidTime);
            this.explicitlyStopped = true;
            this.state.playerState = 'IDLE';
          }
          this.emit();
        } catch {
          // ignore transient poll errors
        }
        return;
      }

      // Web Cast Sender SDK polling
      try {
        const session = window.cast?.framework?.CastContext?.getInstance()?.getCurrentSession();
        const media = session?.getMediaSession();
        if (session) {
          const vol = session.getVolume?.();
          if (typeof vol === 'number' && !Number.isNaN(vol)) {
            this.state.volume = Math.max(0, Math.min(1, vol));
          }
          if (typeof session.isMute === 'function') {
            this.state.muted = Boolean(session.isMute());
          }
        }
        if (media) {
          const ps = media.playerState || 'IDLE';
          this.state.playerState =
            ps === 'PLAYING' || ps === 'PAUSED' || ps === 'BUFFERING' ? ps : 'IDLE';
          if (ps !== 'IDLE') {
            const est = Math.floor(media.getEstimatedTime?.() || 0);
            if (est > 0) {
              this.lastValidTime = est;
              this.state.currentTime = est;
            }
            if (media.media?.duration) {
              this.state.duration = Math.floor(media.media.duration);
            }
            if (
              !this.markedWatchedForCurrent &&
              this.state.duration > 30 &&
              this.lastValidTime / this.state.duration >= 0.85
            ) {
              this.saveProgressFromCast(true, true, this.lastValidTime);
            } else {
              this.saveProgressFromCast(ps === 'PAUSED', false);
            }
          } else if (media.idleReason === 'FINISHED') {
            this.handlePlaybackFinished();
            return;
          } else if (
            (media.idleReason === 'ERROR' || media.idleReason === 'INTERRUPTED') &&
            !this.explicitlyStopped
          ) {
            const resumePos = Math.max(0, this.lastValidTime - 3);
            this.handleCastInterruption(resumePos, media.idleReason);
            return;
          }
          this.emit();
        }
      } catch {
        // ignore
      }
    }, 1000);
  }

  private stopPolling() {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async castSource(params: {
    source: VideoSource;
    title: string;
    subtitle?: string;
    posterUrl?: string;
    startPosition?: number;
    durationSeconds?: number;
    forcePicker?: boolean;
    isAutoRetry?: boolean;
    mediaContext?: CastMediaContext;
  }): Promise<{ ok: boolean; message: string }> {
    const streamUrl = params.source.url;

    const absolutePoster = params.posterUrl
      ? params.posterUrl.startsWith('http')
        ? params.posterUrl
        : new URL(params.posterUrl, window.location.origin).toString()
      : undefined;

    if (!params.isAutoRetry) {
      this.recoveryAttempts = 0;
      this.recoveryInFlight = false;
    }
    this.clearAutoNextTimers();
    this.explicitlyStopped = false;
    this.markedWatchedForCurrent = false;
    this.healthyPlayingSinceMs = 0;
    this.lastValidTime = Math.max(0, Math.floor(params.startPosition || 0));

    this.activeCastJob = {
      kind: 'source',
      slug: params.mediaContext?.slug,
      sourceName: params.mediaContext?.source,
      mediaType: params.mediaContext?.mediaType,
      season: params.mediaContext?.season,
      episode: params.mediaContext?.episode,
      totalSeasons: params.mediaContext?.totalSeasons,
      title: params.title,
      subtitle: params.subtitle,
      posterUrl: absolutePoster,
      durationSeconds: params.durationSeconds,
      source: params.source,
      allSources: params.mediaContext?.allSources || [params.source],
    };

    this.state.quality = params.source.quality;
    this.state.mediaTitle = params.title;
    this.state.posterUrl = absolutePoster;
    this.state.slug = params.mediaContext?.slug;
    this.state.mediaType = params.mediaContext?.mediaType;
    this.state.season = params.mediaContext?.season;
    this.state.episode = params.mediaContext?.episode;
    this.state.currentTime = this.lastValidTime;
    if (params.durationSeconds && params.durationSeconds > 0) {
      this.state.duration = Math.floor(params.durationSeconds);
    }

    // 1. Native Android Capacitor Google Cast Plugin (in APK)
    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      this.state.connecting = true;
      this.emit();
      try {
        const res = await window.Capacitor.Plugins.JobbMintaCast.discoverAndCast({
          url: streamUrl,
          title: params.title,
          subtitle: params.subtitle,
          posterUrl: absolutePoster,
          mimeType: params.source.mimeType || 'video/mp4',
          positionSeconds: params.startPosition || 0,
          durationSeconds: params.durationSeconds || 0,
          forcePicker: params.forcePicker,
          isAutoRetry: params.isAutoRetry,
        });
        this.state.connecting = false;
        this.state.connected = res.connected;
        this.state.deviceName = res.connected ? res.deviceName || 'Android TV / Chromecast' : null;
        this.state.playerState = res.connected ? 'PLAYING' : 'IDLE';
        if (res.connected) {
          this.state.reconnecting = false;
          this.state.lastDroppedCast = null;
          saveLastCastSnapshot(null);
          this.updateMediaSessionForCast();
          this.startPolling();
        } else {
          this.stopPolling();
        }
        this.emit();
        return {
          ok: res.connected,
          message: res.connected
            ? `Átküldve a TV-re: ${this.state.deviceName} (${params.source.quality}). A TV közvetlenül játssza le, a telefon lezárható.`
            : 'Nem található TV / Chromecast a hálózaton. Ellenőrizd, hogy ugyanazon a Wi-Fi-n vagytok-e.',
        };
      } catch (err) {
        this.state.connecting = false;
        this.state.connected = false;
        this.state.deviceName = null;
        this.state.playerState = 'IDLE';
        this.stopPolling();
        this.emit();
        return { ok: false, message: (err as Error).message || 'Cast hiba.' };
      }
    }

    // 2. Google Cast Web Sender SDK (Chrome Android & Desktop)
    if (window.cast?.framework && window.chrome?.cast) {
      this.state.connecting = true;
      this.emit();
      try {
        const ctx = window.cast.framework.CastContext.getInstance();
        let session = params.forcePicker ? null : ctx.getCurrentSession();
        if (params.forcePicker && ctx.getCurrentSession()) {
          ctx.endCurrentSession(true);
        }
        if (!session) {
          await ctx.requestSession();
          session = ctx.getCurrentSession();
        }
        if (!session) {
          this.state.connecting = false;
          this.emit();
          return { ok: false, message: 'Nem lett kiválasztva TV eszköz.' };
        }

        const mediaInfo = new window.chrome.cast.media.MediaInfo(
          streamUrl,
          params.source.mimeType || 'video/mp4'
        );
        const metadata = new window.chrome.cast.media.GenericMediaMetadata();
        metadata.title = params.title;
        if (params.subtitle) metadata.subtitle = params.subtitle;
        if (absolutePoster) metadata.images = [{ url: absolutePoster }];
        mediaInfo.metadata = metadata;
        mediaInfo.streamType = window.chrome.cast.media.StreamType.BUFFERED;
        if (params.durationSeconds && params.durationSeconds > 0) {
          mediaInfo.duration = Math.floor(params.durationSeconds);
        }

        const req = new window.chrome.cast.media.LoadRequest(mediaInfo);
        req.autoplay = true;
        req.currentTime = params.startPosition || 0;

        await session.loadMedia(req);
        this.state.reconnecting = false;
        this.state.lastDroppedCast = null;
        saveLastCastSnapshot(null);
        this.syncSessionState();
        return {
          ok: true,
          message: `Átküldve (${params.source.quality}): ${session.getCastDevice()?.friendlyName || 'TV'}. A TV közvetlenül játssza le, a telefon kikapcsolható.`,
        };
      } catch (err) {
        this.state.connecting = false;
        this.emit();
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('cancel')) {
          return { ok: false, message: 'Az eszközválasztás megszakítva.' };
        }
        return {
          ok: false,
          message: 'A böngésző nem talált aktív Chromecast eszközt. Használd a Chrome-ot vagy a külső lejátszót!',
        };
      }
    }

    return {
      ok: false,
      message:
        'A Google Cast ebben a böngészőben nem aktív (használd a Chrome böngészőt, az Android APK-t, vagy a külső lejátszó gombot).',
    };
  }

  async resumeLastDroppedCast(): Promise<{ ok: boolean; message: string }> {
    const snap = this.state.lastDroppedCast || loadLastCastSnapshot();
    if (!snap) {
      return { ok: false, message: 'Nincs folytatható félbeszakadt átküldés.' };
    }

    this.recoveryAttempts = 0;
    this.explicitlyStopped = false;
    this.state.connecting = true;
    this.emit();

    const pos = Math.max(0, Math.floor(snap.positionSeconds || 0));

    try {
      if (snap.slug) {
        try {
          const fresh = await resolveVideoStream({
            slug: snap.slug,
            season: snap.season,
            episode: snap.episode,
            source: snap.source,
          });
          if (fresh.sources.length > 0) {
            const chosen =
              fresh.sources.find((s) => s.quality === snap.quality && s.mimeType.includes('mp4')) ||
              fresh.sources.find((s) => s.quality === snap.quality) ||
              fresh.sources.find((s) => s.mimeType.includes('mp4')) ||
              fresh.sources[0];

            const res = await this.castSource({
              source: chosen,
              title: snap.title,
              subtitle: snap.subtitle,
              posterUrl: snap.posterUrl || fresh.posterUrl,
              startPosition: pos,
              durationSeconds: snap.durationSeconds || fresh.durationSeconds,
              mediaContext: {
                slug: snap.slug,
                source: snap.source,
                mediaType: snap.mediaType,
                season: snap.season,
                episode: snap.episode,
                totalSeasons: snap.totalSeasons,
                allSources: fresh.sources,
              },
            });
            if (res.ok) {
              this.setTemporaryNotice(`Folytatva innen: ${formatClock(pos)}`, 5000);
            }
            return res;
          }
          if (fresh.embedUrl && !fresh.embedUrl.includes('youtube')) {
            return await this.castEmbed({
              embedUrl: fresh.embedUrl,
              title: snap.title,
              subtitle: snap.subtitle,
              posterUrl: snap.posterUrl || fresh.posterUrl,
              startPosition: pos,
              durationSeconds: snap.durationSeconds || fresh.durationSeconds,
              mediaContext: {
                slug: snap.slug,
                source: snap.source,
                mediaType: snap.mediaType,
                season: snap.season,
                episode: snap.episode,
                totalSeasons: snap.totalSeasons,
              },
            });
          }
        } catch {
          // Fall through to saved URL
        }
      }

      if (snap.url) {
        const res = await this.castSource({
          source: {
            quality: snap.quality || '720p',
            height: Number.parseInt(snap.quality, 10) || 720,
            mimeType: snap.mimeType || 'video/mp4',
            url: snap.url,
            proxyUrl: snap.url,
            isHd: true,
          },
          title: snap.title,
          subtitle: snap.subtitle,
          posterUrl: snap.posterUrl,
          startPosition: pos,
          durationSeconds: snap.durationSeconds,
          mediaContext: {
            slug: snap.slug,
            source: snap.source,
            mediaType: snap.mediaType,
            season: snap.season,
            episode: snap.episode,
            totalSeasons: snap.totalSeasons,
          },
        });
        if (res.ok) {
          this.setTemporaryNotice(`Folytatva innen: ${formatClock(pos)}`, 5000);
        }
        return res;
      }

      if (snap.youtubeVideoId) {
        return await this.castYouTube({
          videoId: snap.youtubeVideoId,
          title: snap.title,
          subtitle: snap.subtitle,
          posterUrl: snap.posterUrl,
          startPosition: pos,
          durationSeconds: snap.durationSeconds,
          mediaContext: {
            slug: snap.slug,
            source: snap.source,
            mediaType: snap.mediaType,
            season: snap.season,
            episode: snap.episode,
            totalSeasons: snap.totalSeasons,
          },
        });
      }

      if (snap.embedUrl) {
        return await this.castEmbed({
          embedUrl: snap.embedUrl,
          title: snap.title,
          subtitle: snap.subtitle,
          posterUrl: snap.posterUrl,
          startPosition: pos,
          durationSeconds: snap.durationSeconds,
          mediaContext: {
            slug: snap.slug,
            source: snap.source,
            mediaType: snap.mediaType,
            season: snap.season,
            episode: snap.episode,
            totalSeasons: snap.totalSeasons,
          },
        });
      }
    } finally {
      this.state.connecting = false;
      this.emit();
    }

    return { ok: false, message: 'Nem sikerült újra elindítani a videót.' };
  }

  dismissLastDroppedCast() {
    this.state.lastDroppedCast = null;
    this.state.statusNotice = null;
    saveLastCastSnapshot(null);
    this.emit();
  }

  async resetCastSession(): Promise<void> {
    this.saveProgressFromCast(true);
    this.explicitlyStopped = true;
    this.recoveryInFlight = false;
    this.state.connecting = false;
    this.state.reconnecting = false;
    this.state.connected = false;
    this.state.deviceName = null;
    this.state.playerState = 'IDLE';
    this.state.statusNotice = null;
    this.stopPolling();
    this.emit();

    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      if (window.Capacitor.Plugins.JobbMintaCast.resetSession) {
        await window.Capacitor.Plugins.JobbMintaCast.resetSession().catch(() => {});
      } else {
        await window.Capacitor.Plugins.JobbMintaCast.control({ action: 'stop' }).catch(() => {});
      }
      return;
    }

    try {
      const ctx = window.cast?.framework?.CastContext?.getInstance();
      ctx?.endCurrentSession(true);
      this.syncSessionState();
    } catch {
      // ignore
    }
  }

  async castYouTube(params: {
    videoId: string;
    title: string;
    subtitle?: string;
    posterUrl?: string;
    startPosition?: number;
    durationSeconds?: number;
    forcePicker?: boolean;
    isAutoRetry?: boolean;
    mediaContext?: CastMediaContext;
  }): Promise<{ ok: boolean; message: string }> {
    const plugin = window.Capacitor?.Plugins?.JobbMintaCast;
    if (!this.isNativeAndroid() || !plugin?.castYouTube) {
      return {
        ok: false,
        message:
          'A YouTube közvetlen TV-re küldése a JobbMintATv Android alkalmazásban (APK) működik közvetlenül telefonos YouTube app nélkül.',
      };
    }

    const absolutePoster = params.posterUrl
      ? params.posterUrl.startsWith('http')
        ? params.posterUrl
        : new URL(params.posterUrl, window.location.origin).toString()
      : undefined;

    if (!params.isAutoRetry) {
      this.recoveryAttempts = 0;
      this.recoveryInFlight = false;
    }
    this.clearAutoNextTimers();
    this.explicitlyStopped = false;
    this.markedWatchedForCurrent = false;
    this.lastValidTime = Math.max(0, Math.floor(params.startPosition || 0));

    this.activeCastJob = {
      kind: 'youtube',
      slug: params.mediaContext?.slug,
      sourceName: params.mediaContext?.source,
      mediaType: params.mediaContext?.mediaType,
      season: params.mediaContext?.season,
      episode: params.mediaContext?.episode,
      totalSeasons: params.mediaContext?.totalSeasons,
      title: params.title,
      subtitle: params.subtitle,
      posterUrl: absolutePoster,
      durationSeconds: params.durationSeconds,
      youtubeVideoId: params.videoId,
    };

    this.state.quality = 'YouTube';
    this.state.mediaTitle = params.title;
    this.state.posterUrl = absolutePoster;
    this.state.slug = params.mediaContext?.slug;
    this.state.mediaType = params.mediaContext?.mediaType;
    this.state.season = params.mediaContext?.season;
    this.state.episode = params.mediaContext?.episode;
    this.state.currentTime = this.lastValidTime;
    this.state.connecting = true;
    this.emit();

    try {
      const res = await plugin.castYouTube({
        videoId: params.videoId,
        title: params.title,
        subtitle: params.subtitle,
        posterUrl: absolutePoster,
        positionSeconds: params.startPosition || 0,
        durationSeconds: params.durationSeconds || 0,
        forcePicker: params.forcePicker,
        isAutoRetry: params.isAutoRetry,
      });
      const deviceName = res.deviceName || 'Chromecast / Android TV';
      const activeCastSession = Boolean(res.connected && !res.dialLaunched);
      this.state.connecting = false;
      this.state.connected = activeCastSession;
      this.state.deviceName = activeCastSession ? deviceName : null;
      this.state.playerState = activeCastSession ? 'PLAYING' : 'IDLE';
      if (activeCastSession) {
        this.state.reconnecting = false;
        this.state.lastDroppedCast = null;
        saveLastCastSnapshot(null);
        this.updateMediaSessionForCast();
        this.startPolling();
      } else {
        this.stopPolling();
      }
      this.emit();
      return {
        ok: res.connected,
        message: res.connected
          ? res.dialLaunched
            ? `Elindítva közvetlenül a TV YouTube vevőjén (${deviceName}).`
            : `Átküldve a TV-re: ${deviceName}. A TV közvetlenül játssza le, a telefon lezárható.`
          : 'Nem sikerült csatlakozni a TV-hez.',
      };
    } catch (err) {
      this.state.connecting = false;
      this.state.connected = false;
      this.state.deviceName = null;
      this.state.playerState = 'IDLE';
      this.stopPolling();
      this.emit();
      return { ok: false, message: (err as Error).message || 'YouTube Cast hiba.' };
    }
  }

  async castEmbed(params: {
    embedUrl: string;
    title: string;
    subtitle?: string;
    posterUrl?: string;
    startPosition?: number;
    durationSeconds?: number;
    forcePicker?: boolean;
    mediaContext?: CastMediaContext;
  }): Promise<{ ok: boolean; message: string }> {
    const plugin = window.Capacitor?.Plugins?.JobbMintaCast;
    if (!this.isNativeAndroid() || !plugin?.extractAndCastEmbed) {
      return {
        ok: false,
        message:
          'A külső tárhelyről (pl. VOE / Filemoon) történő automatikus TV-stream kinyerés a JobbMintATv Android alkalmazásban (APK) érhető el.',
      };
    }

    const absolutePoster = params.posterUrl
      ? params.posterUrl.startsWith('http')
        ? params.posterUrl
        : new URL(params.posterUrl, window.location.origin).toString()
      : undefined;

    this.clearAutoNextTimers();
    this.recoveryAttempts = 0;
    this.recoveryInFlight = false;
    this.explicitlyStopped = false;
    this.markedWatchedForCurrent = false;
    this.lastValidTime = Math.max(0, Math.floor(params.startPosition || 0));

    this.activeCastJob = {
      kind: 'embed',
      slug: params.mediaContext?.slug,
      sourceName: params.mediaContext?.source,
      mediaType: params.mediaContext?.mediaType,
      season: params.mediaContext?.season,
      episode: params.mediaContext?.episode,
      totalSeasons: params.mediaContext?.totalSeasons,
      title: params.title,
      subtitle: params.subtitle,
      posterUrl: absolutePoster,
      durationSeconds: params.durationSeconds,
      embedUrl: params.embedUrl,
    };

    this.state.quality = 'Auto';
    this.state.mediaTitle = params.title;
    this.state.posterUrl = absolutePoster;
    this.state.slug = params.mediaContext?.slug;
    this.state.mediaType = params.mediaContext?.mediaType;
    this.state.season = params.mediaContext?.season;
    this.state.episode = params.mediaContext?.episode;
    this.state.currentTime = this.lastValidTime;
    this.state.connecting = true;
    this.emit();

    try {
      const embedReferer =
        params.mediaContext?.source === 'sorozatok'
          ? 'https://sorozatok.net/'
          : 'https://jobbmintatv.pro/';
      const res = await plugin.extractAndCastEmbed({
        embedUrl: params.embedUrl,
        referer: embedReferer,
        title: params.title,
        subtitle: params.subtitle,
        posterUrl: absolutePoster,
        positionSeconds: params.startPosition || 0,
        durationSeconds: params.durationSeconds || 0,
        forcePicker: params.forcePicker,
      });
      this.state.connecting = false;
      this.state.connected = res.connected;
      this.state.deviceName = res.connected ? res.deviceName || 'Chromecast / Android TV' : null;
      this.state.playerState = res.connected ? 'PLAYING' : 'IDLE';
      if (res.connected) {
        this.state.reconnecting = false;
        this.state.lastDroppedCast = null;
        saveLastCastSnapshot(null);
        this.updateMediaSessionForCast();
        this.startPolling();
      } else {
        this.stopPolling();
      }
      this.emit();
      return {
        ok: res.connected,
        message: res.connected
          ? `Videófolyam kinyerve és átküldve a TV-re: ${this.state.deviceName}.`
          : 'Nem sikerült csatlakozni a TV-hez.',
      };
    } catch (err) {
      this.state.connecting = false;
      this.state.connected = false;
      this.state.deviceName = null;
      this.state.playerState = 'IDLE';
      this.stopPolling();
      this.emit();
      return { ok: false, message: (err as Error).message || 'Külső forrás Cast hiba.' };
    }
  }

  togglePlayPause() {
    const nextAction = this.state.playerState === 'PLAYING' ? 'pause' : 'play';
    if (this.lanCastActive) {
      const base = getApiBase();
      fetch(`${base}/api/cast/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: nextAction }),
      }).catch(() => {});
      this.state.playerState = nextAction === 'play' ? 'PLAYING' : 'PAUSED';
      if (nextAction === 'pause') {
        this.saveProgressFromCast(true);
      }
      this.emit();
      return;
    }

    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      window.Capacitor.Plugins.JobbMintaCast.control({ action: nextAction }).catch(() => {});
      this.state.playerState = nextAction === 'play' ? 'PLAYING' : 'PAUSED';
      if (nextAction === 'pause') {
        this.saveProgressFromCast(true);
      }
      this.emit();
      return;
    }

    const session = window.cast?.framework?.CastContext?.getInstance()?.getCurrentSession();
    const media = session?.getMediaSession();
    if (!media) return;
    if (this.state.playerState === 'PLAYING') {
      media.pause?.({});
      this.state.playerState = 'PAUSED';
      this.saveProgressFromCast(true);
    } else {
      media.play?.({});
      this.state.playerState = 'PLAYING';
    }
    this.emit();
    setTimeout(() => this.syncSessionState(), 350);
  }

  seekTo(seconds: number) {
    const maxDur = this.state.duration > 0 ? this.state.duration : Number.MAX_SAFE_INTEGER;
    const target = Math.max(0, Math.min(maxDur, Math.floor(seconds)));
    this.lastValidTime = target;
    this.state.currentTime = target;
    this.saveProgressFromCast(true, false, target);
    if (this.lanCastActive) {
      const base = getApiBase();
      fetch(`${base}/api/cast/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'seek', positionSeconds: target }),
      }).catch(() => {});
      this.emit();
      return;
    }

    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      window.Capacitor.Plugins.JobbMintaCast.control({
        action: 'seek',
        positionSeconds: target,
      }).catch(() => {});
      this.emit();
      return;
    }

    const session = window.cast?.framework?.CastContext?.getInstance()?.getCurrentSession();
    const media = session?.getMediaSession();
    if (!media || !window.chrome?.cast) return;
    const req = new window.chrome.cast.media.SeekRequest();
    req.currentTime = target;
    req.resumeState =
      window.chrome.cast.media.ResumeState?.PLAYBACK_START || 'PLAYBACK_START';
    media.seek?.(
      req,
      () => {
        setTimeout(() => this.syncSessionState(), 300);
      },
      () => {
        setTimeout(() => this.syncSessionState(), 300);
      }
    );
    this.emit();
  }

  setVolume(level: number) {
    const clamped = Math.max(0, Math.min(1, level));
    this.state.volume = clamped;
    if (clamped > 0 && this.state.muted) {
      this.state.muted = false;
    }
    this.emit();

    if (this.lanCastActive) {
      const base = getApiBase();
      fetch(`${base}/api/cast/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'volume', volume: clamped }),
      }).catch(() => {});
      return;
    }

    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      window.Capacitor.Plugins.JobbMintaCast.control({
        action: 'volume',
        volume: clamped,
      }).catch(() => {});
      return;
    }

    const session = window.cast?.framework?.CastContext?.getInstance()?.getCurrentSession();
    if (session?.setVolume) {
      session.setVolume(clamped).catch(() => {});
      if (clamped > 0 && session.isMute?.() && session.setMute) {
        session.setMute(false).catch(() => {});
      }
    }
  }

  toggleMute() {
    const nextMuted = !this.state.muted;
    this.state.muted = nextMuted;
    this.emit();

    if (this.lanCastActive) {
      const base = getApiBase();
      fetch(`${base}/api/cast/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mute', muted: nextMuted }),
      }).catch(() => {});
      return;
    }

    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      window.Capacitor.Plugins.JobbMintaCast.control({
        action: 'mute',
        muted: nextMuted,
      }).catch(() => {});
      return;
    }

    const session = window.cast?.framework?.CastContext?.getInstance()?.getCurrentSession();
    if (session?.setMute) {
      session.setMute(nextMuted).catch(() => {});
    }
  }

  stopCast() {
    this.clearAutoNextTimers();
    this.saveProgressFromCast(true);
    this.explicitlyStopped = true;
    this.recoveryInFlight = false;
    this.state.reconnecting = false;
    this.state.lastDroppedCast = null;
    this.state.statusNotice = null;
    saveLastCastSnapshot(null);

    if (this.lanCastActive) {
      const base = getApiBase();
      fetch(`${base}/api/cast/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop' }),
      }).catch(() => {});
      this.lanCastActive = false;
      this.state.connected = false;
      this.state.deviceName = null;
      this.state.playerState = 'IDLE';
      this.stopPolling();
      this.emit();
      return;
    }

    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      window.Capacitor.Plugins.JobbMintaCast.control({ action: 'stop' }).catch(() => {});
      this.state.connected = false;
      this.state.deviceName = null;
      this.state.playerState = 'IDLE';
      this.stopPolling();
      this.emit();
      return;
    }

    try {
      const ctx = window.cast?.framework?.CastContext?.getInstance();
      ctx?.endCurrentSession(true);
      this.syncSessionState();
    } catch {
      // ignore
    }
  }

  openExternalAndroidPlayer(source: VideoSource, title: string) {
    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.JobbMintaCast) {
      window.Capacitor.Plugins.JobbMintaCast.openExternalPlayer({
        url: source.url,
        title,
        mimeType: source.mimeType || 'video/mp4',
      }).catch(() => {});
      return;
    }
    const cleanUrl = source.url.replace(/^https?:\/\//, '');
    const scheme = source.url.startsWith('https://') ? 'https' : 'http';
    const intentUrl = `intent://${cleanUrl}#Intent;action=android.intent.action.VIEW;type=${source.mimeType || 'video/*'};scheme=${scheme};S.title=${encodeURIComponent(title)};end`;
    window.location.href = intentUrl;
  }

  async openYouTubeInApp(videoId: string, startPosition = 0): Promise<boolean> {
    if (!videoId) return false;
    const tParam = startPosition > 0 ? `&t=${Math.floor(startPosition)}s` : '';
    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${tParam}`;
    const plugin = window.Capacitor?.Plugins?.JobbMintaCast;
    if (window.Capacitor?.isNativePlatform?.() && plugin?.openExternalUrl) {
      try {
        await plugin.openExternalUrl({
          url: watchUrl,
          packageName: 'com.google.android.youtube',
        });
        return true;
      } catch {
        return false;
      }
    }
    const a = document.createElement('a');
    a.href = watchUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
    return true;
  }
}

export const castManager = new CastManager();
