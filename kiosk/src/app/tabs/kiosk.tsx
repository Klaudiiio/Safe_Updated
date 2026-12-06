import { Redirect } from 'expo-router';
import { ShieldCheck, MapPin, Wifi, Phone, Stethoscope } from 'lucide-react-native';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useAuth } from '../../auth/AuthContext';
import { CLINIC_CONTACTS } from '../../constants/clinicContacts';

export default function KioskStatusScreen() {
  const { isKioskMode, kioskDevice, session } = useAuth();
  const { width, height } = useWindowDimensions();
  // Landscape: status on the left, clinic contacts on the right, no scrolling.
  const landscape = width > height;

  if (!isKioskMode) return <Redirect href="/tabs/profile" />;

  const statusColumn = (
    <>
      <Text style={styles.eyebrow}>SAFE:MEAS</Text>
      <Text style={[styles.title, landscape && styles.titleCompact]}>Kiosk status</Text>
      <Text style={[styles.subtitle, landscape && styles.subtitleCompact]}>
        This tablet is ready to submit campus incident reports.
      </Text>

      <View style={[styles.card, landscape && styles.cardCompact]}>
        <View style={styles.deviceRow}>
          <View style={styles.iconBox}>
            <ShieldCheck color="#0284C7" size={26} />
          </View>
          <View style={styles.flexShrink}>
            <Text style={styles.deviceName}>{kioskDevice?.name || 'SAFE Kiosk'}</Text>
            <Text style={styles.deviceCode}>Device code: {kioskDevice?.code || 'Not configured'}</Text>
          </View>
        </View>
      </View>

      <View style={[styles.card, landscape && styles.cardCompact]}>
        <View style={styles.detailRow}>
          <MapPin color="#0284C7" size={19} />
          <View style={styles.flexShrink}>
            <Text style={styles.label}>Default reporting location</Text>
            <Text style={styles.value}>{kioskDevice?.location || 'Not configured'}</Text>
          </View>
        </View>
        <View style={[styles.divider, landscape && styles.dividerCompact]} />
        <View style={styles.detailRow}>
          <Wifi color="#0284C7" size={19} />
          <View style={styles.flexShrink}>
            <Text style={styles.label}>Account service</Text>
            <Text style={styles.value}>{session ? 'Authenticated on this tablet' : 'Not configured'}</Text>
          </View>
        </View>
      </View>
    </>
  );

  const contactsCard = (
    <View style={[styles.card, landscape && styles.cardCompact, landscape && styles.contactsCardLandscape]}>
      <View style={styles.contactsHeader}>
        <Stethoscope color="#DC2626" size={20} />
        <Text style={styles.contactsTitle}>Clinic & Emergency Hotlines</Text>
      </View>
      {CLINIC_CONTACTS.length === 0 ? (
        <Text style={styles.label}>Clinic contacts have not been added yet.</Text>
      ) : (
        <ScrollView style={styles.contactsList} contentContainerStyle={styles.contactsListContent}>
          {CLINIC_CONTACTS.map((contact, index) => (
            <View
              key={`${contact.name}-${index}`}
              style={[styles.contactRow, index > 0 && styles.contactRowBorder]}
            >
              <View style={styles.contactInfo}>
                <Text style={styles.contactName}>{contact.name}</Text>
                {contact.details ? <Text style={styles.contactDetails}>{contact.details}</Text> : null}
              </View>
              <View style={styles.contactNumbers}>
                {contact.numbers.map((entry) => {
                  const number = typeof entry === 'string' ? entry : entry.number;
                  const label = typeof entry === 'string' ? null : entry.label;
                  return (
                    <View key={number} style={styles.numberRow}>
                      {label ? (
                        <Text style={styles.numberLabel}>{label}</Text>
                      ) : (
                        <Phone color="#0284C7" size={15} />
                      )}
                      <Text style={styles.contactNumber} selectable>{number}</Text>
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );

  const note = (
    <Text style={styles.note}>
      Reports and history on this tablet belong to this kiosk device. No personal user profile is shown.
    </Text>
  );

  return (
    <LinearGradient
      colors={['#F0F6FF', '#E0F2FE', '#BAE6FD']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.gradient}
    >
      {landscape ? (
        <View style={styles.landscapeContent}>
          <View style={styles.columns}>
            <View style={styles.column}>{statusColumn}</View>
            <View style={styles.column}>{contactsCard}</View>
          </View>
          {note}
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          {statusColumn}
          {contactsCard}
          {note}
        </ScrollView>
      )}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  gradient: { flex: 1 },
  content: { padding: 22, paddingBottom: 30 },
  landscapeContent: { flex: 1, paddingHorizontal: 22, paddingTop: 14, paddingBottom: 10 },
  columns: { flex: 1, flexDirection: 'row', gap: 18 },
  column: { flex: 1, minWidth: 0 },
  flexShrink: { flexShrink: 1 },
  eyebrow: { color: '#0284C7', fontSize: 12, fontWeight: '800', letterSpacing: 2 },
  title: { color: '#000000', fontSize: 28, fontWeight: '900', marginTop: 8 },
  titleCompact: { fontSize: 24, marginTop: 4 },
  subtitle: { color: '#475569', fontSize: 14, lineHeight: 21, marginTop: 6, marginBottom: 18 },
  subtitleCompact: { marginTop: 2, marginBottom: 10 },
  card: {
    backgroundColor: '#FFFFFF',
    borderColor: '#BAE6FD',
    borderWidth: 1,
    borderRadius: 18,
    padding: 18,
    marginBottom: 14,
  },
  cardCompact: { padding: 14, marginBottom: 10 },
  contactsCardLandscape: { flex: 1, marginBottom: 0 },
  deviceRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceName: { color: '#000000', fontSize: 19, fontWeight: '800' },
  deviceCode: { color: '#64748B', fontSize: 13, marginTop: 2 },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  label: { color: '#64748B', fontSize: 12, fontWeight: '600' },
  value: { color: '#000000', fontSize: 14, fontWeight: '700', marginTop: 3 },
  divider: { height: 1, backgroundColor: '#E2E8F0', marginVertical: 16 },
  dividerCompact: { marginVertical: 10 },
  contactsHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  contactsTitle: { color: '#000000', fontSize: 18, fontWeight: '900' },
  contactsList: { flexGrow: 0 },
  contactsListContent: { paddingBottom: 2 },
  contactRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  contactRowBorder: { borderTopWidth: 1, borderTopColor: '#E2E8F0' },
  contactInfo: { flex: 1, minWidth: 0 },
  contactNumbers: { alignItems: 'flex-end' },
  contactName: { color: '#000000', fontSize: 15, fontWeight: '800' },
  numberRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  numberLabel: {
    minWidth: 46,
    textAlign: 'center',
    color: '#0369A1',
    backgroundColor: '#E0F2FE',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
    fontSize: 11,
    fontWeight: '800',
    overflow: 'hidden',
  },
  contactNumber: { color: '#0284C7', fontSize: 18, fontWeight: '800', letterSpacing: 0.3 },
  contactDetails: { color: '#64748B', fontSize: 12, marginTop: 1 },
  note: { color: '#475569', fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 8 },
});
