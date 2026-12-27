import { describe, expect, it } from 'vitest';

import type { EndReason } from '../../framework/match/lobbyFsm';
import type { RoomEnd } from '../../framework/room/room';
import { GAMES } from '../../games/registry';
import type { SessionFailure } from '../../protocol/session';
import type { NearbyErrorKind } from '../../transport/Nearby';
import { pickLang, strings, type Lang } from '../i18n/strings';
import { describeEnd, describeFailure, describeJoinFailure, describeRoomEnd, type EndMessage } from '../lobbyMessages';

const LANGS: readonly Lang[] = ['en', 'tr'];
/** Stand in for every parameter, numbers too: all a text does with one is show it. */
const ARGS = ['Zeynep', 'Murat'] as const;

type Leaf = { readonly path: string; readonly text: string; readonly args: readonly string[] };

/** Every text of one language. */
function leaves(value: unknown, path = ''): Leaf[] {
  if (typeof value === 'string') return [{ path, text: value, args: [] }];
  if (typeof value === 'function') {
    const args = ARGS.slice(0, value.length);
    expect(args.length, `${path}: more parameters than ARGS`).toBe(value.length);
    return [{ path: `${path}()`, text: value(...args), args }];
  }
  return Object.entries(value as object).flatMap(([key, v]) => leaves(v, path === '' ? key : `${path}.${key}`));
}

// Records, so that a new kind does not compile until it is listed here.
const FAILURES: Record<Exclude<SessionFailure['kind'], 'version_mismatch'>, SessionFailure> = {
  role_conflict: { kind: 'role_conflict' },
  seed_mismatch: { kind: 'seed_mismatch' },
  not_a_peer: { kind: 'not_a_peer' },
  rejected: { kind: 'rejected', reason: 9 },
  handshake_timeout: { kind: 'handshake_timeout' },
  connect_failed: { kind: 'connect_failed' },
  link_lost: { kind: 'link_lost' },
  protocol_error: { kind: 'protocol_error' },
  peer_unresponsive: { kind: 'peer_unresponsive' },
  peer_timeout: { kind: 'peer_timeout' },
  write_stalled: { kind: 'write_stalled' },
};
const ALL_FAILURES: readonly SessionFailure[] = [
  ...Object.values(FAILURES),
  { kind: 'version_mismatch', localVersion: 2, remoteVersion: 1 },
  { kind: 'version_mismatch', localVersion: 1, remoteVersion: 2 },
];
const END_REASONS: Record<Exclude<EndReason['kind'], 'session'>, EndReason> = {
  left: { kind: 'left' },
  peer_left: { kind: 'peer_left' },
  game_mismatch: { kind: 'game_mismatch' },
  desync: { kind: 'desync', tick: 3 },
  bad_message: { kind: 'bad_message' },
  send_failed: { kind: 'send_failed' },
};
const ROOM_ENDS: Record<Exclude<RoomEnd['kind'], 'session' | 'refused'>, RoomEnd> = {
  left: { kind: 'left' },
  peer_left: { kind: 'peer_left' },
  wrong_host: { kind: 'wrong_host' },
  bad_message: { kind: 'bad_message' },
};
const ALL_ROOM_ENDS: readonly RoomEnd[] = [
  ...Object.values(ROOM_ENDS),
  { kind: 'refused', reason: 'wrong_code' },
  { kind: 'refused', reason: 'busy' },
  ...ALL_FAILURES.map((failure): RoomEnd => ({ kind: 'session', failure })),
];
const NEARBY_ERRORS: Record<NearbyErrorKind, true> = {
  bluetooth_off: true,
  permission_denied: true,
  unsupported: true,
  advertise_failed: true,
  scan_failed: true,
};
const JOIN_FAILURES = ['not_found', ...(Object.keys(NEARBY_ERRORS) as NearbyErrorKind[])] as const;

function expectMessage(m: EndMessage, about: unknown) {
  expect(m.title.trim(), JSON.stringify(about)).not.toBe('');
  expect(m.body.trim(), JSON.stringify(about)).not.toBe('');
}

