package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Test

/*
 * NoticeMarks' rules (plain JVM): a message told of by a push, a sealed
 * notice or an earlier notice does not ring again, whatever process or
 * libtacky client tells it; only a message stamped after both marks does.
 */
class NoticeMarksTest {
  private val key = "ann@x\u001fbob@x"
  private fun sealed() = ChatNotices.Notice(key, "ann@x", "bob@x", "bob@x", emptyList(), 0, 1, "1 new message", 1000)
  private fun readable() = ChatNotices.Notice(key, "ann@x", "bob@x", "Bob", listOf(ChatNotices.Line("", "hi", 1000)), 1, 0, "", 1000, 1000)

  @Test fun aMessageStampedUpToAPushIsToldAndANewerOneIsNew() {
    val marks = NoticeMarks.told(emptyMap(), key, 100_000)
    val m = marks[key]
    assertEquals(NoticeMarks.Seen.TOLD, NoticeMarks.seen(m, 90_000))
    assertEquals(NoticeMarks.Seen.TOLD, NoticeMarks.seen(m, 100_000))
    // the server's clock a little ahead of the phone's
    assertEquals(NoticeMarks.Seen.TOLD, NoticeMarks.seen(m, 100_000 + NoticeMarks.SKEW_MS))
    assertEquals(NoticeMarks.Seen.NEW, NoticeMarks.seen(m, 100_001 + NoticeMarks.SKEW_MS))
    // no stamp, no mark: as before
    assertEquals(NoticeMarks.Seen.NEW, NoticeMarks.seen(m, 0))
    assertEquals(NoticeMarks.Seen.NEW, NoticeMarks.seen(null, 90_000))
    assertEquals(NoticeMarks.Seen.NEW, NoticeMarks.seen(NoticeMarks.Mark(), 90_000))
  }

  @Test fun aMessageShownIsShownByItsOwnStampWithNoSkew() {
    val marks = NoticeMarks.shown(emptyMap(), key, 50_000, 60_000)
    assertEquals(NoticeMarks.Seen.SHOWN, NoticeMarks.seen(marks[key], 50_000))
    assertEquals(NoticeMarks.Seen.SHOWN, NoticeMarks.seen(marks[key], 40_000))
    // the next live message a second later rings
    assertEquals(NoticeMarks.Seen.NEW, NoticeMarks.seen(marks[key], 51_000))
    // forward only, and a stamp of 0 marks nothing
    assertEquals(50_000L, NoticeMarks.shown(marks, key, 10_000, 70_000)[key]!!.shownTs)
    assertEquals(marks, NoticeMarks.shown(marks, key, 0, 70_000))
  }

  @Test fun whatEachIsToTheNoticeShowing() {
    // new: posted as ever
    assertEquals(NoticeMarks.Act.POST, NoticeMarks.act(NoticeMarks.Seen.NEW, null))
    assertEquals(NoticeMarks.Act.POST, NoticeMarks.act(NoticeMarks.Seen.NEW, sealed()))
    // told by a push: its words over the push's notice, quietly; nothing where the notice was swiped away
    assertEquals(NoticeMarks.Act.QUIET, NoticeMarks.act(NoticeMarks.Seen.TOLD, sealed()))
    assertEquals(NoticeMarks.Act.QUIET, NoticeMarks.act(NoticeMarks.Seen.TOLD, readable()))
    assertEquals(NoticeMarks.Act.SKIP, NoticeMarks.act(NoticeMarks.Seen.TOLD, null))
    // shown already: its words back over a notice sealed since, else nothing
    assertEquals(NoticeMarks.Act.QUIET, NoticeMarks.act(NoticeMarks.Seen.SHOWN, sealed()))
    assertEquals(NoticeMarks.Act.SKIP, NoticeMarks.act(NoticeMarks.Seen.SHOWN, readable()))
    assertEquals(NoticeMarks.Act.SKIP, NoticeMarks.act(NoticeMarks.Seen.SHOWN, null))
  }

  @Test fun theMarksGoToTextAndBackAndKeepTheRecentChats() {
    val marks = NoticeMarks.shown(NoticeMarks.told(emptyMap(), key, 100), key, 90, 110)
    assertEquals(marks, NoticeMarks.fromJson(NoticeMarks.toJson(marks)))
    assertEquals(NoticeMarks.Mark(100, 90, 110), marks[key])
    assertEquals(emptyMap<String, NoticeMarks.Mark>(), NoticeMarks.fromJson("not json"))
    assertEquals(emptyMap<String, NoticeMarks.Mark>(), NoticeMarks.fromJson(null))
    var many = emptyMap<String, NoticeMarks.Mark>()
    for (i in 0..NoticeMarks.KEPT) many = NoticeMarks.told(many, "ann@x\u001fc$i@x", i.toLong() + 1)
    assertEquals(NoticeMarks.KEPT, many.size)
    // the least recently touched went
    assertEquals(null, many["ann@x\u001fc0@x"])
    assertEquals(NoticeMarks.KEPT.toLong() + 1, many["ann@x\u001fc${NoticeMarks.KEPT}@x"]!!.toldAt)
  }
}
