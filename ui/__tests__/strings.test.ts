import { describe, expect, it } from 'vitest';

import type { EndReason } from '../../framework/match/lobbyFsm';
import type { RoomEnd } from '../../framework/room/room';
import { GAMES } from '../../games/registry';
import type { SessionFailure } from '../../protocol/session';
import type { NearbyErrorKind } from '../../transport/Nearby';
import { pickLang, strings, type Lang, type Strings } from '../i18n/strings';
import { describeEnd, describeFailure, describeJoinFailure, describeRoomEnd } from '../lobbyMessages';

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

type EndKey = keyof Strings['ends'];
type ProblemKey = keyof Strings['problems'];

// Records, so that a new kind does not compile until it is listed here with its text.
const MATCH_FAILURES: Record<Exclude<SessionFailure['kind'], 'version_mismatch'>, EndKey> = {
  role_conflict: 'bothHost',
  seed_mismatch: 'incompatible',
  not_a_peer: 'incompatible',
  rejected: 'incompatible',
  protocol_error: 'incompatible',
  handshake_timeout: 'noAnswer',
  connect_failed: 'noAnswer',
  link_lost: 'linkLost',
  peer_timeout: 'linkLost',
  peer_unresponsive: 'linkLost',
  write_stalled: 'linkLost',
};
/** These end a room only while the guest is still connecting, so nothing was there to lose. */
const ROOM_FAILURES: typeof MATCH_FAILURES = {
  ...MATCH_FAILURES,
  link_lost: 'noAnswer',
  peer_timeout: 'noAnswer',
  peer_unresponsive: 'noAnswer',
  write_stalled: 'noAnswer',
};
const MATCH_ENDS: Record<Exclude<EndReason['kind'], 'session'>, EndKey> = {
  left: 'left',
  peer_left: 'peerLeft',
  game_mismatch: 'gameMismatch',
  desync: 'desync',
  bad_message: 'badMessage',
  send_failed: 'sendFailed',
};
const ROOM_ENDS: Record<Exclude<RoomEnd['kind'], 'session' | 'refused'>, EndKey> = {
  left: 'roomLeft',
  peer_left: 'roomPeerLeft',
  wrong_host: 'wrongHost',
  bad_message: 'badMessage',
};
const REFUSALS: Record<Extract<RoomEnd, { kind: 'refused' }>['reason'], EndKey> = {
  wrong_code: 'wrongHost',
  busy: 'hostBusy',
};
const JOIN_PROBLEMS: Record<'not_found' | NearbyErrorKind, ProblemKey> = {
  not_found: 'notFound',
  bluetooth_off: 'bluetoothOff',
  permission_denied: 'permissionDenied',
  unsupported: 'unsupported',
  advertise_failed: 'advertiseFailed',
  scan_failed: 'scanFailed',
};

/** The entries of a record, with their kinds still typed. */
function pairs<K extends string, V>(r: Record<K, V>): [K, V][] {
  return Object.entries(r) as [K, V][];
}

function failures(texts: typeof MATCH_FAILURES): [SessionFailure, EndKey][] {
  return [
    ...pairs(texts).map(([kind, key]): [SessionFailure, EndKey] => [{ kind, reason: 9 } as SessionFailure, key]),
    [{ kind: 'version_mismatch', localVersion: 1, remoteVersion: 2 }, 'updateMine'],
    [{ kind: 'version_mismatch', localVersion: 2, remoteVersion: 1 }, 'updateTheirs'],
  ];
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

    it('gives every end of a match its own text', () => {
      const s = strings(lang);
      for (const [kind, key] of pairs(MATCH_ENDS)) expect(describeEnd({ kind, tick: 3 } as EndReason, s), kind).toBe(s.ends[key]);
      for (const [failure, key] of failures(MATCH_FAILURES)) {
        expect(describeFailure(failure, s), failure.kind).toBe(s.ends[key]);
        expect(describeEnd({ kind: 'session', failure }, s), failure.kind).toBe(s.ends[key]);
      }
    });

    it('gives every end of a room and every failure to join its own text', () => {
      const s = strings(lang);
      const ends: [RoomEnd, EndKey][] = [
        ...pairs(ROOM_ENDS).map(([kind, key]): [RoomEnd, EndKey] => [{ kind }, key]),
        ...pairs(REFUSALS).map(([reason, key]): [RoomEnd, EndKey] => [{ kind: 'refused', reason }, key]),
        ...failures(ROOM_FAILURES).map(([failure, key]): [RoomEnd, EndKey] => [{ kind: 'session', failure }, key]),
      ];
      for (const [end, key] of ends) {
        expect(describeRoomEnd(end, s), JSON.stringify(end)).toBe(s.ends[key]);
        expect(describeJoinFailure(end, s), JSON.stringify(end)).toBe(s.ends[key]);
      }
      for (const [reason, key] of pairs(JOIN_PROBLEMS)) expect(describeJoinFailure(reason, s), reason).toBe(s.problems[key]);
    });
  });

  // The tests above check the keys. This one checks that the right words are behind them.
  it.each([
    ['notFound', /find your friend/, /Arkadaşın bulunamadı/],
    ['bluetoothOff', /Bluetooth is off/, /Bluetooth kapalı/],
    ['permissionDenied', /Permission/, /İzin/],
    ['unsupported', /This phone can't/, /desteklemiyor/],
    ['advertiseFailed', /host/, /kurulamadı/],
    ['scanFailed', /search/, /Arama/],
  ] as const)('problems.%s is about that problem', (key, en, tr) => {
    expect(strings('en').problems[key].title).toMatch(en);
    expect(strings('tr').problems[key].title).toMatch(tr);
  });
  it.each([
    ['wrongHost', /different game/, /başka bir oyun/],
    ['hostBusy', /full/, /dolu/],
    ['linkLost', /lost/, /koptu/],
    ['desync', /out of sync/, /senkronu/],
    ['roomPeerLeft', /friend left/, /Arkadaşın ayrıldı/],
    ['roomLeft', /You left/, /ayrıldın/],
  ] as const)('ends.%s is about that end', (key, en, tr) => {
    expect(strings('en').ends[key].title).toMatch(en);
    expect(strings('tr').ends[key].title).toMatch(tr);
  });

  // The friend also goes to the lobby after a finished match, by turning a rematch down.
  it('does not say that a friend who is back in the lobby left the match', () => {
    expect(strings('en').notices.peer_left_match).toBe("Your friend went back to choosing a game, so you're both here.");
    expect(strings('tr').notices.peer_left_match).toBe('Arkadaşın oyun seçimine döndü. İkiniz de buradasınız.');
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
