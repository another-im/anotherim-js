package im.another.messenger

import org.json.JSONObject

/**
 * One of the backend's call events as Rust hands it over (native_calls.rs:
 * the name and the argument object's JSON), read into what the coordinator
 * takes. Plain Kotlin over org.json, apart from NativeCalls so src/test can
 * run it without the native library.
 */
data class CallEvent(val name: String, val acc: String, val sid: String, val peer: String, val video: Boolean, val outcome: String) {
  /** Hand it to the coordinator. */
  fun applyTo(coordinator: CallCoordinator) = coordinator.backendEvent(name, acc, sid, peer, video, outcome)

  companion object {
    /** `peer` is `from` for Incoming and `to` for Outgoing; null for JSON that is not an object. */
    fun parse(name: String, json: String): CallEvent? {
      val o = try {
        JSONObject(json)
      } catch (_: Exception) {
        return null
      }
      return CallEvent(
        name,
        o.optString("acc"),
        o.optString("sid"),
        if (name == "Outgoing") o.optString("to") else o.optString("from"),
        isTrue(o.opt("video")),
        o.optString("outcome"),
      )
    }

    /** The schema makes `video` a boolean; older backends sent "1". */
    fun isTrue(v: Any?): Boolean = v == true || v == 1 || v == "1" || v == "true"
  }
}
