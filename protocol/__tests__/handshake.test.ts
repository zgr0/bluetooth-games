import { describe, expect, it } from 'vitest';

import { Xorshift32 } from '../../transport/fake/prng';
import { encodePacket, PacketDecoder, type Packet } from '../codec';
import { MAX_FRAME, PacketType, PROTOCOL_VERSION, RejectReason, RoleIntent, type RoleIntentId } from '../constants';
import { Handshake, HANDSHAKE_TIMEOUT_MS, mixSeed, type HandshakeConfig, type HandshakeState } from '../handshake';

function seq(...values: number[]): () => number {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)]!;
}

function hs(roleIntent: RoleIntentId, nonces: number[], version = PROTOCOL_VERSION): Handshake {
  const cfg: HandshakeConfig = { version, roleIntent, entropy: seq(...nonces) };
  return new Handshake(cfg);
}

/** Two handshakes over a seeded pipe: 16 ms pumps, fixed one-way delay, optional loss. */
function run(a: Handshake, b: Handshake, opts: { delay?: number; drop?: number; seed?: number; dropFn?: (from: 'a' | 'b', type: number) => boolean } = {}) {
  const r = new Xorshift32(opts.seed ?? 1);
  const delay = opts.delay ?? 20;
  const dec = new PacketDecoder();
  const queue: { at: number; to: Handshake; bytes: Uint8Array }[] = [];
  const statesA: HandshakeState[] = [];
  const statesB: HandshakeState[] = [];
  const sent: { from: 'a' | 'b'; type: number }[] = [];
  const buf = new Uint8Array(MAX_FRAME);
  a.start(0);
  b.start(0);
  let t = 0;
  for (; t <= HANDSHAKE_TIMEOUT_MS + 100; t += 16) {
    for (let i = queue.length - 1; i >= 0; i--) {
      const q = queue[i]!;
      if (q.at > t) continue;
      queue.splice(i, 1);
      const d = dec.decode(q.bytes, q.bytes.length);
      if (d.ok) q.to.onPacket(d.value, t);
    }
    for (const [from, me, peer] of [['a', a, b], ['b', b, a]] as const) {
      const len = me.poll(t, buf, 0, 0);
      if (!len) continue;
      sent.push({ from, type: buf[1]! });
      if (opts.dropFn?.(from, buf[1]!)) continue;
      if (r.chance(opts.drop ?? 0)) continue;
      queue.push({ at: t + delay, to: peer, bytes: buf.slice(0, len) });
    }
    statesA.push(a.state());
    statesB.push(b.state());
    const settled = (h: Handshake) => h.state() === 'established' || h.state() === 'failed';
    if (settled(a) && settled(b) && queue.length === 0) break;
  }
  return { t, statesA, statesB, sent };
}

function packet(p: Packet) {
  const buf = new Uint8Array(MAX_FRAME);
  const len = encodePacket(buf, p);
  const d = new PacketDecoder().decode(buf, len);
  if (!d.ok) throw new Error('bad test packet');
  return d.value;
}

