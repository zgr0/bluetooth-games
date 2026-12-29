import type { AnyGameModule } from '../framework/gameModule';
import { chess, chess10 } from './chess/chess';
import { darts } from './darts/darts';
import { findface } from './findface/findface';
import { memory4, memory6 } from './memory/memory';
import { pong } from './pong/pong';
import { seabattle } from './seabattle/seabattle';
import { tictactoe } from './tictactoe/tictactoe';

/**
 * Every playable game, sorted by id. The UI picks from here and hands the
 * module to the framework; the framework itself never imports games/.
 */
export const GAMES: readonly AnyGameModule[] = [tictactoe, pong, seabattle, memory4, memory6, darts, findface, chess, chess10];

export function gameById(id: number): AnyGameModule | undefined {
  return GAMES.find((g) => g.id === id);
}
