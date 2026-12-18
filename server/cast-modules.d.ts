declare module 'multicast-dns' {
  interface DnsAnswer {
    name: string;
    type: string;
    ttl?: number;
    data: string | Buffer | Array<string | Buffer> | { target?: string; port?: number };
  }

  interface DnsPacket {
    answers?: DnsAnswer[];
    additionals?: DnsAnswer[];
  }

  interface MulticastDnsInstance {
    on(event: 'response', listener: (packet: DnsPacket) => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    query(questions: Array<{ name: string; type: string }>): void;
    destroy(cb?: () => void): void;
  }

  export default function multicastDns(opts?: Record<string, unknown>): MulticastDnsInstance;
}

declare module 'castv2-client' {
  export interface CastMediaStatus {
    playerState?: string;
    idleReason?: string;
    currentTime?: number;
    media?: {
      duration?: number;
      contentId?: string;
      metadata?: {
        title?: string;
        subtitle?: string;
        images?: Array<{ url: string }>;
      };
    };
  }

  export interface CastReceiverVolume {
    level?: number;
    muted?: boolean;
  }

  export class DefaultMediaReceiver {
    static APP_ID: string;
    load(
      media: Record<string, unknown>,
      options: { autoplay?: boolean; currentTime?: number },
      cb: (err: Error | null, status?: CastMediaStatus) => void
    ): void;
    play(cb?: (err: Error | null) => void): void;
    pause(cb?: (err: Error | null) => void): void;
    stop(cb?: (err: Error | null) => void): void;
    seek(position: number, cb?: (err: Error | null) => void): void;
    getStatus(cb: (err: Error | null, status?: CastMediaStatus) => void): void;
    on(event: 'status', listener: (status: CastMediaStatus) => void): this;
  }

  export class Client {
    connect(opts: { host: string; port?: number }, cb: () => void): void;
    launch(
      receiver: typeof DefaultMediaReceiver,
      cb: (err: Error | null, player: DefaultMediaReceiver) => void
    ): void;
    stop(player: DefaultMediaReceiver, cb?: (err: Error | null) => void): void;
    setVolume(
      volume: { level?: number; muted?: boolean },
      cb?: (err: Error | null, volume?: CastReceiverVolume) => void
    ): void;
    getVolume(cb: (err: Error | null, volume?: CastReceiverVolume) => void): void;
    close(): void;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: 'close', listener: () => void): this;
  }
}
