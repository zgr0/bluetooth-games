import { err, OK_VOID, type Result } from '../transport/result';
import { LEN_PREFIX, MAX_FRAME, MAX_LEN, MIN_LEN } from './constants';

/**
 * A MAX_FRAME-byte buffer with one precreated view per possible frame
 * length. Encoders write at offset 0 and return a length; `view(n)` hands the
 * transport exactly those bytes without allocating a subarray every tick.
 */
export class FrameBuffer {
  readonly bytes = new Uint8Array(MAX_FRAME);
  private readonly views: Uint8Array[] = [];

  constructor() {
    for (let n = 0; n <= MAX_FRAME; n++) this.views.push(this.bytes.subarray(0, n));
  }

  view(length: number): Uint8Array {
    return this.views[length]!;
  }
}

export type FramingError = { readonly kind: 'bad_length' };
const E_FRAMING = err<FramingError>({ kind: 'bad_length' });

/** Room for one max frame plus a generous chunk tail. */
const READER_CAPACITY = 256;

/**
 * Reassembles frames from an RFCOMM byte stream. A stream has no message
 * boundaries: one frame may arrive in several reads, several frames in one.
 *
 * Each complete frame is handed to `onFrame(bytes, length)` at offset 0 of
 * the reader's own buffer; it is only valid during the callback (the buffer
 * is compacted right after).
 *
 * A length byte outside [MIN_LEN, MAX_LEN] means the stream is desynced and
 * there is no way to find the next frame boundary — the reader stays failed
 * and the caller must drop the connection.
 */
export class FrameReader {
  private readonly buf = new Uint8Array(READER_CAPACITY);
  private fill = 0;
  private failed = false;

  constructor(private readonly onFrame: (bytes: Uint8Array, length: number) => void) {}

  feed(chunk: Uint8Array): Result<void, FramingError> {
    if (this.failed) return E_FRAMING;
    let off = 0;
    while (off < chunk.length) {
      // Copy as much as fits; draining below always frees at least
      // READER_CAPACITY − MAX_FRAME bytes, so this loop makes progress.
      const n = Math.min(chunk.length - off, READER_CAPACITY - this.fill);
      // Byte loop instead of set(subarray()): no view allocation per read.
      for (let i = 0; i < n; i++) this.buf[this.fill + i] = chunk[off + i]!;
      this.fill += n;
      off += n;
      if (!this.drain()) {
        this.failed = true;
        return E_FRAMING;
      }
    }
    return OK_VOID;
  }

  /** Buffered bytes not yet forming a whole frame. */
  buffered(): number {
    return this.fill;
  }

  /** For reconnects. Never call from inside `onFrame`. */
  reset(): void {
    this.fill = 0;
    this.failed = false;
  }

  private drain(): boolean {
    while (this.fill >= LEN_PREFIX) {
      const len = this.buf[0]!;
      if (len < MIN_LEN || len > MAX_LEN) return false;
      const total = len + LEN_PREFIX;
      if (this.fill < total) return true;
      this.onFrame(this.buf, total);
      this.buf.copyWithin(0, total, this.fill);
      this.fill -= total;
    }
    return true;
  }
}
