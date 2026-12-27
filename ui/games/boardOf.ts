import { PONG_ID } from '../../games/pong/pong';
import { TICTACTOE_ID, type TttView } from '../../games/tictactoe/tictactoe';
import type { ShellView } from '../shell/shellTypes';

/** What to draw a match with. `view` is null before the first round. */
export type Board = { readonly kind: 'ttt'; readonly view: TttView | null } | { readonly kind: 'pong' };

/** The one place that knows which game's view is in `board`. Null for a game nobody has drawn a board for. */
export function boardOf(game: ShellView['game']): Board | null {
  if (game === null) return null;
  switch (game.gameId) {
    case TICTACTOE_ID:
      return { kind: 'ttt', view: game.board as TttView | null };
    case PONG_ID:
      return { kind: 'pong' };
    default:
      return null;
  }
}
