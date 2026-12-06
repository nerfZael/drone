package expo.modules.dronelivevoice

import android.media.MediaCodec
import android.media.MediaFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Decodes the Omi's raw Opus frames (16 kHz mono) with the platform decoder. Android's
 * decoder may output at 48 kHz, so its output is resampled to 16 kHz.
 */
internal class OmiOpusDecoder {
  private val codec: MediaCodec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
  private val info = MediaCodec.BufferInfo()
  private var outputRate = OmiProtocol.RATE
  private var outputChannels = 1
  private var timeUs = 0L

  init {
    val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, OmiProtocol.RATE, 1)
    // OpusHead: version 1, mono, no pre-skip, 16 kHz input, no gain, mapping family 0.
    val head = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
      .put("OpusHead".toByteArray()).put(1).put(1).putShort(0).putInt(OmiProtocol.RATE).putShort(0).put(0)
    head.flip()
    format.setByteBuffer("csd-0", head)
    format.setByteBuffer("csd-1", nanos(0))
    format.setByteBuffer("csd-2", nanos(80_000_000))
    try { codec.configure(format, null, null, 0); codec.start() }
    catch (error: Exception) { codec.release(); throw error }
  }

  private fun nanos(value: Long): ByteBuffer =
    ByteBuffer.allocate(8).order(ByteOrder.nativeOrder()).putLong(value).also { it.flip() }

  fun decode(frame: ByteArray): ShortArray {
    val input = codec.dequeueInputBuffer(10_000)
    if (input < 0) return ShortArray(0)
    codec.getInputBuffer(input)!!.apply { clear(); put(frame) }
    codec.queueInputBuffer(input, 0, frame.size, timeUs, 0)
    timeUs += 20_000
    val decoded = ArrayList<Short>()
    while (true) {
      val output = codec.dequeueOutputBuffer(info, 5_000)
      if (output == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        val format = codec.outputFormat
        outputRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        outputChannels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        continue
      }
      if (output < 0) break
      val buffer = codec.getOutputBuffer(output)!!.order(ByteOrder.LITTLE_ENDIAN)
      buffer.position(info.offset)
      buffer.limit(info.offset + info.size)
      val shorts = buffer.asShortBuffer()
      var index = 0
      while (index < shorts.remaining()) {
        // Average the channels if the platform decoder upmixed.
        var sum = 0
        for (channel in 0 until outputChannels) sum += shorts.get(index + channel)
        decoded.add((sum / outputChannels).toShort())
        index += outputChannels
      }
      codec.releaseOutputBuffer(output, false)
    }
    return OmiResampler.resample(decoded.toShortArray(), outputRate, OmiProtocol.RATE)
  }

  fun release() {
    try { codec.stop() } catch (_: Exception) {}
    codec.release()
  }
}
