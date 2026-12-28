# Proposal: the native Bluetooth module

Status: proposed, not applied. Nothing in here has run on a phone yet.

## In short

**What it adds.** A Kotlin module in `native/bluetooth/` that finds the friend's phone and opens the RFCOMM link, a TypeScript adapter that puts it behind `Nearby` and `PeerConnector`, and one switch in `ui/shell/world.ts` between the simulated and the real friend. The room, the session, the games, the wire format and the 60 Hz loop stay as they are. No new dependency.

**What you do, in this order.**

1. Decide the five points below.
2. Create the files of part A in `native/`, and change `package.json` and `.gitignore`. Build with `npx expo run:android`. The friend is still simulated, so the app must behave as before.
3. Add the files of part B and run `npm test`, `npm run typecheck` and `npm run lint`. The friend is still simulated.
4. Set `SIMULATED` to `false` in `ui/shell/world.ts` and go through the checklist with two phones.

The manifest has to be in the build before step 4: Android refuses a permission that is not declared, and for good.

**What is unproven.** Everything that needs a radio, and one thing that does not: that the functions of an Expo module can be called from the worker thread. The library sources say so (part C), but it has never been tried.

**What to test first.** Checklist steps 1 to 4: the worker can call the module, the address from discovery opens the link, names match their hash, and a redial works after the visibility has ended. If step 2 fails, joining does not work as designed, and the rest can wait.

**What you decide.**

| | Proposed | Otherwise |
|---|---|---|
| Permissions that `CLAUDE.md` does not name. The player is asked for none of them. | `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`: no foreground service without them. `WAKE_LOCK`: the service does not keep the CPU awake, and a sleeping CPU stops the 60 Hz loop. `BLUETOOTH`, `BLUETOOTH_ADMIN` up to Android 11: no hosting there without them. | Without `WAKE_LOCK`: remove its manifest line and `stayAwake()`, and expect the link to end when the screen goes off. |
| How news gets to the room's thread | The adapter asks every 4 ms while a link is up. | C++ that pushes. Up to 4 ms faster per packet, much more to get wrong (part C). |
| Where the module lives | `native/bluetooth/`, protected by your hook. | `modules/`, not protected. |
| Swiping the app away | Ends the process and the link. | Without `onTaskRemoved`, the room goes on dialling in the background. |
| `POST_NOTIFICATIONS` | Not asked for. From Android 13 on the service runs, but its notification is not in the drawer. | One more dialog before the first game. |

## Part A: the native side

New files are shown whole. Changed files are shown as a diff against the present state (commit `2de57b9`).

### How it is registered and built

`android/` is generated and not in git, so nothing may be written there. It does not have to be:

- Expo's autolinking looks for modules in `modules/` and in `node_modules/`. The `package.json` change adds `native/`. The other modules are still found.
- The manifest entries belong in the module's **own** manifest. Android's build merges it into the app's at every build, so `expo prebuild` cannot lose them. `app.json` needs no change.
- `npx expo run:android` picks up a new module by itself. No prebuild is needed.

#### `package.json`

```diff
--- a/package.json
+++ b/package.json
@@ -3,6 +3,9 @@
   "version": "0.1.0",
   "main": "index.ts",
   "private": true,
+  "expo": {
+    "autolinking": { "searchPaths": ["./native"] }
+  },
   "scripts": {
     "start": "expo start --dev-client",
     "android": "expo run:android",
```

#### `.gitignore`

The build writes into the module's folder. (For `btgame-log` this was missed: 111 of its build files are in git. Not touched here.)

```diff
--- a/.gitignore
+++ b/.gitignore
@@ -42,3 +42,6 @@ coverage/
 # generated native folders
 /ios
 /android
+
+# what a build leaves in our own module
+/native/bluetooth/android/build/
```

#### `native/bluetooth/expo-module.config.json`

```json
{
  "platforms": [
    "android"
  ],
  "android": {
    "modules": [
      "com.btgames.bluetooth.BluetoothModule"
    ]
  }
}
```

#### `native/bluetooth/android/build.gradle`

Like the one of `btgame-log`, plus the line that compiles `native/constants.kt`.

```groovy
plugins {
  id 'com.android.library'
  id 'expo-module-gradle-plugin'
}

group = 'com.btgames'
version = '0.1.0'

expoModule {
  canBePublished false
}

android {
  namespace "com.btgames.bluetooth"
}

// native/constants.kt lies outside this module's source folder, and a source
// folder cannot be told to take one file only. So the file goes to the compiler.
tasks.withType(org.jetbrains.kotlin.gradle.tasks.KotlinCompile).configureEach {
  source(file('../../constants.kt'))
}
```

#### `native/bluetooth/android/src/main/AndroidManifest.xml`

The permissions are the ones in `CLAUDE.md`, the two old ones for Android 11 and older, and three for the foreground service. No location permission. The service type `connectedDevice` also demands that the app holds one of the Bluetooth permissions. Both roles hold `BLUETOOTH_CONNECT` by the time the service starts.

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">

  <!-- Android 12 and later. The player is asked for these. -->
  <uses-permission
      android:name="android.permission.BLUETOOTH_SCAN"
      android:usesPermissionFlags="neverForLocation"
      tools:targetApi="s" />
  <uses-permission android:name="android.permission.BLUETOOTH_ADVERTISE" />
  <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />

  <!-- Android 11 and older, where a phone can host only. Nobody is asked. -->
  <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
  <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />

  <!-- To keep the link while the screen is off. Nobody is asked. -->
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE" />
  <uses-permission android:name="android.permission.WAKE_LOCK" />

  <uses-feature android:name="android.hardware.bluetooth" android:required="true" />
  <!-- Without it a friend can still join by QR code. -->
  <uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />

  <application>
    <service
        android:name="com.btgames.bluetooth.LinkService"
        android:exported="false"
        android:foregroundServiceType="connectedDevice" />
  </application>
</manifest>
```

#### `native/bluetooth/android/src/main/res/values/strings.xml`

These two follow the phone's language, not the one chosen in the app: Android draws the notification.

```xml
<?xml version="1.0" encoding="utf-8"?>
<resources>
  <string name="bluetooth_link_channel">Connection to your friend</string>
  <string name="bluetooth_link_title">The connection to your friend is on</string>
</resources>
```

#### `native/bluetooth/android/src/main/res/values-tr/strings.xml`

```xml
<?xml version="1.0" encoding="utf-8"?>
<resources>
  <string name="bluetooth_link_channel">Arkadaşınla bağlantı</string>
  <string name="bluetooth_link_title">Arkadaşınla bağlantı açık</string>
</resources>
```

### Constants

#### `native/constants.kt`

Two new random UUIDs. The second one exists because Android keeps service data in a map by UUID: under one key, the nickname would overwrite the ticket.

```kotlin
package com.btgames.bluetooth

import java.util.UUID

/**
 * How two phones recognise this app. NEVER change either value: a phone with an
 * older build would no longer find, or no longer reach, a phone with a newer one,
 * and neither could say why.
 */

/** The RFCOMM service (its SDP record), and the key of the join ticket in the BLE advert. */
val SERVICE_UUID: UUID = UUID.fromString("2a17e344-25a4-4296-9cfc-f6dedc699a4f")

/** The key of the host's nickname in the BLE scan response. */
val NICKNAME_UUID: UUID = UUID.fromString("bd49be33-74fc-4db0-9645-46359acf109d")
```

### The advert, byte by byte

An advert holds 31 bytes, and so does the scan response, which Android fetches in a second packet.

| Advert | Bytes |
|---|---|
| Length and type (0x21, service data with a 128 bit UUID) | 2 |
| `SERVICE_UUID` | 16 |
| Ticket (`docs/wire-format.md`: version 1, code 4, name hash 4) | 9 |
| **Total** | **27** |

Android puts 3 bytes of flags in front if an advert is connectable. Ours is not, because the game never connects over BLE. Even with them it would be 30.

| Scan response | Bytes |
|---|---|
| Length and type | 2 |
| `NICKNAME_UUID` | 16 |
| Nickname | 0 to 13 |
| **Total** | **18 to 31** |

A nickname may have 24 bytes, so the list of games can show a shortened one. It is cut between two characters. In the lobby the friend has the whole name, because that comes over the link.

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/Advert.kt`

```kotlin
package com.btgames.bluetooth

/** Pure byte work, without Android, so that it can be checked anywhere. */
object Advert {
  /** What an advert, and also its scan response, may hold (Bluetooth 4 style, which every phone here can do). */
  const val MAX_BYTES = 31

  /** Length byte, type byte and a 16 byte UUID in front of the data. */
  const val SERVICE_DATA_HEADER = 1 + 1 + 16

  /** What Android puts in front of the advert by itself, if the advert is a connectable one. */
  const val FLAGS_BYTES = 3

  /** 9 bytes of ticket fit with 1 to spare, even if a phone adds the flags. */
  const val MAX_TICKET_BYTES = MAX_BYTES - FLAGS_BYTES - SERVICE_DATA_HEADER

  const val MAX_NICKNAME_BYTES = MAX_BYTES - SERVICE_DATA_HEADER

  /** The nickname as UTF-8, cut between two characters so that it fits the scan response. */
  fun nicknameBytes(nickname: String): ByteArray {
    val all = nickname.toByteArray(Charsets.UTF_8)
    if (all.size <= MAX_NICKNAME_BYTES) return all
    var end = MAX_NICKNAME_BYTES
    // 10xxxxxx continues a character: never cut in front of one.
    while (end > 0 && (all[end].toInt() and 0xC0) == 0x80) end--
    return all.copyOf(end)
  }

  fun toHex(bytes: ByteArray): String {
    val digits = "0123456789abcdef"
    val out = StringBuilder(bytes.size * 2)
    for (b in bytes) out.append(digits[(b.toInt() shr 4) and 15]).append(digits[b.toInt() and 15])
    return out.toString()
  }
}
```

### News for the room's thread

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/Events.kt`

Adverts repeat several times a second. If nobody fetches them they are dropped, but the end of a run never is.

```kotlin
package com.btgames.bluetooth

import java.util.ArrayDeque

/** Beyond this many waiting events an advert is dropped. The next one says the same again. */
private const val MAX_WAITING_ADS = 100

/**
 * News for the room's thread, which fetches it (`nextEvent`). One line of text each:
 * the number of the run, what happened, and its fields. Free text comes last, so it
 * may contain spaces.
 *
 *     7 ad 014142434412345678 Ayşe
 *     8 device 00:11:22:AA:BB:CC Ayşe's phone
 *     8 end                      or: 8 end scan_failed
 *     9 visible 300000
 */
class Events {
  private val waiting = ArrayDeque<String>()

  @Synchronized
  fun ad(run: Int, ticket: ByteArray, nickname: String) {
    if (waiting.size < MAX_WAITING_ADS) waiting.add("$run ad ${Advert.toHex(ticket)} $nickname")
  }

  @Synchronized
  fun device(run: Int, address: String, name: String) {
    waiting.add("$run device $address $name")
  }

  /** `error` is a NearbyErrorKind of transport/Nearby.ts. */
  @Synchronized
  fun end(run: Int, error: String?) {
    waiting.add(if (error == null) "$run end" else "$run end $error")
  }

  @Synchronized
  fun visible(run: Int, ms: Int) {
    waiting.add("$run visible $ms")
  }

  @Synchronized
  fun next(): String? = waiting.poll()
}
```

### Links

**Who replaces a waiting frame.** `CoalescingSendQueue` in `protocol/` does, and only it. It knows that a waiting control frame must not be overwritten by a game frame. It writes only when the transport is writable, and otherwise holds one frame and replaces it. `Transport.send()` returns `write_pending` for a second write. So the native side holds exactly one write, the one in flight, and **refuses** a second. If it replaced as well, a frame already counted as sent would vanish. Taken together there is one write in flight and at most one waiting, as `CLAUDE.md` demands.

**Who frames.** `FrameReader` in `protocol/framing.ts`, and nobody below it. It takes chunks of any length. The read thread puts whatever a read brings into a 16 KB buffer, and the adapter hands on what is there. If the buffer is full, the read thread waits, so nothing is lost.

**What "written" means.** A write counts as done when Android has taken the bytes, not when they were sent. What waits in Android's own buffers cannot be seen from here. Checklist step 13 is about that.

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/Buffers.kt`

```kotlin
package com.btgames.bluetooth

/**
 * The one write in flight. It refuses a second one and never replaces the first:
 * replacing is the job of CoalescingSendQueue (protocol/sendQueue.ts), which knows
 * which frame may go. If this side replaced too, a frame that was already reported
 * as sent would vanish without a trace.
 */
class WriteSlot {
  private val lock = Object()
  private var bytes: ByteArray? = null
  private var closed = false

  /** Takes over the array; the caller must not touch it again. False if a write is pending or the slot is closed. */
  fun offer(b: ByteArray): Boolean = synchronized(lock) {
    if (closed || bytes != null) return false
    bytes = b
    lock.notifyAll()
    true
  }

  fun isFree(): Boolean = synchronized(lock) { !closed && bytes == null }

  /** For the write thread: waits for a write. Null once the slot is closed and empty. */
  fun take(): ByteArray? = synchronized(lock) {
    while (bytes == null && !closed) lock.wait()
    bytes
  }

  /** The write that take() returned is through. */
  fun done() = synchronized(lock) {
    bytes = null
    lock.notifyAll()
  }

  /** Accepts nothing more. A write in flight may still finish. */
  fun close() = synchronized(lock) {
    closed = true
    lock.notifyAll()
  }

  fun awaitEmpty(maxMs: Long) = synchronized(lock) {
    val until = System.nanoTime() + maxMs * 1_000_000
    while (bytes != null) {
      val leftMs = (until - System.nanoTime()) / 1_000_000
      if (leftMs <= 0) return
      lock.wait(leftMs)
    }
  }
}

/**
 * Received bytes until the room's thread fetches them. RFCOMM is a stream: how the
 * bytes were cut into reads means nothing, and nobody down here looks for frames.
 * When it is full the read thread waits, so nothing is ever lost or overtaken.
 */
class ReceiveBuffer(capacity: Int) {
  private val lock = Object()
  private val buf = ByteArray(capacity)
  private var fill = 0
  private var closed = false

  /** False if the buffer was closed before everything fitted. */
  fun put(src: ByteArray, count: Int): Boolean = synchronized(lock) {
    var off = 0
    while (off < count) {
      while (fill == buf.size && !closed) lock.wait()
      if (closed) return false
      val n = minOf(count - off, buf.size - fill)
      System.arraycopy(src, off, buf, fill, n)
      fill += n
      off += n
    }
    true
  }

  fun isEmpty(): Boolean = synchronized(lock) { fill == 0 }

  /** Everything received so far, or null. */
  fun takeAll(): ByteArray? = synchronized(lock) {
    if (fill == 0) return null
    val out = buf.copyOf(fill)
    fill = 0
    lock.notifyAll()
    out
  }

  /** Wakes a read thread that waits for room. What is already in can still be taken. */
  fun close() = synchronized(lock) {
    closed = true
    lock.notifyAll()
  }
}
```

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/Link.kt`

Every link reports exactly one end, whichever comes first: the attempt fails, the time limit, a read or write that fails, Bluetooth going off, or our own close. Every close has a thread of its own, so one that hangs holds up neither the report nor another close. A new link waits up to 1 s for the closes before it, because a socket that is not closed yet may still hold the channel. It then goes on without them.

After a failed write the read thread may go on for up to 300 ms. The friend may have said goodbye and hung up, and those last bytes can still be on their way in.

```kotlin
package com.btgames.bluetooth

