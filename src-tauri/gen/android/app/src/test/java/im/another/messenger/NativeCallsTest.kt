package im.another.messenger

import java.lang.reflect.Modifier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * The JNI contract between NativeCalls.kt and native_calls.rs, pinned on the
 * JVM. The first release crashed the moment a call started because the Rust
 * side took JNI's second argument to `attach` for the class when it was the
 * singleton (an instance method's `this`), and ART died verifying an object
 * it had been told was a class. These tests fail if either half of the
 * contract moves: `attach` and `request` must stay instance methods (Rust
 * takes the class from `this`), and `onCallEvent` must stay the static
 * method with the descriptor Rust resolves once and calls from the backend
 * thread.
 */
class NativeCallsTest {
  private val cls = NativeCalls::class.java

  /** The descriptor native_calls.rs resolves (ON_CALL_EVENT_SIG). */
  private val RUST_DESCRIPTOR = "(Ljava/lang/String;Ljava/lang/String;)V"

  private fun descriptor(m: java.lang.reflect.Method): String {
    fun d(c: Class<*>): String = when {
      c == Void.TYPE -> "V"
      c == java.lang.String::class.java -> "Ljava/lang/String;"
      c.isPrimitive -> c.name
      else -> "L" + c.name.replace('.', '/') + ";"
    }
    return "(" + m.parameterTypes.joinToString("") { d(it) } + ")" + d(m.returnType)
  }

  @Test fun theObjectInitialisesWithoutTheLibraryOrALooper() {
    // Touching the object runs its init block: the library is not loadable
    // on this JVM and nothing is thrown; the singleton exists.
    assertEquals("anotherim-calls", NativeCalls.TAG)
    assertTrue(Modifier.isStatic(cls.getDeclaredField("INSTANCE").modifiers))
  }

  @Test fun attachAndRequestAreInstanceMethodsSoRustIsHandedTheSingleton() {
    val attach = cls.getDeclaredMethod("attach")
    assertTrue(Modifier.isNative(attach.modifiers))
    assertFalse("attach must not be @JvmStatic: Rust takes the class from `this`", Modifier.isStatic(attach.modifiers))
    val request = cls.getDeclaredMethod("request", String::class.java, String::class.java, String::class.java)
    assertTrue(Modifier.isNative(request.modifiers))
    assertFalse(Modifier.isStatic(request.modifiers))
    assertEquals(String::class.java, request.returnType)
  }

  @Test fun onCallEventIsTheStaticMethodRustResolves() {
    val m = cls.getDeclaredMethod("onCallEvent", String::class.java, String::class.java)
    assertTrue("onCallEvent must be @JvmStatic: Rust calls it with GetStaticMethodID", Modifier.isStatic(m.modifiers))
    assertTrue(Modifier.isPublic(m.modifiers))
    assertEquals(RUST_DESCRIPTOR, descriptor(m))
    // One static method of that name, so the resolved id is unambiguous.
    assertEquals(1, cls.declaredMethods.count { it.name == "onCallEvent" && Modifier.isStatic(it.modifiers) })
  }

  @Test fun anEventWithNoShellOrLooperIsDroppedWithoutThrowing() {
    // src/test's android.jar answers defaults: no main looper, a Handler
    // that posts nothing. The backend thread's call must never throw.
    NativeCalls.onCallEvent("Incoming", """{"acc":"a@x","sid":"s1","from":"b@x","video":false}""")
    NativeCalls.onCallEvent("Ended", "not json")
  }

  @Test fun theEventsArgumentsAreReadAsTheCoordinatorTakesThem() {
    val incoming = CallEvent.parse("Incoming", """{"acc":"ann@x","sid":"s1","from":"pavel@x","video":true}""")!!
    assertEquals(CallEvent("Incoming", "ann@x", "s1", "pavel@x", true, ""), incoming)
    val outgoing = CallEvent.parse("Outgoing", """{"acc":"ann@x","sid":"s2","to":"mira@x"}""")!!
    assertEquals(CallEvent("Outgoing", "ann@x", "s2", "mira@x", false, ""), outgoing)
    val ended = CallEvent.parse("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed","duration_ms":0,"video":"1"}""")!!
    assertEquals("missed", ended.outcome)
    assertTrue(ended.video)
    assertEquals("", ended.peer)
    assertNull(CallEvent.parse("Active", "[1,2]"))
    assertNull(CallEvent.parse("Active", ""))
    assertTrue(CallEvent.isTrue("true"))
    assertTrue(CallEvent.isTrue(1))
    assertFalse(CallEvent.isTrue("0"))
    assertFalse(CallEvent.isTrue(null))
  }
}
