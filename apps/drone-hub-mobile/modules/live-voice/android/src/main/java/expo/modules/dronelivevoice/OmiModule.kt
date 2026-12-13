package expo.modules.dronelivevoice

import android.Manifest
import android.os.Build
import android.util.Base64
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS access to [OmiMicrophone]: pairing, status, and a 16 kHz PCM stream for dictation. */
class OmiModule : Module() {
  private var removeStatus: (() -> Unit)? = null
  private val streams = mutableMapOf<String, () -> Unit>()

  private fun statusMap(status: OmiMicrophone.Status = OmiMicrophone.status()) = mapOf(
    "address" to status.address, "name" to status.name, "useForVoice" to status.useForVoice,
    "state" to status.state, "model" to status.model, "firmware" to status.firmware,
    "battery" to status.battery, "batteryAt" to status.batteryAt?.toDouble(), "charging" to status.charging, "hearing" to status.hearing,
    "peak" to status.peak, "lastButton" to status.lastButton, "lastButtonAt" to status.lastButtonAt?.toDouble(),
    "error" to status.error,
  )

  override fun definition() = ModuleDefinition {
    Name("DroneOmi")
    Events("omiStatus", "omiAudio")

    OnCreate {
      appContext.reactContext?.let { OmiMicrophone.restore(it) }
    }

    // Only while a screen shows the status: the meter sends four updates a second.
    OnStartObserving("omiStatus") {
      removeStatus?.invoke()
      removeStatus = OmiMicrophone.addStatusListener { sendEvent("omiStatus", statusMap(it)) }
    }
    OnStopObserving("omiStatus") { removeStatus?.invoke(); removeStatus = null }

    OnDestroy {
      removeStatus?.invoke(); removeStatus = null
      streams.values.forEach { it() }; streams.clear()
    }

    Function("status") { statusMap() }

    AsyncFunction("requestPermissions") { promise: Promise ->
      val permissions = if (Build.VERSION.SDK_INT >= 31) {
        arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN)
      } else arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
      Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, *permissions)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("scan") { timeoutMs: Int, promise: Promise ->
      val context = appContext.reactContext ?: error("React context is unavailable")
      if (!OmiMicrophone.scanPermitted(context) || !OmiMicrophone.permitted(context)) {
        promise.reject("OMI_PERMISSION", "Allow Nearby devices for Drone Hub to find the Omi.", null)
        return@AsyncFunction
      }
      val found = mutableListOf<Map<String, String>>()
      OmiMicrophone.scan(context, timeoutMs.toLong().coerceIn(1_000, 30_000), { address, name ->
        synchronized(found) { found.add(mapOf("address" to address, "name" to name)) }
      }) { error ->
        if (error != null) promise.reject("OMI_SCAN", error, null)
        else promise.resolve(synchronized(found) { found.toList() })
      }
    }

    AsyncFunction("choose") { address: String, name: String? ->
      val context = appContext.reactContext ?: error("React context is unavailable")
      OmiMicrophone.choose(context, address, name)
    }

    AsyncFunction("forget") { OmiMicrophone.forget() }

    AsyncFunction("setUseForVoice") { value: Boolean -> OmiMicrophone.setUseForVoice(value) }

    /** 100 ms chunks of 16 kHz mono PCM16LE, base64, silence included, until stopStream. */
    AsyncFunction("startStream") { id: String ->
      check(OmiMicrophone.isVoiceInput()) { "The Omi is not connected." }
      streams.remove(id)?.invoke()
      val chunk = ByteArray(OmiProtocol.RATE / 10 * 2)
      var used = 0
      streams[id] = OmiMicrophone.addConsumer { frame ->
        for (sample in frame) {
          chunk[used++] = sample.toByte()
          chunk[used++] = (sample.toInt() shr 8).toByte()
          if (used == chunk.size) {
            sendEvent("omiAudio", mapOf("id" to id, "audio" to Base64.encodeToString(chunk, Base64.NO_WRAP)))
            used = 0
          }
        }
      }
    }

    AsyncFunction("stopStream") { id: String -> streams.remove(id)?.invoke() }
  }
}
