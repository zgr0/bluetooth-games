import { xorshift32 } from '../../framework/sim/xorshift32';
import type { ChessIntent, ChessView } from './chess';

/** Moves after which it has had enough. Random play seldom ends by itself. */
const LONG = 160;
/** With so many moves on the board, or one more, it offers a draw. */
const OFFERS_AT = 20;

/**
 * Not an opponent, only somebody at the other phone: it plays any legal move, offers
 * a draw once, takes every other one and gives up a long game. A function of the seed and of
 * what it has seen. Null if there is nothing for it to do.
 */
export function chessBot(seed: number): (v: ChessView) => ChessIntent | null {
  let r = xorshift32(seed);
  return (v) => {
    if (v.offer === 'theirs') {
      r = xorshift32(r);
      return { kind: (r >>> 13) & 1 ? 'draw' : 'decline' };
    }
    if (!v.isMyTurn) return null;
    if (v.sans.length >= LONG) return { kind: 'resign' };
    if (v.mayOffer && v.sans.length >> 1 === OFFERS_AT >> 1) return { kind: 'draw' };
    r = xorshift32(r);
    return { kind: 'move', move: v.legal[(r >>> 8) % v.legal.length]! };
  };
}
