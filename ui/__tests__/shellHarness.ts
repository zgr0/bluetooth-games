import { expect } from 'vitest';

import { createFakeWorld } from '../../transport/fake/FakeNearby';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { Nearby } from '../../transport/Nearby';
import { NO_FINGER } from '../pong/field';
import { ShellHost } from '../shell/shellHost';
import type { ShellCommand, ShellView, ShellWorld } from '../shell/shellTypes';

const FRAME_MS = 1000 / 60;

/** A ShellHost with everything it says written down. `run` lets real time pass for it, one displayed frame at a time. */
export function screens(world: ShellWorld) {
  const clock = { ms: 0 };
  const views: ShellView[] = [];
  const frames: number[] = [];
  const lines: string[] = [];
  const s = { finger: NO_FINGER, onView: (_: ShellView) => {} };
  const host = new ShellHost(world, {
    readFinger: () => s.finger,
    showFrame: (code) => frames.push(code),
    onView: (v) => {
      views.push(v);
      s.onView(v);
    },
    onLog: (l) => lines.push(l),
  });
  const view = () => views.at(-1)!;
  const send = (c: ShellCommand | string) => host.send((typeof c === 'string' ? { type: c } : c) as ShellCommand);
  const run = (ms: number, each: () => void = () => {}) => {
    for (const end = clock.ms + ms; clock.ms < end; ) {
      host.pace((clock.ms += Math.min(ms, FRAME_MS)));
      each();
    }
  };
  const until = (what: string, done: (v: ShellView) => boolean, maxMs = 20_000, each: () => void = () => {}) => {
    for (const end = clock.ms + maxMs; clock.ms < end && !done(view()); ) run(FRAME_MS, each);
    expect(done(view()), `${what}, but the view is ${JSON.stringify(view())}`).toBe(true);
  };
  return Object.assign(s, { host, views, frames, lines, view, send, run, until });
}

export const inLobby = (v: ShellView) => v.mode === 'room' && v.room?.stage === 'lobby';

/** Phones in one neighbourhood without a simulated friend: the tests play both sides. */
export function neighbourhood(o: { seed?: number; profile?: ProfileName } = {}) {
  const seed = o.seed ?? 1;
  const sched = new VirtualScheduler();
  const world = createFakeWorld({ scheduler: sched, seed, options: o.profile ?? 'good' });
  let stream = 10;
  const app = (nearby: Nearby, clientId: number, extra: Partial<ShellWorld> = {}) => {
    const rng = new Xorshift32(deriveSeed(seed, stream++));
    return screens({ nearby, timer: sched, entropy: () => rng.nextU32(), clientId, simulated: false, pace: () => {}, ...extra });
  };
  const run = (ms: number, each: () => void = () => {}) => {
    for (const end = sched.now() + ms; sched.now() < end; ) {
      sched.advanceBy(Math.min(10, end - sched.now()));
      each();
    }
  };
  const until = (what: string, done: () => boolean, maxMs = 20_000, each?: () => void) => {
    for (const end = sched.now() + maxMs; sched.now() < end && !done(); ) run(10, each);
    expect(done(), what).toBe(true);
  };
  return { sched, world, app, run, until, link: () => world.link('00:01', '00:02') };
}
