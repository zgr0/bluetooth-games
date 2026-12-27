import { describe, expect, it } from 'vitest';

import { skewedClock } from '../../transport/fake/clocks';
import { createFakeLink } from '../../transport/fake/FakeTransport';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { LinkOptions, ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { Transport } from '../../transport/Transport';
import { encodePong } from '../codec';
import { MAX_FRAME, MAX_GAME_DATA, PacketType, PROTOCOL_VERSION, RoleIntent, type RoleIntentId } from '../constants';
import { PEER_TIMEOUT_MS, ProtocolSession, REJECT_FLUSH_MS, type SessionFailure } from '../session';
import { u32 } from '../wrap';

type PairOpts = {
  options?: ProfileName | Partial<LinkOptions>;
  seed?: number;
  intentA?: RoleIntentId;
  intentB?: RoleIntentId;
  versionA?: number;
  versionB?: number;
  offsetB?: number;
  driftB?: number;
  startB?: boolean;
  connect?: 'before' | 'after';
};

/** Two sessions over one FakeTransport link, pumped at 60 Hz on virtual time. */
function pair(o: PairOpts = {}) {
  const seed = o.seed ?? 1;
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed, options: o.options ?? 'good' });
  const clockB = skewedClock(sched, o.offsetB ?? 0, o.driftB ?? 0);
  const ra = new Xorshift32(deriveSeed(seed, 10));
  const rb = new Xorshift32(deriveSeed(seed, 11));
  const a = new ProtocolSession({ transport: link.a, clock: sched, roleIntent: o.intentA ?? RoleIntent.HOST, entropy: () => ra.nextU32(), version: o.versionA });
  const b = new ProtocolSession({ transport: link.b, clock: clockB, roleIntent: o.intentB ?? RoleIntent.GUEST, entropy: () => rb.nextU32(), version: o.versionB });
  const events: string[] = [];
  const failures: Record<'a' | 'b', SessionFailure | null> = { a: null, b: null };
  a.onEstablished((role) => events.push(`a:established:${role}`));
  b.onEstablished((role) => events.push(`b:established:${role}`));
  a.onFailed((f) => (failures.a = f));
  b.onFailed((f) => (failures.b = f));

  if (o.connect === 'before') {
    link.a.connect();
    sched.advanceBy(100);
  }
  a.start();
  if (o.startB !== false) b.start();
  if (o.connect !== 'before') link.a.connect();

  let tick = 0;
  /** Advance `ms` of virtual time, pumping both sessions at every 60 Hz tick boundary. */
  const run = (ms: number, each?: (tick: number) => void) => {
    const end = sched.now() + ms;
    for (;;) {
      const at = Math.floor(((tick + 1) * 1000) / 60);
      if (at > end) break;
      sched.advanceTo(at);
      tick++;
      each?.(tick);
      a.pump(tick);
      b.pump(tick);
    }
    sched.advanceTo(end);
  };
  return { sched, link, a, b, run, events, failures };
}

