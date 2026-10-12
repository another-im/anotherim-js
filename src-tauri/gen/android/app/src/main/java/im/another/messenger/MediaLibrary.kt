package im.another.messenger

import android.content.Context

/**
 * The webrtc media backend's library, loaded before any backend starts,
 * by whichever entry starts one: the activity (the Tauri app's backend) or
 * PushConnectWorker (the headless one a push starts). Loaded here so its
 * JNI_OnLoad runs and libwebrtc's Java audio finds the app through
 * ContextUtils; tacky then loads the same library by name
 * (`-webrtc-lib libtackymedia_webrtc.so`, src/app.rs). The apk is built for
 * this backend and no other, so an apk without the library is broken and
 * dies here rather than starting calls on something else. Once per process.
 */
object MediaLibrary {
  @Volatile
  private var loaded = false

  @Synchronized
  fun load(context: Context) {
    if (loaded) return
    System.loadLibrary("tackymedia_webrtc")
    Class.forName("org.webrtc.ContextUtils")
      .getMethod("initialize", Context::class.java)
      .invoke(null, context.applicationContext)
    loaded = true
  }
}