describe('Handshake roles and seed', () => {
  const cases: [string, RoleIntentId, RoleIntentId, number[], number[], 'host' | 'guest'][] = [
    ['host vs guest', RoleIntent.HOST, RoleIntent.GUEST, [1], [2], 'host'],
    ['guest vs host', RoleIntent.GUEST, RoleIntent.HOST, [1], [2], 'guest'],
    ['any vs host', RoleIntent.ANY, RoleIntent.HOST, [9], [1], 'guest'],
    ['any vs guest', RoleIntent.ANY, RoleIntent.GUEST, [1], [9], 'host'],
    ['host vs any', RoleIntent.HOST, RoleIntent.ANY, [1], [9], 'host'],
    ['guest vs any', RoleIntent.GUEST, RoleIntent.ANY, [9], [1], 'guest'],
    ['any vs any, higher nonce hosts', RoleIntent.ANY, RoleIntent.ANY, [0xfffffff0], [5], 'host'],
    ['any vs any, lower nonce guests', RoleIntent.ANY, RoleIntent.ANY, [5], [0xfffffff0], 'guest'],
    ['any vs any, equal nonces re-roll', RoleIntent.ANY, RoleIntent.ANY, [7, 3], [7, 8], 'guest'],
  ];

  it.each(cases)('%s', (_, ia, ib, na, nb, roleA) => {
    const a = hs(ia, na);
    const b = hs(ib, nb);
    run(a, b);
    expect(a.state()).toBe('established');
    expect(b.state()).toBe('established');
    expect(a.role()).toBe(roleA);
    expect(b.role()).toBe(roleA === 'host' ? 'guest' : 'host');
    expect(a.seed()).toBe(b.seed());
    expect(a.seed()).not.toBe(0);
    expect(a.failure()).toBeNull();
  });

  it('host+host and guest+guest refuse with role_conflict on both sides', () => {
    for (const intent of [RoleIntent.HOST, RoleIntent.GUEST]) {
      const a = hs(intent, [1]);
      const b = hs(intent, [2]);
      const { statesA, statesB } = run(a, b);
      expect(a.failure()).toEqual({ kind: 'role_conflict' });
      expect(b.failure()).toEqual({ kind: 'role_conflict' });
      expect(statesA).not.toContain('established');
      expect(statesB).not.toContain('established');
    }
  });

  it('mixSeed depends on both nonces and is never 0', () => {
    expect(mixSeed(1, 2)).not.toBe(mixSeed(2, 1));
    expect(mixSeed(1, 2)).toBe(mixSeed(1, 2));
    // The one guest nonce that would hash to 0 for host nonce 42.
    const zeroGuest = Math.imul(42 ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    expect(mixSeed(42, zeroGuest)).toBe(1);
  });
});

describe('Handshake version mismatch', () => {
  it('v1 vs v2: both sides fail cleanly with both versions, never establish', () => {
    const a = hs(RoleIntent.HOST, [1], PROTOCOL_VERSION);
    const b = hs(RoleIntent.GUEST, [2], PROTOCOL_VERSION + 1);
    const { statesA, statesB, sent } = run(a, b);
    expect(a.failure()).toEqual({ kind: 'version_mismatch', localVersion: PROTOCOL_VERSION, remoteVersion: PROTOCOL_VERSION + 1 });
    expect(b.failure()).toEqual({ kind: 'version_mismatch', localVersion: PROTOCOL_VERSION + 1, remoteVersion: PROTOCOL_VERSION });
    expect([...statesA, ...statesB]).not.toContain('established');
    expect(sent.filter((s) => s.type === PacketType.REJECT).length).toBe(2);
    expect(sent.some((s) => s.type === PacketType.WELCOME || s.type === PacketType.READY)).toBe(false);
  });

  it('a REJECT(VERSION) alone is enough when our HELLO never reached them', () => {
    // b never hears a's HELLO, but a hears b's and rejects it.
    const a = hs(RoleIntent.HOST, [1], 1);
    const b = hs(RoleIntent.GUEST, [2], 3);
    run(a, b, { dropFn: (from, type) => from === 'a' && type === PacketType.HELLO });
    expect(a.failure()).toMatchObject({ kind: 'version_mismatch', remoteVersion: 3 });
    expect(b.failure()).toEqual({ kind: 'version_mismatch', localVersion: 3, remoteVersion: 1 });
  });
});

describe('Handshake under loss', () => {
  it('establishes despite 30% loss in both directions (seed sweep)', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const a = hs(RoleIntent.ANY, [seed * 7919]);
      const b = hs(RoleIntent.ANY, [seed * 104729]);
      run(a, b, { drop: 0.3, seed, delay: 75 });
      expect(a.state(), `seed ${seed} ${JSON.stringify([a.failure(), b.failure(), a.role(), b.role()])}`).toBe("established");
      expect(b.state(), `seed ${seed}`).toBe('established');
      expect(a.seed()).toBe(b.seed());
    }
  });

  it('regression: host whose HELLOs were all lost answers the guest\'s next HELLO with its own', () => {
    // Found by the loss sweep: a host that settled roles stopped saying HELLO,
    // so a guest that never heard it waited on WELCOMEs it could not use.
    let dropped = 0;
    const a = hs(RoleIntent.HOST, [1]);
    const b = hs(RoleIntent.GUEST, [2]);
    const { sent } = run(a, b, { dropFn: (from, type) => from === 'a' && type === PacketType.HELLO && dropped++ < 1 });
    expect(a.state()).toBe('established');
    expect(b.state()).toBe('established');
    expect(sent.filter((s) => s.from === 'a' && s.type === PacketType.HELLO).length).toBe(2);
  });

  it('lost READY: host keeps sending WELCOME, guest answers each with READY', () => {
    let dropped = 0;
    const a = hs(RoleIntent.HOST, [1]);
    const b = hs(RoleIntent.GUEST, [2]);
    const { sent } = run(a, b, { dropFn: (from, type) => from === 'b' && type === PacketType.READY && dropped++ < 2 });
    expect(a.state()).toBe('established');
    expect(sent.filter((s) => s.type === PacketType.WELCOME).length).toBe(3);
    expect(sent.filter((s) => s.type === PacketType.READY).length).toBe(3);
  });

  it('times out after 5 s with nobody answering', () => {
    const a = hs(RoleIntent.HOST, [1]);
    const b = hs(RoleIntent.GUEST, [2]);
    run(a, b, { drop: 1 });
    expect(a.failure()).toEqual({ kind: 'handshake_timeout' });
    expect(a.poll(99_999, new Uint8Array(MAX_FRAME), 0, 0)).toBe(0);
  });
});

