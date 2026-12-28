package im.another.messenger

import android.content.Context
import android.content.Intent
import android.animation.ValueAnimator
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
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
import android.text.TextUtils
import android.util.Base64
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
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
  private val onChange: () -> Unit = {
    if (shell.coordinator.ringing(key) == null) {
      // Answered by the system (a headset, a car, a watch): this screen is
      // up, so it may start the app's where the app in the background may
      // not -- the same hand-off as its own Answer.
      if (shell.coordinator.takeHandOff(key)) shown?.let { startActivity(CallNotifier.answerIntent(this, it)) }
      finish()
    }
  }
  private var ringtone: Ringtone? = null
  private var vibrating = false
  /** The ringing call on the screen, for the hand-off of a system's answer. */
  private var shown: CallCoordinator.Ringing? = null
  /** The view showing the picture of `avatarFor`, while the activity shows that call. */
  private var avatarView: ImageView? = null
  private var avatarFor = ""
  /** The ring's ripple while it runs. */
  private var ripple: ValueAnimator? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    // Screenshot protection, as the main window has it (MainActivity.setSecure).
    if (AppHosts.secure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    shell = CallsShell.get(this)
    key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: ""
    val ringing = shell.coordinator.ringing(key)
    if (ringing == null) {
      finish()
      return
    }
    shown = ringing
    setContentView(view(ringing))
    shell.coordinator.addListener(onChange)
    if (!ShellNotifications.allowed(this)) ring()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: key
    val ringing = shell.coordinator.ringing(key)
    ripple?.cancel()
    shown = ringing
    if (ringing == null) finish() else setContentView(view(ringing))
  }

  override fun onDestroy() {
    super.onDestroy()
    ripple?.cancel()
    ripple = null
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

  /**
   * The page's call screen (ui/src/views/call-view.ts) drawn natively, so the
   * ring over the lock screen and the call the page shows once answered are
   * one screen, in one style: the
   * theme's ground washed with the caller's colour, along the top the name
   * and one status line, the face large in the middle with the ripple the
   * page draws while a call rings, and along the bottom the page's row of
   * round buttons -- Decline red on the left, Answer green on the right --
   * each labelled under its disc. The colours are the page's
   * (ui/src/styles/theme.css), Night or Day as the system is.
   */
  private fun view(call: CallCoordinator.Ringing): View {
    val dp = resources.displayMetrics.density
    val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    val pal = if (night) NIGHT else DAY
    val name = call.peer.ifEmpty { getString(R.string.call_unknown) }
    val root = FrameLayout(this).apply {
      background = GradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        intArrayOf(blend(tint(name), pal.ground, 0.62f), blend(tint(name), pal.ground, 0.82f), pal.ground),
      )
      fitsSystemWindows = true
    }
    // The band: the name, and under it the status line.
    val band = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding((24 * dp).toInt(), (20 * dp).toInt(), (24 * dp).toInt(), 0)
    }
    band.addView(TextView(this).apply {
      text = name
      tag = TAG_NAME
      setTextColor(pal.ink)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      gravity = Gravity.CENTER
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    })
    band.addView(TextView(this).apply {
      text = getString(if (call.video) R.string.call_incoming_video else R.string.call_incoming)
      tag = TAG_STATUS
      setTextColor(pal.inkDim)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
      gravity = Gravity.CENTER
      setPadding(0, (4 * dp).toInt(), 0, 0)
    })
    if (call.acc.isNotEmpty()) {
      band.addView(TextView(this).apply {
        text = call.acc
        setTextColor(pal.inkDim)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        gravity = Gravity.CENTER
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.MIDDLE
        setPadding(0, (2 * dp).toInt(), 0, 0)
      })
    }
    root.addView(band, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP))
    // The face in the middle, with the ripple of a ringing call.
    val face = faceDp(resources.configuration.screenHeightDp)
    val size = (face * dp).toInt()
    val center = FrameLayout(this).apply { clipChildren = false; clipToPadding = false }
    val ripple = View(this).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setStroke((2 * dp).toInt(), pal.ink)
      }
      alpha = 0f
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    center.addView(ripple, FrameLayout.LayoutParams(size, size, Gravity.CENTER))
    center.addView(avatar(call, face), FrameLayout.LayoutParams(size, size, Gravity.CENTER))
    root.addView(center, FrameLayout.LayoutParams(size * 2, size * 2, Gravity.CENTER))
    pulse(ripple)
    // The row: Decline, Answer.
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(0, 0, 0, (28 * dp).toInt())
    }
    row.addView(button(getString(R.string.call_decline), R.drawable.ic_call_screen_decline, pal.negative, pal.onNegative, pal.ink, ACTION_DECLINE) {
      shell.coordinator.decline(key)
      finish()
    })
    row.addView(Space(this), LinearLayout.LayoutParams((48 * dp).toInt(), 0))
    row.addView(button(getString(R.string.call_answer), R.drawable.ic_call_screen_answer, pal.positive, Color.WHITE, pal.ink, ACTION_ANSWER) {
      startActivity(CallNotifier.answerIntent(this, call))
      finish()
    })
    root.addView(row, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    return root
  }

  /** The page's ripple from the avatar while a call rings (call-view.ts .ring--pulse): 2 s, scale 1 to 1.45, fading; none with animations off. */
  private fun pulse(ring: View) {
    if (!ValueAnimator.areAnimatorsEnabled()) return
    ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 2000
      repeatCount = ValueAnimator.INFINITE
      interpolator = DecelerateInterpolator()
      addUpdateListener {
        val f = it.animatedValue as Float
        ring.scaleX = 1f + 0.45f * f
        ring.scaleY = 1f + 0.45f * f
        ring.alpha = 0.45f * (1f - f)
      }
      start()
      ripple = this
    }
  }

  /** The caller's initial in a circle, and over it their picture once the backend gives it. */
  private fun avatar(call: CallCoordinator.Ringing, face: Int): View {
    val frame = FrameLayout(this)
    val name = call.peer.ifEmpty { getString(R.string.call_unknown) }
    frame.addView(TextView(this).apply {
      text = initial(name)
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_DIP, face * 0.38f)
      gravity = Gravity.CENTER
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(tint(name))
      }
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    val image = ImageView(this).apply {
      tag = TAG_FACE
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
        // Big enough for the screen behind the call, never the whole of a huge one (SmallBitmap).
        val bitmap = runCatching { SmallBitmap.decode(bytes, SCREEN_AVATAR_PX) }.getOrNull() ?: return@execute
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

  /** One of the page's round buttons (call-view.ts .cbtn): a 56 dp disc with its glyph, the label under it. */
  private fun button(label: String, glyph: Int, disc: Int, onDisc: Int, ink: Int, action: String, onClick: () -> Unit): View {
    val dp = resources.displayMetrics.density
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      tag = action
      isClickable = true
      isFocusable = true
      contentDescription = label
      minimumWidth = (72 * dp).toInt()
      setOnClickListener { onClick() }
      addView(ImageView(this@IncomingCallActivity).apply {
        setImageResource(glyph)
        imageTintList = ColorStateList.valueOf(onDisc)
        scaleType = ImageView.ScaleType.CENTER
        background = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(disc)
        }
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }, LinearLayout.LayoutParams((DISC_DP * dp).toInt(), (DISC_DP * dp).toInt()))
      addView(TextView(this@IncomingCallActivity).apply {
        text = label
        setTextColor(ink)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        gravity = Gravity.CENTER
        setPadding(0, (6 * dp).toInt(), 0, 0)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        // Its own width: filling the button's it was cut at 72 dp with the system's large words.
      }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }
  }

  /** The page's colours (ui/src/styles/theme.css), Night and Day. */
  private class Palette(val ground: Int, val ink: Int, val inkDim: Int, val positive: Int, val negative: Int, val onNegative: Int)

  companion object {
    /** The page's avatar on the call screen (call-view.ts .ring aim-avatar) and its discs (.cbtn .disc). */
    private const val AVATAR_DP = 136

    /**
     * The face's size on a screen `height` dp high: the page's, or on a phone
     * on its side what the name above it and the row of buttons below leave
     * (issue #341), as the page's own call screen does it.
     */
    fun faceDp(height: Int): Int = if (height <= 0) AVATAR_DP else (height - 260).coerceIn(56, AVATAR_DP)

    /** The caller's picture is decoded at most this long ([AVATAR_DP] on the densest screens). */
    private const val SCREEN_AVATAR_PX = 576
    private const val DISC_DP = 56

    /** The views' tags, for tests and accessibility checks. */
    const val TAG_NAME = "name"
    const val TAG_STATUS = "status"
    const val TAG_FACE = "face"
    const val ACTION_DECLINE = "reject"
    const val ACTION_ANSWER = "accept"

    private val NIGHT = Palette(0xFF121212.toInt(), 0xFFE9E9E9.toInt(), 0xFFA3A3A3.toInt(), 0xFF4EC27B.toInt(), 0xFFF26D6D.toInt(), 0xFF121212.toInt())
    private val DAY = Palette(0xFFFFFFFF.toInt(), 0xFF1B1B1B.toInt(), 0xFF696969.toInt(), 0xFF28874E.toInt(), 0xFFD93025.toInt(), 0xFFFFFFFF.toInt())

    /** `a` mixed into `b`, `t` of the way to `b`. */
    fun blend(a: Int, b: Int, t: Float): Int {
      fun ch(shift: Int) = (((a shr shift) and 0xFF) * (1 - t) + ((b shr shift) and 0xFF) * t).toInt() and 0xFF
      return (0xFF shl 24) or (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
    }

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
