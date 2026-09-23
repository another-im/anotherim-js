package im.another.desktop

import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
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
  }
}
