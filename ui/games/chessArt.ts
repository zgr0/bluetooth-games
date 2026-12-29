import { BISHOP, KING, KNIGHT, PAWN, QUEEN, ROOK } from '../../games/chess/board';

/**
 * The pieces, as SVG paths on a square of 100 × 100. Not the characters ♔ to ♟:
 * many phones draw the pawn as an emoji, and no two fonts have the same sizes.
 */
export type PieceArt = {
  readonly body: string;
  /** Lines in the colour of the outline: an eye, a cut, a collar. */
  readonly detail: string;
};

const FOOT = 'M24 88H76V83Q76 75 68 75H32Q24 75 24 83Z';
const ball = (x: number, y: number, r: number) => `M${x - r} ${y}A${r} ${r} 0 1 1 ${x + r} ${y}A${r} ${r} 0 1 1 ${x - r} ${y}Z`;

export const PIECE_ART: Readonly<Record<number, PieceArt>> = {
  [PAWN]: { body: `M42 46H58Q57 62 66 75H34Q43 62 42 46Z${ball(50, 34, 14)}${FOOT}`, detail: 'M36 75H64' },
  [KNIGHT]: {
    body: `M33 75C32 60 48 56 47 43C41 50 35 48 30 54C24 58 17 53 20 45C24 37 28 34 30 27C32 20 37 18 40 9L49 17C68 19 77 42 71 75Z${FOOT}`,
    detail: 'M37 29L41 28M25 48L28 46M58 28C65 38 66 52 64 66',
  },
  [BISHOP]: { body: `M42 58Q42 68 34 75H66Q58 68 58 58Z${ball(50, 13, 6)}M50 18C69 32 70 48 59 60H41C30 48 31 32 50 18Z${FOOT}`, detail: 'M50 30V46M42 38H58M40 60H60' },
  [ROOK]: { body: `M27 16H38V25H45V16H55V25H62V16H73V34L64 42V65L70 75H30L36 65V42L27 34Z${FOOT}`, detail: 'M35 41H65M35 65H65' },
  [QUEEN]: {
    body: `M20 30L36 50L37 22L50 47L63 22L64 50L80 30L70 66Q68 70 68 75H32Q32 70 30 66Z${ball(18, 26, 5)}${ball(37, 18, 5)}${ball(63, 18, 5)}${ball(82, 26, 5)}${FOOT}`,
    detail: 'M31 65Q50 59 69 65',
  },
  [KING]: {
    body: `M46 6H54V13H61V21H54V30H46V21H39V13H46ZM50 28C58 28 60 34 59 40C70 31 86 38 81 52C78 62 69 64 68 75H32C31 64 22 62 19 52C14 38 30 31 41 40C40 34 42 28 50 28Z${FOOT}`,
    detail: 'M32 66Q50 60 68 66M50 40V60',
  },
};
