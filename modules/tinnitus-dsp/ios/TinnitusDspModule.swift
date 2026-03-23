import AVFoundation
import ExpoModulesCore
import Foundation

private enum ModType {
  case am
  case pm
}

private enum Side {
  case both
  case left
  case right
}

private enum SpectralProfile {
  case flat
  case pink
}

private enum TherapyMethod {
  case decorr
  case lints
}

private struct DspSettings {
  var therapyMethod: TherapyMethod = .decorr
  var tinnitusFreq: Double = 8000
  var modType: ModType = .am
  var modDepth: Double = 1
  var side: Side = .both
  var volume: Double = 50
  var diagnosticTone = false
  var smrMean: Double = 4.5
  var smrVariability: Double = 3
  var smrRateOfChange: Double = 0.125
  var temporalModRate: Double = 1
  var spectralProfile: SpectralProfile = .flat
  var lintsCenterOffsetOctaves: Double = -0.5
  var lintsBandwidthOctaves: Double = 1
  var lintsIntensityDbSl: Double = 2
  var lintsAmplitudeModRate: Double = 40
  var lintsAmplitudeModDepth: Double = 0

  static func from(map: [String: Any]) -> DspSettings {
    func double(_ key: String, _ fallback: Double) -> Double {
      if let value = map[key] as? Double {
        return value
      }
      if let value = map[key] as? Int {
        return Double(value)
      }
      if let value = map[key] as? Float {
        return Double(value)
      }
      return fallback
    }

    func string(_ key: String, _ fallback: String) -> String {
      if let value = map[key] as? String {
        return value
      }
      return fallback
    }

    func bool(_ key: String, _ fallback: Bool) -> Bool {
      if let value = map[key] as? Bool {
        return value
      }
      return fallback
    }

    var settings = DspSettings()
    settings.therapyMethod = string("therapyMethod", "decorr") == "lints" ? .lints : .decorr
    settings.tinnitusFreq = clamp(double("tinnitusFreq", settings.tinnitusFreq), 1000, 14000)
    settings.modDepth = clamp(double("modDepth", settings.modDepth), 0, 1)
    settings.volume = clamp(double("volume", settings.volume), 0, 100)
    settings.diagnosticTone = bool("diagnosticTone", settings.diagnosticTone)
    settings.smrMean = clamp(double("smrMean", settings.smrMean), 1, 8)
    settings.smrVariability = clamp(double("smrVariability", settings.smrVariability), 0, 5)
    settings.smrRateOfChange = clamp(double("smrRateOfChange", settings.smrRateOfChange), 0.05, 0.5)
    settings.temporalModRate = clamp(double("temporalModRate", settings.temporalModRate), 0.5, 2)
    settings.lintsCenterOffsetOctaves = clamp(double("lintsCenterOffsetOctaves", settings.lintsCenterOffsetOctaves), -1, 1)
    settings.lintsBandwidthOctaves = clamp(double("lintsBandwidthOctaves", settings.lintsBandwidthOctaves), 0.25, 2.5)
    settings.lintsIntensityDbSl = clamp(double("lintsIntensityDbSl", settings.lintsIntensityDbSl), -4, 6)
    settings.lintsAmplitudeModRate = clamp(double("lintsAmplitudeModRate", settings.lintsAmplitudeModRate), 0.1, 100)
    settings.lintsAmplitudeModDepth = clamp(double("lintsAmplitudeModDepth", settings.lintsAmplitudeModDepth), 0, 1)

    settings.modType = string("modType", "am") == "pm" ? .pm : .am

    switch string("side", "both") {
    case "left":
      settings.side = .left
    case "right":
      settings.side = .right
    default:
      settings.side = .both
    }

    settings.spectralProfile = string("spectralProfile", "flat") == "pink" ? .pink : .flat
    return settings
  }
}

private final class BiquadBandPass {
  private var b0 = 1.0
  private var b1 = 0.0
  private var b2 = 0.0
  private var a1 = 0.0
  private var a2 = 0.0
  private var z1 = 0.0
  private var z2 = 0.0

