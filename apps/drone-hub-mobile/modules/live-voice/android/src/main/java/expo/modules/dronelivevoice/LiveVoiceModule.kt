package expo.modules.dronelivevoice

import android.Manifest
import android.os.Build
import expo.modules.interfaces.permissions.Permissions
import android.content.Intent
import android.media.AudioManager
import android.media.AudioDeviceInfo
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

// All access is on the main queue. Session IDs prevent late cleanup from stopping a new call.
internal object LiveVoiceSession {
  var id: String? = null
  var context: WeakReference<ReactContext>? = null
  var started: Promise? = null
  val stopped = mutableListOf<Promise>()
  var stopAudio: (() -> Unit)? = null
  var closeRoute: (() -> Unit)? = null
  var emitStopped: ((String) -> Unit)? = null
  var mediaControls: LiveMediaControls? = null
  var refreshNotification: (() -> Unit)? = null

  fun finish(sessionId: String? = id) {
    if (id != sessionId) return
    val oldId = id ?: return
    id = null
    stopAudio?.invoke()
    stopAudio = null
    closeRoute?.invoke(); closeRoute = null
    mediaControls?.close(); mediaControls = null; refreshNotification = null
    started?.reject("LIVE_STOPPED", "Live voice was stopped before startup completed", null)
    started = null
    emitStopped?.invoke(oldId)
    emitStopped = null
    context = null
    stopped.forEach { it.resolve() }
    stopped.clear()
  }
}

