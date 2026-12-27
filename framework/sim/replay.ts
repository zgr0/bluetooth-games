import { PLAYER_COUNT, type GameModule, type PlayerIndex, type RealtimeGameModule } from '../gameModule';
import { hashState } from './hash';

/** Either kind of game replays. */
type Replayable<S> = GameModule<S, unknown, unknown> | RealtimeGameModule<S, unknown>;

/** One player's input at one tick. */
export type InputEvent = { readonly tick: number; readonly player: PlayerIndex; readonly input: number };

/**
 * A recorded match: input events sorted by (tick, player), at most one per
 * player per tick. Ticks with no event step with input 0 — a replay steps
 * EVERY tick, because a realtime game's state changes on idle ticks too.
 */
export type InputLog = readonly InputEvent[];

/** Sorted by (tick, player), one event per (tick, player), values in range. */
export function isValidLog(log: InputLog): boolean {
  for (let i = 0; i < log.length; i++) {
    const e = log[i]!;
    if (!Number.isInteger(e.tick) || e.tick < 0) return false;
    if (e.player !== 0 && e.player !== 1) return false;
    if (!Number.isInteger(e.input) || e.input < 0 || e.input > 0xffff) return false;
    if (i > 0) {
      const p = log[i - 1]!;
      if (e.tick < p.tick || (e.tick === p.tick && e.player <= p.player)) return false;
    }
  }
  return true;
}

/**
 * One independent simulation fed from an input log. Owns its inputs buffer
 * and hash scratch, so two instances share nothing but the (pure) module.
 */
export class ReplayInstance<S> {
  private state: S;
  /** Realtime games only: the state the next tick is written into. */
  private spare: S | null = null;
  private readonly inputs = new Uint16Array(PLAYER_COUNT);
  private readonly scratch: Uint8Array;
  private cursor = 0;
  private nextTick = 0;

  constructor(
    private readonly module: Replayable<S>,
    seed: number,
    private readonly log: InputLog
  ) {
    if (!isValidLog(log)) throw new RangeError('input log must be sorted by (tick, player) with one event per player per tick');
    this.scratch = new Uint8Array(module.maxStateBytes);
    if (module.realtime) {
      this.state = module.createState();
      this.spare = module.createState();
      module.init(seed, this.state);
    } else {
      this.state = module.init(seed);
    }
  }

  /** The tick the next `advance()` will simulate. */
  tick(): number {
    return this.nextTick;
  }

  /** For a realtime game, valid until the next `advance()`. */
  current(): Readonly<S> {
    return this.state;
  }

  hash(): number {
    return hashState(this.module, this.state, this.scratch);
  }

  /** Simulate one tick; returns the state hash after it. */
  advance(): number {
    const t = this.nextTick;
    this.inputs.fill(0);
    for (;;) {
      const e = this.log[this.cursor];
      if (!e || e.tick !== t) break;
      this.inputs[e.player] = e.input;
      this.cursor++;
    }
    if (this.module.realtime) {
      const next = this.spare!;
      this.module.step(this.state, this.inputs, t, next);
      this.spare = this.state;
      this.state = next;
    } else {
      this.state = this.module.step(this.state, this.inputs, t);
    }
    this.nextTick = t + 1;
    return this.hash();
  }
}

/** Replay `ticks` ticks; `onTick(tick, hash)` after each. Returns the final hash. */
export function replay<S>(
  module: Replayable<S>,
  seed: number,
  log: InputLog,
  ticks: number,
  onTick?: (tick: number, hash: number) => void
): number {
  const r = new ReplayInstance(module, seed, log);
  let h = r.hash();
  for (let t = 0; t < ticks; t++) {
    h = r.advance();
    onTick?.(t, h);
  }
  return h;
}

export type ReplayComparison = {
  /** First tick whose post-step hashes differ; -1 if the initial states differ; null if none. */
  readonly divergedAt: number | null;
  readonly hashA: number;
  readonly hashB: number;
  /** Ticks compared (stops at the first divergence). */
  readonly ticks: number;
};

/**
 * Run two independent instances of the same log, INTERLEAVED tick by tick
 * (A steps tick t, then B steps tick t). Run back to back, a module that
 * leaks state between calls (a module-level counter, a cached array) can
 * still produce matching hashes; interleaved, the leak shows up as a
 * divergence. `moduleB` defaults to `moduleA`.
 */
export function compareReplays<S>(
  moduleA: Replayable<S>,
  seed: number,
  log: InputLog,
  ticks: number,
  moduleB: Replayable<S> = moduleA
): ReplayComparison {
  const a = new ReplayInstance(moduleA, seed, log);
  const b = new ReplayInstance(moduleB, seed, log);
  let ha = a.hash();
  let hb = b.hash();
  if (ha !== hb) return { divergedAt: -1, hashA: ha, hashB: hb, ticks: 0 };
  for (let t = 0; t < ticks; t++) {
    ha = a.advance();
    hb = b.advance();
    if (ha !== hb) return { divergedAt: t, hashA: ha, hashB: hb, ticks: t + 1 };
  }
  return { divergedAt: null, hashA: ha, hashB: hb, ticks };
}
