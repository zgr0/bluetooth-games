import { describe, expect, it } from 'vitest';

import { encodeHello } from '../../protocol/codec';
import { MAX_FRAME, PacketType, PROTOCOL_VERSION, RoleIntent } from '../../protocol/constants';
import type { PeerConnector } from '../../transport/Nearby';
import type { Transport } from '../../transport/Transport';
import { MessageCodec } from '../match/messages';
import { HELLO_TIMEOUT_TICKS, INTERMISSION_TICKS, type Room, type RoomView } from '../room/room';
import { RefuseReason, RoomCodec, RoomMsgType } from '../room/roomMessages';
import { movers } from './movers';
import { nim } from './nim';
import { CODE, HOST_ADDRESS, inLobby, inMatch, oneMove, roomPair, seriesOver } from './roomHarness';

const PROFILES = ['good', 'typical', 'bad'] as const;
const lobby = new RoomCodec();
const match = new MessageCodec();

const ends = (p: { rooms: readonly Room[] }) => p.rooms.map((r) => r.view().end);
const notices = (p: { rooms: readonly Room[] }) => p.rooms.map((r) => r.view().notice);
/** Leaves no room in the reliable window, so the next message is refused. */
const fillWindow = (r: Room) => {
  while (r.session()!.sendReliable(lobby.status(false)).ok);
};
const LINK_LOST = { kind: 'session', failure: { kind: 'link_lost' } };
const UNRESPONSIVE = { kind: 'session', failure: { kind: 'peer_unresponsive' } };

