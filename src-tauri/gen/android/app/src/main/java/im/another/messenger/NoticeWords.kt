package im.another.messenger

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context

/**
 * The words of the chats' notices that the shell writes itself, in the
 * person's language (android-4: ru, uk, et
 * and es saw "3 new messages" in English on the lock screen). The rules
 * that pick them (PushNotices, ChatNotices) are plain JVM for their tests,
 * so they take the words from here: [English] until a Context installs the
 * app's resources ([install]), res/values*\/strings.xml with <plurals>,
 * whose English is the same.
 */
interface NoticeWords {
  /** "1 new message", "3 new messages". */
  fun newMessages(count: Int): String
  /** "2 more new messages": what a push counted beyond the lines read. */
  fun moreNewMessages(count: Int): String
  /** A mention's body: "Mentioned you", "Mentioned you · 3 new messages". */
  fun mentioned(count: Int): String
  /** The quiet notice of a mention whose name cannot be read (MentionNotices). */
  fun somebodyMentioned(room: String): String
  /** A senderless push's body. */
  fun newMessage(): String
  /** A secret chat's notice, which names nobody and no words: its title and its body. */
  fun secretChat(): String
  fun secretMessage(): String
  /** A message this device cannot read (`notify <Notify>`'s `unreadable`). */
  fun unreadable(): String
  /** What a message's file is, for one sent with no caption (the page's words, protocol/model.ts). */
  fun picture(): String
  fun video(): String
  fun videoMessage(): String
  fun voiceMessage(): String
  fun audio(): String
  fun file(): String
  fun sticker(): String
  /** An app of a chat whose name is not known. */
  fun app(): String
  /** Several files: "2 attachments". */
  fun attachments(count: Int): String
  /** The group summary's text: "from 2 chats". */
  fun fromChats(chats: Int): String
  /** A sealed chat's line in the group summary: "3 new messages from alice". */
  fun messagesFrom(messages: String, title: String): String
  /** The person themselves, in a MessagingStyle notice. */
  fun you(): String
  /** A call's push that names no caller: its title and words. */
  fun incomingCall(): String
  fun openToAnswer(): String
  /** A contact request's body (push_notice.rs wants_contact): "Wants to be your contact", with the line it carried. */
  fun wantsContact(line: String): String
  /** The title of several contact requests gathered in one notice. */
  fun contactRequests(): String
  /** Its words: how many want to be a contact. */
  fun peopleWantContact(count: Int): String
  /** A message notice's actions (NoticeActions): "Reply", "Mark as read". */
  fun reply(): String
  fun markRead(): String
  /** The line a reply from the notice leaves when it could not be sent: "Not sent: hi". */
  fun notSent(text: String): String
  /** The same where the words must not show (the phone locked): "Reply not sent". */
  fun replyNotSent(): String
  /** The line a reply from the notice shows while it waits for a backend: "Sending: hi". */
  fun sending(text: String): String

  object English : NoticeWords {
    override fun newMessages(count: Int) = if (count <= 1) "1 new message" else "$count new messages"
    override fun moreNewMessages(count: Int) = if (count <= 1) "1 more new message" else "$count more new messages"
    override fun mentioned(count: Int) = if (count <= 1) "Mentioned you" else "Mentioned you · ${newMessages(count)}"
    override fun somebodyMentioned(room: String) = "Somebody was mentioned in $room"
    override fun newMessage() = "New message"
    override fun secretChat() = "Secret chat"
    override fun secretMessage() = "Secret message"
    override fun unreadable() = "Encrypted message you can't read on this device"
    override fun picture() = "Picture"
    override fun video() = "Video"
    override fun videoMessage() = "Video message"
    override fun voiceMessage() = "Voice message"
    override fun audio() = "Audio"
    override fun file() = "File"
    override fun sticker() = "Sticker"
    override fun app() = "App"
    override fun attachments(count: Int) = if (count == 1) "1 attachment" else "$count attachments"
    override fun fromChats(chats: Int) = if (chats == 1) "from 1 chat" else "from $chats chats"
    override fun messagesFrom(messages: String, title: String) = "$messages from $title"
    override fun you() = "You"
    override fun incomingCall() = "Incoming call"
    override fun openToAnswer() = "Open another.im to answer."
    override fun wantsContact(line: String) = if (line.isEmpty()) "Wants to be your contact" else "Wants to be your contact: $line"
    override fun contactRequests() = "Contact requests"
    override fun peopleWantContact(count: Int) = if (count == 1) "1 person wants to be your contact" else "$count people want to be your contact"
    override fun reply() = "Reply"
    override fun markRead() = "Mark as read"
    override fun notSent(text: String) = "Not sent: $text"
    override fun replyNotSent() = "Reply not sent"
    override fun sending(text: String) = "Sending: $text"
  }

