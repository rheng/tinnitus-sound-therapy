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

private struct DspSettings {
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
    settings.tinnitusFreq = clamp(double("tinnitusFreq", settings.tinnitusFreq), 1000, 14000)
    settings.modDepth = clamp(double("modDepth", settings.modDepth), 0, 1)
    settings.volume = clamp(double("volume", settings.volume), 0, 100)
    settings.diagnosticTone = bool("diagnosticTone", settings.diagnosticTone)
    settings.smrMean = clamp(double("smrMean", settings.smrMean), 1, 8)
    settings.smrVariability = clamp(double("smrVariability", settings.smrVariability), 0, 5)
    settings.smrRateOfChange = clamp(double("smrRateOfChange", settings.smrRateOfChange), 0.05, 0.5)
    settings.temporalModRate = clamp(double("temporalModRate", settings.temporalModRate), 0.5, 2)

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

  func initialize(sampleRate: Double) {
    self.sampleRate = sampleRate
    self.segmentSamples = max(1, Int(round(segmentSeconds * sampleRate)))
    self.rampSamples = max(1, Int(round(rampSeconds * sampleRate)))
    newSegment()
  }

  func updateSettings(_ next: DspSettings) {
    settings = next
    segmentSample = 0
    newSegment()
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
