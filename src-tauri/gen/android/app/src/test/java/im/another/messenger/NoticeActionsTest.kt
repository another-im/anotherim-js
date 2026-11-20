package im.another.messenger

import android.app.Notification
import android.content.Intent
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * Reply and Mark as read on a chat's notice (NoticeActions; the shell audit
 * of 2026-11-02, android-2): which notices offer them and how Android Auto
 * and Wear read them, what each sends the backend, the notice afterwards,
 * and a press with no backend kept for a push run.
 */
@RunWith(RobolectricTestRunner::class)
class NoticeActionsTest {
  private val app get() = Robo.app
  private val bob = "ann@x\u001fbob@x"
  private val stamp = 1761900000123456L

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun chat(key: String): Notification? = Robo.notices()[ChatNotices.key(key).hashCode()]

  private fun lines(n: Notification) = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!.messages

  private fun action(n: Notification, semantic: Int) = (0 until NotificationCompat.getActionCount(n)).map { NotificationCompat.getAction(n, it)!! }.single { it.semanticAction == semantic }

  private fun bobSaid(text: String = "hi", s: Long = stamp) = ShellNotifications.showMessage(app, bob, "Bob", text, "ann@x", "bob@x", unread = 1, stamp = s)

  // -- pure -------------------------------------------------------------------------