describe('Room: lobby', () => {
  it.each(PROFILES)("%s: host and guest meet in the lobby and see each other's nickname", (options) => {
    const p = roomPair({ options });
    expect(p.stages()).toEqual(['connecting', 'connecting']);
    expect(p.host.view().peer).toBeNull();
    p.reach('lobby');
    expect(p.host.view()).toMatchObject({ me: 0, link: 'ok', peer: { nickname: 'Işıl 🎮', powerSave: true }, end: null });
    expect(p.guest.view()).toMatchObject({ me: 1, link: 'ok', peer: { nickname: 'Ayşe', powerSave: false }, end: null });
  });

  it.each(PROFILES)('%s: the guest can tell the friend something once the host has said where both are, the host at once', (options) => {
    const p = roomPair({ options });
    const seen = p.rooms.map((r) => {
      const list: boolean[] = [];
      r.onChange((v) => v.stage === 'lobby' && list.push(v.reachable));
      return list;
    });
    expect(p.rooms.map((r) => r.view().reachable)).toEqual([false, false]);
    p.reach('lobby');
    p.run(1000);
    expect(p.rooms.map((r) => r.view().reachable)).toEqual([true, true]);
    expect(seen[0]).toEqual(seen[0]!.map(() => true));
    // Not again false once it was true.
    expect(seen[1]).toEqual([...seen[1]!].sort());
    p.guest.leave();
    p.reach('ended');
    p.run(50);
    expect(p.rooms.map((r) => r.view().reachable)).toEqual([false, false]);
  });

  const TWO = [oneMove(), oneMove({ id: 7 })];
  const picks = (p: ReturnType<typeof roomPair>) => p.rooms.map((r) => r.view().pick);

  it('each phone shows both choices, and only the host sets the rounds', () => {
    const p = roomPair({ games: TWO });
    for (const r of p.rooms) expect([r.chooseGame(7), r.setRounds(5)]).toEqual([false, false]); // not in the lobby yet
    p.reach('lobby');
    p.run(500);
    expect(picks(p)).toEqual([0, 1].map(() => ({ mine: null, theirs: null, bestOf: 3 })));

    expect(p.host.chooseGame(7)).toBe(true);
    expect(p.host.setRounds(5)).toBe(true);
    expect(p.host.chooseGame(99)).toBe(false); // there is no such game
    p.run(500);
    expect(picks(p)).toEqual([{ mine: 7, theirs: null, bestOf: 5 }, { mine: null, theirs: 7, bestOf: 5 }]);

    expect(p.guest.chooseGame(0xe1)).toBe(true);
    expect(p.guest.chooseGame(99)).toBe(false);
    expect(p.guest.setRounds(1)).toBe(false);
    p.run(3000);
    expect(picks(p)).toEqual([{ mine: 7, theirs: 0xe1, bestOf: 5 }, { mine: 0xe1, theirs: 7, bestOf: 5 }]);
    expect(p.stages()).toEqual(['lobby', 'lobby']);
  });

  it.each(PROFILES)('%s: the match starts once both have chosen the same game, whoever is last', (options) => {
    for (const last of [0, 1] as const) {
      const p = inLobby({ options, games: TWO });
      expect(p.host.setRounds(5)).toBe(true);
      expect(p.runUntil(() => p.rooms[1 - last]!.chooseGame(7), 5000)).toBe(true);
      expect(p.runUntil(() => p.rooms[last].chooseGame(0xe1), 5000)).toBe(true);
      p.run(3000);
      expect(p.stages()).toEqual(['lobby', 'lobby']);
      expect(p.rooms[last].chooseGame(7)).toBe(true);
      p.reach('match');
      p.reachPhase('playing');
      for (const r of p.rooms) {
        expect(r.match()!.game.id).toBe(7);
        expect(r.view().series.bestOf).toBe(5);
      }
    }
  });

  it('a choice counts for one match only: back in the lobby nothing starts by itself', () => {
    for (const who of [0, 1] as const) {
      const p = inMatch({ games: TWO });
      p.rooms[who].backToLobby();
      p.reach('lobby');
      p.run(3000);
      expect(p.stages()).toEqual(['lobby', 'lobby']);
      expect(picks(p)).toEqual([0, 1].map(() => ({ mine: null, theirs: null, bestOf: 3 })));
      // One of them again is not enough either.
      p.rooms[who].chooseGame(0xe1);
      p.run(3000);
      expect(p.stages()).toEqual(['lobby', 'lobby']);
      p.startMatch(7);
    }
  });

  it('a choice right behind the goodbye to a match is not lost', () => {
    for (const who of [0, 1] as const) {
      for (let seed = 1; seed <= 40; seed++) {
        const p = inMatch({ options: { rttMs: 60, dropRate: 0.3 }, seed, games: TWO });
        p.rooms[who].backToLobby();
        expect(p.runUntil(() => p.rooms[who].chooseGame(7), 5000)).toBe(true);
        expect(p.runUntil(() => p.rooms[1 - who]!.view().pick.theirs === 7, 10_000), `seed ${seed}`).toBe(true);
        p.reach('lobby');
        expect(p.rooms[1 - who]!.view().pick.theirs).toBe(7);
        expect(p.runUntil(() => p.rooms[1 - who]!.chooseGame(7), 5000)).toBe(true);
        p.reach('match');
      }
    }
  });

  // Every moment around the host's answer, a few ms apart.
  it('changing the choice while the friend agrees to it: a match for both or for neither', () => {
    const outcomes = new Set<string>();
    for (const who of [0, 1] as const) {
      for (let delay = 0; delay <= 160; delay += 5) {
        const p = inLobby({ games: TWO });
        p.run(300);
        p.rooms[who].chooseGame(7);
        p.run(300);
        p.rooms[1 - who]!.chooseGame(7);
        p.run(delay);
        p.rooms[who].chooseGame(0xe1);
        p.run(2000);
        const at = `phone ${who} after ${delay} ms`;
        const [h, g] = p.stages();
        expect(h, at).toBe(g);
        outcomes.add(h!);
        if (h === 'match') {
          expect(p.rooms.map((r) => r.match()!.game.id), at).toEqual([7, 7]);
          p.host.backToLobby();
          p.reach('lobby');
          p.run(1000);
          // The change of mind belonged to before that match.
          expect(p.stages(), at).toEqual(['lobby', 'lobby']);
          expect(picks(p), at).toEqual([0, 1].map(() => ({ mine: null, theirs: null, bestOf: 3 })));
        }
      }
    }
    expect([...outcomes].sort()).toEqual(['lobby', 'match']);
  });

  it('with a full channel the match starts as soon as there is room', () => {
    const p = inLobby();
    p.run(500);
    p.guest.chooseGame(0xe1);
    p.run(300);
    expect(p.host.chooseGame(0xe1)).toBe(true);
    fillWindow(p.host); // before the tick that would announce the match
    p.reach('match');
    p.reachPhase('playing');
  });

  it("leaving the lobby ends the friend's room with peer_left", () => {
    for (const who of [0, 1] as const) {
      const p = inLobby();
      const s = p.rooms[who].session()!;
      p.rooms[who].leave();
      expect(p.rooms[who].view()).toMatchObject({ stage: 'ended', end: { kind: 'left' } }); // at once
      p.reach('ended');
      expect(p.rooms[1 - who]!.view().end).toEqual({ kind: 'peer_left' });
      p.run(1000);
      expect(p.rooms.map((r) => r.session())).toEqual([null, null]);
      expect(p.rooms[who].view().end).toEqual({ kind: 'left' });
      // The friend stayed until the goodbye was confirmed.
      expect([s.state(), s.failure()]).toEqual(['closed', null]);
    }
  });

  it('wrong code: the guest ends refused, the host is still waiting for its friend', () => {
    const p = roomPair({ guestCode: 'AAAA' });
    const seen: RoomView[] = [];
    p.host.onChange((v) => seen.push(v));
    expect(p.runUntil(() => p.guest.view().stage === 'ended', 5000)).toBe(true);
    expect(p.guest.view().end).toEqual({ kind: 'refused', reason: 'wrong_code' });
    p.run(1000);
    expect(seen).toEqual([]);
    expect(p.host.view()).toMatchObject({ stage: 'connecting', peer: null });
    expect(p.guest.session()).toBeNull();

    const friend = p.join(3, CODE);
    expect(p.runUntil(() => friend.view().stage === 'lobby', 5000)).toBe(true);
    expect(p.host.view().stage).toBe('lobby');
  });

  it('a refused caller cannot talk its way in while we hang up', () => {
    const p = roomPair({ guestCode: 'AAAA' });
    const s = p.guest.session()!;
    s.onEstablished(() => s.sendReliable(lobby.hello(CODE, 2, false, 'Sly')));
    expect(p.runUntil(() => p.guest.view().stage === 'ended', 5000)).toBe(true);
    p.run(1000);
    expect(p.host.view()).toMatchObject({ stage: 'connecting', peer: null });
  });

  describe('a caller the host has not accepted', () => {
    /** A host that waits, a stranger with an established session, and what the host's onChange says from then on. */
    const stranger = () => {
      const p = roomPair({ guestCode: 'AAAA' });
      p.run(1000); // the harness's own guest is refused and gone
      const seen: RoomView[] = [];
      p.host.onChange((v) => seen.push(v));
      const s = p.bare(5, 'guest');
      expect(p.runUntil(() => s.state() === 'established' && p.host.session()!.state() === 'established', 2000)).toBe(true);
      const friendGetsIn = () => {
        expect(seen).toEqual([]);
        expect(p.host.view()).toMatchObject({ stage: 'connecting', link: 'ok', peer: null, end: null });
        const friend = p.join(3, CODE);
        expect(p.runUntil(() => friend.view().stage === 'lobby', 5000)).toBe(true);
        expect(p.host.view()).toMatchObject({ stage: 'lobby', peer: { nickname: 'Işıl 🎮' } });
      };
      return { p, s, friendGetsIn };
    };

    it.each<[string, () => Uint8Array]>([
      ['junk', () => Uint8Array.of(0x60, 1, 2)],
      ['an empty message', () => new Uint8Array(0)],
      ['a message its role may never send', () => lobby.gamePick(0xe1, 1)],
      ['a goodbye', () => lobby.bye()],
    ])('is dropped for %s, and the friend still gets in', (_name, bytes) => {
      const { p, s, friendGetsIn } = stranger();
      s.sendReliable(bytes());
      p.run(300);
      expect(s.state()).toBe('failed');
      friendGetsIn();
    });

    it.each<[string, Uint8Array | null]>([
      ['says nothing', null],
      ['says legal things, but no hello', lobby.status(true).slice()],
    ])('is dropped after HELLO_TIMEOUT_TICKS if it %s', (_name, bytes) => {
      const { p, s, friendGetsIn } = stranger();
      if (bytes) s.sendReliable(bytes);
      const limit = (HELLO_TIMEOUT_TICKS * 1000) / 60;
      p.run(limit - 200);
      expect(s.state()).toBe('established');
      p.run(400);
      expect(s.state()).toBe('failed');
      friendGetsIn();
    });

    it('may go dead without the host noticing', () => {
      const { p, friendGetsIn } = stranger();
      const link = p.world.link(HOST_ADDRESS, '00:05');
      link.setOptions({ dropRate: 1 });
      p.run(2500); // past the first link stage
      expect(p.host.view().link).toBe('ok');
      p.run(1500);
      friendGetsIn();
    });

    it('stays dropped when a hello was waiting behind the junk', () => {
      // The junk is lost once, so the hello waits for it and both are delivered together.
      for (let lossMs = 5; lossMs <= 80; lossMs += 5) {
        const { p, s, friendGetsIn } = stranger();
        const link = p.world.link(HOST_ADDRESS, '00:05');
        s.sendReliable(Uint8Array.of(0x60));
        s.sendReliable(lobby.hello(CODE, 5, false, 'Sly'));
        link.setOptions({ dropRate: 1 });
        p.run(lossMs);
        link.setOptions({ dropRate: 0 });
        p.run(1500);
        friendGetsIn();
      }
    });
  });

  it('a guest whose host never answers gives up', () => {
    const p = roomPair();
    const host = p.bare(5, 'host');
    const guest = p.join(3, CODE, '00:05');
    const limit = (HELLO_TIMEOUT_TICKS * 1000) / 60;
    p.run(limit - 200);
    expect(host.state()).toBe('established');
    expect(guest.view().stage).toBe('connecting');
    p.run(1000);
    expect(guest.view()).toMatchObject({ stage: 'ended', end: UNRESPONSIVE });
    expect(guest.session()).toBeNull();
    expect(host.state()).toBe('failed');
  });

  it('bad: a normal join is far from the hello timeout', () => {
    let slowest = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const p = roomPair({ options: 'bad', seed });
      expect(p.runUntil(() => p.rooms.some((r) => r.session()!.state() === 'established'), 5000), `seed ${seed}`).toBe(true);
      const from = p.sched.now();
      p.reach('lobby');
      slowest = Math.max(slowest, p.sched.now() - from);
      p.run(HELLO_TIMEOUT_TICKS * 17 + 500);
      expect(p.stages(), `seed ${seed}`).toEqual(['lobby', 'lobby']);
    }
    expect(slowest).toBeLessThan((HELLO_TIMEOUT_TICKS * 1000) / 60 / 2);
  });

  it('a host that listens again first lets its REJECT go out', () => {
    // So slow that the REJECT takes more than a tick.
    const p = roomPair({ guestCode: 'AAAA' });
    p.guest.dispose();
    p.run(1000);
    p.world.link(HOST_ADDRESS, '00:05').setOptions({ bandwidthBytesPerSec: 400 });
    const t = p.world.phone('Other host', '00:05').dial(HOST_ADDRESS).open();
    const types: number[] = [];
    t.onReceive((b) => types.push(b[1]!));
    t.onStateChange((s) => {
      const b = new Uint8Array(MAX_FRAME);
      if (s === 'connected') t.send(b.subarray(0, encodeHello(b, 0, 0, PROTOCOL_VERSION, RoleIntent.HOST, 1)));
    });
    t.connect();
    p.run(1000);
    expect(types).toContain(PacketType.REJECT);
    expect(t.state()).toBe('disconnected');
    const friend = p.join(3, CODE);
    expect(p.runUntil(() => friend.view().stage === 'lobby', 5000)).toBe(true);
  });

  it('a host that answers with another code is the wrong host', () => {
    const p = roomPair();
    // A host of ours refuses instead, so this one is made to answer.
    const s = p.host.session()!;
    s.onEstablished(() => s.sendReliable(lobby.hello('AAAA', 9, false, 'Stranger')));
    p.reach('ended');
    expect(ends(p)).toEqual([{ kind: 'peer_left' }, { kind: 'wrong_host' }]);
  });

  it('a caller that drops out before the lobby leaves the host waiting', () => {
    const p = roomPair();
    p.run(60);
    p.guest.dispose();
    p.run(1000);
    expect(p.host.view()).toMatchObject({ stage: 'connecting', end: null });
    const friend = p.join(3, CODE);
    expect(p.runUntil(() => friend.view().stage === 'lobby', 5000)).toBe(true);
  });

  it('a guest whose first connection fails ends its room', () => {
    const p = roomPair();
    p.link.cut();
    p.run(200);
    expect(p.guest.view()).toMatchObject({ stage: 'ended', end: LINK_LOST });
    expect(p.guest.session()).toBeNull();
    expect(p.host.view().stage).toBe('connecting');
  });

  it('different protocol versions: both rooms end with version_mismatch', () => {
    const other = PROTOCOL_VERSION + 1;
    // HELLO: len, type, seq, tick, 'B', 'T', version.
    const patch = (b: Uint8Array) => {
      if (b[1] !== PacketType.HELLO) return b;
      const c = b.slice();
      c[8] = other;
      return c;
    };
    const foreign = (c: PeerConnector): PeerConnector => ({
      dispose: () => c.dispose(),
      open: () => {
        const t = c.open();
        const wrapped: Transport = {
          connect: () => t.connect(),
          disconnect: () => t.disconnect(),
          send: (b) => t.send(patch(b)),
          isWritable: () => t.isWritable(),
          state: () => t.state(),
          onReceive: (cb) => t.onReceive((b) => cb(patch(b))),
          onStateChange: (cb) => t.onStateChange(cb),
          onWritable: (cb) => t.onWritable(cb),
        };
        return wrapped;
      },
    });
    const p = roomPair({ guestConnector: foreign });
    p.reach('ended');
    for (const end of ends(p)) {
      expect(end).toEqual({ kind: 'session', failure: { kind: 'version_mismatch', localVersion: PROTOCOL_VERSION, remoteVersion: other } });
    }
    p.run(1000);
    expect(p.rooms.map((r) => r.session())).toEqual([null, null]);
  });

  it('power saver switched on mid-lobby reaches the friend', () => {
    const p = inLobby();
    p.host.setPowerSave(true);
    p.guest.setPowerSave(false);
    p.run(500);
    expect(p.guest.view().peer).toEqual({ nickname: 'Ayşe', powerSave: true });
    expect(p.host.view().peer).toEqual({ nickname: 'Işıl 🎮', powerSave: false });
  });

  it('a power saver change waits while the channel is full', () => {
    const p = inLobby();
    p.run(500); // nothing left to confirm, so the window stays full past the next tick
    fillWindow(p.host);
    p.host.setPowerSave(true);
    p.run(3000);
    expect(p.guest.view().peer!.powerSave).toBe(true);
  });

  it('link follows the silence', () => {
    const p = inLobby();
    p.link.setOptions({ dropRate: 1 });
    p.run(1900);
    expect(p.host.view().link).toBe('ok');
    p.run(300);
    for (const r of p.rooms) expect(r.view()).toMatchObject({ stage: 'lobby', link: 'hold_on' });
    p.link.setOptions({ dropRate: 0 });
    p.run(200);
    for (const r of p.rooms) expect(r.view()).toMatchObject({ stage: 'lobby', link: 'ok' });
  });
});

