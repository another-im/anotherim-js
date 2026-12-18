package im.another.messenger

import android.app.Activity
import android.graphics.Color
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import org.json.JSONTokener

/**
 * The window never stays black (the owner's phone, 0.10.1, 2026-12-17: a
 * notice tapped after the process had been woken by a push showed a black
 * window with no sign of life while the backend went on in the log).
 *
 * The page says how far its start got (ui/src/boot-watch.ts:
 * `__anotherBoot()` answers `ready`, `boot:<phase>` or `stalled:<phase>`).
 * Each time the window comes to the front MainActivity asks it [FIRST_ASK_MS]
 * later, and [verdict] says what to do with the answer:
 *
 * - `ready`, or `stalled:…` (the page shows its own error and Retry): nothing;
 * - `boot:…`: the page is alive and starting, asked again in [AGAIN_MS],
 *   until [BOOT_MAX_MS] have gone with no `ready` (its own watch could not
 *   fire: a page whose timers do not run), then reloaded;
 * - no app page (no answer of ours: a blank WebView, a page that never ran
 *   a script) or no answer at all within [ANSWER_MS] (the page's thread
 *   wedged, its renderer gone without a word): reloaded, once it has stayed
 *   so for [GRACE_MS];
 * - no WebView at all, as long: the activity recreated, which is how wry
 *   builds one.
 *
 * Reloads and recreations are counted ([Policy]): past [Policy.MAX] within
 * [Policy.WINDOW_MS] the shell stops and shows its own screen with a way on
 * (MainActivity.showStuck) rather than loop. Plain JVM, for the tests.
 */
class BootWatch(private val now: () -> Long = System::currentTimeMillis) {
  enum class Action { NONE, ASK_AGAIN, RELOAD, RECREATE, GIVE_UP }

  /** When the current wait for `ready` began (the first `boot:` answer since a resume or a restart); 0 for none. */
  private var waitingSince = 0L
  /** Since when the page has been out of reach (no WebView, no page of ours, no answer), looked at again meanwhile; 0 for none. */
  private var troubleSince = 0L
  val policy = Policy(now)

  /** The window came to the front: a new wait. */
  @Synchronized
  fun resumed() {
    waitingSince = 0L
    troubleSince = 0L
  }

  /**
   * What to do with the page's answer to `__anotherBoot()`: [hasPage] is
   * whether the activity has a WebView at all; [answer] what the page said,
   * null when it said nothing within [ANSWER_MS]. A page out of reach is
   * looked at again for [GRACE_MS] first: a cold start's WebView may come
   * late (the app's setup waits for the backend), its page load and parse
   * slowly.
   */
  @Synchronized
  fun verdict(hasPage: Boolean, answer: String?): Action {
    val t = now()
    val trouble = when {
      !hasPage -> Action.RECREATE
      answer == null -> Action.RELOAD
      answer == READY || answer.startsWith(STALLED) || answer.startsWith(BOOTING) -> null
      // Not the app's page, or one that never ran its script.
      else -> Action.RELOAD
    }
    if (trouble != null) {
      waitingSince = 0L
      if (troubleSince == 0L) troubleSince = t
      return if (t - troubleSince >= GRACE_MS) restart(trouble) else Action.ASK_AGAIN
    }
    troubleSince = 0L
    if (answer!!.startsWith(BOOTING)) {
      if (waitingSince == 0L) waitingSince = t
      return if (t - waitingSince >= BOOT_MAX_MS) restart(Action.RELOAD) else Action.ASK_AGAIN
    }
    // `ready`, or `stalled:…`, whose page shows its own error and Retry.
    waitingSince = 0L
    return Action.NONE
  }

  private fun restart(action: Action): Action {
    waitingSince = 0L
    troubleSince = 0L
    return if (policy.allow()) action else Action.GIVE_UP
  }

  /** How many restarts (reloads, recreations) are allowed in a while. */
  class Policy(private val now: () -> Long) {
    private val restarts = ArrayDeque<Long>()

