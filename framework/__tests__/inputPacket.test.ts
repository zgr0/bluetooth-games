import { describe, expect, it } from 'vitest';

import { FRAME_OVERHEAD, MAX_FRAME, MAX_GAME_DATA } from '../../protocol/constants';
import { INPUT_HEADER, InputPacketCodec, MAX_INPUTS, type InputPacket } from '../match/inputPacket';

// The layout pinned here is the wire contract in docs/wire-format.md →
// Realtime inputs. If it fails, the wire format changed: bump
// PROTOCOL_VERSION and update the doc in the same commit.

function fill(p: InputPacket, v: Partial<InputPacket>, inputs: number[] = []): void {
  Object.assign(p, { round: 0, wantsDelay: false, simTick: 0, advantage: 0, need: 0, first: 0, hasHash: false, hashTick: 0, hash: 0 }, v);
  p.count = inputs.length;
  p.inputs.set(inputs);
}

describe('realtime input packet', () => {
  it('pins the byte layout', () => {
    const c = new InputPacketCodec();
    fill(
      c.out,
      { round: 7, wantsDelay: true, simTick: 0x1234, advantage: -3, need: 0x2345, first: 0x3456, hasHash: true, hashTick: 0x4567, hash: 0xdeadbeef },
      [0xabcd, 0x0102]
    );
    expect(Array.from(c.encode())).toEqual([
      7, 0b11, 0x12, 0x34, 0xfd, 0x23, 0x45, 0x34, 0x56, 2, 0x45, 0x67, 0xde, 0xad, 0xbe, 0xef, 0xab, 0xcd, 0x01, 0x02,
    ]);
    fill(c.out, { hasHash: true });
    expect(c.encode()[1]).toBe(0b10);
    fill(c.out, { wantsDelay: true });
    expect(c.encode()[1]).toBe(0b01);
  });

  it('a full packet fits a GAME payload and stays under 100 bytes on the wire', () => {
    expect(INPUT_HEADER + 2 * MAX_INPUTS).toBeLessThanOrEqual(MAX_GAME_DATA);
    expect(FRAME_OVERHEAD + INPUT_HEADER + 2 * MAX_INPUTS).toBeLessThanOrEqual(MAX_FRAME);
  });

  it('round-trips every field at any offset, for every input count', () => {
    const a = new InputPacketCodec();
    const b = new InputPacketCodec();
    for (let count = 0; count <= MAX_INPUTS; count++) {
      const inputs = Array.from({ length: count }, (_, i) => (i * 7919 + count) & 0xffff);
      const v = { round: 255, wantsDelay: count % 2 === 0, simTick: 65535, advantage: count - 20, need: 1, first: 65530, hasHash: count % 3 === 0, hashTick: 30, hash: 0x80000001 };
      fill(a.out, v, inputs);
      const wire = a.encode();
      const buf = new Uint8Array(wire.length + 6).fill(0xee);
      buf.set(wire, 4);
      expect(b.decode(buf, 4, wire.length)).toBe(true);
      expect(b.in).toMatchObject({ ...v, count });
      expect(Array.from(b.in.inputs.subarray(0, count))).toEqual(inputs);
    }
  });

  it('clamps an advantage too large for its byte', () => {
    const c = new InputPacketCodec();
    for (const [v, want] of [[5000, 127], [-5000, -128]] as const) {
      fill(c.out, { advantage: v });
      const wire = c.encode();
      c.decode(wire, 0, wire.length);
      expect(c.in.advantage).toBe(want);
    }
  });

  it('rejects wrong lengths, too many inputs and unknown flags; never throws', () => {
    const c = new InputPacketCodec();
    fill(c.out, {}, [1, 2]);
    const good = Array.from(c.encode());
    const ok = (b: number[]) => c.decode(Uint8Array.from(b), 0, b.length);
    expect(ok(good)).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok(good.slice(0, -1))).toBe(false);
    expect(ok([...good, 0])).toBe(false);
    expect(ok(good.slice(0, INPUT_HEADER))).toBe(false); // says 2 inputs, has none
    expect(ok(good.map((v, i) => (i === 1 ? 4 : v)))).toBe(false);
    const many = new Array(INPUT_HEADER + 2 * (MAX_INPUTS + 1)).fill(0);
    many[9] = MAX_INPUTS + 1;
    expect(ok(many)).toBe(false);
    for (let i = 0; i < 2000; i++) {
      const b = Uint8Array.from({ length: i % 94 }, (_, k) => (i * 31 + k * 17) & 0xff);
      expect(() => c.decode(b, 0, b.length)).not.toThrow();
    }
  });
});
