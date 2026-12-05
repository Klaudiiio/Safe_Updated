import { Redirect } from 'expo-router';
import { ShieldCheck, MapPin, Wifi } from 'lucide-react-native';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../../auth/AuthContext';

export default function KioskStatusScreen() {
  const { isKioskMode, kioskDevice, session } = useAuth();
  const insets = useSafeAreaInsets();

  if (!isKioskMode) return <Redirect href="/tabs/profile" />;

  return (
    <LinearGradient
      colors={['#F0F6FF', '#E0F2FE', '#BAE6FD']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.gradient}
    >
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: 22 + insets.top }]}>
        <Text style={styles.eyebrow}>SAFE:MEAS</Text>
        <Text style={styles.title}>Kiosk status</Text>
        <Text style={styles.subtitle}>This tablet is ready to submit campus incident reports.</Text>

        <View style={styles.card}>
          <View style={styles.iconBox}>
            <ShieldCheck color="#0284C7" size={28} />
          </View>
          <Text style={styles.deviceName}>{kioskDevice?.name || 'SAFE Kiosk'}</Text>
          <Text style={styles.deviceCode}>Device code: {kioskDevice?.code || 'Not configured'}</Text>
        </View>

        <View style={styles.card}>
          <View style={styles.detailRow}>
            <MapPin color="#0284C7" size={19} />
            <View>
              <Text style={styles.label}>Default reporting location</Text>
              <Text style={styles.value}>{kioskDevice?.location || 'Not configured'}</Text>
            </View>
          </View>
          <View style={styles.divider} />
          <View style={styles.detailRow}>
            <Wifi color="#0284C7" size={19} />
            <View>
              <Text style={styles.label}>Account service</Text>
              <Text style={styles.value}>{session ? 'Authenticated on this tablet' : 'Not configured'}</Text>
            </View>
          </View>
        </View>

        <Text style={styles.note}>
          Reports and history on this tablet belong to this kiosk device. No personal user profile is shown.
        </Text>
      </ScrollView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  gradient: { flex: 1 },
  content: { padding: 22, paddingBottom: 30 },
  eyebrow: { color: '#0284C7', fontSize: 12, fontWeight: '800', letterSpacing: 2 },
  title: { color: '#0F172A', fontSize: 28, fontWeight: '900', marginTop: 8 },
  subtitle: { color: '#475569', fontSize: 14, lineHeight: 21, marginTop: 6, marginBottom: 18 },
  card: {
    backgroundColor: '#FFFFFF',
    borderColor: '#BAE6FD',
    borderWidth: 1,
    borderRadius: 18,
    padding: 18,
    marginBottom: 14,
  },
  iconBox: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  deviceName: { color: '#0F172A', fontSize: 19, fontWeight: '800' },
  deviceCode: { color: '#64748B', fontSize: 13, marginTop: 4 },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  label: { color: '#64748B', fontSize: 12, fontWeight: '600' },
  value: { color: '#0F172A', fontSize: 14, fontWeight: '700', marginTop: 3 },
  divider: { height: 1, backgroundColor: '#E2E8F0', marginVertical: 16 },
  note: { color: '#475569', fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 4 },
});