describe('strings', () => {
  it('has the same keys in both languages', () => {
    const paths = (lang: Lang) => leaves(strings(lang)).map((l) => l.path).sort();
    expect(paths('tr')).toEqual(paths('en'));
  });

  describe.each(LANGS)('%s', (lang) => {
    const all = leaves(strings(lang));

    it('has no empty text', () => {
      for (const { path, text } of all) expect(text.trim(), path).not.toBe('');
    });

    it('puts every argument into the text', () => {
      const withArgs = all.filter((l) => l.args.length > 0);
      expect(withArgs.length).toBeGreaterThan(0);
      for (const { path, text, args } of withArgs) for (const a of args) expect(text, path).toContain(a);
    });

    it('never mentions location, which the app does not ask for', () => {
      for (const { path, text } of all) expect(text, path).not.toMatch(/location|konum/i);
    });

    it('names every game', () => {
      for (const g of GAMES) expect(strings(lang).gameNames[g.id], g.name).toBeTruthy();
    });

    it('explains every end of a match', () => {
      const session = ALL_FAILURES.map((failure): EndReason => ({ kind: 'session', failure }));
      for (const r of [...Object.values(END_REASONS), ...session]) expectMessage(describeEnd(r, strings(lang)), r);
      for (const f of ALL_FAILURES) expectMessage(describeFailure(f, strings(lang)), f);
    });

    it('explains every end of a room and every failure to join', () => {
      const s = strings(lang);
      for (const e of ALL_ROOM_ENDS) {
        expectMessage(describeRoomEnd(e, s), e);
        expect(describeJoinFailure(e, s)).toEqual(describeRoomEnd(e, s));
      }
      for (const r of JOIN_FAILURES) expectMessage(describeJoinFailure(r, s), r);
      // Each says what is wrong, so no two are alike.
      expect(new Set(JOIN_FAILURES.map((r) => describeJoinFailure(r, s).title)).size).toBe(JOIN_FAILURES.length);
    });
  });

  it('is translated: only the name of Pong is the same in both languages', () => {
    const tr = new Map(leaves(strings('tr')).map((l) => [l.path, l.text]));
    const same = leaves(strings('en')).filter((l) => tr.get(l.path) === l.text);
    expect(same.map((l) => l.text)).toEqual(['Pong']);
  });

  // The right suffix depends on the vowels of the name or number, which are not known here.
  it('never attaches a Turkish suffix to an argument', () => {
    for (const { path, text, args } of leaves(strings('tr'))) {
      for (const a of args) expect(text, path).not.toMatch(new RegExp(`${a}[\\p{L}'’]`, 'u'));
    }
  });

  it('keeps the agreed copy', () => {
    const en = strings('en');
    const tr = strings('tr');
    expect([en.holdOn, tr.holdOn]).toEqual(['Hold on…', 'Bir saniye…']);
    expect([en.holdOnBody, tr.holdOnBody]).toEqual(['The connection is slow.', 'Bağlantı yavaşladı.']);
    expect([en.reconnecting, tr.reconnecting]).toEqual(['Reconnecting', 'Yeniden bağlanılıyor']);
    expect(en.reconnectingBody).toBe('Your score is safe. This round will start again.');
    expect(tr.reconnectingBody).toBe('Skorun güvende. Bu el baştan başlayacak.');
    expect([en.gaveUp, tr.gaveUp]).toEqual(["Couldn't reconnect", 'Yeniden bağlanılamadı']);
    expect(en.gaveUpBody).toBe('Keep the phones close and Bluetooth on.');
    expect(tr.gaveUpBody).toBe('Telefonları yakın tut, Bluetooth açık olsun.');
    expect([en.tryAgain, tr.tryAgain]).toEqual(['Try again', 'Tekrar dene']);
    expect([en.leave, tr.leave]).toEqual(['Leave', 'Ayrıl']);
    expect(en.powerSaveMine).toBe('Battery saver is on. Games may lag on this phone.');
    expect(tr.powerSaveMine).toBe('Pil tasarrufu açık. Oyun bu telefonda takılabilir.');
    expect(en.powerSavePeer('Zeynep')).toBe("Battery saver is on on Zeynep's phone. Games may lag.");
    expect(tr.powerSavePeer('Zeynep')).toBe('Zeynep pil tasarrufu kullanıyor. Oyun takılabilir.');
    expect(en.hostOnly).toBe('This phone can host but not join. Ask your friend to join you.');
    expect(tr.hostOnly).toBe('Bu telefon oyun kurabilir ama katılamaz. Arkadaşın sana katılsın.');
  });
});

describe('pickLang', () => {
  it.each([
    [['tr-TR', 'en-US'], 'tr'],
    [['tr'], 'tr'],
    [['en-US', 'tr-TR'], 'en'],
    [['de-DE'], 'en'],
    [['trv-TW'], 'en'], // Taroko, not Turkish
    [[], 'en'],
  ] as const)('%j is %s', (tags, lang) => {
    expect(pickLang(tags)).toBe(lang);
  });
});
