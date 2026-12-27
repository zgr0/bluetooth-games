import type { EndReason } from '../framework/match/lobbyFsm';
import type { RoomEnd } from '../framework/room/room';
import type { SessionFailure } from '../protocol/session';
import type { NearbyErrorKind } from '../transport/Nearby';
import type { Strings } from './i18n/strings';

export type EndMessage = { readonly title: string; readonly body: string };

/**
 * What to tell the player when a connection or match ends. Every reason maps
 * to a message (exhaustive switches): an unexplained "Disconnected" is what
 * makes people think the app is broken.
 */
export function describeEnd(reason: EndReason, s: Strings): EndMessage {
  switch (reason.kind) {
    case 'left':
      return s.ends.left;
    case 'peer_left':
      return s.ends.peerLeft;
    case 'game_mismatch':
      return s.ends.gameMismatch;
    case 'desync':
      return s.ends.desync;
    case 'bad_message':
      return s.ends.badMessage;
    case 'send_failed':
      return s.ends.sendFailed;
    case 'session':
      return describeFailure(reason.failure, s);
  }
}

export function describeFailure(f: SessionFailure, s: Strings): EndMessage {
  switch (f.kind) {
    case 'version_mismatch':
      return f.remoteVersion > f.localVersion ? s.ends.updateMine : s.ends.updateTheirs;
    case 'role_conflict':
      return s.ends.bothHost;
    case 'seed_mismatch':
    case 'not_a_peer':
    case 'rejected':
    case 'protocol_error':
      return s.ends.incompatible;
    case 'handshake_timeout':
    case 'connect_failed':
      return s.ends.noAnswer;
    case 'link_lost':
    case 'peer_timeout':
    case 'peer_unresponsive':
    case 'write_stalled':
      return s.ends.linkLost;
  }
}

/** The whole room is gone, not just one match, so these say how to get together again. */
export function describeRoomEnd(e: RoomEnd, s: Strings): EndMessage {
  switch (e.kind) {
    case 'left':
      return s.ends.roomLeft;
    case 'peer_left':
      return s.ends.roomPeerLeft;
    case 'wrong_host':
      return s.ends.wrongHost;
    case 'bad_message':
      return s.ends.badMessage;
    case 'refused':
      return describeRefusal(e.reason, s);
    case 'session':
      return describeRoomFailure(e.failure, s);
  }
}

/**
 * A room outlives a lost link, except while the guest is still connecting.
 * There a lost link means that the friend was not reached: "Connection lost,
 * reconnect" would be about a connection the player never had.
 */
function describeRoomFailure(f: SessionFailure, s: Strings): EndMessage {
  switch (f.kind) {
    case 'link_lost':
    case 'peer_timeout':
    case 'peer_unresponsive':
    case 'write_stalled':
      return s.ends.noAnswer;
    case 'version_mismatch':
    case 'role_conflict':
    case 'seed_mismatch':
    case 'not_a_peer':
    case 'rejected':
    case 'protocol_error':
    case 'handshake_timeout':
    case 'connect_failed':
      return describeFailure(f, s);
  }
}

function describeRefusal(reason: Extract<RoomEnd, { kind: 'refused' }>['reason'], s: Strings): EndMessage {
  switch (reason) {
    case 'wrong_code':
      return s.ends.wrongHost;
    case 'busy':
      return s.ends.hostBusy;
  }
}

/** The radio errors also happen while hosting, so their texts fit both. */
export function describeJoinFailure(reason: 'not_found' | NearbyErrorKind | RoomEnd, s: Strings): EndMessage {
  if (typeof reason !== 'string') return describeRoomEnd(reason, s);
  switch (reason) {
    case 'not_found':
      return s.problems.notFound;
    case 'bluetooth_off':
      return s.problems.bluetoothOff;
    case 'permission_denied':
      return s.problems.permissionDenied;
    case 'unsupported':
      return s.problems.unsupported;
    case 'advertise_failed':
      return s.problems.advertiseFailed;
    case 'scan_failed':
      return s.problems.scanFailed;
  }
}
