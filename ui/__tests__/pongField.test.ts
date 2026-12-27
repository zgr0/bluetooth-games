import { describe, expect, it } from 'vitest';

import { fixed } from '../../framework/fixed';
import { pong, PONG } from '../../games/pong/pong';
import { fieldSize, fingerToField, readFrame, type PongFrame } from '../pong/field';

const frame = (): PongFrame => ({ ballX: 0, ballY: 0, mine: 0, theirs: 0 });

function state(o: { ball: [number, number]; host: number; guest: number }) {
  const s = pong.createState();
  pong.init(1, s);
  s[PONG.BALL_X] = fixed(o.ball[0]);
  s[PONG.BALL_Y] = fixed(o.ball[1]);
  s[PONG.PADDLE0] = fixed(o.host);
  s[PONG.PADDLE1] = fixed(o.guest);
  return s;
}

describe('pong on screen', () => {
  const now = state({ ball: [100, 800], host: 120, guest: 400 });
  const earlier = state({ ball: [90, 780], host: 110, guest: 380 });

  it('the host sees the field as it is, the guest turned by 180°; both have themselves at the bottom', () => {
    const h = frame();
    const g = frame();
    readFrame(now, earlier, 0, h);
    readFrame(now, earlier, 1, g);
    // The other player comes from the earlier state, everything else is the present.
    expect(h).toEqual({ ballX: 100, ballY: 800, mine: 120, theirs: 380 });
    expect(g).toEqual({ ballX: 412, ballY: 96, mine: 112, theirs: 402 });
  });

  it.each([0, 1] as const)('player %i: the paddle ends up under the finger', (me) => {
    const width = 300; // pixels
    for (const px of [60, 150, 222]) {
      const inputs = new Uint16Array(2);
      inputs[me] = pong.encodeInput({ x: fingerToField(px, width, me) });
      let s = state({ ball: [256, 448], host: 256, guest: 256 });
      for (let t = 0; t < 30; t++) {
        const next = pong.createState();
        pong.step(s, inputs, t, next);
        s = next;
      }
      const f = frame();
      readFrame(s, s, me, f);
      expect(Math.abs((f.mine * width) / 512 - px)).toBeLessThan(0.1);
    }
  });

  it('the field keeps its shape and fits, whichever side is short', () => {
    expect(fieldSize(300, 2000)).toEqual({ width: 300, height: 525 });
    expect(fieldSize(1000, 448)).toEqual({ width: 256, height: 448 });
    expect(fieldSize(0, 0)).toEqual({ width: 0, height: 0 });
  });
});
