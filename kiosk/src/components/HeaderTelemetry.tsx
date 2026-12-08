import { Clock, Thermometer } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

interface HeaderTelemetryProps {
  temperature: number | null;
  loading: boolean;
  /** Font/icon multiplier so the header grows with the kiosk screen. */
  scale?: number;
}

export function formatClock(date: Date): { time: string; seconds: string } {
  const hours24 = date.getHours();
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const period = hours24 < 12 ? 'AM' : 'PM';
  return {
    time: `${hours12}:${minutes} ${period}`,
    seconds: String(date.getSeconds()).padStart(2, '0'),
  };
}

/**
 * Temperature and live clock shown on the right side of the kiosk header.
 * It keeps its own one-second clock so the rest of the dashboard does not
 * re-render every second.
 */
export default function HeaderTelemetry({ temperature, loading, scale = 1 }: HeaderTelemetryProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const { time, seconds } = formatClock(now);
  const iconSize = Math.round(16 * scale);
  const valueSize = Math.round(15 * scale);
  const labelSize = Math.round(10 * scale);

  return (
    <View style={styles.row}>
      <View style={styles.item}>
        <Text style={[styles.label, { fontSize: labelSize }]}>TEMPERATURE</Text>
        <View style={styles.valueRow}>
          <Thermometer size={iconSize} color="#7dd3fc" />
          <Text style={[styles.value, { fontSize: valueSize }]}>
            {loading ? '…' : temperature !== null ? `${temperature}°C` : 'N/A'}
          </Text>
        </View>
      </View>
      <View style={styles.divider} />
      <View style={styles.item}>
        <Text style={[styles.label, { fontSize: labelSize }]}>TIME</Text>
        <View style={styles.valueRow}>
          <Clock size={iconSize} color="#7dd3fc" />
          <Text style={[styles.value, { fontSize: valueSize }]}>
            {time}{' '}
            <Text style={[styles.seconds, { fontSize: Math.round(11 * scale) }]}>{seconds}</Text>
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', marginRight: 16, gap: 14 },
  item: { alignItems: 'flex-end' },
  label: { color: '#94a3b8', fontWeight: '700', letterSpacing: 0.8, marginBottom: 2 },
  valueRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  value: { color: '#ffffff', fontWeight: '800' },
  seconds: { color: '#7dd3fc', fontWeight: '700' },
  divider: { width: 1, alignSelf: 'stretch', backgroundColor: 'rgba(148,163,184,0.35)' },
});
