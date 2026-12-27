import { describe, expect, it } from 'vitest';

import { matchPair } from '../../framework/__tests__/matchHarness';
import type { EndReason } from '../../framework/match/lobbyFsm';
import { tictactoe } from '../../games/tictactoe/tictactoe';
import { PROTOCOL_VERSION } from '../../protocol/constants';
import type { SessionFailure } from '../../protocol/session';
import { strings } from '../i18n/strings';
import { describeEnd as describeEndIn } from '../lobbyMessages';

const describeEnd = (reason: EndReason) => describeEndIn(reason, strings('en'));

// Pure TS only — this runner does not render React Native components.

describe('ui', () => {
  it('lobby shows a clear message when protocol versions mismatch', () => {
    // The guest runs a newer build than the host.
    const m = matchPair({ host: tictactoe, guestVersion: PROTOCOL_VERSION + 1 });
    m.run(2000);
    const hp = m.host.snapshot().phase;
    const gp = m.guest.snapshot().phase;
    expect(hp.kind).toBe('ended');
    expect(gp.kind).toBe('ended');
    if (hp.kind !== 'ended' || gp.kind !== 'ended') return;

    // Each side is told who has to update.
    expect(describeEnd(hp.reason)).toEqual({
      title: 'Update needed',
      body: 'Your friend has a newer version of the app. Update the app on this phone to play together.',
    });
    expect(describeEnd(gp.reason).title).toBe('Update needed');
    expect(describeEnd(gp.reason).body).toMatch(/Your friend's app is out of date/);
    // Never a half-connect: neither side got as far as a game.
    expect(m.host.snapshot().view).toBeNull();
    expect(m.guest.snapshot().view).toBeNull();
  });

  it('every end reason and session failure has a non-empty message', () => {
    const failures: SessionFailure[] = [
      { kind: 'version_mismatch', localVersion: 2, remoteVersion: 1 },
      { kind: 'role_conflict' },
      { kind: 'seed_mismatch' },
      { kind: 'not_a_peer' },
      { kind: 'rejected', reason: 9 },
      { kind: 'handshake_timeout' },
      { kind: 'connect_failed' },
      { kind: 'link_lost' },
      { kind: 'protocol_error' },
      { kind: 'peer_unresponsive' },
      { kind: 'peer_timeout' },
      { kind: 'write_stalled' },
    ];
    const reasons: EndReason[] = [
      { kind: 'left' },
      { kind: 'peer_left' },
      { kind: 'game_mismatch' },
      { kind: 'desync', tick: 3 },
      { kind: 'bad_message' },
      { kind: 'send_failed' },
      ...failures.map((failure): EndReason => ({ kind: 'session', failure })),
    ];
    for (const r of reasons) {
      const msg = describeEnd(r);
      expect(msg.title.length, JSON.stringify(r)).toBeGreaterThan(0);
      expect(msg.body.length, JSON.stringify(r)).toBeGreaterThan(0);
    }
    expect(describeEnd({ kind: 'peer_left' }).title).not.toBe(describeEnd({ kind: 'session', failure: { kind: 'link_lost' } }).title);
  });
});
