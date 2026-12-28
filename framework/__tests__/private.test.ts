import { describe, expect, it } from 'vitest';

import { MAX_ATTEMPTS, MAX_BACKOFF_MS } from '../../protocol/reliable';
import type { CheatReason, PlayerIndex, SecretRules } from '../gameModule';
import { MatchController, REVEAL_TIMEOUT_TICKS } from '../match/matchController';
import { MessageCodec, MsgType, NONCE_BYTES, REVEAL_HEAD } from '../match/messages';
import { commitmentOf } from '../match/secretRound';
import { sha256 } from '../sha256';
import { answerInput } from '../sim/privateGame';
import { Answer, BOXES, catRules, hide, hideAndSeek, type Hidden } from './hideAndSeek';
import { matchPair, type Tamper } from './matchHarness';
import { nim } from './nim';
import { players, privatePair, type Ctl, type PrivatePairOpts } from './privateHarness';
import { inLobby } from './roomHarness';

const PHONES = [0, 1] as const;
const other = (p: PlayerIndex) => (1 - p) as PlayerIndex;
const TICK_MS = 1000 / 60;

/** `cheat`'s phone sends something else than it should. */
const sends = (cheat: PlayerIndex, t: Tamper): PrivatePairOpts => (cheat === 0 ? { hostSends: t } : { guestSends: t });
const onReveal = (change: (b: Uint8Array) => Uint8Array | null): Tamper => (b) => (b[0] === MsgType.REVEAL ? change(b) : b);

/** Plays one round and returns how the honest phone saw it end. */
function verdictOf(cheat: PlayerIndex, o: PrivatePairOpts) {
  const m = privatePair(o);
  const honest = m.both[other(cheat)];
  const each = players(m.both, 7 * (o.seed ?? 1));
  expect(m.runUntil(() => honest.snapshot().phase.kind === 'round_over', 60_000, each)).toBe(true);
  const { phase, score } = honest.snapshot();
  if (phase.kind !== 'round_over') throw new Error('unreachable');
  return { m, honest, result: phase.result, score };
}

function expectCaught(cheat: PlayerIndex, o: PrivatePairOpts, reason: CheatReason) {
  const v = verdictOf(cheat, o);
  expect(v.result).toEqual({ kind: 'cheated', player: cheat, reason });
  // The point goes to whoever was cheated, and the match can go on.
  expect(v.score).toEqual(cheat === 0 ? [0, 1] : [1, 0]);
  expect([v.m.hostSession.failure(), v.m.guestSession.failure()]).toEqual([null, null]);
  return v;
}