  func configure(sampleRate: Double, centerHz: Double, q: Double) {
    let omega = (2 * Double.pi * centerHz) / sampleRate
    let cosW = cos(omega)
    let sinW = sin(omega)
    let alpha = sinW / (2 * q)

    let rawB0 = alpha
    let rawB1 = 0.0
    let rawB2 = -alpha
    let rawA0 = 1 + alpha
    let rawA1 = -2 * cosW
    let rawA2 = 1 - alpha

    b0 = rawB0 / rawA0
    b1 = rawB1 / rawA0
    b2 = rawB2 / rawA0
    a1 = rawA1 / rawA0
    a2 = rawA2 / rawA0
    z1 = 0
    z2 = 0
  }

  func process(_ input: Double) -> Double {
    let out = b0 * input + z1
    z1 = b1 * input - a1 * out + z2
    z2 = b2 * input - a2 * out
    return out
  }
}

private final class DecorrelateSynth {
  private let twoPi = Double.pi * 2

  private let bandOctaves = 1.0
  private let segmentSeconds = 4.0
  private let rampSeconds = 1.0
  private let f0Min = 96.0
  private let f0Max = 256.0
  private let maxFreq = 16_000.0

  private var settings = DspSettings()
  private var sampleRate = 48_000.0
  private var globalSample: Int64 = 0
  private var segmentSample = 0
  private var segmentSamples = 1
  private var rampSamples = 1

  private var smrPhaseOffset = 0.0
  private var modPhaseOffset = 0.0

  private var phases: [Double] = []
  private var phaseInc: [Double] = []
  private var logRatios: [Double] = []
  private var inBand: [Bool] = []
  private var intensities: [Double] = []
  private var norm = 0.0
  private var tonePhase = 0.0
  private var lintsAmPhase = 0.0
  private let lintsFilterA = BiquadBandPass()
  private let lintsFilterB = BiquadBandPass()

  func initialize(sampleRate: Double) {
    self.sampleRate = sampleRate
    self.segmentSamples = max(1, Int(round(segmentSeconds * sampleRate)))
    self.rampSamples = max(1, Int(round(rampSeconds * sampleRate)))
    newSegment()
    configureLintsFilters()
  }

  func updateSettings(_ next: DspSettings) {
    settings = next
    segmentSample = 0
    newSegment()
    configureLintsFilters()
  }

  func render(frames: Int, left: UnsafeMutablePointer<Float>, right: UnsafeMutablePointer<Float>) {
    let gain = settings.volume / 100.0

    if settings.diagnosticTone {
      let amp = 0.3 * gain
      let phaseInc = twoPi * 440.0 / sampleRate
      for i in 0..<frames {
        let out = Float(sin(tonePhase) * amp)
        tonePhase += phaseInc
        if tonePhase > twoPi {
          tonePhase -= twoPi
        }
        left[i] = out
        right[i] = out
      }
      return
    }

    if settings.therapyMethod == .lints {
      renderLints(frames: frames, left: left, right: right, gain: gain)
      return
    }

    for i in 0..<frames {
      if segmentSample >= segmentSamples {
        segmentSample = 0
        newSegment()
      }

      let time = Double(globalSample) / sampleRate
      let env = envelope(segmentSample)
      let smr = calculateSmr(time)

      var sample = 0.0
      for h in phases.indices {
        let basePhase = phases[h]
        let fn = logRatios[h]

        if inBand[h] {
          let modArg = twoPi * (settings.temporalModRate * time + fn * smr) + modPhaseOffset
          switch settings.modType {
          case .pm:
            let phaseMod = Double.pi * (1 + settings.modDepth * sin(modArg))
            sample += sin(basePhase + phaseMod)
          case .am:
            let ampMod = 1 + settings.modDepth * sin(modArg)
            sample += ampMod * intensities[h] * sin(basePhase)
          }
        } else {
          sample += intensities[h] * sin(basePhase)
        }

        var nextPhase = basePhase + phaseInc[h]
        if nextPhase > twoPi {
          nextPhase -= twoPi
        }
        phases[h] = nextPhase
      }

      let out = sample * norm * env * gain
      let leftValue: Float
      let rightValue: Float

      switch settings.side {
      case .both:
        leftValue = Float(out)
        rightValue = Float(out)
      case .left:
        leftValue = Float(out)
        rightValue = 0
      case .right:
        leftValue = 0
        rightValue = Float(out)
      }

      left[i] = leftValue
      right[i] = rightValue

      segmentSample += 1
      globalSample += 1
    }
  }

