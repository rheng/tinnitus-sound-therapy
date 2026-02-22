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

import { nativeDecorrEngine } from '@/lib/audio/native-decorr-engine';
import { TherapySettings, WebDecorrEngine } from '@/lib/audio/web-decorr-engine';

const STORAGE_KEY = 'tinnitus-settings-v2';

const DEFAULT_SETTINGS: TherapySettings = {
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
};

function formatTime(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function sanitizeSettings(value: unknown): TherapySettings {
  const raw = typeof value === 'object' && value ? (value as Partial<TherapySettings>) : {};

  return {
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

  const [isPlaying, setIsPlaying] = useState(false);
  const [accruedMs, setAccruedMs] = useState(0);
  const [clockMs, setClockMs] = useState(() => Date.now());

  const startMsRef = useRef<number | null>(null);
  const audioRef = useRef<WebDecorrEngine | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      setIsLoaded(true);
      return;
    }

    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        setSettings(sanitizeSettings(JSON.parse(raw)));
      }
    } catch {
      // Ignore corrupted local settings and use defaults.
    } finally {
      setIsLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!isLoaded || Platform.OS !== 'web') {
      return;
    }

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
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

  const applySetting = <K extends keyof TherapySettings>(key: K, value: TherapySettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const startSession = async () => {
    if (isPlaying) {
      return;
    }

    if (Platform.OS !== 'web') {
      if (!nativeDecorrEngine.available) {
        setStatus('Audio engine: native module unavailable (build a dev client, not Expo Go)');
        return;
      }
      try {
        await nativeDecorrEngine.start(settings);
      } catch {
        setStatus('Audio engine: native start failed');
        return;
      }
      setStatus('Audio engine: playing (native)');
    } else {
      if (!audioRef.current) {
        audioRef.current = new WebDecorrEngine();
      }

      if (!audioRef.current.supported) {
        setStatus('Audio engine: Web Audio API not supported in this browser');
        return;
      }

      try {
        await audioRef.current.start(settings);
      } catch {
        setStatus('Audio engine: error starting');
        return;
      }
      setStatus('Audio engine: playing');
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
    if (Platform.OS === 'web') {
      if (audioRef.current) {
        await audioRef.current.stop();
      }
    } else if (nativeDecorrEngine.available) {
      await nativeDecorrEngine.stop();
    }

    startMsRef.current = null;
    setIsPlaying(false);
    setAccruedMs(0);
    setClockMs(Date.now());
    setStatus('Audio engine: stopped');
  };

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
          <Text style={styles.heroTitle}>Cross-Frequency De-Correlation</Text>
          <Text style={styles.heroSub}>
            A research-inspired listening tool that applies dynamic spectral-ripple modulation around
            your tinnitus frequency. Use headphones and keep volume comfortable.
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
          <View style={styles.cardHeaderText}>
            <Text style={styles.cardTitle}>Sound settings</Text>
            <Text style={styles.muted}>Based on Yukhnovich et al. (2025) methodology.</Text>
          </View>

          <View style={[styles.fieldsGrid, isWide && styles.fieldsGridWide]}>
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

          <View style={styles.advancedWrap}>
            <Pressable style={styles.advancedHeader} onPress={() => setShowAdvanced((prev) => !prev)}>
              <Text style={styles.advancedTitle}>
                Advanced modulation controls (Eq. 5: S(t) = mu + r sin(p + 2pi nu t))
              </Text>
              <Text style={styles.advancedToggle}>{showAdvanced ? 'Hide' : 'Show'}</Text>
            </Pressable>

            {showAdvanced ? (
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
            • Daily use in the referenced study was around 60 minutes, with individual adjustment.
          </Text>
          <Text style={styles.noteItem}>• Parameters are based on Yukhnovich et al. (2025).</Text>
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
  noteItem: {
    color: colors.muted,
    fontSize: 15,
    lineHeight: 22,
  },
});