describe('private game: the round', () => {
  it('nobody moves before both have committed, and a commitment is final', () => {
    const m = privatePair();
    expect(m.host.commitSecret(hide(0, 1))).toBe(false); // no round yet
    m.playing();
    expect(m.stages()).toEqual(['commit', 'commit']);
    expect(m.host.commitSecret(hide(3, 3))).toBe(false); // one cat: illegal
    expect(m.host.commitSecret(hide(1, 6))).toBe(true);
    expect(m.host.commitSecret(hide(2, 6))).toBe(false);
    m.run(500);
    expect(m.host.snapshot().secret).toEqual({ stage: 'commit', mine: hide(1, 6), peerCommitted: false, theirs: null });
    expect(m.guest.snapshot().secret).toEqual({ stage: 'commit', mine: null, peerCommitted: true, theirs: null });
    for (const c of m.both) expect(c.submit({ box: 0 })).toBe(false);

    expect(m.guest.commitSecret(hide(0, 7))).toBe(true);
    m.run(500);
    expect(m.stages()).toEqual(['play', 'play']);
    const first = m.host.current()!.game.turn;
    expect(m.both[other(first)].submit({ box: 0 })).toBe(false);
    expect(m.both[first].submit({ box: 0 })).toBe(true);
    m.run(500);
    // The friend's phone has answered by itself, and truly.
    const truth = first === 0 ? Answer.CAT : Answer.NO;
    for (const c of m.both) expect(c.current()!.log).toMatchObject([{ asker: first, question: 1, answer: truth }]);
  });

  it('refuses a secret that does not survive being encoded', () => {
    const attempt = (secret: Partial<SecretRules<Hidden>>, p: Hidden) => {
      const m = privatePair({ host: hideAndSeek({ secret }) });
      m.playing();
      return m.host.commitSecret(p);
    };
    expect(attempt({}, hide(0, 1))).toBe(true);
    expect(attempt({}, [0.5, 0.5, 1, 0, 0, 0, 0, 0])).toBe(false); // two cats before, one after
    expect(attempt({ encode: () => 0 }, hide(0, 1))).toBe(false);
    expect(attempt({ encode: () => BOXES + 1 }, hide(0, 1))).toBe(false);
    expect(attempt({ decode: () => null }, hide(0, 1))).toBe(false);
  });

  it('answers after its own question was turned down because the friend was first', () => {
    const m = privatePair({ host: hideAndSeek({ anyTurn: true }), options: 'typical' });
    m.playing();
    m.host.commitSecret(hide(0, 1));
    m.guest.commitSecret(hide(6, 7));
    m.run(500);
    expect([m.host.submit({ box: 6 }), m.guest.submit({ box: 0 })]).toEqual([true, true]);
    m.run(1000);
    for (const c of m.both) expect(c.current()!.log).toMatchObject([{ asker: 0, question: 7, answer: Answer.CAT }]);
    expect(m.guest.snapshot()).toMatchObject({ awaitingHost: false, phase: { kind: 'playing' } });
    expect(m.guest.submit({ box: 0 })).toBe(true);
    m.run(1000);
    expect(m.host.current()!.log).toEqual(m.guest.current()!.log);
    expect(m.host.current()!.log.length).toBe(2);
  });

  it('plays with its own copy of the secret', () => {
    const m = privatePair();
    m.playing();
    const mine = [...hide(0, 1)];
    expect(m.host.commitSecret(mine)).toBe(true);
    mine.fill(0);
    expect(m.host.snapshot()).toMatchObject({ view: { mine: hide(0, 1) }, secret: { mine: hide(0, 1) } });
  });

  it('a new round starts without secrets, and the same secret gets a new digest', () => {
    const digests: string[] = [];
    const m = privatePair({
      hostSends: (b) => {
        if (b[0] === MsgType.COMMITMENT) digests.push(b.subarray(2).join());
        return b;
      },
    });
    for (let round = 0; round < 3; round++) {
      m.playing();
      expect(m.host.snapshot().secret).toEqual({ stage: 'commit', mine: null, peerCommitted: false, theirs: null });
      m.host.commitSecret(hide(2, 5));
      expect(m.over(60_000, players(m.both, 3 + round))).toBe(true);
      for (const c of m.both) c.requestRematch();
      m.runUntil(() => m.host.snapshot().phase.kind === 'playing', 5000);
    }
    expect(new Set(digests).size).toBe(3);
  });

  it('needs entropy; other games do not', () => {
    const m = matchPair({ host: nim() });
    expect(() => new MatchController(m.hostSession, hideAndSeek())).toThrow(RangeError);
    expect(() => new MatchController(m.hostSession, nim()).dispose()).not.toThrow();
    expect(m.host.commitSecret({})).toBe(false);
    expect(m.host.snapshot().secret).toBeNull();
  });
});

describe('private game: secrecy', () => {
  /** Whether `part` is anywhere in `all`. */
  const contains = (all: Uint8Array, part: Uint8Array) => Buffer.from(all).includes(Buffer.from(part));

  it.each(PHONES)('until the round is decided, neither secret nor nonce of phone %i is on the wire', (p) => {
    const m = privatePair();
    const heard: { frame: Uint8Array; revealing: boolean }[] = [];
    let reveal: Uint8Array | null = null;
    const receiver = p === 0 ? m.link.b : m.link.a;
    receiver.onReceive((chunk) => {
      const frame = chunk.slice();
      // len, type, seq, tick, msgId, then the message
      if (frame[1] === 0x20 && frame[8] === MsgType.REVEAL) reveal ??= frame.slice(8);
      heard.push({ frame, revealing: reveal !== null });
    });
    expect(m.over(60_000, players(m.both, 11))).toBe(true);

    const nonce = reveal!.subarray(2, REVEAL_HEAD);
    const secret = reveal!.subarray(REVEAL_HEAD);
    expect(Array.from(secret)).toEqual(m.both[p].snapshot().secret!.mine);
    const before = heard.filter((h) => !h.revealing).map((h) => h.frame);
    expect(before.length).toBeGreaterThan(50);
    expect(before.some((f) => contains(f, secret) || contains(f, nonce))).toBe(false);
    // The search does find them where they are.
    expect(heard.some((h) => contains(h.frame, secret) && contains(h.frame, nonce))).toBe(true);
    // Nor any quarter of the nonce, which is one random number.
    for (let i = 0; i < NONCE_BYTES; i += 4) expect(before.some((f) => contains(f, nonce.subarray(i, i + 4)))).toBe(false);
  });

  it('the shared hash does not depend on the secrets, the digest does', () => {
    const played = (hostHides: Hidden) => {
      const digests: string[] = [];
      const m = privatePair({ hostSends: (b) => (b[0] === MsgType.COMMITMENT && digests.push(b.join()), b) });
      m.playing();
      m.host.commitSecret(hostHides);
      m.guest.commitSecret(hide(6, 7));
      m.run(500);
      const first = m.host.current()!.game.turn;
      m.both[first].submit({ box: 0 }); // no cat there in any case
      m.run(500);
      expect(m.host.current()!.log.length).toBe(1);
      expect(m.guest.stateHash()).toBe(m.host.stateHash());
      return { hash: m.host.stateHash(), digest: digests[0] };
    };
    const [a, b] = [played(hide(1, 2)), played(hide(3, 4))];
    expect(a.hash).toBe(b.hash);
    expect(a.digest).not.toBe(b.digest);
  });

  it('the digest is SHA-256(secret ‖ nonce)', () => {
    expect(commitmentOf(Uint8Array.of(1, 2), Uint8Array.of(3, 4))).toEqual(sha256(Uint8Array.of(1, 2, 3, 4)));
  });
});

