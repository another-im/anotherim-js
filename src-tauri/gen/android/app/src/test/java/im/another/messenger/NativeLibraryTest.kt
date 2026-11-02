package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/*
 * The classes that hold the JNI natives, on the plain JVM where
 * libanotherim_tacky is not loadable: which of them come up anyway (the
 * call surface's and the headless backend's, so a test or a process
 * without the library does not die touching them), what a request answers
 * then, and which refuse (the media library, whose absence is a broken
 * apk). Robolectric runs the same classes instrumented, against the fakes in
 * Shadows.kt; this is what they do without them. The two file providers
 * are FileProvider under names of their own.
 */
class NativeLibraryTest {
  @Test fun aRequestWithoutTheLibraryIsAnErrorReplyNotAThrow() {
    val reply = JSONObject(NativeCalls.requestOrError("conn", "network_changed", "{}"))
    assertTrue(reply.getString("error").isNotEmpty())
  }

  @Test fun theHeadlessBackendComesUpWithoutTheLibraryAndItsNativesNeedIt() {
    try {
      HeadlessBackend.adopted()
      fail("a native without the library")
    } catch (e: UnsatisfiedLinkError) {
      // As on a JVM without it: the object is there, its natives are not.
    }
  }

  @Test fun theMediaLibraryMissingIsABrokenApkAndSaysSo() {
    try {
      MediaLibrary.load(FakeContext())
      fail("an apk without the media library must not start calls on something else")
    } catch (e: UnsatisfiedLinkError) {
      assertTrue(e.message!!.contains("tackymedia_webrtc"))
    }
  }

  @Test fun theFileProvidersAreFileProviders() {
    assertEquals(androidx.core.content.FileProvider::class.java, LogFileProvider()::class.java.superclass)
    assertEquals(androidx.core.content.FileProvider::class.java, SharedFileProvider()::class.java.superclass)
  }
}
