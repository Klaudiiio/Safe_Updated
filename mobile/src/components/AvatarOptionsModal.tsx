import React from 'react';
import { Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Camera, Image as ImageIcon, Trash2, X } from 'lucide-react-native';

interface AvatarOptionsModalProps {
  visible: boolean;
  hasPhoto: boolean;
  onClose: () => void;
  onTakePhoto: () => void;
  onChooseFromGallery: () => void;
  onRemovePhoto: () => void;
}

/**
 * Profile picture menu. Not an Alert: Android shows at most three alert buttons, which
 * dropped "Cancel" once "Remove Photo" was listed and left no way to close it.
 * Closes with the X, Cancel, a tap outside, or Android's back button.
 */
export default function AvatarOptionsModal({
  visible,
  hasPhoto,
  onClose,
  onTakePhoto,
  onChooseFromGallery,
  onRemovePhoto,
}: AvatarOptionsModalProps) {
  const choose = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>Profile Picture</Text>
            <TouchableOpacity
              onPress={onClose}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <X size={22} color="#475569" />
            </TouchableOpacity>
          </View>
          <Text style={styles.subtitle}>
            {hasPhoto ? 'Change or remove your profile picture.' : 'Add a profile picture.'}
          </Text>

          <TouchableOpacity style={styles.option} onPress={choose(onTakePhoto)} accessibilityRole="button">
            <Camera size={18} color="#0284C7" />
            <Text style={styles.optionText}>Take Photo</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.option} onPress={choose(onChooseFromGallery)} accessibilityRole="button">
            <ImageIcon size={18} color="#0284C7" />
            <Text style={styles.optionText}>Choose from Gallery</Text>
          </TouchableOpacity>
          {hasPhoto && (
            <TouchableOpacity
              style={[styles.option, styles.removeOption]}
              onPress={choose(onRemovePhoto)}
              accessibilityRole="button"
            >
              <Trash2 size={18} color="#DC2626" />
              <Text style={[styles.optionText, styles.removeText]}>Remove Photo</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity style={styles.cancelButton} onPress={onClose} accessibilityRole="button">
            <Text style={styles.cancelText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: { width: '100%', maxWidth: 400, backgroundColor: '#FFFFFF', borderRadius: 20, padding: 20 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  subtitle: { fontSize: 13, color: '#475569', marginTop: 4, marginBottom: 16 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#BAE6FD',
    backgroundColor: '#F0F9FF',
    marginBottom: 10,
  },
  optionText: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  removeOption: { borderColor: '#FECACA', backgroundColor: '#FEF2F2' },
  removeText: { color: '#DC2626' },
  cancelButton: { alignItems: 'center', paddingVertical: 12 },
  cancelText: { fontSize: 15, fontWeight: '700', color: '#475569' },
});
