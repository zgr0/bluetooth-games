import type { Result } from './result';
import type { Transport, Unsubscribe } from './Transport';

export type NearbyErrorKind = 'bluetooth_off' | 'permission_denied' | 'unsupported' | 'advertise_failed' | 'scan_failed';
export type NearbyError = { readonly kind: NearbyErrorKind };

/** The advert bytes are opaque down here; the layers above give them meaning. */
export type RawAd = { readonly advert: Uint8Array; readonly nickname: string };
export type ClassicDevice = { readonly name: string; readonly address: string };

/**
 * Makes links to ONE peer. Every open() is a fresh connection; the caller calls connect().
 *
 * Lifetime, which implementations must keep:
 * - open() silences and closes the transport it replaces.
 * - dispose() does the same and is final: a transport opened afterwards never
 *   waits, dials or connects, and its connect() reports `disconnected` with
 *   `connect_failed`. A late redial timer must not start the radio again after
 *   the player has left.
 * - A silenced transport delivers nothing more, not even the rest of an event
 *   it was in the middle of. It may still be told to disconnect().
 * - Every connect() of a transport that is not silenced reports how it ended:
 *   `connected` or `disconnected`. Nothing above has a timeout for it, so a dial
 *   that hangs would hang the search for a friend, or the way back to one, for
 *   good. Only a listener may wait without a limit.
 */
export interface PeerConnector {
  open(): Transport;
  dispose(): void;
}

/**
 * The only door to the radio. Deliberately dumb (bytes, names, addresses), so
 * that all matching logic lives above it and is testable without a phone.
 */
export interface Nearby {
  localName(): string | null;
  advertise(ad: RawAd): Result<void, NearbyError>;
  stopAdvertising(): void;
  scan(onAd: (ad: RawAd) => void, onError: (e: NearbyError) => void): Unsubscribe;
  /**
   * Classic discovery. onDone fires once, when the sweep ends or fails, and it
   * must fire unless the caller has stopped the run: nothing above has a timeout
   * for it, and a sweep without an end would never report "not found".
   */
  discover(onDevice: (d: ClassicDevice) => void, onDone: (e?: NearbyError) => void): Unsubscribe;
  /** Host side: connect() on the transport means "wait for a caller", without a time limit. */
  listen(): PeerConnector;
  dial(address: string): PeerConnector;
  /**
   * Shows Android's "make visible" dialog. Reports for how many ms the phone is
   * visible now; 0 if refused. It must report exactly once, also when the dialog
   * is dismissed or lost (0 then): nothing above has a timeout for it, and until
   * the answer the player is not offered to ask again.
   */
  makeVisible(onResult: (visibleMs: number) => void): void;
}
