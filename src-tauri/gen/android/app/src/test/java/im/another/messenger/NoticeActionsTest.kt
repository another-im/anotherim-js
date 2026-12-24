package im.another.messenger

import android.app.Notification
import android.content.Intent
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * Reply and Mark as read on a chat's notice (NoticeActions): which notices offer them and how Android Auto
 * and Wear read them, what each sends the backend, the notice afterwards,
 * and a press with no backend kept for a push run.
 */
@RunWith(RobolectricTestRunner::class)
class NoticeActionsTest {
  private val app get() = Robo.app
  private val bob = "ann@x\u001fbob@x"
  private val row = "m1761900000123456"

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun chat(key: String): Notification? = Robo.chat(key)

  private fun lines(n: Notification) = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!.messages

  private fun action(n: Notification, semantic: Int) = (0 until NotificationCompat.getActionCount(n)).map { NotificationCompat.getAction(n, it)!! }.single { it.semanticAction == semantic }

  private fun bobSaid(text: String = "hi", r: String = row) = ShellNotifications.showMessage(app, bob, "Bob", text, "ann@x", "bob@x", unread = 1, row = r)

  // -- pure -------------------------------------------------------------------------

  @Test fun aPressBecomesAnErrandOnlyWithItsChatAndSomethingToDo() {
    assertEquals(NoticeActions.Errand(NoticeActions.Kind.REPLY, bob, "ann@x", "bob@x", text = "yes"), NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", "  yes ", ""))
    assertEquals(row, NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", "yes", row)!!.row)
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", "  ", ""))
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "ann@x", "bob@x", null, ""))
    assertEquals(row, NoticeActions.errandOf(NoticeActions.ACTION_MARK_READ, bob, "ann@x", "bob@x", null, row)!!.row)
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_MARK_READ, bob, "ann@x", "bob@x", null, ""))
    assertNull(NoticeActions.errandOf(NoticeActions.ACTION_REPLY, bob, "", "bob@x", "x", ""))
    assertNull(NoticeActions.errandOf("something else", bob, "ann@x", "bob@x", "x", "m1"))
  }

  @Test fun aReplyIsAMessageSendAndAMarkIsTheReadPointAndTheMarkerAsThePageSendsThem() {
    val reply = NoticeActions.requests(NoticeActions.Errand(NoticeActions.Kind.REPLY, "k", "ann@x", "room@muc.x?join", text = "hi"))
    assertEquals(listOf("message send"), reply.map { "${it.first} ${it.second}" })
    assertEquals("""{"acc":"ann@x","chat":"room@muc.x?join","body":"hi"}""", reply[0].third.toString())
    // With the notice's message id the reply reads the chat there after the send.
    val read = NoticeActions.requests(NoticeActions.Errand(NoticeActions.Kind.REPLY, "k", "ann@x", "bob@x", text = "hi", row = "m7"))
    assertEquals(listOf("message send", "message mark_own_read", "message mark_displayed"), read.map { "${it.first} ${it.second}" })
    assertEquals("m7", read[2].third.getString("id"))
    assertFalse(read[2].third.has("timestamp"))
    val mark = NoticeActions.requests(NoticeActions.Errand(NoticeActions.Kind.MARK_READ, "k", "ann@x", "bob@x", row = "m7"))
    assertEquals(listOf("message mark_own_read", "message mark_displayed"), mark.map { "${it.first} ${it.second}" })
    assertEquals("m7", mark[1].third.getString("id"))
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
    assertEquals(row, sent.getStringExtra(NoticeActions.EXTRA_ROW))
    assertEquals("bob@x", sent.getStringExtra(NoticeActions.EXTRA_JID))
    assertTrue(ShellIntents.trusted(app, sent))
  }

  @Test fun noMarkAsReadWithoutAMessageIdAndNoActionOnASealedNotice() {
    bobSaid(r = "")
    assertEquals(listOf("Reply"), chat(bob)!!.actions.map { it.title.toString() })
    ShellNotifications.showSealed(app, "ann@x\u001fcid@x", "cid@x", "3 new messages", "ann@x", "cid@x", 3)
    assertNull(chat("ann@x\u001fcid@x")!!.actions)
    // The lock seals the readable one: its actions go with its words.
    ShellNotifications.sealAll(app)
    assertNull(chat(bob)!!.actions)
  }

  // -- pressed --------------------------------------------------------------------------

  private fun errand(kind: NoticeActions.Kind, text: String = "") = NoticeActions.Errand(kind, bob, "ann@x", "bob@x", text, row)

  @Test fun aReplyGoesToTheBackendAndShowsUnderTheMessagesAsTheirsQuietly() {
    bobSaid()
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "on my way"))
    assertEquals("message send {\"acc\":\"ann@x\",\"chat\":\"bob@x\",\"body\":\"on my way\"}", NativeFake.requests[0])
    // Then read up to the notice's message: the sender's marker, our devices' read point.
    assertEquals(listOf("message send", "message mark_own_read", "message mark_displayed"), NativeFake.requests.map { it.substringBefore(" {") })
    assertEquals(row, JSONObject(NativeFake.requests[2].substringAfter(" mark_displayed ")).getString("id"))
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
    assertEquals(row, JSONObject(NativeFake.requests[0].substringAfter(" mark_own_read ")).getString("id"))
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

  @Test fun aReplyThatCouldNotBeSentIsSaidThoughItsNoticeIsGoneOrSealed() {
    bobSaid()
    NativeFake.reply = { _, _, _ -> """{"error":"backend is not running"}""" }
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "lost"), startRun = { })
    // Swiped away or tapped before the run.
    ShellNotifications.withdraw(app, bob)
    assertNull(chat(bob))
    val e = NoticeActions.take(app).single()
    NoticeActions.failed(app, e)
    val n = chat(bob)!!
    assertEquals(listOf("Not sent: lost"), lines(n).map { it.text.toString() })
    assertEquals("Bob", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    // Another reply can be written there; one that went says nothing.
    assertEquals(listOf("Reply"), n.actions.map { it.title.toString() })
    ShellNotifications.withdraw(app, bob)
    NoticeActions.done(app, e, NoticeActions.Outcome.Done)
    assertNull(chat(bob))
    // Behind the phone's lock: said without the words.
    bobSaid()
    ShellNotifications.sealAll(app)
    NoticeActions.failed(app, e)
    val sealed = chat(bob)!!
    assertEquals("Reply not sent", sealed.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertNull(sealed.actions)
    assertFalse(sealed.extras.toString().contains("lost"))
  }

  @Test fun theReceiverTakesOnlyTheShellsOwnPressAndTheRemoteInputsWords() {
    bobSaid()
    val r = NoticeActions.Receiver()
    // Without the token: nothing.
    val bare = Intent(NoticeActions.ACTION_REPLY).setData(NoticeIds.chatData(bob)).putExtra(NoticeActions.EXTRA_KEY, bob).putExtra(NoticeActions.EXTRA_ACC, "ann@x").putExtra(NoticeActions.EXTRA_JID, "bob@x")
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
    val own = ShellIntents.stamp(app, Intent(NoticeActions.ACTION_REPLY).setData(NoticeIds.chatData(bob)).putExtra(NoticeActions.EXTRA_KEY, bob).putExtra(NoticeActions.EXTRA_ACC, "ann@x").putExtra(NoticeActions.EXTRA_JID, "bob@x"))
    NoticeActions.Receiver().onReceive(app, own)
    assertTrue(NativeFake.requests.isEmpty())
    assertEquals(listOf("hi"), lines(chat(bob)!!).map { it.text.toString() })
  }

  @Test fun aPressIsTakenOnlyForTheChatItsIntentNames() {
    // N3-1: the record's data is the whole key; extras naming another chat,
    // or a key that is not its account's chat with its address, do nothing.
    bobSaid()
    val r = NoticeActions.Receiver()
    fun press(data: android.net.Uri?, key: String, acc: String, jid: String): Intent {
      val i = ShellIntents.stamp(app, Intent(NoticeActions.ACTION_REPLY).setData(data).putExtra(NoticeActions.EXTRA_KEY, key).putExtra(NoticeActions.EXTRA_ACC, acc).putExtra(NoticeActions.EXTRA_JID, jid))
      RemoteInput.addResultsToIntent(arrayOf(RemoteInput.Builder(NoticeActions.REPLY_INPUT).build()), i, Bundle().apply { putCharSequence(NoticeActions.REPLY_INPUT, "x") })
      return i
    }
    val eve = "ann@x\u001feve@evil.x"
    for (i in listOf(
      press(NoticeIds.chatData(eve), bob, "ann@x", "bob@x"),
      press(null, bob, "ann@x", "bob@x"),
      press(NoticeIds.chatData(bob), bob, "ann@x", "eve@evil.x"),
      press(NoticeIds.chatData(bob), bob, "other@x", "bob@x"),
    )) r.onReceive(app, i)
    Thread.sleep(100)
    assertTrue(NativeFake.requests.isEmpty())
    r.onReceive(app, press(NoticeIds.chatData(bob), bob, "ann@x", "bob@x"))
    val until = System.currentTimeMillis() + 5_000
    while (NativeFake.requests.isEmpty() && System.currentTimeMillis() < until) Thread.sleep(10)
    assertEquals(1, NativeFake.requests.size)
  }

  @Test fun eachChatsActionsHaveARecordOfTheirOwn() {
    // Two keys with one String.hashCode ("Aa" and "BB"): two records, not one rewritten by the other.
    val a = "ann@x\u001froom@muc.x/Aa"
    val b = "ann@x\u001froom@muc.x/BB"
    assertEquals(a.hashCode(), b.hashCode())
    ShellNotifications.showMessage(app, a, "Aa", "one", "ann@x", "room@muc.x/Aa", unread = 1)
    ShellNotifications.showMessage(app, b, "BB", "two", "ann@x", "room@muc.x/BB", unread = 1)
    val ra = shadowOf(Robo.chat(a)!!.actions.first().actionIntent).savedIntent
    val rb = shadowOf(Robo.chat(b)!!.actions.first().actionIntent).savedIntent
    assertEquals(a, ra.getStringExtra(NoticeActions.EXTRA_KEY))
    assertEquals(b, rb.getStringExtra(NoticeActions.EXTRA_KEY))
    assertNotEquals(ra.dataString, rb.dataString)
  }

  @Test fun aReplyABusyBackendDidNotAnswerInTimeIsNotSaidToBeUnsent() {
    // The frame is queued by then and goes out: "Not sent" would have it sent twice.
    bobSaid()
    NativeFake.reply = { m, n, _ -> """{"error":"the backend did not answer $m $n"}""" }
    NoticeActions.handle(app, errand(NoticeActions.Kind.REPLY, "on my way"))
    assertEquals(listOf("hi", "on my way"), lines(chat(bob)!!).map { it.text.toString() })
    assertFalse(NoticeActions.waiting(app))
  }
}
