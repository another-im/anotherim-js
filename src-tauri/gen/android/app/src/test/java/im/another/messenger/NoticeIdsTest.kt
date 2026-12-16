package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/* N3-1: notices and their intents told apart by the whole key, rings by an id of their own range. */
class NoticeIdsTest {
  private val bob = "ann@x\u001fbob@x"

  @Test fun theDataIsTheWholeKey() {
    val a = "ann@x\u001froom@muc.x/Aa"
    val b = "ann@x\u001froom@muc.x/BB"
    assertEquals(a.hashCode(), b.hashCode())
    assertNotEquals(NoticeIds.dataString("chat", a), NoticeIds.dataString("chat", b))
    assertTrue(NoticeIds.dataString("chat", bob).startsWith("anotherim-notice://chat/"))
    assertNotEquals(NoticeIds.dataString("chat", bob), NoticeIds.dataString("missed", bob))
  }

  @Test fun aPressNamesOneChatThroughout() {
    val data = NoticeIds.dataString("chat", bob)
    assertTrue(NoticeIds.sameChat(data, bob, "ann@x", "bob@x"))
    assertTrue(NoticeIds.sameChat(data, bob, "Ann@X", "Bob@X"))
    assertFalse(NoticeIds.sameChat(NoticeIds.dataString("chat", "ann@x\u001feve@x"), bob, "ann@x", "bob@x"))
    assertFalse(NoticeIds.sameChat(null, bob, "ann@x", "bob@x"))
    assertFalse(NoticeIds.sameChat(data, bob, "ann@x", "eve@x"))
    assertFalse(NoticeIds.sameChat(data, bob, "other@x", "bob@x"))
    assertFalse(NoticeIds.sameChat(data, bob, "", ""))
  }

  @Test fun ringsTakeSlotsOfTheirOwnAndGiveThemBack() {
    val a = "ring:ann@x\u001fa@x"
    val b = "ring:ann@x\u001fb@x"
    val ia = NoticeIds.ring(a)
    val ib = NoticeIds.ring(b)
    assertNotEquals(ia, ib)
    assertTrue(NoticeIds.isRing(ia) && NoticeIds.isRing(ib))
    assertEquals(ia, NoticeIds.ringOf(a))
    NoticeIds.releaseRing(a)
    NoticeIds.releaseRing(b)
    assertNull(NoticeIds.ringOf(a))
    for (fixed in listOf(CallNotifier.ONGOING_ID, Background.NOTICE_ID, PushConnect.NOTICE_ID, NoticeIds.CHAT_ID, NoticeIds.MISSED_ID, NoticeIds.SAVED_ID)) {
      assertFalse(NoticeIds.isRing(fixed))
    }
  }
}
