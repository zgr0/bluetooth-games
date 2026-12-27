# App shell: join, lobby, series, disconnects

Status: approved 2026-12-27.

## Intent

Get two people from install to a rematch without a dead end. The shell runs
against `FakeTransport` until the native Bluetooth module exists.

**Goals:** host/join, lobby, best-of-N, reconnecting, haptics and sounds,
Turkish and English, a power-saver warning, permission screens that come before
the system dialogs.

**Not in scope:** iOS, accounts, more than two players, new games, and applying
native code. `native/` and `AndroidManifest.xml` are protected: the Kotlin and
manifest changes are proposed as a diff and applied by hand.

**It has failed if** a player ever sees a frozen game with no explanation, or
loses a series because the link dropped for a few seconds.

## Constraints found

- An app cannot read its own Bluetooth address, so the QR code cannot carry it.
- A BLE advertisement normally carries a temporary address, and only system apps
  can change that. It is reported not to work for opening a classic socket. Not
  verified on our hardware.
- A session fails for good after 3 s of silence (`PEER_TIMEOUT_MS`) or 2 s of a
  stuck write (`WRITE_STALL_MS`). These timings do not change.
- On Android 11 and older, scanning needs the location permission, which we do
  not request. Those phones can host but not join, and the app says so.

## Approaches

How the joining phone gets an address it can open RFCOMM to:

| Approach | Trade-off |
|---|---|
| **Host goes visible (picked)** | Classic discovery supplies the address. RFCOMM stays. One extra system dialog on the host. |
| Android's companion picker | No location permission on Android 8+, so older phones might join. Needs Location switched on, looks like a system screen, and probably still needs a visible host. |
| Test the radio first | Safest, but the shell waits for hardware work. |

## Joining

1. Host taps Host, accepts "make visible" (up to 300 s per request), and sees a
   4-character code and a QR code.
2. BLE service data and the QR code both carry the join code and a hash of the
   host's Bluetooth name.
3. The guest picks a host from the list or scans the QR code.
4. Classic discovery finds the device whose name has that hash and supplies the
   address. The guest opens RFCOMM to it.
5. Two phones can share a name. The guest tries each match, and the lobby
   greeting carries the join code, so a wrong host is refused.

## Permissions

One plain screen before each system dialog: Bluetooth, visibility, camera. A
permanent denial links to Settings. The camera is asked for only when the player
chooses to scan a QR code.

## Lobby and series

- Nickname (saved), connection state, power-saver state of both phones.
- Only the host picks the game and best of 1, 3 or 5. The guest sees the choice.
- Draws do not count towards the series. A finished series offers a rematch with
  the same settings, or going back to the lobby.
- Leaving a match returns to the lobby. Leaving the lobby hangs up.

## Disconnects

| Time since last contact | Player sees |
|---|---|
| 2 s | "Hold on…" over the frozen game |
| 3–5 s | Redial has started; still "Hold on…" |
| 5 s | "Reconnecting", score kept, Leave button |
| 30 s | "Couldn't reconnect": Try again / Leave |

- A dropped socket starts redialling at once instead of waiting for 3 s.
- The guest redials the address it already has; the host listens.
- Each reconnect is a new session. The interrupted round restarts. If the phones
  disagree about the series score, the host's is used.
- A friend who left on purpose, a version mismatch and a desync are not
  reconnected. They show their own message.

## Other parts

- **Power saver:** a warning in the lobby on both phones, naming whose phone it
  is. It never blocks play.
- **Languages:** follows the phone, with a manual switch. Every string exists in
  both languages, checked by a test.
- **Haptics and sounds:** connect, your turn, point, win, lose, link trouble.
  Both can be switched off.
- **Demo:** the current demo screen stays, behind a debug entry.

## Approved changes to protected decisions

- **Wire format v4:** new binary lobby messages for nickname, game choice, series
  and resume. `PROTOCOL_VERSION` and `docs/wire-format.md` change together.
- **Match lifecycle:** a match can return to the lobby instead of hanging up.
  `GameModule` does not change. Tick and send timing do not change.
- **New packages:** `zustand`, `react-native-mmkv`, `expo-camera`,
  `qrcode-generator`, `expo-haptics`, `expo-audio`, `expo-localization`,
  `expo-battery`.

## Open risks

- Discovery, the name match and redialling need two real phones. No test here
  can show that they work.
- Rooms run on the worker thread, so the keepalives survive a busy JS thread and
  a dark screen. Whether the native module can be called from there is unknown.

Settled: `expo-camera` 58.0.14 builds in ML Kit's bundled barcode model
(`com.google.mlkit:barcode-scanning`), so scanning inside `CameraView` should
work offline. `launchScanner` goes through Google Play services; do not use it.

## Left to the builder

File layout, message byte layouts, store shape, visual styling in line with
`ui/controls.tsx`, and sound assets.
