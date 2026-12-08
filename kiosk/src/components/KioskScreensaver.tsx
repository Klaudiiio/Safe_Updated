import { LinearGradient } from 'expo-linear-gradient';
import { Phone, Thermometer, Hand } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { CLINIC_CONTACTS } from '../constants/clinicContacts';
import { formatClock } from './HeaderTelemetry';

interface KioskScreensaverProps {
  visible: boolean;
  temperature: number | null;
  onWake: () => void;
}

/** How long each hotline stays in the large spotlight card. */
const SPOTLIGHT_MS = 5000;

const DATE_FORMAT = new Intl.DateTimeFormat('en-PH', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});

type HotlineNumber = { label: string | null; number: string };

function toNumbers(numbers: (string | { label: string; number: string })[]): HotlineNumber[] {
  return numbers.map((entry) =>
    typeof entry === 'string' ? { label: null, number: entry } : { label: entry.label, number: entry.number },
  );
}

/**
 * Full-screen idle screen for the kiosk dashboard: a large clock, the temperature,
 * and the emergency hotlines, with one hotline at a time in a fading spotlight card.
 * Any touch closes it.
 */
export default function KioskScreensaver({ visible, temperature, onWake }: KioskScreensaverProps) {
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const scale = Math.min(1.5, Math.max(0.85, Math.min(width, height) / 600));

  // Only real numbers (skip placeholders like 09xxxxxxxxx).
  const hotlines = useMemo(
    () =>
      CLINIC_CONTACTS.map((contact) => ({
        ...contact,
        numbers: toNumbers(contact.numbers).filter((n) => !/x/i.test(n.number)),
      })).filter((contact) => contact.numbers.length > 0),
    [],
  );

  const [now, setNow] = useState(() => new Date());
  const [spotlight, setSpotlight] = useState(0);
  const fade = useRef(new Animated.Value(1)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const drift = useRef(new Animated.Value(0)).current;

  // Clock.
  useEffect(() => {
    if (!visible) return;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [visible]);

  // Spotlight: fade out, switch hotline, fade back in.
  useEffect(() => {
    if (!visible || hotlines.length === 0) return;
    setSpotlight(0);
    fade.setValue(1);
    const timer = setInterval(() => {
      Animated.timing(fade, { toValue: 0, duration: 400, useNativeDriver: true }).start(() => {
        setSpotlight((current) => (current + 1) % hotlines.length);
        Animated.timing(fade, { toValue: 1, duration: 500, useNativeDriver: true }).start();
      });
    }, SPOTLIGHT_MS);
    return () => clearInterval(timer);
  }, [visible, hotlines.length, fade]);

  // Gentle pulse on the "touch" prompt and a slow drift of the whole layout,
  // so nothing stays in exactly the same place on the screen for hours.
  useEffect(() => {
    if (!visible) return;
    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 1200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    const driftLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(drift, { toValue: 1, duration: 30000, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(drift, { toValue: 0, duration: 30000, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    pulseLoop.start();
    driftLoop.start();
    return () => {
      pulseLoop.stop();
      driftLoop.stop();
    };
  }, [visible, pulse, drift]);

  const { time } = formatClock(now);
  const current = hotlines[spotlight % Math.max(hotlines.length, 1)];
  const driftY = drift.interpolate({ inputRange: [0, 1], outputRange: [-8, 8] });
  const pulseOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  const pulseScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.04] });

  const spotlightCard = current ? (
    <Animated.View
      style={[
        styles.spotlight,
        {
          opacity: fade,
          transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
        },
      ]}
    >
      <Text style={[styles.spotlightEyebrow, { fontSize: 13 * scale }]}>EMERGENCY HOTLINE</Text>
      <Text style={[styles.spotlightName, { fontSize: 26 * scale }]} numberOfLines={2}>
        {current.name}
      </Text>
      {current.details ? (
        <Text style={[styles.spotlightDetails, { fontSize: 14 * scale }]}>{current.details}</Text>
      ) : null}
      <View style={styles.spotlightNumbers}>
        {current.numbers.map((n) => (
          <View key={n.number} style={styles.spotlightNumberRow}>
            {n.label ? (
              <Text style={[styles.networkTag, { fontSize: 13 * scale }]}>{n.label}</Text>
            ) : (
              <Phone color="#fca5a5" size={26 * scale} />
            )}
            <Text style={[styles.spotlightNumber, { fontSize: 40 * scale }]}>{n.number}</Text>
          </View>
        ))}
      </View>
      <View style={styles.dots}>
        {hotlines.map((h, i) => (
          <View key={h.name} style={[styles.dot, i === spotlight && styles.dotActive]} />
        ))}
      </View>
    </Animated.View>
  ) : null;

  const allHotlines = (
    <View style={styles.list}>
      {hotlines.map((contact, index) => (
        <View
          key={contact.name}
          style={[styles.listRow, index === spotlight && styles.listRowActive]}
        >
          <Text style={[styles.listName, { fontSize: 14 * scale }]} numberOfLines={1}>
            {contact.name}
          </Text>
          <View style={styles.listNumbers}>
            {contact.numbers.map((n) => (
              <Text key={n.number} style={[styles.listNumber, { fontSize: 15 * scale }]}>
                {n.label ? <Text style={styles.listTag}>{n.label} </Text> : null}
                {n.number}
              </Text>
            ))}
          </View>
        </View>
      ))}
    </View>
  );

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onWake} statusBarTranslucent>
      <Pressable style={styles.flex} onPress={onWake} accessibilityLabel="Touch to use the kiosk">
        <LinearGradient colors={['#0b0820', '#151130', '#1e1747']} style={styles.flex}>
          <Animated.View
            style={[styles.content, landscape && styles.contentLandscape, { transform: [{ translateY: driftY }] }]}
          >
            {/* Clock, date, temperature */}
            <View style={[styles.clockColumn, landscape && styles.columnLandscape]}>
              <Image
                source={require('../../assets/safe-logo.png')}
                style={{ width: 64 * scale, height: 64 * scale }}
                resizeMode="contain"
              />
              <Text style={[styles.time, { fontSize: 88 * scale }]}>{time}</Text>
              <Text style={[styles.date, { fontSize: 18 * scale }]}>{DATE_FORMAT.format(now)}</Text>
              <View style={styles.tempPill}>
                <Thermometer color="#7dd3fc" size={22 * scale} />
                <Text style={[styles.tempText, { fontSize: 22 * scale }]}>
                  {temperature !== null ? `${temperature}°C` : '—'}
                </Text>
                <Text style={[styles.tempLabel, { fontSize: 12 * scale }]}>CAMPUS TEMPERATURE</Text>
              </View>
              {landscape && allHotlines}
            </View>

            {/* Hotlines */}
            <View style={[styles.hotlineColumn, landscape && styles.columnLandscape]}>
              {spotlightCard}
              {!landscape && allHotlines}
            </View>
          </Animated.View>

          <Animated.View style={[styles.touchPrompt, { opacity: pulseOpacity, transform: [{ scale: pulseScale }] }]}>
            <Hand color="#c7d2fe" size={20 * scale} />
            <Text style={[styles.touchText, { fontSize: 16 * scale }]}>Touch anywhere to report an emergency</Text>
          </Animated.View>
        </LinearGradient>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flex: 1, paddingHorizontal: 28, paddingTop: 36, gap: 24, justifyContent: 'center' },
  contentLandscape: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 40, gap: 40 },
  columnLandscape: { flex: 1 },
  clockColumn: { alignItems: 'center', gap: 6 },
  hotlineColumn: { gap: 16 },
  time: { color: '#ffffff', fontWeight: '900', letterSpacing: 1, fontVariant: ['tabular-nums'] },
  date: { color: '#c7d2fe', fontWeight: '600' },
  tempPill: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(125, 211, 252, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(125, 211, 252, 0.35)',
  },
  tempText: { color: '#ffffff', fontWeight: '900' },
  tempLabel: { color: '#7dd3fc', fontWeight: '800', letterSpacing: 1.2 },
  spotlight: {
    borderRadius: 24,
    padding: 24,
    backgroundColor: 'rgba(220, 38, 38, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.55)',
  },
  spotlightEyebrow: { color: '#fca5a5', fontWeight: '900', letterSpacing: 2 },
  spotlightName: { color: '#ffffff', fontWeight: '900', marginTop: 6 },
  spotlightDetails: { color: '#fecaca', fontWeight: '600', marginTop: 2 },
  spotlightNumbers: { marginTop: 12, gap: 6 },
  spotlightNumberRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  spotlightNumber: { color: '#ffffff', fontWeight: '900', letterSpacing: 1, fontVariant: ['tabular-nums'] },
  networkTag: {
    minWidth: 64,
    textAlign: 'center',
    color: '#7f1d1d',
    backgroundColor: '#fecaca',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    fontWeight: '900',
    overflow: 'hidden',
  },
  dots: { flexDirection: 'row', gap: 6, marginTop: 16 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.25)' },
  dotActive: { width: 22, backgroundColor: '#fca5a5' },
  list: {
    marginTop: 16,
    alignSelf: 'stretch',
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 10,
  },
  listRowActive: { backgroundColor: 'rgba(248, 113, 113, 0.15)' },
  listName: { flex: 1, color: '#e2e8f0', fontWeight: '700' },
  listNumbers: { alignItems: 'flex-end' },
  listNumber: { color: '#ffffff', fontWeight: '800', fontVariant: ['tabular-nums'] },
  listTag: { color: '#fca5a5', fontWeight: '900' },
  touchPrompt: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 28,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  touchText: { color: '#c7d2fe', fontWeight: '700' },
});
