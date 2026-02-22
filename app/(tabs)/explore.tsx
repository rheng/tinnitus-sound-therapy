import { ScrollView, StyleSheet, Text, View } from 'react-native';

export default function ResearchScreen() {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.container}>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>Research basis</Text>
        <Text style={styles.title}>Cross-Frequency De-Correlation</Text>
        <Text style={styles.body}>
          The therapy model is based on Yukhnovich et al. (2025), where dynamic spectral-ripple
          modulation was used to reduce pathological synchrony near the tinnitus frequency.
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Core equations implemented</Text>
        <Text style={styles.bullet}>• Amplitude modulation: A(t) = 1 + d sin(2pi[omega t + F S(t)] + q)</Text>
        <Text style={styles.bullet}>• Phase modulation: psi(t) = pi(1 + d sin(2pi[omega t + F S(t)] + q))</Text>
        <Text style={styles.bullet}>• Time-varying SMR: S(t) = mu + r sin(p + 2pi nu t)</Text>
        <Text style={styles.bullet}>• Octave distance: F = log2(freq / tinnitusFreq)</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Safety notes</Text>
        <Text style={styles.bullet}>• This app is research-inspired and is not a medical device.</Text>
        <Text style={styles.bullet}>• Keep playback volume low and stop if uncomfortable.</Text>
        <Text style={styles.bullet}>• Headphones are recommended for side-specific playback.</Text>
        <Text style={styles.bullet}>• Consult a clinician for personalized tinnitus care.</Text>
      </View>
    </ScrollView>
  );
}

const colors = {
  bg: '#f6f2eb',
  surface: 'rgba(255, 255, 255, 0.9)',
  text: '#1b1a17',
  muted: '#5f5a51',
  primary: '#0b6f6a',
  border: 'rgba(27, 26, 23, 0.08)',
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  container: {
    paddingHorizontal: 20,
    paddingTop: 28,
    paddingBottom: 80,
    gap: 16,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 20,
    gap: 10,
  },
  eyebrow: {
    color: colors.primary,
    textTransform: 'uppercase',
    letterSpacing: 2,
    fontSize: 11,
    fontWeight: '700',
  },
  title: {
    fontSize: 32,
    lineHeight: 36,
    color: colors.text,
    fontWeight: '700',
  },
  sectionTitle: {
    fontSize: 22,
    lineHeight: 28,
    color: colors.text,
    fontWeight: '700',
  },
  body: {
    fontSize: 16,
    lineHeight: 24,
    color: colors.muted,
  },
  bullet: {
    fontSize: 15,
    lineHeight: 22,
    color: colors.muted,
  },
});
