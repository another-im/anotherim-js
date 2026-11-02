package im.another.messenger

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlScope
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

/**
 * [Telecom] over androidx.core:core-telecom's CallsManager (the shell audit
 * of 2026-11-02, android-7): the app registered once as a self-managed
 * calling app (MANAGE_OWN_CALLS, which the manifest has had for the
 * phoneCall service), each call added with `addCall`, whose session lives
 * till the call is disconnected. On Android 14+ that is the platform's own
 * transactional API; before, core-telecom's JetpackConnectionService (its
 * manifest entry merged in). The system's requests (answer, disconnect,
 * hold, resume, the endpoints, a mute from a car) are posted to the main
 * thread, the coordinator's, and answered at once: core-telecom allows each
 * five seconds, and the call's state follows from the backend's events
 * whatever the request answered.
 *
 * Anything that fails -- registering, adding, a request -- is logged and the
 * call goes on without the system (SystemCalls' `failed`/`gone`), with
 * CallAudio doing its audio as before.
 */
class TelecomCalls(context: Context, private val onMain: (() -> Unit) -> Unit) : Telecom {
  private val app = context.applicationContext
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val manager: CallsManager? by lazy { register() }

  private fun register(): CallsManager? {
    if (ContextCompat.checkSelfPermission(app, Manifest.permission.MANAGE_OWN_CALLS) != PackageManager.PERMISSION_GRANTED) return null
    return try {
      CallsManager(app).also {
        it.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE or CallsManager.CAPABILITY_SUPPORTS_VIDEO_CALLING)
      }
    } catch (e: Exception) {
      Log.w(NativeCalls.TAG, "Telecom will not take the app's calls: $e")
      null
    }
  }

  // MANAGE_OWN_CALLS is checked in register(), which `manager` is null without.
  @SuppressLint("MissingPermission")
  override fun add(key: String, peer: String, incoming: Boolean, video: Boolean, events: SystemCallEvents) {
    val calls = manager ?: return onMain { events.failed() }
    val attributes = CallAttributesCompat(
      displayName = peer,
      address = Uri.fromParts("xmpp", peer, null),
      direction = if (incoming) CallAttributesCompat.DIRECTION_INCOMING else CallAttributesCompat.DIRECTION_OUTGOING,
      callType = if (video) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
      callCapabilities = CallAttributesCompat.SUPPORTS_SET_INACTIVE,
    )
    scope.launch {
      try {
        calls.addCall(
          attributes,
          onAnswer = { onMain { events.answer() } },
          onDisconnect = { onMain { events.disconnect() } },
          onSetActive = { onMain { events.hold(false) } },
          onSetInactive = { onMain { events.hold(true) } },
        ) {
          val control = Control(this)
          onMain { events.ready(control) }
          launch {
            currentCallEndpoint.combine(availableEndpoints) { now, all -> now to all }.collect { (now, all) ->
              control.known(all)
              val current = endpoint(now)
              val available = all.map { endpoint(it) }
              onMain { events.endpoints(current, available) }
            }
          }
          // The first is the state the call started in, not a press.
          launch { isMuted.drop(1).collect { on -> onMain { events.muted(on) } } }
        }
      } catch (e: Exception) {
        Log.w(NativeCalls.TAG, "Telecom did not take the call: $e")
        onMain { events.failed() }
        return@launch
      }
      onMain { events.gone() }
    }
  }

  /** The requests on one call, each in its own coroutine on the call's scope; a refusal is logged. */
  private class Control(private val call: CallControlScope) : SystemCallControl {
    private val endpoints = HashMap<String, CallEndpointCompat>()

    fun known(all: List<CallEndpointCompat>) {
      endpoints.clear()
      for (e in all) endpoints[e.identifier.toString()] = e
    }

    private fun request(what: String, op: suspend CallControlScope.() -> Any) {
      call.launch {
        try {
          val r = call.op()
          if (r is androidx.core.telecom.CallControlResult.Error) Log.w(NativeCalls.TAG, "Telecom refused $what: ${r.errorCode}")
        } catch (e: Exception) {
          Log.w(NativeCalls.TAG, "Telecom $what: $e")
        }
      }
    }

    override fun answer(video: Boolean) = request("answer") {
      answer(if (video) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL)
    }

    override fun setActive() = request("setActive") { setActive() }

    override fun disconnect(cause: EndCause) = request("disconnect") { disconnect(DisconnectCause(disconnectCode(cause))) }

    override fun requestEndpoint(endpoint: Endpoint) {
      val to = endpoints[endpoint.id] ?: return
      request("an endpoint change") { requestEndpointChange(to) }
    }
  }

  companion object {
    fun endpoint(e: CallEndpointCompat) = Endpoint(e.type, e.name.toString(), e.identifier.toString())

    /** The four causes a self-managed call may give (CallControlScope.disconnect). */
    fun disconnectCode(cause: EndCause): Int = when (cause) {
      EndCause.LOCAL -> DisconnectCause.LOCAL
      EndCause.REMOTE -> DisconnectCause.REMOTE
      EndCause.REJECTED -> DisconnectCause.REJECTED
      EndCause.MISSED -> DisconnectCause.MISSED
    }
  }
}
