import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { nativeDecorrEngine } from '@/lib/audio/native-decorr-engine';
import { TherapySettings, WebDecorrEngine } from '@/lib/audio/web-decorr-engine';

const STORAGE_KEY = 'tinnitus-settings-v3';

const DEFAULT_SETTINGS: TherapySettings = {
  therapyMethod: 'decorr',
  tinnitusFreq: 8000,
  modType: 'am',
  modDepth: 1,
  side: 'both',
  volume: 50,
  diagnosticTone: false,
  sessionMinutes: 60,
  smrMean: 4.5,
  smrVariability: 3,
  smrRateOfChange: 0.125,
  temporalModRate: 1,
  spectralProfile: 'flat',
  lintsCenterOffsetOctaves: -0.5,
  lintsBandwidthOctaves: 1,
  lintsIntensityDbSl: 2,
  lintsAmplitudeModRate: 40,
  lintsAmplitudeModDepth: 0,
};

const LINTS_CENTER_SWEEP = [-1, -0.5, 0, 0.5, 1] as const;
const LINTS_INTENSITY_SWEEP = [-4, -2, 0, 2, 4, 6] as const;
const LINTS_TRIAL_SECONDS = 40;
const LINTS_RATING_OPTIONS = [1, 2, 3, 4, 5] as const;

type LintsGuideStage = 'center' | 'intensity' | 'done';

function formatTime(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function sanitizeSettings(value: unknown): TherapySettings {
  const raw = typeof value === 'object' && value ? (value as Partial<TherapySettings>) : {};

  return {
    therapyMethod: raw.therapyMethod === 'lints' ? 'lints' : 'decorr',
    tinnitusFreq: clampNumber(raw.tinnitusFreq, 1000, 14000, 8000),
    modType: raw.modType === 'pm' ? 'pm' : 'am',
    modDepth: clampNumber(raw.modDepth, 0, 1, 1),
    side: raw.side === 'left' || raw.side === 'right' ? raw.side : 'both',
    volume: clampNumber(raw.volume, 0, 100, 50),
    diagnosticTone: !!raw.diagnosticTone,
    sessionMinutes: clampNumber(raw.sessionMinutes, 5, 120, 60),
    smrMean: clampNumber(raw.smrMean, 1, 8, 4.5),
    smrVariability: clampNumber(raw.smrVariability, 0, 5, 3),
    smrRateOfChange: clampNumber(raw.smrRateOfChange, 0.05, 0.5, 0.125),
    temporalModRate: clampNumber(raw.temporalModRate, 0.5, 2, 1),
    spectralProfile: raw.spectralProfile === 'pink' ? 'pink' : 'flat',
    lintsCenterOffsetOctaves: clampNumber(raw.lintsCenterOffsetOctaves, -1, 1, -0.5),
    lintsBandwidthOctaves: clampNumber(raw.lintsBandwidthOctaves, 0.25, 2.5, 1),
    lintsIntensityDbSl: clampNumber(raw.lintsIntensityDbSl, -4, 6, 2),
    lintsAmplitudeModRate: clampNumber(raw.lintsAmplitudeModRate, 0.1, 100, 40),
    lintsAmplitudeModDepth: clampNumber(raw.lintsAmplitudeModDepth, 0, 1, 0),
  };
}

function clampNumber(value: number | undefined, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return fallback;
  }

  return Math.min(Math.max(value, min), max);
}

function quantize(value: number, min: number, max: number, step: number) {
  const next = min + Math.round((value - min) / step) * step;
  return Math.min(max, Math.max(min, Number(next.toFixed(6))));
}

function signed(value: number, decimals = 1) {
  const abs = Math.abs(value).toFixed(decimals);
  if (value > 0) {
    return `+${abs}`;
  }
  if (value < 0) {
    return `-${abs}`;
  }
  return Number(abs).toFixed(decimals);
}

function pickBestIndex(candidates: readonly number[], ratings: number[], fallbackIndex: number) {
  let bestIndex = fallbackIndex;
  let bestRating = -1;

  for (let i = 0; i < candidates.length; i++) {
    const rating = ratings[i] ?? 0;
    if (rating > bestRating) {
      bestRating = rating;
      bestIndex = i;
      continue;
    }

    if (rating === bestRating && rating > 0) {
      const currentAbs = Math.abs(candidates[i]);
      const bestAbs = Math.abs(candidates[bestIndex]);
      if (currentAbs < bestAbs) {
        bestIndex = i;
      }
    }
  }

  return bestIndex;
}

type Option<T extends string> = {
  label: string;
  value: T;
};

type SegmentedControlProps<T extends string> = {
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
};