import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

// No Android class in this file: everything a link does can be tried without a radio.

/** What a link needs of a connected socket. */
interface Wire : Closeable {
  val input: InputStream
  val output: OutputStream
}

/** One try to get a connection: a dial, or a wait for a caller. */
interface Attempt {
  /** Blocks. Throws if there is no connection. */
  fun open(): Wire

  /** From another thread: makes a running or a later open() throw. */
  fun abort()
}

/** The bits of [Link.status]. A link nobody knows has none, which reads as "ended". */
object LinkBits {
  /** Still trying, or up. */
  const val ALIVE = 1

  /** Was connected at some time. Stays set after the end, so that a short connection is not taken for a failed dial. */
  const val CONNECTED = 2
  const val WRITABLE = 4
  const val READABLE = 8
}

private const val RECEIVE_CAPACITY = 16 * 1024
private const val READ_CHUNK = 1024

/** How long a local close lets the write in flight finish. */
private const val LAST_WRITE_MS = 300L

/** How long a new link waits for the sockets before it to be closed. */
private const val CLOSE_WAIT_MS = 1000L

/** How long the read thread may go on after a write has failed. */
private const val LAST_READ_MS = 300L

/**
 * The sockets that are being closed. Each on a thread of its own: one that hangs
 * holds up neither the report of the end nor another close.
 */
class Closing {
  private val lock = Object()
  private val links = HashSet<Int>()

  /** Call it before anybody can know that the link has ended, so that the next link waits for it. */
  fun announce(id: Int) {
    synchronized(lock) { links.add(id) }
  }

  fun run(id: Int, close: () -> Unit) {
    thread(name = "bt-close-$id", isDaemon = true) {
      try {
        close()
      } finally {
        synchronized(lock) {
          links.remove(id)
          lock.notifyAll()
        }
      }
    }
  }

  /** Waits for the closes that are under way now. False if one hangs. Nobody waits for that one again. */
  fun await(maxMs: Long): Boolean = synchronized(lock) {
    val earlier = links.toList()
    val until = System.nanoTime() + maxMs * 1_000_000
    while (earlier.any(links::contains)) {
      val leftMs = (until - System.nanoTime()) / 1_000_000
      if (leftMs <= 0) {
        links.removeAll(earlier.toSet())
        return false
      }
      lock.wait(leftMs)
    }
    true
  }
}

/** One connection, from the attempt to the end. The first thing that ends it wins; all later ones are ignored. */
class Link(
  val id: Int,
  private val attempt: Attempt,
  private val closing: Closing,
  private val log: (String) -> Unit,
) {
  private val lock = Any()
  private val slot = WriteSlot()
  private val received = ReceiveBuffer(RECEIVE_CAPACITY)
  private val startedAt = System.nanoTime()
  private var wire: Wire? = null

  // Written under `lock`. Volatile, so that the polls read them without taking it.
  @Volatile private var connected = false
  @Volatile private var ended = false

  /** Why the last write failed. The read thread ends the link soon after, and this is the better reason. */
  @Volatile private var writeError: String? = null
  private val readOut = CountDownLatch(1)

  fun start() {
    thread(name = "bt-link-$id", isDaemon = true) { run() }
  }

  /** The time limit of a dial. Does nothing once there is a connection. */
  fun giveUp() {
    if (!connected) end("dial limit", 0)
  }

  fun status(): Int {
    // In this order: once the link has ended, what is readable is all there will be.
    val alive = !ended
    val up = connected
    var bits = if (alive) LinkBits.ALIVE else 0
    if (up) bits = bits or LinkBits.CONNECTED
    if (alive && up && slot.isFree()) bits = bits or LinkBits.WRITABLE
    if (!received.isEmpty()) bits = bits or LinkBits.READABLE
    return bits
  }

  fun read(): ByteArray? = received.takeAll()

  fun send(bytes: ByteArray): Boolean = connected && !ended && slot.offer(bytes)

  /** We hang up: the write in flight may still go out. */
  fun close() = end("closed here", LAST_WRITE_MS)

  /** The radio or the app is gone. */
  fun cut(why: String) = end(why, 0)

  private fun run() {
    // Whatever goes wrong in here ends the link. It must never end the app.
    try {
      waitForEarlierCloses()
      if (ended) return
      val w = attempt.open()
      if (!connectedTo(w)) return w.close()
      thread(name = "bt-write-$id", isDaemon = true) { writeLoop(w.output) }
      readLoop(w.input)
    } catch (e: Exception) {
      end(writeError ?: describe(e), 0)
    } finally {
      readOut.countDown()
    }
  }

  /** A socket that is not closed yet may still hold the channel or the service record. */
  private fun waitForEarlierCloses() {
    if (!closing.await(CLOSE_WAIT_MS)) log("link=$id close_slow")
  }

  /** False if the link ended while the attempt was still on its way. */
  private fun connectedTo(w: Wire): Boolean {
    synchronized(lock) {
      if (ended) return false
      wire = w
      connected = true
    }
    log("link=$id connected ms=${ageMs()}")
    return true
  }

  private fun readLoop(input: InputStream) {
    val chunk = ByteArray(READ_CHUNK)
    while (true) {
      val n = input.read(chunk)
      if (n < 0) throw IOException("end of stream")
      if (!received.put(chunk, n)) return
    }
  }

  private fun writeLoop(output: OutputStream) {
    try {
      while (true) {
        val bytes = slot.take() ?: return
        output.write(bytes)
        slot.done()
      }
    } catch (e: Exception) {
      val why = describe(e)
      writeError = why
      slot.done()
      slot.close()
      // The friend may have said goodbye and hung up. Its last bytes can still be on
      // their way through the read thread, which ends the link when it has them all.
      readOut.await(LAST_READ_MS, TimeUnit.MILLISECONDS)
      end(why, 0)
    }
  }

  private fun end(why: String, lastWriteMs: Long) {
    val w = synchronized(lock) {
      if (ended) return
      closing.announce(id)
      ended = true
      wire
    }
    log("link=$id ended ms=${ageMs()} why=\"$why\"")
    slot.close()
    received.close()
    closing.run(id) { release(w, lastWriteMs) }
  }

  private fun release(w: Wire?, lastWriteMs: Long) {
    slot.awaitEmpty(lastWriteMs)
    try {
      w?.close()
      attempt.abort()
    } catch (e: Exception) {
      log("link=$id close_failed why=\"${describe(e)}\"")
    }
  }

  private fun ageMs() = (System.nanoTime() - startedAt) / 1_000_000

  private fun describe(e: Exception) = "${e.javaClass.simpleName}: ${e.message}"
}

/** All links, by number. Numbers are never used twice, and never 0. */
class Links(private val log: (String) -> Unit) {
  private val links = ConcurrentHashMap<Int, Link>()
  private val lastId = AtomicInteger(0)
  private val timers: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { Thread(it, "bt-timer").apply { isDaemon = true } }
  private val closing = Closing()

  /** Starts trying at once. `limitMs` 0 waits for ever. */
  fun start(attempt: Attempt, limitMs: Long): Int {
    val link = Link(lastId.incrementAndGet(), attempt, closing, log)
    links[link.id] = link
    link.start()
    if (limitMs > 0) timers.schedule({ link.giveUp() }, limitMs, TimeUnit.MILLISECONDS)
    return link.id
  }

  fun status(id: Int): Int = links[id]?.status() ?: 0

  fun read(id: Int): ByteArray? = links[id]?.read()

  fun send(id: Int, bytes: ByteArray): Boolean = links[id]?.send(bytes) ?: false

  fun close(id: Int) {
    links.remove(id)?.close()
  }

  /** Every link ends now and says so; each is forgotten when its owner closes it. */
  fun cutAll(why: String) {
    for (link in links.values) link.cut(why)
  }

  fun shutdown() {
    cutAll("app gone")
    links.clear()
    timers.shutdownNow()
  }
}
```

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/Radio.kt`

A dial stops any discovery first and waits up to 500 ms until it has stopped. The limit of 10 s for the whole dial is ours. Android's documentation says its own is about 12 s.

```kotlin
package com.btgames.bluetooth

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothServerSocket
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import java.io.IOException

/** The name of our service in the host's list of services. Nobody sees it. */
private const val SERVICE_NAME = "btgames"

/** How long a dial waits for a running discovery to stop. */
private const val DISCOVERY_STOP_MS = 500L

/** State changes only, never one line per packet. No names and no addresses: a log may be passed on. */
fun logLine(line: String) {
  Log.i("BTGAME", "BTGAME_BT $line")
}

/** The phone's Bluetooth: whether we may use it, and the two ways to a socket. */
@SuppressLint("MissingPermission") // every caller asks missing() first, and catches SecurityException
class Radio(private val context: Context) {
  /** Null on a phone without Bluetooth. */
  val adapter: BluetoothAdapter? =
    (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

  /** The reason why this cannot work now, as a NearbyErrorKind, or null. */
  fun missing(vararg permissions: String): String? = when {
    adapter == null -> "unsupported"
    !permissions.all(::granted) -> "permission_denied"
    !adapter.isEnabled -> "bluetooth_off"
    else -> null
  }

  /** The name other phones find this one by. Null if Bluetooth is off or we may not ask. */
  fun name(): String? = try {
    if (missing(Manifest.permission.BLUETOOTH_CONNECT) == null) adapter?.name else null
  } catch (e: SecurityException) {
    null
  }

  fun dial(address: String): Attempt = Dial(address)

  fun listen(): Attempt = Listen()

  /** The three Bluetooth permissions exist from Android 12 on. Before it, the manifest alone decides. */
  private fun granted(permission: String): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private inner class Dial(private val address: String) : Attempt {
    private var socket: BluetoothSocket? = null
    private var aborted = false

    override fun open(): Wire {
      val radio = adapter ?: throw IOException("no Bluetooth")
      stopDiscovery(radio)
      val s = radio.getRemoteDevice(address).createInsecureRfcommSocketToServiceRecord(SERVICE_UUID)
      synchronized(this) {
        if (aborted) throw IOException("aborted")
        socket = s
      }
      s.connect() // outside the lock: only a close() from abort() ends it early
      return SocketWire(s)
    }

    override fun abort() {
      val s = synchronized(this) {
        aborted = true
        socket
      }
      s?.close()
    }

    /** Android: a discovery slows a connection down, so stop it first, even one that is not ours. */
    private fun stopDiscovery(radio: BluetoothAdapter) {
      radio.cancelDiscovery()
      val until = System.nanoTime() + DISCOVERY_STOP_MS * 1_000_000
      while (radio.isDiscovering) {
        if (System.nanoTime() > until) return logLine("discovery still_running")
        Thread.sleep(20)
      }
    }
  }

  private inner class Listen : Attempt {
    private var server: BluetoothServerSocket? = null
    private var aborted = false

    override fun open(): Wire {
      val radio = adapter ?: throw IOException("no Bluetooth")
      val s = radio.listenUsingInsecureRfcommWithServiceRecord(SERVICE_NAME, SERVICE_UUID)
      synchronized(this) {
        if (aborted) {
          s.close()
          throw IOException("aborted")
        }
        server = s
      }
      logLine("listening")
      // One friend at a time: with the server closed, a third phone is refused by Android already.
      return SocketWire(s.use { it.accept() })
    }

    override fun abort() {
      val s = synchronized(this) {
        aborted = true
        server
      }
      s?.close()
    }
  }
}

private class SocketWire(private val socket: BluetoothSocket) : Wire {
  override val input = socket.inputStream
  override val output = socket.outputStream

  override fun close() = socket.close()
}
```

### Finding each other

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/AdvertKeeper.kt`

Android drops the advert when Bluetooth goes off and does not bring it back, and nothing above notices. So the module remembers the ticket and the nickname until `stopAdvertising()`, and advertises again whenever Bluetooth goes on. That is also true if the first try failed. `ShellHost` therefore has to call `stopAdvertising()` after a failure as well, when it gives the game up (part B).

```kotlin
package com.btgames.bluetooth

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** How long start() waits for Android's answer. Without one the advert counts as started. */
private const val ANSWER_MS = 300L

/**
 * Puts one advert on the air. Calls `answer` once Android has decided, on any
 * thread and even before it returns: null, or a NearbyErrorKind. Returns what
 * takes the advert off the air again.
 */
typealias PutOnAir = (ticket: ByteArray, nickname: String, answer: (String?) -> Unit) -> () -> Unit

/**
 * Remembers which advert the room wants. Android drops it when Bluetooth goes off,
 * and does not bring it back. The room does not notice, so this does: an advert is
 * wanted from start() to stop(), also if it could not go on the air at first.
 *
 * The room's thread starts and stops, Android's main thread reports Bluetooth. No
 * Android class in this file, so that all orders of the four can be tried without
 * a radio.
 */
class AdvertKeeper(private val putOnAir: PutOnAir) {
  private class Attempt {
    val answered = CountDownLatch(1)
    @Volatile var error: String? = null
    var takeDown: () -> Unit = {}
  }

  private var wanted: Pair<ByteArray, String>? = null
  private var current: Attempt? = null

  /** Returns a NearbyErrorKind, or null if the advert is on the air. */
  fun start(ticket: ByteArray, nickname: String): String? {
    val attempt = synchronized(this) {
      wanted = ticket to nickname
      renew(ticket, nickname)
    }
    // Without the lock: the answer comes on the main thread, which may be waiting for it.
    attempt.answered.await(ANSWER_MS, TimeUnit.MILLISECONDS)
    return attempt.error
  }

  @Synchronized
  fun stop() {
    wanted = null
    takeDown()
  }

  @Synchronized
  fun bluetoothOff() = takeDown()

  @Synchronized
  fun bluetoothOn() {
    val (ticket, nickname) = wanted ?: return
    renew(ticket, nickname)
  }

  /** The old advert always goes first, so there are never two. */
  private fun renew(ticket: ByteArray, nickname: String): Attempt {
    takeDown()
    val attempt = Attempt()
    current = attempt
    attempt.takeDown = putOnAir(ticket, nickname) { error ->
      attempt.error = error
      attempt.answered.countDown()
    }
    return attempt
  }

  private fun takeDown() {
    current?.takeDown?.invoke()
    current = null
  }
}
```

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/Neighbourhood.kt`

- `advertise()` waits up to 300 ms for Android's answer, because `Nearby` has no way to report a failure later. It is only called while the friend is not there, so no game waits for it. A failure after the 300 ms only shows in the log. The QR code still works then.
- After Bluetooth was off, the advert comes back by itself, both for a host that still waits for its first friend and while the room is reconnecting. The room listens again within about a second, because it opens a new listener every second. What probably does not come back is Android's time of visibility: see `ui/shell/shellHost.ts` in part B.
- A device is reported when its name is known. That may be later than the device itself (`ACTION_NAME_CHANGED`), and may happen twice. `JoinFlow` does not mind.
- The end of a sweep only counts after its beginning. The second sweep starts right after the first, and could otherwise be ended by a late message about the first. If Android never reports an end, a limit of 30 s does.

