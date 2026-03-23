export type ModType = 'am' | 'pm';
export type Side = 'both' | 'left' | 'right';
export type SpectralProfile = 'flat' | 'pink';
export type TherapyMethod = 'decorr' | 'lints';

export type TherapySettings = {
  therapyMethod: TherapyMethod;
  tinnitusFreq: number;
  modType: ModType;
  modDepth: number;
  side: Side;
  volume: number;
  diagnosticTone: boolean;
  sessionMinutes: number;
  smrMean: number;
  smrVariability: number;
  smrRateOfChange: number;
  temporalModRate: number;
  spectralProfile: SpectralProfile;
  lintsCenterOffsetOctaves: number;
  lintsBandwidthOctaves: number;
  lintsIntensityDbSl: number;
  lintsAmplitudeModRate: number;
  lintsAmplitudeModDepth: number;
};

type GeneratorSettings = Pick<
  TherapySettings,
  | 'tinnitusFreq'
  | 'modType'
  | 'modDepth'
  | 'smrMean'
  | 'smrVariability'
  | 'smrRateOfChange'
  | 'temporalModRate'
  | 'spectralProfile'
>;

const TWO_PI = Math.PI * 2;

class BiquadBandPass {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  configure(sampleRate: number, centerHz: number, q: number) {
    const omega = (TWO_PI * centerHz) / sampleRate;
    const cos = Math.cos(omega);
    const sin = Math.sin(omega);
    const alpha = sin / (2 * q);

    const b0 = alpha;
    const b1 = 0;
    const b2 = -alpha;
    const a0 = 1 + alpha;
    const a1 = -2 * cos;
    const a2 = 1 - alpha;

    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    this.z1 = 0;
    this.z2 = 0;
  }

  process(input: number) {
    const out = this.b0 * input + this.z1;
    this.z1 = this.b1 * input - this.a1 * out + this.z2;
    this.z2 = this.b2 * input - this.a2 * out;
    return out;
  }
}

class DecorrelateGenerator {
  private settings: GeneratorSettings = {
    tinnitusFreq: 8000,
    modType: 'am',
    modDepth: 1,
    smrMean: 4.5,
    smrVariability: 3,
    smrRateOfChange: 0.125,
    temporalModRate: 1,
    spectralProfile: 'flat',
  };

  private sampleRate = 48000;
  private globalSample = 0;
  private segmentSample = 0;

  private readonly bandOctaves = 1;
  private readonly segmentSeconds = 4;
  private readonly rampSeconds = 1;
  private readonly f0Min = 96;
  private readonly f0Max = 256;
  private readonly maxFreq = 16000;

  private segmentSamples = 1;
  private rampSamples = 1;
  private smrPhaseOffset = 0;
  private modPhaseOffset = 0;
  private phase: number[] = [];
  private phaseInc: number[] = [];
  private logRatio: number[] = [];
  private inBand: boolean[] = [];
  private intensity: number[] = [];
  private norm = 0;

  initialize(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.segmentSamples = Math.round(this.segmentSeconds * this.sampleRate);
    this.rampSamples = Math.round(this.rampSeconds * this.sampleRate);
    this.newSegment();
  }

  updateSettings(next: Partial<GeneratorSettings>) {
    this.settings = {
      ...this.settings,
      ...next,
      tinnitusFreq: clamp(next.tinnitusFreq ?? this.settings.tinnitusFreq, 500, 16000),
      modDepth: clamp(next.modDepth ?? this.settings.modDepth, 0, 1),
      smrMean: Math.max(next.smrMean ?? this.settings.smrMean, 0.5),
      smrVariability: Math.max(next.smrVariability ?? this.settings.smrVariability, 0),
      smrRateOfChange: Math.max(next.smrRateOfChange ?? this.settings.smrRateOfChange, 0.01),
      temporalModRate: Math.max(next.temporalModRate ?? this.settings.temporalModRate, 0.1),
    };
    this.segmentSample = 0;
    this.newSegment();
  }

