import type { ClassicDevice, Nearby, NearbyError, NearbyErrorKind, PeerConnector, RawAd } from '../Nearby';
import { err, OK_VOID, type Result } from '../result';
import type { Transport, TransportError, TransportState, Unsubscribe } from '../Transport';
import { createFakeLink, subscribe, type FakeLink, type FakeTransport } from './FakeTransport';
import { deriveSeed } from './prng';
import type { LinkOptions, ProfileName } from './profiles';
import type { TimerId, VirtualScheduler } from './scheduler';

const ADVERT_INTERVAL_MS = 200;
const DISCOVER_REPORT_MS = 300;
const DISCOVER_SWEEP_MS = 12_000;
const VISIBLE_ANSWER_MS = 100;
const VISIBLE_MS = 300_000;

const E_NOT_CONNECTED: TransportError = Object.freeze({ kind: 'not_connected' });
const E_ALREADY: TransportError = Object.freeze({ kind: 'already_connected' });
const E_CONNECT_FAILED: TransportError = Object.freeze({ kind: 'connect_failed' });

export type FakePhone = Nearby & { refuseVisible(refuse: boolean): void; fail(kind: NearbyErrorKind | null): void };

export type FakeWorld = {
  phone(name: string, address: string): FakePhone;
  /** The link between two phones, for cut/restore/setOptions. */
  link(a: string, b: string): FakeLink;
};

type Phone = {
  readonly name: string;
  readonly address: string;
  ad: RawAd | null;
  visibleUntil: number;
  /** The listening transport that a caller would reach now. */
  waiting: NearbyTransport | null;
};

type World = {
  readonly sched: VirtualScheduler;
  /** Sorted by address, so that reporting order does not depend on creation order. */
  readonly phones: Phone[];
  link(a: string, b: string): FakeLink;
};

/**
 * One connection attempt between two phones. It borrows an endpoint of the
 * pair's FakeLink only while its own connection lasts: once it lets go, nothing
 * it does can reach a newer connection on the same link.
 */
class NearbyTransport implements Transport {
  private st: TransportState = 'idle';
  private retired = false;
  private end: { link: FakeLink; ep: FakeTransport; off: Unsubscribe[] } | null = null;
  private failTimer: TimerId | 0 = 0;
  private readonly receivers: ((chunk: Uint8Array) => void)[] = [];
  private readonly stateListeners: ((s: TransportState, e?: TransportError) => void)[] = [];
  private readonly writableListeners: (() => void)[] = [];

  /** `target` is the address to dial, or null on the listening side. */
  constructor(
    private readonly world: World,
    private readonly self: Phone,
    private readonly target: string | null,
    /** Opened by a disposed connector: may never reach the radio. */
    private readonly dead: boolean
  ) {}

  connect(): Result<void, TransportError> {
    if (this.retired) return err(E_CONNECT_FAILED);
    if (this.st === 'connecting' || this.st === 'connected') return err(E_ALREADY);
    if (this.dead) return this.fail(0);
    if (this.target === null) {
      this.self.waiting = this;
      this.move('connecting');
      return OK_VOID;
    }
    const link = this.world.link(this.self.address, this.target);
    const host = this.world.phones.find((p) => p.address === this.target)?.waiting;
    const first = this.self.address < this.target;
    const mine = first ? link.a : link.b;
    // E_ALREADY here means the listener has not noticed that the old link is dead.
    if (!host || !mine.connect().ok) return this.fail(link.options().connectDelayMs);
    this.attach(link, mine);
    const theirs = first ? link.b : link.a;
    // A cut link takes only the dialler through the attempt; the listener keeps waiting.
    if (theirs.state() === 'connecting') {
      host.self.waiting = null;
      host.attach(link, theirs);
    }
    this.move('connecting');
    return OK_VOID;
  }

  /** A connect that gets nowhere reports so later, like a real one. */
  private fail(delayMs: number): Result<void, TransportError> {
    this.failTimer = this.world.sched.after(delayMs, () => {
      this.failTimer = 0;
      this.move('disconnected', E_CONNECT_FAILED);
    });
    this.move('connecting');
    return OK_VOID;
  }

  disconnect(): void {
    if (this.st === 'idle' || this.st === 'disconnected') return;
    if (this.self.waiting === this) this.self.waiting = null;
    this.world.sched.cancel(this.failTimer);
    this.failTimer = 0;
    const end = this.end;
    if (end) {
      this.detach();
      // A link that drops everything also loses the goodbye.
      if (end.link.options().dropRate >= 1) end.ep.abort();
      else end.ep.disconnect();
    }
    this.move('disconnected');
  }

  /** Replaced or disposed: close without another word to whoever still holds it. */
  retire(): void {
    this.retired = true;
    this.receivers.length = 0;
    this.stateListeners.length = 0;
    this.writableListeners.length = 0;
    this.disconnect();
  }

  send(bytes: Uint8Array): Result<void, TransportError> {
    return this.end ? this.end.ep.send(bytes) : err(E_NOT_CONNECTED);
  }

  isWritable(): boolean {
    return this.end !== null && this.end.ep.isWritable();
  }

  state(): TransportState {
    return this.st;
  }

