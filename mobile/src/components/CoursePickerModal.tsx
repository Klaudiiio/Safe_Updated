import { Ionicons } from '@expo/vector-icons';
import { Modal, SectionList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { USTP_PROGRAM_GROUPS } from '../constants/programs';

interface CoursePickerModalProps {
  visible: boolean;
  selected: string;
  onSelect: (course: string) => void;
  onClose: () => void;
}

const SECTIONS = USTP_PROGRAM_GROUPS.map((group) => ({
  title: group.college,
  data: group.programs,
}));

export default function CoursePickerModal({ visible, selected, onSelect, onClose }: CoursePickerModalProps) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>Select course / department</Text>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close">
              <Ionicons name="close" size={22} color="#000000" />
            </TouchableOpacity>
          </View>
          <SectionList
            sections={SECTIONS}
            keyExtractor={(item, index) => `${item}-${index}`}
            stickySectionHeadersEnabled={false}
            renderSectionHeader={({ section }) => (
              <Text style={styles.sectionTitle}>{section.title}</Text>
            )}
            renderItem={({ item }) => {
              const isSelected = item === selected;
              return (
                <TouchableOpacity
                  style={[styles.option, isSelected && styles.optionSelected]}
                  onPress={() => {
                    onSelect(item);
                    onClose();
                  }}
                >
                  <Text style={[styles.optionText, isSelected && styles.optionTextSelected]}>{item}</Text>
                  {isSelected && <Ionicons name="checkmark" size={18} color="#4F46E5" />}
                </TouchableOpacity>
              );
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#FFFFFF', borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingHorizontal: 20, paddingTop: 18, paddingBottom: 28, maxHeight: '80%',
  },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingBottom: 12, marginBottom: 4, borderBottomWidth: 1, borderBottomColor: '#F1F5F9',
  },
  headerTitle: { fontSize: 17, fontWeight: '800', color: '#000000' },
  sectionTitle: {
    fontSize: 11, fontWeight: '800', color: '#64748B', letterSpacing: 0.8,
    textTransform: 'uppercase', marginTop: 16, marginBottom: 6,
  },
  option: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 12, paddingHorizontal: 12, borderRadius: 10,
  },
  optionSelected: { backgroundColor: '#EEF2FF' },
  optionText: { fontSize: 15, color: '#000000', flex: 1, paddingRight: 8 },
  optionTextSelected: { color: '#4F46E5', fontWeight: '700' },
});