  fill(channel: Float32Array) {
    const { modType, modDepth, temporalModRate } = this.settings;

    for (let i = 0; i < channel.length; i++) {
      if (this.segmentSample >= this.segmentSamples) {
        this.segmentSample = 0;
        this.newSegment();
      }

      const time = this.globalSample / this.sampleRate;
      const env = this.envelope(this.segmentSample);
      const smr = this.calculateSmr(time);

      let sample = 0;
      for (let h = 0; h < this.phase.length; h++) {
        const basePhase = this.phase[h];
        const fn = this.logRatio[h];

        if (this.inBand[h]) {
          const modArg = TWO_PI * (temporalModRate * time + fn * smr) + this.modPhaseOffset;
          if (modType === 'pm') {
            const phaseMod = Math.PI * (1 + modDepth * Math.sin(modArg));
            sample += Math.sin(basePhase + phaseMod);
          } else {
            const ampMod = 1 + modDepth * Math.sin(modArg);
            sample += ampMod * this.intensity[h] * Math.sin(basePhase);
          }
        } else {
          sample += this.intensity[h] * Math.sin(basePhase);
        }

        this.phase[h] = basePhase + this.phaseInc[h];
        if (this.phase[h] > TWO_PI) {
          this.phase[h] -= TWO_PI;
        }
      }

      channel[i] = sample * this.norm * env;
      this.segmentSample += 1;
      this.globalSample += 1;
    }
  }

  private calculateSmr(time: number) {
    const { smrMean, smrVariability, smrRateOfChange } = this.settings;
    return smrMean + smrVariability * Math.sin(this.smrPhaseOffset + TWO_PI * smrRateOfChange * time);
  }

  private envelope(segmentSample: number) {
    if (segmentSample < this.rampSamples) {
      const x = segmentSample / this.rampSamples;
      return 0.5 * (1 - Math.cos(Math.PI * x));
    }

    const tailStart = this.segmentSamples - this.rampSamples;
    if (segmentSample > tailStart) {
      const x = (this.segmentSamples - segmentSample) / this.rampSamples;
      return 0.5 * (1 - Math.cos(Math.PI * x));
    }

    return 1;
  }

  private newSegment() {
    const { tinnitusFreq, spectralProfile } = this.settings;

    const f0 = this.f0Min + Math.random() * (this.f0Max - this.f0Min);
    this.smrPhaseOffset = Math.random() * TWO_PI;
    this.modPhaseOffset = Math.random() * TWO_PI;

    const bandHalf = this.bandOctaves / 2;
    const bandMin = tinnitusFreq / Math.pow(2, bandHalf);
    const bandMax = tinnitusFreq * Math.pow(2, bandHalf);

    const minHarmonic = Math.ceil(1000 / f0);
    const maxHarmonic = Math.floor(this.maxFreq / f0);

    this.phase = [];
    this.phaseInc = [];
    this.logRatio = [];
    this.inBand = [];
    this.intensity = [];

    let sumSq = 0;

    for (let n = minHarmonic; n <= maxHarmonic; n++) {
      const freq = n * f0;
      const amp = spectralProfile === 'pink' ? 1000 / freq : 1;

      this.phase.push(Math.random() * TWO_PI);
      this.phaseInc.push((TWO_PI * freq) / this.sampleRate);
      this.logRatio.push(Math.log2(freq / tinnitusFreq));
      this.inBand.push(freq >= bandMin && freq <= bandMax);
      this.intensity.push(amp);

      sumSq += amp * amp;
    }

    const std = Math.sqrt(sumSq / 2);
    this.norm = std > 0 ? 0.01 / std : 0;
  }
}

type LintsSettings = Pick<
  TherapySettings,
  | 'tinnitusFreq'
  | 'lintsCenterOffsetOctaves'
  | 'lintsBandwidthOctaves'
  | 'lintsIntensityDbSl'
  | 'lintsAmplitudeModRate'
  | 'lintsAmplitudeModDepth'
