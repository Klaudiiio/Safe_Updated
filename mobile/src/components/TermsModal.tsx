import { Ionicons } from '@expo/vector-icons';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

interface TermsModalProps {
  visible: boolean;
  /** Leave out to show the terms read-only (e.g. from the Profile tab). */
  onAccept?: () => void;
  onClose: () => void;
}

const TERMS: { title: string; body: string }[] = [
  {
    title: 'For use inside USTP-CDO only',
    body:
      'SAFE is for students and staff of USTP Cagayan de Oro, and it can only be used inside the USTP-CDO campus. ' +
      'Reports go to the campus clinic, which responds within the campus only. SAFE does not operate outside the school campus.',
  },
  {
    title: 'Emergencies outside the campus',
    body:
      'If you are outside the campus, do not use SAFE to ask for help. Call 911 (Oro Rescue) or the right emergency hotline instead.',
  },
  {
    title: 'Report truthfully',
    body:
      'Type the exact location of the emergency on campus (building, floor, room) and describe what happened honestly. ' +
      'False or prank reports take responders away from real emergencies and may lead to disciplinary action.',
  },
  {
    title: 'Your information',
    body:
      'Your name, ID number, course, phone number, reports and any photos you send are shared with the USTP-CDO clinic and SAFE administrators, ' +
      'and are used only to respond to and keep records of campus emergencies.',
  },
  {
    title: 'Earthquake alerts',
    body:
      'Earthquake information comes from PHIVOLCS and is shown for awareness only. Always follow instructions from campus officials and authorities.',
  },
];

/** Full Terms & Policy, with "I Agree" (login) or "Close" (read-only, from the Profile tab). */
export default function TermsModal({ visible, onAccept, onClose }: TermsModalProps) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>Terms & Policy</Text>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close" hitSlop={8}>
              <Ionicons name="close" size={24} color="#94a3b8" />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator
            persistentScrollbar
          >
            {TERMS.map((item, index) => (
              <View key={item.title} style={styles.item}>
                <Text style={styles.itemTitle}>
                  {index + 1}. {item.title}
                </Text>
                <Text style={styles.itemBody}>{item.body}</Text>
              </View>
            ))}
            {onAccept && (
              <Text style={styles.closing}>
                By tapping "I Agree", you confirm you have read these terms and will use SAFE only inside the USTP-CDO campus.
              </Text>
            )}
          </ScrollView>

          <TouchableOpacity
            style={styles.agreeButton}
            onPress={onAccept ?? onClose}
            accessibilityRole="button"
          >
            <Text style={styles.agreeText}>{onAccept ? 'I Agree' : 'Close'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(2, 6, 23, 0.8)', justifyContent: 'center', padding: 18 },
  sheet: {
    maxHeight: '88%',
    backgroundColor: '#161230',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#312e81',
    padding: 18,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  title: { color: '#ffffff', fontSize: 20, fontWeight: '900' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scrollContent: { paddingBottom: 6 },
  item: { marginBottom: 14 },
  itemTitle: { color: '#e0e7ff', fontSize: 14, fontWeight: '800', marginBottom: 4 },
  itemBody: { color: '#cbd5e1', fontSize: 13, lineHeight: 19 },
  closing: { color: '#94a3b8', fontSize: 12, lineHeight: 18, fontStyle: 'italic', marginTop: 2 },
  agreeButton: {
    marginTop: 12,
    backgroundColor: '#4f46e5',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  agreeText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
});