describe('Room: series', () => {
  it.each(PROFILES)('%s: best of 3: 2–1 ends the series on both phones with the same winner', (options) => {
    const p = inMatch({ options });
    p.playRound(0);
    p.playRound(1);
    expect(p.stages()).toEqual(['match', 'match']);
    p.playRound(1);
    p.reach('series_over');
    for (const r of p.rooms) expect(r.view().series).toEqual({ bestOf: 3, wins: [1, 2], winner: 1 });
    p.run(5000);
    expect(p.stages()).toEqual(['series_over', 'series_over']);
    expect(p.phases()).toEqual(['round_over', 'round_over']);
  });

  it('a draw does not count and another round follows', () => {
    const p = inMatch(undefined, 1);
    p.playRound('draw');
    expect(p.stages()).toEqual(['match', 'match']);
    for (const r of p.rooms) expect(r.view().series.wins).toEqual([0, 0]);
    p.playRound(1);
    p.reach('series_over');
    for (const r of p.rooms) expect(r.view().series.wins).toEqual([0, 1]);
  });

  it('the next round starts by itself after 3 s, or sooner when both tap', () => {
    const p = inMatch(undefined, 5);
    expect(p.host.nextRound()).toBe(false); // nothing to skip
    p.playRound(0);
    const over = p.sched.now();
    p.run(2800);
    expect(p.phases()).toEqual(['round_over', 'round_over']);
    p.reachPhase('playing', 1000);
    expect(p.sched.now() - over).toBeGreaterThan((INTERMISSION_TICKS * 1000) / 60 - 100);

    p.playRound(1);
    expect(p.host.nextRound()).toBe(true);
    expect(p.host.nextRound()).toBe(false);
    p.run(500);
    expect(p.phases()).toEqual(['round_over', 'round_over']); // one tap is not enough
    expect(p.guest.nextRound()).toBe(true);
    p.reachPhase('playing', 300);
    for (const r of p.rooms) expect(r.view().series.wins).toEqual([1, 1]);
  });

  it('an intermission that was skipped does not start a round later', () => {
    const p = inMatch();
    p.playRound(0);
    for (const r of p.rooms) expect(r.nextRound()).toBe(true);
    p.playRound(0);
    p.reach('series_over', 1000);
    p.run(5000);
    expect(p.phases()).toEqual(['round_over', 'round_over']);
    expect(p.stages()).toEqual(['series_over', 'series_over']);
  });

  it('nextRound from inside onChange does not get the match stuck', () => {
    const p = inLobby();
    for (const r of p.rooms) r.onChange(() => r.nextRound());
    p.startMatch();
    p.playRound(0);
    p.reachPhase('playing', 500);
  });

  it('series rematch needs both, and starts again from 0–0', () => {
    for (const first of [0, 1] as const) {
      const p = inMatch(undefined, 1);
      expect(p.host.rematchSeries()).toBe(false);
      p.playRound(0);
      p.reach('series_over');
      const old = p.host.match();
      const [a, b] = [p.rooms[first], p.rooms[1 - first]!];
      expect(a.nextRound()).toBe(false);
      expect(a.rematchSeries()).toBe(true);
      expect(a.rematchSeries()).toBe(false);
      p.run(5000);
      expect(p.stages()).toEqual(['series_over', 'series_over']);
      expect(a.view().rematch).toEqual({ local: true, peer: false });
      expect(b.view().rematch).toEqual({ local: false, peer: true });

      expect(b.rematchSeries()).toBe(true);
      p.reach('match');
      p.reachPhase('playing');
      expect(p.host.match()).not.toBe(old);
      for (const r of p.rooms) {
        expect(r.view()).toMatchObject({ series: { bestOf: 1, wins: [0, 0], winner: null }, rematch: { local: false, peer: false } });
      }
      p.playRound(1);
      p.reach('series_over');
      for (const r of p.rooms) expect(r.view().series.winner).toBe(1);
    }
  });

  it('a rematch wish that arrives before our own round has ended is remembered', () => {
    const p = inMatch(undefined, 1);
    p.guest.session()!.sendReliable(lobby.seriesRematch(1));
    p.run(200);
    expect(p.stages()).toEqual(['match', 'match']);
    p.playRound(0);
    p.reach('series_over');
    expect(p.host.rematchSeries()).toBe(true);
    p.reach('match');
    p.reachPhase('playing');
  });

  it('match numbers wrap from 255 to 0', () => {
    const p = inLobby();
    p.host.setRounds(1);
    const numbers: number[] = [];
    p.guest.session()!.onReliable((b, off, len) => {
      const m = lobby.decode(b, off, len);
      if (m?.type === RoomMsgType.MATCH_OPEN) numbers.push(m.matchNo);
    });
    for (let i = 0; i < 254; i++) {
      p.startMatch();
      p.host.backToLobby();
      p.reach('lobby');
    }
    p.startMatch();
    for (let i = 0; i < 3; i++) {
      p.playRound(0);
      p.reach('series_over');
      for (const r of p.rooms) expect(r.rematchSeries()).toBe(true);
      p.reach('match');
    }
    expect(numbers).toEqual([...Array.from({ length: 255 }, (_, i) => i + 1), 0, 1, 2]);
  });

  it.each(PROFILES)('%s: a realtime series runs to its end, and again', (options) => {
    const p = inLobby({ options, games: [movers({ goal: 1 })] });
    p.host.setRounds(1);
    p.startMatch();
    for (let i = 0; i < 2; i++) {
      let t = 0;
      const steer = () => {
        t++;
        p.rooms.forEach((r, me) => {
          const m = r.match();
          if (m?.kind === 'realtime') m.ctl.setInput(((t >> 5) + 3 * me) % 11);
        });
        return p.stages().every((s) => s === 'series_over');
      };
      expect(p.runUntil(steer, 240_000)).toBe(true);
      expect(p.guest.view().series).toEqual(p.host.view().series);
      for (const r of p.rooms) expect(r.rematchSeries()).toBe(true);
      p.reach('match');
      p.reachPhase('playing');
    }
  });
});