```kotlin
package com.btgames.bluetooth

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid

/** Android's sweep takes about 12 s, and then it still asks for names. This only ends one that got lost. */
private const val DISCOVERY_LIMIT_MS = 30_000L

private val TICKET_KEY = ParcelUuid(SERVICE_UUID)
private val NICKNAME_KEY = ParcelUuid(NICKNAME_UUID)

/**
 * Being found and finding: the BLE advert, its scan, and classic discovery.
 *
 * Android reports on the main thread, the calls come from the room's thread. Both
 * sides hold this object's lock for a moment only. The advert is not under it:
 * advertise() waits for the main thread, and AdvertKeeper has a lock of its own.
 */
@SuppressLint("MissingPermission") // missing() is asked first, and SecurityException is caught
class Neighbourhood(
  private val context: Context,
  private val radio: Radio,
  private val events: Events,
) {
  private val main = Handler(Looper.getMainLooper())

  private var scan: Scan? = null
  private var sweep: Sweep? = null

  // The advert

  private val advert = AdvertKeeper(::putOnAir)

  /** Returns a NearbyErrorKind, or null if the advert is on the air. It stays wanted either way, until stopAdvertising(). */
  fun advertise(ticket: ByteArray, nickname: String): String? = advert.start(ticket, nickname)

  fun stopAdvertising() = advert.stop()

  private fun putOnAir(ticket: ByteArray, nickname: String, answer: (String?) -> Unit): () -> Unit {
    if (ticket.size > Advert.MAX_TICKET_BYTES) return refused(answer, "advertise_failed")
    radio.missing(Manifest.permission.BLUETOOTH_ADVERTISE)?.let { return refused(answer, it) }
    val advertiser = radio.adapter?.bluetoothLeAdvertiser ?: return refused(answer, "unsupported")

    val callback = object : AdvertiseCallback() {
      override fun onStartSuccess(settingsInEffect: AdvertiseSettings) {
        logLine("advert on")
        answer(null)
      }

      override fun onStartFailure(errorCode: Int) {
        logLine("advert failed code=$errorCode")
        answer("advertise_failed")
      }
    }
    val settings = AdvertiseSettings.Builder()
      .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
      .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
      .setConnectable(false) // the game connects over RFCOMM, never over BLE
      .build()
    try {
      advertiser.startAdvertising(
        settings,
        serviceData(TICKET_KEY, ticket),
        serviceData(NICKNAME_KEY, Advert.nicknameBytes(nickname)),
        callback,
      )
    } catch (e: SecurityException) {
      return refused(answer, "permission_denied")
    } catch (e: IllegalStateException) {
      return refused(answer, "bluetooth_off") // switched off a moment ago
    }
    return { quietly { advertiser.stopAdvertising(callback) } }
  }

  private fun refused(answer: (String?) -> Unit, why: String): () -> Unit {
    logLine("advert refused why=$why")
    answer(why)
    return {}
  }

  private fun serviceData(key: ParcelUuid, data: ByteArray): AdvertiseData =
    AdvertiseData.Builder()
      .setIncludeDeviceName(false)
      .setIncludeTxPowerLevel(false)
      .addServiceData(key, data)
      .build()

  // The scan for adverts

  @Synchronized
  fun startScan(run: Int) {
    stopScan()
    val error = cannotSearch()
    val scanner = radio.adapter?.bluetoothLeScanner
    if (error != null || scanner == null) return events.end(run, error ?: "bluetooth_off")
    val started = Scan(run)
    val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
    try {
      // No filter: ours is a 16 byte key in the service data, and Scan looks for it anyway.
      scanner.startScan(null, settings, started)
      scan = started
    } catch (e: SecurityException) {
      events.end(run, "permission_denied")
    } catch (e: IllegalStateException) {
      events.end(run, "bluetooth_off")
    }
  }

  private fun stopScan() {
    val running = scan ?: return
    scan = null
    quietly { radio.adapter?.bluetoothLeScanner?.stopScan(running) }
  }

  private inner class Scan(val run: Int) : ScanCallback() {
    /** By address: the nickname comes in a packet of its own, the scan response, and may be late. */
    private val nicknames = HashMap<String, String>()

    override fun onScanResult(callbackType: Int, result: ScanResult) {
      val record = result.scanRecord ?: return
      val address = result.device.address
      record.getServiceData(NICKNAME_KEY)?.let { nicknames[address] = String(it, Charsets.UTF_8) }
      val ticket = record.getServiceData(TICKET_KEY) ?: return
      events.ad(run, ticket, nicknames[address] ?: "")
    }

    override fun onScanFailed(errorCode: Int) {
      logLine("scan failed code=$errorCode")
      events.end(run, "scan_failed")
    }
  }

  // Classic discovery

  @Synchronized
  fun startDiscovery(run: Int) {
    endSweep("scan_failed") // there is one radio, so there is one sweep
    val adapter = radio.adapter
    val error = cannotSearch()
    if (error != null || adapter == null) return events.end(run, error ?: "unsupported")
    val started = Sweep(run)
    sweep = started
    started.register()
    try {
      // A sweep that is already running would end too early for us.
      if (adapter.isDiscovering) adapter.cancelDiscovery()
      if (!adapter.startDiscovery()) return endSweep("scan_failed")
    } catch (e: SecurityException) {
      return endSweep("permission_denied")
    }
    main.postDelayed(started.limit, DISCOVERY_LIMIT_MS)
  }

  /** Ends the running sweep, if any, and says so. */
  private fun endSweep(error: String?) {
    val ending = sweep ?: return
    stopSweep()
    events.end(ending.run, error)
  }

  private fun stopSweep() {
    val running = sweep ?: return
    sweep = null
    logLine("discovery over named=${running.named} nameless=${running.nameless}")
    main.removeCallbacks(running.limit)
    quietly { context.unregisterReceiver(running) }
    quietly { radio.adapter?.cancelDiscovery() }
  }

  private inner class Sweep(val run: Int) : BroadcastReceiver() {
    private var begun = false

    // For the log: a friend who is not found may have been there without a name.
    var named = 0
    var nameless = 0

    val limit = Runnable {
      synchronized(this@Neighbourhood) {
        if (sweep === this) {
          logLine("discovery limit begun=$begun")
          endSweep(if (begun) null else "scan_failed")
        }
      }
    }

    fun register() {
      val filter = IntentFilter().apply {
        addAction(BluetoothAdapter.ACTION_DISCOVERY_STARTED)
        addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
        addAction(BluetoothDevice.ACTION_FOUND)
        addAction(BluetoothDevice.ACTION_NAME_CHANGED)
      }
      context.listenFor(filter, this)
    }

    override fun onReceive(context: Context, intent: Intent) = synchronized(this@Neighbourhood) {
      if (sweep !== this) return
      when (intent.action) {
        BluetoothAdapter.ACTION_DISCOVERY_STARTED -> begun = true
        // One before our start belongs to the sweep before ours.
        BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> if (begun) endSweep(null)
        // The name may be missing at first. It then follows with NAME_CHANGED.
        BluetoothDevice.ACTION_FOUND, BluetoothDevice.ACTION_NAME_CHANGED -> report(intent)
      }
    }

    private fun report(intent: Intent) {
      val device = deviceOf(intent) ?: return
      val name = intent.getStringExtra(BluetoothDevice.EXTRA_NAME) ?: nameOf(device)
      if (name == null) {
        nameless++
        return
      }
      named++
      events.device(run, device.address, name)
    }
  }

  // Both kinds of search

  /** Stops the scan or the sweep with this number. It says nothing more. */
  @Synchronized
  fun stop(run: Int) {
    if (scan?.run == run) stopScan()
    if (sweep?.run == run) stopSweep()
  }

  /** Bluetooth went off. Android has ended everything by itself, but tells neither the scan nor the sweep. */
  @Synchronized
  fun bluetoothOff() {
    val scanning = scan
    stopScan()
    if (scanning != null) events.end(scanning.run, "bluetooth_off")
    endSweep("bluetooth_off")
    advert.bluetoothOff()
  }

  /** Only the advert comes back. A scan and a sweep have reported their end. */
  fun bluetoothOn() = advert.bluetoothOn()

  @Synchronized
  fun shutdown() {
    stopAdvertising()
    stopScan()
    stopSweep()
  }

  /** Before Android 12 a search needs the location permission, which this app never asks for. */
  private fun cannotSearch(): String? =
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) "unsupported"
    else radio.missing(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)

  private fun nameOf(device: BluetoothDevice): String? = try {
    device.name
  } catch (e: SecurityException) {
    null
  }

  @Suppress("DEPRECATION") // the replacement exists from Android 13 on
  private fun deviceOf(intent: Intent): BluetoothDevice? = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)

  /** Stopping what has already stopped, or may no longer be touched, is no problem worth a word. */
  private inline fun quietly(stop: () -> Unit) {
    try {
      stop()
    } catch (e: SecurityException) {
    } catch (e: IllegalStateException) {
    } catch (e: IllegalArgumentException) {
    }
  }
}

/**
 * Android's Bluetooth broadcasts do not come from the system itself but from its
 * Bluetooth app, which a "not exported" receiver would not hear. Nobody else can
 * send them: all the actions used here are protected.
 */
fun Context.listenFor(filter: IntentFilter, receiver: BroadcastReceiver) {
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
    registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
  } else {
    @SuppressLint("UnspecifiedRegisterReceiverFlag") // the flag exists from Android 13 on
    registerReceiver(receiver, filter)
  }
}
```

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/Visibility.kt`

Android's answer goes to the activity, which may be rebuilt or gone by then. So there are three ways to an answer of 0: there is no activity, the dialog never came up, or our activity is back in front without an answer. Whatever comes after the first answer is ignored.

```kotlin
package com.btgames.bluetooth

import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.content.Intent
import android.os.Handler
import android.os.Looper

/** Android allows 300 s at most. */
private const val VISIBLE_S = 300

/** Android hands over the answer before it resumes our activity, so after this long there is none. */
private const val LOST_AFTER_RESUME_MS = 1000L

/** If our activity was never covered in this time, the dialog did not come up. */
private const val LOST_UNSEEN_MS = 5000L

/** So that a late answer to an old question is not taken for the answer to a new one. */
private const val FIRST_REQUEST_CODE = 0x4200
private const val REQUEST_CODES = 256

/**
 * Android's "make this phone visible" dialog. Every question gets exactly one
 * answer: the ms of visibility, or 0. Everything in here runs on the main thread.
 */
class Visibility(private val events: Events, private val activity: () -> Activity?) {
  private val main = Handler(Looper.getMainLooper())

  /** The question that has no answer yet, or 0. */
  private var pending = 0
  private var covered = false
  private val lost = Runnable { answer(0) }

  /** From any thread. The answer comes as an event. */
  fun ask(run: Int) {
    main.post { show(run) }
  }

  fun onResult(requestCode: Int, resultCode: Int) {
    // Refused is 0, allowed is the number of seconds.
    if (pending != 0 && requestCode == requestCode(pending)) answer(maxOf(0, resultCode) * 1000)
  }

  fun onPause() {
    covered = true
    main.removeCallbacks(lost)
  }

  fun onResume() {
    if (pending != 0 && covered) main.postDelayed(lost, LOST_AFTER_RESUME_MS)
  }

  private fun show(run: Int) {
    if (pending != 0) answer(0) // the newer question replaces it
    pending = run
    covered = false
    val from = activity() ?: return answer(0)
    val question = Intent(BluetoothAdapter.ACTION_REQUEST_DISCOVERABLE)
      .putExtra(BluetoothAdapter.EXTRA_DISCOVERABLE_DURATION, VISIBLE_S)
    try {
      @Suppress("DEPRECATION") // its replacement has to be registered per activity, and is lost with it
      from.startActivityForResult(question, requestCode(run))
      main.postDelayed(lost, LOST_UNSEEN_MS)
    } catch (e: RuntimeException) { // no such dialog on this phone, or no permission
      logLine("visible failed why=${e.javaClass.simpleName}")
      answer(0)
    }
  }

  private fun answer(ms: Int) {
    main.removeCallbacks(lost)
    val run = pending
    pending = 0
    if (run == 0) return
    logLine("visible ms=$ms")
    events.visible(run, ms)
  }

  private fun requestCode(run: Int) = FIRST_REQUEST_CODE + run % REQUEST_CODES
}
```

### The foreground service

For the Play Store it also has to be declared in the Play Console, with its type and the reason for it.

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/LinkService.kt`

It runs from the first connector until the last one is disposed, so also while a host waits in the lobby and between two dials. Android refuses to start it while the app is in the background, for example if the player presses Home right after "Host". The module then tries again when the app comes back to the screen. That second try and the last stop come from two threads, so the module holds a lock around each: otherwise the service, and with it the wake lock, could stay on without a link.

```kotlin
package com.btgames.bluetooth

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.Process

private const val CHANNEL = "link"
private const val NOTIFICATION = 1

/**
 * Keeps the app and its socket alive while the screen is off. It does nothing by
 * itself: that it runs, with its notification, is all Android asks for. The wake
 * lock is a separate matter: without it the CPU may sleep, and the 60 Hz send loop
 * with it, although the service runs.
 */
class LinkService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      show()
      stayAwake()
      running = true
      logLine("service on")
    } catch (e: RuntimeException) {
      // Not allowed now. The game goes on, and BluetoothModule tries again when the app is back on screen.
      logLine("service failed why=${e.javaClass.simpleName}")
      stopSelf(startId) // not if another start is on its way
    }
    return START_NOT_STICKY // without the app there is no link to keep
  }

  /**
   * The player has swiped the app away and expects it to be gone. Without this the
   * process would live on, and with it the room, which would go on dialling. Android
   * closes the socket, the service record and the advert of a process that ends.
   */
  override fun onTaskRemoved(rootIntent: Intent?) {
    logLine("swiped away")
    Process.killProcess(Process.myPid())
  }

  override fun onDestroy() {
    wakeLock?.release()
    wakeLock = null
    running = false
    logLine("service off")
  }

  private fun show() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val name = getString(R.string.bluetooth_link_channel)
      val channel = NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_LOW)
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
    } else {
      startForeground(NOTIFICATION, notification())
    }
  }

  private fun notification(): Notification {
    @Suppress("DEPRECATION") // the one without a channel, for Android 7
    val builder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL)
      else Notification.Builder(this)
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE))
    }
    return builder
      .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
      .setContentTitle(getString(R.string.bluetooth_link_title))
      .setOngoing(true)
      .build()
  }

  @SuppressLint("WakelockTimeout") // it ends with the service, and the service with the last link
  private fun stayAwake() {
    if (wakeLock != null) return
    wakeLock = getSystemService(PowerManager::class.java)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "btgames:link")
      .apply { acquire() }
  }

  companion object {
    /** The service is up and shows its notification. */
    @Volatile
    var running = false
      private set

    /**
     * startService, not startForegroundService: the app is on screen when a player
     * hosts or joins, and the other call crashes the app if the service is stopped
     * again before it could show its notification.
     */
    fun start(context: Context) {
      try {
        context.startService(Intent(context, LinkService::class.java))
      } catch (e: RuntimeException) { // the app is in the background
        logLine("service failed why=${e.javaClass.simpleName}")
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, LinkService::class.java))
    }
  }
}
```

### The module

#### `native/bluetooth/android/src/main/java/com/btgames/bluetooth/BluetoothModule.kt`