describe.each(PHONES)('private game: phone %i cheats', (cheat) => {
  const by = (secret: Partial<SecretRules<Hidden>>): PrivatePairOpts =>
    cheat === 0 ? { host: hideAndSeek({ secret }), guest: hideAndSeek() } : { host: hideAndSeek(), guest: hideAndSeek({ secret }) };

  it('reveals another secret', () => {
    expectCaught(cheat, sends(cheat, onReveal((b) => (b.set(hide(0, 1), REVEAL_HEAD), b[REVEAL_HEAD + 2]! ^= 1, b))), 'commitment');
  });

  it('reveals another nonce', () => {
    expectCaught(cheat, sends(cheat, onReveal((b) => ((b[2]! ^= 1), b))), 'commitment');
  });

  it('reveals fewer bytes', () => {
    expectCaught(cheat, sends(cheat, onReveal((b) => b.slice(0, b.length - 1))), 'commitment');
  });

  it('has committed to a secret the rules forbid', () => {
    // Three cats, kept secret from nobody but the friend.
    const v = expectCaught(cheat, by({ isLegal: () => true, encode: (p, out) => (out.set(p.map((x, i) => (i === 3 || i === 4 ? 1 : x))), out[2] = 1, BOXES) }), 'illegal');
    expect(v.honest.snapshot().secret!.theirs).not.toBeNull();
  });

  it('has committed to bytes that mean nothing', () => {
    const v = expectCaught(cheat, by({ encode: (p, out) => (out.set(p), out[7] = 0xee, BOXES), decode: () => hide(0, 5) }), 'illegal');
    expect(v.honest.snapshot().secret!.theirs).toBeNull();
  });

  it('denies a cat: play goes on, the reveal shows it', () => {
    const lying = by({ answer: () => Answer.NO });
    const v = expectCaught(cheat, lying, 'answer');
    // The lie went into both logs like any answer: no desync, no early end.
    expect(v.m.host.current()!.log).toEqual(v.m.guest.current()!.log);
    expect(v.m.host.stateHash()).toBe(v.m.guest.stateHash());
  });

  it('lies only about the last cat, which depends on the answers before', () => {
    const lying = by({ answer: (p, q, prior) => Math.min(Answer.CAT, catRules.answer(p, q, prior)) });
    let lies = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const v = verdictOf(cheat, { ...lying, seed });
      // Where the cheat was faster anyway, there was nothing to lie about.
      const lied = v.honest.current()!.log.filter((e) => e.asker !== cheat && e.answer === Answer.CAT).length === 2;
      if (lied) lies++;
      expect(v.result).toEqual(lied ? { kind: 'cheated', player: cheat, reason: 'answer' } : { kind: 'win', player: cheat });
    }
    expect(lies).toBeGreaterThan(2);
  });

  it('never reveals', () => {
    const v = expectCaught(cheat, sends(cheat, onReveal(() => null)), 'withheld');
    expect(v.honest.snapshot().secret!.theirs).toBeNull();
  });

  it('is not accused before the time is up, and a reveal after it changes nothing', () => {
    let revealedAt = -1;
    let held: Uint8Array | null = null;
    const m = privatePair(sends(cheat, onReveal((b) => ((revealedAt = m.sched.now()), (held = b), null))));
    const honest = m.both[other(cheat)];
    m.runUntil(() => revealedAt >= 0, 60_000, players(m.both, 7));
    m.run((REVEAL_TIMEOUT_TICKS - 10) * TICK_MS);
    expect(honest.snapshot()).toMatchObject({ phase: { kind: 'playing' }, secret: { stage: 'reveal' } });
    // An early wish for the next round is kept, a late move is dropped.
    const say = (b: Uint8Array) => (cheat === 0 ? m.hostSession : m.guestSession).sendReliable(b);
    const codec = new MessageCodec();
    say(codec.rematchReq(0));
    if (cheat === 1) say(codec.moveReq(0, 1));
    m.run(20 * TICK_MS + 200);
    const over = { kind: 'round_over', result: { reason: 'withheld' }, peerRematch: true };
    expect(honest.snapshot().phase).toMatchObject(over);
    say(held!);
    if (cheat === 1) say(codec.moveReq(0, 1));
    m.run(500);
    expect(honest.snapshot().phase).toMatchObject(over);
  });

  it('the next round is played as if nothing had happened', () => {
    let cheated = false;
    const v = expectCaught(cheat, sends(cheat, onReveal((b) => {
      if (!cheated) b[2]! ^= 1;
      cheated = true;
      return b;
    })), 'commitment');
    v.m.over();
    for (const c of v.m.both) expect(c.requestRematch()).toBe(true);
    expect(v.m.playing()).toBe(true);
    expect(v.m.over(60_000, players(v.m.both, 8))).toBe(true);
    for (const c of v.m.both) expect(c.snapshot().phase).toMatchObject({ round: 1, result: { kind: 'win' } });
  });
});

