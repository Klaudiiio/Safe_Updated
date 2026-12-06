import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions, type CameraType } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

export interface CapturedPhoto {
  uri: string;
  width: number;
  height: number;
}

interface AvatarCameraProps {
  visible: boolean;
  onClose: () => void;
  onCapture: (photo: CapturedPhoto) => void;
}

/**
 * Full-screen in-app camera for profile pictures, with its own
 * capture, flip (front/back) and close buttons. After a photo is taken the
 * user confirms it (check) or retakes it (X) before it is used.
 */
export default function AvatarCamera({ visible, onClose, onCapture }: AvatarCameraProps) {
  const cameraRef = useRef<CameraView>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [facing, setFacing] = useState<CameraType>('front');
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [preview, setPreview] = useState<CapturedPhoto | null>(null);

  useEffect(() => {
    if (!visible) {
      setReady(false);
      setCapturing(false);
      return;
    }
    if (permission && !permission.granted && permission.canAskAgain) {
      void requestPermission();
    }
  }, [visible, permission, requestPermission]);

  // Some Android phones never fire onCameraReady (especially after flipping),
  // so the shutter is never blocked waiting for it.
  useEffect(() => {
    if (!visible || ready) return;
    const timer = setTimeout(() => setReady(true), 1500);
    return () => clearTimeout(timer);
  }, [visible, ready, facing]);

  const takePhoto = async () => {
    if (capturing) return;
    if (!cameraRef.current) {
      Alert.alert('Camera', 'The camera is still starting. Please try again in a moment.');
      return;
    }
    setCapturing(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8 });
      if (!photo?.uri) throw new Error('The camera did not return a picture.');
      setPreview({ uri: photo.uri, width: photo.width, height: photo.height });
    } catch (error) {
      Alert.alert(
        'Camera',
        `Could not take the photo${error instanceof Error && error.message ? `: ${error.message}` : '.'} Please try again.`,
      );
    } finally {
      setCapturing(false);
    }
  };

  const granted = permission?.granted === true;

  const close = () => {
    setPreview(null);
    onClose();
  };

  const retake = () => {
    setPreview(null);
    setReady(false);
  };

  const confirmPhoto = () => {
    if (!preview) return;
    const photo = preview;
    setPreview(null);
    onCapture(photo);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close} statusBarTranslucent>
      <View style={styles.container}>
        {preview ? (
          <Image source={{ uri: preview.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
        ) : granted ? (
          <CameraView
            ref={cameraRef}
            style={StyleSheet.absoluteFill}
            facing={facing}
            mirror={facing === 'front'}
            onCameraReady={() => setReady(true)}
          />
        ) : (
          <View style={styles.permissionBox}>
            <Ionicons name="camera-outline" size={48} color="#ffffff" />
            <Text style={styles.permissionText}>
              {permission && !permission.canAskAgain
                ? 'Camera access is turned off. Enable it for this app in your phone settings.'
                : 'SAFE needs camera access to take your profile picture.'}
            </Text>
            {permission?.canAskAgain !== false && (
              <TouchableOpacity style={styles.permissionButton} onPress={() => void requestPermission()}>
                <Text style={styles.permissionButtonText}>Allow Camera</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Square guide: the saved picture is the centre square of the photo. */}
        {granted && (
          <View pointerEvents="none" style={styles.guideWrap}>
            <View style={styles.guide} />
          </View>
        )}

        <TouchableOpacity style={styles.closeButton} onPress={close} accessibilityLabel="Close camera">
          <Ionicons name="close" size={28} color="#ffffff" />
        </TouchableOpacity>

        {preview && (
          <View style={styles.controls}>
            <TouchableOpacity
              style={[styles.reviewButton, styles.retakeButton]}
              onPress={retake}
              accessibilityLabel="Retake photo"
            >
              <Ionicons name="close" size={36} color="#ffffff" />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.reviewButton, styles.confirmButton]}
              onPress={confirmPhoto}
              accessibilityLabel="Use this photo as profile picture"
            >
              <Ionicons name="checkmark" size={36} color="#ffffff" />
            </TouchableOpacity>
          </View>
        )}

        {granted && !preview && (
          <View style={styles.controls}>
            <View style={styles.controlSpacer} />
            <TouchableOpacity
              style={[styles.shutter, capturing && styles.shutterDisabled]}
              onPress={() => void takePhoto()}
              disabled={capturing}
              accessibilityLabel="Take photo"
            >
              {capturing ? <ActivityIndicator color="#0f172a" /> : <View style={styles.shutterInner} />}
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.flipButton}
              onPress={() => {
                setReady(false);
                setFacing((current) => (current === 'front' ? 'back' : 'front'));
              }}
              disabled={capturing}
              accessibilityLabel="Switch between front and back camera"
            >
              <Ionicons name="camera-reverse-outline" size={30} color="#ffffff" />
            </TouchableOpacity>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000000' },
  permissionBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 },
  permissionText: { color: '#ffffff', fontSize: 15, textAlign: 'center', lineHeight: 22 },
  permissionButton: { backgroundColor: '#0284C7', paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12 },
  permissionButtonText: { color: '#ffffff', fontWeight: '700', fontSize: 15 },
  guideWrap: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  guide: {
    width: '80%', aspectRatio: 1, borderRadius: 999,
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.8)',
  },
  closeButton: {
    position: 'absolute', top: 48, left: 20, width: 44, height: 44, borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center',
  },
  controls: {
    position: 'absolute', left: 0, right: 0, bottom: 48,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around',
  },
  controlSpacer: { width: 56 },
  shutter: {
    width: 76, height: 76, borderRadius: 38, backgroundColor: '#ffffff',
    alignItems: 'center', justifyContent: 'center', borderWidth: 4, borderColor: 'rgba(255,255,255,0.5)',
  },
  shutterDisabled: { opacity: 0.5 },
  shutterInner: { width: 58, height: 58, borderRadius: 29, borderWidth: 2, borderColor: '#0f172a' },
  reviewButton: {
    width: 72, height: 72, borderRadius: 36,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 3, borderColor: 'rgba(255,255,255,0.7)',
  },
  retakeButton: { backgroundColor: '#DC2626' },
  confirmButton: { backgroundColor: '#16A34A' },
  flipButton: {
    width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center', justifyContent: 'center',
  },
});