describe('Room: back to the lobby', () => {
  it('back to lobby: the friend lands there too, with peer_left_match', () => {
    for (const who of [0, 1] as const) {
      const p = inMatch();
      p.rooms[who].backToLobby();
      p.reach('lobby');
      expect(p.rooms[who].view().notice).toBeNull();
      expect(p.rooms[1 - who]!.view().notice).toEqual({ kind: 'peer_left_match' });
      expect(p.rooms.map((r) => r.match())).toEqual([null, null]);
      p.run(3000); // the notice stays
      expect(p.rooms[1 - who]!.view().notice).toEqual({ kind: 'peer_left_match' });
      p.startMatch(); // until the next match
      expect(notices(p)).toEqual([null, null]);
      p.playRound(0);
    }
  });

  it('a pick right behind our goodbye does not look like the friend leaving', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const p = inMatch({ options: { rttMs: 60, dropRate: 0.3 }, seed });
      p.guest.backToLobby();
      expect(p.runUntil(() => p.host.setRounds(5), 5000)).toBe(true);
      expect(p.runUntil(() => p.guest.view().pick.bestOf === 5, 10_000)).toBe(true);
      p.reach('lobby');
      expect(p.guest.view().notice, `seed ${seed}`).toBeNull();
    }
  });

  it('works from series_over too', () => {
    const p = seriesOver();
    p.guest.backToLobby();
    p.reach('lobby');
    expect(notices(p)).toEqual([{ kind: 'peer_left_match' }, null]);
  });

  /** Says the guest's choice by hand: a Room would not choose a game it does not have. */
  const agree = (p: ReturnType<typeof inLobby>) => {
    p.run(300);
    p.guest.session()!.sendReliable(lobby.gameChoice(0xe1));
    p.run(300);
    expect(p.host.chooseGame(0xe1)).toBe(true);
  };

  it('different rule versions: both back in the lobby with game_mismatch', () => {
    for (const guestGames of [[oneMove({ version: 2 })], [oneMove({ id: 9 })]]) {
      const p = inLobby({ guestGames });
      agree(p);
      p.run(1000);
      expect(p.stages()).toEqual(['lobby', 'lobby']);
      expect(p.host.view().pick).toEqual({ mine: null, theirs: null, bestOf: 3 }); // or it would start again and again
      expect(notices(p)).toEqual([{ kind: 'game_mismatch' }, { kind: 'game_mismatch' }]);
      const v = p.host.view();
      agree(p); // not stuck waiting for an answer
      p.run(1000);
      expect(p.host.view()).toEqual(v);
    }
  });

  it('a desync puts both in the lobby with match_failed', () => {
    const p = inLobby({ games: [nim()], guestGames: [nim({ twist: true })] });
    p.startMatch();
    for (const r of p.rooms) {
      const m = r.match()!;
      if (m.kind === 'turns') m.ctl.submit({ take: 1 });
    }
    p.reach('lobby');
    for (const n of notices(p)) expect(n).toMatchObject({ kind: 'match_failed', reason: { kind: 'desync' } });
  });

  it('while MATCH_OPEN is unanswered the stage stays and the host can change neither game nor rounds', () => {
    const p = inLobby();
    p.announce();
    expect(p.host.view().stage).toBe('lobby');
    expect(p.host.chooseGame(0xe1)).toBe(false);
    expect(p.host.setRounds(5)).toBe(false);
    p.reach('match');
  });

  it('a MATCH_READY for another match does not open this one', () => {
    const p = inLobby();
    p.run(500);
    p.link.setOptions({ rttMs: 200 });
    p.guest.session()!.sendReliable(lobby.matchReady(9));
    p.announce();
    p.run(180); // the stray one is here, the real one is not
    expect(p.host.view().stage).toBe('lobby');
    p.reach('match');
  });

  // Every moment around the answer to the second tap, one tick apart.
  it.each(['good', 'bad'] as const)('%s: a "back to lobby" that crosses MATCH_OPEN leaves nobody stuck', (options) => {
    const outcomes = new Set<string>();
    for (const who of [0, 1] as const) {
      for (let delay = 0; delay <= 320; delay += options === 'good' ? 8 : 20) {
        const p = seriesOver({ options, seed: 1 + delay });
        p.host.rematchSeries();
        p.run(400);
        p.guest.rematchSeries();
        p.run(delay);
        p.rooms[who].backToLobby();
        p.run(6000);
        const [h, g] = p.stages();
        const at = `phone ${who} after ${delay} ms`;
        expect(h, at).toBe(g);
        outcomes.add(`${who} ${h}`);
        if (h === 'match') expect(p.phases(), at).toEqual(['playing', 'playing']);
        else p.startMatch();
        p.playRound(0);
      }
    }
    expect([...outcomes].sort()).toEqual(['0 lobby', '1 lobby', '1 match']);
  });
});