describe('private game: a slow friend is no cheat', () => {
  /** For `ms` from when it is called, this end's RELIABLE frames turn into KEEPALIVEs: lost, on a link that is alive. */
  const loseReliable = (m: ReturnType<typeof privatePair>, end: 'a' | 'b') => {
    let until = 0;
    const real = m.link[end].send.bind(m.link[end]);
    m.link[end].send = (frame) => real(m.sched.now() < until && frame[1] === 0x20 ? Uint8Array.of(5, 0x10, ...frame.subarray(2, 6)) : frame);
    return (ms: number) => (until = m.sched.now() + ms);
  };

  it('the last move and the reveal both take ten seconds to get through', () => {
    const m = privatePair({ options: { rttMs: 900 } });
    const fromHost = loseReliable(m, 'a');
    const fromGuest = loseReliable(m, 'b');
    const decided = (p: PlayerIndex) => m.both[p].snapshot().secret?.stage === 'reveal';
    m.playing(20_000);
    expect(m.runUntil(() => decided(0), 200_000, players(m.both, 7))).toBe(true);
    const since = m.sched.now();
    fromHost(10_000);
    expect(m.runUntil(() => decided(1) || m.guest.snapshot().phase.kind === 'round_over', 15_000)).toBe(true);
    fromGuest(10_000);
    expect(m.over(30_000)).toBe(true);
    expect(m.sched.now() - since).toBeGreaterThan(20_000);
    const [h, g] = m.both.map((c) => c.snapshot().phase);
    expect(h).toMatchObject({ kind: 'round_over', result: { kind: 'win' } });
    expect(h).toEqual(g);
    expect(m.host.snapshot().score).toEqual(m.guest.snapshot().score);
  });

  it('our own phone was asleep', () => {
    const m = privatePair(sends(1, onReveal(() => null)));
    expect(m.runUntil(() => m.host.snapshot().secret?.stage === 'reveal', 60_000, players(m.both, 7))).toBe(true);
    m.run(500);
    // TickLoop skips what it missed and goes on with the current tick.
    m.host.update(m.hostLoop.tick() + 10 * REVEAL_TIMEOUT_TICKS);
    expect(m.host.snapshot().phase.kind).toBe('playing');
  });

  it('the time is longer than a reliable message can live', () => {
    expect((REVEAL_TIMEOUT_TICKS * 1000) / 60).toBeGreaterThan(MAX_ATTEMPTS * MAX_BACKOFF_MS);
  });
});