    @Synchronized
    fun allow(): Boolean {
      val t = now()
      while (restarts.isNotEmpty() && t - restarts.first() > WINDOW_MS) restarts.removeFirst()
      if (restarts.size >= MAX) return false
      restarts.addLast(t)
      return true
    }

    /** The person asked for another go (the stuck screen's button): counted afresh. */
    @Synchronized
    fun forget() = restarts.clear()

    companion object {
      const val MAX = 3
      const val WINDOW_MS = 5 * 60_000L
    }
  }

  companion object {
    /** The page's question: `''` where the page is not ours or ran no script. */
    const val ASK = "(window.__anotherBoot && window.__anotherBoot()) || ''"
    const val READY = "ready"
    const val BOOTING = "boot:"
    const val STALLED = "stalled:"

    /** After the window comes to the front, the first look. */
    const val FIRST_ASK_MS = 8_000L
    /** While the page says it is starting, the next look. */
    const val AGAIN_MS = 5_000L
    /** How long the page may answer `boot:…` before it is reloaded all the same. */
    const val BOOT_MAX_MS = 60_000L
    /** How long the page has to answer at all. */
    const val ANSWER_MS = 4_000L
    /** How long the page may stay out of reach, looked at every [AGAIN_MS], before the shell acts. */
    const val GRACE_MS = 15_000L

    /** evaluateJavascript's reply (JSON) as the page's word: a string, else "" (null, a number: no answer of ours). */
    fun parse(reply: String?): String {
      if (reply == null) return ""
      return try {
        JSONTokener(reply).nextValue() as? String ?: ""
      } catch (_: Exception) {
        ""
      }
    }

    /**
     * Whether a phase the page reports means something of it is drawn: the
     * cover can go. `splash` is index.html's own spinner, painted
     * (public/boot-guard.js), which spins from there to the shell or the gate:
     * the cover beside it made two spinners at once (forge #263).
     */
    fun drawn(phase: String): Boolean = phase in DRAWN

    private val DRAWN = setOf("splash", "shell", "backend", "traces", "ready", "stalled")
  }
}

/**
 * The shell's own screen over the window while the page has drawn nothing
 * yet: a spinner where the window would otherwise show its bare colour
 * ([show]); and, once the shell gave up on the page ([stuck]), a line and a
 * button. Touches pass through while it only spins.
 */
class BootCover(private val activity: Activity) {
  private var view: View? = null

  val shown: Boolean get() = view?.parent != null

  /** The spinner over the content, if it is not there (wry's setContentView takes it away: shown again after it). */
  fun show() {
    if (shown) return
    val frame = FrameLayout(activity)
    frame.tag = TAG
    val spinner = ProgressBar(activity)
    spinner.isIndeterminate = true
    frame.addView(spinner, FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER))
    attach(frame)
  }

  /** The shell gave up on the page: [text] and a button that does [retry]. */
  fun stuck(text: String, button: String, retry: () -> Unit) {
    hide()
    val column = LinearLayout(activity)
    column.tag = TAG
    column.orientation = LinearLayout.VERTICAL
    column.gravity = Gravity.CENTER
    column.setBackgroundColor(0xFF17212B.toInt())
    column.isClickable = true
    val line = TextView(activity)
    line.text = text
    line.setTextColor(Color.WHITE)
    line.gravity = Gravity.CENTER
    line.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
    line.setPadding(dp(24), 0, dp(24), dp(16))
    val go = Button(activity)
    go.text = button
    go.setOnClickListener { retry() }
    column.addView(line)
    column.addView(go, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    attach(column)
  }

  fun hide() {
    val v = view ?: return
    (v.parent as? ViewGroup)?.removeView(v)
    view = null
  }

  private fun attach(v: View) {
    view = v
    activity.addContentView(v, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  private fun dp(n: Int): Int = (n * activity.resources.displayMetrics.density).toInt()

  companion object {
    const val TAG = "anotherim-boot-cover"
  }
}