  onReceive(cb: (chunk: Uint8Array) => void): Unsubscribe {
    return subscribe(this.receivers, cb);
  }

  onStateChange(cb: (s: TransportState, e?: TransportError) => void): Unsubscribe {
    return subscribe(this.stateListeners, cb);
  }

  onWritable(cb: () => void): Unsubscribe {
    return subscribe(this.writableListeners, cb);
  }

  private attach(link: FakeLink, ep: FakeTransport): void {
    const end = { link, ep, off: [] as Unsubscribe[] };
    this.end = end;
    // A listener may close or replace us mid-event; the rest must then not hear it.
    end.off.push(
      ep.onReceive((chunk) => {
        for (const cb of this.receivers.slice()) {
          if (this.end !== end) return;
          cb(chunk);
        }
      }),
      ep.onWritable(() => {
        for (const cb of this.writableListeners.slice()) {
          if (this.end !== end) return;
          cb();
        }
      }),
      ep.onStateChange((s, e) => {
        if (s === 'disconnected') this.detach();
        this.move(s, e);
      })
    );
  }

  private detach(): void {
    for (const off of this.end!.off) off();
    this.end = null;
  }

  private move(s: TransportState, e?: TransportError): void {
    this.st = s;
    for (const cb of this.stateListeners.slice()) {
      if (this.st !== s || this.retired) return;
      cb(s, e);
    }
  }
}

function connector(world: World, self: Phone, target: string | null): PeerConnector {
  let current: NearbyTransport | null = null;
  let disposed = false;
  const drop = () => {
    current?.retire();
    current = null;
  };
  return {
    open: () => {
      drop();
      current = new NearbyTransport(world, self, target, disposed);
      return current;
    },
    dispose: () => {
      disposed = true;
      drop();
    },
  };
}

function fakePhone(world: World, self: Phone): FakePhone {
  const sched = world.sched;
  let failure: NearbyError | null = null;
  let refused = false;

  return {
    localName: () => self.name,

    advertise: (ad) => {
      if (failure) return err(failure);
      self.ad = { advert: ad.advert.slice(), nickname: ad.nickname };
      return OK_VOID;
    },

    stopAdvertising: () => {
      self.ad = null;
    },

    scan: (onAd, onError) => {
      let stopped = false;
      let timer: TimerId;
      const failed = failure;
      const tick = () => {
        for (const p of world.phones) {
          if (p !== self && p.ad && !stopped) onAd({ advert: p.ad.advert.slice(), nickname: p.ad.nickname });
        }
        if (!stopped) timer = sched.after(ADVERT_INTERVAL_MS, tick);
      };
      // Errors arrive later, as they would from the system.
      timer = failed ? sched.after(0, () => onError(failed)) : sched.after(ADVERT_INTERVAL_MS, tick);
      return () => {
        stopped = true;
        sched.cancel(timer);
      };
    },

    discover: (onDevice, onDone) => {
      let stopped = false;
      const failed = failure;
      const timers = failed
        ? [sched.after(0, () => onDone(failed))]
        : [
            sched.after(DISCOVER_REPORT_MS, () => {
              for (const p of world.phones) {
                if (p === self || p.visibleUntil <= sched.now() || stopped) continue;
                const device: ClassicDevice = { name: p.name, address: p.address };
                onDevice(device);
              }
            }),
            sched.after(DISCOVER_SWEEP_MS, () => onDone()),
          ];
      return () => {
        stopped = true;
        for (const id of timers) sched.cancel(id);
      };
    },

    listen: () => connector(world, self, null),

    dial: (address) => connector(world, self, address),

    makeVisible: (onResult) => {
      sched.after(VISIBLE_ANSWER_MS, () => {
        if (!refused) self.visibleUntil = sched.now() + VISIBLE_MS;
        onResult(refused ? 0 : VISIBLE_MS);
      });
    },

    refuseVisible: (refuse) => {
      refused = refuse;
    },

    fail: (kind) => {
      failure = kind ? { kind } : null;
    },
  };
}

/** A simulated radio neighbourhood: phones that can see, find and call each other. */
export function createFakeWorld(cfg: {
  scheduler: VirtualScheduler;
  seed: number;
  options?: ProfileName | Partial<LinkOptions>;
}): FakeWorld {
  const links: { low: string; high: string; link: FakeLink }[] = [];
  const world: World = {
    sched: cfg.scheduler,
    phones: [],
    // Endpoint `a` belongs to the address that sorts first.
    link: (a, b) => {
      const [low, high] = a < b ? [a, b] : [b, a];
      let found = links.find((l) => l.low === low && l.high === high);
      if (!found) {
        const link = createFakeLink({ scheduler: cfg.scheduler, seed: deriveSeed(cfg.seed, links.length), options: cfg.options });
        found = { low, high, link };
        links.push(found);
      }
      return found.link;
    },
  };

  return {
    phone: (name, address) => {
      const self: Phone = { name, address, ad: null, visibleUntil: 0, waiting: null };
      world.phones.push(self);
      world.phones.sort((x, y) => (x.address < y.address ? -1 : 1));
      return fakePhone(world, self);
    },
    link: world.link,
  };
}
