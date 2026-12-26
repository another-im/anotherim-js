package im.another.messenger

import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject

/**
 * The Rust side of the native call surface (src-tauri/src/native_calls.rs):
 * the backend's call events arrive at [onCallEvent], and [request] sends the
 * backend a frame of the shell's own -- `calls accept`, `reject`, `hangup`,
 * `conn network_changed`, and NetworkWatch's `conn set_online` -- past the
 * page, which may be asleep.
 *
 * [attach] is called once the activity has loaded the library, so Rust holds
 * the VM, this class and onCallEvent's method id; before that the events go
 * nowhere, which is right, since there is no backend before the activity
 * either.
 *
 * The shape matters to the Rust side and NativeCallsTest pins it: [attach]
 * and [request] are *instance* methods of this object (`external fun`, no
 * `@JvmStatic`), so JNI hands Rust the singleton as their second argument
 * and Rust takes the class from it; [onCallEvent] is `@JvmStatic`, a true
 * static method with the descriptor `(Ljava/lang/String;Ljava/lang/String;)V`,
 * which is what Rust resolves and calls from the backend thread.
 */
object NativeCalls {
  init {
    // The activity's process has the library already (Rust.kt loads it for
    // the Tauri app); on the JVM of src/test there is none, and nothing
    // here but the two externals needs it.
    try {
      System.loadLibrary("anotherim_tacky")
    } catch (e: UnsatisfiedLinkError) {
      Log.w(TAG, "anotherim_tacky not loadable here: ${e.message}")
    }
  }

  /** Keep the VM, this class and onCallEvent's id on the Rust side. */
  external fun attach()

  /**
   * `module method args` to the backend; the reply JSON, `{"ok":…}` or
   * `{"error":"…"}`. Blocks until the backend answers (at most 30 s), so it
   * is never called on the main thread.
   */
  external fun request(module: String, method: String, args: String): String

  /** [request], with anything it throws (the library not loaded, say) as the reply `{"error":"…"}`. */
  fun requestOrError(module: String, method: String, args: String): String =
    try {
      request(module, method, args)
    } catch (e: Throwable) {
      "{\"error\":${JSONObject.quote(e.message ?: e.javaClass.simpleName)}}"
    }

