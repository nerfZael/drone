package expo.modules.dronelivevoice

import java.util.UUID

/**
 * The Omi wearable's GATT protocol, without Android dependencies so the JVM tests can
 * cover it. Omi sends audio over a vendor service instead of a Bluetooth audio profile.
 */
internal object OmiProtocol {
  val AUDIO_SERVICE: UUID = UUID.fromString("19b10000-e8f2-537e-4f6c-d104768a1214")
  val AUDIO_DATA: UUID = UUID.fromString("19b10001-e8f2-537e-4f6c-d104768a1214")
  val AUDIO_CODEC: UUID = UUID.fromString("19b10002-e8f2-537e-4f6c-d104768a1214")
  val SETTINGS_SERVICE: UUID = UUID.fromString("19b10010-e8f2-537e-4f6c-d104768a1214")
  val CHARGING: UUID = UUID.fromString("19b10013-e8f2-537e-4f6c-d104768a1214")
  val BUTTON_SERVICE: UUID = UUID.fromString("23ba7924-0000-1000-7450-346eac492e92")
  val BUTTON: UUID = UUID.fromString("23ba7925-0000-1000-7450-346eac492e92")
  val BATTERY_SERVICE: UUID = UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb")
  val BATTERY: UUID = UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb")
  val DEVICE_INFO_SERVICE: UUID = UUID.fromString("0000180a-0000-1000-8000-00805f9b34fb")
  val MODEL: UUID = UUID.fromString("00002a24-0000-1000-8000-00805f9b34fb")
  val FIRMWARE: UUID = UUID.fromString("00002a26-0000-1000-8000-00805f9b34fb")
  val CLIENT_CONFIG: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
  val HAPTIC_SERVICE: UUID = UUID.fromString("cab1ab95-2ea5-4f4d-bb56-874b72cfc984")
  /** Writing 1, 2 or 3 buzzes the Omi for 100, 300 or 500 ms. */
  val HAPTIC: UUID = UUID.fromString("cab1ab96-2ea5-4f4d-bb56-874b72cfc984")
  const val BUZZ_SHORT: Byte = 1
  const val BUZZ_LONG: Byte = 2

  /** The firmware sends no audio until the link's ATT MTU is at least 100 bytes. */
  const val REQUESTED_MTU = 517
  const val RATE = 16000

  fun buttonEvent(value: ByteArray): String? {
    if (value.size < 4) return null
    val code = (value[0].toInt() and 0xff) or ((value[1].toInt() and 0xff) shl 8) or
      ((value[2].toInt() and 0xff) shl 16) or ((value[3].toInt() and 0xff) shl 24)
    return when (code) {
      1 -> "tap"; 2 -> "double-tap"; 3 -> "long-press"; 4 -> "press"; 5 -> "release"
      else -> null
    }
  }

  fun isOpus(codec: Int) = codec == 20 || codec == 21
  fun isSupportedCodec(codec: Int) = isOpus(codec) || codec in setOf(0, 1, 10, 11)
  fun codecRate(codec: Int) = if (codec == 1 || codec == 11) 8000 else RATE

  fun muLawToPcm(frame: ByteArray): ShortArray = ShortArray(frame.size) { index ->
    val byte = frame[index].toInt().inv() and 0xff
    var magnitude = ((byte and 0x0f) shl 3) + 0x84
    magnitude = magnitude shl ((byte and 0x70) shr 4)
    (if (byte and 0x80 == 0) magnitude - 0x84 else 0x84 - magnitude).coerceIn(-32768, 32767).toShort()
  }

  fun littleEndianPcm(frame: ByteArray): ShortArray = ShortArray(frame.size / 2) { index ->
    ((frame[index * 2].toInt() and 0xff) or (frame[index * 2 + 1].toInt() shl 8)).toShort()
  }
}

/** "Omi" and "Omi DevKit 2", but not "Omid's phone". */
internal fun isOmiName(name: String) = name.substringBefore(' ').equals("Omi", ignoreCase = true)

/**
 * One press per physical press. The firmware reports "tap" only under 300 ms and follows it
 * with "release"; a longer press sends only "release", and a tap's release can go missing.
 */
internal class OmiPressDetector {
  private var tappedAt: Long? = null

  /** The kind of press this event completes, or null. */
  fun press(event: String, nowMs: Long): String? = when (event) {
    "tap", "double-tap" -> { tappedAt = nowMs; event }
    "release" -> {
      val belongsToTap = tappedAt?.let { nowMs - it < 1000 } == true
      tappedAt = null
      if (belongsToTap) null else "press"
    }
    else -> null
  }
}

/**
 * Rebuilds codec frames from notifications. Each packet starts with a 2-byte counter and
 * a piece index; index 0 starts a new frame, higher indexes continue the current one.
 */
internal class OmiFrameAssembler(private val onFrame: (ByteArray) -> Unit) {
  private var pending = java.io.ByteArrayOutputStream()
  private var pendingAt = 0L

  fun push(packet: ByteArray, nowMs: Long) {
    if (packet.size <= 3) return
    if (packet[2].toInt() == 0) flush()
    pending.write(packet, 3, packet.size - 3)
    pendingAt = nowMs
  }

  /** A frame split over packets is complete once nothing has followed it for a moment. */
  fun flushIfIdle(nowMs: Long, idleMs: Long = 40) {
    if (pending.size() > 0 && nowMs - pendingAt > idleMs) flush()
  }

  fun flush() {
    if (pending.size() == 0) return
    val frame = pending.toByteArray()
    pending = java.io.ByteArrayOutputStream()
    onFrame(frame)
  }

  fun reset() { pending = java.io.ByteArrayOutputStream() }
}

/** Linear resampling between the device's rate and what a consumer needs. */
internal object OmiResampler {
  fun resample(input: ShortArray, from: Int, to: Int): ShortArray {
    if (from == to || input.isEmpty()) return input
    val size = (input.size.toLong() * to / from).toInt()
    return ShortArray(size) { index ->
      val position = index.toDouble() * from / to
      val left = position.toInt().coerceAtMost(input.size - 1)
      val right = (left + 1).coerceAtMost(input.size - 1)
      val fraction = position - left
      (input[left] * (1 - fraction) + input[right] * fraction).toInt().toShort()
    }
  }
}

/**
 * Turns bursty decoded audio into a steady real-time stream: the Omi sends nothing during
 * silence, while speech consumers (end-of-thought detection, Live voice) need the clock to
 * keep running. Holds at most [maxQueuedSamples]; older audio is dropped to bound latency.
 */
internal class OmiPacedBuffer(private val maxQueuedSamples: Int = OmiProtocol.RATE / 2) {
  private val queue = ShortArray(maxQueuedSamples)
  private var start = 0
  private var size = 0

  @Synchronized fun push(samples: ShortArray) {
    for (sample in samples) {
      if (size == maxQueuedSamples) { start = (start + 1) % maxQueuedSamples; size -= 1 }
      queue[(start + size) % maxQueuedSamples] = sample
      size += 1
    }
  }

  /** Exactly [count] samples: queued audio first, then silence. */
  @Synchronized fun pull(count: Int): ShortArray {
    val out = ShortArray(count)
    val available = minOf(count, size)
    for (index in 0 until available) out[index] = queue[(start + index) % maxQueuedSamples]
    start = (start + available) % maxQueuedSamples
    size -= available
    return out
  }

  @Synchronized fun clear() { start = 0; size = 0 }
}