describe('Handshake edge cases', () => {
  it('REJECT reasons map to failures', () => {
    const reasons: [number, unknown][] = [
      [RejectReason.VERSION, { kind: 'version_mismatch', localVersion: PROTOCOL_VERSION, remoteVersion: PROTOCOL_VERSION + 1 }],
      [RejectReason.ROLE_CONFLICT, { kind: 'role_conflict' }],
      [RejectReason.SEED_MISMATCH, { kind: 'seed_mismatch' }],
      [99, { kind: 'rejected', reason: 99 }],
    ];
    for (const [reason, failure] of reasons) {
      const h = hs(RoleIntent.HOST, [1]);
      h.start(0);
      h.onPacket(packet({ type: PacketType.REJECT, seq: 0, tick: 0, reason, senderVersion: PROTOCOL_VERSION + 1 }), 0);
      expect(h.failure()).toEqual(failure);
      expect(h.poll(0, new Uint8Array(MAX_FRAME), 0, 0)).toBe(0); // no REJECT back to a REJECT
    }
  });

  it('seed mismatch in WELCOME or READY is refused', () => {
    const guest = hs(RoleIntent.GUEST, [2]);
    guest.start(0);
    guest.onPacket(packet({ type: PacketType.HELLO, seq: 0, tick: 0, version: PROTOCOL_VERSION, roleIntent: RoleIntent.HOST, nonce: 1 }), 0);
    guest.onPacket(packet({ type: PacketType.WELCOME, seq: 0, tick: 0, seed: mixSeed(1, 2) ^ 1 }), 0);
    expect(guest.failure()).toEqual({ kind: 'seed_mismatch' });
    const buf = new Uint8Array(MAX_FRAME);
    expect(guest.poll(0, buf, 0, 0)).toBeGreaterThan(0);
    expect([buf[1], buf[6]]).toEqual([PacketType.REJECT, RejectReason.SEED_MISMATCH]);

    const host = hs(RoleIntent.HOST, [1]);
    host.start(0);
    host.onPacket(packet({ type: PacketType.HELLO, seq: 0, tick: 0, version: PROTOCOL_VERSION, roleIntent: RoleIntent.GUEST, nonce: 2 }), 0);
    host.onPacket(packet({ type: PacketType.READY, seq: 0, tick: 0, seed: 12345 }), 0);
    expect(host.failure()).toEqual({ kind: 'seed_mismatch' });
  });

  it('WELCOME to a host is a role conflict; WELCOME before roles is ignored', () => {
    const host = hs(RoleIntent.HOST, [1]);
    host.start(0);
    host.onPacket(packet({ type: PacketType.WELCOME, seq: 0, tick: 0, seed: 1 }), 0);
    expect(host.state()).toBe('hello');
    host.onPacket(packet({ type: PacketType.HELLO, seq: 0, tick: 0, version: PROTOCOL_VERSION, roleIntent: RoleIntent.GUEST, nonce: 2 }), 0);
    host.onPacket(packet({ type: PacketType.WELCOME, seq: 0, tick: 0, seed: 1 }), 0);
    expect(host.failure()).toEqual({ kind: 'role_conflict' });
  });

  it('established peers ignore stray READY and repeated HELLO', () => {
    const a = hs(RoleIntent.HOST, [1]);
    const b = hs(RoleIntent.GUEST, [2]);
    run(a, b);
    a.onPacket(packet({ type: PacketType.READY, seq: 0, tick: 0, seed: 0 }), 0);
    a.onPacket(packet({ type: PacketType.HELLO, seq: 0, tick: 0, version: PROTOCOL_VERSION, roleIntent: RoleIntent.GUEST, nonce: 2 }), 0);
    b.onPacket(packet({ type: PacketType.KEEPALIVE, seq: 0, tick: 0 }), 0);
    expect(a.state()).toBe('established');
    expect(b.state()).toBe('established');
    expect(a.poll(10_000, new Uint8Array(MAX_FRAME), 0, 0)).toBe(0);
  });

  it('an out-of-range roleIntent or an undecodable frame means not_a_peer', () => {
    const h = hs(RoleIntent.ANY, [1]);
    h.start(0);
    h.onPacket(packet({ type: PacketType.HELLO, seq: 0, tick: 0, version: PROTOCOL_VERSION, roleIntent: 7, nonce: 2 }), 0);
    expect(h.failure()).toEqual({ kind: 'not_a_peer' });

    const g = hs(RoleIntent.ANY, [1]);
    g.start(0);
    g.onCodecError();
    expect(g.failure()).toEqual({ kind: 'not_a_peer' });
    g.onCodecError(); // already failed: unchanged
    expect(g.failure()).toEqual({ kind: 'not_a_peer' });
  });

  it('does nothing before start; start twice is a no-op', () => {
    const h = hs(RoleIntent.ANY, [1, 2]);
    h.onPacket(packet({ type: PacketType.REJECT, seq: 0, tick: 0, reason: 1, senderVersion: 0 }), 0);
    expect(h.state()).toBe('idle');
    expect(h.poll(0, new Uint8Array(MAX_FRAME), 0, 0)).toBe(0);
    h.start(0);
    h.start(100);
    const buf = new Uint8Array(MAX_FRAME);
    expect(h.poll(0, buf, 0, 0)).toBeGreaterThan(0);
    expect(h.poll(10, buf, 0, 0)).toBe(0); // next HELLO waits for the resend timer
    expect(h.poll(250, buf, 0, 0)).toBeGreaterThan(0);
  });
});