describe('private game: both cheat', () => {
  it('nobody gets the point, and the phones name the same reason', () => {
    const m = privatePair({ host: hideAndSeek({ secret: { answer: () => Answer.NO } }), guest: hideAndSeek({ secret: { answer: () => Answer.NO } }) });
    expect(m.over(60_000, players(m.both, 7))).toBe(true);
    // Each runs its own lying rules, so neither finds anything. An honest judge would:
    for (const c of m.both) expect(c.snapshot().phase).toMatchObject({ result: { kind: 'draw' } });

    // A buggy build tells on itself: the check at the end disagrees with the answers given.
    const buggy = () => {
      let calls = 0;
      return hideAndSeek({ secret: { answer: () => (calls++ < BOXES ? Answer.NO : Answer.CAT) } });
    };
    const n = privatePair({ host: buggy(), guest: buggy() });
    expect(n.over(60_000, players(n.both, 7))).toBe(true);
    for (const c of n.both) {
      expect(c.snapshot()).toMatchObject({ score: [0, 0], phase: { result: { kind: 'cheated', player: 'both', reason: 'answer' } } });
    }
  });
});

describe('private game: messages that make no sense', () => {
  const codec = new MessageCodec();
  const BAD = { kind: 'ended', reason: { kind: 'bad_message' } };

  /** Both have committed. */
  const inPlay = (o?: PrivatePairOpts) => {
    const m = privatePair(o);
    m.playing();
    m.host.commitSecret(hide(0, 1));
    m.guest.commitSecret(hide(6, 7));
    m.run(500);
    expect(m.stages()).toEqual(['play', 'play']);
    return m;
  };
  const say = (m: ReturnType<typeof privatePair>, from: PlayerIndex, bytes: Uint8Array) => {
    (from === 0 ? m.hostSession : m.guestSession).sendReliable(bytes);
    m.run(500);
    return m.both[other(from)].snapshot();
  };

  it.each(PHONES)('phone %i echoes the digest it was sent', (cheat) => {
    let heard: Uint8Array | null = null;
    const m = privatePair(sends(cheat, (b) => (b[0] === MsgType.COMMITMENT ? heard : b)));
    const honest = m.both[other(cheat)];
    (cheat === 0 ? m.hostSession : m.guestSession).onReliable((b, off, len) => {
      if (b[off] === MsgType.COMMITMENT) heard = b.slice(off, off + len);
    });
    m.playing();
    honest.commitSecret(hide(2, 3));
    m.run(500);
    expect(heard).not.toBeNull();
    m.both[cheat].commitSecret(hide(4, 5));
    m.run(500);
    expect(honest.snapshot()).toMatchObject({ phase: BAD, secret: null });
  });

  it.each(PHONES)('a second commitment, or a reveal before the end, from phone %i', (from) => {
    expect(say(inPlay(), from, codec.commitment(0, new Uint8Array(32))).phase).toEqual(BAD);
    expect(say(inPlay(), from, codec.reveal(0, new Uint8Array(16), Uint8Array.of(1))).phase).toEqual(BAD);
    // Of another round: stale.
    expect(say(inPlay(), from, codec.commitment(9, new Uint8Array(32))).phase.kind).toBe('playing');
    expect(say(inPlay(), from, codec.reveal(9, new Uint8Array(16), Uint8Array.of(1))).phase.kind).toBe('playing');
  });

  it('a move before both have committed', () => {
    const start = () => {
      const m = privatePair();
      m.playing();
      return m;
    };
    expect(say(start(), 1, codec.moveReq(0, 1)).phase).toEqual(BAD);
    expect(say(start(), 0, codec.commit(0, 1, 0, 1, 0)).phase).toEqual(BAD);
  });

  it.each(PHONES)('secrets in a game that has none, from phone %i', (from) => {
    for (const bytes of [codec.commitment(0, new Uint8Array(32)).slice(), codec.reveal(0, new Uint8Array(16), Uint8Array.of(1)).slice()]) {
      const m = matchPair({ host: nim() });
      m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 5000);
      (from === 0 ? m.hostSession : m.guestSession).sendReliable(bytes);
      m.run(500);
      expect([m.host, m.guest][other(from)]!.snapshot().phase).toEqual(BAD);
    }
  });

  it('the host answers in the guest’s name', () => {
    // The guest never gets the question as open: the host commits question and false answer in one go.
    const m = inPlay({ seed: 2 });
    const s = m.host.current()!;
    expect(s.game.turn).toBe(0); // by the choice of the seed
    const game = hideAndSeek();
    const asked = game.step(s, Uint16Array.of(7, 0), 5000);
    const lied = game.step(asked, Uint16Array.of(0, answerInput(Answer.NO)), 5001);
    const hash = (x: typeof s) => {
      const b = new Uint8Array(game.maxStateBytes);
      let h = 0x811c9dc5;
      for (const v of b.subarray(0, game.serialize(x, b))) h = Math.imul(h ^ v, 0x01000193);
      return h >>> 0;
    };
    m.hostSession.sendReliable(codec.commit(0, 5000, 0, 7, hash(asked)));
    m.hostSession.sendReliable(codec.commit(0, 5001, 1, answerInput(Answer.NO), hash(lied)));
    m.run(500);
    expect(m.guest.current()!.pending).toEqual({ asker: 0, question: 7 }); // the question was fine
    expect(m.guest.snapshot().phase).toEqual(BAD);
  });

  it('the host changes the guest’s answer', () => {
    const m = inPlay({
      seed: 2,
      hostSends: (b) => {
        if (b[0] === MsgType.COMMIT && b[6] === 1) b[8]! ^= 1;
        return b;
      },
    });
    expect(m.host.submit({ box: 6 })).toBe(true);
    m.run(500);
    expect(m.guest.snapshot().phase).toEqual(BAD);
  });
});