```kotlin
package com.btgames.bluetooth

import android.bluetooth.BluetoothAdapter
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicInteger

/** Android's own dial takes about 12 s to give up, and a redial should not wait that long. */
private const val DIAL_LIMIT_MS = 10_000L

/**
 * What transport/bluetooth/BluetoothNearby.ts calls. Every function is a plain
 * synchronous one with numbers, strings and bytes, and there are no events: only
 * that much of an Expo module works on the worker thread. News is fetched instead.
 */
class BluetoothModule : Module() {
  private class Parts(val context: Context, val module: BluetoothModule) {
    val events = Events()
    val radio = Radio(context)
    val links = Links(::logLine)
    val neighbourhood = Neighbourhood(context, radio, events)
    val visibility = Visibility(events) { module.appContext.currentActivity }
  }

  /** Null before OnCreate and after OnDestroy. */
  @Volatile
  private var parts: Parts? = null
  private val lastRun = AtomicInteger(0)

  /**
   * What is wanted of the service, and the call that asks Android for it, go together
   * under this lock. The room's thread wants it on or off, and the main thread tries a
   * refused start again. Without the lock that second try could look, be overtaken by
   * the last "off", and then start a service that nobody stops any more.
   */
  private val serviceLock = Any()

  /** Somebody wants the service, whether or not it could start. Only under `serviceLock`. */
  private var keeping = false

  private val stateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
      logLine("adapter state=$state")
      when (state) {
        BluetoothAdapter.STATE_TURNING_OFF, BluetoothAdapter.STATE_OFF -> {
          // Do not wait for each socket to notice.
          parts?.links?.cutAll("bluetooth off")
          parts?.neighbourhood?.bluetoothOff()
        }
        BluetoothAdapter.STATE_ON -> parts?.neighbourhood?.bluetoothOn()
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("BtgameBluetooth")

    OnCreate {
      val context = requireNotNull(appContext.reactContext).applicationContext
      parts = Parts(context, this@BluetoothModule)
      context.listenFor(IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED), stateReceiver)
    }

    OnDestroy {
      val p = parts
      parts = null
      if (p != null) {
        p.context.unregisterReceiver(stateReceiver)
        p.links.shutdown()
        p.neighbourhood.shutdown()
        // `parts` is null by now, so nobody starts it again after this.
        synchronized(serviceLock) {
          keeping = false
          LinkService.stop(p.context)
        }
      }
    }

    OnActivityEntersForeground {
      parts?.visibility?.onResume()
      // It may have been refused: the player hosted and pressed Home at once.
      synchronized(serviceLock) {
        if (keeping && !LinkService.running) parts?.context?.let(LinkService::start)
      }
    }

    OnActivityEntersBackground {
      parts?.visibility?.onPause()
    }

    OnActivityResult { _, result ->
      parts?.visibility?.onResult(result.requestCode, result.resultCode)
    }

    // Finding each other

    Function("localName") { parts?.radio?.name() }

    Function("advertise") { ticket: ByteArray, nickname: String ->
      val p = parts
      if (p == null) "advertise_failed" else p.neighbourhood.advertise(ticket, nickname)
    }

    Function("stopAdvertising") { parts?.neighbourhood?.stopAdvertising() ?: Unit }

    Function("scan") { newRun { neighbourhood.startScan(it) } }

    Function("discover") { newRun { neighbourhood.startDiscovery(it) } }

    Function("stop") { run: Int -> parts?.neighbourhood?.stop(run) ?: Unit }

    Function("makeVisible") { newRun { visibility.ask(it) } }

    Function("nextEvent") { parts?.events?.next() }

    // Links

    Function("dial") { address: String ->
      val p = parts
      if (p == null) 0 else p.links.start(p.radio.dial(address), DIAL_LIMIT_MS)
    }

    Function("listen") {
      val p = parts
      if (p == null) 0 else p.links.start(p.radio.listen(), 0)
    }

    Function("linkStatus") { id: Int -> parts?.links?.status(id) ?: 0 }

    Function("linkRead") { id: Int -> parts?.links?.read(id) }

    Function("linkSend") { id: Int, bytes: ByteArray -> parts?.links?.send(id, bytes) ?: false }

    Function("linkClose") { id: Int -> parts?.links?.close(id) ?: Unit }

    /** On from the first link a player wants until the last one is given up, also between two dials. */
    Function("keepAlive") { on: Boolean ->
      synchronized(serviceLock) {
        keeping = on
        parts?.context?.let { if (on) LinkService.start(it) else LinkService.stop(it) } ?: Unit
      }
    }
  }

  /** A number for a scan, a sweep or a question. Never used twice, and never 0. */
  private fun newRun(start: Parts.(Int) -> Unit): Int {
    val run = lastRun.incrementAndGet()
    parts?.start(run)
    return run
  }
}
```

## Part B: the TypeScript side

#### `transport/bluetooth/BluetoothNearby.ts`

The adapter. All promises about silence are kept here, because everything it says is said on the room's own thread: once `open()`, `dispose()` or a stop has returned, there is nothing left that could still call back.

All of it runs in a timer's callback, and no error may leave that. In a debug build Worklets catches it. In a release build it does not (`WorkletRuntime.cpp`: the `catch` is inside `#ifndef NDEBUG`), and the app would end. So every question is guarded, and the error goes to `ShellHost.report`.

```ts
import type { Nearby, NearbyError, NearbyErrorKind, PeerConnector } from '../Nearby';
import { err, OK_VOID, type Result } from '../result';
import type { Transport, TransportError, TransportState, Unsubscribe } from '../Transport';

/**
 * The functions of the native module (BluetoothModule.kt). All of them return at
 * once, and none of them calls back: only that much of an Expo module works on the
 * worker thread. So this side asks for news, and the native side keeps it until then.
 */
export type BluetoothFunctions = {
  localName(): string | null;
  /**
   * Returns a NearbyErrorKind, or null when the advert is on the air. Either way it
   * is wanted from now on: whenever Bluetooth goes on, it goes on the air by itself,
   * until stopAdvertising().
   */
  advertise(advert: Uint8Array, nickname: string): string | null;
  stopAdvertising(): void;
  /** These three return the number of the run, under which its events come. */
  scan(): number;
  discover(): number;
  makeVisible(): number;
  /** Stops a scan or a discovery. */
  stop(run: number): void;
  /** The oldest event nobody has fetched, or null. Events.kt describes the format. */
  nextEvent(): string | null;
  /** These two return the number of the link. */
  dial(address: string): number;
  listen(): number;
  /** The bits below. 0 for a link that is unknown. */
  linkStatus(link: number): number;
  /** Everything received since the last call, or null. */
  linkRead(link: number): Uint8Array | null;
  /** False while a write is in flight. Copies the bytes. */
  linkSend(link: number, bytes: Uint8Array): boolean;
  linkClose(link: number): void;
  /** Keeps the app running while the screen is off. */
  keepAlive(on: boolean): void;
};

/** `after` of the room's own timer, so that everything stays on its thread. */
export type PollTimer = { after(delayMs: number, fn: () => void): number };

/**
 * How often we ask while bytes may come. A packet waits for the next question, so
 * this adds up to 4 ms to its way.
 */
export const POLL_LINK_MS = 4;
/** While we only wait for an advert, a caller or an answer. */
export const POLL_IDLE_MS = 50;

// LinkBits in Link.kt
const ALIVE = 1;
const CONNECTED = 2;
const WRITABLE = 4;
const READABLE = 8;

/** The number of no link. */
const NO_LINK = 0;
/** Far above any frame, as in FakeTransport. A bigger write is a mistake above us. */
const MAX_WRITE = 1024;

const CONNECT_FAILED: TransportError = { kind: 'connect_failed' };
const LINK_LOST: TransportError = { kind: 'link_lost' };
const E_CONNECT_FAILED = err(CONNECT_FAILED);
const E_NOT_CONNECTED = err<TransportError>({ kind: 'not_connected' });
const E_ALREADY = err<TransportError>({ kind: 'already_connected' });
const E_PENDING = err<TransportError>({ kind: 'write_pending' });
const E_TOO_LARGE = err<TransportError>({ kind: 'too_large' });

const ERROR_KINDS: readonly NearbyErrorKind[] = [
  'bluetooth_off',
  'permission_denied',
  'unsupported',
  'advertise_failed',
  'scan_failed',
];

/** What a scan, a discovery or a question does with its events. It removes itself after the last one. */
type OnEvent = (kind: string, text: string) => void;

/** The one timer behind all of it. It only runs while somebody waits for something. */
class Poller {
  private readonly links: BluetoothTransport[] = [];
  private readonly runs = new Map<number, OnEvent>();
  private waiting = false;
  /** Bound once, so that polling allocates nothing of ours. */
  private readonly fire = () => {
    this.waiting = false;
    // Nothing may get out of here. This is a timer's callback on the worker, and in a
    // release build Worklets lets an error in one end the app. One by one, so that an
    // error in one link costs no other its bytes.
    try {
      this.fetchEvents();
    } catch (e) {
      this.onError(e);
    }
    // Backwards: links may leave the list meanwhile.
    for (let i = this.links.length - 1; i >= 0; i--) {
      try {
        this.links[i]?.poll();
      } catch (e) {
        this.onError(e);
      }
    }
    this.schedule();
  };

  constructor(
    private readonly bt: BluetoothFunctions,
    private readonly timer: PollTimer,
    private readonly onError: (e: unknown) => void
  ) {}

  addLink(link: BluetoothTransport): void {
    this.links.push(link);
    this.schedule();
  }

  /** Only for a link that was added and not removed since. */
  removeLink(link: BluetoothTransport): void {
    this.links.splice(this.links.indexOf(link), 1);
  }

  addRun(id: number, onEvent: OnEvent): void {
    this.runs.set(id, onEvent);
    this.schedule();
  }

  removeRun(id: number): void {
    this.runs.delete(id);
  }

  private schedule(): void {
    if (this.waiting || (this.links.length === 0 && this.runs.size === 0)) return;
    this.waiting = true;
    let delay = POLL_IDLE_MS;
    for (let i = 0; i < this.links.length; i++) if (this.links[i]!.state() === 'connected') delay = POLL_LINK_MS;
    this.timer.after(delay, this.fire);
  }

  private fetchEvents(): void {
    if (this.runs.size === 0) return;
    for (let event = this.bt.nextEvent(); event; event = this.bt.nextEvent()) {
      const [id, rest] = cut(event);
      const [kind, text] = cut(rest);
      // Unknown: a run that was stopped while this event was waiting.
      this.runs.get(Number(id))?.(kind, text);
    }
  }
}

/** One connection attempt, and the connection that comes of it. */
class BluetoothTransport implements Transport {
  private st: TransportState = 'idle';
  private retired = false;
  private link = NO_LINK;
  /** A write went out, and nobody has heard yet that the next one may go. */
  private wrote = false;
  // Replaced on every change and never altered, so that telling them needs no copy.
  private receivers: readonly ((chunk: Uint8Array) => void)[] = [];
  private stateListeners: readonly ((s: TransportState, e?: TransportError) => void)[] = [];
  private writableListeners: readonly (() => void)[] = [];

  constructor(
    private readonly bt: BluetoothFunctions,
    private readonly poller: Poller,
    /** Starts the radio and returns the link's number, or NO_LINK if it must stay silent. */
    private readonly begin: () => number
  ) {}

  connect(): Result<void, TransportError> {
    if (this.retired) return E_CONNECT_FAILED;
    if (this.isOpen()) return E_ALREADY;
    this.link = this.begin();
    this.wrote = false;
    this.poller.addLink(this);
    this.move('connecting');
    return OK_VOID;
  }

  disconnect(): void {
    if (!this.isOpen()) return;
    this.letGo();
    this.move('disconnected');
  }

  /** Replaced or disposed: close without another word to whoever still holds it. */
  retire(): void {
    this.retired = true;
    this.disconnect();
  }

  send(bytes: Uint8Array): Result<void, TransportError> {
    if (this.st !== 'connected') return E_NOT_CONNECTED;
    if (bytes.length > MAX_WRITE) return E_TOO_LARGE;
    if (this.bt.linkSend(this.link, bytes)) {
      this.wrote = true;
      return OK_VOID;
    }
    // If it was refused because the link has just ended, the next poll will say so.
    return (this.bt.linkStatus(this.link) & ALIVE) === 0 ? E_NOT_CONNECTED : E_PENDING;
  }

  isWritable(): boolean {
    return this.st === 'connected' && (this.bt.linkStatus(this.link) & WRITABLE) !== 0;
  }

  state(): TransportState {
    return this.st;
  }

  onReceive(cb: (chunk: Uint8Array) => void): Unsubscribe {
    this.receivers = [...this.receivers, cb];
    return () => {
      this.receivers = this.receivers.filter((x) => x !== cb);
    };
  }

  onStateChange(cb: (s: TransportState, e?: TransportError) => void): Unsubscribe {
    this.stateListeners = [...this.stateListeners, cb];
    return () => {
      this.stateListeners = this.stateListeners.filter((x) => x !== cb);
    };
  }

  onWritable(cb: () => void): Unsubscribe {
    this.writableListeners = [...this.writableListeners, cb];
    return () => {
      this.writableListeners = this.writableListeners.filter((x) => x !== cb);
    };
  }

  /**
   * In this order: connected, the bytes, writable, the end. So a friend who says
   * goodbye and hangs up at once is still heard. Every callback may close or replace
   * this transport, and then the rest is not ours to tell.
   */
  poll(): void {
    const link = this.link;
    const bits = link === NO_LINK ? 0 : this.bt.linkStatus(link);

    if ((bits & CONNECTED) !== 0 && this.st === 'connecting') {
      this.move('connected');
      if (this.hasMovedOn(link)) return;
    }
    if ((bits & READABLE) !== 0) {
      const chunk = this.bt.linkRead(link);
      if (chunk) {
        for (const cb of this.receivers) {
          cb(chunk);
          if (this.hasMovedOn(link)) return;
        }
      }
    }
    if ((bits & WRITABLE) !== 0 && this.wrote) {
      this.wrote = false;
      for (const cb of this.writableListeners) {
        cb();
        if (this.hasMovedOn(link)) return;
      }
    }
    // Not while something is left to read: the next poll will fetch it.
    if ((bits & (ALIVE | READABLE)) === 0) {
      const error = this.st === 'connected' ? LINK_LOST : CONNECT_FAILED;
      this.letGo();
      this.move('disconnected', error);
    }
  }

  private hasMovedOn(link: number): boolean {
    return this.link !== link || !this.isOpen();
  }

  private isOpen(): boolean {
    return this.st === 'connecting' || this.st === 'connected';
  }

  private letGo(): void {
    this.poller.removeLink(this);
    if (this.link !== NO_LINK) this.bt.linkClose(this.link);
    this.link = NO_LINK;
  }

  private move(s: TransportState, e?: TransportError): void {
    this.st = s;
    for (const cb of this.stateListeners) {
      if (this.st !== s || this.retired) return;
      cb(s, e);
    }
  }
}

/**
 * The real radio behind Nearby. Runs on the worker or on the JS thread, whichever made it.
 *
 * `onError` gets whatever a callback, or the native module, throws while we ask for
 * news. The same error may come with every question, up to 250 times a second, so it
 * has to sort out repetitions before it logs or crosses threads. It must not throw.
 */
export function createBluetoothNearby(bt: BluetoothFunctions, timer: PollTimer, onError: (e: unknown) => void): Nearby {
  const poller = new Poller(bt, timer, onError);
  let connectors = 0;

  const connector = (begin: () => number): PeerConnector => {
    let current: BluetoothTransport | null = null;
    let disposed = false;
    if (connectors++ === 0) bt.keepAlive(true);
    const drop = () => {
      current?.retire();
      current = null;
    };
    return {
      open: () => {
        drop();
        current = new BluetoothTransport(bt, poller, disposed ? () => NO_LINK : begin);
        return current;
      },
      dispose: () => {
        drop();
        if (disposed) return;
        disposed = true;
        if (--connectors === 0) bt.keepAlive(false);
      },
    };
  };

  /** A scan or a discovery, until it ends or the caller has had enough. */
  const search = (run: number, onFound: (text: string) => void, onEnd: (e?: NearbyError) => void): Unsubscribe => {
    poller.addRun(run, (kind, text) => {
      if (kind !== 'end') return onFound(text);
      poller.removeRun(run);
      onEnd(text === '' ? undefined : { kind: errorKind(text, 'scan_failed') });
    });
    return () => {
      poller.removeRun(run);
      bt.stop(run);
    };
  };

  return {
    localName: () => bt.localName(),

    advertise: (ad) => {
      const error = bt.advertise(ad.advert, ad.nickname);
      return error === null ? OK_VOID : err({ kind: errorKind(error, 'advertise_failed') });
    },

    stopAdvertising: () => bt.stopAdvertising(),

    scan: (onAd, onError) =>
      search(
        bt.scan(),
        (text) => {
          const [hex, nickname] = cut(text);
          onAd({ advert: fromHex(hex), nickname });
        },
        // A scan has no end of its own, so one without a reason is a failure too.
        (e) => onError(e ?? { kind: 'scan_failed' })
      ),

    discover: (onDevice, onDone) =>
      search(
        bt.discover(),
        (text) => {
          const [address, name] = cut(text);
          onDevice({ name, address });
        },
        onDone
      ),

    listen: () => connector(() => bt.listen()),

    dial: (address) => connector(() => bt.dial(address)),

    makeVisible: (onResult) => {
      const run = bt.makeVisible();
      poller.addRun(run, (_kind, text) => {
        poller.removeRun(run);
        onResult(Number(text));
      });
    },
  };
}

/** The first word, and everything behind the space after it. */
function cut(s: string): [string, string] {
  const i = s.indexOf(' ');
  return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)];
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return bytes;
}

function errorKind(text: string, otherwise: NearbyErrorKind): NearbyErrorKind {
  return ERROR_KINDS.find((kind) => kind === text) ?? otherwise;
}
```

