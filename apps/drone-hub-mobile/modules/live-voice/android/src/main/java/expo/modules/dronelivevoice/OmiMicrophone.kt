package expo.modules.dronelivevoice

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.ParcelUuid
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import java.io.File
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.math.abs

/**
 * One connection to the user's Omi wearable for the whole app. It decodes the Omi's audio
 * and hands a steady 16 kHz stream to whoever is listening: Live voice (natively) and the
 * JS dictation and recording paths (through [OmiModule]). All connection state runs on one
 * background thread, because GATT allows only one operation at a time. Each press of the
 * Omi's button starts or stops Companion voice, like the Companion notification's button.
 */
@SuppressLint("MissingPermission") // Every entry point checks [permitted] first.
internal object OmiMicrophone {
  private const val TAG = "DroneOmi"
  private const val PREFS = "drone_omi"
  private const val FRAME_SAMPLES = OmiProtocol.RATE / 50 // 20 ms
  private const val RECONNECT_MS = 5_000L
  private const val LINK_RETRY_MS = 500L

  data class Status(
    val address: String?, val name: String?, val useForVoice: Boolean, val state: String,
    val model: String?, val firmware: String?, val battery: Int?, val charging: Boolean?,
    val hearing: Boolean, val peak: Double, val lastButton: String?, val lastButtonAt: Long?, val error: String?,
    /** When [battery] was last reported; it stays known while the Omi is away. */
    val batteryAt: Long?,
  )

  private val thread = HandlerThread("DroneOmi", Process.THREAD_PRIORITY_AUDIO).apply { start() }
  private val handler = Handler(thread.looper)
  private var context: Context? = null
  private var gatt: BluetoothGatt? = null
  private val operations = ArrayDeque<(BluetoothGatt) -> Boolean>()
  private var operationRunning = false
  private var decoder: OmiOpusDecoder? = null
  private var codec = -1
  private val assembler = OmiFrameAssembler { frame -> decode(frame) }
  private val buffer = OmiPacedBuffer()

  @Volatile private var state = "off"
  @Volatile private var address: String? = null
  @Volatile private var name: String? = null
  @Volatile private var useForVoice = false
  @Volatile private var model: String? = null
  @Volatile private var firmware: String? = null
  @Volatile private var battery: Int? = null
  @Volatile private var charging: Boolean? = null
  @Volatile private var batteryAt: Long? = null
  @Volatile private var lastAudioAt = 0L
  @Volatile private var peak = 0.0
  @Volatile private var lastButton: String? = null
  @Volatile private var lastButtonAt: Long? = null
  @Volatile private var error: String? = null
  private val presses = OmiPressDetector()
  private val main = Handler(Looper.getMainLooper())

  private val statusListeners = CopyOnWriteArraySet<(Status) -> Unit>()
  private val consumers = CopyOnWriteArraySet<(ShortArray) -> Unit>()
  private var pacer: Thread? = null

  // --- Setup and settings ---

