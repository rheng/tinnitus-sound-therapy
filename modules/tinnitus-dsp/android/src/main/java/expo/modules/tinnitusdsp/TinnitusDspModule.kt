package expo.modules.tinnitusdsp

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Process
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

private enum class ModType { AM, PM }
private enum class Side { BOTH, LEFT, RIGHT }
private enum class SpectralProfile { FLAT, PINK }

private data class DspSettings(
  val tinnitusFreq: Double = 8000.0,
  val modType: ModType = ModType.AM,
  val modDepth: Double = 1.0,
  val side: Side = Side.BOTH,
  val volume: Double = 50.0,
  val diagnosticTone: Boolean = false,
  val smrMean: Double = 4.5,
  val smrVariability: Double = 3.0,
  val smrRateOfChange: Double = 0.125,
  val temporalModRate: Double = 1.0,
  val spectralProfile: SpectralProfile = SpectralProfile.FLAT
) {
  companion object {
    fun from(map: Map<String, Any?>): DspSettings {
      fun readDouble(key: String, fallback: Double): Double {
        val value = map[key] ?: return fallback
        return when (value) {
          is Number -> value.toDouble()
          else -> fallback
        }
      }

      fun readString(key: String, fallback: String): String {
        return (map[key] as? String) ?: fallback
      }

      val modType = if (readString("modType", "am") == "pm") ModType.PM else ModType.AM
      val side = when (readString("side", "both")) {
        "left" -> Side.LEFT
        "right" -> Side.RIGHT
        else -> Side.BOTH
      }
      val profile = if (readString("spectralProfile", "flat") == "pink") {
        SpectralProfile.PINK
      } else {
        SpectralProfile.FLAT
      }

      return DspSettings(
        tinnitusFreq = clamp(readDouble("tinnitusFreq", 8000.0), 1000.0, 14000.0),
        modType = modType,
        modDepth = clamp(readDouble("modDepth", 1.0), 0.0, 1.0),
        side = side,
        volume = clamp(readDouble("volume", 50.0), 0.0, 100.0),
        diagnosticTone = (map["diagnosticTone"] as? Boolean) ?: false,
        smrMean = clamp(readDouble("smrMean", 4.5), 1.0, 8.0),
        smrVariability = clamp(readDouble("smrVariability", 3.0), 0.0, 5.0),
        smrRateOfChange = clamp(readDouble("smrRateOfChange", 0.125), 0.05, 0.5),
        temporalModRate = clamp(readDouble("temporalModRate", 1.0), 0.5, 2.0),
        spectralProfile = profile
      )
    }
  }
}

private class DecorrelateSynth {
  private val twoPi = PI * 2.0

  private val bandOctaves = 1.0
  private val segmentSeconds = 4.0
  private val rampSeconds = 1.0
  private val f0Min = 96.0
  private val f0Max = 256.0
  private val maxFreq = 16000.0

  private var settings = DspSettings()
  private var sampleRate = 48000.0

  private var globalSample = 0L
  private var segmentSample = 0
  private var segmentSamples = 1
  private var rampSamples = 1

  private var smrPhaseOffset = 0.0
  private var modPhaseOffset = 0.0

  private var phase = DoubleArray(0)
  private var phaseInc = DoubleArray(0)
  private var logRatio = DoubleArray(0)
  private var inBand = BooleanArray(0)
  private var intensity = DoubleArray(0)
  private var norm = 0.0
  private var tonePhase = 0.0

  fun initialize(sampleRate: Double) {
    this.sampleRate = sampleRate
    segmentSamples = max(1, (segmentSeconds * sampleRate).roundToInt())
    rampSamples = max(1, (rampSeconds * sampleRate).roundToInt())
    newSegment()
  }

  fun updateSettings(next: DspSettings) {
    settings = next
    segmentSample = 0
    newSegment()
  }

