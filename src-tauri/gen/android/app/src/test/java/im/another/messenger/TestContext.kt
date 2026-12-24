package im.another.messenger

import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.SharedPreferences
import java.io.File
import java.nio.file.Files

/*
 * Just enough of a Context for the shell's code that keeps a choice in
 * preferences or starts a service: src/test's android.jar answers defaults
 * (null, 0, false) and keeps nothing, so a test that wants to read back what
 * was stored, or see a service started, hands one of these instead. Not a
 * test itself.
 */

/** SharedPreferences in a map; `apply` and `commit` both take effect at once. */
class FakePrefs : SharedPreferences {
  val values = HashMap<String, Any?>()

  override fun getAll(): MutableMap<String, *> = HashMap(values)
  override fun getString(key: String?, defValue: String?): String? = values[key] as String? ?: defValue
  @Suppress("UNCHECKED_CAST")
  override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
    values[key] as MutableSet<String>? ?: defValues
  override fun getInt(key: String?, defValue: Int): Int = values[key] as Int? ?: defValue
  override fun getLong(key: String?, defValue: Long): Long = values[key] as Long? ?: defValue
  override fun getFloat(key: String?, defValue: Float): Float = values[key] as Float? ?: defValue
  override fun getBoolean(key: String?, defValue: Boolean): Boolean = values[key] as Boolean? ?: defValue
  override fun contains(key: String?): Boolean = values.containsKey(key)
  override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
  override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}

  override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
    private val puts = HashMap<String, Any?>()
    private val removes = HashSet<String>()
    private var clear = false

    override fun putString(key: String, value: String?) = also { puts[key] = value }
    override fun putStringSet(key: String, values: MutableSet<String>?) = also { puts[key] = values }
    override fun putInt(key: String, value: Int) = also { puts[key] = value }
    override fun putLong(key: String, value: Long) = also { puts[key] = value }
    override fun putFloat(key: String, value: Float) = also { puts[key] = value }
    override fun putBoolean(key: String, value: Boolean) = also { puts[key] = value }
    override fun remove(key: String) = also { removes.add(key) }
    override fun clear() = also { clear = true }
    override fun commit(): Boolean {
      apply()
      return true
    }
    override fun apply() {
      if (clear) values.clear()
      removes.forEach { values.remove(it) }
      values.putAll(puts)
    }
  }
}

/**
 * A context with preferences per file name, a log of the services it was
 * asked to start or stop ("start" / "stop"), and a temporary directory of
 * its own as noBackupFilesDir; no system services.
 */
class FakeContext : ContextWrapper(null) {
  val prefs = HashMap<String, FakePrefs>()
  val services = ArrayList<String>()
  val dir: File by lazy { Files.createTempDirectory("anotherim-test").toFile().apply { deleteOnExit() } }

  fun prefs(name: String): FakePrefs = prefs.getOrPut(name) { FakePrefs() }

  override fun getSharedPreferences(name: String, mode: Int): SharedPreferences = prefs(name)
  override fun getApplicationContext(): Context = this
  override fun getPackageName(): String = "im.another.messenger"
  override fun getSystemService(name: String): Any? = null
  override fun getNoBackupFilesDir(): File = dir
  override fun getDataDir(): File = File(dir, "data")
  override fun getFilesDir(): File = File(dir, "files")
  override fun getCacheDir(): File = File(dir, "cache")

  override fun startService(service: Intent?): ComponentName? {
    services.add("start")
    return null
  }

  override fun startForegroundService(service: Intent?): ComponentName? {
    services.add("start")
    return null
  }

  override fun stopService(name: Intent?): Boolean {
    services.add("stop")
    return true
  }
}