  /** Loads the saved Omi and reconnects to it; safe to call repeatedly. */
  fun restore(appContext: Context) {
    handler.post {
      if (context != null) return@post
      context = appContext.applicationContext
      val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      address = prefs.getString("address", null)
      name = prefs.getString("name", null)
      useForVoice = prefs.getBoolean("useForVoice", false)
      battery = prefs.getInt("battery", -1).takeIf { it >= 0 }
      batteryAt = prefs.getLong("batteryAt", 0L).takeIf { it > 0 }
      ContextCompat.registerReceiver(appContext.applicationContext, adapterReceiver,
        IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED), null, handler, ContextCompat.RECEIVER_NOT_EXPORTED)
      if (address != null) connect()
      publish()
    }
  }

  fun permitted(context: Context): Boolean =
    Build.VERSION.SDK_INT < 31 ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

  fun scanPermitted(context: Context): Boolean =
    if (Build.VERSION.SDK_INT >= 31) {
      ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
    } else {
      ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }

  fun choose(appContext: Context, deviceAddress: String, deviceName: String?) {
    restore(appContext)
    handler.post {
      disconnect()
      address = deviceAddress
      name = deviceName
      model = null; firmware = null; battery = null; charging = null; batteryAt = null
      save()
      connect(direct = true)
    }
  }

  fun forget() {
    handler.post {
      disconnect()
      address = null; name = null; model = null; firmware = null; battery = null; charging = null; batteryAt = null
      state = "off"; error = null
      save()
      publish()
    }
  }

  fun setUseForVoice(value: Boolean) {
    handler.post { useForVoice = value; save(); publish() }
  }

  private fun save() {
    context?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()
      ?.putString("address", address)?.putString("name", name)?.putBoolean("useForVoice", useForVoice)
      ?.putInt("battery", battery ?: -1)?.putLong("batteryAt", batteryAt ?: 0L)?.apply()
  }

  /**
   * One JSON line per battery or charging change, connection change and press, in the app's
   * external files folder (Android/data/<package>/files/omi-log.jsonl), readable over USB.
   */
  private fun log(kind: String, vararg fields: Pair<String, Any?>) {
    val folder = context?.getExternalFilesDir(null) ?: return
    try {
      val file = File(folder, "omi-log.jsonl")
      if (file.length() > 2_000_000) file.renameTo(File(folder, "omi-log.1.jsonl"))
      val extra = fields.joinToString("") { (key, value) ->
        ",\"$key\":" + if (value is String) "\"$value\"" else value.toString()
      }
      file.appendText("{\"at\":${System.currentTimeMillis()},\"kind\":\"$kind\"$extra}\n")
    } catch (_: Exception) {}
  }

  private fun onBattery(value: Int?) {
    if (value == null) return
    val changed = value != battery
    battery = value; batteryAt = System.currentTimeMillis()
    if (changed) { save(); log("battery", "percent" to value, "charging" to charging) }
  }

  private fun onCharging(value: Boolean?) {
    if (value == null || value == charging) { charging = value ?: charging; return }
    charging = value
    log("charging", "charging" to value, "percent" to battery)
  }

  /** Live voice and dictation use the Omi only while it is chosen for voice and connected. */
  fun isVoiceInput(): Boolean = useForVoice && state == "connected"

  fun status() = Status(address, name, useForVoice, state, model, firmware, battery, charging,
    SystemClock.elapsedRealtime() - lastAudioAt < 1000, peak, lastButton, lastButtonAt, error, batteryAt)

  private val secondPulse = Runnable { buzz(OmiProtocol.BUZZ_SHORT) }

  /** Two short pulses when Companion voice turns on, one longer pulse when it turns off. */
  fun signalVoice(on: Boolean) {
    handler.post {
      handler.removeCallbacks(secondPulse)
      if (state != "connected") return@post
      if (on) {
        buzz(OmiProtocol.BUZZ_SHORT)
        handler.postDelayed(secondPulse, 250)
      } else buzz(OmiProtocol.BUZZ_LONG)
    }
  }

  @Suppress("DEPRECATION")
  private fun buzz(value: Byte) = enqueue { current ->
    val target = characteristic(OmiProtocol.HAPTIC_SERVICE, OmiProtocol.HAPTIC) ?: return@enqueue false
    if (Build.VERSION.SDK_INT >= 33) {
      current.writeCharacteristic(target, byteArrayOf(value), BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) ==
        BluetoothGatt.GATT_SUCCESS
    } else {
      target.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
      target.value = byteArrayOf(value)
      current.writeCharacteristic(target)
    }
  }

  fun addStatusListener(listener: (Status) -> Unit): () -> Unit {
    statusListeners.add(listener)
    handler.post { scheduleLevels() }
    return { statusListeners.remove(listener) }
  }

  /** While anyone watches the status, the sound meter updates four times a second. */
  private val levelTick = object : Runnable {
    override fun run() {
      if (state != "connected" || statusListeners.isEmpty()) return
      publish()
      peak = 0.0
      handler.postDelayed(this, 250)
    }
  }

  private fun scheduleLevels() {
    handler.removeCallbacks(levelTick)
    handler.post(levelTick)
  }

  private fun publish() {
    val current = status()
    statusListeners.forEach { it(current) }
  }

  private fun fail(message: String) {
    error = message
    Log.w(TAG, message)
    publish()
  }

  // --- Scanning ---

  /** Reports nearby Omi devices for [timeoutMs], then calls [done]. */
  fun scan(appContext: Context, timeoutMs: Long, found: (String, String) -> Unit, done: (String?) -> Unit) {
    val adapter = appContext.getSystemService(BluetoothManager::class.java)?.adapter
    val scanner = adapter?.bluetoothLeScanner
    if (adapter == null || !adapter.isEnabled || scanner == null) { done("Turn on Bluetooth to find the Omi."); return }
    val seen = mutableSetOf<String>()
    var finished = false
    val finish = { error: String? -> handler.post { if (!finished) { finished = true; done(error) } } }
    val callback = object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult) {
        val deviceName = result.scanRecord?.deviceName ?: result.device.name ?: ""
        val advertisesAudio = result.scanRecord?.serviceUuids?.contains(ParcelUuid(OmiProtocol.AUDIO_SERVICE)) == true
        if ((advertisesAudio || isOmiName(deviceName)) && seen.add(result.device.address)) {
          found(result.device.address, deviceName.ifBlank { "Omi" })
        }
      }
      override fun onScanFailed(errorCode: Int) { finish("Bluetooth scan failed ($errorCode).") }
    }
    try { scanner.startScan(callback) } catch (error: Exception) { finish(error.message ?: "Bluetooth scan failed."); return }
    handler.postDelayed({
      try { scanner.stopScan(callback) } catch (_: Exception) {}
      finish(null)
    }, timeoutMs)
  }

  // --- Connection ---

  private val reconnect = Runnable { connect() }

  // A connection still waiting for the Omi gets no callback when Bluetooth turns off.
  private val adapterReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (address == null) return
      when (intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)) {
        BluetoothAdapter.STATE_TURNING_OFF, BluetoothAdapter.STATE_OFF -> {
          disconnect()
          state = "bluetooth-off"; publish()
        }
        BluetoothAdapter.STATE_ON -> connect()
      }
    }
  }

  private fun retry(delayMs: Long) {
    handler.removeCallbacks(reconnect)
    handler.postDelayed(reconnect, delayMs)
  }

  /** The link came up but setup failed; start over instead of reporting a wrong device. */
  private fun restartLink() {
    disconnect()
    state = "disconnected"; publish()
    retry(RECONNECT_MS)
  }

  private fun connect(direct: Boolean = false) {
    val appContext = context ?: return
    val target = address ?: return
    if (gatt != null) return
    if (!permitted(appContext)) {
      // Nearby devices may be granted later, for example by Live voice's headset prompt.
      state = "needs-permission"; publish()
      retry(RECONNECT_MS)
      return
    }
    val adapter = appContext.getSystemService(BluetoothManager::class.java)?.adapter
    if (adapter == null || !adapter.isEnabled) {
      state = "bluetooth-off"; publish()
      retry(RECONNECT_MS)
      return
    }
    state = "connecting"; error = null; publish()
    // The Omi has a random static address (top bits 11). Android otherwise assumes a public
    // one unless it has seen the device since the phone started.
    val random = (target.substringBefore(':').toIntOrNull(16) ?: 0) and 0xc0 == 0xc0
    val device = if (Build.VERSION.SDK_INT >= 33 && random) {
      adapter.getRemoteLeDevice(target, BluetoothDevice.ADDRESS_TYPE_RANDOM)
    } else adapter.getRemoteDevice(target)
    // autoConnect waits for the Omi to come back in range; a device just found connects at once.
    gatt = device.connectGatt(appContext, !direct, callback, BluetoothDevice.TRANSPORT_LE)
  }

  private fun disconnect() {
    handler.removeCallbacks(reconnect)
    operations.clear(); operationRunning = false
    gatt?.let { try { it.disconnect() } catch (_: Exception) {}; it.close() }
    gatt = null
    resetAudio()
  }

  private fun resetAudio() {
    assembler.reset()
    decoder?.release(); decoder = null
    codec = -1
    buffer.clear()
    peak = 0.0
  }

  private fun enqueue(operation: (BluetoothGatt) -> Boolean) {
    operations.addLast(operation)
    next()
  }

  private fun next() {
    if (operationRunning) return
    val current = gatt ?: return
    while (operations.isNotEmpty()) {
      // An operation that could not start (missing characteristic) is skipped.
      if (operations.removeFirst()(current)) { operationRunning = true; return }
    }
  }

  private fun done() { operationRunning = false; next() }

  private fun characteristic(service: java.util.UUID, uuid: java.util.UUID): BluetoothGattCharacteristic? =
    gatt?.getService(service)?.getCharacteristic(uuid)

  private fun read(service: java.util.UUID, uuid: java.util.UUID) = enqueue { current ->
    characteristic(service, uuid)?.let { current.readCharacteristic(it) } ?: false
  }

  @Suppress("DEPRECATION")
  private fun subscribe(service: java.util.UUID, uuid: java.util.UUID) = enqueue { current ->
    val target = characteristic(service, uuid) ?: return@enqueue false
    val descriptor = target.getDescriptor(OmiProtocol.CLIENT_CONFIG) ?: return@enqueue false
    current.setCharacteristicNotification(target, true)
    if (Build.VERSION.SDK_INT >= 33) {
      current.writeDescriptor(descriptor, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothGatt.GATT_SUCCESS
    } else {
      descriptor.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
      current.writeDescriptor(descriptor)
    }
  }

  private val callback = object : BluetoothGattCallback() {
    override fun onConnectionStateChange(current: BluetoothGatt, status: Int, newState: Int) { handler.post {
      if (current !== gatt) return@post
      if (newState == BluetoothProfile.STATE_CONNECTED) {
        log("connected")
        operations.clear(); operationRunning = false
        enqueue { it.requestMtu(OmiProtocol.REQUESTED_MTU) }
        enqueue { it.discoverServices() }
      } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
        log("disconnected", "status" to status, "percent" to battery)
        save() // Keeps when the battery was last seen.
        operations.clear(); operationRunning = false
        resetAudio()
        state = "disconnected"
        publish()
        gatt?.close(); gatt = null
        retry(LINK_RETRY_MS)
      }
    } }

    override fun onMtuChanged(current: BluetoothGatt, mtu: Int, status: Int) {
      handler.post { if (current === gatt) done() }
    }

    override fun onServicesDiscovered(current: BluetoothGatt, status: Int) { handler.post {
      if (current !== gatt) return@post
      if (status != BluetoothGatt.GATT_SUCCESS) { restartLink(); return@post }
      done()
      if (current.getService(OmiProtocol.AUDIO_SERVICE) == null) {
        state = "unsupported"; fail("This device has no Omi audio service.")
        return@post
      }
      read(OmiProtocol.AUDIO_SERVICE, OmiProtocol.AUDIO_CODEC)
      read(OmiProtocol.DEVICE_INFO_SERVICE, OmiProtocol.MODEL)
      read(OmiProtocol.DEVICE_INFO_SERVICE, OmiProtocol.FIRMWARE)
      read(OmiProtocol.BATTERY_SERVICE, OmiProtocol.BATTERY)
      read(OmiProtocol.SETTINGS_SERVICE, OmiProtocol.CHARGING)
      subscribe(OmiProtocol.AUDIO_SERVICE, OmiProtocol.AUDIO_DATA)
      subscribe(OmiProtocol.BUTTON_SERVICE, OmiProtocol.BUTTON)
      subscribe(OmiProtocol.BATTERY_SERVICE, OmiProtocol.BATTERY)
      subscribe(OmiProtocol.SETTINGS_SERVICE, OmiProtocol.CHARGING)
      enqueue {
        if (codec < 0) { handler.post { if (current === gatt) restartLink() }; return@enqueue false }
        state = if (OmiProtocol.isSupportedCodec(codec)) "connected" else "unsupported"
        if (state == "unsupported") fail("Unsupported Omi audio codec $codec.") else { publish(); scheduleLevels() }
        false
      }
    } }

    @Deprecated("Android 13 adds a value parameter")
    override fun onCharacteristicRead(current: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
      @Suppress("DEPRECATION") val value = characteristic.value ?: ByteArray(0)
      onRead(current, characteristic.uuid, if (status == BluetoothGatt.GATT_SUCCESS) value.copyOf() else ByteArray(0))
    }

    override fun onCharacteristicRead(current: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray, status: Int) {
      onRead(current, characteristic.uuid, if (status == BluetoothGatt.GATT_SUCCESS) value else ByteArray(0))
    }

    override fun onDescriptorWrite(current: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
      handler.post { if (current === gatt) done() }
    }

    override fun onCharacteristicWrite(current: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
      handler.post { if (current === gatt) done() }
    }

    @Deprecated("Android 13 adds a value parameter")
    override fun onCharacteristicChanged(current: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
      @Suppress("DEPRECATION") val value = characteristic.value ?: return
      onChanged(current, characteristic.uuid, value.copyOf())
    }

    override fun onCharacteristicChanged(current: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
      onChanged(current, characteristic.uuid, value)
    }
  }

  private fun onRead(current: BluetoothGatt, uuid: java.util.UUID, value: ByteArray) = handler.post {
    if (current !== gatt) return@post
    if (value.isNotEmpty()) when (uuid) {
      OmiProtocol.AUDIO_CODEC -> codec = value.firstOrNull()?.toInt()?.and(0xff) ?: -1
      OmiProtocol.MODEL -> model = String(value).trimEnd('\u0000')
      OmiProtocol.FIRMWARE -> firmware = String(value).trimEnd('\u0000')
      OmiProtocol.BATTERY -> onBattery(value.firstOrNull()?.toInt()?.and(0xff))
      OmiProtocol.CHARGING -> onCharging(value.firstOrNull()?.let { it.toInt() != 0 })
    }
    done()
  }

  private fun onChanged(current: BluetoothGatt, uuid: java.util.UUID, value: ByteArray) = handler.post {
    if (current !== gatt) return@post
    when (uuid) {
      OmiProtocol.AUDIO_DATA -> assembler.push(value, SystemClock.elapsedRealtime())
      OmiProtocol.BUTTON -> OmiProtocol.buttonEvent(value)?.let { event ->
        val press = presses.press(event, SystemClock.elapsedRealtime()) ?: return@let
        lastButton = press; lastButtonAt = System.currentTimeMillis()
        log("press", "press" to press)
        // Armed controls keep the app running and allowed to record while the phone is locked.
        main.post { LiveVoiceSession.mediaControls?.toggle() }
        publish()
      }
      OmiProtocol.BATTERY -> { onBattery(value.firstOrNull()?.toInt()?.and(0xff)); publish() }
      OmiProtocol.CHARGING -> { onCharging(value.firstOrNull()?.let { it.toInt() != 0 }); publish() }
    }
  }

  // --- Audio ---

  private fun decode(frame: ByteArray) {
    // The Omi streams all day; spend nothing on audio no one is using.
    if (consumers.isEmpty() && statusListeners.isEmpty()) return
    val pcm = try {
      when {
        OmiProtocol.isOpus(codec) -> (decoder ?: OmiOpusDecoder().also { decoder = it }).decode(frame)
        codec == 10 || codec == 11 -> OmiProtocol.muLawToPcm(frame)
        else -> OmiProtocol.littleEndianPcm(frame)
      }
    } catch (error: Exception) {
      decoder?.release(); decoder = null // A failed codec never recovers; the next frame gets a new one.
      fail("Could not decode Omi audio: ${error.message}")
      return
    }
    val samples = OmiResampler.resample(pcm, OmiProtocol.codecRate(codec), OmiProtocol.RATE)
    if (samples.isEmpty()) return
    lastAudioAt = SystemClock.elapsedRealtime()
    peak = maxOf(peak, samples.maxOf { abs(it.toInt()) } / 32768.0)
    buffer.push(samples)
  }

  /**
   * Receives 20 ms of 16 kHz audio at a time, in real time, silence included, until the
   * returned function is called.
   */
  fun addConsumer(consumer: (ShortArray) -> Unit): () -> Unit {
    synchronized(this) {
      if (consumers.isEmpty()) buffer.clear()
      consumers.add(consumer)
      if (pacer == null) startPacer()
    }
    return { synchronized(this) { consumers.remove(consumer) } }
  }

  private fun startPacer() {
    pacer = Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
      val started = SystemClock.elapsedRealtimeNanos()
      var sent = 0L
      while (true) {
        synchronized(this) { if (consumers.isEmpty()) { pacer = null; return@Thread } }
        val now = SystemClock.elapsedRealtimeNanos()
        handler.post { assembler.flushIfIdle(SystemClock.elapsedRealtime()) }
        val due = (now - started) * OmiProtocol.RATE / 1_000_000_000L
        // After the phone slept, resume in real time instead of replaying the gap as silence.
        if (due - sent > OmiProtocol.RATE) sent = due - FRAME_SAMPLES
        while (sent + FRAME_SAMPLES <= due) {
          val frame = buffer.pull(FRAME_SAMPLES)
          consumers.forEach { it(frame) }
          sent += FRAME_SAMPLES
        }
        Thread.sleep(10)
      }
    }, "DroneOmiPacer").apply { start() }
  }
}