  /** The app's resources, read at each use: a change of language shows at the next notice. */
  class Resources(val context: Context) : NoticeWords {
    private val res get() = context.resources
    override fun newMessages(count: Int) = res.getQuantityString(R.plurals.notice_new_messages, count.coerceAtLeast(1), count.coerceAtLeast(1))
    override fun moreNewMessages(count: Int) = res.getQuantityString(R.plurals.notice_more_new_messages, count.coerceAtLeast(1), count.coerceAtLeast(1))
    override fun mentioned(count: Int) =
      if (count <= 1) res.getString(R.string.notice_mentioned) else res.getString(R.string.notice_mentioned_count, newMessages(count))
    override fun somebodyMentioned(room: String) = res.getString(R.string.notice_somebody_mentioned, room)
    override fun newMessage() = res.getString(R.string.notice_new_message)
    override fun secretChat() = res.getString(R.string.notice_secret_chat)
    override fun secretMessage() = res.getString(R.string.notice_secret_message)
    override fun unreadable() = res.getString(R.string.notice_unreadable)
    override fun picture() = res.getString(R.string.notice_picture)
    override fun video() = res.getString(R.string.notice_video)
    override fun videoMessage() = res.getString(R.string.notice_video_message)
    override fun voiceMessage() = res.getString(R.string.notice_voice_message)
    override fun audio() = res.getString(R.string.notice_audio)
    override fun file() = res.getString(R.string.notice_file)
    override fun sticker() = res.getString(R.string.notice_sticker)
    override fun app() = res.getString(R.string.notice_app)
    override fun attachments(count: Int) = res.getQuantityString(R.plurals.notice_attachments, count, count)
    override fun fromChats(chats: Int) = res.getQuantityString(R.plurals.notice_from_chats, chats, chats)
    override fun messagesFrom(messages: String, title: String) = res.getString(R.string.notice_messages_from, messages, title)
    override fun you() = res.getString(R.string.notice_you)
    override fun incomingCall() = res.getString(R.string.call_incoming)
    override fun openToAnswer() = res.getString(R.string.notice_open_to_answer)
    override fun wantsContact(line: String) =
      if (line.isEmpty()) res.getString(R.string.notice_wants_contact) else res.getString(R.string.notice_wants_contact_line, line)
    override fun contactRequests() = res.getString(R.string.notice_contact_requests)
    override fun peopleWantContact(count: Int) = res.getQuantityString(R.plurals.notice_people_want_contact, count, count)
    override fun reply() = res.getString(R.string.notice_reply)
    override fun markRead() = res.getString(R.string.notice_mark_read)
    override fun notSent(text: String) = res.getString(R.string.notice_not_sent, text)
    override fun replyNotSent() = res.getString(R.string.notice_reply_not_sent)
    override fun sending(text: String) = res.getString(R.string.notice_sending, text)
  }

  companion object {
    @Volatile
    var current: NoticeWords = English

    /** The app's words from here on (idempotent; every entry point with a Context calls it). */
    fun install(context: Context) {
      val app = context.applicationContext ?: context
      if ((current as? Resources)?.context !== app) current = Resources(app)
    }

    /**
     * Create a channel, or rename an existing one in the language the app
     * speaks now: Android takes a new name and description for a channel
     * that exists and keeps everything the person set on it.
     */
    fun channel(nm: NotificationManager, id: String, name: String, importance: Int, configure: NotificationChannel.() -> Unit = {}) {
      val ch = NotificationChannel(id, name, importance)
      ch.configure()
      val have = nm.getNotificationChannel(id)
      if (have != null && have.name?.toString() == name && have.description == ch.description) return
      nm.createNotificationChannel(ch)
    }
  }
}