  private func renderLints(
    frames: Int,
    left: UnsafeMutablePointer<Float>,
    right: UnsafeMutablePointer<Float>,
    gain: Double
  ) {
    let amPhaseInc = twoPi * settings.lintsAmplitudeModRate / sampleRate
    let baseLevel = 0.03 * pow(10, settings.lintsIntensityDbSl / 20) * gain

    for i in 0..<frames {
      let white = Double.random(in: -1...1)
      let filtered = lintsFilterB.process(lintsFilterA.process(white))
      let am = 1 + settings.lintsAmplitudeModDepth * sin(lintsAmPhase)
      lintsAmPhase += amPhaseInc
      if lintsAmPhase > twoPi {
        lintsAmPhase -= twoPi
      }

      let out = clamp(filtered * baseLevel * am, -0.95, 0.95)
      let leftValue: Float
      let rightValue: Float

      switch settings.side {
      case .both:
        leftValue = Float(out)
        rightValue = Float(out)
      case .left:
        leftValue = Float(out)
        rightValue = 0
      case .right:
        leftValue = 0
        rightValue = Float(out)
      }

      left[i] = leftValue
      right[i] = rightValue
    }
  }

  private func calculateSmr(_ time: Double) -> Double {
    settings.smrMean + settings.smrVariability * sin(smrPhaseOffset + twoPi * settings.smrRateOfChange * time)
  }

  private func envelope(_ segmentSample: Int) -> Double {
    if segmentSample < rampSamples {
      let x = Double(segmentSample) / Double(rampSamples)
      return 0.5 * (1 - cos(Double.pi * x))
    }

    let tailStart = segmentSamples - rampSamples
    if segmentSample > tailStart {
      let x = Double(segmentSamples - segmentSample) / Double(rampSamples)
      return 0.5 * (1 - cos(Double.pi * x))
    }

    return 1
  }

  private func newSegment() {
    let f0 = f0Min + Double.random(in: 0...1) * (f0Max - f0Min)

    smrPhaseOffset = Double.random(in: 0...(2 * Double.pi))
    modPhaseOffset = Double.random(in: 0...(2 * Double.pi))

    let bandHalf = bandOctaves / 2
    let bandMin = settings.tinnitusFreq / pow(2, bandHalf)
    let bandMax = settings.tinnitusFreq * pow(2, bandHalf)

    let minHarmonic = Int(ceil(1000.0 / f0))
    let maxHarmonic = Int(floor(maxFreq / f0))

    phases.removeAll(keepingCapacity: true)
    phaseInc.removeAll(keepingCapacity: true)
    logRatios.removeAll(keepingCapacity: true)
    inBand.removeAll(keepingCapacity: true)
    intensities.removeAll(keepingCapacity: true)

    var sumSq = 0.0

    if maxHarmonic < minHarmonic {
      norm = 0
      return
    }

    for n in minHarmonic...maxHarmonic {
      let freq = Double(n) * f0
      let amp = settings.spectralProfile == .pink ? 1000.0 / freq : 1.0

      phases.append(Double.random(in: 0...(2 * Double.pi)))
      phaseInc.append((twoPi * freq) / sampleRate)
      logRatios.append(log2(freq / settings.tinnitusFreq))
      inBand.append(freq >= bandMin && freq <= bandMax)
      intensities.append(amp)
      sumSq += amp * amp
    }

    let std = sqrt(sumSq / 2)
    norm = std > 0 ? 0.01 / std : 0
  }

  private func configureLintsFilters() {
    let nyquist = sampleRate * 0.5
    let centerTarget = settings.tinnitusFreq * pow(2, settings.lintsCenterOffsetOctaves)
    let center = clamp(centerTarget, 250, min(10_000, nyquist * 0.85))

    let halfBandwidth = settings.lintsBandwidthOctaves / 2
    var low = center / pow(2, halfBandwidth)
    var high = center * pow(2, halfBandwidth)

    low = clamp(low, 80, nyquist * 0.8)
    high = clamp(high, low + 50, nyquist * 0.95)

    let bandwidthHz = max(50, high - low)
    let q = clamp(center / bandwidthHz, 0.2, 20)
    lintsFilterA.configure(sampleRate: sampleRate, centerHz: center, q: q)
    lintsFilterB.configure(sampleRate: sampleRate, centerHz: center, q: q)
  }
}

