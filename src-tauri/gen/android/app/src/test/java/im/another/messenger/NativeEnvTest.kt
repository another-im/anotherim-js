package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/*
 * HOME and TMPDIR set from Kotlin before the backend's threads, each only
 * when it differs (the native audit 2026-12-07, B3-L3), to what Rust's
 * store_dirs names.
 */
class NativeEnvTest {
  private class FakeEnv : NativeEnv.Env {
    val vars = HashMap<String, String>()
    var sets = 0
    override fun get(name: String): String? = vars[name]
    override fun set(name: String, value: String) {
      sets++
      vars[name] = value
    }
  }

  @Test fun homeIsTheStoresDataDirectoryAndTmpdirTheCache() {
    val ctx = FakeContext()
    val env = FakeEnv()
    val before = NativeEnv.env
    NativeEnv.env = env
    try {
      NativeEnv.prepare(ctx)
      assertEquals(File(ctx.dataDir, "libtacky/another-im-js/data").path, env.vars["HOME"])
      assertEquals(ctx.cacheDir.path, env.vars["TMPDIR"])
      assertEquals(2, env.sets)
      // Set already: nothing written again.
      NativeEnv.prepare(ctx)
      assertEquals(2, env.sets)
    } finally {
      NativeEnv.env = before
    }
  }

  @Test fun theSegmentIsRusts() {
    val args = File("../../../src/args.rs")
    assertTrue(args.path, args.isFile)
    assertTrue(args.readText().contains("pub const PRODUCT_SEGMENT: &str = \"${NativeEnv.SEGMENT}\";"))
  }
}