#### `ui/shell/phone.ts`

```ts
import { requireOptionalNativeModule } from 'expo';

import type { BluetoothFunctions } from '../../transport/bluetooth/BluetoothNearby';
import { mmkvStorage } from '../settings/mmkvStorage';
import { loadClientId } from '../settings/settings';
import { SIMULATED, type Phone } from './world';

/** Call it on the JS thread. The result may be handed to the worker. Null while the friend is simulated. */
export function readPhone(): Phone | null {
  if (SIMULATED) return null;
  const m = requireOptionalNativeModule<BluetoothFunctions>('BtgameBluetooth');
  if (m === null) throw new Error('BtgameBluetooth is missing from this build of the app. Build and install it again.');
  return {
    clientId: loadClientId(mmkvStorage(), Math.random),
    // One by one: the module itself cannot go to another thread, its functions can.
    bluetooth: {
      localName: m.localName,
      advertise: m.advertise,
      stopAdvertising: m.stopAdvertising,
      scan: m.scan,
      discover: m.discover,
      makeVisible: m.makeVisible,
      stop: m.stop,
      nextEvent: m.nextEvent,
      dial: m.dial,
      listen: m.listen,
      linkStatus: m.linkStatus,
      linkRead: m.linkRead,
      linkSend: m.linkSend,
      linkClose: m.linkClose,
      keepAlive: m.keepAlive,
    },
  };
}
```

#### `ui/shell/world.ts`

```diff
--- a/ui/shell/world.ts
+++ b/ui/shell/world.ts
@@ -1,15 +1,31 @@
+import { createBluetoothNearby, type BluetoothFunctions } from '../../transport/bluetooth/BluetoothNearby';
+import { realTimer } from '../demo/realTimer';
 import type { ShellWorld } from './shellTypes';
 import { createSimulatedWorld } from './simulatedFriend';
 
 /**
- * The one place that decides whether the friend is real. To be replaced, both
- * together, when the native Bluetooth module exists. The screens need to know
- * before the first view arrives: the app does not declare the Bluetooth
- * permissions yet, and Android refuses an undeclared one for good.
+ * The one switch that decides whether the friend is real. The screens need to know
+ * before the first view arrives: only a real friend takes Bluetooth permissions.
  */
-export const SIMULATED = true;
+export const SIMULATED: boolean = true;
 
-/** Runs on the worker, so it must not load React Native or Expo. */
-export function createWorld(seed: number): ShellWorld {
-  return createSimulatedWorld(seed, 'typical');
+/** What only the JS thread can look up (phone.ts), and the thread the room runs on needs. */
+export type Phone = { readonly bluetooth: BluetoothFunctions; readonly clientId: number };
+
+/**
+ * Runs on the worker, so it must not load React Native or Expo. Without a phone the
+ * friend is simulated. `onError` gets what goes wrong in the real radio's own timer,
+ * where no ShellHost is around to catch it.
+ */
+export function createWorld(seed: number, phone: Phone | null, onError: (e: unknown) => void): ShellWorld {
+  if (phone === null) return createSimulatedWorld(seed, 'typical');
+  return {
+    nearby: createBluetoothNearby(phone.bluetooth, realTimer, onError),
+    timer: realTimer,
+    // The seed comes from the JS thread, in case Math.random starts the same on every worker.
+    entropy: () => (Math.floor(Math.random() * 0x100000000) ^ seed) >>> 0,
+    clientId: phone.clientId,
+    simulated: false,
+    pace: () => {}, // real time moves on by itself
+  };
 }
```

In step 4, and not before:

```
-export const SIMULATED: boolean = true;
+export const SIMULATED: boolean = false;
```

#### `ui/shell/shellHost.ts`

Three small changes. None needs a change to `Nearby`.

- `report` is public, so that errors from the adapter's timer end up in the same `BTGAME_ERROR` log. It writes each error once per game and at most 20, before anything crosses a thread. An error that comes 250 times a second is one line.
- A game that could not start takes its advert back.
- While the phone counts as visible and no friend is there, it asks once a second whether Bluetooth is still on: `localName()` is null when it is off. If so, "Make visible" is offered again. Android's dialog also switches Bluetooth on.