describe('Room: broken matches and messages', () => {
  it('bad_message in a match: this room ends, the friend gets peer_left', () => {
    for (const who of [0, 1] as const) {
      const p = inMatch();
      // A COMMIT may not reach the host, nor a MOVE_REQ the guest.
      const wrong = who === 0 ? match.commit(0, 1, 0, 1, 0) : match.moveReq(0, 1);
      p.rooms[1 - who]!.session()!.sendReliable(wrong);
      p.reach('ended');
      expect(p.rooms[who].view().end).toEqual({ kind: 'bad_message' });
      expect(p.rooms[1 - who]!.view().end).toEqual({ kind: 'peer_left' });
    }
  });

  /** Both phones hung up, came back, and are playing a new match. */
  const startsOver = (p: ReturnType<typeof inMatch>, old: unknown) => {
    expect(p.runUntil(() => p.rooms.every((r, i) => r.match() !== (old as unknown[])[i]), 3000)).toBe(true);
    p.reach('match');
    p.reachPhase('playing');
    expect(ends(p)).toEqual([null, null]);
    expect(notices(p)).toEqual([null, null]);
  };

  it('send_failed in a match: the session closes, so the friend is not left behind', () => {
    const p = inMatch();
    const old = p.rooms.map((r) => r.match());
    const m = p.host.match()!;
    const s = p.host.session()!;
    fillWindow(p.host);
    expect(m.kind === 'turns' && m.ctl.submit(1)).toBe(false);
    p.run(100);
    expect(s.state()).toBe('closed');
    startsOver(p, old);
  });

  it('a match BYE the channel refused closes the session, and the host says where both go', () => {
    const p = inMatch();
    fillWindow(p.host);
    p.host.backToLobby();
    p.run(100);
    expect(p.host.view().stage).toBe('lobby');
    p.reach('lobby');
    expect(notices(p)).toEqual([null, { kind: 'peer_left_match' }]);

    const q = inMatch();
    const old = q.rooms.map((r) => r.match());
    fillWindow(q.guest);
    q.guest.backToLobby();
    startsOver(q, old);
  });

  it('a MATCH_READY the channel refused closes the session', () => {
    const p = inLobby();
    p.run(1000); // right after connecting, the clock sync goes before MATCH_OPEN
    const s = p.guest.session()!;
    p.announce();
    // Full at every moment, whenever MATCH_OPEN lands.
    for (let ms = 0; ms < 1000 && s.state() === 'established'; ms += 5) {
      fillWindow(p.guest);
      p.run(5);
    }
    expect(s.state()).toBe('closed');
    startsOver(p, [null, p.guest.match()]);
  });

  const wrongForGuest: [string, () => Uint8Array][] = [
    ['MATCH_READY', () => lobby.matchReady(1)],
    ['GAME_CHOICE', () => lobby.gameChoice(0xe1)],
    ['ROOM_REFUSE(game_mismatch)', () => lobby.refuse(RefuseReason.GAME_MISMATCH)],
    ['an unknown type', () => Uint8Array.of(0x60)],
    ['a wrong length', () => Uint8Array.of(0x42)],
    ['an empty message', () => new Uint8Array(0)],
  ];
  const wrongForHost: [string, () => Uint8Array][] = [
    ['GAME_PICK', () => lobby.gamePick(0xe1, 3)],
    ['MATCH_OPEN', () => lobby.matchOpen(1, 0xe1, 1, 3, 0, 0)],
    ['ROOM_REFUSE(wrong_code)', () => lobby.refuse(RefuseReason.WRONG_CODE)],
    ['ROOM_REFUSE(busy)', () => lobby.refuse(RefuseReason.BUSY)],
    ['an unknown type', () => Uint8Array.of(0x60)],
  ];
  it.each([...wrongForHost.map((w) => [0, ...w] as const), ...wrongForGuest.map((w) => [1, ...w] as const)])(
    'phone %i ends with bad_message on %s',
    (who, _name, bytes) => {
      const p = inLobby();
      p.rooms[1 - who]!.session()!.sendReliable(bytes());
      p.reach('ended');
      expect(p.rooms[who]!.view().end).toEqual({ kind: 'bad_message' });
      expect(p.rooms[1 - who]!.view().end).toEqual({ kind: 'peer_left' });
    }
  );

  it('a second hello in the middle of a match changes nothing', () => {
    const p = inMatch();
    const before = p.rooms.map((r) => [r.view(), r.match()]);
    p.guest.session()!.sendReliable(lobby.hello(CODE, 2, false, 'Again'));
    p.host.session()!.sendReliable(lobby.hello(CODE, 1, true, 'Again'));
    p.run(1000);
    p.rooms.forEach((r, i) => {
      expect(r.view()).toBe(before[i]![0]);
      expect(r.match()).toBe(before[i]![1]);
    });
  });

  it('late but legal messages are ignored', () => {
    const p = inLobby();
    const [h, g] = [p.host.session()!, p.guest.session()!];
    for (const s of [h, g]) {
      s.sendReliable(match.bye(0));
      s.sendReliable(match.rematchReq(0));
      s.sendReliable(lobby.seriesRematch(0));
    }
    g.sendReliable(lobby.matchReady(0));
    g.sendReliable(lobby.refuse(RefuseReason.GAME_MISMATCH));
    p.run(500);
    expect(p.stages()).toEqual(['lobby', 'lobby']);
    expect(notices(p)).toEqual([null, null]);

    // Another match number answers nothing, neither an opening match nor a finished one.
    g.sendReliable(lobby.matchReady(9));
    p.host.setRounds(1);
    p.startMatch();
    p.playRound(0);
    p.reach('series_over');
    p.host.rematchSeries();
    g.sendReliable(lobby.seriesRematch(9));
    p.run(500);
    expect(p.host.view().rematch).toEqual({ local: true, peer: false });
  });
});

