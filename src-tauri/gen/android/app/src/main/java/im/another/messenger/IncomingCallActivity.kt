package im.another.messenger

import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * The incoming call over a locked or dark screen: the ringing
 * notification's full-screen intent (CallNotifier), which the system starts
 * when the screen is off or locked, as the phone app's own call screen. Who
 * is calling, Answer, Decline, nothing else; it needs no backend and no
 * page, so it is up the moment the push or the propose arrives. Answer
 * starts MainActivity on the call (CallNotifier.ACTION_ANSWER, which asks
 * for the microphone and answers through the backend); Decline tells the
 * coordinator. It goes by itself when the ringing ends however it ends --
 * answered on another device, retracted, timed out.
 */
class IncomingCallActivity : AppCompatActivity() {
  private lateinit var key: String
  private lateinit var shell: CallsShell
  private val onChange: () -> Unit = { if (shell.coordinator.ringing(key) == null) finish() }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    shell = CallsShell.get(this)
    key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: ""
    val ringing = shell.coordinator.ringing(key)
    if (ringing == null) {
      finish()
      return
    }
    setContentView(view(ringing))
    shell.coordinator.addListener(onChange)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: key
    val ringing = shell.coordinator.ringing(key)
    if (ringing == null) finish() else setContentView(view(ringing))
  }

  override fun onDestroy() {
    super.onDestroy()
    if (::shell.isInitialized) shell.coordinator.removeListener(onChange)
  }

  private fun view(call: CallCoordinator.Ringing): View {
    val dp = resources.displayMetrics.density
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(0xFF0E1621.toInt())
      setPadding((32 * dp).toInt(), (48 * dp).toInt(), (32 * dp).toInt(), (64 * dp).toInt())
      fitsSystemWindows = true
    }
    root.addView(TextView(this).apply {
      text = getString(if (call.video) R.string.call_incoming_video else R.string.call_incoming)
      setTextColor(0xFFAAB4BE.toInt())
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
      gravity = Gravity.CENTER
    })
    root.addView(TextView(this).apply {
      text = call.peer.ifEmpty { getString(R.string.call_unknown) }
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f)
      gravity = Gravity.CENTER
      setPadding(0, (12 * dp).toInt(), 0, 0)
    })
    if (call.acc.isNotEmpty()) {
      root.addView(TextView(this).apply {
        text = call.acc
        setTextColor(0xFF7A8792.toInt())
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        gravity = Gravity.CENTER
        setPadding(0, (6 * dp).toInt(), 0, 0)
      })
    }
    root.addView(Space(this), LinearLayout.LayoutParams(0, 0, 1f))
    val buttons = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    buttons.addView(button(getString(R.string.call_decline), 0xFFE53935.toInt()) {
      shell.coordinator.decline(key)
      finish()
    })
    buttons.addView(Space(this), LinearLayout.LayoutParams((40 * dp).toInt(), 0))
    buttons.addView(button(getString(R.string.call_answer), 0xFF43A047.toInt()) {
      startActivity(
        Intent(this, MainActivity::class.java)
          .setAction(CallNotifier.ACTION_ANSWER)
          .putExtra(CallNotifier.EXTRA_KEY, call.key)
          .putExtra(CallNotifier.EXTRA_ACC, call.acc)
          .putExtra(CallNotifier.EXTRA_PEER, call.peer)
          .putExtra(CallNotifier.EXTRA_VIDEO, call.video)
          .putExtra(CallNotifier.EXTRA_SID, call.sid)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      )
      finish()
    })
    root.addView(buttons)
    return root
  }

  private fun button(label: String, color: Int, onClick: () -> Unit): Button {
    val dp = resources.displayMetrics.density
    return Button(this).apply {
      text = label
      isAllCaps = false
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
      backgroundTintList = ColorStateList.valueOf(color)
      minimumWidth = (132 * dp).toInt()
      minimumHeight = (64 * dp).toInt()
      setOnClickListener { onClick() }
    }
  }
}
