import { describe, expect, it, vi } from 'vitest';

import { encodeHello } from '../../protocol/codec';
import { MAX_FRAME, PROTOCOL_VERSION, RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import type { PeerConnector } from '../../transport/Nearby';
import type { Transport } from '../../transport/Transport';
import type { PlayerIndex } from '../gameModule';
import { MessageCodec } from '../match/messages';
import { HELLO_TIMEOUT_TICKS, REDIAL_MS, SLOW_REDIAL_MS, type Room } from '../room/room';
import { RefuseReason, RoomCodec } from '../room/roomMessages';
import { holdBot, movers, recording } from './movers';
import { nim } from './nim';
import { CODE, HOST_ADDRESS, inLobby, inMatch, oneMove, roomPair, seriesOver, type RoomPairOpts } from './roomHarness';

type Pair = ReturnType<typeof roomPair>;

const PROFILES = ['good', 'typical', 'bad'] as const;
const PHONES = [0, 1] as const;
const TICK_MS = 1000 / 60;
const lobby = new RoomCodec();
const PEER_LEFT_MATCH = { kind: 'peer_left_match' };

/** Notes when a phone opens a connection, and that the one before was over by then. */
const airLog = () => {
  const opened: number[] = [];
  let overlaps = 0;
  let last: Transport | null = null;
  const log = { opened, overlaps: () => overlaps, now: () => 0 };
  const watch = (c: PeerConnector): PeerConnector => ({
    dispose: () => c.dispose(),
    open: () => {
      if (last !== null && (last.state() === 'connecting' || last.state() === 'connected')) overlaps++;
      opened.push(log.now());
      last = c.open();
      return last;
    },
  });
  return { log, watch };
};

/** Every different link stage this phone shows from now on. */
const linksOf = (r: Room) => {
  const seen: string[] = [];
  let last: string = r.view().link;
  r.onChange((v) => {
    if (v.link !== last) seen.push(v.link);
    last = v.link;
  });
  return seen;
};
/** Every news this phone hears of from now on: whether the friend can be told something, and which match is on screen. */
const newsOf = (r: Room) => {
  const old = r.match();
  const news: string[] = [];
  r.onChange((v) => {
    const m = r.match();
    news.push(`${v.reachable ? 'reachable' : 'gone'}, ${m === null ? 'no match' : m === old ? 'old match' : 'new match'}`);
  });
  return news;
};
const links = (p: Pair) => p.rooms.map((r) => r.view().link);
const reachable = (p: Pair) => p.rooms.map((r) => r.view().reachable);
const ends = (p: Pair) => p.rooms.map((r) => r.view().end);
const notices = (p: Pair) => p.rooms.map((r) => r.view().notice);
const wins = (p: Pair) => p.rooms.map((r) => r.view().series.wins);
const linkDown = (p: Pair) => {
  p.link.cut();
  p.run(50);
};
/** Both have the friend back and the host has said where they are. */
const together = (p: Pair, maxMs = 8000) => {
  const up = () => p.rooms.every((r) => r.view().link === 'ok' && r.session()?.state() === 'established');
  expect(p.runUntil(up, maxMs)).toBe(true);
  p.run(500);
  expect(links(p)).toEqual(['ok', 'ok']);
};
/** Down for long enough that both know, then back. */
const cutFor = (p: Pair, ms: number) => {
  p.link.cut();
  p.run(ms);
  p.link.restore();
  together(p);
};
const move = (p: Pair, winner: PlayerIndex) => {
  const m = p.host.match()!;
  expect(m.kind === 'turns' && m.ctl.submit(winner + 1)).toBe(true);
};
/** The host has seen the last round of a best of 1 end, the guest has not. Both are back in series_over. */
const decidedByHost = (o?: RoomPairOpts) => {
  const p = inMatch(o, 1);
  move(p, 0);
  expect(p.stages()).toEqual(['series_over', 'match']);
  cutFor(p, 200);
  expect(p.stages()).toEqual(['series_over', 'series_over']);
  return p;
};

describe('Room: the link drops and comes back', () => {
  it('radio cut for 3 s mid-round: hold_on, then ok without reaching reconnecting; same series score, the round starts over', () => {
    const p = inMatch();
    p.playRound(1);
    p.reachPhase('playing');
    const old = p.rooms.map((r) => r.match()!);
    const seen = p.rooms.map(linksOf);
    p.link.cut();
    p.run(2900);
    expect(p.stages()).toEqual(['match', 'match']);
    p.rooms.forEach((r, i) => expect(r.match()).toBe(old[i])); // the board stays on screen
    p.run(100);
    p.link.restore();
    together(p);
    expect(seen).toEqual([['hold_on', 'ok'], ['hold_on', 'ok']]);
    p.reachPhase('playing');
    p.rooms.forEach((r, i) => expect(r.match()).not.toBe(old[i]));
    expect(p.stages()).toEqual(['match', 'match']);
    expect(wins(p)).toEqual([[0, 1], [0, 1]]);
    p.playRound(1);
    p.reach('series_over');
    expect(wins(p)).toEqual([[0, 2], [0, 2]]);
  });

  it('a cut socket redials at once: back within 1.5 s if the radio returns after 200 ms', () => {
    const p = inMatch();
    const old = p.host.match();
    const seen = p.rooms.map(linksOf);
    p.link.cut();
    p.run(200);
    p.link.restore();
    p.run(1300);
    expect(p.phases()).toEqual(['playing', 'playing']);
    expect(p.host.match()).not.toBe(old);
    expect(seen).toEqual([[], []]);
  });

  it('a new match fires onChange even if nothing else is new', () => {
    const p = inMatch();
    // Back so soon that `link` never changes, and still 0-0.
    const news = p.rooms.map(newsOf);
    const views = p.rooms.map((r) => r.view());
    cutFor(p, 200);
    p.reachPhase('playing');
    // The host first says where they are, and has the new match only with the guest's answer.
    expect(news).toEqual([
      ['gone, old match', 'reachable, old match', 'reachable, new match'],
      ['gone, old match', 'reachable, new match'],
    ]);
    p.rooms.forEach((r, i) => {
      expect(r.view()).toEqual(views[i]);
      expect(r.view()).not.toBe(views[i]); // or a store would not notice
    });
  });

  it('silence without a dropped socket: hold_on at 2 s, reconnecting at 5 s, gave_up at 30 s', () => {
    const p = inMatch();
    p.link.setOptions({ dropRate: 1 });
    const from = p.sched.now();
    const at = (ms: number) => {
      p.run(from + ms - p.sched.now());
      return links(p);
    };
    expect(at(1900)).toEqual(['ok', 'ok']);
    expect(at(2050)).toEqual(['hold_on', 'hold_on']);
    expect(at(4900)).toEqual(['hold_on', 'hold_on']);
    expect(at(5050)).toEqual(['reconnecting', 'reconnecting']);
    expect(at(29_900)).toEqual(['reconnecting', 'reconnecting']);
    expect(at(30_050)).toEqual(['gave_up', 'gave_up']);
    expect(p.stages()).toEqual(['match', 'match']);
  });

  it.each(PROFILES)('%s: the radio returns after 60 s: both go on without a tap', (options) => {
    const p = inMatch({ options });
    p.playRound(0);
    p.reachPhase('playing');
    p.link.cut();
    p.run(60_000);
    expect(links(p)).toEqual(['gave_up', 'gave_up']);
    p.link.restore();
    together(p, 15_000);
    p.reachPhase('playing');
    expect(wins(p)).toEqual([[1, 0], [1, 0]]);
  });

  it('retryNow on either phone goes from gave_up to reconnecting', () => {
    for (const who of PHONES) {
      const p = inMatch();
      p.link.cut();
      p.run(33_000);
      const r = p.rooms[who];
      r.retryNow();
      expect(r.view().link).toBe('reconnecting'); // at once
      expect(p.rooms[1 - who]!.view().link).toBe('gave_up');
      p.run(24_900);
      expect(r.view().link).toBe('reconnecting');
      p.run(200);
      expect(r.view().link).toBe('gave_up');
      p.link.restore();
      p.guest.retryNow();
      together(p, 500);
    }
  });

  it('retryNow does nothing while the link is up, and never moves the time since contact forward', () => {
    const p = inLobby();
    const [h, g] = p.rooms.map((r) => r.session());
    p.link.setOptions({ dropRate: 1 });
    p.run(2500);
    for (const r of p.rooms) r.retryNow();
    expect(links(p)).toEqual(['hold_on', 'hold_on']);
    expect(p.rooms.map((r) => r.session())).toEqual([h, g]);
    p.link.cut();
    p.run(100);
    for (const r of p.rooms) r.retryNow();
    p.run(100);
    expect(links(p)).toEqual(['hold_on', 'hold_on']);
  });

  it('contact time counts through redials and handshakes until the hello is accepted', () => {
    const p = inMatch();
    // The first cut is long over when the second one hits the new handshake.
    const seen = p.rooms.map(linksOf);
    p.link.cut();
    p.run(4000);
    p.link.restore();
    expect(p.runUntil(() => p.guest.session()?.state() === 'established', 3000)).toBe(true);
    p.link.cut();
    p.run(1500);
    expect(links(p)).toEqual(['reconnecting', 'reconnecting']);
    expect(seen).toEqual([['hold_on', 'reconnecting'], ['hold_on', 'reconnecting']]);
    p.link.restore();
    together(p);
  });

  it.each(['good', 'bad'] as const)('%s: a second cut anywhere in the new handshake does no harm', (options) => {
    for (let at = 0; at <= 700; at += 20) {
      const p = inMatch({ options, seed: 1 + at });
      p.playRound(0);
      p.reachPhase('playing');
      p.link.cut();
      p.run(500);
      p.link.restore();
      p.runUntil(() => p.guest.session()?.state() === 'handshaking' && p.sched.now() % 5 === 0, 1000);
      p.run(at);
      p.link.cut();
      p.run(300);
      p.link.restore();
      together(p);
      p.reachPhase('playing');
      expect(p.stages(), `cut after ${at} ms`).toEqual(['match', 'match']);
      expect(wins(p), `cut after ${at} ms`).toEqual([[1, 0], [1, 0]]);
      p.playRound(0);
      p.reach('series_over');
    }
  });

  it('the tick loop pumps on every tick while reconnecting', () => {
    const pumped: ProtocolSession[] = [];
    const real = ProtocolSession.prototype.pump;
    const spy = vi.spyOn(ProtocolSession.prototype, 'pump').mockImplementation(function (this: ProtocolSession, tick) {
      pumped.push(this);
      real.call(this, tick);
    });
    try {
      const p = inMatch();
      p.stop();
      p.host.onChange(() => {
        throw new Error('listener bug');
      });
      p.link.cut();
      let tick = 100_000;
      let between = 0;
      let throws = 0;
      const step = () => {
        p.run(17);
        for (const r of p.rooms) {
          pumped.length = 0;
          try {
            r.tick(tick);
          } catch {
            throws++;
          }
          const s = r.session();
          if (s === null) between++;
          expect(pumped).toEqual(s === null ? [] : [s]);
        }
        tick++;
      };
      for (let i = 0; i < 400; i++) step();
      expect(between).toBeGreaterThan(0);
      expect(throws).toBe(3); // not reachable, hold_on, reconnecting
      p.link.restore();
      for (let i = 0; i < 200; i++) step();
      expect(links(p)).toEqual(['ok', 'ok']);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Room: whether the friend can be told anything', () => {
  it.each<[string, () => Pair]>([
    ['the lobby', () => inLobby()],
    ['a match', () => inMatch()],
    ['series_over', () => seriesOver()],
    ['series_over without a controller', () => decidedByHost()],
  ])('%s: no from the moment the socket drops, yes again once both know where they are', (_, make) => {
    const p = make();
    p.run(500);
    expect(reachable(p)).toEqual([true, true]);
    linkDown(p);
    expect([links(p), reachable(p)]).toEqual([['ok', 'ok'], [false, false]]);
    p.link.restore();
    together(p);
    expect(reachable(p)).toEqual([true, true]);
  });

  it('yes while a match is only announced, and while our own goodbye to a match is under way', () => {
    const p = inLobby();
    p.run(500);
    const seen: boolean[] = [];
    for (const r of p.rooms) r.onChange((v) => seen.push(v.reachable));
    p.startMatch();
    p.guest.backToLobby();
    p.reach('lobby');
    p.run(500);
    expect(new Set(seen)).toEqual(new Set([true]));
  });

  it('a friend who has only gone quiet can still be told something, until the session gives up', () => {
    const p = inMatch();
    p.link.setOptions({ dropRate: 1 });
    p.run(2500);
    expect([links(p), reachable(p)]).toEqual([['hold_on', 'hold_on'], [true, true]]);
    p.run(1000);
    expect([links(p), reachable(p)]).toEqual([['hold_on', 'hold_on'], [false, false]]);
  });
});

describe('Room: where both land', () => {
  it("cut as the last round ends, before the guest knows: both show the host's score, counted once", () => {
    const p = inMatch(undefined, 3);
    p.playRound(1);
    p.playRound(0);
    p.reachPhase('playing');
    move(p, 0);
    p.link.cut();
    expect(p.stages()).toEqual(['series_over', 'match']);
    p.run(1000);
    expect(p.stages()).toEqual(['series_over', 'match']);
    p.link.restore();
    together(p);
    expect(p.stages()).toEqual(['series_over', 'series_over']);
    for (const r of p.rooms) {
      expect(r.view()).toMatchObject({ series: { bestOf: 3, wins: [2, 1], winner: 0 }, rematch: { local: false, peer: false }, notice: null });
      expect(r.match()).toBeNull();
    }
    cutFor(p, 500); // once more, now without a controller on either phone
    expect(p.stages()).toEqual(['series_over', 'series_over']);
    expect(wins(p)).toEqual([[2, 1], [2, 1]]);
  });

  it("a loss that one phone notices 2 s after the other, around the end of a round: the host's score, once", () => {
    let differed = 0;
    for (const bestOf of [1, 3] as const) {
      for (const first of PHONES) {
        for (const mover of PHONES) {
          // `at`: when the first phone loses the link, from the deciding move on.
          for (let at = -60; at <= 100; at += 10) {
            const name = `best of ${bestOf}, phone ${first} first, phone ${mover} moves, ${at} ms`;
            const p = inMatch({ seed: 200 + at }, bestOf);
            const ends = [p.link.a, p.link.b] as const; // host, guest
            const moveAt = p.sched.now() + 300;
            p.sched.schedule(moveAt, () => {
              const m = p.rooms[mover].match()!;
              if (m.kind === 'turns') m.ctl.submit(mover + 1);
            });
            p.sched.schedule(moveAt + at, () => ends[first].abort());
            p.sched.schedule(moveAt + at + 2000, () => ends[1 - first]!.abort());
            p.run(300 + at + 2000);
            const [host, guest] = wins(p);
            if (host![mover] !== guest![mover]) differed++;
            together(p);
            expect(wins(p), name).toEqual([host, host]);
            const over = bestOf === 1 && host![mover] === 1;
            expect(p.stages(), name).toEqual(over ? ['series_over', 'series_over'] : ['match', 'match']);
            if (over) continue;
            // It still counts from there, one round at a time.
            p.playRound(mover);
            expect(wins(p).map((w) => w[mover]), name).toEqual([host![mover]! + 1, host![mover]! + 1]);
          }
        }
      }
    }
    expect(differed).toBeGreaterThan(20);
  });

  it("a realtime round ends around the cut, seen by one phone only: the host's score, once", () => {
    const play = (seed: number, bestOf: 1 | 3) => {
      const p = inLobby({ options: 'typical', seed, games: [movers({ goal: 1 })] });
      p.host.setRounds(bestOf);
      p.run(300); // with these seeds, either phone is then the first to see the end often enough
      p.startMatch();
      const bots = PHONES.map((i) => holdBot(seed * 10 + i));
      const total = (r: Room) => r.view().series.wins[0] + r.view().series.wins[1];
      /** Plays on, 1 ms at a time, until `done`. */
      const until = (done: () => boolean) => {
        const end = p.sched.now() + 60_000;
        while (!done() && p.sched.now() < end) {
          if (p.sched.now() % 20 === 0) {
            p.rooms.forEach((r, i) => {
              const m = r.match();
              if (m?.kind === 'realtime') m.ctl.setInput(bots[i]!());
            });
          }
          p.run(1);
        }
        expect(done()).toBe(true);
      };
      return { p, total, until };
    };
    const only = { host: 0, guest: 0 };
    for (let seed = 1; seed <= 12; seed++) {
      const bestOf = seed % 2 === 0 ? 1 : 3;
      // The same seed plays the same round, so a first run tells when each phone sees it end.
      const probe = play(seed, bestOf);
      const seen = PHONES.map((i) => {
        let at = -1;
        probe.p.rooms[i].onChange(() => {
          if (at < 0 && probe.total(probe.p.rooms[i]) === 1) at = probe.p.sched.now();
        });
        return () => at;
      });
      probe.until(() => seen.every((at) => at() >= 0));
      const [from, to] = [Math.min(...seen.map((at) => at())), Math.max(...seen.map((at) => at()))];
      for (const cutAt of [from - 40, from - 1, from, Math.floor((from + to) / 2), to, to + 40]) {
        const name = `seed ${seed}, cut at ${cutAt}, ends seen at ${seen.map((at) => at())}`;
        const { p, total, until } = play(seed, bestOf);
        until(() => p.sched.now() >= cutAt);
        p.link.cut();
        p.run(300);
        const [host, guest] = p.rooms.map(total);
        const kept = p.host.view().series.wins;
        if (host! > guest!) only.host++;
        if (guest! > host!) only.guest++;
        p.link.restore();
        together(p);
        expect(wins(p), name).toEqual([kept, kept]);
        const stage = bestOf === 1 && host === 1 ? 'series_over' : 'match';
        expect(p.stages(), name).toEqual([stage, stage]);
      }
    }
    expect(only.host).toBeGreaterThan(5);
    expect(only.guest).toBeGreaterThan(5);
  });

  it('a series_over that loses its match in a reconnect fires onChange, although the view says the same', () => {
    const p = seriesOver();
    const views = p.rooms.map((r) => r.view());
    expect(p.rooms.map((r) => r.match())).not.toContain(null);
    const news = p.rooms.map(newsOf);
    cutFor(p, 200); // too short for `link` to change
    expect(news).toEqual([
      ['gone, old match', 'reachable, no match'],
      ['gone, old match', 'reachable, no match'],
    ]);
    p.rooms.forEach((r, i) => {
      expect(r.view()).toEqual(views[i]);
      expect(r.view()).not.toBe(views[i]);
    });
  });

  it('a decided series without a controller: rematch, asked for by either phone first', () => {
    for (const first of PHONES) {
      const p = decidedByHost();
      const [a, b] = [p.rooms[first], p.rooms[1 - first]!];
      expect(a.nextRound()).toBe(false);
      expect(a.rematchSeries()).toBe(true);
      expect(a.rematchSeries()).toBe(false);
      p.run(500);
      expect(b.view().rematch).toEqual({ local: false, peer: true });
      expect(b.rematchSeries()).toBe(true);
      p.reach('match');
      p.reachPhase('playing');
      expect(wins(p)).toEqual([[0, 0], [0, 0]]);
      p.playRound(1);
      p.reach('series_over');
      expect(wins(p)).toEqual([[0, 1], [0, 1]]);
    }
  });

  it('a decided series without a controller: back to the lobby from either phone', () => {
    for (const who of PHONES) {
      const p = decidedByHost();
      p.rooms[who].backToLobby();
      p.reach('lobby');
      expect(p.rooms[who].view().notice).toBeNull();
      expect(p.rooms[1 - who]!.view().notice).toEqual(PEER_LEFT_MATCH);
      p.startMatch();
      p.playRound(0);
    }
  });

  it('a decided series without a controller: taps that cross each other leave nobody stuck', () => {
    for (const who of PHONES) {
      for (let delay = 0; delay <= 120; delay += 8) {
        const p = decidedByHost({ seed: 1 + delay });
        p.host.rematchSeries();
        p.run(300);
        p.guest.rematchSeries();
        p.run(delay);
        p.rooms[who].backToLobby();
        p.run(3000);
        const [h, g] = p.stages();
        expect(h, `phone ${who} after ${delay} ms`).toBe(g);
        if (h === 'lobby') p.startMatch();
        p.reachPhase('playing');
        p.playRound(0);
      }
    }
  });

  it('cut in series_over: the result stays, then a rematch or the lobby', () => {
    for (const next of ['rematch', 0, 1] as const) {
      const p = seriesOver();
      cutFor(p, 1000);
      expect(p.stages()).toEqual(['series_over', 'series_over']);
      expect(wins(p)).toEqual([[1, 0], [1, 0]]);
      if (next === 'rematch') {
        for (const r of p.rooms) expect(r.rematchSeries()).toBe(true);
        p.reach('match');
        p.reachPhase('playing');
      } else {
        p.rooms[next].backToLobby();
        p.reach('lobby');
        expect(p.rooms[1 - next]!.view().notice).toEqual(PEER_LEFT_MATCH);
      }
    }
  });

  it('a rematch wish does not survive a reconnect', () => {
    for (const who of PHONES) {
      const p = seriesOver();
      p.rooms[who].rematchSeries();
      p.run(200);
      cutFor(p, 500);
      for (const r of p.rooms) expect(r.view().rematch).toEqual({ local: false, peer: false });
      p.rooms[1 - who]!.rematchSeries();
      p.run(500);
      expect(p.stages()).toEqual(['series_over', 'series_over']);
      p.rooms[who].rematchSeries();
      p.reach('match');
    }
  });

  it('cut during the 3 s between two rounds: the next round starts, the score stays', () => {
    const p = inMatch();
    p.playRound(1);
    p.run(1000);
    cutFor(p, 300);
    p.reachPhase('playing', 1000);
    expect(wins(p)).toEqual([[0, 1], [0, 1]]);
    // The intermission of the dead match must not come due in the new one.
    p.run(4000);
    expect(p.phases()).toEqual(['playing', 'playing']);
    p.playRound(1);
    p.reach('series_over');
  });

  it('cut between MATCH_OPEN and MATCH_READY: the match starts after reconnecting', () => {
    for (const from of ['lobby', 'series_over'] as const) {
      for (let at = 0; at <= 120; at += 4) {
        const p = from === 'lobby' ? inLobby() : seriesOver();
        p.run(300);
        if (from === 'lobby') p.announce();
        else {
          p.guest.rematchSeries();
          p.run(200);
          p.host.rematchSeries();
        }
        p.run(at);
        cutFor(p, 300);
        p.reach('match');
        p.reachPhase('playing');
        expect(wins(p), `${from}, cut after ${at} ms`).toEqual([[0, 0], [0, 0]]);
        expect(p.guest.view().pick).toEqual(p.host.view().pick);
      }
    }
  });

  it('cut in the lobby: back in the lobby with both choices, also those the friend had not heard of', () => {
    const p = inLobby({ games: [oneMove(), oneMove({ id: 7 })] });
    p.run(500);
    expect([p.host.setRounds(5), p.host.chooseGame(7), p.guest.chooseGame(0xe1)]).toEqual([true, true, true]);
    p.link.cut();
    p.run(1000);
    expect(p.rooms.map((r) => r.view().pick)).toEqual([{ mine: 7, theirs: null, bestOf: 5 }, { mine: 0xe1, theirs: null, bestOf: 3 }]);
    p.link.restore();
    together(p);
    expect(p.stages()).toEqual(['lobby', 'lobby']);
    expect(notices(p)).toEqual([null, null]);
    expect(p.rooms.map((r) => r.view().pick)).toEqual([{ mine: 7, theirs: 0xe1, bestOf: 5 }, { mine: 0xe1, theirs: 7, bestOf: 5 }]);
  });

  it('the same choice made on both phones just before a cut starts the match after it', () => {
    const p = inLobby({ games: [oneMove(), oneMove({ id: 7 })] });
    p.run(500);
    for (const r of p.rooms) expect(r.chooseGame(7)).toBe(true);
    cutFor(p, 300);
    p.reach('match');
    p.reachPhase('playing');
    for (const r of p.rooms) expect(r.match()!.game.id).toBe(7);
  });

  it('the host does not start by a choice from before the cut that the guest has changed since', () => {
    // The guest's change is lost with the link. After it, only what it says anew counts.
    const p = inLobby({ games: [oneMove(), oneMove({ id: 7 })] });
    p.run(500);
    p.guest.chooseGame(7);
    p.run(300);
    p.guest.chooseGame(0xe1);
    p.link.cut();
    p.run(1000);
    expect(p.host.view().pick.theirs).toBe(7);
    p.link.restore();
    expect(p.runUntil(() => p.host.chooseGame(7), 8000)).toBe(true); // in the tick in which it can
    p.run(1500);
    expect(p.stages()).toEqual(['lobby', 'lobby']);
    expect(p.host.view().pick).toEqual({ mine: 7, theirs: 0xe1, bestOf: 3 });
  });

  it('a choice that the host answers with the result of the last match is forgotten by both', () => {
    // Without a match, or the guest would wait for the host to hear of its goodbye.
    const p = decidedByHost();
    p.link.setOptions({ dropRate: 1 }); // the host hears of neither
    p.guest.backToLobby();
    expect(p.guest.chooseGame(0xe1)).toBe(true);
    p.run(50);
    p.link.setOptions({ dropRate: 0 });
    cutFor(p, 300);
    expect(p.stages()).toEqual(['series_over', 'series_over']);
    p.guest.backToLobby();
    p.reach('lobby');
    p.run(300);
    expect(p.rooms.map((r) => r.view().pick)).toEqual([0, 1].map(() => ({ mine: null, theirs: null, bestOf: 1 })));
    p.startMatch(); // the guest can choose the same again
  });

  it('a choice from before a rematch that the host has taken back starts nothing', () => {
    const p = decidedByHost();
    p.link.setOptions({ rttMs: 200 });
    p.guest.rematchSeries();
    p.run(300);
    p.host.rematchSeries(); // MATCH_OPEN is on its way
    p.run(20);
    p.guest.backToLobby();
    expect(p.guest.chooseGame(0xe1)).toBe(true);
    // The guest will forget this choice when MATCH_OPEN arrives. Until its answer is here, the host cannot know.
    expect(p.runUntil(() => p.host.view().pick.theirs === 0xe1, 200)).toBe(true);
    p.host.backToLobby();
    expect(p.host.chooseGame(0xe1)).toBe(true);
    p.run(3000);
    expect(p.stages()).toEqual(['lobby', 'lobby']);
    expect(p.rooms.map((r) => r.view().pick)).toEqual([{ mine: 0xe1, theirs: null, bestOf: 1 }, { mine: null, theirs: 0xe1, bestOf: 1 }]);
    p.guest.chooseGame(0xe1);
    p.reach('match');
  });

  it('a rematch taken back whose answer is lost in a cut does not block the next match', () => {
    const p = decidedByHost();
    p.link.setOptions({ rttMs: 200 });
    p.guest.rematchSeries();
    p.run(300);
    p.host.rematchSeries();
    p.run(20);
    p.host.backToLobby();
    p.link.setOptions({ rttMs: 30 });
    cutFor(p, 300); // before MATCH_READY could arrive
    expect(p.stages()).toEqual(['lobby', 'lobby']);
    p.startMatch();
  });

  it('after a reconnect a match and its rematch are still of the game that both chose', () => {
    const p = inLobby({ games: [oneMove(), oneMove({ id: 7 })] });
    p.host.setRounds(1);
    p.startMatch(7);
    cutFor(p, 300);
    p.reachPhase('playing');
    expect(p.rooms.map((r) => r.match()!.game.id)).toEqual([7, 7]);
    p.playRound(0);
    p.reach('series_over');
    cutFor(p, 300);
    for (const r of p.rooms) expect(r.rematchSeries()).toBe(true);
    p.reach('match');
    expect(p.rooms.map((r) => r.match()!.game.id)).toEqual([7, 7]);
  });

  it('rounds and a match the guest never heard of arrive with the match', () => {
    const p = inLobby();
    p.host.setRounds(5);
    p.announce();
    cutFor(p, 300);
    p.reachPhase('playing');
    for (const r of p.rooms) expect(r.view()).toMatchObject({ pick: { mine: null, theirs: null, bestOf: 5 }, series: { bestOf: 5 } });
  });

  it('back to lobby, and the friend was never told: the host decides', () => {
    const p = inMatch();
    p.host.backToLobby();
    linkDown(p);
    expect(p.host.view().stage).toBe('lobby');
    expect(p.guest.view().stage).toBe('match');
    p.link.restore();
    together(p);
    expect(p.stages()).toEqual(['lobby', 'lobby']);
    expect(notices(p)).toEqual([null, PEER_LEFT_MATCH]);

    const q = inMatch();
    q.guest.backToLobby();
    cutFor(q, 300);
    q.reachPhase('playing'); // the guest's wish is lost
    expect(q.stages()).toEqual(['match', 'match']);
  });

  it.each(PROFILES)('%s: a realtime game goes on after a cut, and both sims agree', (options) => {
    const recs = PHONES.map(() => recording(movers()));
    const p = inMatch({ options, games: [recs[0]!.module], guestGames: [recs[1]!.module] });
    const bots = PHONES.map((i) => holdBot(77 + i));
    const steer = () =>
      p.rooms.forEach((r, i) => {
        const m = r.match();
        if (m?.kind === 'realtime') m.ctl.setInput(bots[i]!());
      });
    const play = (ms: number) => {
      for (let t = 0; t < ms; t += 20) {
        steer();
        p.run(20);
      }
    };
    play(4000);
    const old = p.rooms.map((r) => r.match());
    p.link.cut();
    play(700);
    p.link.restore();
    for (const r of recs) r.hashes.length = 0;
    play(8000);
    expect(p.stages()).toEqual(['match', 'match']);
    p.rooms.forEach((r, i) => expect(r.match()).not.toBe(old[i]));
    const confirmed = p.rooms.map((r) => {
      const m = r.match()!;
      return m.kind === 'realtime' ? m.ctl.stats().confirmed : 0;
    });
    const upTo = Math.min(...confirmed);
    expect(upTo).toBeGreaterThan(200);
    expect(recs[0]!.hashes.slice(0, upTo)).toEqual(recs[1]!.hashes.slice(0, upTo));
  });
});

describe('Room: commands while the link is down', () => {
  it('only leave, retryNow and setPowerSave do something', () => {
    const cases: [string, () => Pair][] = [
      ['lobby', () => inLobby()],
      ['match', () => inMatch()],
      ['between rounds', () => { const p = inMatch(); p.playRound(0); return p; }],
      ['series_over', () => seriesOver()],
      ['series_over without a controller', () => decidedByHost()],
    ];
    for (const [name, make] of cases) {
      const p = make();
      linkDown(p);
      for (const r of p.rooms) {
        const v = r.view();
        r.backToLobby();
        expect([r.chooseGame(0xe1), r.setRounds(5), r.nextRound(), r.rematchSeries()], name).toEqual([false, false, false, false]);
        expect(r.view(), name).toBe(v);
      }
      const stages = p.stages();
      p.link.restore();
      together(p);
      expect(p.stages(), name).toEqual(stages);
    }
  });

  it('nor do they while the host serves another caller, who would hear them', () => {
    for (const make of [() => inLobby(), () => inMatch(), () => seriesOver(), () => decidedByHost()]) {
      const p = make();
      linkDown(p);
      const s = p.bare(5, 'guest');
      const heard: number[] = [];
      s.onReliable((b, off) => heard.push(b[off]!));
      expect(p.runUntil(() => p.host.session()!.state() === 'established', 2000)).toBe(true);
      const v = p.host.view();
      p.host.backToLobby();
      p.host.setPowerSave(true);
      expect([p.host.chooseGame(0xe1), p.host.setRounds(5), p.host.nextRound(), p.host.rematchSeries()]).toEqual([false, false, false, false]);
      expect(p.host.view()).toBe(v);
      p.run(500);
      expect(heard).toEqual([]);
    }
  });

  it('a tap between the hello and the word where both are does not part the phones', () => {
    for (const options of ['good', 'bad'] as const) {
      for (let seed = 1; seed <= 10; seed++) {
        const p = decidedByHost({ options, seed });
        linkDown(p);
        p.link.restore();
        const lobbyAt = () => {
          p.guest.backToLobby();
          return p.guest.view().stage === 'lobby';
        };
        expect(p.runUntil(lobbyAt, 8000)).toBe(true);
        p.run(2000);
        expect(p.stages(), `${options} ${seed}`).toEqual(['lobby', 'lobby']);

        const q = decidedByHost({ options, seed });
        linkDown(q);
        q.link.restore();
        for (const r of [q.guest, q.host]) {
          expect(q.runUntil(() => r.rematchSeries() || r.view().rematch.local, 8000)).toBe(true);
        }
        q.reach('match');
      }
    }
  });

  it('a wish for a rematch that is already announced again is not taken for the next one', () => {
    for (let at = 0; at <= 60; at += 5) {
      const p = seriesOver();
      p.guest.rematchSeries();
      p.run(200);
      p.host.rematchSeries();
      p.run(at);
      linkDown(p);
      p.link.restore();
      p.runUntil(() => {
        for (const r of p.rooms) r.rematchSeries();
        return p.stages().every((s) => s === 'match');
      }, 5000);
      p.run(500);
      expect(p.stages()).toEqual(['match', 'match']);
      for (const r of p.rooms) expect(r.view().rematch).toEqual({ local: false, peer: false });
    }
  });

  it('a power saver change is told in the next hello', () => {
    const p = inMatch();
    linkDown(p);
    p.host.setPowerSave(true);
    p.guest.setPowerSave(false);
    p.link.restore();
    together(p);
    expect(p.guest.view().peer).toEqual({ nickname: 'Ayşe', powerSave: true });
    expect(p.host.view().peer).toEqual({ nickname: 'Işıl 🎮', powerSave: false });
  });

  it('leave while reconnecting: ended at once, no further dial, no timers left after dispose', () => {
    for (const who of PHONES) {
      // At every point of the redial cycle, also in the middle of a new handshake.
      for (const [downMs, backMs] of [[0, 0], [30, 0], [500, 0], [1030, 0], [40_000, 0], [500, 560], [500, 600], [500, 640]] as const) {
        const { log, watch } = airLog();
        const p = inMatch(who === 0 ? { hostConnector: watch } : { guestConnector: watch });
        const r = p.rooms[who];
        p.link.cut();
        p.run(downMs);
        if (backMs > 0) {
          p.link.restore();
          p.run(backMs);
        }
        const opened = log.opened.length;
        r.leave();
        r.retryNow();
        expect(r.view()).toMatchObject({ stage: 'ended', end: { kind: 'left' } });
        expect(r.match()).toBeNull();
        p.run(10_000);
        expect(r.session()).toBeNull();
        expect(log.opened.length).toBe(opened);
        for (const x of p.rooms) x.dispose();
        p.stop();
        expect(p.sched.pending()).toBe(0);
      }
    }
  });

  it('dispose while reconnecting: no timers left, and nothing dials again', () => {
    for (const downMs of [30, 500]) {
      const p = inMatch();
      p.link.cut();
      p.run(downMs);
      for (const r of p.rooms) r.dispose();
      p.stop();
      expect(p.sched.pending()).toBe(0);
      for (const r of p.rooms) {
        r.tick(100_000);
        r.retryNow();
        r.tick(200_000);
        expect(r.session()).toBeNull();
      }
      expect(p.sched.pending()).toBe(0);
    }
  });
});

describe('Room: when to dial', () => {
  it('dials at once, then every REDIAL_MS, after 30 s every SLOW_REDIAL_MS, one at a time', () => {
    const { log, watch } = airLog();
    const p = inMatch({ guestConnector: watch });
    log.now = () => p.sched.now();
    p.run(REDIAL_MS); // a younger session would have to wait for its turn
    log.opened.length = 0;
    const from = p.sched.now();
    p.link.cut();
    p.run(60_000);
    const at = log.opened.map((t) => t - from);
    expect(at[0]).toBeLessThanOrEqual(TICK_MS + 1);
    const gaps = at.slice(1).map((t, i) => [at[i]!, t - at[i]!] as const);
    for (const [start, gap] of gaps) {
      const want = start + REDIAL_MS < 30_000 ? REDIAL_MS : SLOW_REDIAL_MS;
      expect(gap).toBeGreaterThanOrEqual(want);
      expect(gap).toBeLessThanOrEqual(want + 2 * TICK_MS);
    }
    expect(at.at(-1)).toBeGreaterThan(50_000);
    expect(log.overlaps()).toBe(0);

    // "Try again" does not wait for the next one.
    log.opened.length = 0;
    p.guest.retryNow();
    p.guest.retryNow();
    p.run(20);
    expect(log.opened).toHaveLength(1);
    p.guest.retryNow(); // that dial is still running, so this changes nothing
    p.run(900);
    expect(log.opened).toHaveLength(1);
    p.run(200);
    expect(log.opened).toHaveLength(2);
    p.run(200); // it has failed, and the next one is not due yet
    p.guest.retryNow();
    p.run(20);
    expect(log.opened).toHaveLength(3);
  });

  it('a dial that dies in its handshake is not repeated before REDIAL_MS', () => {
    const { log, watch } = airLog();
    const p = inMatch({ guestConnector: watch });
    log.now = () => p.sched.now();
    p.run(REDIAL_MS); // so that the first redial comes at once
    linkDown(p);
    p.link.restore();
    p.run(REDIAL_MS + 10);
    expect(p.guest.session()!.state()).toBe('handshaking');
    p.guest.retryNow(); // must not count as a wish for the dial after this one
    expect(p.runUntil(() => p.guest.session()?.state() === 'established', 3000)).toBe(true);
    const last = log.opened.at(-1)!;
    const n = log.opened.length;
    p.link.cut();
    p.run(2000);
    expect(log.opened[n]! - last).toBeGreaterThanOrEqual(REDIAL_MS);
  });

  it('a link that keeps dropping right after the hello is not dialled more than once per REDIAL_MS', () => {
    const { log, watch } = airLog();
    const p = inMatch({ guestConnector: watch });
    log.now = () => p.sched.now();
    const from = p.sched.now();
    let flaps = 0;
    while (p.sched.now() - from < 20_000) {
      const old = p.guest.match();
      p.link.cut();
      p.run(20);
      p.link.restore();
      flaps++;
      // Back in a new match: the hello was accepted, on a session that is still young.
      expect(p.runUntil(() => p.guest.match() !== old, 3000)).toBe(true);
    }
    expect(flaps).toBeGreaterThan(10);
    const gaps = log.opened.slice(1).map((t, i) => t - log.opened[i]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(REDIAL_MS);
    expect(log.opened.length).toBeLessThanOrEqual(22);
    expect(p.stages()).toEqual(['match', 'match']);
    together(p);
  });

  it('a dial that is still running is left alone', () => {
    const { log, watch } = airLog();
    const p = inMatch({ guestConnector: watch });
    log.now = () => p.sched.now();
    p.link.setOptions({ dropRate: 1 }); // connects, but nobody answers
    p.run(4500);
    const dialled = log.opened.length;
    const s = p.guest.session()!;
    expect(s.state()).toBe('handshaking');
    p.run(2000);
    p.guest.retryNow();
    p.run(100);
    expect(p.guest.session()).toBe(s);
    expect(log.opened).toHaveLength(dialled);
    p.run(6000); // handshake_timeout means try again
    expect(p.guest.view().stage).toBe('match');
    expect(log.opened.length).toBeGreaterThan(dialled);
    expect(log.overlaps()).toBe(0);
    p.link.setOptions({ dropRate: 0 });
    together(p, 15_000);
  });

  /** A connector whose connect() goes wrong while `broken` is on: Bluetooth switched off, for example. */
  const breakable = (how: 'refuses' | 'reports') => {
    const state = { broken: false, opened: [] as number[], now: () => 0 };
    const wrap = (c: PeerConnector): PeerConnector => ({
      dispose: () => c.dispose(),
      open: () => {
        state.opened.push(state.now());
        const t = c.open();
        if (!state.broken) return t;
        let tell: Parameters<Transport['onStateChange']>[0] = () => {};
        const broken: Transport = {
          connect: () => {
            if (how === 'refuses') return { ok: false, error: { kind: 'connect_failed' } };
            tell('disconnected', { kind: 'connect_failed' });
            return { ok: true, value: undefined };
          },
          disconnect: () => {},
          send: (b) => t.send(b),
          isWritable: () => false,
          state: () => 'disconnected',
          onReceive: () => () => {},
          onStateChange: (cb) => {
            tell = cb;
            return () => {};
          },
          onWritable: () => () => {},
        };
        return broken;
      },
    });
    return { state, wrap };
  };

  it.each(['refuses', 'reports'] as const)('a host whose listening %s to work waits REDIAL_MS before it tries again', (how) => {
    // While reconnecting.
    const { state, wrap } = breakable(how);
    const p = inMatch({ hostConnector: wrap });
    state.now = () => p.sched.now();
    state.opened.length = 0;
    state.broken = true;
    p.link.cut();
    p.run(10_500);
    expect(state.opened).toHaveLength(11);
    expect(p.host.view()).toMatchObject({ stage: 'match', link: 'reconnecting' });
    p.run(24_500);
    expect(p.host.view().link).toBe('gave_up');
    state.opened.length = 0;
    p.run(5000);
    expect(state.opened).toHaveLength(5); // not slower, or the friend finds nobody
    state.opened.length = 0;
    state.broken = false;
    p.link.restore();
    together(p);
    expect(state.opened).toHaveLength(1); // once it works, once is enough

    // Before anyone has called.
    const first = breakable(how);
    first.state.broken = true;
    const q = roomPair({ hostConnector: first.wrap });
    first.state.now = () => q.sched.now();
    q.run(5500);
    expect(first.state.opened).toHaveLength(6);
    expect(q.host.view().stage).toBe('connecting');
    first.state.broken = false;
    q.run(1100);
    const friend = q.join(3, CODE);
    expect(q.runUntil(() => friend.view().stage === 'lobby', 2000)).toBe(true);
  });
});

describe('Room: other phones during the wait', () => {
  /** The host waits for its friend, who is out of range. Others are not. */
  const waiting = (make: () => Pair = () => inMatch()) => {
    const p = make();
    linkDown(p);
    const from = p.sched.now() - 50;
    const friendGetsIn = () => {
      // Whoever called, the time since contact with the FRIEND went on.
      const gone = p.sched.now() - from;
      expect(p.host.view().link).toBe(gone < 2000 ? 'ok' : gone < 5000 ? 'hold_on' : gone < 30_000 ? 'reconnecting' : 'gave_up');
      expect(p.host.view().end).toBeNull();
      p.link.restore();
      together(p, 12_000);
      expect(p.host.view().peer!.nickname).toBe('Işıl 🎮');
      return p.stages();
    };
    return { p, friendGetsIn };
  };

  it('a third phone during the wait is refused as busy; the friend still gets back in', () => {
    const { p, friendGetsIn } = waiting();
    const third = p.join(3, CODE);
    p.run(2500);
    expect(third.view()).toMatchObject({ stage: 'ended', end: { kind: 'refused', reason: 'busy' } });
    expect(p.host.view().stage).toBe('match');
    expect(friendGetsIn()).toEqual(['match', 'match']);
  });

  it('a third phone with another code is told so', () => {
    const { p, friendGetsIn } = waiting();
    const third = p.join(3, 'AAAA');
    p.run(2500);
    expect(third.view().end).toEqual({ kind: 'refused', reason: 'wrong_code' });
    expect(friendGetsIn()).toEqual(['match', 'match']);
  });

  it.each<[string, Uint8Array | null]>([
    ['junk', Uint8Array.of(0x60, 1, 2)],
    ['a goodbye', lobby.bye().slice()],
    ['a goodbye to a match', new MessageCodec().bye(0).slice()],
    ['a message its role may never send', lobby.gamePick(0xe1, 1).slice()],
    ['a choice of game', lobby.gameChoice(0xe1).slice()],
    ['a refusal of the announced match', lobby.refuse(RefuseReason.GAME_MISMATCH).slice()],
    ['a rematch wish', lobby.seriesRematch(1).slice()],
    ['nothing', null],
  ])('%s from a stranger changes nothing', (_name, bytes) => {
    for (const make of [() => inMatch(), () => seriesOver(), () => decidedByHost(), () => { const q = inLobby(); q.announce(); return q; }]) {
      const { p, friendGetsIn } = waiting(make);
      const v = p.host.view();
      const s = p.bare(5, 'guest');
      expect(p.runUntil(() => s.state() === 'established', 2000)).toBe(true);
      if (bytes) s.sendReliable(bytes);
      p.run(200);
      expect(p.host.view()).toEqual({ ...v, link: p.host.view().link });
      p.run(HELLO_TIMEOUT_TICKS * TICK_MS + 200);
      expect(s.state()).toBe('failed'); // hung up on, at the latest for saying no hello
      const [h, g] = friendGetsIn();
      expect(h).toBe(g);
      expect(h).toBe(v.stage === 'series_over' ? 'series_over' : 'match');
    }
  });

  it('a caller with another protocol version changes nothing', () => {
    const { p, friendGetsIn } = waiting();
    const t = p.world.phone('Old app', '00:05').dial(HOST_ADDRESS).open();
    t.onStateChange((s) => {
      const b = new Uint8Array(MAX_FRAME);
      if (s === 'connected') t.send(b.subarray(0, encodeHello(b, 0, 0, PROTOCOL_VERSION + 1, RoleIntent.GUEST, 1)));
    });
    t.connect();
    p.run(1000);
    expect(t.state()).toBe('disconnected');
    expect(friendGetsIn()).toEqual(['match', 'match']);
  });

  it('retryNow on the host does not disturb a caller it is serving', () => {
    const { p, friendGetsIn } = waiting();
    const third = p.join(3, CODE);
    expect(p.runUntil(() => p.host.session()!.state() === 'established', 2000)).toBe(true);
    const s = p.host.session();
    p.host.retryNow();
    expect(p.host.session()).toBe(s);
    p.run(1000);
    expect(third.view().end).toEqual({ kind: 'refused', reason: 'busy' });
    friendGetsIn();
  });
});

describe('Room: what is never redialled', () => {
  /** The guest is on its own; something else answers at the host's address. */
  const alone = () => {
    const { log, watch } = airLog();
    const p = inMatch({ guestConnector: watch });
    p.host.dispose();
    const over = (end: unknown) => {
      expect(p.runUntil(() => p.guest.view().stage === 'ended', 5000)).toBe(true);
      expect(p.guest.view().end).toEqual(end);
      const opened = log.opened.length;
      p.run(10_000);
      expect(p.guest.session()).toBeNull();
      expect(log.opened.length).toBe(opened);
    };
    return { p, over };
  };
  const answer = (p: Pair, bytes: Uint8Array) => {
    const s = p.bare(1, 'host');
    s.onEstablished(() => s.sendReliable(bytes));
  };

  it('a friend who left, a desync and a version mismatch are never redialled', () => {
    const left = airLog();
    const p = inMatch({ guestConnector: left.watch });
    p.host.leave();
    p.reach('ended');
    p.run(10_000);
    expect(ends(p)).toEqual([{ kind: 'left' }, { kind: 'peer_left' }]);
    expect(left.log.opened).toHaveLength(1);

    const desync = airLog();
    const q = inLobby({ games: [nim()], guestGames: [nim({ twist: true })], guestConnector: desync.watch });
    q.startMatch();
    for (const r of q.rooms) {
      const m = r.match()!;
      if (m.kind === 'turns') m.ctl.submit({ take: 1 });
    }
    q.reach('lobby');
    q.run(5000);
    for (const n of notices(q)) expect(n).toMatchObject({ kind: 'match_failed', reason: { kind: 'desync' } });
    expect(desync.log.opened).toHaveLength(1);

    const { p: a, over } = alone();
    const host = a.hostPhone.listen().open();
    host.onStateChange((s) => {
      const b = new Uint8Array(MAX_FRAME);
      if (s === 'connected') host.send(b.subarray(0, encodeHello(b, 0, 0, PROTOCOL_VERSION + 1, RoleIntent.HOST, 1)));
    });
    host.connect();
    over({ kind: 'session', failure: { kind: 'version_mismatch', localVersion: PROTOCOL_VERSION, remoteVersion: PROTOCOL_VERSION + 1 } });
  });

  it.each<[string, Uint8Array, unknown]>([
    ['another code', lobby.hello('AAAA', 9, false, 'Stranger').slice(), { kind: 'wrong_host' }],
    ['busy', lobby.refuse(RefuseReason.BUSY).slice(), { kind: 'refused', reason: 'busy' }],
    ['wrong code', lobby.refuse(RefuseReason.WRONG_CODE).slice(), { kind: 'refused', reason: 'wrong_code' }],
    ['junk', Uint8Array.of(0x60), { kind: 'bad_message' }],
    ['a goodbye', lobby.bye().slice(), { kind: 'peer_left' }],
  ])("the host answers with %s: the guest's room ends", (_name, bytes, end) => {
    const { p, over } = alone();
    answer(p, bytes);
    over(end);
  });

  it('a hello that is never answered is tried again', () => {
    const { p } = alone();
    const s = p.bare(1, 'host');
    expect(p.runUntil(() => s.state() === 'established', 3000)).toBe(true);
    p.run(HELLO_TIMEOUT_TICKS * TICK_MS + 500);
    expect(s.state()).toBe('failed');
    expect(p.guest.view()).toMatchObject({ stage: 'match', link: 'reconnecting', end: null });
    p.run(2000);
    expect(p.guest.view().stage).toBe('match');
  });
});