describe('Room: ticks, views and the end', () => {
  it('a tick whose update throws still pumps', () => {
    const p = inMatch();
    p.stop();
    p.host.match()!.ctl.update = () => {
      throw new Error('game bug');
    };
    const s = p.host.session()!;
    const pumps = s.stats().pumps;
    expect(() => p.host.tick(100_000)).toThrow('game bug');
    expect(s.stats().pumps).toBe(pumps + 1);
  });

  it('a game that throws on every tick does not hide a dying link', () => {
    const p = inMatch();
    p.stop();
    p.host.match()!.ctl.update = () => {
      throw new Error('game bug');
    };
    const seen: string[] = [];
    p.host.onChange((v) => seen.push(v.link));
    p.run(2100);
    expect(() => p.host.tick(100_000)).toThrow('game bug');
    expect(seen).toEqual(['hold_on']);
  });

  it('a tap on a link that has just failed does nothing', () => {
    const p = seriesOver();
    p.guest.rematchSeries();
    p.run(200);
    p.stop();
    p.host.rematchSeries(); // MATCH_OPEN is out
    p.link.cut();
    const v = p.host.view();
    p.host.backToLobby();
    expect(p.host.view()).toBe(v);
  });

  it('onChange fires only when the view changed', () => {
    const p = inLobby();
    p.run(500);
    const seen: RoomView[] = [];
    const off = p.guest.onChange((v) => seen.push(v));
    const v = p.guest.view();
    p.run(3000);
    p.host.setRounds(3); // as before
    p.run(500);
    expect(seen).toEqual([]);
    expect(p.guest.view()).toBe(v);

    p.host.setRounds(5);
    p.run(500);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(p.guest.view());

    p.startMatch();
    seen.length = 0;
    p.run(2000); // a round in progress
    expect(seen).toEqual([]);
    off();
    p.guest.leave();
    expect(seen).toEqual([]);
  });

  it('a command given inside onChange reaches every listener once, newest view last', () => {
    const p = inLobby();
    const seen: string[] = [];
    p.host.onChange((v) => {
      if (v.stage === 'match') p.host.leave();
    });
    p.host.onChange((v) => seen.push(v.stage));
    p.announce();
    seen.length = 0;
    p.run(500);
    expect(seen).toEqual(['ended']);
  });

  it('a listener that an earlier one removed is not called any more', () => {
    const p = inLobby();
    const seen: string[] = [];
    p.host.onChange(() => off());
    const off = p.host.onChange(() => seen.push('removed'));
    p.host.onChange(() => seen.push('other'));
    p.host.setRounds(5);
    expect(seen).toEqual(['other']);
  });

  it('nobody is called any more once a listener has disposed the room', () => {
    const p = inLobby();
    const seen: RoomView[] = [];
    p.host.onChange(() => p.host.dispose());
    p.host.onChange((v) => seen.push(v));
    p.host.setRounds(5);
    expect(seen).toEqual([]);
  });

  it('the same function added twice is two listeners', () => {
    const p = inLobby();
    let calls = 0;
    const count = () => calls++;
    const off = p.host.onChange(count);
    p.host.onChange(count);
    off();
    off();
    p.host.setRounds(5);
    expect(calls).toBe(1);
  });

  it('a listener that throws does not hide the change from the others', () => {
    const p = inLobby();
    const seen: number[] = [];
    const fail = (msg: string) => () => {
      throw new Error(msg);
    };
    p.host.onChange(fail('first'));
    p.host.onChange((v) => seen.push(v.pick.bestOf));
    p.host.onChange(fail('second'));
    p.host.onChange((v) => seen.push(v.pick.bestOf));
    expect(() => p.host.setRounds(5)).toThrow('first');
    expect(seen).toEqual([5, 5]);
    p.run(200);
    expect(p.guest.view().pick.bestOf).toBe(5);
  });

  it('a change that is taken back within one tick is no news', () => {
    let silent = 0;
    // The first message is lost once, so at some point both arrive together.
    for (let lossMs = 5; lossMs <= 60; lossMs += 5) {
      const p = inLobby();
      p.run(500);
      const v = p.guest.view();
      const seen: number[] = [];
      p.guest.onChange((n) => seen.push(n.pick.bestOf));
      const s = p.host.session()!;
      s.sendReliable(lobby.gamePick(null, 5));
      s.sendReliable(lobby.gamePick(null, 3));
      p.link.setOptions({ dropRate: 1 });
      p.run(lossMs);
      p.link.setOptions({ dropRate: 0 });
      p.run(1500);
      expect([[], [5, 3]]).toContainEqual(seen);
      if (seen.length > 0) continue;
      silent++;
      expect(p.guest.view()).toBe(v);
    }
    expect(silent).toBeGreaterThan(0);
  });

  it('leave with a dead link: ended at once, hung up after 30 ticks', () => {
    const p = inMatch();
    p.link.setOptions({ dropRate: 1 });
    const seen: RoomView[] = [];
    p.host.onChange((v) => seen.push(v));
    p.host.leave();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ stage: 'ended', end: { kind: 'left' } });
    expect(p.host.match()).toBeNull();
    p.run(400);
    expect(p.host.session()).not.toBeNull();
    p.run(200);
    expect(p.host.session()).toBeNull();
    expect(seen).toHaveLength(1);
  });

  it('leave before anyone called: nothing is left to tick for', () => {
    const p = roomPair({ guestCode: 'AAAA' });
    p.run(2000);
    expect(p.host.view().stage).toBe('connecting');
    p.host.leave();
    expect(p.host.view().end).toEqual({ kind: 'left' });
    expect(p.host.session()).toBeNull();
    const late = p.join(3, CODE);
    p.run(500);
    expect(late.view()).toMatchObject({ stage: 'ended', end: { failure: { kind: 'connect_failed' } } });
  });

  it.each(['connecting', 'lobby', 'match', 'left'] as const)('dispose while %s leaves no timers, and later calls do nothing', (when) => {
    const p = when === 'connecting' ? roomPair() : when === 'match' ? inMatch() : inLobby();
    if (when === 'left') p.host.leave();
    const seen: RoomView[] = [];
    for (const r of p.rooms) {
      r.onChange((v) => seen.push(v));
      r.dispose();
      r.dispose();
      expect(r.session()).toBeNull();
    }
    p.stop();
    expect(p.sched.pending()).toBe(0);
    for (const r of p.rooms) {
      r.tick(100_000);
      r.setPowerSave(true);
      r.backToLobby();
      r.retryNow();
      expect([r.chooseGame(0xe1), r.setRounds(1), r.nextRound(), r.rematchSeries()]).toEqual([false, false, false, false]);
      r.leave();
      expect(r.session()).toBeNull();
    }
    expect(p.sched.pending()).toBe(0);
    expect(seen).toEqual([]);
  });
});