  /**
   * Called from Rust on the backend thread with one of call_events::WANTED
   * and the event's arguments. Posted to the main thread (a `<Notify>` to
   * LiveNotices' worker) and nothing more:
   * the backend's emit callback must not block or re-enter the backend, and
   * answering a call here would do both.
   */
  @JvmStatic
  fun onCallEvent(name: String, json: String) {
    // The full session's word of a message (native_calls.rs): the page
    // tells it while it is in front, the shell otherwise (LiveNotices),
    // on a worker of its own, since it may ask the backend for names.
    if (name == NOTIFY) {
      CallsShell.current()?.let { LiveNotices.onNotify(it.app, json) }
      return
    }
    if (name == CONN_UP) {
      runCatching { ReadStart.up(JSONObject(json).optString("acc")) }
      // A store that is never locked says no `<Unlocked>`.
      CallsShell.current()?.let { LiveNotices.opened(it.app, runCatching { JSONObject(json).optString("acc") }.getOrDefault("")) }
      return
    }
    // The call tier's word of where the chats were read as it starts may be no read at all (ReadStart).
    if (name == SEALED_READ) {
      val args = runCatching { JSONObject(json) }.getOrNull()
      if (args != null && ReadStart.own(args.optString("acc"))) {
        PushLog.say("notice: a read point told as the session starts, nothing withdrawn (${PushLog.chat(args.optString("acc"), args.optString("chat"))})")
        return
      }
    }
    // A missed call named while the messages are locked: ahead of its `<Ended>`, and of the end of a push's run.
    if (name == MISSED) runCatching { MissedCalls.parse(JSONObject(json))?.let { UnrungCalls.named(it.acc, it.sid, it.at) } }
    if ('.' !in name) runCatching {
      val now = System.currentTimeMillis()
      UnrungCalls.heard(name, JSONObject(json), now)
      // Behind the lock nothing else tells of it.
      if (!LiveNotices.open) CallsShell.current()?.let { UnrungCalls.keep(it.app, now) }
    }
    // A chat read: a <Notify> of it still waiting for that worker goes too.
    if (name == SEALED_READ || name == OWN_READ) {
      try {
        val args = JSONObject(json)
        LiveNotices.onRead(args.optString("acc"), args.optString(if (name == SEALED_READ) "chat" else "jid"), args.optLong("timestamp"))
      } catch (_: org.json.JSONException) {
      }
    }
    Handler(Looper.getMainLooper()).post {
      val shell = CallsShell.current() ?: return@post
      // The call tier's word of a sealed message (native_calls.rs): the
      // page tells it while it is in front, the shell otherwise.
      if (name == SEALED) {
        if (!MainActivity.inFront) {
          try {
            SealedNotices.show(shell.app, JSONObject(json))
          } catch (e: org.json.JSONException) {
            Log.w(TAG, "notify <Sealed> not understood")
          }
        }
        return@post
      }
      // The page's WebView may be paused, in front or not: the shell tells every one.
      if (name == MISSED) {
        val m = runCatching { MissedCalls.parse(JSONObject(json)) }.getOrNull() ?: return@post
        if (!shell.coordinator.declinedHere(m.acc, m.peer, m.sid)) MissedCalls.told(shell.app, m)
        return@post
      }
      // A chat read or written on another device (call_events.rs
      // read_event): its notice goes, whatever the page is doing -- paused
      // in the background it would not hear of it until it is back.
      if (name == SEALED_READ || name == OWN_READ) {
        try {
          val args = JSONObject(json)
          val chat = args.optString(if (name == SEALED_READ) "chat" else "jid")
          // Up to when (libtacky's microseconds): the read point's message
          // for <OwnRead>, the read's arrival for <SealedRead>; a notice
          // telling of a newer message stays (ShellNotifications.readElsewhere).
          ShellNotifications.readElsewhere(shell.app, args.optString("acc"), chat, args.optLong("timestamp") / 1000)
        } catch (e: org.json.JSONException) {
          Log.w(TAG, "$name not understood")
        }
        return@post
      }
      // Someone turned away as a stranger (call_events.rs blocked_event): the ring a push of theirs started stops.
      if (name == BLOCKED) {
        val args = runCatching { JSONObject(json) }.getOrNull() ?: return@post
        if (args.optString("reason") == "stranger") shell.coordinator.refused(args.optString("acc"), args.optString("from"))
        return@post
      }
      // The store's own word (call_events.rs storage_event): the window
      // over the keyguard for a call asks whether the messages opened.
      if (name.startsWith(STORAGE_PREFIX)) {
        MainActivity.page?.storageChanged()
        if (name == UNLOCKED) LiveNotices.opened(shell.app)
        // The messages closed with the process alive: libtacky left the rooms.
        if (name == LOCKED && runCatching { JSONObject(json).optString("reason") }.getOrNull() == "main") LiveNotices.closed(shell.app)
        return@post
      }
      if (name == GROUP) {
        GroupEvent.parse(json)?.applyTo(shell.coordinator)
        return@post
      }
      val event = CallEvent.parse(name, json)
      if (event == null) {
        Log.w(TAG, "call event $name not understood")
        return@post
      }
      // A call rings: how long it may is libtacky's offer timeout, read again.
      if (name == "Incoming") {
        shell.endLeftMute()
        shell.readOfferTimeout()
      }
      event.applyTo(shell.coordinator)
    }
  }

  const val TAG = "anotherim-calls"

  /** The name a `notify <Sealed>` comes by (call_events.rs SEALED). */
  const val SEALED = "notify.Sealed"

  /** libtacky's `notify <MissedCall>` (call_events.rs missed_event). */
  const val MISSED = "notify.MissedCall"

  /** The name a full session's `notify <Notify>` comes by (call_events.rs NOTIFY). */
  const val NOTIFY = "notify.Notify"

  /** The names a chat read elsewhere comes by (call_events.rs SEALED_READ, OWN_READ). */
  const val SEALED_READ = "notify.SealedRead"
  const val OWN_READ = "message.OwnRead"

  /** The name an account's session coming up is heard by (call_events.rs CONN_UP). */
  const val CONN_UP = "conn.Up"

  /** The name a `message <Blocked>` comes by (call_events.rs BLOCKED). */
  const val BLOCKED = "message.Blocked"

  /** The name a `groupcall <State>` comes by (call_events.rs GROUP). */
  const val GROUP = "groupcall.State"

  /** The store's events come as `storage.Unlocked`, `storage.Locked`, `storage.MigrationComplete` (call_events.rs STORAGE_EVENTS). */
  const val STORAGE_PREFIX = "storage."
  const val UNLOCKED = STORAGE_PREFIX + "Unlocked"
  const val LOCKED = STORAGE_PREFIX + "Locked"
}
