package im.another.messenger

import im.another.messenger.PushMutes.Decision
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushMutesTest {
  private val now = 1_790_000_000_000L // 2026-09-21

  private val rules = PushMutes.parse(
    """[
      {"jid":"lobby@rooms.example.org","until":"never","mentions":false},
      {"jid":"Team@Rooms.example.org","until":"","mentions":true},
      {"jid":"alice@example.org","until":"2030-01-01T00:00:00Z","mentions":false},
      {"jid":"old@example.org","until":"2020-01-01T00:00:00Z","mentions":false},
      {"jid":"lobby@rooms.example.org/mira","until":"never","mentions":true,"quiet":true},
      {"jid":"quiet@example.org","until":"never","mentions":true,"quiet":true},
      {"jid":"margarita@telegram.example.org","until":"never","mentions":true}
    ]"""
  )

  @Test fun aRoomMutedOutrightShowsNothing() {
    // the summary's sender for a groupchat message is the room's bare JID
    assertEquals(Decision.DROP, PushMutes.decide(rules, "lobby@rooms.example.org", false, now))
    // in whatever case the server spelt it
    assertEquals(Decision.DROP, PushMutes.decide(rules, "Lobby@Rooms.Example.org", false, now))
  }

  @Test fun aRoomMutedButForMentionsShowsOnlyAMention() {
    // no `mention` in the summary: nothing, as the server's apushMentionsOnly
    // and the live session drop it (a silent "1 new message" from a room the
    // user sees as muted, 0.9.4)
    assertEquals(Decision.DROP, PushMutes.decide(rules, "team@rooms.example.org", false, now))
    // flagged a mention: shown with sound, as a 1:1 message is
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "team@rooms.example.org", false, now, mention = true))
  }

  @Test fun aMentionDoesNotGetPastAMuteOutright() {
    assertEquals(Decision.DROP, PushMutes.decide(rules, "lobby@rooms.example.org", false, now, mention = true))
    assertEquals(Decision.DROP, PushMutes.decide(rules, "alice@example.org", false, now, mention = true))
    // a room on every message is not in the list: rings either way
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "open@rooms.example.org", false, now, mention = true))
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "open@rooms.example.org", false, now))
  }

  @Test fun aMutedContactUntilLaterAndAnExpiredMute() {
    assertEquals(Decision.DROP, PushMutes.decide(rules, "alice@example.org", false, now))
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "old@example.org", false, now))
    assertTrue(PushMutes.holds("never", now))
    assertTrue(PushMutes.holds("", now))
    assertTrue(PushMutes.holds("2026-09-21T00:00:00+02:00", now - 86_400_000L))
    assertFalse(PushMutes.holds("2026-09-21T00:00:00+02:00", now))
    // a stamp that does not read holds, as the page reads it
    assertTrue(PushMutes.holds("soon", now))
  }

  @Test fun unmutedChatsCallsAndSenderlessPushesAreUnchanged() {
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "bob@example.org", false, now))
    // a call from a muted contact still rings
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "alice@example.org", true, now))
    // no sender: nothing to match
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "", false, now))
    // no list yet (the page has not run since the install), or a broken one
    assertEquals(Decision.SHOW, PushMutes.decide(PushMutes.parse(null), "lobby@rooms.example.org", false, now))
    assertEquals(Decision.SHOW, PushMutes.decide(PushMutes.parse("{not json"), "lobby@rooms.example.org", false, now))
  }

  @Test fun aQuietChatIsSilentUnlessThePushIsAMention() {
    assertEquals(Decision.SILENT, PushMutes.decide(rules, "quiet@example.org", false, now))
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "quiet@example.org", false, now, mention = true))
    // its live notices are tacky's to make silent, not dropped here
    assertFalse(PushMutes.silences(rules, "quiet@example.org", false, now))
  }

  @Test fun aMutedContactWithAStaleMentionsWordIsStillMuted() {
    // a 1:1 muted outright whose row once said `mentions` (libtacky kept the
    // chat's mentions flag): no mention to let through, nothing shown
    assertEquals(Decision.DROP, PushMutes.decide(rules, "margarita@telegram.example.org", false, now))
  }

  @Test fun aMucPmIsItsOwnChat() {
    // the room's mute is not the PM's, nor the other way round
    assertEquals(Decision.SILENT, PushMutes.decide(rules, "lobby@rooms.example.org/mira", false, now))
    assertEquals(Decision.SHOW, PushMutes.decide(rules, "team@rooms.example.org/mira", false, now))
  }

  @Test fun theNoticesOfChatsMutedOutrightAreWithdrawn() {
    val acc = "ann@another.im"
    assertTrue(PushMutes.silenced(rules, acc, "$acc\u001flobby@rooms.example.org", now))
    // mentions only: its notice may be a mention's, so it stays
    assertFalse(PushMutes.silenced(rules, acc, "$acc\u001fteam@rooms.example.org", now))
    // another account's chat of the same address
    assertFalse(PushMutes.silenced(rules, "pavel@another.im", "$acc\u001flobby@rooms.example.org", now))
    // the account's senderless push notice, an unmuted chat, a key without an account
    assertFalse(PushMutes.silenced(rules, acc, "$acc\u001f", now))
    assertFalse(PushMutes.silenced(rules, acc, "$acc\u001fbob@example.org", now))
    assertFalse(PushMutes.silenced(rules, acc, "lobby@rooms.example.org", now))
  }

  // -- the list kept per account (save, and the decision read back from it) ----

  @Test fun eachAccountsListIsKeptApartAndReplacedWhole() {
    val ctx = FakeContext()
    PushMutes.save(ctx, "ann@another.im", """[{"jid":"lobby@rooms.example.org","until":"never","mentions":false}]""")
    PushMutes.save(ctx, "pavel@another.im", """[{"jid":"team@rooms.example.org","until":"never","mentions":true}]""")
    assertEquals(Decision.DROP, PushMutes.decide(ctx, "ann@another.im", "lobby@rooms.example.org", false))
    assertEquals(Decision.SHOW, PushMutes.decide(ctx, "pavel@another.im", "lobby@rooms.example.org", false))
    assertEquals(Decision.DROP, PushMutes.decide(ctx, "pavel@another.im", "team@rooms.example.org", false))
    assertEquals(Decision.SHOW, PushMutes.decide(ctx, "pavel@another.im", "team@rooms.example.org", false, mention = true))
    // A new list replaces the old one: the lobby is unmuted.
    PushMutes.save(ctx, "ann@another.im", "[]")
    assertEquals(Decision.SHOW, PushMutes.decide(ctx, "ann@another.im", "lobby@rooms.example.org", false))
  }

  @Test fun theListLivesApartFromThePushRegistrationAndNeedsAnAccount() {
    val ctx = FakeContext()
    PushMutes.save(ctx, "", """[{"jid":"lobby@rooms.example.org","until":"never","mentions":false}]""")
    assertTrue(ctx.prefs.isEmpty())
    PushMutes.save(ctx, "ann@another.im", "[]")
    // Not `push`, which an unregistration clears (PushServiceImpl.onUnregistered).
    assertEquals(setOf("push_mutes"), ctx.prefs.keys)
  }

  @Test fun anUpperCaseAccountsListIsTheOneItsPushesNameLowerCased() {
    val ctx = FakeContext()
    // the page sends the account as typed; mod_apush names it nodeprepped
    PushMutes.save(ctx, "Ann@Another.IM", """[{"jid":"lobby@rooms.example.org","until":"never","mentions":false}]""")
    assertEquals(Decision.DROP, PushMutes.decide(ctx, "ann@another.im", "Lobby@Rooms.example.org", false))
    assertEquals(Decision.DROP, PushMutes.decide(ctx, "Ann@Another.IM", "lobby@rooms.example.org", false))
    assertEquals(PushMutes.rules(ctx, "ann@another.im"), PushMutes.rules(ctx, "Ann@Another.IM"))
    // a notice keyed by the push's form is the typed account's chat
    assertTrue(PushMutes.silenced(rules, "Ann@Another.IM", "ann@another.im\u001flobby@rooms.example.org", now))
    assertTrue(PushMutes.silenced(rules, "ann@another.im", "Ann@Another.IM\u001flobby@rooms.example.org", now))
  }

  @Test fun anAccountWithNoListShowsEverything() {
    assertEquals(Decision.SHOW, PushMutes.decide(FakeContext(), "ann@another.im", "lobby@rooms.example.org", false))
  }
}