  fun renderInterleaved(buffer: FloatArray, frames: Int) {
    val gain = settings.volume / 100.0

    if (settings.diagnosticTone) {
      val amp = 0.3 * gain
      val phaseInc = twoPi * 440.0 / sampleRate
      for (i in 0 until frames) {
        val out = (sin(tonePhase) * amp).toFloat()
        tonePhase += phaseInc
        if (tonePhase > twoPi) {
          tonePhase -= twoPi
        }
        val index = i * 2
        buffer[index] = out
        buffer[index + 1] = out
      }
      return
    }

    for (i in 0 until frames) {
      if (segmentSample >= segmentSamples) {
        segmentSample = 0
        newSegment()
      }

      val time = globalSample.toDouble() / sampleRate
      val env = envelope(segmentSample)
      val smr = calculateSmr(time)

      var sample = 0.0
      for (h in phase.indices) {
        val basePhase = phase[h]
        val fn = logRatio[h]

        if (inBand[h]) {
          val modArg = twoPi * (settings.temporalModRate * time + fn * smr) + modPhaseOffset
          sample += when (settings.modType) {
            ModType.PM -> {
              val phaseMod = PI * (1.0 + settings.modDepth * sin(modArg))
              sin(basePhase + phaseMod)
            }
            ModType.AM -> {
              val ampMod = 1.0 + settings.modDepth * sin(modArg)
              ampMod * intensity[h] * sin(basePhase)
            }
          }
        } else {
          sample += intensity[h] * sin(basePhase)
        }

        var nextPhase = basePhase + phaseInc[h]
        if (nextPhase > twoPi) {
          nextPhase -= twoPi
        }
        phase[h] = nextPhase
      }

      val out = sample * norm * env * gain
      val leftValue: Float
      val rightValue: Float

      when (settings.side) {
        Side.BOTH -> {
          leftValue = out.toFloat()
          rightValue = out.toFloat()
        }
        Side.LEFT -> {
          leftValue = out.toFloat()
          rightValue = 0f
        }
        Side.RIGHT -> {
          leftValue = 0f
          rightValue = out.toFloat()
        }
      }

      val index = i * 2
      buffer[index] = leftValue
      buffer[index + 1] = rightValue

      segmentSample += 1
      globalSample += 1
    }
  }

  private fun calculateSmr(time: Double): Double {
    return settings.smrMean + settings.smrVariability * sin(
      smrPhaseOffset + twoPi * settings.smrRateOfChange * time
    )
  }

  private fun envelope(sample: Int): Double {
    if (sample < rampSamples) {
      val x = sample.toDouble() / rampSamples.toDouble()
      return 0.5 * (1.0 - cos(PI * x))
    }

    val tailStart = segmentSamples - rampSamples
    if (sample > tailStart) {
      val x = (segmentSamples - sample).toDouble() / rampSamples.toDouble()
      return 0.5 * (1.0 - cos(PI * x))
    }

    return 1.0
  }

  private fun newSegment() {
    val f0 = f0Min + Random.nextDouble() * (f0Max - f0Min)
    smrPhaseOffset = Random.nextDouble() * twoPi
    modPhaseOffset = Random.nextDouble() * twoPi

    val bandHalf = bandOctaves / 2.0
    val bandMin = settings.tinnitusFreq / 2.0.pow(bandHalf)
    val bandMax = settings.tinnitusFreq * 2.0.pow(bandHalf)

    val minHarmonic = ceil(1000.0 / f0).toInt()
    val maxHarmonic = floor(maxFreq / f0).toInt()

    if (maxHarmonic < minHarmonic) {
      phase = DoubleArray(0)
      phaseInc = DoubleArray(0)
      logRatio = DoubleArray(0)
      inBand = BooleanArray(0)
      intensity = DoubleArray(0)
      norm = 0.0
      return
    }

    val totalHarmonics = maxHarmonic - minHarmonic + 1
    val count = totalHarmonics
    phase = DoubleArray(count)
    phaseInc = DoubleArray(count)
    logRatio = DoubleArray(count)
    inBand = BooleanArray(count)
    intensity = DoubleArray(count)

    var sumSq = 0.0

    var idx = 0
    for (n in minHarmonic..maxHarmonic) {
      val freq = n.toDouble() * f0
      val amp = if (settings.spectralProfile == SpectralProfile.PINK) {
        1000.0 / freq
      } else {
        1.0
      }

      phase[idx] = Random.nextDouble() * twoPi
      phaseInc[idx] = (twoPi * freq) / sampleRate
      logRatio[idx] = log2(freq / settings.tinnitusFreq)
      inBand[idx] = freq >= bandMin && freq <= bandMax
      intensity[idx] = amp

      sumSq += amp * amp
      idx += 1
    }

    val std = sqrt(sumSq / 2.0)
    norm = if (std > 0.0) 0.01 / std else 0.0
  }

  private fun log2(value: Double): Double {
    return ln(value) / ln(2.0)
  }
}

private class NativeDspEngine {
  private val lock = Any()
  private val synth = DecorrelateSynth()

