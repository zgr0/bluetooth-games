import { describe, expect, it } from 'vitest';

import { INITIAL_PHASE, transition, type LobbyEvent, type Phase } from '../match/lobbyFsm';

const established: LobbyEvent = { type: 'established' };
const started = (round: number): LobbyEvent => ({ type: 'round_started', round });
const finished: LobbyEvent = { type: 'round_finished', result: { kind: 'draw' } };
const rLocal: LobbyEvent = { type: 'rematch_local' };
const rPeer: LobbyEvent = { type: 'rematch_peer' };
const end: LobbyEvent = { type: 'end', reason: { kind: 'peer_left' } };
const ALL = [established, started(0), finished, rLocal, rPeer];

const run = (events: LobbyEvent[], from: Phase = INITIAL_PHASE) => events.reduce(transition, from);

describe('lobby FSM', () => {
  it('connecting → lobby → playing → round_over → rematch → playing', () => {
    expect(run([established])).toEqual({ kind: 'lobby' });
    expect(run([established, started(0)])).toEqual({ kind: 'playing', round: 0 });
    const over = run([established, started(0), finished]);
    expect(over).toEqual({ kind: 'round_over', round: 0, result: { kind: 'draw' }, localRematch: false, peerRematch: false });
    expect(run([rLocal, rPeer], over)).toMatchObject({ localRematch: true, peerRematch: true });
    expect(run([rLocal, rPeer, started(1)], over)).toEqual({ kind: 'playing', round: 1 });
  });

  it('events that make no sense in a phase return the same object', () => {
    const cases: [Phase, LobbyEvent[]][] = [
      [INITIAL_PHASE, [started(0), finished, rLocal, rPeer]],
      [run([established]), [established, finished, rLocal, rPeer]],
      [run([established, started(0)]), [established, started(1), rLocal, rPeer]],
      [run([established, started(0), finished]), [established, finished]],
      [run([established, started(0), finished, rLocal, rPeer]), [rLocal, rPeer]],
    ];
    for (const [phase, events] of cases) for (const e of events) expect(transition(phase, e), `${phase.kind} + ${e.type}`).toBe(phase);
  });

  it('end is reachable from every phase and nothing leaves ended', () => {
    const phases = [INITIAL_PHASE, run([established]), run([established, started(0)]), run([established, started(0), finished])];
    for (const p of phases) {
      const ended = transition(p, end);
      expect(ended).toEqual({ kind: 'ended', reason: { kind: 'peer_left' } });
      for (const e of [...ALL, { type: 'end', reason: { kind: 'left' } } as LobbyEvent]) expect(transition(ended, e)).toBe(ended);
    }
  });
});
