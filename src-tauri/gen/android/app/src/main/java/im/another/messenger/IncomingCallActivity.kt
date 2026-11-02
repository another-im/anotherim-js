package im.another.messenger

import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Base64
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The incoming call over a locked or dark screen: the ringing
 * notification's full-screen intent (CallNotifier), which the system starts
 * when the screen is off or locked, as the phone app's own call screen. Who
 * is calling, Answer, Decline, nothing else; it needs no backend and no
 * page, so it is up the moment the push or the propose arrives. The
 * caller's picture is asked of the backend ([loadAvatar]) and replaces
 * their initial when it comes; a backend that is not up, or has none, leaves
 * the initial. With the app's notifications off there is no ringing
 * notification and CallNotifier starts this screen directly: it then rings
 * and vibrates itself, as the system's ringer mode allows. Answer
 * starts MainActivity on the call (CallNotifier.ACTION_ANSWER, which asks
 * for the microphone and answers through the backend); Decline tells the
 * coordinator. It goes by itself when the ringing ends however it ends --
 * answered on another device, retracted, timed out.
 */
class IncomingCallActivity : AppCompatActivity() {
  private lateinit var key: String
  private lateinit var shell: CallsShell
  private val onChange: () -> Unit = { if (shell.coordinator.ringing(key) == null) finish() }
  private var ringtone: Ringtone? = null
  private var vibrating = false
  /** The view showing the picture of `avatarFor`, while the activity shows that call. */
  private var avatarView: ImageView? = null
  private var avatarFor = ""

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
    if (!ShellNotifications.allowed(this)) ring()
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
    silence()
    if (::shell.isInitialized) shell.coordinator.removeListener(onChange)
  }

  override fun finish() {
    silence()
    super.finish()
  }

  /** The ringtone and the vibration the notification would have played, as the ringer mode allows. */
  private fun ring() {
    val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    val mode = am?.ringerMode ?: AudioManager.RINGER_MODE_NORMAL
    if (mode == AudioManager.RINGER_MODE_SILENT) return
    if (mode == AudioManager.RINGER_MODE_NORMAL) {
      ringtone = runCatching {
        RingtoneManager.getRingtone(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))?.apply {
          audioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
          isLooping = true
          play()
        }
      }.onFailure { Log.w(NativeCalls.TAG, "the ringtone would not play: ${it.message}") }.getOrNull()
    }
    @Suppress("DEPRECATION")
    val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    if (vibrator?.hasVibrator() == true) {
      vibrator.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 1000, 1000), 0))
      vibrating = true
    }
  }

  private fun silence() {
    ringtone?.let { runCatching { it.stop() } }
    ringtone = null
    if (vibrating) {
      @Suppress("DEPRECATION")
      (getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)?.cancel()
      vibrating = false
    }
  }

  /** Whether this screen rings by itself (tests). */
  internal val ringsItself: Boolean get() = ringtone != null || vibrating

  private fun view(call: CallCoordinator.Ringing): View {
    val dp = resources.displayMetrics.density
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(0xFF0E1621.toInt())
      setPadding((32 * dp).toInt(), (48 * dp).toInt(), (32 * dp).toInt(), (64 * dp).toInt())
      fitsSystemWindows = true
    }
    root.addView(avatar(call), LinearLayout.LayoutParams((AVATAR_DP * dp).toInt(), (AVATAR_DP * dp).toInt()).apply {
      bottomMargin = (24 * dp).toInt()
    })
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
      startActivity(CallNotifier.answerIntent(this, call))
      finish()
    })
    root.addView(buttons)
    return root
  }

  /** The caller's initial in a circle, and over it their picture once the backend gives it. */
  private fun avatar(call: CallCoordinator.Ringing): View {
    val frame = FrameLayout(this)
    val name = call.peer.ifEmpty { getString(R.string.call_unknown) }
    frame.addView(TextView(this).apply {
      text = initial(name)
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 40f)
      gravity = Gravity.CENTER
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(tint(name))
      }
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    val image = ImageView(this).apply {
      visibility = View.GONE
      scaleType = ImageView.ScaleType.CENTER_CROP
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    frame.addView(image, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    avatarView = image
    val wanted = call.acc + "\u001f" + call.peer
    avatarFor = wanted
    if (call.acc.isNotEmpty() && call.peer.isNotEmpty()) {
      val loader = loadAvatar
      avatars.execute {
        val bytes = runCatching { loader(call.acc, call.peer) }.getOrNull() ?: return@execute
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@execute
        main.post {
          if (isDestroyed || avatarFor != wanted) return@post
          val view = avatarView ?: return@post
          view.setImageDrawable(RoundedBitmapDrawableFactory.create(resources, bitmap).apply { isCircular = true })
          view.visibility = View.VISIBLE
        }
      }
    }
    return frame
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

  companion object {
    private const val AVATAR_DP = 112

    private val main = Handler(Looper.getMainLooper())
    private val avatars = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-call-avatar") }

    /**
     * The picture of `jid` for `acc`, as image bytes, or null for none: the
     * backend's `avatar metadata` hash, then that hash's `avatar data`.
     * Called off the main thread; a test puts its own in.
     */
    @Volatile
    var loadAvatar: (String, String) -> ByteArray? = { acc, jid -> backendAvatar(acc, jid) }

    fun backendAvatar(acc: String, jid: String): ByteArray? {
      val meta = JSONObject(NativeCalls.requestOrError("avatar", "metadata", JSONObject().put("acc", acc).put("jid", jid).toString()))
      val hash = meta.optJSONObject("ok")?.optString("hash").orEmpty()
      if (hash.isEmpty()) return null
      val data = JSONObject(NativeCalls.requestOrError("avatar", "data", JSONObject().put("acc", acc).put("hash", hash).toString()))
      val b64 = data.optString("ok").filterNot { it.isWhitespace() }
      if (b64.isEmpty()) return null
      return Base64.decode(b64, Base64.DEFAULT)
    }

    /** The first letter of a name or JID, upper case; "?" for none. */
    fun initial(name: String): String {
      val first = name.trim().firstOrNull { it.isLetterOrDigit() } ?: return "?"
      return first.uppercaseChar().toString()
    }

    /** A steady colour for a name, from a few that take white text. */
    fun tint(name: String): Int = TINTS[(name.hashCode() and 0x7fffffff) % TINTS.size]

    private val TINTS = intArrayOf(
      0xFF3A6EA5.toInt(), 0xFF2E7D5B.toInt(), 0xFF8E4A9E.toInt(), 0xFFB0523B.toInt(), 0xFF5A5FA8.toInt(), 0xFF1F7A8C.toInt(),
    )
  }
}
