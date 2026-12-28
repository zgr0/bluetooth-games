import type { GameModule, PlayerIndex } from '../gameModule';

// A tiny game with a deadline, to test how the turn loop lets time pass. The
// player to move switches the lamp on. It goes off by itself `burnTicks` later;
// only then is it the other player's turn. After `rounds` lamps the round is a draw.

export type Lamp = { readonly offAt: number; readonly on: boolean; readonly toMove: PlayerIndex; readonly lit: number };
export type LampView = { readonly on: boolean; readonly isMyTurn: boolean; readonly lit: number };

export function lamp(o: { burnTicks: number; rounds?: number }): GameModule<Lamp, LampView, 'on'> {
  const rounds = o.rounds ?? 6;
  return {
    id: 0xe3,
    version: 1,
    name: 'lamp',
    maxStateBytes: 7,
    init: (seed) => ({ offAt: 0, on: false, toMove: (seed & 1) as PlayerIndex, lit: 0 }),
    step(s, inputs, tick) {
      if (s.lit === rounds) return s;
      let now = s;
      if (s.on) {
        if (tick < s.offAt) return s;
        now = { offAt: 0, on: false, toMove: (1 - s.toMove) as PlayerIndex, lit: s.lit };
      }
      if (inputs[now.toMove] !== 1) return now;
      return { offAt: tick + o.burnTicks, on: true, toMove: now.toMove, lit: now.lit + 1 };
    },
    isTerminal: (s) => s.lit === rounds,
    result: (s) => (s.lit === rounds ? { kind: 'draw' } : null),
    serialize(s, out) {
      out[0] = s.on ? 1 : 0;
      out[1] = s.toMove;
      out[2] = s.lit;
      new DataView(out.buffer, out.byteOffset).setUint32(3, s.offAt);
      return 7;
    },
    encodeInput: () => 1,
    render: { view: (s, viewer) => ({ on: s.on, isMyTurn: !s.on && s.lit < rounds && s.toMove === viewer, lit: s.lit }) },
  };
}