describe('private game: the link goes', () => {
  type Pair = ReturnType<typeof privatePair>;
  const CUTS: [string, (m: Pair) => void][] = [
    ['before anyone has committed', () => {}],
    ['after the host has', (m) => { m.host.commitSecret(hide(0, 1)); m.run(500); }],
    ['after the guest has', (m) => { m.guest.commitSecret(hide(0, 1)); m.run(500); }],
    ['with both digests on their way', (m) => { m.host.commitSecret(hide(0, 1)); m.guest.commitSecret(hide(0, 1)); m.run(20); }],
    ['after both have', (m) => { m.host.commitSecret(hide(0, 1)); m.guest.commitSecret(hide(0, 1)); m.run(500); }],
  ];

  it.each(CUTS)('%s: nothing is left of the round', (_, commit) => {
    const m = privatePair();
    m.playing();
    commit(m);
    m.link.cut();
    m.run(500);
    for (const c of m.both) {
      expect(c.snapshot()).toMatchObject({ phase: { kind: 'ended', reason: { kind: 'session' } }, secret: null });
      expect(c.commitSecret(hide(2, 3))).toBe(false);
      expect(c.submit({ box: 0 })).toBe(false);
    }
  });

  const secretsOf = (c: Ctl) => c.snapshot().secret;

  it.each([
    ['nobody', []],
    ['the host', [0]],
    ['the guest', [1]],
    ['both', [0, 1]],
  ] as [string, PlayerIndex[]][])('in a room, after %s committed: the round starts over with new commitments', (_, committed) => {
    const p = inLobby({ games: [hideAndSeek()], options: 'typical' });
    const ctl = (i: PlayerIndex) => p.rooms[i].match()!.ctl as unknown as Ctl;
    p.startMatch();
    const old = [ctl(0), ctl(1)] as const;
    for (const i of committed) expect(old[i].commitSecret(hide(i, 5))).toBe(true);
    // Too short for the digests to arrive on this link in every case.
    p.run(10);
    p.link.cut();
    p.run(200);
    p.link.restore();
    expect(p.runUntil(() => p.rooms.every((r, i) => r.view().stage === 'match' && r.match()?.ctl !== (old[i] as unknown)) && p.phases().every((x) => x === 'playing'), 30_000)).toBe(true);

    for (const i of PHONES) {
      expect(secretsOf(old[i])).toBeNull();
      expect(secretsOf(ctl(i))).toEqual({ stage: 'commit', mine: null, peerCommitted: false, theirs: null });
    }
    const play = players([ctl(0), ctl(1)], 5);
    expect(p.runUntil(() => (play(), p.phases().every((x) => x === 'round_over')), 60_000)).toBe(true);
    for (const i of PHONES) expect(ctl(i).snapshot().phase).toMatchObject({ result: { kind: 'win' } });
    expect(p.host.view().series).toEqual(p.guest.view().series);
    expect(p.host.view().series.wins.reduce((a, b) => a + b, 0)).toBe(1);
    p.stop();
  });
});