function SegmentedControl<T extends string>({ options, value, onChange }: SegmentedControlProps<T>) {
  return (
    <View style={styles.segmentedRoot}>
      {options.map((option) => (
        <Pressable
          key={option.value}
          onPress={() => onChange(option.value)}
          style={[styles.segmentedButton, value === option.value && styles.segmentedButtonActive]}>
          <Text style={[styles.segmentedLabel, value === option.value && styles.segmentedLabelActive]}>
            {option.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

type NumberFieldProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  formatValue?: (value: number) => string;
  keyboardType?: 'default' | 'numeric';
};

function NumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  formatValue,
  keyboardType = 'numeric',
}: NumberFieldProps) {
  const [draft, setDraft] = useState(value.toString());

  useEffect(() => {
    setDraft(value.toString());
  }, [value]);

  const displayedValue = formatValue ? formatValue(value) : value.toString();

  const commitDraft = () => {
    const parsed = Number(draft);
    if (Number.isNaN(parsed)) {
      setDraft(value.toString());
      return;
    }

    onChange(quantize(parsed, min, max, step));
  };

  return (
    <View style={styles.field}>
      <View style={styles.fieldHeader}>
        <Text style={styles.fieldLabel}>{label}</Text>
        <Text style={styles.fieldValue}>{displayedValue}</Text>
      </View>

      <View style={styles.stepperRow}>
        <Pressable
          onPress={() => onChange(quantize(value - step, min, max, step))}
          style={styles.stepButton}>
          <Text style={styles.stepButtonText}>-</Text>
        </Pressable>

        <TextInput
          value={draft}
          onChangeText={setDraft}
          onBlur={commitDraft}
          onSubmitEditing={commitDraft}
          keyboardType={keyboardType}
          style={styles.input}
        />

        <Pressable
          onPress={() => onChange(quantize(value + step, min, max, step))}
          style={styles.stepButton}>
          <Text style={styles.stepButtonText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function HomeScreen() {
  const { width } = useWindowDimensions();
  const isWide = width >= 900;

  const [settings, setSettings] = useState<TherapySettings>(DEFAULT_SETTINGS);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [status, setStatus] = useState('Audio engine: not started');
  const [isLoaded, setIsLoaded] = useState(false);
  const [showLintsGuide, setShowLintsGuide] = useState(false);
  const [lintsGuideStage, setLintsGuideStage] = useState<LintsGuideStage>('center');
  const [centerTrialIndex, setCenterTrialIndex] = useState(0);
  const [intensityTrialIndex, setIntensityTrialIndex] = useState(0);
  const [centerRatings, setCenterRatings] = useState<number[]>(
    () => LINTS_CENTER_SWEEP.map(() => 0)
  );
  const [intensityRatings, setIntensityRatings] = useState<number[]>(
    () => LINTS_INTENSITY_SWEEP.map(() => 0)
  );
  const [guideCenterOffset, setGuideCenterOffset] = useState(-0.5);
  const [guideIntensityDbSl, setGuideIntensityDbSl] = useState(2);
  const [guideTrialEndsAt, setGuideTrialEndsAt] = useState<number | null>(null);
  const [guideClockMs, setGuideClockMs] = useState(() => Date.now());

  const [isPlaying, setIsPlaying] = useState(false);
  const [accruedMs, setAccruedMs] = useState(0);
  const [clockMs, setClockMs] = useState(() => Date.now());

  const startMsRef = useRef<number | null>(null);
  const audioRef = useRef<WebDecorrEngine | null>(null);
  const engineModeRef = useRef<'none' | 'session' | 'guide'>('none');

  useEffect(() => {
    let cancelled = false;

    const loadSettings = async () => {
      try {
        const raw =
          Platform.OS === 'web'
            ? window.localStorage.getItem(STORAGE_KEY)
            : await AsyncStorage.getItem(STORAGE_KEY);
        if (raw && !cancelled) {
          setSettings(sanitizeSettings(JSON.parse(raw)));
        }
      } catch {
        // Ignore corrupted local settings and use defaults.
      } finally {
        if (!cancelled) {
          setIsLoaded(true);
        }
      }
    };

    void loadSettings();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }

    const persistSettings = async () => {
      try {
        const serialized = JSON.stringify(settings);
        if (Platform.OS === 'web') {
          window.localStorage.setItem(STORAGE_KEY, serialized);
          return;
        }

        await AsyncStorage.setItem(STORAGE_KEY, serialized);
      } catch {
        // Ignore storage failures and keep the in-memory settings active.
      }
    };

    void persistSettings();
  }, [isLoaded, settings]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (audioRef.current) {
        audioRef.current.updateSettings(settings);
      }
      return;
    }
    if (isPlaying && nativeDecorrEngine.available) {
      void nativeDecorrEngine.setSettings(settings);
    }
  }, [isPlaying, settings]);

  useEffect(() => {
    if (!isPlaying) {
      return;
    }

    const interval = setInterval(() => {
      setClockMs(Date.now());
    }, 250);

    return () => {
      clearInterval(interval);
    };
  }, [isPlaying]);

  useEffect(() => {
    if (!guideTrialEndsAt) {
      return;
    }

    const interval = setInterval(() => {
      setGuideClockMs(Date.now());
    }, 200);

    return () => {
      clearInterval(interval);
    };
  }, [guideTrialEndsAt]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        void audioRef.current.dispose();
      }
      if (nativeDecorrEngine.available) {
        void nativeDecorrEngine.stop();
      }
    };
  }, []);

  const elapsedMs = useMemo(() => {
    if (!startMsRef.current || !isPlaying) {
      return accruedMs;
    }
    return accruedMs + (clockMs - startMsRef.current);
  }, [accruedMs, clockMs, isPlaying]);

  const targetMs = settings.sessionMinutes * 60 * 1000;
  const progressPct = Math.min(100, (elapsedMs / Math.max(targetMs, 1)) * 100);
  const guideSecondsLeft = guideTrialEndsAt ? Math.max(0, Math.ceil((guideTrialEndsAt - guideClockMs) / 1000)) : 0;

  const applySetting = <K extends keyof TherapySettings>(key: K, value: TherapySettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const resetSettings = async () => {
    if (showLintsGuide || guideTrialEndsAt) {
      await stopGuideTrial();
      setShowLintsGuide(false);
    }

    setShowAdvanced(false);
    setLintsGuideStage('center');
    setCenterTrialIndex(0);
    setIntensityTrialIndex(0);
    setCenterRatings(LINTS_CENTER_SWEEP.map(() => 0));
    setIntensityRatings(LINTS_INTENSITY_SWEEP.map(() => 0));
    setGuideCenterOffset(-0.5);
    setGuideIntensityDbSl(2);
    setGuideTrialEndsAt(null);
    setGuideClockMs(Date.now());
    setSettings(DEFAULT_SETTINGS);
    setStatus('Settings reset to defaults.');
  };

  const stopAudioEngine = async () => {
    if (Platform.OS === 'web') {
      if (audioRef.current) {
        await audioRef.current.stop();
      }
    } else if (nativeDecorrEngine.available) {
      await nativeDecorrEngine.stop();
    }
    engineModeRef.current = 'none';
  };

  const startAudioEngine = async (
    playSettings: TherapySettings,
    mode: 'session' | 'guide',
    label: string
  ) => {
    if (Platform.OS !== 'web') {
      if (!nativeDecorrEngine.available) {
        setStatus('Audio engine: native module unavailable (build a dev client, not Expo Go)');
        return false;
      }

      try {
        await nativeDecorrEngine.start(playSettings);
      } catch {
        setStatus('Audio engine: native start failed');
        return false;
      }

      setStatus(`${label} (native)`);
      engineModeRef.current = mode;
      return true;
    }

    if (!audioRef.current) {
      audioRef.current = new WebDecorrEngine();
    }

    if (!audioRef.current.supported) {
      setStatus('Audio engine: Web Audio API not supported in this browser');
      return false;
    }

    try {
      await audioRef.current.start(playSettings);
    } catch {
      setStatus('Audio engine: error starting');
      return false;
    }

    setStatus(label);
    engineModeRef.current = mode;
    return true;
  };

  const stopGuideTrial = async (message?: string) => {
    setGuideTrialEndsAt(null);
    if (engineModeRef.current === 'guide') {
      await stopAudioEngine();
    }
    if (message) {
      setStatus(message);
    }
  };

  useEffect(() => {
    if (!guideTrialEndsAt) {
      return;
    }
    if (guideClockMs < guideTrialEndsAt) {
      return;
    }
    setGuideTrialEndsAt(null);

    if (engineModeRef.current !== 'guide') {
      setStatus('LINTS guide: trial ended. Rate soothing effect, then continue.');
      return;
    }

    const stopGuideAudio = async () => {
      if (Platform.OS === 'web') {
        if (audioRef.current) {
          await audioRef.current.stop();
        }
      } else if (nativeDecorrEngine.available) {
        await nativeDecorrEngine.stop();
      }
      engineModeRef.current = 'none';
      setStatus('LINTS guide: trial ended. Rate soothing effect, then continue.');
    };

    void stopGuideAudio();
  }, [guideClockMs, guideTrialEndsAt]);

  const openLintsGuide = () => {
    if (isPlaying) {
      setStatus('Stop your current session before starting the LINTS fitting guide.');
      return;
    }
    if (engineModeRef.current === 'guide') {
      void stopGuideTrial();
    }

    setSettings((prev) => ({ ...prev, therapyMethod: 'lints', diagnosticTone: false }));
    setShowLintsGuide(true);
    setLintsGuideStage('center');
    setCenterTrialIndex(0);
    setIntensityTrialIndex(0);
    setCenterRatings(LINTS_CENTER_SWEEP.map(() => 0));
    setIntensityRatings(LINTS_INTENSITY_SWEEP.map(() => 0));
    setGuideCenterOffset(-0.5);
    setGuideIntensityDbSl(2);
    setGuideTrialEndsAt(null);
    setGuideClockMs(Date.now());
    setStatus('LINTS guide: ready. Start the first 40-second center trial.');
  };

  const closeLintsGuide = async (message?: string) => {
    await stopGuideTrial();
    setShowLintsGuide(false);
    if (message) {
      setStatus(message);
    }
  };

  const setCurrentGuideRating = (rating: number) => {
    if (lintsGuideStage === 'center') {
      setCenterRatings((prev) => {
        const next = [...prev];
        next[centerTrialIndex] = rating;
        return next;
      });
      return;
    }

    if (lintsGuideStage === 'intensity') {
      setIntensityRatings((prev) => {
        const next = [...prev];
        next[intensityTrialIndex] = rating;
        return next;
      });
    }
  };

  const startGuideTrial = async () => {
    if (!showLintsGuide || lintsGuideStage === 'done') {
      return;
    }

    const center = lintsGuideStage === 'center' ? LINTS_CENTER_SWEEP[centerTrialIndex] : guideCenterOffset;
    const intensity = lintsGuideStage === 'center' ? 2 : LINTS_INTENSITY_SWEEP[intensityTrialIndex];

    if (guideTrialEndsAt) {
      await stopGuideTrial();
    }

    const trialSettings: TherapySettings = {
      ...settings,
      therapyMethod: 'lints',
      diagnosticTone: false,
      lintsCenterOffsetOctaves: center,
      lintsIntensityDbSl: intensity,
    };

    const label =
      lintsGuideStage === 'center'
        ? `LINTS guide: center ${signed(center, 1)} oct, intensity +2 dB SL`
        : `LINTS guide: center ${signed(guideCenterOffset, 1)} oct, intensity ${signed(intensity, 0)} dB SL`;

    const started = await startAudioEngine(trialSettings, 'guide', label);
    if (!started) {
      return;
    }

    const now = Date.now();
    setGuideClockMs(now);
    setGuideTrialEndsAt(now + LINTS_TRIAL_SECONDS * 1000);
  };

  const continueGuide = async () => {
    if (lintsGuideStage === 'done') {
      return;
    }

    if (guideTrialEndsAt) {
      await stopGuideTrial();
    }

    if (lintsGuideStage === 'center') {
      if ((centerRatings[centerTrialIndex] ?? 0) <= 0) {
        setStatus('LINTS guide: select a soothing score before continuing.');
        return;
      }

      if (centerTrialIndex < LINTS_CENTER_SWEEP.length - 1) {
        setCenterTrialIndex((prev) => prev + 1);
        setStatus('LINTS guide: move to the next center-frequency trial.');
        return;
      }

      const bestCenterIndex = pickBestIndex(LINTS_CENTER_SWEEP, centerRatings, 1);
      const bestCenter = LINTS_CENTER_SWEEP[bestCenterIndex];
      setGuideCenterOffset(bestCenter);
      setIntensityTrialIndex(0);
      setIntensityRatings(LINTS_INTENSITY_SWEEP.map(() => 0));
      setLintsGuideStage('intensity');
      setStatus(
        `LINTS guide: best center is ${signed(bestCenter, 1)} oct. Now test loudness levels.`
      );
      return;
    }

    if ((intensityRatings[intensityTrialIndex] ?? 0) <= 0) {
      setStatus('LINTS guide: select a soothing score before continuing.');
      return;
    }

    if (intensityTrialIndex < LINTS_INTENSITY_SWEEP.length - 1) {
      setIntensityTrialIndex((prev) => prev + 1);
      setStatus('LINTS guide: move to the next intensity trial.');
      return;
    }

    const bestIntensityIndex = pickBestIndex(LINTS_INTENSITY_SWEEP, intensityRatings, 3);
    const bestIntensity = LINTS_INTENSITY_SWEEP[bestIntensityIndex];
    setGuideIntensityDbSl(bestIntensity);
    setLintsGuideStage('done');
    setSettings((prev) => ({
      ...prev,
      therapyMethod: 'lints',
      lintsCenterOffsetOctaves: guideCenterOffset,
      lintsIntensityDbSl: bestIntensity,
      diagnosticTone: false,
    }));
    setStatus(
      `LINTS guide complete: center ${signed(guideCenterOffset, 1)} oct, intensity ${signed(bestIntensity, 0)} dB SL applied.`
    );
  };

  const startSession = async () => {
    if (isPlaying) {
      return;
    }
    if (showLintsGuide) {
      setStatus('Close the LINTS guide before starting a full session.');
      return;
    }
    const methodLabel = settings.therapyMethod === 'lints' ? 'LINTS' : 'de-correlation';
    const started = await startAudioEngine(settings, 'session', `Audio engine: ${methodLabel}`);
    if (!started) {
      return;
    }

    if (settings.diagnosticTone) {
      setStatus(Platform.OS === 'web' ? 'Audio engine: 440 Hz test tone' : 'Audio engine: 440 Hz test tone (native)');
    }
    startMsRef.current = Date.now();
    setClockMs(Date.now());
    setIsPlaying(true);

    if (Platform.OS !== 'web' && nativeDecorrEngine.available) {
      setTimeout(async () => {
        const state = await nativeDecorrEngine.debugState();
        if (!state) {
          return;
        }
        const renderedFrames = typeof state.renderedFrames === 'number' ? state.renderedFrames : 0;
        if (renderedFrames <= 0) {
          setStatus('Audio engine: started, but render callback is idle');
        }
      }, 1000);
    }
  };

  const stopSession = async () => {
    if (engineModeRef.current !== 'none') {
      await stopAudioEngine();
    }
    setGuideTrialEndsAt(null);

    startMsRef.current = null;
    setIsPlaying(false);
    setAccruedMs(0);
    setClockMs(Date.now());
    setStatus('Audio engine: stopped');
  };

  const guideCenterCandidate =
    lintsGuideStage === 'center' ? LINTS_CENTER_SWEEP[centerTrialIndex] : guideCenterOffset;
  const guideIntensityCandidate =
    lintsGuideStage === 'center' ? 2 : LINTS_INTENSITY_SWEEP[intensityTrialIndex];
  const guideCurrentRating =
    lintsGuideStage === 'center'
      ? centerRatings[centerTrialIndex] ?? 0
      : lintsGuideStage === 'intensity'
        ? intensityRatings[intensityTrialIndex] ?? 0
        : 0;

  return (
    <View style={styles.screen}>
      <View style={styles.background} pointerEvents="none">
        <View style={[styles.orb, styles.orbA]} />
        <View style={[styles.orb, styles.orbB]} />
        <View style={[styles.orb, styles.orbC]} />
      </View>

      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.heroCard}>
          <Text style={styles.eyebrow}>Daily sound therapy</Text>
          <Text style={styles.heroTitle}>Tinnitus Sound Therapy</Text>
          <Text style={styles.heroSub}>
            A research-inspired listening tool with two protocols: cross-frequency de-correlation and
            LINTS (low-intensity narrowband noise). Use headphones and keep volume comfortable.
          </Text>
        </View>

        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardHeaderText}>
              <Text style={styles.cardTitle}>Session</Text>
              <Text style={styles.muted}>Track today&apos;s listening time.</Text>
            </View>
            <Text style={styles.statusPill}>{status}</Text>
          </View>

          <View style={styles.timerRow}>
            <Text style={styles.elapsed}>{formatTime(elapsedMs)}</Text>
            <Text style={styles.target}>of {formatTime(targetMs)}</Text>
          </View>

          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
          </View>

          <View style={[styles.controlWrap, isWide && styles.controlWrapWide]}>
            <View style={styles.controlFull}>
              <View style={styles.buttonRow}>
                <Pressable onPress={startSession} style={[styles.actionButton, styles.primaryButton]}>
                  <Text style={styles.primaryButtonText}>Start</Text>
                </Pressable>
                <Pressable onPress={stopSession} style={[styles.actionButton, styles.ghostButton]}>
                  <Text style={styles.ghostButtonText}>Stop</Text>
                </Pressable>
              </View>

              <View style={styles.modeRow}>
                <Text style={styles.fieldLabel}>Output mode</Text>
                <SegmentedControl
                  value={settings.diagnosticTone ? 'test' : 'therapy'}
                  onChange={(value) => applySetting('diagnosticTone', value === 'test')}
                  options={[
                    { value: 'therapy', label: 'Therapy DSP' },
                    { value: 'test', label: '440 Hz test' },
                  ]}
                />
              </View>
            </View>

            <View style={styles.controlFull}>
              <NumberField
                label="Session length (minutes)"
                min={5}
                max={120}
                step={5}
                value={settings.sessionMinutes}
                onChange={(value) => applySetting('sessionMinutes', value)}
              />
            </View>
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardHeaderText}>
              <Text style={styles.cardTitle}>Sound settings</Text>
              <Text style={styles.muted}>Choose either de-correlation or LINTS narrowband-noise therapy.</Text>
            </View>
            <Pressable onPress={() => void resetSettings()} style={styles.guideGhostButton}>
              <Text style={styles.guideGhostButtonText}>Reset defaults</Text>
            </Pressable>
          </View>

          <View style={[styles.fieldsGrid, isWide && styles.fieldsGridWide]}>
            <View style={styles.fieldCell}>
              <Text style={styles.fieldLabel}>Therapy method</Text>
              <SegmentedControl
                value={settings.therapyMethod}
                onChange={(value) => applySetting('therapyMethod', value)}
                options={[
                  { value: 'decorr', label: 'De-correlation' },
                  { value: 'lints', label: 'LINTS noise' },
                ]}
              />
            </View>

            <View style={styles.fieldCell}>
              <NumberField
                label="Tinnitus frequency (Hz)"
                min={1000}
                max={14000}
                step={50}
                value={settings.tinnitusFreq}
                onChange={(value) => applySetting('tinnitusFreq', value)}
                formatValue={(value) => `${Math.round(value)} Hz`}
              />
            </View>

            <View style={styles.fieldCell}>
              <Text style={styles.fieldLabel}>Side</Text>
              <SegmentedControl
                value={settings.side}
                onChange={(value) => applySetting('side', value)}
                options={[
                  { value: 'both', label: 'Both' },
                  { value: 'left', label: 'Left only' },
                  { value: 'right', label: 'Right only' },
                ]}
              />
            </View>

            <View style={styles.fieldCell}>
              <NumberField
                label="Volume"
                min={0}
                max={100}
                step={1}
                value={settings.volume}
                onChange={(value) => applySetting('volume', value)}
                formatValue={(value) => `${Math.round(value)}%`}
              />
            </View>
          </View>

          {settings.therapyMethod === 'decorr' ? (
            <View style={[styles.fieldsGrid, isWide && styles.fieldsGridWide]}>
              <View style={styles.fieldCell}>
                <Text style={styles.fieldLabel}>Modulation type</Text>
                <SegmentedControl
                  value={settings.modType}
                  onChange={(value) => applySetting('modType', value)}
                  options={[
                    { value: 'am', label: 'Amplitude (Eq. 2)' },
                    { value: 'pm', label: 'Phase (Eq. 3)' },
                  ]}
                />
              </View>

              <View style={styles.fieldCell}>
                <NumberField
                  label="Modulation depth (d)"
                  min={0}
                  max={1}
                  step={0.05}
                  value={settings.modDepth}
                  onChange={(value) => applySetting('modDepth', value)}
                  formatValue={(value) => value.toFixed(2)}
                />
              </View>

              <View style={styles.fieldCell}>
                <Text style={styles.fieldLabel}>Spectral profile</Text>
                <SegmentedControl
                  value={settings.spectralProfile}
                  onChange={(value) => applySetting('spectralProfile', value)}
                  options={[
                    { value: 'flat', label: 'Standard (Flat)' },
                    { value: 'pink', label: 'Natural (1/f Pink)' },
                  ]}
                />
              </View>
            </View>
          ) : (
            <View style={[styles.fieldsGrid, isWide && styles.fieldsGridWide]}>
              <View style={styles.fieldCell}>
                <NumberField
                  label="Center offset from tinnitus (octaves)"
                  min={-1}
                  max={1}
                  step={0.25}
                  value={settings.lintsCenterOffsetOctaves}
                  onChange={(value) => applySetting('lintsCenterOffsetOctaves', value)}
                  formatValue={(value) => value.toFixed(2)}
                />
              </View>

              <View style={styles.fieldCell}>
                <NumberField
                  label="Noise bandwidth (octaves)"
                  min={0.25}
                  max={2.5}
                  step={0.25}
                  value={settings.lintsBandwidthOctaves}
                  onChange={(value) => applySetting('lintsBandwidthOctaves', value)}
                  formatValue={(value) => value.toFixed(2)}
                />
              </View>

              <View style={styles.fieldCell}>
                <NumberField
                  label="Intensity (dB SL)"
                  min={-4}
                  max={6}
                  step={1}
                  value={settings.lintsIntensityDbSl}
                  onChange={(value) => applySetting('lintsIntensityDbSl', value)}
                  formatValue={(value) => `${value.toFixed(0)} dB`}
                />
              </View>
            </View>
          )}

          {settings.therapyMethod === 'lints' ? (
            <View style={styles.guideWrap}>
              <View style={styles.guideHeaderRow}>
                <View style={styles.cardHeaderText}>
                  <Text style={styles.guideTitle}>LINTS fitting guide</Text>
                  <Text style={styles.muted}>
                    Guided fitting: 40-second trials, then rate soothing effect (1-5).
                  </Text>
                </View>
                {showLintsGuide ? (
                  <Pressable onPress={() => void closeLintsGuide('LINTS guide closed.')} style={styles.guideGhostButton}>
                    <Text style={styles.guideGhostButtonText}>Close</Text>
                  </Pressable>
                ) : (
                  <Pressable onPress={openLintsGuide} style={styles.guidePrimaryButton}>
                    <Text style={styles.guidePrimaryButtonText}>Start guide</Text>
                  </Pressable>
                )}
              </View>

              {showLintsGuide ? (
                <View style={styles.guideBody}>
                  {lintsGuideStage === 'done' ? (
                    <View style={styles.guideResult}>
                      <Text style={styles.guideStage}>Guide complete</Text>
                      <Text style={styles.muted}>
                        Recommended center: {signed(guideCenterOffset, 1)} oct, intensity:{' '}
                        {signed(guideIntensityDbSl, 0)} dB SL.
                      </Text>
                      <View style={styles.buttonRow}>
                        <Pressable
                          onPress={() =>
                            void closeLintsGuide(
                              `LINTS guide applied: center ${signed(guideCenterOffset, 1)} oct, intensity ${signed(guideIntensityDbSl, 0)} dB SL.`
                            )
                          }
                          style={[styles.actionButton, styles.primaryButton]}>
                          <Text style={styles.primaryButtonText}>Use and close</Text>
                        </Pressable>
                        <Pressable onPress={openLintsGuide} style={[styles.actionButton, styles.ghostButton]}>
                          <Text style={styles.ghostButtonText}>Run again</Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <>
                      <Text style={styles.guideStage}>
                        Step {lintsGuideStage === 'center' ? '1/2 (Center)' : '2/2 (Intensity)'}
                      </Text>
                      <Text style={styles.muted}>
                        Trial {lintsGuideStage === 'center' ? centerTrialIndex + 1 : intensityTrialIndex + 1} of{' '}
                        {lintsGuideStage === 'center' ? LINTS_CENTER_SWEEP.length : LINTS_INTENSITY_SWEEP.length}
                      </Text>
                      <Text style={styles.noteItem}>
                        Center {signed(guideCenterCandidate, 1)} oct, intensity {signed(guideIntensityCandidate, 0)} dB
                        SL.
                      </Text>
                      <Text style={styles.muted}>
                        {guideTrialEndsAt ? `Trial running: ${guideSecondsLeft}s remaining` : 'Play trial, then score soothing effect.'}
                      </Text>

                      <View style={styles.ratingRow}>
                        {LINTS_RATING_OPTIONS.map((option) => (
                          <Pressable
                            key={option}
                            onPress={() => setCurrentGuideRating(option)}
                            style={[
                              styles.ratingButton,
                              guideCurrentRating === option && styles.ratingButtonActive,
                            ]}>
                            <Text
                              style={[
                                styles.ratingLabel,
                                guideCurrentRating === option && styles.ratingLabelActive,
                              ]}>
                              {option}
                            </Text>
                          </Pressable>
                        ))}
                      </View>

                      <View style={styles.buttonRow}>
                        <Pressable onPress={() => void startGuideTrial()} style={[styles.actionButton, styles.primaryButton]}>
                          <Text style={styles.primaryButtonText}>Play 40s trial</Text>
                        </Pressable>
                        <Pressable onPress={() => void stopGuideTrial('LINTS guide: trial stopped.')} style={[styles.actionButton, styles.ghostButton]}>
                          <Text style={styles.ghostButtonText}>Stop trial</Text>
                        </Pressable>
                        <Pressable onPress={() => void continueGuide()} style={[styles.actionButton, styles.guideGhostButton]}>
                          <Text style={styles.guideGhostButtonText}>Save rating and continue</Text>
                        </Pressable>
                      </View>
                    </>
                  )}
                </View>
              ) : (
                <Text style={styles.muted}>
                  This walkthrough helps pick center offset and intensity using the trial method from LINTS studies.
                </Text>
              )}
            </View>
          ) : null}

          <View style={styles.advancedWrap}>
            <Pressable style={styles.advancedHeader} onPress={() => setShowAdvanced((prev) => !prev)}>
              <Text style={styles.advancedTitle}>
                {settings.therapyMethod === 'decorr'
                  ? 'Advanced de-correlation controls (Eq. 5: S(t) = mu + r sin(p + 2pi nu t))'
                  : 'LINTS advanced controls (optional amplitude modulation)'}
              </Text>
              <Text style={styles.advancedToggle}>{showAdvanced ? 'Hide' : 'Show'}</Text>
            </Pressable>

            {showAdvanced ? (
              settings.therapyMethod === 'decorr' ? (
                <View style={[styles.fieldsGrid, isWide && styles.fieldsGridWide]}>
                  <View style={styles.fieldCell}>
                    <NumberField
                      label="SMR mean mu (cycles/octave)"
                      min={1}
                      max={8}
                      step={0.5}
                      value={settings.smrMean}
                      onChange={(value) => applySetting('smrMean', value)}
                      formatValue={(value) => value.toFixed(1)}
                    />
                  </View>

                  <View style={styles.fieldCell}>
                    <NumberField
                      label="SMR variability r"
                      min={0}
                      max={5}
                      step={0.5}
                      value={settings.smrVariability}
                      onChange={(value) => applySetting('smrVariability', value)}
                      formatValue={(value) => value.toFixed(1)}
                    />
                  </View>

                  <View style={styles.fieldCell}>
                    <NumberField
                      label="SMR rate of change nu (Hz)"
                      min={0.05}
                      max={0.5}
                      step={0.025}
                      value={settings.smrRateOfChange}
                      onChange={(value) => applySetting('smrRateOfChange', value)}
                      formatValue={(value) => value.toFixed(3)}
                    />
                  </View>

                  <View style={styles.fieldCell}>
                    <NumberField
                      label="Temporal mod rate omega (Hz)"
                      min={0.5}
                      max={2}
                      step={0.1}
                      value={settings.temporalModRate}
                      onChange={(value) => applySetting('temporalModRate', value)}
                      formatValue={(value) => value.toFixed(1)}
                    />
                  </View>
                </View>
              ) : (
                <View style={[styles.fieldsGrid, isWide && styles.fieldsGridWide]}>
                  <View style={styles.fieldCell}>
                    <NumberField
                      label="LINTS AM depth (0-1)"
                      min={0}
                      max={1}
                      step={0.05}
                      value={settings.lintsAmplitudeModDepth}
                      onChange={(value) => applySetting('lintsAmplitudeModDepth', value)}
                      formatValue={(value) => value.toFixed(2)}
                    />
                  </View>

                  <View style={styles.fieldCell}>
                    <NumberField
                      label="LINTS AM rate (Hz)"
                      min={0.1}
                      max={100}
                      step={1}
                      value={settings.lintsAmplitudeModRate}
                      onChange={(value) => applySetting('lintsAmplitudeModRate', value)}
                      formatValue={(value) => value.toFixed(1)}
                    />
                  </View>
                </View>
              )
            ) : null}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Notes and safety</Text>
          <Text style={styles.noteItem}>• This is a research-inspired tool, not a medical device.</Text>
          <Text style={styles.noteItem}>• Stop immediately if listening feels uncomfortable.</Text>
          <Text style={styles.noteItem}>
            • Keep volume low and comfortable. Headphones are recommended for side-specific playback.
          </Text>
          <Text style={styles.noteItem}>
            • Daily use in studies was around 60 minutes, with individual adjustment.
          </Text>
          <Text style={styles.noteItem}>
            • LINTS studies used narrowband noise near hearing threshold with personalized fitting.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const colors = {
  bg: '#f6f2eb',
  surface: 'rgba(255, 255, 255, 0.88)',
  surfaceStrong: 'rgba(255, 255, 255, 0.97)',
  text: '#1b1a17',
  muted: '#5f5a51',
  primary: '#0b6f6a',
  primaryDark: '#054743',
  accent: '#d96b4c',
  border: 'rgba(27, 26, 23, 0.08)',
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  background: {
    ...StyleSheet.absoluteFillObject,
  },
  orb: {
    position: 'absolute',
    width: 360,
    height: 360,
    borderRadius: 999,
    opacity: 0.7,
  },
  orbA: {
    backgroundColor: '#f7c5b0',
    top: -120,
    left: -120,
  },
  orbB: {
    backgroundColor: '#b5ead7',
    top: '28%',
    right: -130,
  },
  orbC: {
    backgroundColor: '#f2df91',
    bottom: -140,
    left: '20%',
  },
  container: {
    width: '100%',
    maxWidth: 1100,
    alignSelf: 'center',
    paddingHorizontal: 20,
    paddingTop: 28,
    paddingBottom: 80,
    gap: 20,
  },
  heroCard: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceStrong,
    padding: 24,
  },
  eyebrow: {
    textTransform: 'uppercase',
    letterSpacing: 3,
    fontSize: 11,
    color: colors.primary,
    marginBottom: 10,
    fontWeight: '700',
  },
  heroTitle: {
    fontSize: 38,
    lineHeight: 42,
    color: colors.text,
    marginBottom: 12,
    fontFamily: Platform.select({ ios: 'Georgia', android: 'serif', default: 'serif' }),
    fontWeight: '700',
  },
  heroSub: {
    color: colors.muted,
    fontSize: 16,
    lineHeight: 24,
    maxWidth: 780,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    padding: 20,
    gap: 14,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  cardHeaderText: {
    gap: 4,
    flexShrink: 1,
  },
  cardTitle: {
    fontSize: 28,
    color: colors.text,
    fontFamily: Platform.select({ ios: 'Georgia', android: 'serif', default: 'serif' }),
    fontWeight: '700',
  },
  muted: {
    color: colors.muted,
    fontSize: 14,
    lineHeight: 20,
  },
  statusPill: {
    color: colors.primaryDark,
    backgroundColor: 'rgba(11, 111, 106, 0.12)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  timerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 12,
  },
  elapsed: {
    fontSize: 46,
    lineHeight: 50,
    color: colors.text,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  target: {
    color: colors.muted,
    fontSize: 18,
    marginBottom: 8,
  },
  progressTrack: {
    height: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(11, 111, 106, 0.12)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.primary,
  },
  controlWrap: {
    gap: 12,
  },
  controlWrapWide: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  controlFull: {
    flex: 1,
  },
  modeRow: {
    gap: 8,
    marginTop: 12,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 10,
    flexWrap: 'wrap',
  },
  actionButton: {
    borderRadius: 999,
    paddingVertical: 12,
    paddingHorizontal: 24,
    minWidth: 120,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButton: {
    backgroundColor: colors.primary,
  },
  ghostButton: {
    borderWidth: 1,
    borderColor: 'rgba(11, 111, 106, 0.3)',
    backgroundColor: 'transparent',
  },
  primaryButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  ghostButtonText: {
    color: colors.primaryDark,
    fontSize: 16,
    fontWeight: '700',
  },
  fieldsGrid: {
    gap: 12,
  },
  fieldsGridWide: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  fieldCell: {
    flexGrow: 1,
    minWidth: 260,
    gap: 8,
  },
  field: {
    gap: 8,
  },
  fieldHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  fieldLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  fieldValue: {
    color: colors.muted,
    fontSize: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepButton: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(27, 26, 23, 0.12)',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#fff',
  },
  stepButtonText: {
    color: colors.primaryDark,
    fontSize: 22,
    lineHeight: 24,
  },
  input: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(27, 26, 23, 0.12)',
    paddingHorizontal: 12,
    color: colors.text,
    backgroundColor: '#fff',
    fontSize: 15,
  },
  segmentedRoot: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: 'rgba(27, 26, 23, 0.12)',
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#fff',
  },
  segmentedButton: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 10,
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: 44,
  },
  segmentedButtonActive: {
    backgroundColor: 'rgba(11, 111, 106, 0.12)',
  },
  segmentedLabel: {
    color: colors.primaryDark,
    fontSize: 12,
    textAlign: 'center',
    fontWeight: '500',
  },
  segmentedLabelActive: {
    fontWeight: '700',
  },
  advancedWrap: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 14,
    gap: 10,
  },
  advancedHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  advancedTitle: {
    color: colors.primaryDark,
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  advancedToggle: {
    color: colors.primary,
    fontWeight: '700',
    fontSize: 13,
  },
  guideWrap: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 14,
    gap: 10,
  },
  guideHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    alignItems: 'flex-start',
  },
  guideTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  guideBody: {
    gap: 10,
  },
  guideStage: {
    color: colors.primaryDark,
    fontSize: 15,
    fontWeight: '700',
  },
  guideResult: {
    gap: 10,
  },
  guidePrimaryButton: {
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 9,
    backgroundColor: colors.primary,
  },
  guidePrimaryButtonText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  guideGhostButton: {
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderWidth: 1,
    borderColor: 'rgba(11, 111, 106, 0.3)',
    backgroundColor: 'transparent',
  },
  guideGhostButtonText: {
    color: colors.primaryDark,
    fontSize: 13,
    fontWeight: '700',
  },
  ratingRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  ratingButton: {
    width: 40,
    height: 40,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(27, 26, 23, 0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
  },
  ratingButtonActive: {
    backgroundColor: 'rgba(11, 111, 106, 0.12)',
    borderColor: 'rgba(11, 111, 106, 0.5)',
  },
  ratingLabel: {
    color: colors.primaryDark,
    fontSize: 14,
    fontWeight: '600',
  },
  ratingLabelActive: {
    fontWeight: '800',
  },
  noteItem: {
    color: colors.muted,
    fontSize: 15,
    lineHeight: 22,
  },
});
