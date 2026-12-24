package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class PushNoticesTest {
  // The words in English whatever a Robolectric test before this one left in NoticeWords.current.
  @Before fun englishWords() {
    NoticeWords.current = NoticeWords.English
  }

  private fun open(vararg kv: Pair<String, Any>) = PushNotices.fromOpen(JSONObject(mapOf(*kv)))

  @Test fun countsFromTheSenderAndKeysByChat() {
    val p = open("acc" to "ann@another.im", "jid" to "alice@example.org", "kind" to "alert", "title" to "alice", "body" to "3 new messages", "count" to 3)
    assertEquals("alice", p.title)
    assertEquals("3 new messages", p.body)
    assertEquals(3, p.count)
    assertFalse(p.call)
    assertEquals("ann@another.im\u001falice@example.org", p.key)
    assertEquals("1 new message", open("jid" to "bob@example.org", "title" to "bob", "count" to 1).body)
  }

  @Test fun aRoomsPushOpensTheRoomsOwnChatKeyedByItsBareAddress() {
    val room = open("acc" to "ann@another.im", "jid" to "team@conf.example", "chat" to "team@conf.example?join", "count" to 1)
    assertEquals("team@conf.example?join", room.chat)
    assertEquals("team@conf.example", room.jid)
    assertEquals("ann@another.im\u001fteam@conf.example", room.key)
    // no chat said (an older library), or one naming another chat: the sender
    assertEquals("bob@example.org", open("acc" to "a@x", "jid" to "bob@example.org").chat)
    assertEquals("bob@example.org", open("acc" to "a@x", "jid" to "bob@example.org", "chat" to "evil@example.org?join").chat)
  }

  @Test fun aReadPushIsReadOnlyWithAChatAndNeverForACall() {
    // mod_apush's read push, as push_android.rs hands it over (kind `read`)
    assertTrue(open("acc" to "ann@another.im", "jid" to "alice@example.org", "kind" to "read").read)
    assertFalse(open("acc" to "ann@another.im", "jid" to "", "kind" to "read").read)
    assertFalse(open("acc" to "ann@another.im", "jid" to "alice@example.org", "kind" to "voip").read)
    assertFalse(open("acc" to "ann@another.im", "jid" to "alice@example.org", "kind" to "alert").read)
    assertFalse(open("acc" to "ann@another.im", "jid" to "alice@example.org").read)
  }

  @Test fun aCallEndIsOneOnlyWithACallerAndSaysWhetherTheCallerGaveUp() {
    // mod_apush's callend push, as push_android.rs hands it over (kind `callend`, the sid in ids)
    val p = open("acc" to "ann@another.im", "jid" to "pavel@example.org", "kind" to "callend", "ids" to org.json.JSONArray(listOf("tk-1")), "reason" to "elsewhere")
    assertTrue(p.callEnd)
    assertFalse(p.retracted)
    assertFalse(p.call)
    assertFalse(p.read)
    assertEquals(listOf("tk-1"), p.ids)
    assertTrue(open("acc" to "ann@another.im", "jid" to "pavel@example.org", "kind" to "callend", "reason" to "retracted").retracted)
    assertFalse(open("acc" to "ann@another.im", "jid" to "", "kind" to "callend").callEnd)
    assertFalse(open("acc" to "ann@another.im", "jid" to "pavel@example.org", "kind" to "voip", "reason" to "retracted").retracted)
  }

  @Test fun aContactRequestSaysSoWithItsLineAndOnlyFromSomeone() {
    // mod_apush's subscribe push, as push_android.rs hands it over (kind `subscribe`, the line in `status`)
    val p = open("acc" to "ann@another.im", "jid" to "reed@example.org", "kind" to "subscribe", "title" to "Reed", "body" to "Wants to be your contact", "status" to " hi,\n from  the meetup ")
    assertTrue(p.subscribe)
    assertEquals("Reed", p.title)
    assertEquals("Wants to be your contact: hi, from the meetup", p.body)
    assertFalse(p.call || p.read || p.callEnd)
    assertEquals("Wants to be your contact", open("acc" to "ann@another.im", "jid" to "reed@example.org", "kind" to "subscribe").body)
    assertEquals("Wants to be your contact", open("acc" to "ann@another.im", "jid" to "reed@example.org", "kind" to "subscribe", "status" to "  ").body)
    // From nobody: a generic message push, as push_notice.rs words it.
    assertFalse(open("acc" to "ann@another.im", "jid" to "", "kind" to "subscribe").subscribe)
    assertFalse(open("acc" to "ann@another.im", "jid" to "reed@example.org", "kind" to "alert").subscribe)
  }

  @Test fun aMentionIsReadOnlyWhenTrueAndSaysSo() {
    val room = arrayOf<Pair<String, Any>>("acc" to "ann@another.im", "jid" to "team@conf.another.im", "kind" to "alert", "title" to "carol · Team", "count" to 1)
    val m = open(*room, "mention" to true)
    assertTrue(m.mention)
    assertEquals("carol · Team", m.title)
    assertEquals("Mentioned you", m.body)
    assertEquals("Mentioned you · 3 new messages", open(*room, "mention" to true, "count" to 3).body)
    assertFalse(open(*room).mention)
    assertEquals("1 new message", open(*room).body)
    assertFalse(open(*room, "mention" to false).mention)
    assertFalse(open(*room, "mention" to "true").mention)
  }

  @Test fun sentQuietlyIsReadOnlyWhenTrueAndNeverForACall() {
    val chat = arrayOf<Pair<String, Any>>("acc" to "ann@another.im", "jid" to "bob@example.org", "kind" to "alert", "title" to "bob", "count" to 2)
    val q = open(*chat, "silent" to true)
    assertTrue(q.silent)
    // worded as any: who and how many
    assertEquals("2 new messages", q.body)
    assertFalse(open(*chat).silent)
    assertFalse(open(*chat, "silent" to false).silent)
    assertFalse(open(*chat, "silent" to "true").silent)
    assertFalse(open(*chat, "silent" to 1).silent)
    // a mention sent quietly is both
    val m = open("acc" to "a", "jid" to "team@conf.another.im", "title" to "carol · Team", "count" to 1, "mention" to true, "silent" to true)
    assertTrue(m.mention && m.silent)
    // a call rings, whatever the flag
    assertFalse(open("acc" to "a", "jid" to "mira@example.org", "kind" to "voip", "title" to "Call from mira", "silent" to true).silent)
  }

  @Test fun aMessageSentQuietlyGoesOnTheQuietChannel() {
    assertEquals("messages", PushNotices.channelFor(false))
    assertEquals("quiet_messages", PushNotices.channelFor(true))
    assertEquals(PushNotices.QUIET_CHANNEL, PushNotices.channelFor(true))
  }

  @Test fun anUpperCaseAccountKeysAsTheServerAndThePageWriteIt() {
    // PushCrypto.open gives the account as the page typed it, the sender as the server keeps it
    val p = open("acc" to "Ann@Another.IM", "jid" to "Alice@Example.org", "title" to "alice", "count" to 1)
    assertEquals("ann@another.im\u001falice@example.org", p.key)
    // the page's key (state/notifications.ts keyFor) and an older spelling meet it
    assertEquals(p.key, PushNotices.normKey("Ann@Another.IM\u001fAlice@Example.org"))
    assertEquals(p.key, PushNotices.keyOf("ann@another.im", "alice@example.org"))
    // a room PM's nick keeps its case
    assertEquals("ann@another.im\u001flobby@rooms.example.org/Mira K", PushNotices.keyOf("Ann@Another.IM", "Lobby@Rooms.Example.org/Mira K"))
    assertEquals("ann@another.im\u001f", PushNotices.normKey("Ann@Another.IM\u001f"))
    // a room's ?join (the call tier's <Sealed> invite) is the page's bare room
    assertEquals("ann@another.im\u001fteam@rooms.example.org", PushNotices.keyOf("ann@another.im", "team@rooms.example.org?join"))
    assertEquals(SealedNotices.Sealed("ann@another.im", "team@rooms.example.org?join", "", "invite", false).key, PushNotices.keyOf("ann@another.im", "team@rooms.example.org"))
  }

  @Test fun neverShowsAMessageText() {
    // a body that is not the count, with a sender: the count is shown instead
    val p = open("acc" to "a@x", "jid" to "alice@example.org", "title" to "alice", "body" to "the secret plan")
    assertEquals("1 new message", p.body)
    assertEquals(1, p.count)
    assertFalse(p.toString().contains("secret"))
    assertEquals("1 new message", PushNotices.newMessages(0))
    assertEquals("21 new messages", PushNotices.newMessages(21))
  }

  @Test fun withoutASenderSaysOnlyThatSomethingCame() {
    val p = open("acc" to "ann@another.im", "jid" to "", "title" to "another.im", "body" to "New message (ann@another.im)")
    assertEquals("New message (ann@another.im)", p.body)
    assertEquals("ann@another.im\u001f", p.key)
  }

  @Test fun withoutASenderNamesTheAccountByItsNameAndByItsJidOnlyWithoutOne() {
    // Issue #282: the account's name as the page gave it (AccountNames), its JID only when it has none.
    val body = JSONObject(mapOf("acc" to "ann@another.im", "jid" to "", "title" to "another.im", "body" to "New message (ann@another.im)"))
    assertEquals("New message (Ann)", PushNotices.fromOpen(body) { if (it == "ann@another.im") "Ann" else "" }.body)
    assertEquals("New message (ann@another.im)", PushNotices.fromOpen(body) { "" }.body)
    assertEquals("New message", PushNotices.fromOpen(JSONObject(mapOf("acc" to "", "jid" to "", "body" to "New message"))) { "Ann" }.body)
  }

  @Test fun aCallIsACall() {
    val p = open("acc" to "a@x", "jid" to "mira@example.org", "kind" to "voip", "title" to "Call from mira", "body" to "Open another.im to answer.")
    assertTrue(p.call)
    assertEquals("Call from mira", p.title)
  }

  @Test fun aBurstForOneChatAlertsOnce() {
    val k = "ann@another.im\u001fanother.im"
    val other = "ann@another.im\u001falice@example.org"
    val t0 = 1_000_000L
    assertTrue(PushNotices.alerts(k, t0))
    // the same message pushed again and again: updated, not rung
    assertFalse(PushNotices.alerts(k, t0 + 200))
    assertFalse(PushNotices.alerts(k, t0 + PushNotices.REPEAT_WINDOW_MS - 1))
    // another chat is its own
    assertTrue(PushNotices.alerts(other, t0 + 300))
    // after the window, a new push rings again
    assertTrue(PushNotices.alerts(k, t0 + PushNotices.REPEAT_WINDOW_MS))
    // read (withdrawn): the next push rings at once
    PushNotices.forgetAlert(k)
    assertTrue(PushNotices.alerts(k, t0 + PushNotices.REPEAT_WINDOW_MS + 1))
    PushNotices.forgetAlert(k)
    PushNotices.forgetAlert(other)
  }

  // -- edges -------------------------------------------------------------------

  @Test fun aCountMissingZeroOrNegativeIsOne() {
    assertEquals(1, open("jid" to "alice@example.org", "title" to "alice").count)
    assertEquals(1, open("jid" to "alice@example.org", "count" to 0).count)
    assertEquals(1, open("jid" to "alice@example.org", "count" to -4).count)
    assertEquals("1 new message", open("jid" to "alice@example.org", "count" to -4).body)
  }

  @Test fun aSenderlessPushWithNoWordsSaysANewMessage() {
    val p = open("acc" to "ann@another.im", "title" to "another.im")
    assertEquals("New message", p.body)
    assertEquals("", p.jid)
    assertFalse(p.call)
  }

  @Test fun aCallKeepsItsOwnWordsWithOrWithoutACaller() {
    assertEquals("Open another.im to answer.", open("kind" to "voip", "body" to "Open another.im to answer.").body)
    val named = open("acc" to "a@x", "jid" to "mira@example.org", "kind" to "voip", "body" to "Incoming call", "count" to 7)
    assertEquals("Incoming call", named.body)
    assertTrue(named.call)
    // Only `voip` is a call.
    assertFalse(open("jid" to "mira@example.org", "kind" to "VOIP").call)
  }

  @Test fun aClockThatWentBackAlertsAgain() {
    val k = "edge@another.im\u001fclock"
    val t0 = 5_000_000L
    assertTrue(PushNotices.alerts(k, t0))
    // Set back (a time sync): not inside the window as it is measured, so it rings.
    assertTrue(PushNotices.alerts(k, t0 - 1_000))
    assertFalse(PushNotices.alerts(k, t0))
    PushNotices.forgetAlert(k)
  }

  @Test fun aPushNamesItsMessagesIds() {
    assertEquals(listOf("m1", "A1"), open("jid" to "bob@x", "ids" to org.json.JSONArray(listOf("m1", "", "A1"))).ids)
    assertEquals(emptyList<String>(), open("jid" to "bob@x").ids)
    assertEquals(listOf("m1", "A1"), PushNotices.idsOf("m1\n\nA1\n"))
    assertEquals(listOf("A2"), PushNotices.idsOf(JSONObject().put("id", "").put("server_id", "A2")))
  }

  @Test fun aMessageToldOfIsKnownByChatAndByWhom() {
    PushNotices.forgetTold()
    val bob = "ann@x\u001fbob@x"
    val room = "ann@x\u001froom@muc.x"
    assertFalse(PushNotices.told(bob, listOf("m1")))
    PushNotices.noteTold(bob, listOf("m1", "A1"), byPush = true)
    // Either id, and the key as a push spells it (case) or the page does.
    assertTrue(PushNotices.told("Ann@X\u001fBob@X", listOf("A1")))
    assertTrue(PushNotices.toldByPush(bob, listOf("x", "m1")))
    // Another chat's message with the same id is another message.
    assertFalse(PushNotices.told(room, listOf("m1")))
    // A room by its bookmark's `?join` is the room.
    PushNotices.noteTold("$room?join", listOf("r1"), byPush = false)
    assertTrue(PushNotices.told(room, listOf("r1")))
    assertFalse(PushNotices.toldByPush(room, listOf("r1")))
    // The live session read what a push told of: still the push's for the sound...
    PushNotices.noteTold(bob, listOf("m1"), byPush = false)
    assertFalse(PushNotices.toldByPush(bob, listOf("m1")))
    // ...and a later push never takes the live one's place.
    PushNotices.noteTold(bob, listOf("m1"), byPush = true)
    assertFalse(PushNotices.toldByPush(bob, listOf("m1")))
    // No ids, nothing known.
    assertFalse(PushNotices.told(bob, emptyList()))
    PushNotices.forgetTold()
  }

  @Test fun theToldIdsAreCapped() {
    PushNotices.forgetTold()
    val bob = "ann@x\u001fbob@x"
    for (i in 0..PushNotices.TOLD_KEPT) PushNotices.noteTold(bob, listOf("m$i"), byPush = true)
    assertFalse(PushNotices.told(bob, listOf("m0")))
    assertTrue(PushNotices.told(bob, listOf("m${PushNotices.TOLD_KEPT}")))
    PushNotices.forgetTold()
  }

  @Test fun aReadMarksTheChatsToldMessagesReadAndNoOtherChats() {
    PushNotices.forgetTold()
    val bob = "ann@x\u001fbob@x"
    val bob2 = "ann@x\u001fbob2@x"
    PushNotices.noteTold(bob, listOf("m1"), byPush = true)
    PushNotices.noteTold(bob, listOf("m2"), byPush = false)
    PushNotices.noteTold(bob2, listOf("m1"), byPush = true)
    PushNotices.noteRead(bob, listOf("m3"))
    for (id in listOf("m1", "m2", "m3")) {
      assertTrue(id, PushNotices.wasRead(bob, listOf(id)))
      assertTrue(id, PushNotices.told(bob, listOf(id)))
      assertFalse(id, PushNotices.toldByPush(bob, listOf(id)))
    }
    // a later telling of a read one keeps it read
    PushNotices.noteTold(bob, listOf("m1"), byPush = true)
    PushNotices.noteTold(bob, listOf("m2"), byPush = false)
    assertTrue(PushNotices.wasRead(bob, listOf("m1", "m2")))
    // another chat's, and a message after the read, are not
    assertTrue(PushNotices.toldByPush(bob2, listOf("m1")))
    assertFalse(PushNotices.wasRead(bob2, listOf("m1")))
    PushNotices.noteTold(bob, listOf("m4"), byPush = true)
    assertFalse(PushNotices.wasRead(bob, listOf("m4")))
    PushNotices.forgetTold()
  }
}
