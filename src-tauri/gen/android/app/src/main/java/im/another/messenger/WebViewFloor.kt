package im.another.messenger

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.webkit.WebView
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * The oldest Android System WebView the page runs in (the shell audit of
 * 2026-11-02, android-13): a de-Googled ROM, a vendor WebView or one never
 * updated otherwise gave a blank or half-drawn window with no word why.
 * [MIN_MAJOR] is the Chromium the page's bundle is built for (ui's
 * vite.config.ts BUILD_TARGET, ES2020: Chromium 80; Android 11's stock
 * WebView is 83), kept in step with it. Below it MainActivity shows
 * [WebViewUpdateActivity] instead of the page. An unknown version (no
 * package said, a name that is not a number) is let through: the page's
 * own boot guard (ui/public/boot-guard.js) still speaks for an engine it
 * cannot run in.
 */
object WebViewFloor {
  const val MIN_MAJOR = 80

  /** The leading number of a WebView's versionName ("120.0.6099.230" → 120), or null. */
  fun major(versionName: String?): Int? = versionName?.trim()?.takeWhile { it.isDigit() }?.toIntOrNull()

  fun tooOld(versionName: String?): Boolean = major(versionName)?.let { it < MIN_MAJOR } ?: false

  /** The WebView package in use: its name and versionName, or null where none is said. */
  fun current(): Pair<String, String>? = try {
    WebView.getCurrentWebViewPackage()?.let { it.packageName to (it.versionName ?: "") }
  } catch (_: Throwable) {
    null
  }
}

/**
 * The plain-language screen for a WebView below [WebViewFloor.MIN_MAJOR]:
 * what is wrong, the store page of the WebView in use (Google Play's
 * "Android System WebView" where it is that one), and what to do without
 * Google Play. Native views only: the WebView is what cannot be trusted.
 */
class WebViewUpdateActivity : AppCompatActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val pkg = intent.getStringExtra(EXTRA_PACKAGE)?.ifEmpty { null } ?: DEFAULT_PACKAGE
    val version = intent.getStringExtra(EXTRA_VERSION)?.ifEmpty { null } ?: "?"
    val pad = dp(24)
    val column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(pad, pad * 2, pad, pad)
    }
    column.addView(TextView(this).apply {
      text = getString(R.string.webview_old_title)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
      gravity = Gravity.CENTER
    })
    column.addView(TextView(this).apply {
      text = getString(R.string.webview_old_text, version, WebViewFloor.MIN_MAJOR)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
      setPadding(0, pad, 0, pad)
    })
    column.addView(Button(this).apply {
      text = getString(R.string.webview_old_update)
      setOnClickListener { openStore(pkg) }
    })
    column.addView(TextView(this).apply {
      text = getString(R.string.webview_old_hint)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      setPadding(0, pad, 0, pad)
    })
    column.addView(Button(this).apply {
      text = getString(R.string.webview_old_close)
      setOnClickListener { finishAndRemoveTask() }
    })
    setContentView(ScrollView(this).apply { addView(column) })
  }

  private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

  /** The store's page for `pkg`: a store app if one takes market://, else the Play page in a browser. */
  private fun openStore(pkg: String) {
    for (uri in listOf("market://details?id=$pkg", "https://play.google.com/store/apps/details?id=$pkg")) {
      try {
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return
      } catch (_: ActivityNotFoundException) {
        // The next way, if there is one.
      }
    }
  }

  companion object {
    const val EXTRA_PACKAGE = "im.another.messenger.webviewPackage"
    const val EXTRA_VERSION = "im.another.messenger.webviewVersion"
    const val DEFAULT_PACKAGE = "com.google.android.webview"

    fun intent(context: Context, pkg: String, version: String): Intent =
      Intent(context, WebViewUpdateActivity::class.java).putExtra(EXTRA_PACKAGE, pkg).putExtra(EXTRA_VERSION, version)
  }
}
