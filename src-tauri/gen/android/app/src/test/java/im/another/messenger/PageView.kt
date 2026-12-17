package im.another.messenger

import android.content.Context
import android.content.Intent
import android.os.Looper
import android.webkit.ValueCallback
import android.webkit.WebView
import android.webkit.WebViewClient
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController

/*
 * The page as MainActivity sees it, for the Robolectric tests: a WebView that
 * keeps every statement the shell runs in it and answers a script with
 * [answer], with a client of its own as a real WebView has (wry's is set
 * later); and the activity brought up around one. Not a test itself.
 */
class PageView(context: Context) : WebView(context) {
  val scripts = ArrayList<String>()
  var answer: String? = "0"
  /** A page whose thread is wedged: scripts are taken and never answered. */
  var silent = false
  /** What the page answers BootWatch's question (`__anotherBoot()`), JSON as evaluateJavascript gives it; "0" (no page of ours) by default, as [answer]. */
  var boot: String? = null
  /** The shell's reloads and loads of the page, in order (`reload`, or the URL loaded). */
  val loads = ArrayList<String>()
  private var client: WebViewClient = WebViewClient()

  override fun evaluateJavascript(script: String, resultCallback: ValueCallback<String>?) {
    scripts.add(script)
    if (silent) return
    resultCallback?.onReceiveValue(if (script == BootWatch.ASK) (boot ?: answer) else answer)
  }

  override fun reload() {
    loads.add("reload")
  }

  override fun loadUrl(url: String) {
    loads.add(url)
  }

  override fun getWebViewClient(): WebViewClient = client

  override fun setWebViewClient(c: WebViewClient) {
    client = c
  }

  /** The scripts that call `__anotherX`, by that name. */
  fun calls(name: String): List<String> = scripts.filter { it.contains("window.$name(") }
}

/** MainActivity up, with the page made and handed to it as wry does; the bridge it put in the page. */
class Shell(intent: Intent? = null, client: WebViewClient? = null) {
  // A test's shares are its own: the inbox is the process's (ShareInbox.of).
  private val fresh = ShareInbox.forget()
  val controller: ActivityController<MainActivity> = Robolectric.buildActivity(MainActivity::class.java, intent).setup()
  val activity: MainActivity get() = controller.get()
  val page = PageView(activity)
  val bridge: MainActivity.ShellBridge

  init {
    // wry puts the page in the window, hands it over, and sets its client
    // right after: before the guard looks (a view's posts run once it is attached).
    activity.setContentView(page)
    activity.onWebViewCreate(page)
    if (client != null) page.webViewClient = client
    idle()
    bridge = shadowOf(page).getJavascriptInterface("AndroidShell") as MainActivity.ShellBridge
  }

  fun intent(i: Intent) {
    controller.newIntent(i)
    idle()
  }

  companion object {
    fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** Wait, with the main looper turning, until `done` holds (work on the shell's own threads). */
    fun waitFor(what: String = "the condition", done: () -> Boolean) {
      val until = System.currentTimeMillis() + 10_000
      while (!done()) {
        if (System.currentTimeMillis() > until) throw AssertionError("timed out waiting for $what")
        idle()
        Thread.sleep(5)
      }
      idle()
    }
  }
}