Two limits. Bluetooth that is off only for a short time may go unnoticed, and the screen then says "visible" for up to 5 minutes too long. For a host that is still alone, short means less than a second. With a friend in the room it is longer: the phone looks only from "Hold on…" on, which is after 2 s of silence, so Bluetooth that is back on by then was never seen to be off. And that a restart ends the visibility is an assumption: step 20 shows it. To get rid of both, `Nearby` would need a callback such as `onVisibilityLost`. The module hears of every restart already and could call it. (Android's `ACTION_SCAN_MODE_CHANGED` would tell the visibility itself, but needs `BLUETOOTH_SCAN`, which a host is not asked for.) That is a change of the interface, so it is left for you to decide after step 20.

```diff
--- a/ui/shell/shellHost.ts
+++ b/ui/shell/shellHost.ts
@@ -15,6 +15,8 @@ import type { ShellCommand, ShellPorts, ShellView, ShellWorld } from './shellTyp
 
 /** A host that has not been heard for this long leaves the list. */
 export const HOST_GONE_MS = 5000;
+/** How often a phone that can be found, and has no friend right now, looks whether Bluetooth is still on. */
+export const BLUETOOTH_CHECK_MS = 1000;
 /**
  * Most games on the list. Anyone in range can send adverts, also with a new code
  * each time. The games on the list stay, or a flood would push the friend's off it.
@@ -69,6 +71,7 @@ export class ShellHost {
   private advertising = false;
   private visible: ShellView['visible'] = 'no';
   private visibleUntil = 0;
+  private bluetoothCheckAt = 0;
   /** Number of the latest request to be visible. The answer to an older one is ignored. */
   private asked = 0;
 
@@ -211,7 +214,10 @@ export class ShellHost {
     const ticket = { code: newJoinCode(entropy), nameHash: hashName(name) };
     const ad = { advert: encodeAdvert(ticket), nickname: cutNickname(this.nickname) };
     const r = nearby.advertise(ad);
-    if (!r.ok) return this.fail(r.error.kind);
+    if (!r.ok) {
+      nearby.stopAdvertising(); // the real one would try again once Bluetooth is on
+      return this.fail(r.error.kind);
+    }
     this.advertising = true;
     this.ad = ad;
     this.ticket = ticket;
@@ -440,13 +446,30 @@ export class ShellHost {
     if (this.ad === null) return;
     // Also while the friend is missing: if its app restarted, it no longer knows our address.
     this.setAdvertising(stage === 'connecting' || link === 'reconnecting' || link === 'gave_up');
-    if (this.visible === 'yes' && this.world.timer.now() >= this.visibleUntil) this.visible = 'no';
+    this.followVisible(stage === 'connecting' || link !== 'ok');
+  }
+
+  /**
+   * Bluetooth going off probably ends the time in which others can find the phone,
+   * and Nearby does not tell. But the phone has no name then. An offer to become
+   * visible again that was not needed does less harm than a wait for nobody.
+   */
+  private followVisible(alone: boolean): void {
+    if (this.visible !== 'yes') return;
+    const now = this.world.timer.now();
+    // Not while the friend is there: it is a question to Android, on the thread that sends.
+    if (alone && now >= this.bluetoothCheckAt) {
+      this.bluetoothCheckAt = now + BLUETOOTH_CHECK_MS;
+      if (this.world.nearby.localName() === null) this.visibleUntil = now;
+    }
+    if (now >= this.visibleUntil) this.visible = 'no';
   }
 
   private setAdvertising(on: boolean): void {
     if (on === this.advertising) return;
     this.advertising = on;
-    // An error does not matter here: a friend who still has its room dials without the advert.
+    // An error does not matter here: a friend who still has its room dials without the
+    // advert, and once Bluetooth is on the advert comes by itself.
     if (on) this.world.nearby.advertise(this.ad!);
     else this.world.nearby.stopAdvertising();
   }
@@ -545,8 +568,11 @@ export class ShellHost {
     return this.match?.kind === 'realtime' ? this.match.ctl.stats() : { rollbacks: 0, tick: this.loop.tick() };
   }
 
-  /** Once per error: the kind that comes back on every tick must not fill the log. */
-  private report(e: unknown): void {
+  /**
+   * Once per error: the kind that comes back on every tick must not fill the log.
+   * Public for the real radio, which calls back from a timer of its own.
+   */
+  report(e: unknown): void {
     const text = String(e).replace(/\s+/g, ' ');
     if (this.errors.has(text) || this.errors.size >= MAX_ERRORS) return;
     this.errors.add(text);
```

#### `ui/worker/shellClient.ts`

```diff
--- a/ui/worker/shellClient.ts
+++ b/ui/worker/shellClient.ts
@@ -10,9 +10,10 @@ import {
 import type { PongThread } from '../demo/pongHost';
 import { logMetric } from '../hud/logMetric';
 import { NO_FINGER, NO_FRAME } from '../pong/field';
+import { readPhone } from '../shell/phone';
 import { ShellHost } from '../shell/shellHost';
 import type { ShellCommand, ShellView } from '../shell/shellTypes';
-import { createWorld } from '../shell/world';
+import { createWorld, type Phone } from '../shell/world';
 import { sendCommand, startShellMatch, stopShell } from './shellWorker';
 
 /** The shell as the screens see it, whichever thread it is on. */
@@ -46,7 +47,8 @@ export function startShell(events: ShellEvents, thread: PongThread = 'worker'):
   };
   const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0 || 1;
   const run = thread === 'worker' ? runOnWorker : runOnJs;
-  const shell = run(seed, frame, finger, onView);
+  // Here and not on the worker: only the JS thread can look up a native module.
+  const shell = run(seed, readPhone(), frame, finger, onView);
   return {
     frame,
     // Outside the field to the left would be negative, and NO_FINGER is -1.
@@ -62,7 +64,7 @@ export function startShell(events: ShellEvents, thread: PongThread = 'worker'):
 type Shell = Pick<ShellClient, 'send' | 'dispose'>;
 type Slot = FixedSynchronizable<number>;
 
-function runOnWorker(seed: number, frame: Slot, finger: Slot, onView: ShellEvents['onView']): Shell {
+function runOnWorker(seed: number, phone: Phone | null, frame: Slot, finger: Slot, onView: ShellEvents['onView']): Shell {
   worker ??= createWorkletRuntime({ name: 'shell' });
   const w = worker;
   // A local, so the worker gets a reference to call back, not its own copy of a
@@ -70,7 +72,7 @@ function runOnWorker(seed: number, frame: Slot, finger: Slot, onView: ShellEvent
   const onLog = logMetric;
   scheduleOnRuntime(w, () => {
     'worklet';
-    startShellMatch(seed, {
+    startShellMatch(seed, phone, {
       readFinger: () => finger.getDirty(),
       showFrame: (code) => frame.setDirty(code),
       onView: (v) => scheduleOnRN(onView, v),
@@ -92,8 +94,8 @@ function runOnWorker(seed: number, frame: Slot, finger: Slot, onView: ShellEvent
 }
 
 /** One step per displayed frame, on the JS thread. For a radio that cannot be reached from a worker. */
-function runOnJs(seed: number, frame: Slot, finger: Slot, onView: ShellEvents['onView']): Shell {
-  const host = new ShellHost(createWorld(seed), {
+function runOnJs(seed: number, phone: Phone | null, frame: Slot, finger: Slot, onView: ShellEvents['onView']): Shell {
+  const host: ShellHost = new ShellHost(createWorld(seed, phone, (e) => host.report(e)), {
     readFinger: () => finger.getDirty(),
     showFrame: (code) => frame.setDirty(code),
     onView,
```

#### `ui/worker/shellWorker.ts`

```diff
--- a/ui/worker/shellWorker.ts
+++ b/ui/worker/shellWorker.ts
@@ -2,7 +2,7 @@ import { runPongLoop } from '../demo/pongHost';
 import { realTimer } from '../demo/realTimer';
 import { ShellHost } from '../shell/shellHost';
 import type { ShellCommand, ShellPorts } from '../shell/shellTypes';
-import { createWorld } from '../shell/world';
+import { createWorld, type Phone } from '../shell/world';
 
 /**
  * Runs on the worker. Modules are loaded once per runtime, so this `host` is
@@ -12,10 +12,11 @@ let stop: (() => void) | null = null;
 let host: ShellHost | null = null;
 
 /** Start the shell, ending the one before it. */
-export function startShellMatch(seed: number, ports: ShellPorts): void {
+export function startShellMatch(seed: number, phone: Phone | null, ports: ShellPorts): void {
   stopShell();
-  host = new ShellHost(createWorld(seed), ports);
-  stop = runPongLoop(host, realTimer);
+  const h: ShellHost = new ShellHost(createWorld(seed, phone, (e) => h.report(e)), ports);
+  host = h;
+  stop = runPongLoop(h, realTimer);
 }
 
 export function sendCommand(c: ShellCommand): void {
```

#### `docs/wire-format.md`

The frames do not change, so the protocol version does not either. This only writes down how the advert travels.

```diff
--- a/docs/wire-format.md
+++ b/docs/wire-format.md
@@ -475,6 +475,10 @@ offset  size  field
 5       4     nameHash  u32, big-endian
 ```
 
+It travels as BLE service data under `SERVICE_UUID` (`native/constants.kt`). The
+scan response carries the nickname in UTF-8 as service data under `NICKNAME_UUID`,
+cut to 13 bytes between two characters. It is for the list of games only.
+
 QR text: `BTGAME1:<code>:<nameHash, 8 lowercase hex digits>`, for example
 `BTGAME1:K7QM:0a0b0c0d`.
 
```

### Tests

#### `transport/fake/fakeBluetooth.ts`

```ts
import type { BluetoothFunctions } from '../bluetooth/BluetoothNearby';
import { Xorshift32 } from './prng';
import type { VirtualScheduler } from './scheduler';

// LinkBits in Link.kt
const ALIVE = 1;
const CONNECTED = 2;
const WRITABLE = 4;
const READABLE = 8;

const CONNECT_MS = 200;
const WRITE_MS = 2;
const AIR_MS = 15;
const ADVERT_MS = 100;
const SWEEP_MS = 1_000;

type Link = { alive: boolean; connected: boolean; writing: boolean; inbox: number[]; peer: Link | null };

/**
 * The native module of two phones next to each other, by its contract in
 * BluetoothFunctions. It is not a model of a radio: it is there to test the code
 * that calls the module. What arrives is cut at random, as RFCOMM may do it.
 */
export class FakeBluetoothAir {
  readonly phones: FakeBluetooth[] = [];
  readonly rng: Xorshift32;

  constructor(
    readonly sched: VirtualScheduler,
    seed: number
  ) {
    this.rng = new Xorshift32(seed);
  }

  phone(name: string, address: string): FakeBluetooth {
    const phone = new FakeBluetooth(this, name, address);
    this.phones.push(phone);
    return phone;
  }
}

export class FakeBluetooth implements BluetoothFunctions {
  /** Whether the app is kept running with the screen off. */
  kept = false;
  /** Runs that were stopped, links that were closed. */
  readonly stopped: number[] = [];
  /** What the next questions are answered with. */
  visibleMs = 300_000;
  private on = true;
  /** Wanted, so it is still here after Bluetooth was off. */
  private ad: string | null = null;
  private waiting: Link | null = null;
  private lastId = 0;
  private readonly events: string[] = [];
  private readonly links = new Map<number, Link>();

  constructor(
    private readonly air: FakeBluetoothAir,
    private readonly name: string,
    private readonly address: string
  ) {}

  /** The player switches Bluetooth. Links and the advert follow; a scan or a sweep that is running does not. */
  power(on: boolean): void {
    this.on = on;
    if (!on) this.cutAll();
  }

  /** All links break, for example because the friend is out of range. */
  cutAll(): void {
    for (const link of this.links.values()) this.end(link);
  }

  push(event: string): void {
    this.events.push(event);
  }

  localName(): string | null {
    return this.on ? this.name : null;
  }

  /** What others hear of us. */
  onAir(): string | null {
    return this.on ? this.ad : null;
  }

  advertise(advert: Uint8Array, nickname: string): string | null {
    this.ad = `${Array.from(advert, (b) => b.toString(16).padStart(2, '0')).join('')} ${nickname}`;
    return this.on ? null : 'bluetooth_off';
  }

  stopAdvertising(): void {
    this.ad = null;
  }

  scan(): number {
    const run = ++this.lastId;
    const look = () => {
      if (this.stopped.includes(run)) return;
      for (const p of this.air.phones) if (p !== this && p.onAir() !== null) this.push(`${run} ad ${p.onAir()}`);
      this.air.sched.after(ADVERT_MS, look);
    };
    look();
    return run;
  }

  discover(): number {
    const run = ++this.lastId;
    for (const p of this.air.phones) if (p !== this) this.push(`${run} device ${p.address} ${p.name}`);
    this.air.sched.after(SWEEP_MS, () => this.push(`${run} end`));
    return run;
  }

  makeVisible(): number {
    const run = ++this.lastId;
    this.push(`${run} visible ${this.visibleMs}`);
    return run;
  }

  stop(run: number): void {
    this.stopped.push(run);
  }

  nextEvent(): string | null {
    return this.events.shift() ?? null;
  }

  dial(address: string): number {
    const mine = this.newLink();
    this.air.sched.after(CONNECT_MS, () => {
      const host = this.air.phones.find((p) => p.address === address);
      const theirs = host?.waiting;
      if (!host || !theirs?.alive || !mine.link.alive) return this.end(mine.link);
      host.waiting = null;
      mine.link.peer = theirs;
      theirs.peer = mine.link;
      mine.link.connected = theirs.connected = true;
    });
    return mine.id;
  }

  listen(): number {
    const { id, link } = this.newLink();
    this.waiting = link;
    if (!this.on) this.end(link);
    return id;
  }

  linkStatus(id: number): number {
    const { alive, connected, writing, inbox } = this.links.get(id)!;
    return (
      (alive ? ALIVE : 0) |
      (connected ? CONNECTED : 0) |
      (alive && connected && !writing ? WRITABLE : 0) |
      (inbox.length > 0 ? READABLE : 0)
    );
  }

  /** Only asked when there is something. The real one returns all of it; a part may come later there too. */
  linkRead(id: number): Uint8Array | null {
    const { inbox } = this.links.get(id)!;
    return Uint8Array.from(inbox.splice(0, 1 + (this.air.rng.nextU32() % inbox.length)));
  }

  linkSend(id: number, bytes: Uint8Array): boolean {
    if ((this.linkStatus(id) & WRITABLE) === 0) return false;
    const link = this.links.get(id)!;
    const copy = Array.from(bytes);
    link.writing = true;
    this.air.sched.after(WRITE_MS, () => {
      link.writing = false;
    });
    this.air.sched.after(AIR_MS, () => link.peer?.inbox.push(...copy));
    return true;
  }

  linkClose(id: number): void {
    this.stopped.push(id);
    this.end(this.links.get(id)!);
    this.links.delete(id);
  }

  keepAlive(on: boolean): void {
    this.kept = on;
  }

  private newLink(): { id: number; link: Link } {
    const link: Link = { alive: true, connected: false, writing: false, inbox: [], peer: null };
    const id = ++this.lastId;
    this.links.set(id, link);
    return { id, link };
  }

  /** The other side notices once everything sent before has arrived. */
  private end(link: Link): void {
    link.alive = false;
    const { peer } = link;
    this.air.sched.after(AIR_MS, () => {
      if (peer) peer.alive = false;
    });
  }
}
```

#### `transport/__tests__/BluetoothNearby.test.ts`

```ts
import { describe, expect, it } from 'vitest';

import { createBluetoothNearby } from '../bluetooth/BluetoothNearby';
import { FakeBluetoothAir } from '../fake/fakeBluetooth';
import { VirtualScheduler } from '../fake/scheduler';
import type { ClassicDevice, NearbyError, PeerConnector, RawAd } from '../Nearby';
import type { Transport } from '../Transport';

/** Unless a test expects errors, one must fail it. */
const FAIL = (e: unknown) => {
  throw e;
};

function setup(seed = 1, onError: (e: unknown) => void = FAIL) {
  const sched = new VirtualScheduler();
  const air = new FakeBluetoothAir(sched, seed);
  const phone = (name: string, address: string) => {
    const bt = air.phone(name, address);
    return { bt, nearby: createBluetoothNearby(bt, sched, onError) };
  };
  return { sched, host: phone("Ayşe's phone", '00:00:00:00:00:0A'), guest: phone('Ali', '00:00:00:00:00:0B') };
}

/** Everything a transport says, in order. */
function listenTo(t: Transport) {
  const heard: string[] = [];
  const bytes: number[] = [];
  t.onStateChange((s, e) => heard.push(e ? `${s} ${e.kind}` : s));
  t.onReceive((chunk) => {
    if (heard.at(-1) !== 'bytes') heard.push('bytes');
    bytes.push(...chunk);
  });
  return { heard, bytes };
}

function open(c: PeerConnector) {
  const t = c.open();
  return { t, ...listenTo(t) };
}

/** Both sides connected. */
function connected(seed?: number, onError?: (e: unknown) => void) {
  const s = setup(seed, onError);
  const hostSide = s.host.nearby.listen();
  const guestSide = s.guest.nearby.dial('00:00:00:00:00:0A');
  const h = open(hostSide);
  const g = open(guestSide);
  h.t.connect();
  g.t.connect();
  s.sched.advanceBy(300);
  expect([h.t.state(), g.t.state()]).toEqual(['connected', 'connected']);
  return { ...s, hostSide, guestSide, h, g };
}

describe('links', () => {
  it('carries bytes in order, however they are cut, one write at a time', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { sched, h, g } = connected(seed);
      const sent: number[] = [];
      const buf = new Uint8Array(30);
      let writable = 0;
      g.t.onWritable(() => writable++);
      for (let i = 0; i < 50; i++) {
        buf.fill(i);
        expect(g.t.send(buf).ok).toBe(true);
        sent.push(...buf);
        // In flight: refused, not replaced and not queued.
        buf.fill(255);
        expect(g.t.isWritable()).toBe(false);
        expect(g.t.send(buf)).toEqual({ ok: false, error: { kind: 'write_pending' } });
        sched.advanceBy(10);
        expect(writable).toBe(i + 1);
      }
      sched.advanceBy(1000);
      expect(h.bytes).toEqual(sent);
    }
  });

  it('delivers the last bytes before it reports the end', () => {
    const { sched, h, g, guestSide } = connected();
    g.t.send(Uint8Array.of(1, 2, 3));
    guestSide.dispose();
    sched.advanceBy(100);
    expect(h.heard).toEqual(['connecting', 'connected', 'bytes', 'disconnected link_lost']);
    expect(h.bytes).toEqual([1, 2, 3]);
    expect(h.t.send(Uint8Array.of(1))).toEqual({ ok: false, error: { kind: 'not_connected' } });
  });

  it('reports a dial that gets nowhere, and can be opened again', () => {
    const { sched, host, guest } = setup();
    const dial = guest.nearby.dial('00:00:00:00:00:0A');
    const first = open(dial);
    first.t.connect();
    expect(first.t.connect()).toEqual({ ok: false, error: { kind: 'already_connected' } });
    sched.advanceBy(300);
    expect(first.heard).toEqual(['connecting', 'disconnected connect_failed']);
    host.nearby.listen().open().connect();
    const second = open(dial);
    second.t.connect();
    sched.advanceBy(300);
    expect(second.heard).toEqual(['connecting', 'connected']);
  });

  it('lets a listener wait for ever', () => {
    const { sched, host } = setup();
    const { t, heard } = open(host.nearby.listen());
    t.connect();
    sched.advanceBy(3_600_000);
    expect(heard).toEqual(['connecting']);
  });

  it('says nothing after open() or dispose(), and closes the link', () => {
    const { sched, host, h, g, hostSide } = connected();
    g.t.send(Uint8Array.of(1, 2, 3));
    const before = host.bt.stopped.length;
    hostSide.open();
    sched.advanceBy(1000);
    expect(h.heard).toEqual(['connecting', 'connected']);
    expect(h.t.connect().ok).toBe(false);
    h.t.disconnect();
    expect(host.bt.stopped.length).toBe(before + 1);
    expect(g.heard.at(-1)).toBe('disconnected link_lost');
  });

  it('stops in the middle of an event when a listener lets go', () => {
    const { sched, h, g, hostSide } = connected();
    let second = 0;
    h.t.onReceive(() => hostSide.dispose());
    h.t.onReceive(() => second++);
    g.t.send(Uint8Array.of(1));
    sched.advanceBy(100);
    expect(second).toBe(0);
    expect(h.heard).toEqual(['connecting', 'connected', 'bytes']);
  });

  it('never touches the radio again after dispose()', () => {
    const { sched, guest } = setup();
    let dials = 0;
    const dial = guest.bt.dial.bind(guest.bt);
    guest.bt.dial = (address) => {
      dials++;
      return dial(address);
    };
    const c = guest.nearby.dial('00:00:00:00:00:0A');
    c.dispose();
    const { t, heard } = open(c);
    expect(t.connect().ok).toBe(true);
    sched.advanceBy(100);
    expect(heard).toEqual(['connecting', 'disconnected connect_failed']);
    expect(dials).toBe(0);
  });

  it('keeps the app running from the first connector to the last', () => {
    const { host } = setup();
    const a = host.nearby.listen();
    const b = host.nearby.listen();
    a.dispose();
    a.dispose();
    expect(host.bt.kept).toBe(true);
    b.dispose();
    expect(host.bt.kept).toBe(false);
  });

  it('refuses what cannot be sent', () => {
    const { sched, host, h } = connected();
    expect(h.t.send(new Uint8Array(1025))).toEqual({ ok: false, error: { kind: 'too_large' } });
    host.bt.cutAll();
    // The end is not reported yet, but the link is gone.
    expect(h.t.state()).toBe('connected');
    expect(h.t.send(Uint8Array.of(1))).toEqual({ ok: false, error: { kind: 'not_connected' } });
    sched.advanceBy(100);
    expect(h.heard.at(-1)).toBe('disconnected link_lost');
  });

  it('may be closed from inside any callback', () => {
    const { sched, host, guest } = setup();
    host.nearby.listen().open().connect();
    const first = open(guest.nearby.dial('00:00:00:00:00:0A'));
    first.t.onStateChange((s) => {
      if (s === 'connected') first.t.disconnect();
    });
    first.t.connect();
    sched.advanceBy(300);
    expect(first.heard).toEqual(['connecting', 'connected', 'disconnected']);

    const { g, sched: later } = connected();
    g.t.onWritable(() => g.t.disconnect());
    g.t.send(Uint8Array.of(1));
    later.advanceBy(100);
    expect(g.heard).toEqual(['connecting', 'connected', 'disconnected']);
  });

  it('survives a read that brings nothing', () => {
    const { sched, host, h, g } = connected();
    host.bt.linkRead = () => null;
    g.t.send(Uint8Array.of(1));
    sched.advanceBy(100);
    expect(h.heard).toEqual(['connecting', 'connected']);
  });

  it('says nothing to a listener that has left', () => {
    const { sched, g, h } = connected();
    const heard: string[] = [];
    const leave = [
      g.t.onReceive(() => heard.push('bytes')),
      g.t.onWritable(() => heard.push('writable')),
      g.t.onStateChange((s) => heard.push(s)),
    ];
    const talk = () => {
      h.t.send(Uint8Array.of(1));
      g.t.send(Uint8Array.of(1));
      sched.advanceBy(100);
    };
    talk();
    expect(heard.sort()).toEqual(['bytes', 'writable']);
    for (const off of leave) off();
    talk();
    g.t.disconnect();
    expect(heard).toEqual(['bytes', 'writable']);
    expect(g.heard.at(-1)).toBe('disconnected');
  });

  it('leaves no timer behind', () => {
    const { sched, hostSide, guestSide } = connected();
    hostSide.dispose();
    guestSide.dispose();
    sched.advanceBy(1000);
    expect(sched.pending()).toBe(0);
  });

  // In a release build an error that leaves the timer's callback ends the app.
  it('lets no error out of its timer, reports it, and goes on', () => {
    const errors: unknown[] = [];
    const { sched, h, g } = connected(1, (e) => errors.push(e));
    const boom = new Error('listener');
    h.t.onReceive((chunk) => {
      if (chunk[0] === 1) throw boom;
    });
    g.t.send(Uint8Array.of(1));
    expect(() => sched.advanceBy(100)).not.toThrow();
    expect(errors).toEqual([boom]);
    g.t.send(Uint8Array.of(2));
    sched.advanceBy(100);
    expect(h.bytes).toEqual([1, 2]);
    expect(errors).toEqual([boom]);
  });

  it('still asks about the other links after an error in one', () => {
    const errors: unknown[] = [];
    const { sched, guest } = setup(1, (e) => errors.push(e));
    const ends: number[] = [];
    for (const no of [1, 2, 3]) {
      const t = guest.nearby.dial('nobody').open();
      t.onStateChange((s) => {
        if (s !== 'disconnected') return;
        ends.push(sched.now());
        throw new Error(`listener ${no}`);
      });
      t.connect();
    }
    expect(() => sched.advanceBy(1000)).not.toThrow();
    expect(errors.length).toBe(3);
    expect(new Set(ends).size).toBe(1); // all in the same round of questions
    expect(ends.length).toBe(3);
    expect(sched.pending()).toBe(0);
  });
});