  private val running = AtomicBoolean(false)
  private val renderedFrames = AtomicLong(0)
  private var renderThread: Thread? = null
  private var audioTrack: AudioTrack? = null

  fun start(settingsMap: Map<String, Any?>) {
    val settings = DspSettings.from(settingsMap)
    synchronized(lock) {
      synth.updateSettings(settings)
    }

    if (running.get()) {
      return
    }

    val attributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
      .build()

    val nativeRate = AudioTrack.getNativeOutputSampleRate(AudioManager.STREAM_MUSIC)
    val candidateRates = linkedSetOf(44100, nativeRate, 48000).filter { it > 0 }

    var chosenSampleRate = 0
    var framesPerChunk = 0
    var chunk = FloatArray(0)
    var track: AudioTrack? = null

    for (candidateRate in candidateRates) {
      val minBufferBytes = AudioTrack.getMinBufferSize(
        candidateRate,
        AudioFormat.CHANNEL_OUT_STEREO,
        AudioFormat.ENCODING_PCM_FLOAT
      )
      if (minBufferBytes <= 0) {
        continue
      }

      val candidateFrames = max(1024, minBufferBytes / (2 * 4))
      val candidateChunk = FloatArray(candidateFrames * 2)
      val format = AudioFormat.Builder()
        .setSampleRate(candidateRate)
        .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
        .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
        .build()

      val candidateTrack = AudioTrack(
        attributes,
        format,
        max(minBufferBytes, candidateChunk.size * 4),
        AudioTrack.MODE_STREAM,
        AudioManager.AUDIO_SESSION_ID_GENERATE
      )

      if (candidateTrack.state == AudioTrack.STATE_INITIALIZED) {
        chosenSampleRate = candidateRate
        framesPerChunk = candidateFrames
        chunk = candidateChunk
        track = candidateTrack
        break
      }

      candidateTrack.release()
    }

    val activeTrack = track ?: throw IllegalStateException("AudioTrack initialization failed")

    synchronized(lock) {
      synth.initialize(chosenSampleRate.toDouble())
      synth.updateSettings(settings)
    }

    audioTrack = activeTrack
    running.set(true)

    activeTrack.play()

    renderThread = Thread {
      Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
      while (running.get()) {
        synchronized(lock) {
          synth.renderInterleaved(chunk, framesPerChunk)
          renderedFrames.addAndGet(framesPerChunk.toLong())
        }

        var offset = 0
        while (offset < chunk.size && running.get()) {
          val written = activeTrack.write(chunk, offset, chunk.size - offset, AudioTrack.WRITE_BLOCKING)
          if (written <= 0) {
            break
          }
          offset += written
        }
      }
    }.apply {
      name = "TinnitusDspRenderer"
      start()
    }
  }

  fun setSettings(settingsMap: Map<String, Any?>) {
    val settings = DspSettings.from(settingsMap)
    synchronized(lock) {
      synth.updateSettings(settings)
    }
  }

  fun stop() {
    running.set(false)

    renderThread?.join(500)
    renderThread = null

    audioTrack?.let { track ->
      try {
        if (track.playState == AudioTrack.PLAYSTATE_PLAYING) {
          track.pause()
          track.flush()
        }
      } catch (_: Throwable) {
      }
      track.release()
    }
    audioTrack = null
  }

  fun isRunning(): Boolean {
    return running.get()
  }

  fun debugState(): Map<String, Any> {
    val track = audioTrack
    return mapOf(
      "isRunning" to running.get(),
      "trackInitialized" to (track?.state == AudioTrack.STATE_INITIALIZED),
      "trackPlayState" to (track?.playState ?: -1),
      "renderedFrames" to renderedFrames.get()
    )
  }
}

class TinnitusDspModule : Module() {
  private val engine = NativeDspEngine()

  override fun definition() = ModuleDefinition {
    Name("TinnitusDsp")

    AsyncFunction("start") { settings: Map<String, Any?> ->
      engine.start(settings)
    }

    AsyncFunction("setSettings") { settings: Map<String, Any?> ->
      engine.setSettings(settings)
    }

    AsyncFunction("stop") {
      engine.stop()
    }

    AsyncFunction<Boolean>("isRunning") {
      return@AsyncFunction engine.isRunning()
    }

    AsyncFunction<Map<String, Any>>("debugState") {
      return@AsyncFunction engine.debugState()
    }

    OnDestroy {
      engine.stop()
    }
  }
}

private fun clamp(value: Double, minValue: Double, maxValue: Double): Double {
  return min(max(value, minValue), maxValue)
}
