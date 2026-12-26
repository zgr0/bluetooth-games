import type { EndReason } from '../framework/match/lobbyFsm';
import type { SessionFailure } from '../protocol/session';

export type EndMessage = { readonly title: string; readonly body: string };

/**
 * What to tell the player when a connection or match ends. Every reason maps
 * to a message (exhaustive switches): an unexplained "Disconnected" is what
 * makes people think the app is broken.
 */
export function describeEnd(reason: EndReason): EndMessage {
  switch (reason.kind) {
    case 'left':
      return { title: 'You left the game', body: 'The connection was closed.' };
    case 'peer_left':
      return { title: 'Your friend left', body: 'They ended the game.' };
    case 'game_mismatch':
      return {
        title: 'Different game versions',
        body: 'You and your friend have different versions of this game. Update the app on both phones and try again.',
      };
    case 'desync':
      return {
        title: 'Game out of sync',
        body: 'The two phones disagreed about the game, so it was stopped. Start a new game to keep playing.',
      };
    case 'bad_message':
      return {
        title: 'Connection problem',
        body: "Your friend's phone sent something this app does not understand. Make sure you both have the latest version.",
      };
    case 'send_failed':
      return { title: 'Connection problem', body: 'The connection fell too far behind. Reconnect to keep playing.' };
    case 'session':
      return describeFailure(reason.failure);
  }
}

export function describeFailure(f: SessionFailure): EndMessage {
  switch (f.kind) {
    case 'version_mismatch':
      return f.remoteVersion > f.localVersion
        ? {
            title: 'Update needed',
            body: 'Your friend has a newer version of the app. Update the app on this phone to play together.',
          }
        : {
            title: 'Update needed',
            body: "Your friend's app is out of date. Ask them to update it, then connect again.",
          };
    case 'role_conflict':
      return { title: "Couldn't connect", body: 'Both phones tried to host. One of you should join instead.' };
    case 'seed_mismatch':
    case 'not_a_peer':
    case 'rejected':
    case 'protocol_error':
      return { title: "Couldn't connect", body: 'The other device is not running a compatible version of this game.' };
    case 'handshake_timeout':
    case 'connect_failed':
      return { title: "Couldn't connect", body: "Your friend's phone didn't answer. Keep the phones close and try again." };
    case 'link_lost':
    case 'peer_timeout':
    case 'peer_unresponsive':
    case 'write_stalled':
      return { title: 'Connection lost', body: 'The Bluetooth connection dropped. Keep the phones close and reconnect.' };
  }
}