function u32Bytes(n: number): Uint8Array {
  return Uint8Array.from([n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

function readU32(b: Uint8Array, off: number): number {
  return ((b[off]! << 24) | (b[off + 1]! << 16) | (b[off + 2]! << 8) | b[off + 3]!) >>> 0;
}

const PROFILES: [string, ProfileName | Partial<LinkOptions>][] = [
  ['good', 'good'],
  ['typical', 'typical'],
  ['bad', 'bad'],
  ['typical + reorder + fragmented reads', { rttMs: 40, jitterMs: 25, reorder: true, fragment: true }],
];

describe('ProtocolSession end to end', () => {
  it.each(PROFILES)('%s: handshake, game stream, reliable messages, clock sync', (_, options) => {
    const { a, b, run, events, failures } = pair({ options, seed: 3, offsetB: 123_456, driftB: 50 });
    run(2000);
    expect(failures).toEqual({ a: null, b: null });
    expect(events.sort()).toEqual(['a:established:host', 'b:established:guest']);
    expect(a.seed()).toBe(b.seed());

    const gameTicks: number[] = [];
    b.onGame((bytes, off, len, _seq, tick) => {
      expect(len).toBe(4);
      gameTicks.push(readU32(bytes, off));
      expect(tick).toBe(readU32(bytes, off) & 0xffff);
    });
    const reliableGot: number[] = [];
    b.onReliable((bytes, off) => reliableGot.push(readU32(bytes, off)));

    let nextReliable = 0;
    const before = Array.from(a.sentByType);
    const staleBefore = b.stats().stale;
    run(10_000, (tick) => {
      a.setGamePayload(u32Bytes(tick));
      if (nextReliable < 100 && tick % 3 === 0 && a.sendReliable(u32Bytes(nextReliable)).ok) nextReliable++;
    });
    const after = Array.from(a.sentByType);
    const sent = (t: number) => after[t]! - before[t]!;
    const pumps = 600;
    run(3000);

    expect(failures).toEqual({ a: null, b: null });
    // Every reliable message, exactly once, in order.
    expect(reliableGot).toEqual(Array.from({ length: 100 }, (_, i) => i));

    // A GAME payload was set every pump; it is displaced only by higher-priority
    // frames, never by a keepalive and never skipped.
    expect(sent(PacketType.KEEPALIVE)).toBe(0);
    const displacedBy = sent(PacketType.PING) + sent(PacketType.PONG) + sent(PacketType.ACK) + sent(PacketType.RELIABLE);
    expect(sent(PacketType.GAME) + displacedBy).toBe(pumps);
    // Steady state: 4 PING + 4 PONG per second (13%) plus the 100 RELIABLEs.
    // A due PING can be pushed back a pump by a PONG/ACK/RELIABLE, so its
    // 250 ms cadence slips slightly.
    expect(sent(PacketType.PING)).toBeGreaterThanOrEqual(38);
    expect(sent(PacketType.PING)).toBeLessThanOrEqual(40);
    expect(sent(PacketType.PONG)).toBeGreaterThanOrEqual(38);
    expect(sent(PacketType.PONG)).toBeLessThanOrEqual(40);

    // GAME frames arrive in order; late ones are counted stale and dropped.
    expect(gameTicks).toEqual([...gameTicks].sort((x, y) => x - y));
    const stale = b.stats().stale - staleBefore;
    const drop = typeof options === 'string' && options === 'bad' ? 0.02 : 0;
    expect(gameTicks.length + stale).toBeGreaterThanOrEqual(Math.floor(sent(PacketType.GAME) * (1 - 2.5 * drop)));
    expect(gameTicks.length + stale).toBeLessThanOrEqual(sent(PacketType.GAME));

    // Guest clock is host + 123456 ms + 50 ppm: both ends recover it within half a tick.
    const trueOffset = (t: number) => 123_456 + Math.trunc((t * 50) / 1_000_000);
    const sb = b.stats();
    const sa = a.stats();
    expect(sa.synced && sb.synced).toBe(true);
    // b's offset is host − guest, a's is guest − host.
    expect(Math.abs(sa.offsetMs - trueOffset(15_000))).toBeLessThanOrEqual(8);
    expect(Math.abs(-sb.offsetMs - trueOffset(15_000))).toBeLessThanOrEqual(8);

    // Percentiles populated, ordered, and the queue never exceeded depth 1.
    expect(sa.rttP50).toBeGreaterThan(0);
    expect(sa.rttP50).toBeLessThanOrEqual(sa.rttP95);
    expect(sa.rttP95).toBeLessThanOrEqual(sa.rttP99);
    expect(sa.maxQueueDepth).toBeLessThanOrEqual(1);
    expect(sb.maxQueueDepth).toBeLessThanOrEqual(1);
  });

  it('every pump emits exactly one frame — keepalives when idle, never a skip', () => {
    const { a, b, run, link, sched } = pair({ options: 'good' });
    const arrivals: number[] = [];
    link.a.onReceive(() => arrivals.push(sched.now()));
    run(10_000);
    for (const s of [a, b]) {
      const total = s.sentByType.reduce((x, y) => x + y, 0);
      expect(total).toBe(s.stats().pumps);
      expect(s.sentByType[PacketType.KEEPALIVE]).toBeGreaterThan(s.stats().pumps * 0.75);
      expect(s.sentByType[PacketType.GAME]).toBe(0);
    }
    // The idle link never goes quiet for longer than one pump interval.
    let maxGap = 0;
    for (let i = 1; i < arrivals.length; i++) maxGap = Math.max(maxGap, arrivals[i]! - arrivals[i - 1]!);
    expect(maxGap).toBeLessThanOrEqual(17);
  });

  it('counts frames sent and received: equal on a clean link, short by the lost ones on a bad one', () => {
    const clean = pair({ options: 'good', connect: 'before' });
    clean.run(5000);
    for (const [tx, rx] of [[clean.a, clean.b], [clean.b, clean.a]] as const) {
      // Every pump's frame is accounted for: written, overwritten, discarded or still waiting.
      const s = tx.stats();
      expect(s.sent + s.queueReplaced + s.queueDropped + s.queueDepth).toBe(s.pumps);
      // Only what is still in the air (15 ms one way) may be missing.
      expect(tx.stats().sent - rx.stats().received).toBeGreaterThanOrEqual(0);
      expect(tx.stats().sent - rx.stats().received).toBeLessThanOrEqual(2);
    }
    const bad = pair({ options: 'bad', seed: 5 });
    bad.run(20_000);
    const missing = bad.a.stats().sent - bad.b.stats().received;
    expect(bad.b.stats().lost).toBeGreaterThan(0);
    expect(missing).toBeGreaterThanOrEqual(bad.b.stats().lost);
  });

  it('guest bursts PINGs to sync its clock; host pings every 250 ms', () => {
    const { a, b, run } = pair({ options: 'good' });
    // Burst of 32 PINGs (some pumps go to PONGs for the host's pings), then 250 ms cadence.
    run(1000);
    expect(b.sentByType[PacketType.PING]).toBeGreaterThanOrEqual(32);
    expect(b.sentByType[PacketType.PING]).toBeLessThanOrEqual(34);
    expect(b.clockSync.samples()).toBe(32);
    expect(a.sentByType[PacketType.PING]).toBeLessThanOrEqual(4);
    const guestBefore = b.sentByType[PacketType.PING]!;
    const hostBefore = a.sentByType[PacketType.PING]!;
    run(10_000);
    expect(b.sentByType[PacketType.PING]! - guestBefore).toBe(40);
    expect(a.sentByType[PacketType.PING]! - hostBefore).toBe(40);
  });

  it('a GAME payload is sent once, then keepalives resume', () => {
    const { a, b, run } = pair({ options: 'good' });
    run(2000);
    let got = 0;
    b.onGame(() => got++);
    a.setGamePayload(new Uint8Array([1, 2, 3]));
    run(500);
    expect(got).toBe(1);
  });

  it('works when the transport was already connected before start()', () => {
    const { run, events } = pair({ connect: 'before' });
    run(500);
    expect(events.sort()).toEqual(['a:established:host', 'b:established:guest']);
  });

  it('counts frames that arrive before this side is established', () => {
    // The guest is established on WELCOME and starts pinging at once; the
    // host only on READY. With reordering, the PING can overtake the READY.
    let seen = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const { a, run } = pair({ options: { rttMs: 40, jitterMs: 30, reorder: true }, seed });
      run(1000);
      expect(a.state()).toBe('established');
      seen += a.stats().early;
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe('ProtocolSession refusal and failure', () => {
  it.each(['good', 'typical'] as const)('%s: version mismatch refuses on both sides, never half-connects', (options) => {
    const { a, b, run, events, failures, link, sched } = pair({ options, versionB: PROTOCOL_VERSION + 1 });
    let gameFrames = 0;
    a.onGame(() => gameFrames++);
    b.onGame(() => gameFrames++);
    run(3000);
    expect(failures.a).toEqual({ kind: 'version_mismatch', localVersion: PROTOCOL_VERSION, remoteVersion: PROTOCOL_VERSION + 1 });
    expect(failures.b).toEqual({ kind: 'version_mismatch', localVersion: PROTOCOL_VERSION + 1, remoteVersion: PROTOCOL_VERSION });
    expect(events).toEqual([]);
    expect(gameFrames).toBe(0);
    expect(a.sentByType[PacketType.REJECT]).toBe(1);
    expect(link.a.state()).toBe('disconnected');
    expect(link.b.state()).toBe('disconnected');
    expect(a.sendReliable(new Uint8Array(1))).toEqual({ ok: false, error: { kind: 'not_established' } });
    expect(sched.pending()).toBe(0);
  });

  it('hangs up after REJECT_FLUSH_MS even if the REJECT write never completes', () => {
    // 10 B/s: a 14-byte HELLO takes 1.4 s to write, so the REJECT is still
    // queued behind it when the flush deadline passes.
    const { b, run, link, failures, sched } = pair({ options: { bandwidthBytesPerSec: 10 }, versionB: 9 });
    let failedAt = -1;
    b.onFailed(() => (failedAt = sched.now()));
    let downAt = -1;
    link.b.onStateChange((s) => {
      if (s === 'disconnected' && downAt < 0) downAt = sched.now();
    });
    run(5000);
    expect(failures.b).toMatchObject({ kind: 'version_mismatch' });
    expect(downAt - failedAt).toBeGreaterThanOrEqual(REJECT_FLUSH_MS);
    expect(downAt - failedAt).toBeLessThanOrEqual(REJECT_FLUSH_MS + 17);
  });

  it('handshake timeout when the peer never speaks', () => {
    const { a, run, failures, link } = pair({ startB: false });
    run(6000);
    expect(failures.a).toEqual({ kind: 'handshake_timeout' });
    expect(a.state()).toBe('failed');
    expect(link.a.state()).toBe('disconnected');
  });

  it('link cut fails both sides with link_lost and leaves no timers', () => {
    const { a, b, run, link, failures, sched } = pair({ options: 'typical' });
    run(1000);
    link.cut();
    run(100);
    expect(failures).toEqual({ a: { kind: 'link_lost' }, b: { kind: 'link_lost' } });
    a.close(); // already failed and hung up: no-op
    expect(a.state()).toBe('failed');
    expect(b.state()).toBe('failed');
    expect(sched.pending()).toBe(0);
  });

  it('close() is quiet locally and seen as link_lost by the peer', () => {
    const { a, run, failures } = pair();
    run(1000);
    a.close();
    a.close();
    run(200);
    expect(a.state()).toBe('closed');
    expect(failures).toEqual({ a: null, b: { kind: 'link_lost' } });
    a.pump(999); // pumping a closed session is a no-op
  });

  it('peer_unresponsive when reliable messages stop being ACKed (peer otherwise alive)', () => {
    const { a, b, run, failures } = pair({ options: 'typical' });
    run(1000);
    // The peer keeps sending keepalives but silently swallows RELIABLE frames.
    (b as unknown as { reliable: { receive: () => void } }).reliable.receive = () => undefined;
    expect(a.sendReliable(new Uint8Array([1])).ok).toBe(true);
    run(20_000);
    expect(failures.a).toEqual({ kind: 'peer_unresponsive' });
  });

  it('peer_timeout when an established peer goes silent without a socket error', () => {
    const { a, b, run, link, failures, sched } = pair({ options: 'typical' });
    run(1000);
    link.setOptions({ dropRate: 1 });
    let failedAt = -1;
    a.onFailed(() => (failedAt = sched.now()));
    const silentFrom = sched.now();
    run(5000);
    expect(failures).toEqual({ a: { kind: 'peer_timeout' }, b: { kind: 'peer_timeout' } });
    expect(failedAt - silentFrom).toBeGreaterThan(PEER_TIMEOUT_MS - 50);
    expect(failedAt - silentFrom).toBeLessThan(PEER_TIMEOUT_MS + 100);
    expect(b.state()).toBe('failed');
  });

  it('silentMs grows while the peer is quiet and freezes when the session fails', () => {
    const { a, run, link } = pair({ options: 'typical' });
    run(1000);
    link.setOptions({ dropRate: 1 });
    let inCallback = -1;
    a.onFailed(() => (inCallback = a.silentMs()));
    run(2100);
    expect(a.silentMs()).toBeGreaterThanOrEqual(2000);
    expect(a.silentMs()).toBeLessThanOrEqual(2200);
    run(2000);
    expect(a.failure()?.kind).toBe('peer_timeout');
    const frozen = a.silentMs();
    expect(frozen).toBeGreaterThanOrEqual(3000);
    expect(frozen).toBeLessThanOrEqual(3100);
    expect(inCallback).toBe(frozen);
    run(1000);
    a.close();
    expect(a.silentMs()).toBe(frozen);
  });

  it('silentMs on a dropped socket is only the gap since the last frame', () => {
    const { a, run, link, sched } = pair();
    run(1000);
    let inCallback = -1;
    a.onFailed(() => (inCallback = a.silentMs()));
    link.cut();
    sched.advanceBy(100);
    expect(a.failure()?.kind).toBe('link_lost');
    expect(inCallback).toBeGreaterThanOrEqual(0);
    expect(inCallback).toBeLessThanOrEqual(34);
    run(1000);
    expect(a.silentMs()).toBe(inCallback);
  });

  it('silentMs stops growing after a deliberate close()', () => {
    const { a, run, link } = pair();
    run(1000);
    link.setOptions({ dropRate: 1 });
    run(500);
    const atClose = a.silentMs();
    // Under 500: frames already in the air when the drop starts still arrive.
    expect(atClose).toBeGreaterThanOrEqual(450);
    expect(atClose).toBeLessThanOrEqual(520);
    a.close();
    run(1000);
    expect(a.silentMs()).toBe(atClose);
  });

  it('silentMs is 0 for a session that was never established', () => {
    const { a, run } = pair({ startB: false });
    expect(a.silentMs()).toBe(0);
    run(1000);
    expect(a.silentMs()).toBe(0);
    run(5000);
    expect(a.failure()?.kind).toBe('handshake_timeout');
    expect(a.silentMs()).toBe(0);
  });

  it('write_stalled when a write never completes', () => {
    const { run, link, failures } = pair();
    run(1000);
    link.setOptions({ bandwidthBytesPerSec: 1 }); // next write takes ~10 s
    run(3000);
    expect(failures.a).toEqual({ kind: 'write_stalled' });
  });

  it('connect_failed is reported as such, not as link_lost', () => {
    const sched = new VirtualScheduler();
    const link = createFakeLink({ scheduler: sched, seed: 1 });
    link.cut();
    const a = new ProtocolSession({ transport: link.a, clock: sched, roleIntent: RoleIntent.HOST, entropy: () => 1 });
    a.start();
    link.a.connect();
    sched.advanceBy(200);
    expect(a.failure()).toEqual({ kind: 'connect_failed' });
  });

  it('GAME still flows after > 9 min of no GAME traffic and across the u16 seq wrap', () => {
    const { a, b, run } = pair();
    const got: number[] = [];
    b.onGame((bytes, off) => got.push(bytes[off]!));
    run(1000, (tick) => {
      if (tick === 30) a.setGamePayload(Uint8Array.of(1));
    });
    expect(got).toEqual([1]);
    // ~11 min of keepalives: seq moves 40k frames, past half the u16 space.
    run(11 * 60_000);
    run(100, (tick) => {
      if (tick % 3 === 0) a.setGamePayload(Uint8Array.of(2));
    });
    expect(got.slice(0, 2)).toEqual([1, 2]);
    // …and past 65535 → 0.
    run(8 * 60_000);
    got.length = 0;
    run(100, (tick) => {
      if (tick % 3 === 0) a.setGamePayload(Uint8Array.of(3));
    });
    expect(got.length).toBeGreaterThan(0);
    expect(b.stats().stale).toBe(0);
    expect(a.failure()).toBeNull();
  });

  it('slow link (writes slower than a pump): control frames survive, reliable channel delivers', () => {
    // 600 B/s: KEEPALIVE 10 ms, ACK 17 ms, GAME 165 ms to write.
    const { a, b, run, failures } = pair({ options: { bandwidthBytesPerSec: 600 } });
    run(2000);
    const got: number[] = [];
    b.onReliable((bytes, off) => got.push(bytes[off]!));
    let next = 0;
    run(15_000, (tick) => {
      a.setGamePayload(new Uint8Array(MAX_GAME_DATA));
      if (next < 30 && tick % 10 === 0 && a.sendReliable(Uint8Array.of(next)).ok) next++;
    });
    run(5000);
    expect(failures).toEqual({ a: null, b: null });
    expect(got).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect(a.stats().queueDropped).toBeGreaterThan(0); // GAME refused to overwrite a waiting control frame
    expect(a.stats().maxQueueDepth).toBe(1);
  });

  it('a failure mid-handshake flushes only a REJECT, never a stray HELLO', () => {
    const { a, run, link, failures, sched } = pair({ startB: false });
    run(100);
    const hellos = a.sentByType[PacketType.HELLO]!;
    sched.advanceBy(300); // a's HELLO resend is now due
    link.b.send(Uint8Array.from([5, 0x7f, 0, 0, 0, 0]));
    sched.advanceBy(50);
    expect(failures.a).toEqual({ kind: 'not_a_peer' });
    expect(a.sentByType[PacketType.HELLO]).toBe(hellos);
    expect(link.a.state()).toBe('disconnected');
  });

  it('close() hangs up a failed session that is still flushing its REJECT', () => {
    const { b, run, link, failures, sched } = pair({ options: { bandwidthBytesPerSec: 10 }, versionB: 9 });
    let failedAt = -1;
    let downAt = -1;
    b.onFailed(() => (failedAt = sched.now()));
    link.b.onStateChange((s) => {
      if (s === 'disconnected' && downAt < 0) downAt = sched.now();
    });
    run(3000, () => {
      if (failures.b && link.b.state() === 'connected') b.close();
    });
    expect(failures.b).toMatchObject({ kind: 'version_mismatch' });
    // Hung up at the next pump, well before the 500 ms flush deadline.
    expect(downAt - failedAt).toBeLessThanOrEqual(17);
    expect(link.b.state()).toBe('disconnected');
    expect(b.state()).toBe('failed');
  });

  it('a corrupt length byte after connect is a protocol_error', () => {
    const { run, link, failures, sched } = pair();
    run(1000);
    sched.advanceBy(5); // b's last write has completed
    expect(link.b.send(Uint8Array.from([200, 1, 2, 3])).ok).toBe(true);
    run(100);
    expect(failures.a).toEqual({ kind: 'protocol_error' });
  });

  it('an undecodable frame after connect is a protocol_error; before, not_a_peer', () => {
    const late = pair();
    late.run(1000);
    late.sched.advanceBy(5);
    expect(late.link.b.send(Uint8Array.from([5, 0x7f, 0, 0, 0, 0])).ok).toBe(true);
    late.run(100);
    expect(late.failures.a).toEqual({ kind: 'protocol_error' });

    const early = pair({ startB: false });
    early.run(100);
    early.link.b.send(Uint8Array.from([8, 0x01, 0, 0, 0, 0, 0x47, 0x45, 0x54])); // "GET"
    early.run(100);
    expect(early.failures.a).toEqual({ kind: 'not_a_peer' });
  });

  it('frames after the one that failed the session are ignored', () => {
    const { run, link, failures, sched } = pair();
    run(1000);
    sched.advanceBy(5);
    // Undecodable frame, then a valid PING, in one write.
    link.b.send(Uint8Array.from([5, 0x7f, 0, 0, 0, 0, 9, 0x11, 0, 1, 0, 1, 0, 0, 0, 0]));
    run(100);
    expect(failures.a).toEqual({ kind: 'protocol_error' });
  });

  it('a PONG with impossible timestamps (negative RTT) is ignored', () => {
    const { a, run, link, sched } = pair();
    run(2000);
    const samples = a.clockSync.samples();
    const rttBefore = a.stats().rttP99;
    sched.advanceBy(5);
    const now = u32(sched.now());
    const pong = new Uint8Array(MAX_FRAME);
    const len = encodePong(pong, 0xfff0, 0, now, 0, 1_000_000);
    link.b.send(pong.subarray(0, len));
    run(100);
    expect(a.clockSync.samples()).toBe(samples);
    expect(a.stats().rttP99).toBe(rttBefore);
    expect(a.failure()).toBeNull();
  });

  it('hangs up only after the REJECT write completes, and ignores the peer meanwhile', () => {
    // 100 B/s: the 8-byte REJECT takes 80 ms to write; the peer keeps sending.
    const sched = new VirtualScheduler();
    const link = createFakeLink({ scheduler: sched, seed: 1, options: { bandwidthBytesPerSec: 100 } });
    const log: string[] = [];
    const t: Transport = {
      connect: () => link.a.connect(),
      disconnect: () => {
        log.push(`disconnect@${sched.now()}`);
        link.a.disconnect();
      },
      send: (bytes) => {
        log.push(`send:${bytes[1]}@${sched.now()}`);
        return link.a.send(bytes);
      },
      isWritable: () => link.a.isWritable(),
      state: () => link.a.state(),
      onReceive: (cb) => link.a.onReceive(cb),
      onStateChange: (cb) => link.a.onStateChange(cb),
      onWritable: (cb) =>
        link.a.onWritable(() => {
          log.push(`writable@${sched.now()}`);
          cb();
        }),
    };
    const a = new ProtocolSession({ transport: t, clock: sched, roleIntent: RoleIntent.HOST, entropy: () => 1 });
    const b = new ProtocolSession({ transport: link.b, clock: sched, roleIntent: RoleIntent.GUEST, entropy: () => 2, version: 7 });
    let received = 0;
    link.a.onReceive(() => received++);
    a.start();
    b.start();
    link.a.connect();
    for (let tick = 1; tick < 120; tick++) {
      sched.advanceTo(Math.floor((tick * 1000) / 60));
      a.pump(tick);
      b.pump(tick);
    }
    expect(a.failure()).toMatchObject({ kind: 'version_mismatch', remoteVersion: 7 });
    const rejectAt = log.findIndex((e) => e.startsWith(`send:${PacketType.REJECT}@`));
    const downAt = log.findIndex((e) => e.startsWith('disconnect@'));
    expect(rejectAt).toBeGreaterThanOrEqual(0);
    // Between the REJECT write and hanging up there is a write-completed event.
    expect(log.slice(rejectAt + 1, downAt).some((e) => e.startsWith('writable@'))).toBe(true);
    const sentAt = Number(log[rejectAt]!.split('@')[1]);
    const downTime = Number(log[downAt]!.split('@')[1]);
    expect(downTime - sentAt).toBeGreaterThanOrEqual(80);
    // b's frames kept arriving while a was flushing; a ignored them.
    expect(received).toBeGreaterThan(1);
    expect(a.state()).toBe('failed');
  });

  it('API guards: oversize game payload, reliable before established, start twice', () => {
    const { a, run } = pair({ startB: false });
    expect(a.setGamePayload(new Uint8Array(MAX_GAME_DATA + 1))).toEqual({ ok: false, error: { kind: 'too_large' } });
    expect(a.setGamePayload(new Uint8Array(MAX_GAME_DATA)).ok).toBe(true);
    expect(a.sendReliable(new Uint8Array(1))).toEqual({ ok: false, error: { kind: 'not_established' } });
    a.start();
    expect(a.state()).toBe('handshaking');
    expect(a.role()).toBeNull();
    run(10);
    expect(a.failure()).toBeNull();
  });

  it('pendingReliable counts messages until the peer ACKs them', () => {
    const { a, run } = pair();
    run(1000);
    expect(a.pendingReliable()).toBe(0);
    expect(a.sendReliable(new Uint8Array(1)).ok).toBe(true);
    expect(a.sendReliable(new Uint8Array(1)).ok).toBe(true);
    expect(a.pendingReliable()).toBe(2);
    run(500);
    expect(a.pendingReliable()).toBe(0);
  });

  it('listeners can unsubscribe', () => {
    const { a, b, run } = pair();
    let n = 0;
    const offs = [a.onEstablished(() => n++), b.onFailed(() => n++), b.onGame(() => n++), b.onReliable(() => n++)];
    for (const off of offs) {
      off();
      off();
    }
    run(1000);
    a.setGamePayload(new Uint8Array(1));
    a.sendReliable(new Uint8Array(1));
    run(500);
    a.close();
    run(100);
    expect(n).toBe(0);
  });

  it('PONG timestamps stay valid when the local u32 clock wraps', () => {
    const { a, b, run } = pair({ offsetB: 0xffffffff - 1500 });
    run(4000);
    expect(b.stats().synced).toBe(true);
    // b is 2^32 − 1500 ms ahead: modulo 2^32 that is 1500 ms behind… or ahead. Either way, consistent.
    expect(u32(a.stats().offsetMs)).toBe(u32(0xffffffff - 1500));
  });
});