describe('finding each other', () => {
  it('reports adverts, also with a nickname of several words or none', () => {
    const { sched, host, guest } = setup();
    const ads: RawAd[] = [];
    const stop = guest.nearby.scan(
      (ad) => ads.push(ad),
      () => {}
    );
    for (const nickname of ['Ayşe K 🎮', '']) {
      host.nearby.advertise({ advert: Uint8Array.of(1, 0xab, 0), nickname });
      sched.advanceBy(200);
      expect(ads.at(-1)).toEqual({ advert: Uint8Array.of(1, 0xab, 0), nickname });
    }
    stop();
    const seen = ads.length;
    sched.advanceBy(1000);
    expect(ads.length).toBe(seen);
  });

  it('is not found any more once it stops advertising', () => {
    const { sched, host, guest } = setup();
    expect(host.nearby.localName()).toBe("Ayşe's phone");
    host.nearby.advertise({ advert: Uint8Array.of(1), nickname: 'Ayşe' });
    host.nearby.stopAdvertising();
    let ads = 0;
    guest.nearby.scan(
      () => ads++,
      () => {}
    );
    sched.advanceBy(1000);
    expect(ads).toBe(0);
  });

  it('lets no error of a scan or of an answer out of its timer, and goes on', () => {
    const errors: unknown[] = [];
    const { sched, host, guest } = setup(1, (e) => errors.push(e));
    host.nearby.advertise({ advert: Uint8Array.of(1), nickname: '' });
    let ads = 0;
    guest.nearby.scan(
      () => {
        if (++ads === 1) throw new Error('ad');
      },
      () => {}
    );
    guest.nearby.makeVisible(() => {
      throw new Error('answer');
    });
    expect(() => sched.advanceBy(1000)).not.toThrow();
    expect(errors).toEqual([new Error('ad'), new Error('answer')]);
    expect(ads).toBeGreaterThan(5);
  });

  it('is on the air again by itself after Bluetooth was off, also if it was off from the start', () => {
    const { sched, host, guest } = setup();
    const heard: string[] = [];
    guest.nearby.scan(
      (ad) => heard.push(ad.nickname),
      () => {}
    );
    const hears = (nickname: string) => {
      sched.advanceBy(200); // what was on its way
      heard.length = 0;
      sched.advanceBy(300);
      return heard.includes(nickname);
    };
    host.nearby.advertise({ advert: Uint8Array.of(1), nickname: 'A' });
    host.bt.power(false);
    expect(host.nearby.localName()).toBe(null);
    expect(hears('A')).toBe(false);
    host.bt.power(true);
    expect(hears('A')).toBe(true);
    host.bt.power(false);
    host.nearby.stopAdvertising();
    host.bt.power(true);
    expect(hears('A')).toBe(false);
    host.bt.power(false);
    expect(host.nearby.advertise({ advert: Uint8Array.of(1), nickname: 'B' })).toEqual({
      ok: false,
      error: { kind: 'bluetooth_off' },
    });
    host.bt.power(true);
    expect(hears('B')).toBe(true);
  });

  it('reports a listener at once when Bluetooth is off', () => {
    const { sched, host } = setup();
    host.bt.power(false);
    const { t, heard } = open(host.nearby.listen());
    t.connect();
    sched.advanceBy(100);
    expect(heard).toEqual(['connecting', 'disconnected connect_failed']);
  });

  it('reports devices and then the end of the sweep, once', () => {
    const { sched, guest } = setup();
    const devices: ClassicDevice[] = [];
    const ends: (NearbyError | undefined)[] = [];
    guest.nearby.discover(
      (d) => devices.push(d),
      (e) => ends.push(e)
    );
    sched.advanceBy(5000);
    expect(devices).toEqual([{ name: "Ayşe's phone", address: '00:00:00:00:00:0A' }]);
    expect(ends).toEqual([undefined]);
    expect(sched.pending()).toBe(0);
  });

  it('says nothing more once a sweep is stopped, not even what was waiting', () => {
    const { sched, guest } = setup();
    const heard: unknown[] = [];
    const stop = guest.nearby.discover(
      (d) => heard.push(d),
      (e) => heard.push(e)
    );
    stop();
    sched.advanceBy(5000);
    expect(heard).toEqual([]);
  });

  it.each(['bluetooth_off', 'permission_denied', 'unsupported', 'scan_failed'])('passes on %s', (kind) => {
    const { sched, guest } = setup();
    const errors: unknown[] = [];
    guest.nearby.discover(
      () => {},
      (e) => errors.push(e)
    );
    guest.nearby.scan(
      () => {},
      (e) => errors.push(e)
    );
    guest.bt.push(`1 end ${kind}`);
    guest.bt.push(`2 end ${kind}`);
    sched.advanceBy(100);
    expect(errors).toEqual([{ kind }, { kind }]);
  });

  it('passes on why there is no advert, also a reason it does not know', () => {
    const { host } = setup();
    for (const [said, kind] of [
      ['bluetooth_off', 'bluetooth_off'],
      ['something new', 'advertise_failed'],
    ] as const) {
      host.bt.advertise = () => said;
      expect(host.nearby.advertise({ advert: Uint8Array.of(1), nickname: '' })).toEqual({ ok: false, error: { kind } });
    }
  });

  it('takes a scan that just ends for a failed one', () => {
    const { sched, guest } = setup();
    const errors: NearbyError[] = [];
    guest.nearby.scan(
      () => {},
      (e) => errors.push(e)
    );
    guest.bt.push('1 end');
    sched.advanceBy(100);
    expect(errors).toEqual([{ kind: 'scan_failed' }]);
  });

  it('answers each question about visibility once', () => {
    const { sched, host } = setup();
    const answers: number[] = [];
    host.nearby.makeVisible((ms) => answers.push(ms));
    host.bt.visibleMs = 0;
    host.nearby.makeVisible((ms) => answers.push(ms));
    host.bt.push('1 visible 300000');
    sched.advanceBy(1000);
    expect(answers).toEqual([300_000, 0]);
  });
});
```

#### `ui/__tests__/bluetoothShell.test.ts`

Two whole apps over the adapter, with everything they send cut at random. This is the proof that partial reads work, up to the games.

```ts
import { expect, it } from 'vitest';

import { TICTACTOE_ID } from '../../games/tictactoe/tictactoe';
import { createBluetoothNearby } from '../../transport/bluetooth/BluetoothNearby';
import { FakeBluetoothAir, type FakeBluetooth } from '../../transport/fake/fakeBluetooth';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import { ShellHost } from '../shell/shellHost';
import type { ShellView } from '../shell/shellTypes';

/** Two whole apps, each with its own native module, next to each other. */
function twoPhones(seed: number) {
  const sched = new VirtualScheduler();
  const air = new FakeBluetoothAir(sched, seed);
  const app = (bt: FakeBluetooth, clientId: number) => {
    const rng = new Xorshift32(deriveSeed(seed, clientId));
    const phone = { bt, view: null as unknown as ShellView, shell: null as unknown as ShellHost, log: [] as string[] };
    phone.shell = new ShellHost(
      {
        nearby: createBluetoothNearby(bt, sched, (e) => phone.shell.report(e)),
        timer: sched,
        entropy: () => rng.nextU32(),
        clientId,
        simulated: false,
        pace: () => {},
      },
      {
        readFinger: () => -1,
        showFrame: () => {},
        onView: (v) => {
          phone.view = v;
        },
        onLog: (line) => phone.log.push(line),
      }
    );
    return phone;
  };
  const host = app(air.phone("Ayşe's phone", '00:00:00:00:00:0A'), 11);
  const guest = app(air.phone('Ali', '00:00:00:00:00:0B'), 22);
  const until = (what: string, done: () => boolean) => {
    for (let i = 0; i < 2000 && !done(); i++) sched.advanceBy(10);
    expect(done(), what).toBe(true);
  };
  return { sched, host, guest, until };
}

it('the whole app finds, joins, plays, reconnects and leaves over the Bluetooth adapter', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const { host, guest, until } = twoPhones(seed);
    const both = (stage: string) => () => host.view.room?.stage === stage && guest.view.room?.stage === stage;
    const linked = () => host.view.room?.link === 'ok' && guest.view.room?.link === 'ok';

    host.shell.send({ type: 'host' });
    guest.shell.send({ type: 'scan' });
    until('the game is listed', () => guest.view.hosts.length === 1);
    guest.shell.send({ type: 'join', ticket: guest.view.hosts[0]!.ticket });
    until('both are in the lobby', both('lobby'));

    host.shell.send({ type: 'pick', gameId: TICTACTOE_ID, bestOf: 1 });
    host.shell.send({ type: 'start' });
    until('both are in the match', both('match'));

    until('the link is down', () => {
      host.bt.cutAll(); // again and again, or it is back before anybody is told
      return !linked();
    });
    until('and up again', linked);

    guest.shell.send({ type: 'leave' });
    until('the guest is home and the host knows', () => guest.view.mode === 'idle' && host.view.room?.link !== 'ok');
    host.shell.send({ type: 'leave' });
    until('nothing is kept running', () => !host.bt.kept && !guest.bt.kept);
  }
});

it('a host that waits is offered to become visible when Bluetooth was off, and is found again', () => {
  const { sched, host, guest, until } = twoPhones(1);
  host.shell.send({ type: 'host' });
  until('the host can be found', () => host.view.visible === 'yes');

  for (let restart = 0; restart < 2; restart++) {
    host.bt.power(false);
    until('the player is told', () => host.view.visible === 'no');
    expect(host.view.mode).toBe('hosting');
    host.bt.power(true);
  }
  sched.advanceBy(3000);
  expect(host.view.visible).toBe('no');
  host.shell.send({ type: 'make_visible' });
  until('the host can be found again', () => host.view.visible === 'yes');

  guest.shell.send({ type: 'scan' });
  until('the game is listed', () => guest.view.hosts.length === 1);
  expect(guest.view.hosts[0]!.ticket).toEqual(host.view.ticket);
  guest.shell.send({ type: 'join', ticket: guest.view.hosts[0]!.ticket });
  until('both are in the lobby', () => host.view.room?.stage === 'lobby' && guest.view.room?.stage === 'lobby');
});

it('a game that was given up, or could not start, while Bluetooth was off does not come back with it', () => {
  const { sched, host, guest } = twoPhones(1);
  host.shell.send({ type: 'host' });
  sched.advanceBy(100);
  host.bt.power(false);
  host.shell.send({ type: 'stop' });
  host.bt.power(true);
  expect(host.bt.onAir()).toBe(null);

  // Off between the question for the name and the advert.
  const { localName } = host.bt;
  host.bt.localName = () => 'name';
  host.bt.power(false);
  host.shell.send({ type: 'host' });
  expect(host.view.problem).toBe('bluetooth_off');
  host.bt.localName = localName;
  host.bt.power(true);
  expect(host.bt.onAir()).toBe(null);
  guest.shell.send({ type: 'scan' });
  sched.advanceBy(2000);
  expect(guest.view.hosts).toEqual([]);
});