  @Test fun aPressBecomesAnErrandOnlyWithItsChatAndSomethingToDo() {
    assertEquals(NoticeActions.Errand(NoticeActions.Kind.REPLY, bob, "ann@x", "bob@x", text = "yes"), NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", "  yes ", 0))
    assertEquals(stamp, NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", "yes", stamp)!!.stamp)
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", "  ", 0))
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", null, 0))
    assertEquals(stamp, NoticeActions.errandOf(NoticeActions.ACTION_MARK_READ, bob, "ann@x", "bob@x", null, stamp)!!.stamp)
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_MARK_READ, bob, "ann@x", "bob@x", null, 0))
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "", "bob@x", "x", 0))
    assertNull(NoticeActions.errandOf("something else", bob, "ann@x", "bob@x", "x", 1))
  }

  @Test fun aReplyIsAMessageSendAndAMarkIsTheReadPointAndTheMarkerAsThePageSendsThem() {
    val reply = NoticeActions.requests(NoticeActions.Errand(NoticeActions.Kind.REPLY, "k", "ann@x", "room@muc.x?join", text = "hi"))
    assertEquals(listOf("message send"), reply.map { "${it.first} ${it.second}" })
    assertEquals("""{"acc":"ann@x","chat":"room@muc.x?join","body":"hi"}""", reply[0].third.toString())
    // With the notice's stamp the reply reads the chat there after the send (PA1 M6).
    val read = NoticeActions.requests(NoticeActions.Errand(NoticeActions.Kind.REPLY, "k", "ann@x", "bob@x", text = "hi", stamp = 7))
    assertEquals(listOf("message send", "message mark_own_read", "message mark_displayed"), read.map { "${it.first} ${it.second}" })
    assertEquals(7L, read[2].third.getLong("timestamp"))
    val mark = NoticeActions.requests(NoticeActions.Errand(NoticeActions.Kind.MARK_READ, "k", "ann@x", "bob@x", stamp = 7))
    assertEquals(listOf("message mark_own_read", "message mark_displayed"), mark.map { "${it.first} ${it.second}" })
    assertEquals(7L, mark[1].third.getLong("timestamp"))
  }

  @Test fun aReplyFromTheBackendIsDoneOrNoBackendOrARefusal() {
    assertEquals(NoticeActions.Outcome.Done, NoticeActions.outcome("""{"ok":"1761"}"""))
    assertEquals(NoticeActions.Outcome.NoBackend, NoticeActions.outcome("""{"error":"backend is not running"}"""))
    assertEquals(NoticeActions.Outcome.NoBackend, NoticeActions.outcome("""{"error":"No implementation found for java.lang.String im.another.messenger.NativeCalls.request"}"""))
    assertEquals(NoticeActions.Outcome.Refused("{OTR NOT_ENCRYPTED}"), NoticeActions.outcome("""{"error":"{OTR NOT_ENCRYPTED}"}"""))
    assertTrue(NoticeActions.outcome("junk") is NoticeActions.Outcome.Refused)
  }

  // -- on the notice ------------------------------------------------------------------

  @Test fun aReadableNoticeOffersReplyAndMarkAsReadAsAutoAndWearReadThem() {
    bobSaid()
    val n = chat(bob)!!
    val reply = action(n, NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
    assertEquals("Reply", reply.title.toString())
    assertFalse(reply.showsUserInterface)
    assertEquals(NoticeActions.REPLY_INPUT, reply.remoteInputs!!.single().resultKey)
    val mark = action(n, NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
    assertEquals("Mark as read", mark.title.toString())
    assertFalse(mark.showsUserInterface)
    assertTrue(mark.remoteInputs.isNullOrEmpty())
    // To the receiver, with the chat and the shell's token.
    val sent = shadowOf(mark.actionIntent).savedIntent
    assertEquals(NoticeActions.ACTION_MARK_READ, sent.action)
    assertEquals(NoticeActions.Receiver::class.java.name, sent.component!!.className)
    assertEquals(stamp, sent.getLongExtra(NoticeActions.EXTRA_STAMP, 0))
    assertEquals("bob@x", sent.getStringExtra(NoticeActions.EXTRA_JID))
    assertTrue(ShellIntents.trusted(app, sent))
  }

  @Test fun noMarkAsReadWithoutAStampAndNoActionOnASealedNotice() {
    bobSaid(s = 0)
    assertEquals(listOf("Reply"), chat(bob)!!.actions.map { it.title.toString() })
    ShellNotifications.showSealed(app, "ann@x\u001fcid@x", "cid@x", "3 new messages", "ann@x", "cid@x", 3)
    assertNull(chat("ann@x\u001fcid@x")!!.actions)
    // The lock seals the readable one: its actions go with its words.
    ShellNotifications.sealAll(app)
    assertNull(chat(bob)!!.actions)
  }

  // -- pressed --------------------------------------------------------------------------

  private fun errand(kind: NoticeActions.Kind, text: String = "") = NoticeActions.Errand(kind, bob, "ann@x", "bob@x", text, stamp)

  @Test fun aReplyGoesToTheBackendAndShowsUnderTheMessagesAsTheirsQuietly() {
    bobSaid()
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "on my way"))
    assertEquals("message send {\"acc\":\"ann@x\",\"chat\":\"bob@x\",\"body\":\"on my way\"}", NativeFake.requests[0])
    // Then read up to the notice's message: the sender's marker, our devices' read point (PA1 M6).
    assertEquals(listOf("message send", "message mark_own_read", "message mark_displayed"), NativeFake.requests.map { it.substringBefore(" {") })
    assertEquals(stamp, JSONObject(NativeFake.requests[2].substringAfter(" mark_displayed ")).getLong("timestamp"))
    val n = chat(bob)!!
    val msgs = lines(n)
    assertEquals(listOf("hi", "on my way"), msgs.map { it.text.toString() })
    assertNull(msgs.last().person) // the user's own
    // Without a sound: setSilent's mark on a grouped notice.
    assertEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(n))
    // The notice is still the chat's, with its actions.
    assertEquals(2, n.actions.size)
  }

  @Test fun aRefusedReplySaysItWasNotSent() {
    bobSaid()
    NativeFake.reply = { _, _, _ -> """{"error":"{OTR NOT_ENCRYPTED}"}""" }
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "secret"))
    assertEquals("Not sent: secret", lines(chat(bob)!!).last().text.toString())
    assertFalse(NoticeActions.waiting(app))
  }

  @Test fun aReplyWhoseReadIsRefusedStillWent() {
    bobSaid()
    NativeFake.reply = { _, method, _ -> if (method == "send") """{"ok":"1"}""" else """{"error":"no such row"}""" }
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "on my way"))
    assertEquals(listOf("hi", "on my way"), lines(chat(bob)!!).map { it.text.toString() })
    assertFalse(NoticeActions.waiting(app))
  }

  @Test fun markAsReadReadsTheChatUpToTheNoticesNewestMessageAndWithdrawsIt() {
    bobSaid()
    NoticeActions.handle(app, errand(NoticeActions.Kind.MARK_READ))
    assertEquals(
      listOf("message mark_own_read", "message mark_displayed"),
      NativeFake.requests.map { it.substringBefore(" {") },
    )
    assertEquals(stamp, JSONObject(NativeFake.requests[0].substringAfter(" mark_own_read ")).getLong("timestamp"))
    assertNull(chat(bob))
  }

  @Test fun withNoBackendThePressWaitsForARunThatIsStarted() {
    bobSaid()
    NativeFake.reply = { _, _, _ -> """{"error":"backend is not running"}""" }
    var runs = 0
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "later"), startRun = { runs++ })
    // Shown at once (the spinner ends), as waiting: never as sent before a backend has it.
    assertEquals(listOf("hi", "Sending: later"), lines(chat(bob)!!).map { it.text.toString() })
    NoticeActions.handle(app, errand(NoticeActions.Kind.MARK_READ), startRun = { runs++ })
    assertEquals(2, runs)
    assertTrue(NoticeActions.waiting(app))
    // Mark as read took the notice.
    assertNull(chat(bob))
    val taken = NoticeActions.take(app)
    assertEquals(listOf(NoticeActions.Kind.REPLY, NoticeActions.Kind.MARK_READ), taken.map { it.kind })
    assertFalse(NoticeActions.waiting(app))
  }

  @Test fun thePressesWaitingAreKeptInThePreferencesForAProcessThatDies() {
    NativeFake.reply = { _, _, _ -> """{"error":"backend is not running"}""" }
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "later \u001f \"q\" ]"), startRun = { })
    NoticeActions.handle(app, errand(NoticeActions.Kind.MARK_READ), startRun = { })
    // What a new process reads: the preferences' text, nothing in memory.
    val kept = app.getSharedPreferences("notice_errands", android.content.Context.MODE_PRIVATE).getString("waiting", null)
    val back = NoticeActions.decode(kept)
    assertEquals(listOf(errand(NoticeActions.Kind.REPLY, "later \u001f \"q\" ]"), errand(NoticeActions.Kind.MARK_READ)), back)
    assertEquals(back, NoticeActions.take(app))
    assertTrue(NoticeActions.take(app).isEmpty())
    // Junk, a kind not known or an empty reply: nothing, never a crash.
    assertTrue(NoticeActions.decode("junk").isEmpty())
    assertTrue(NoticeActions.decode("""[{"kind":"CALL","key":"k","acc":"a","jid":"j"},{"kind":"REPLY","key":"k","acc":"a","jid":"j","text":""}]""").isEmpty())
  }

  @Test fun aReplyThatWaitedSaysSentOnceTheBackendHasItOrNotSent() {
    bobSaid()
    NativeFake.reply = { _, _, _ -> """{"error":"backend is not running"}""" }
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "one"), startRun = { })
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "two"), startRun = { })
    assertEquals(listOf("hi", "Sending: one", "Sending: two"), lines(chat(bob)!!).map { it.text.toString() })
    val (one, two) = NoticeActions.take(app)
    NoticeActions.done(app, one, NoticeActions.Outcome.Done)
    NoticeActions.done(app, two, NoticeActions.Outcome.Refused("{OTR NOT_ENCRYPTED}"))
    assertEquals(listOf("hi", "one", "Not sent: two"), lines(chat(bob)!!).map { it.text.toString() })
    // Its line gone: a sent one leaves the notice as it is, a "Not sent" is still said.
    NoticeActions.done(app, one, NoticeActions.Outcome.Done)
    assertEquals(3, lines(chat(bob)!!).size)
    NoticeActions.done(app, one, NoticeActions.Outcome.NoBackend)
    assertEquals("Not sent: one", lines(chat(bob)!!).last().text.toString())
  }

  @Test fun aPressThatWaitedAndCouldNotBeDoneSaysSo() {
    bobSaid()
    NoticeActions.failed(app, errand(NoticeActions.Kind.REPLY, "lost"))
    assertEquals("Not sent: lost", lines(chat(bob)!!).last().text.toString())
    // A mark leaves nothing to say.
    NoticeActions.failed(app, errand(NoticeActions.Kind.MARK_READ))
    assertTrue(chat(bob) != null)
  }

  @Test fun theReceiverTakesOnlyTheShellsOwnPressAndTheRemoteInputsWords() {
    bobSaid()
    val r = NoticeActions.Receiver()
    // Without the token: nothing.
    val bare = Intent(NoticeActions.ACTION_REPLY).putExtra(NoticeActions.EXTRA_KEY, bob).putExtra(NoticeActions.EXTRA_ACC, "ann@x").putExtra(NoticeActions.EXTRA_JID, "bob@x")
    RemoteInput.addResultsToIntent(arrayOf(RemoteInput.Builder(NoticeActions.REPLY_INPUT).build()), bare, Bundle().apply { putCharSequence(NoticeActions.REPLY_INPUT, "x") })
    r.onReceive(app, bare)
    Thread.sleep(50)
    assertTrue(NativeFake.requests.isEmpty())
    // With it: sent, off the main thread.
    val own = ShellIntents.stamp(app, Intent(bare))
    r.onReceive(app, own)
    val until = System.currentTimeMillis() + 5_000
    while (NativeFake.requests.isEmpty() && System.currentTimeMillis() < until) Thread.sleep(10)
    assertEquals(1, NativeFake.requests.size)
    assertTrue(NativeFake.requests[0].contains("\"body\":\"x\""))
  }

  @Test fun anEmptyReplyLeavesTheNoticeAsItWas() {
    bobSaid()
    val own = ShellIntents.stamp(app, Intent(NoticeActions.ACTION_REPLY).putExtra(NoticeActions.EXTRA_KEY, bob).putExtra(NoticeActions.EXTRA_ACC, "ann@x").putExtra(NoticeActions.EXTRA_JID, "bob@x"))
    NoticeActions.Receiver().onReceive(app, own)
    assertTrue(NativeFake.requests.isEmpty())
    assertEquals(listOf("hi"), lines(chat(bob)!!).map { it.text.toString() })
  }
}