class LiveVoiceModule : Module() {
  private var ownedSessionId: String? = null
  private var foreground = true
  private var pcm: LivePcmAudio? = null
  private var pcmId: String? = null
  private var bluetoothRoute: LiveBluetoothRoute? = null
  override fun definition() = ModuleDefinition {
    Name("DroneLiveVoice")
    Events("stopped", "pcmAudio", "pcmError", "pcmPlayback", "mediaControl", "controlTick")
    AsyncFunction("requestHeadsetPermission") { promise: Promise ->
      val context = appContext.reactContext ?: error("React context is unavailable")
      if (Build.VERSION.SDK_INT < 31 || LiveBluetoothRoute.candidate(context) == null || LiveBluetoothRoute.permitted(context)) {
        promise.resolve()
      } else {
        Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.BLUETOOTH_CONNECT)
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("requestShortcutHeadsetPermission") { promise: Promise ->
      val context = appContext.reactContext ?: error("React context is unavailable")
      if (Build.VERSION.SDK_INT < 31 || LiveBluetoothRoute.permitted(context)) promise.resolve()
      else Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.BLUETOOTH_CONNECT)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("preparePcmRoute") { id: String, promise: Promise ->
      check(LiveVoiceSession.id != null) { "Start the Live foreground service first" }
      check(bluetoothRoute == null) { "Previous headset audio is still releasing" }
      val context = appContext.reactContext ?: error("React context is unavailable")
      val output = LiveBluetoothRoute.candidate(context)
      LiveVoiceSession.mediaControls?.rememberBluetoothHeadset(output)
      if (output == null || !LiveBluetoothRoute.permitted(context)) promise.resolve(false)
      else {
        val route = LiveBluetoothRoute(context, id, output) { LiveVoiceSession.mediaControls?.pauseForHeadsetDisconnect() }
        bluetoothRoute = route
        LiveVoiceSession.closeRoute = { route.close(); if (bluetoothRoute === route) bluetoothRoute = null }
        route.start(promise)
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelPcmRoute") { id: String ->
      bluetoothRoute?.takeIf { it.id == id }?.cancelStartup()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("releasePcmRoute") { id: String, promise: Promise ->
      val route = bluetoothRoute?.takeIf { it.id == id }
      if (route == null) promise.resolve()
      else {
        bluetoothRoute = null; LiveVoiceSession.closeRoute = null
        val controls = LiveVoiceSession.mediaControls
        route.close(onClosed = {
          if (controls != null && LiveVoiceSession.mediaControls === controls) controls.playReleasedStoppedCue(promise)
          else promise.resolve()
        })
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armControls") { id: String ->
      check(LiveVoiceSession.id != null) { "Start the Live foreground service first" }
      val context = appContext.reactContext ?: error("React context is unavailable")
      check(LiveVoiceSession.mediaControls == null) { "Live headset controls are already active" }
      LiveVoiceSession.mediaControls = LiveMediaControls(context, id, { action ->
        sendEvent("mediaControl", mapOf("id" to id, "action" to action))
      }, onTick = { sendEvent("controlTick", mapOf("id" to id)) }, onVoice = OmiMicrophone::signalVoice)
      LiveVoiceSession.refreshNotification?.invoke()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armStandbyControls") { id: String ->
      check(LiveVoiceSession.id != null) { "Start the Live foreground service first" }
      val context = appContext.reactContext ?: error("React context is unavailable")
      check(LiveVoiceSession.mediaControls == null) { "Live headset controls are already active" }
      // Register paused without claiming audio focus, opening SCO, or starting capture.
      // The Omi's button presses arrive only while connected; reconnect it with the shortcut.
      OmiMicrophone.restore(context)
      LiveVoiceSession.mediaControls = LiveMediaControls(context, id, { action ->
        sendEvent("mediaControl", mapOf("id" to id, "action" to action))
      }, initialState = "normal-idle", onTick = { sendEvent("controlTick", mapOf("id" to id)) }, onVoice = OmiMicrophone::signalVoice)
      LiveVoiceSession.refreshNotification?.invoke()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("updateControls") { id: String, state: String ->
      LiveVoiceSession.mediaControls?.takeIf { it.id == id }?.update(state)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("disarmControls") { id: String ->
      if (LiveVoiceSession.mediaControls?.id == id) {
        LiveVoiceSession.mediaControls?.close(); LiveVoiceSession.mediaControls = null
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("playCue") { id: String, kind: String, promise: Promise ->
      val controls = LiveVoiceSession.mediaControls?.takeIf { it.id == id }
      if (controls == null) promise.resolve()
      else if (kind == "recording") {
        val audio = pcm
        if (audio == null || !controls.isPlaying()) promise.resolve()
        else audio.playRecordingCue { promise.resolve() }
      } else controls.playStoppedCue(promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("startPcm") { id: String ->
      check(LiveVoiceSession.id != null) { "Start the Live foreground service first" }
      check(pcm == null) { "Live audio is already running" }
      val context = appContext.reactContext ?: error("React context is unavailable")
      OmiMicrophone.restore(context)
      val manager = context.getSystemService(AudioManager::class.java)
      val awaitHeadset = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
        it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
          it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET || it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
          it.type == AudioDeviceInfo.TYPE_USB_HEADSET || it.type == AudioDeviceInfo.TYPE_HEARING_AID
      }
      val audio = LivePcmAudio(
        { audio -> sendEvent("pcmAudio", mapOf("id" to id, "audio" to audio)) },
        { error -> sendEvent("pcmError", mapOf("id" to id, "error" to error)) },
        { LiveVoiceSession.mediaControls?.pauseForHeadsetDisconnect() }, awaitHeadset,
        { LiveVoiceSession.mediaControls?.hasVoiceModeSettled() == true },
        onPlayback = { sampleId, stage, queueMs, durationMs -> sendEvent("pcmPlayback",
          mapOf("id" to id, "sampleId" to sampleId, "stage" to stage, "queueMs" to queueMs, "durationMs" to durationMs)) },
        // The Omi replaces the phone microphone while it is chosen and connected.
        wearable = if (!OmiMicrophone.isVoiceInput()) null else { deliver ->
          OmiMicrophone.addConsumer { deliver(OmiResampler.resample(it, OmiProtocol.RATE, 24000)) }
        })
      pcm = audio
      pcmId = id
      LiveVoiceSession.stopAudio = {
        val controls = LiveVoiceSession.mediaControls
        if (controls != null) controls.stopAudio(audio) else audio.stop()
        pcm = null; pcmId = null; LiveVoiceSession.stopAudio = null
      }
      try { audio.start(recordingCue = LiveVoiceSession.mediaControls?.isPlaying() == true) } catch (error: Exception) {
        pcm = null; pcmId = null; LiveVoiceSession.stopAudio = null
        throw error
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopPcm") { id: String ->
      if (pcmId == id) {
        LiveVoiceSession.stopAudio?.invoke()
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("mutePcm") { id: String, muted: Boolean ->
      if (pcmId == id) pcm?.mute(muted)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("playPcm") { id: String, audio: String ->
      if (pcmId == id) pcm?.play(audio)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("playPcmMeasured") { id: String, audio: String, sampleId: Int ->
      if (pcmId == id) pcm?.play(audio, sampleId)
    }.runOnQueue(Queues.MAIN)
    OnActivityEntersForeground { foreground = true }
    OnActivityEntersBackground { foreground = false }
    AsyncFunction("start") { sessionId: String, promise: Promise ->
      val context = appContext.reactContext as? ReactContext ?: error("React context is unavailable")
      // React Native Modal owns a separate window; lost window focus is not backgrounding.
      require(foreground && appContext.currentActivity != null) {
        "Open Drone Hub before starting Live voice"
      }
      check(LiveVoiceSession.id == null) { "Live voice is already running" }
      LiveVoiceSession.id = sessionId
      ownedSessionId = sessionId
      LiveVoiceSession.context = WeakReference(context)
      LiveVoiceSession.started = promise
      val module = WeakReference(this@LiveVoiceModule)
      LiveVoiceSession.emitStopped = { id -> module.get()?.sendEvent("stopped", mapOf("sessionId" to id)) }
      try {
        ContextCompat.startForegroundService(context, Intent(context, LiveVoiceService::class.java))
        Handler(Looper.getMainLooper()).postDelayed({
          if (LiveVoiceSession.id == sessionId && LiveVoiceSession.started != null) {
            LiveVoiceSession.started?.reject("LIVE_SERVICE_TIMEOUT", "Live voice background service did not start", null)
            LiveVoiceSession.started = null
            if (!context.stopService(Intent(context, LiveVoiceService::class.java))) LiveVoiceSession.finish(sessionId)
          }
        }, 10_000)
      } catch (error: Exception) {
        promise.reject("LIVE_SERVICE_START", error.message, error)
        LiveVoiceSession.started = null
        LiveVoiceSession.finish()
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stop") { sessionId: String, promise: Promise ->
      if (LiveVoiceSession.id != sessionId) {
        promise.resolve()
      } else {
        LiveVoiceSession.stopped.add(promise)
        val context = appContext.reactContext
        if (context == null || !context.stopService(Intent(context, LiveVoiceService::class.java))) {
          LiveVoiceSession.finish()
        }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("isActive") { sessionId: String -> LiveVoiceSession.id == sessionId }
      .runOnQueue(Queues.MAIN)
    OnDestroy {
      Handler(Looper.getMainLooper()).post {
        pcm?.stop(); pcm = null; pcmId = null
        bluetoothRoute?.close(); bluetoothRoute = null
        if (LiveVoiceSession.id == ownedSessionId) {
          LiveVoiceSession.context?.get()?.let { context ->
            context.stopService(Intent(context, LiveVoiceService::class.java))
          }
        }
      }
    }
  }
}
