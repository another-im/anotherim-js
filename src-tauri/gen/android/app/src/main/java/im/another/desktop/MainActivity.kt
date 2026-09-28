package im.another.desktop

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private val bars = BarsDrawable()

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // The webrtc media backend, before the backend starts (super.onCreate
    // brings the Rust side up): loaded here so its JNI_OnLoad runs, and
    // libwebrtc's Java audio finds the app through ContextUtils. tacky then
    // loads the same library by name (`-webrtc-lib libtacky_webrtc.so`,
    // src/app.rs). The apk is built for this backend and no other, so an
    // apk without the library is broken and dies here rather than starting
    // calls on something else.
    System.loadLibrary("tacky_webrtc")
    Class.forName("org.webrtc.ContextUtils")
      .getMethod("initialize", android.content.Context::class.java)
      .invoke(null, applicationContext)
    super.onCreate(savedInstanceState)

    // Edge to edge is the rule for an app targeting Android 16, so the
    // window runs under the status bar, the navigation bar and the keyboard.
    // The page is not laid out for that (the user, 2026-09-28: "it overlaps
    // with statusbar"), so the content view is padded off all three and
    // the bands left bare are painted here in the colours the page asks for
    // (ShellBridge.setSystemBars; state/theme.ts sends them): the header's
    // surface above, the composer's or the list's below, as a Material app
    // would colour its own bars. The keyboard is an inset like the others,
    // which is what makes the composer rise above it.
    val content = findViewById<View>(android.R.id.content)
    content.background = bars
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bounds = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      v.setPadding(bounds.left, bounds.top, bounds.right, bounds.bottom)
      bars.insets = bounds
      bars.invalidateSelf()
      WindowInsetsCompat.CONSUMED
    }

    // Back: the page first (a menu, a sheet, the open chat -- state/shell.ts
    // says what a step back is), the launcher only when the page had
    // nothing to leave. The Tauri activity registers no handler of its own
    // (handleBackNavigation = false), so without this the system finished
    // the activity: a swipe in a chat closed the app (the user, 2026-09-28).
    // moveTaskToBack keeps the process, and the backend in it, alive.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = webView
        if (wv == null) {
          moveTaskToBack(true)
          return
        }
        wv.evaluateJavascript("(typeof window.__anotherBack === 'function' && window.__anotherBack()) ? 1 : 0") { result ->
          if (result != "1") moveTaskToBack(true)
        }
      }
    })
  }

  // wry calls this before the page is loaded (setWebView, then loadUrl), so
  // the bridge is in the page's window from its first script on.
  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(ShellBridge(), "AndroidShell")
  }

  /** What the page may ask of the shell; kept through R8 by proguard-rules.pro. */
  inner class ShellBridge {
    @JavascriptInterface
    fun setSystemBars(top: String, bottom: String) {
      val t = parseColor(top) ?: return
      val b = parseColor(bottom) ?: return
      runOnUiThread {
        bars.top = t
        bars.bottom = b
        bars.invalidateSelf()
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = ColorUtils.calculateLuminance(t) > 0.5
        controller.isAppearanceLightNavigationBars = ColorUtils.calculateLuminance(b) > 0.5
      }
    }
  }

  /** The bands around the padded content: the top one in the header's colour, the bottom one in the pane's. */
  private class BarsDrawable : Drawable() {
    var insets: Insets = Insets.NONE
    var top: Int = 0xFF17212B.toInt()
    var bottom: Int = 0xFF0E1621.toInt()
    private val paint = Paint()

    override fun draw(canvas: Canvas) {
      val r = bounds
      paint.color = top
      canvas.drawRect(r.left.toFloat(), r.top.toFloat(), r.right.toFloat(), (r.bottom - insets.bottom).toFloat(), paint)
      paint.color = bottom
      canvas.drawRect(r.left.toFloat(), (r.bottom - insets.bottom).toFloat(), r.right.toFloat(), r.bottom.toFloat(), paint)
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.OPAQUE
  }

  companion object {
    /** A CSS hex colour (#rgb, #rrggbb, #rrggbbaa) as ARGB; anything else is refused. */
    fun parseColor(css: String): Int? {
      val s = css.trim().removePrefix("#")
      val hex = when (s.length) {
        3 -> s.map { "$it$it" }.joinToString("")
        6 -> s
        8 -> s.substring(0, 6)
        else -> return null
      }
      val rgb = hex.toLongOrNull(16) ?: return null
      return (0xFF000000L or rgb).toInt()
    }
  }
}
