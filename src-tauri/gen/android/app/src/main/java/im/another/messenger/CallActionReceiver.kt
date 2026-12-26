package im.another.messenger

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * The notifications' Decline, Hang up, Mute and a group call's Leave (CallNotifier): straight to the
 * coordinator, which tells the backend off the main thread. No activity is
 * started, so neither needs the app in front.
 */
class CallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val shell = CallsShell.get(context)
    val key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: ""
    when (intent.action) {
      ACTION_DECLINE -> {
        shell.coordinator.decline(key)
        // A ring this process does not know (left by one that died): its notice goes all the same.
        // The id it rang under, as its own notice said (CallNotifier.EXTRA_NOTICE_ID); none, nothing taken down.
        val nid = intent.getIntExtra(CallNotifier.EXTRA_NOTICE_ID, -1)
        if (shell.coordinator.ringing(key) == null) CallNotifier.cancelOrphans(context) { nid < 0 || it != nid }
      }
      ACTION_HANGUP -> {
        val sid = intent.getStringExtra(CallNotifier.EXTRA_SID) ?: ""
        // The account too: two of ours may share a sid (one calling the other).
        val acc = intent.getStringExtra(CallNotifier.EXTRA_ACC) ?: ""
        // A call answered from a push before its propose arrived has no sid
        // yet: hanging it up is declining what is expected.
        if (sid.isNotEmpty()) shell.coordinator.hangup(acc, sid) else shell.coordinator.decline(key)
      }
      ACTION_LEAVE -> shell.coordinator.leaveGroup(intent.getStringExtra(CallNotifier.EXTRA_ACC) ?: "", intent.getStringExtra(CallNotifier.EXTRA_JID) ?: "")
      ACTION_MUTE -> shell.coordinator.setMuted(intent.getBooleanExtra(CallNotifier.EXTRA_MUTE, true))
    }
  }

  companion object {
    const val ACTION_DECLINE = "im.another.messenger.DECLINE_CALL"
    const val ACTION_HANGUP = "im.another.messenger.HANGUP_CALL"
    const val ACTION_LEAVE = "im.another.messenger.LEAVE_GROUP_CALL"
    const val ACTION_MUTE = "im.another.messenger.MUTE_CALL"
  }
}
