package expo.modules.dronelivevoice

private fun packet(counter: Int, index: Int, vararg payload: Int) =
  byteArrayOf(counter.toByte(), (counter shr 8).toByte(), index.toByte(), *payload.map { it.toByte() }.toByteArray())

fun main() {
  // Index 0 starts a frame; a frame is complete when the next one starts or nothing follows.
  val frames = mutableListOf<List<Int>>()
  val assembler = OmiFrameAssembler { frames.add(it.map { byte -> byte.toInt() }) }
  assembler.push(packet(1, 0, 1, 2), nowMs = 0)
  assembler.push(packet(2, 1, 3), nowMs = 5)
  check(frames.isEmpty())
  assembler.push(packet(3, 0, 4), nowMs = 20)
  check(frames == listOf(listOf(1, 2, 3)))
  assembler.flushIfIdle(nowMs = 40)
  check(frames.size == 1) // Still within the idle window.
  assembler.flushIfIdle(nowMs = 61)
  check(frames == listOf(listOf(1, 2, 3), listOf(4)))
  assembler.push(byteArrayOf(9, 0, 0), nowMs = 70) // Header only: ignored.
  assembler.flushIfIdle(nowMs = 200)
  check(frames.size == 2)

  // Button codes from the firmware: [code, 0] as little-endian int32s.
  check(OmiProtocol.buttonEvent(byteArrayOf(1, 0, 0, 0, 0, 0, 0, 0)) == "tap")
  check(OmiProtocol.buttonEvent(byteArrayOf(2, 0, 0, 0)) == "double-tap")
  check(OmiProtocol.buttonEvent(byteArrayOf(5, 0, 0, 0)) == "release")
  check(OmiProtocol.buttonEvent(byteArrayOf(0, 0, 0, 0)) == null)
  check(OmiProtocol.buttonEvent(byteArrayOf(1)) == null)

  check(OmiProtocol.isSupportedCodec(21) && OmiProtocol.isOpus(20) && !OmiProtocol.isSupportedCodec(7))
  check(OmiProtocol.codecRate(1) == 8000 && OmiProtocol.codecRate(21) == 16000)

  // G.711 mu-law: 0xff is silence, 0x00 and 0x80 are the loudest negative and positive values.
  check(OmiProtocol.muLawToPcm(byteArrayOf(0xff.toByte())).single().toInt() == 0)
  check(OmiProtocol.muLawToPcm(byteArrayOf(0x00)).single() < -32000)
  check(OmiProtocol.muLawToPcm(byteArrayOf(0x80.toByte())).single() > 32000)
  check(OmiProtocol.littleEndianPcm(byteArrayOf(0x34, 0x12, 0xff.toByte(), 0xff.toByte())).toList() == listOf<Short>(0x1234, -1))

  // 16 kHz → 24 kHz keeps the 20 ms frame length and the signal's shape.
  val ramp = ShortArray(320) { (it * 100).toShort() }
  val up = OmiResampler.resample(ramp, 16000, 24000)
  check(up.size == 480)
  check(up.first().toInt() == 0 && up[3].toInt() == 200 && up[477].toInt() == 31800)
  check(OmiResampler.resample(ramp, 16000, 16000) === ramp)
  check(OmiResampler.resample(ShortArray(960) { 7 }, 48000, 16000).let { it.size == 320 && it.all { sample -> sample.toInt() == 7 } })

  // The paced buffer returns audio first, then silence, and drops the oldest audio past its cap.
  val paced = OmiPacedBuffer(maxQueuedSamples = 4)
  paced.push(shortArrayOf(1, 2, 3))
  check(paced.pull(5).toList() == listOf<Short>(1, 2, 3, 0, 0))
  paced.push(shortArrayOf(1, 2, 3, 4, 5, 6))
  check(paced.pull(4).toList() == listOf<Short>(3, 4, 5, 6))
  check(paced.pull(2).toList() == listOf<Short>(0, 0))
  paced.push(shortArrayOf(9))
  paced.clear()
  check(paced.pull(1).toList() == listOf<Short>(0))

  // Every physical press counts once, however the firmware reports it.
  val presses = OmiPressDetector()
  check(presses.press("tap", 0) == "tap" && presses.press("release", 180) == null) // Quick tap.
  check(presses.press("release", 600) == "press") // Firm press: release only.
  check(presses.press("double-tap", 3000) == "double-tap" && presses.press("release", 3200) == null)
  check(presses.press("tap", 5000) == "tap") // Its release goes missing...
  check(presses.press("release", 9000) == "press") // ...and must not swallow a later firm press.
  check(presses.press("press", 9500) == null)
  check(isOmiName("Omi") && isOmiName("omi DevKit 2") && !isOmiName("Omid's phone") && !isOmiName(""))

  println("Omi protocol tests passed")
}