>;

class LintsGenerator {
  private settings: LintsSettings = {
    tinnitusFreq: 8000,
    lintsCenterOffsetOctaves: -0.5,
    lintsBandwidthOctaves: 1,
    lintsIntensityDbSl: 2,
    lintsAmplitudeModRate: 40,
    lintsAmplitudeModDepth: 0,
  };

  private sampleRate = 48000;
  private amPhase = 0;
  private filterA = new BiquadBandPass();
  private filterB = new BiquadBandPass();

  initialize(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.configureFilters();
  }

  updateSettings(next: Partial<LintsSettings>) {
    this.settings = {
      ...this.settings,
      ...next,
      tinnitusFreq: clamp(next.tinnitusFreq ?? this.settings.tinnitusFreq, 500, 16000),
      lintsCenterOffsetOctaves: clamp(
        next.lintsCenterOffsetOctaves ?? this.settings.lintsCenterOffsetOctaves,
        -1,
        1
      ),
      lintsBandwidthOctaves: clamp(
        next.lintsBandwidthOctaves ?? this.settings.lintsBandwidthOctaves,
        0.25,
        2.5
      ),
      lintsIntensityDbSl: clamp(next.lintsIntensityDbSl ?? this.settings.lintsIntensityDbSl, -4, 6),
      lintsAmplitudeModRate: clamp(
        next.lintsAmplitudeModRate ?? this.settings.lintsAmplitudeModRate,
        0.1,
        100
      ),
      lintsAmplitudeModDepth: clamp(
        next.lintsAmplitudeModDepth ?? this.settings.lintsAmplitudeModDepth,
        0,
        1
      ),
    };
    this.configureFilters();
  }

  fill(channel: Float32Array) {
    const { lintsAmplitudeModDepth, lintsAmplitudeModRate } = this.settings;
    const phaseInc = (TWO_PI * lintsAmplitudeModRate) / this.sampleRate;
    const level = 0.03 * Math.pow(10, this.settings.lintsIntensityDbSl / 20);

    for (let i = 0; i < channel.length; i++) {
      const white = Math.random() * 2 - 1;
      const filtered = this.filterB.process(this.filterA.process(white));
      const am = 1 + lintsAmplitudeModDepth * Math.sin(this.amPhase);
      this.amPhase += phaseInc;
      if (this.amPhase > TWO_PI) {
        this.amPhase -= TWO_PI;
      }
      channel[i] = clamp(filtered * level * am, -0.95, 0.95);
    }
  }

  private configureFilters() {
    const nyquist = this.sampleRate * 0.5;
    const centerTarget = this.settings.tinnitusFreq * Math.pow(2, this.settings.lintsCenterOffsetOctaves);
    const center = clamp(centerTarget, 250, Math.min(10_000, nyquist * 0.85));

    const halfBandwidth = this.settings.lintsBandwidthOctaves / 2;
    let low = center / Math.pow(2, halfBandwidth);
    let high = center * Math.pow(2, halfBandwidth);

    low = clamp(low, 80, nyquist * 0.8);
    high = clamp(high, low + 50, nyquist * 0.95);

    const bandwidthHz = Math.max(50, high - low);
    const q = clamp(center / bandwidthHz, 0.2, 20);
    this.filterA.configure(this.sampleRate, center, q);
    this.filterB.configure(this.sampleRate, center, q);
  }
}

export class WebDecorrEngine {
  private context: AudioContext | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private gainNode: GainNode | null = null;
  private generator = new DecorrelateGenerator();
  private lintsGenerator = new LintsGenerator();
  private playing = false;
  private side: Side = 'both';
  private method: TherapyMethod = 'decorr';
  private diagnosticTone = false;
  private tonePhase = 0;

  private getAudioGlobal() {
    return globalThis as typeof globalThis & {
      AudioContext?: new (...args: unknown[]) => AudioContext;
      webkitAudioContext?: new (...args: unknown[]) => AudioContext;
    };
  }

