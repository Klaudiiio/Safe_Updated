import { Phone, PhoneCall, Siren, X } from 'lucide-react-native';
import { useMemo } from 'react';
import { Alert, Linking, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { EMERGENCY_HOTLINES } from '../constants/emergencyHotlines';

interface EmergencyHotlinesModalProps {
  visible: boolean;
  onClose: () => void;
}

/** Emergency hotlines near USTP-CDO; tapping a number opens the phone dialer. */
export default function EmergencyHotlinesModal({ visible, onClose }: EmergencyHotlinesModalProps) {
  // Hide placeholder numbers such as 09xxxxxxxxx.
  const hotlines = useMemo(
    () =>
      EMERGENCY_HOTLINES.map((hotline) => ({
        ...hotline,
        numbers: hotline.numbers
          .map((entry) =>
            typeof entry === 'string' ? { label: null as string | null, number: entry } : entry,
          )
          .filter((entry) => !/x/i.test(entry.number)),
      })).filter((hotline) => hotline.numbers.length > 0),
    [],
  );

  const call = (number: string) => {
    const dial = number.replace(/[^\d+]/g, '');
    Linking.openURL(`tel:${dial}`).catch(() => {
      Alert.alert('Cannot open dialer', `Please dial ${number} manually.`);
    });
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerTitle}>
              <Siren color="#DC2626" size={22} />
              <Text style={styles.title}>Emergency Hotlines</Text>
            </View>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close" hitSlop={8}>
              <X color="#64748B" size={22} />
            </TouchableOpacity>
          </View>
          <Text style={styles.subtitle}>Near USTP-CDO · tap a number to call</Text>

          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {hotlines.map((hotline, index) => (
              <View key={hotline.name} style={[styles.row, index > 0 && styles.rowBorder]}>
                <View style={styles.info}>
                  <Text style={styles.name}>{hotline.name}</Text>
                  {hotline.details ? <Text style={styles.details}>{hotline.details}</Text> : null}
                </View>
                <View style={styles.numbers}>
                  {hotline.numbers.map((entry) => (
                    <TouchableOpacity
                      key={entry.number}
                      style={styles.callButton}
                      onPress={() => call(entry.number)}
                      accessibilityRole="button"
                      accessibilityLabel={`Call ${hotline.name}${entry.label ? ` ${entry.label}` : ''} ${entry.number}`}
                    >
                      {entry.label ? (
                        <Text style={styles.tag}>{entry.label}</Text>
                      ) : (
                        <Phone color="#0284C7" size={14} />
                      )}
                      <Text style={styles.number}>{entry.number}</Text>
                      <PhoneCall color="#16A34A" size={14} />
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ))}
          </ScrollView>

          <Text style={styles.footnote}>
            Source: Cagayan de Oro City 24/7 emergency hotlines (cagayandeoro.gov.ph).
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.55)', justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '85%',
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 24,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { color: '#0F172A', fontSize: 19, fontWeight: '900' },
  subtitle: { color: '#64748B', fontSize: 12, marginTop: 4, marginBottom: 8 },
  list: { flexGrow: 0, flexShrink: 1 },
  listContent: { paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  rowBorder: { borderTopWidth: 1, borderTopColor: '#E2E8F0' },
  info: { flex: 1, minWidth: 0 },
  name: { color: '#0F172A', fontSize: 14, fontWeight: '800' },
  details: { color: '#64748B', fontSize: 12, marginTop: 1 },
  numbers: { alignItems: 'flex-end', gap: 6 },
  callButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
  },
  tag: {
    minWidth: 40,
    textAlign: 'center',
    color: '#0369A1',
    backgroundColor: '#E0F2FE',
    borderRadius: 6,
    paddingHorizontal: 5,
    fontSize: 10,
    fontWeight: '800',
    overflow: 'hidden',
  },
  number: { color: '#0284C7', fontSize: 15, fontWeight: '800' },
  footnote: { color: '#94A3B8', fontSize: 10, textAlign: 'center', marginTop: 8 },
});
