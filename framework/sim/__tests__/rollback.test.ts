import { describe, expect, it } from 'vitest';

import { DIR, holdBot, mergeLog, movers, recording, type Movers } from '../../__tests__/movers';
import { hashState } from '../hash';
import { replay, type InputEvent } from '../replay';
import { INPUT_WINDOW, RollbackEngine } from '../rollback';
import { xorshift32 } from '../xorshift32';

const SEED = 77;
const game = movers();
const scratch = new Uint8Array(game.maxStateBytes);
const hashAt = (e: RollbackEngine<Movers>, ticks: number) => hashState(game, e.stateAt(ticks), scratch);

/** Hash after `ticks` ticks of a plain replay: the reference no netcode touched. */
const truth = (log: InputEvent[], ticks: number) => replay(game, SEED, log, ticks);

/** One frame of play with no network: fill, then step. */
function tick<S>(e: RollbackEngine<S>, held = 0, delay = 0): boolean {
  e.reconcile();
  e.captureLocal(held, delay);
  return e.step();
}

describe('rollback engine', () => {
  it('simulates the local input on the tick it was given, before anything arrives', () => {
    const e = new RollbackEngine(game, 0, SEED, 8);
    expect(tick(e, DIR.RIGHT)).toBe(true);
    expect(e.present()).toBe(1);
    expect(hashAt(e, 1)).toBe(truth([{ tick: 0, player: 0, input: DIR.RIGHT }], 1));
    expect(e.confirmedTicks()).toBe(0);
  });

  it('predicts the remote input as the last one received, and does not roll back when that was right', () => {
    const e = new RollbackEngine(game, 0, SEED, 8);
    tick(e);
    expect(e.receiveRemote(0, DIR.UP)).toBe(true); // tick 0 was predicted 0: wrong
    tick(e);
    expect(e.stats.rollbacks).toBe(1);
    tick(e);
    e.receiveRemote(1, DIR.UP);
    e.receiveRemote(2, DIR.UP);
    tick(e);
    expect(e.stats.rollbacks).toBe(1);
    const up = [0, 1, 2, 3].map((t) => ({ tick: t, player: 1 as const, input: DIR.UP }));
    expect(hashAt(e, 4)).toBe(truth(up, 4));
    expect(e.confirmedTicks()).toBe(3);
  });

  it('rolls back once, to the earliest wrong tick, however many inputs were wrong', () => {
    const rec = recording(game);
    const e = new RollbackEngine(rec.module, 0, SEED, 8);
    for (let i = 0; i < 6; i++) tick(e);
    e.receiveRemote(0, 0);
    e.receiveRemote(1, 0);
    e.receiveRemote(2, DIR.LEFT);
    e.receiveRemote(3, DIR.DOWN);
    e.receiveRemote(4, DIR.RIGHT);
    const before = rec.steps();
    e.reconcile();
    expect(rec.steps() - before).toBe(4); // ticks 2, 3, 4, 5
    expect(e.stats).toMatchObject({ rollbacks: 1, lastRollback: 4, maxRollback: 4 });
    const log: InputEvent[] = [
      { tick: 2, player: 1, input: DIR.LEFT },
      { tick: 3, player: 1, input: DIR.DOWN },
      { tick: 4, player: 1, input: DIR.RIGHT },
    ];
    expect(hashAt(e, 5)).toBe(truth(log, 5));
    // Tick 5 is still a guess, now repeating the newest real input.
    expect(hashAt(e, 6)).toBe(truth([...log, { tick: 5, player: 1, input: DIR.RIGHT }], 6));
  });

  it('a tick is not confirmed while a correction for it is still pending', () => {
    const e = new RollbackEngine(game, 0, SEED, 8);
    for (let i = 0; i < 4; i++) tick(e);
    e.receiveRemote(0, 0);
    e.receiveRemote(1, DIR.UP);
    e.receiveRemote(2, DIR.UP);
    expect(e.confirmedTicks()).toBe(1);
    e.reconcile();
    expect(e.confirmedTicks()).toBe(3);
  });

  it('never simulates more than maxPrediction ticks past the last real input', () => {
    const e = new RollbackEngine(game, 0, SEED, 8);
    for (let i = 0; i < 20; i++) tick(e, DIR.RIGHT);
    expect(e.present()).toBe(8);
    expect(e.depth()).toBe(8);
    expect(e.stats.waits).toBe(12);
    e.receiveRemote(0, 0);
    expect(tick(e, DIR.RIGHT)).toBe(true);
    expect(tick(e, DIR.RIGHT)).toBe(false);
    expect(e.present()).toBe(9);
  });

  it('maxPrediction 0 is lockstep: no tick runs without the real remote input, so nothing rolls back', () => {
    const e = new RollbackEngine(game, 1, SEED, 0);
    expect(tick(e, DIR.UP, 3)).toBe(false);
    e.receiveRemote(0, DIR.LEFT);
    expect(tick(e, DIR.UP, 3)).toBe(true);
    expect(tick(e, DIR.UP, 3)).toBe(false);
    expect(e.stats.rollbacks).toBe(0);
    expect(e.confirmedTicks()).toBe(1);
  });

  it('input delay schedules a press that many ticks ahead', () => {
    const e = new RollbackEngine(game, 0, SEED, 8);
    tick(e, 0, 3);
    expect(e.newestLocal()).toBe(3);
    tick(e, DIR.RIGHT, 3);
    expect([0, 1, 2, 3, 4].map((t) => e.localInput(t))).toEqual([0, 0, 0, 0, DIR.RIGHT]);
  });

  it('raising and lowering the delay never changes an input already scheduled', () => {
    const e = new RollbackEngine(game, 0, SEED, 30);
    const seen: number[] = [];
    const check = () => {
      for (let t = 0; t <= e.newestLocal(); t++) {
        if (seen[t] === undefined) seen[t] = e.localInput(t);
        expect(e.localInput(t), `tick ${t}`).toBe(seen[t]);
      }
    };
    const plan = [0, 0, 3, 3, 3, 0, 0, 0, 0, 0, 2, 0, 3, 3, 0, 0];
    plan.forEach((delay, i) => {
      tick(e, 1 + (i % 15), delay);
      check();
      expect(e.newestLocal()).toBeGreaterThanOrEqual(e.present() - 1);
    });
    expect(seen).toHaveLength(e.newestLocal() + 1);
  });

  it('ignores duplicates, refuses a gap and refuses inputs absurdly far ahead', () => {
    const e = new RollbackEngine(game, 0, SEED, 8);
    expect(e.receiveRemote(1, 5)).toBe(false);
    expect(e.receiveRemote(0, 5)).toBe(true);
    expect(e.receiveRemote(0, 9)).toBe(true); // resent: first value stands
    expect(e.lastRemote()).toBe(0);
    tick(e);
    expect(hashAt(e, 1)).toBe(truth([{ tick: 0, player: 1, input: 5 }], 1));
    let t = 1;
    while (e.receiveRemote(t, 0)) t++;
    expect(t).toBeLessThanOrEqual(e.present() + INPUT_WINDOW);
    expect(t).toBeGreaterThan(24);
  });

  it('a mispredicted win is undone and never counts as confirmed', () => {
    // Search a seed where the remote player, predicted to keep moving, wins.
    const short = movers({ goal: 1 });
    let checked = 0;
    for (let seed = 1; seed < 4000 && checked < 5; seed++) {
      const e = new RollbackEngine(short, 0, seed, 30);
      for (let t = 0; t < 10; t++) {
        e.receiveRemote(t, DIR.LEFT);
        tick(e);
      }
      if (short.isTerminal(e.stateAt(10))) continue;
      while (e.present() < 38) tick(e);
      if (!short.isTerminal(e.stateAt(38))) continue;
      for (let t = 10; t < 38; t++) e.receiveRemote(t, DIR.RIGHT); // really turned round
      e.reconcile();
      const log = Array.from({ length: 38 }, (_, t) => ({ tick: t, player: 1 as const, input: t < 10 ? DIR.LEFT : DIR.RIGHT }));
      expect(hashState(short, e.stateAt(38), scratch)).toBe(replay(short, seed, log, 38));
      if (short.isTerminal(e.stateAt(38))) continue;
      checked++;
    }
    expect(checked).toBe(5);
  });

  it.each([
    [8, 'rollback'],
    [0, 'lockstep'],
  ])('fuzz, maxPrediction %i (%s): both engines and a plain replay agree on every confirmed tick', (maxPrediction) => {
    for (let seed = 1; seed <= 40; seed++) {
      const recs = [recording(game), recording(game)];
      const es = recs.map((r, i) => new RollbackEngine(r.module, i as 0 | 1, SEED, maxPrediction));
      const bots = [holdBot(seed), holdBot(seed + 1000)];
      let r = seed;
      for (let frame = 0; frame < 600; frame++) {
        for (const me of [0, 1] as const) {
          r = xorshift32(r);
          const mine = es[me]!;
          const theirs = es[1 - me]!;
          // A burst of whatever the peer has scheduled so far, or nothing.
          if (r % 3 === 0) {
            const upTo = theirs.newestLocal() - ((r >>> 4) % 6);
            for (let t = mine.lastRemote() + 1; t <= upTo; t++) expect(mine.receiveRemote(t, theirs.localInput(t))).toBe(true);
          }
          tick(mine, bots[me]!(), maxPrediction === 0 ? 3 : (r >>> 9) % 4);
        }
      }
      const n = Math.min(es[0]!.confirmedTicks(), es[1]!.confirmedTicks());
      expect(n).toBeGreaterThan(100);
      const expected: number[] = [];
      replay(game, SEED, mergeLog(recs[0]!.inputs, recs[1]!.inputs, n), n, (_, h) => expected.push(h));
      expect(recs[0]!.hashes.slice(0, n)).toEqual(expected);
      expect(recs[1]!.hashes.slice(0, n)).toEqual(expected);
      for (const e of es) {
        expect(e.stats.maxRollback).toBeLessThanOrEqual(maxPrediction);
        if (maxPrediction > 0) expect(e.stats.rollbacks).toBeGreaterThan(0);
        else expect(e.stats.rollbacks).toBe(0);
      }
    }
  });
});
