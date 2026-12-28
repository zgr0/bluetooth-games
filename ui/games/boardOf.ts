import { DARTS_ID, type DartsView } from '../../games/darts/darts';
import { FINDFACE_ID, type FaceView } from '../../games/findface/findface';
import { MEMORY_4X4_ID, MEMORY_6X6_ID, type MemoryView } from '../../games/memory/memory';
import { PONG_ID } from '../../games/pong/pong';
import { SEABATTLE_ID, type SeaView } from '../../games/seabattle/seabattle';
import { TICTACTOE_ID, type TttView } from '../../games/tictactoe/tictactoe';
import type { ShellView } from '../shell/shellTypes';

/** What to draw a match with. `view` is null before the first round. */
export type Board =
  | { readonly kind: 'ttt'; readonly view: TttView | null }
  | { readonly kind: 'pong' }
  | { readonly kind: 'sea'; readonly view: SeaView | null }
  | { readonly kind: 'memory'; readonly view: MemoryView | null }
  | { readonly kind: 'darts'; readonly view: DartsView | null }
  | { readonly kind: 'face'; readonly view: FaceView | null };

/** The one place that knows which game's view is in `board`. Null for a game nobody has drawn a board for. */
export function boardOf(game: ShellView['game']): Board | null {
  if (game === null) return null;
  switch (game.gameId) {
    case TICTACTOE_ID:
      return { kind: 'ttt', view: game.board as TttView | null };
    case PONG_ID:
      return { kind: 'pong' };
    case SEABATTLE_ID:
      return { kind: 'sea', view: game.board as SeaView | null };
    case MEMORY_4X4_ID:
    case MEMORY_6X6_ID:
      return { kind: 'memory', view: game.board as MemoryView | null };
    case DARTS_ID:
      return { kind: 'darts', view: game.board as DartsView | null };
    case FINDFACE_ID:
      return { kind: 'face', view: game.board as FaceView | null };
    default:
      return null;
  }
}