  private getAudioContextCtor() {
    const audioGlobal = this.getAudioGlobal();
    return audioGlobal.AudioContext ?? audioGlobal.webkitAudioContext ?? null;
  }

  get supported() {
    return !!this.getAudioContextCtor();
  }

  async start(settings: TherapySettings) {
    const AudioContextCtor = this.getAudioContextCtor();
    if (!AudioContextCtor) {
      throw new Error('Web Audio API is not supported in this environment.');
    }

    const needsInit = !this.context;

    if (needsInit) {
      this.context = new AudioContextCtor();
      this.generator.initialize(this.context.sampleRate);
      this.lintsGenerator.initialize(this.context.sampleRate);
      this.scriptNode = this.context.createScriptProcessor(1024, 0, 2);
      this.gainNode = this.context.createGain();
    }

    const context = this.context;
    const scriptNode = this.scriptNode;
    const gainNode = this.gainNode;

    if (!context || !scriptNode || !gainNode) {
      throw new Error('Web Audio engine failed to initialize.');
    }

    scriptNode.onaudioprocess = (event) => {
      const left = event.outputBuffer.getChannelData(0);
      const right = event.outputBuffer.getChannelData(1);

      if (!this.playing) {
        left.fill(0);
        right.fill(0);
        return;
      }

      if (this.diagnosticTone) {
        const sampleRate = context.sampleRate;
        const phaseInc = (TWO_PI * 440) / sampleRate;
        const amp = 0.25;
        for (let i = 0; i < left.length; i++) {
          left[i] = Math.sin(this.tonePhase) * amp;
          this.tonePhase += phaseInc;
          if (this.tonePhase > TWO_PI) {
            this.tonePhase -= TWO_PI;
          }
        }
      } else {
        if (this.method === 'lints') {
          this.lintsGenerator.fill(left);
        } else {
          this.generator.fill(left);
        }
      }

      if (this.side === 'left') {
        right.fill(0);
      } else if (this.side === 'right') {
        right.set(left);
        left.fill(0);
      } else {
        right.set(left);
      }
    };

    if (needsInit) {
      scriptNode.connect(gainNode);
      gainNode.connect(context.destination);
    }

    this.updateSettings(settings);
    this.playing = true;
    await context.resume();
  }

  async stop() {
    this.playing = false;
    if (this.context && this.context.state !== 'suspended') {
      await this.context.suspend();
    }
  }

  updateSettings(settings: TherapySettings) {
    this.method = settings.therapyMethod;
    this.side = settings.side;
    this.diagnosticTone = !!settings.diagnosticTone;

    this.generator.updateSettings({
      tinnitusFreq: settings.tinnitusFreq,
      modType: settings.modType,
      modDepth: settings.modDepth,
      smrMean: settings.smrMean,
      smrVariability: settings.smrVariability,
      smrRateOfChange: settings.smrRateOfChange,
      temporalModRate: settings.temporalModRate,
      spectralProfile: settings.spectralProfile,
    });
    this.lintsGenerator.updateSettings({
      tinnitusFreq: settings.tinnitusFreq,
      lintsCenterOffsetOctaves: settings.lintsCenterOffsetOctaves,
      lintsBandwidthOctaves: settings.lintsBandwidthOctaves,
      lintsIntensityDbSl: settings.lintsIntensityDbSl,
      lintsAmplitudeModRate: settings.lintsAmplitudeModRate,
      lintsAmplitudeModDepth: settings.lintsAmplitudeModDepth,
    });

    if (this.gainNode) {
      this.gainNode.gain.value = settings.volume / 100;
    }
  }

  async dispose() {
    await this.stop();

    if (this.scriptNode) {
      this.scriptNode.disconnect();
      this.scriptNode.onaudioprocess = null;
    }

    if (this.gainNode) {
      this.gainNode.disconnect();
    }

    if (this.context) {
      await this.context.close();
    }

    this.scriptNode = null;
    this.gainNode = null;
    this.context = null;
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}
