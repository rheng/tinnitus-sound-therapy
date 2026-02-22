export type ModType = 'am' | 'pm';
export type Side = 'both' | 'left' | 'right';
export type SpectralProfile = 'flat' | 'pink';

export type TherapySettings = {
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

export class WebDecorrEngine {
  private context: AudioContext | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private gainNode: GainNode | null = null;
  private generator = new DecorrelateGenerator();
  private playing = false;
  private side: Side = 'both';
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
        this.generator.fill(left);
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