it('an error that comes with every packet is logged once, and the app goes on', () => {
  const { sched, host, guest, until } = twoPhones(1);
  host.shell.send({ type: 'host' });
  guest.shell.send({ type: 'scan' });
  until('the game is listed', () => guest.view.hosts.length === 1);
  guest.shell.send({ type: 'join', ticket: guest.view.hosts[0]!.ticket });
  until('the guest is in the lobby', () => guest.view.room?.stage === 'lobby');

  let thrown = 0;
  const { linkRead } = guest.bt;
  guest.bt.linkRead = () => {
    thrown++;
    throw new Error('no bytes here');
  };
  sched.advanceBy(2500);
  expect(thrown).toBeGreaterThan(100);
  expect(guest.log.filter((line) => line.startsWith('BTGAME_ERROR'))).toEqual(['BTGAME_ERROR Error: no bytes here']);
  guest.bt.linkRead = linkRead;
  until('the link is good again', () => guest.view.room?.link === 'ok' && host.view.room?.link === 'ok');
});
```

## Part C: threads

### Who runs where

| What | Thread |
|---|---|
| `Room`, sessions, `BluetoothNearby` and all its callbacks | the room's: the worker, or the JS thread in the fallback |
| Every function of the module | the thread that calls it, so the room's |
| Adverts, scan results, broadcasts, the dialog's answer | Android's main thread. They only put an event into `Events` |
| Dialling, waiting for a caller, then reading | one thread per link, `bt-link-N` |
| Writing | one thread per link, `bt-write-N` |
| Time limits of dials | `bt-timer` |
| Closing sockets | one thread per link, `bt-close-N` |

Nothing native ever calls into JavaScript. Kotlin leaves its news in `Events` and in the buffer of each link. The adapter fetches both with a timer on the room's own thread. It asks every 4 ms while a link is up, every 50 ms while it only waits, and not at all when nobody waits for anything.

**What that costs.** A received packet waits up to 4 ms, and a waiting frame up to 4 ms for the news that it may go. The measured round trip therefore grows by a few milliseconds. The worker wakes up about 250 times a second instead of 60. Each question is one native call. A read makes one byte array and one `Uint8Array`, and a send one byte array. Expo's functions cannot do with less. The send and tick loop is not touched.

### Why this way

Read from the sources in `node_modules`:

- **An Expo module is not reachable by name on the worker.** `expo.modules` is only installed on the JS runtime and on the UI worklet runtime (expo-modules-core 58.2.1, `WorkletRuntimeInstaller.cpp`).
- **Its synchronous functions are.** Each one is a JSI host function (`MethodMetadata::toSyncFunction`). Worklets 0.13.3 hands a host function to another runtime as the same C++ function (`JSIWorkletsModuleProxy.cpp`, `SerializableHostFunction.cpp`). The path for numbers, strings, booleans and byte arrays uses only the runtime it is called on. The worker's thread is attached to Java with the app's class loader (`AsyncQueueImpl.cpp`), so the call into Kotlin finds its classes.
- **An exception from Kotlin loses its text there.** Expo wraps it in `ExpoModulesCore_CodedError`, a global that exists on the JS runtime only (`Exceptions.cpp`, `makeCodedError`). On the worker that fails by itself, and the log shows `Value is undefined, expected an Object` instead of the reason. To see the reason, repeat the step on the JS thread. The functions catch what Android is documented to throw, and answer with a value.
- **Expo's events, promises and callbacks do not work there.** They need the module registry of a runtime Expo has set up. Hence the asking instead of calling back.
- **Nitro** (0.37.2) objects can be moved to a worklet runtime and called there. Its callbacks need a dispatcher in that runtime, and Nitro installs one on the UI thread only. So it would have to ask as well. It would also need its code generator, a new dependency, or C++ written by hand.
- **A plain JSI binding** can push. Worklets offers `WorkletRuntime::schedule` to C++. That means CMake, C++ and JNI in this project, and one class of crash more: a push into a runtime that a reload has just ended. It is the next step if the numbers of checklist step 13 ask for it. The adapter would keep its interface, and only `Poller` would go.

Guesses:

- That all of this holds together in the running app. No single step was tried. Checklist step 1 settles it for plain calls, step 2 for the two that carry bytes.
- That 250 short wake-ups a second do not disturb the tick loop. That takes a link, so step 13 settles it.

### The fallback: the JS thread

It exists already. In `ui/shell/store.ts`:

```
-  start: startShell,
+  start: (events) => startShell(events, 'js'),
```

The module and the adapter stay the same. Two things get worse. Both are read from React Native's `JavaTimerManager.kt`:

- timers on the JS thread run once per displayed frame, so a packet waits up to a frame (17 ms at 60 Hz) instead of 4 ms;
- they stop while the app is in the background. With the screen off the keepalives stop, and the friend's phone gives the link up after 3 s. **With the fallback, checklist step 9 will fail.** It is good for finding out whether the worker is the problem, and not for release.

## Part D: what was checked

All code was taken out of this document for the check, so it is the same code.

| | How | Result |
|---|---|---|
| All Kotlin files, the manifest, the strings, `build.gradle` | A Gradle build outside the project, offline: Android's plugin 9.2.1, a copy of Expo's own module plugin, Kotlin 2.2.10, `android-37.0`, against the Expo and React Native classes of your last build. Debug and release. | builds |
| The same Kotlin files with Kotlin 2.2.0 | the compiler from the Gradle cache | compiles. The lock around the service in `BluetoothModule.kt` came later than the Gradle build above and was compiled only here. |
| Android lint on the module | same build | no errors, 1 warning: `BLUETOOTH_ADVERTISE` is newer than Android 7. It is only a string there, and only checked from Android 12 on. |
| The merged manifest | same build, with an empty app | as in the file above, no location permission |
| Finding the module through `searchPaths` | Expo's autolinking on a copy of `package.json` | finds it, and all others as before |
| `Buffers.kt`, `Link.kt`, `Advert.kt`, `Events.kt`, `AdvertKeeper.kt` | a small JVM program, without Android: 51 checks. One write in flight, 200,000 bytes in random pieces, a dial that hangs, one that succeeds too late, a close that hangs and the links after it, the last bytes before the end, 300 writes that fail while the last bytes arrive, nicknames and name hashes. The advert through restarts of Bluetooth: in the middle of a start, two in a row, stopped while off, and 300 random rounds on two threads | all pass |
| All TypeScript | copied into a copy of the project: `tsc`, `eslint`, the whole test suite, with `SIMULATED` true and false | `tsc` and `eslint` clean; 64 test files with 1068 tests pass, both ways; `npm run test:coverage` stays at its 100 % |
| What Babel makes of `shellClient.ts` | `workletImports.test.ts`, and a look at the output | the worker gets `phone` handed over and copies no function |
| That the tests notice the errors they are for | the guard, the log filter, the Bluetooth question and the taking back of the advert removed, one at a time | a test fails each time |

Not checked:

- The module inside this project's own build. In the check, Java 17 had to be set by hand. Here, React Native's plugin sets it for every module.
- The files at their final paths. For the check they lay in other folders, because the hook also guards names. The distance from `build.gradle` to `constants.kt` was the same.
- Anything on a phone or an emulator: that the module loads, that the worker can call it, permissions, the dialog, the service and its second try, and everything about the radio. In the checks, Bluetooth going off and on is a switch in a test.
- Whether Bluetooth's broadcasts reach the receiver on every Android version. Android's documentation says that only an exported receiver hears them, so ours is one. The manifest of Android 16 lists all the actions used here as protected, so no other app can send them.

Sources for what Android promises: the SDK sources of Android 16 (`BluetoothSocket`, `BluetoothAdapter`, `BluetoothLeAdvertiser`, `ScanRecord`), [Bluetooth permissions](https://developer.android.com/develop/connectivity/bluetooth/bt-permissions), [connecting devices](https://developer.android.com/develop/connectivity/bluetooth/connect-bluetooth-devices), [broadcasts](https://developer.android.com/develop/background-work/background-tasks/broadcasts), [foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types), and on [foreground services and a sleeping CPU](https://android-developers.googleblog.com/2026/03/battery-technical-quality-enforcement.html).

## Part E: checklist for two phones

Two phones with Android 12 or later, H (host) and G (guest). They should never have been paired with each other. Look into Android's Bluetooth settings first, and remove the pairing if there is one. Follow both logs:

```bash
adb -s <serial> logcat -v time -s BTGAME:V
```

The module writes lines that begin with `BTGAME_BT`, and only when something changes. If a step fails, keep both logs from the start of the step. If the "if not" column has no answer, stop there. A guess at the radio is worse than no fix.

### First

| | Do | Must happen | Look at | If not |
|---|---|---|---|---|
| 1 | Fresh install, `SIMULATED` false. H: host a game, allow everything. | The lobby waits. Android asks only for "nearby devices", never for location. | `advert on`, `listening`, `service on`, `visible ms=300000` | Red screen at the start or `BTGAME_ERROR` on "host": the worker cannot call the module. The text may say nothing useful, such as `Value is undefined, expected an Object` (part C). Switch to the JS thread (part C) and repeat. If it works there, the worker is the problem: stop and report. `advert failed code=…`: go on with the QR code and note the phone. |
| 2 | G: join, choose H's game. | H is in the list within seconds, with its nickname. Both reach the lobby, without a pairing dialog. | G: `discovery over named=…`, then `link=N connected ms=…`. H: `link=N connected`. | H not in the list: use the QR code, see step 5. `why="dial limit"` or an `IOException` right after the discovery: the address does not open the link. Note both phones, stop and report. **`connected` on both phones, but no lobby:** not the radio. `linkRead` and `linkSend` run here for the first time, and they are the only functions that carry bytes. Look for `BTGAME_ERROR`, then switch to the JS thread (part C) and repeat. If it works there, the worker is the problem: stop and report. |
| 3 | As step 2, but give H a new Bluetooth name first, with `ş`, `ğ` or an emoji. Repeat at once with yet another name. | G finds H both times. | G: `discovery over named=… nameless=…` | "Not found" with `named` above 0: G may still know the old name. Compare the name G's Bluetooth settings show for H. Wait a minute and try again. "Not found" with `nameless` above 0: the name did not come in time. |
| 4 | In the lobby, wait until more than 5 minutes have passed since `visible ms=300000`. Then switch Bluetooth on G off and on. | "Hold on…" or "Reconnecting", then the lobby again. H does not have to become visible again. | G: `link=N connected` with a new number | H cannot be dialled once it is no longer visible. Then every reconnect after 5 minutes fails. Stop and report. |

### Finding

| | Do | Must happen | Look at | If not |
|---|---|---|---|---|
| 5 | Join with the QR code, H's screen in front of G's camera. | As in step 2. | as step 2 | If the QR code works and the list does not, only the BLE part is at fault: look for `advert failed` on H and `scan failed code=…` on G. If neither is there, the scan may filter the advert out because of `neverForLocation`. |
| 6 | Watch the change from discovery to dial in step 2. | The discovery is over before the dial connects. | G: `discovery over` comes before `connected`, and `discovery still_running` never comes | `still_running`: another app is searching, or this phone stops slowly. Note how long `connected ms=` takes then. |
| 7 | G: open the join screen and leave it, six times within 30 s. | Either the search goes on working, or Android refuses it and the app says "Couldn't search for games". It does not hang. | nothing, or `scan failed code=6` (too often) | Any other code: note it with the phone. |
| 8 | H: refuse the visibility dialog. Ask again and allow. Ask again, press Home while the dialog is up, come back. Then all of it with the developer option "Don't keep activities" on, which rebuilds the activity each time. | Each time exactly one answer. The button is usable again afterwards. | one `visible ms=…` line for each question | No line: the answer was lost. Two lines: report it. 0 although allowed: the activity was rebuilt and Android's answer went missing. The phone is visible all the same. |

### The link

| | Do | Must happen | Look at | If not |
|---|---|---|---|---|
| 9 | In a match, switch the screen of H off for 60 s, then on again. The same with G, then with both. On battery, without the cable: the cable keeps a phone awake. Read the log afterwards. | The link is never lost. | No `link=N ended`, and one `BTGAME_METRIC` line for every second, on both phones | Gaps in the lines: the CPU slept. Is there `service on`, or `service failed why=…`? With `service on` and gaps, the phone's maker restricts background apps: look at the app's battery settings, and note the phone. |
| 10 | In a match, carry G away until the game says "Reconnecting" (5 s of silence), then come back. Three times. Afterwards count the sockets, see below the table. | Both notice. After the return the match goes on. The number of open sockets does not grow from one reconnect to the next. | How fast a dead socket is noticed: from the last steady `BTGAME_METRIC` line to `link=N ended`, and its `why`. On H, how long until it listens again: from `ended` to the next `listening`. On G: from the return to `connected`. | `why="closed here"` means that Android said nothing and the session gave up after 3 s of silence. That is good enough. An `IOException` means that Android was faster. Later than 3 s: report it. H must be `listening` within about 1 s after `ended`, or 2 s with `close_slow`. `close_slow` means that a close took longer than 1 s, and that the new link no longer waits for it. If a `listening` that follows it ends with an `IOException`, the old socket still holds the channel. Note the phone and the times. If the number of sockets grows by one or more with every reconnect and never falls: report it, with the lines of `BluetoothSocket`. |
| 11 | In a match, swipe the app away on G. Repeat with `adb -s <serial> shell am force-stop com.btgames.app`. Then both on H. | The other phone says "Reconnecting", and "Couldn't reconnect" after 30 s. The app starts afresh when opened. A swiped G can join H's game again while H still waits. If H has not been visible for 5 minutes, it has to press "Make visible" first. | Other phone: `link=N ended`. Swiped phone: `swiped away`. | No `swiped away` line: the service was not running, see step 9. If the app goes on in the background, end it by hand and report. |
| 12 | In a match, switch Bluetooth off on H, wait 5 s, switch it on. Then the same on G. | The phone notices at once, the other one within 3 s. After switching on, the match goes on by itself, if that is within 30 s. | `adapter state=13`, `link=N ended why="bluetooth off"`. After `adapter state=12`: `listening` on H, `connected` on G. | H does not listen again: `link=N ended` lines should repeat about once a second while Bluetooth is off, and stop with `listening`. Send the log. |
| 13 | Play Pong for 5 minutes, 1 m apart. Again from 8 m, with a wall between. | The numbers are steady. They may rise with distance, but must come down again when the phones are close. | `npm run bench`: `rtt_p50`, `rtt_p95`, `rtt_p99`, `queue`, `rollbacks`. Compare with the simulated profiles in `CLAUDE.md`. | `rtt_p50` climbs and stays high while `queue=0`: frames pile up in Android's buffers, below everything we control. Report the lines and change no buffer size. High p99 only: run it again on the JS thread and compare, before thinking about C++. If p99 or `rollbacks` are clearly worse on the worker, the 4 ms questions may be disturbing the tick loop. `TickLoop.skipped` counts the ticks it missed, but nothing logs it: write `loop.skipped` to the log once a second for that run. It should hardly grow. |
| 14 | Leave a match on G, then on H. Then let a guest with an app of another protocol version join. | The other phone says "Your friend left", or names the different versions. It does not say "Connection lost". | The message on the screen | The last words were lost when the socket was closed: the frame was written, but closing threw it away. Report it. The fix is a short wait before the close, and its length has to be measured. |
| 15 | While H and G play, a third phone G2 tries to join H. | G2 is told that it did not work. The match does not stutter. | G2: `link=N ended`. H: no new line. | If H's link ends, note its `why`. |

**Step 10, sockets that stay open.** When a read comes to the end of the stream, Android's `BluetoothSocket` marks itself as closed, but does not close what lies below it. The `close()` that we call afterwards then returns at once and does nothing (`BluetoothSocket.java` of Android 36.1, lines 970–973 and 1015–1019). What that does on a phone is not proven. The socket is probably closed later, when Java's garbage collector finds it. Until then each reconnect could leave one behind, and with it perhaps a channel. To see it:

1. In a match, count the app's sockets on both phones, and write the numbers down. This needs the debug build:

   ```bash
   adb -s <serial> shell "run-as com.btgames.app ls -l /proc/$(adb -s <serial> shell pidof com.btgames.app)/fd" | grep -c socket
   ```

2. Make at least 20 reconnects, half of them by switching Bluetooth off and on on H, half on G. The other phone is the one that can see the end of the stream. Wait each time until the match goes on, then count again.
3. Afterwards look on both phones for closes that did nothing. There is one line for each:

   ```bash
   adb -s <serial> logcat -d -s BluetoothSocket:V | grep "Already closed"
   ```

A number that goes up for a while and then falls back is the garbage collector at work, and harmless as long as every reconnect succeeds. If it only grows, reconnects may fail in the end. Android 16 writes the line in step 3. Older versions may not, so there the count alone decides. The commands have not been tried on a phone.

### Older phones and the rest

| | Do | Must happen | Look at | If not |
|---|---|---|---|---|
| 16 | A phone with Android 11 (or older) as H, G with Android 12 or later. Steps 2, 4, 9 and 12 again. | Hosting works without any permission question. "Join" on the old phone says that it is not possible. | as in those steps | `advert failed`, or `unsupported` for the advert: this phone cannot send BLE adverts. The QR code has to work. |
| 17 | Refuse "nearby devices" when first asked, then allow it in Android's settings. | The app explains, and works afterwards. | No `BTGAME_ERROR` | Send the log. |
| 18 | In a debug build, press "reload" during a match. | The app starts again, and hosting works at once. | `link=N ended why="app gone"`, `service off`, later `listening` | `listening` does not come: the old module is still holding the radio. Restart the app and report. |
| 19 | Leave H in the lobby with the screen off for 30 minutes. | The battery loses little. | Android's battery page for this app | The wake lock is held while a host waits. If that is too much, it could start with the first caller instead. |
| 20 | H: host a game and wait, nobody joins. Switch Bluetooth off, wait 5 s, switch it on. Do not touch the app. Then G looks for games. Repeat with two switches in a row. | H goes on waiting, and offers "Make visible" again. G sees H's game in the list. After "Make visible" G can join. | H: `adapter state=13`, `adapter state=12`, then `advert on` and `listening`, once each per restart. Before pressing "Make visible", try to join once: G's `discovery over named=…` shows whether H was still visible. | No second `advert on`: look for `advert failed` or `advert refused why=…`. No "Make visible" although Bluetooth was off for 5 s: report it. G could join without "Make visible": the visibility survives a restart on this phone. Note it. The offer is then not needed, but does no harm. |
| 21 | H: press "Host" and at once Home. Come back after 5 s. | The game is still there. | Either `service on` at once, or `service failed why=…` and then `service on` after coming back. | No `service on` after coming back: the link will not survive the screen going off. Send the log. |