private final class TinnitusAudioEngine {
  private let audioEngine = AVAudioEngine()
  private var sourceNode: AVAudioSourceNode?
  private let lock = NSLock()
  private let synth = DecorrelateSynth()
  private var isPrepared = false
  private var renderedFrames: Int64 = 0

  private(set) var isRunning = false

  func start(settingsMap: [String: Any]) throws {
    let settings = DspSettings.from(map: settingsMap)

    try configureAudioSession()
    if !isPrepared {
      prepareGraph()
    }

    lock.lock()
    synth.updateSettings(settings)
    lock.unlock()

    isRunning = true

    if !audioEngine.isRunning {
      do {
        try audioEngine.start()
      } catch {
        isRunning = false
        throw error
      }
    }
  }

  func setSettings(settingsMap: [String: Any]) {
    let settings = DspSettings.from(map: settingsMap)
    lock.lock()
    synth.updateSettings(settings)
    lock.unlock()
  }

  func stop() {
    isRunning = false
    if audioEngine.isRunning {
      audioEngine.pause()
    }
    do {
      try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    } catch {
      // Ignore deactivation errors.
    }
  }

  func debugState() -> [String: Any] {
    [
      "isRunning": isRunning,
      "engineRunning": audioEngine.isRunning,
      "renderedFrames": renderedFrames,
    ]
  }

  private func configureAudioSession() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playback, mode: .default, options: [])
    try session.setPreferredSampleRate(44_100)
    try session.setPreferredIOBufferDuration(1024.0 / 44_100.0)
    try session.setActive(true)
  }

  private func prepareGraph() {
    let sampleRate = AVAudioSession.sharedInstance().sampleRate
    let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2)!
    synth.initialize(sampleRate: sampleRate)

    sourceNode = AVAudioSourceNode { [weak self] _, _, frameCount, audioBufferList -> OSStatus in
      guard let self else {
        return noErr
      }

      let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
      guard buffers.count > 0, let leftData = buffers[0].mData else {
        return noErr
      }

      let left = leftData.assumingMemoryBound(to: Float.self)
      let right: UnsafeMutablePointer<Float>
      if buffers.count > 1, let rightData = buffers[1].mData {
        right = rightData.assumingMemoryBound(to: Float.self)
      } else {
        right = left
      }

      let frames = Int(frameCount)
      self.lock.lock()
      if self.isRunning {
        self.synth.render(frames: frames, left: left, right: right)
        self.renderedFrames += Int64(frames)
      } else {
        memset(left, 0, frames * MemoryLayout<Float>.size)
        if right != left {
          memset(right, 0, frames * MemoryLayout<Float>.size)
        }
      }
      self.lock.unlock()

      return noErr
    }

    guard let sourceNode else {
      return
    }

    audioEngine.attach(sourceNode)
    audioEngine.connect(sourceNode, to: audioEngine.mainMixerNode, format: format)
    audioEngine.prepare()
    isPrepared = true
  }
}

public final class TinnitusDspModule: Module {
  private let engine = TinnitusAudioEngine()

  public func definition() -> ModuleDefinition {
    Name("TinnitusDsp")

    AsyncFunction("start") { (settings: [String: Any]) throws in
      try self.engine.start(settingsMap: settings)
    }

    AsyncFunction("setSettings") { (settings: [String: Any]) in
      self.engine.setSettings(settingsMap: settings)
    }

    AsyncFunction("stop") {
      self.engine.stop()
    }

    AsyncFunction("isRunning") { () -> Bool in
      self.engine.isRunning
    }

    AsyncFunction("debugState") { () -> [String: Any] in
      self.engine.debugState()
    }

    OnDestroy {
      self.engine.stop()
    }
  }
}

private func clamp(_ value: Double, _ min: Double, _ max: Double) -> Double {
  Swift.min(Swift.max(value, min), max)
}
