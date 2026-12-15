import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraView, useCameraPermissions } from 'expo-camera';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type { IncidentAttachmentInput } from '../lib/api';
import { friendlyError } from '../lib/connection';

interface ReporterSnapshotModalProps {
  visible: boolean;
  isEmergency?: boolean;
  onCancel: () => void;
  onConfirmPhoto: (photo: IncidentAttachmentInput) => void;
  onSkipPhotoForEmergency?: () => void;
}

/**
 * The smallest camera size that still shows the reporter clearly (long side 800 px or more),
 * preferring the 4:3 shape of the preview. Full-resolution photos are slow to upload.
 */
function choosePictureSize(sizes: string[]): string | undefined {
  const parsed = sizes.flatMap((size) => {
    const match = /^(\d+)x(\d+)$/.exec(size);
    if (!match) return [];
    const long = Math.max(Number(match[1]), Number(match[2]));
    const short = Math.min(Number(match[1]), Number(match[2]));
    return long >= 800 && short > 0 ? [{ size, long, isFourThree: Math.abs(long / short - 4 / 3) < 0.05 }] : [];
  });
  parsed.sort((a, b) => Number(b.isFourThree) - Number(a.isFourThree) || a.long - b.long);
  return parsed[0]?.size;
}

export function ReporterSnapshotModal({
  visible,
  isEmergency = false,
  onCancel,
  onConfirmPhoto,
  onSkipPhotoForEmergency,
}: ReporterSnapshotModalProps) {
  const cameraRef = useRef<CameraView | null>(null);
  const capturingRef = useRef(false);

  const [permission, requestPermission] = useCameraPermissions();
  const [countdown, setCountdown] = useState<number>(3);
  const [cameraReady, setCameraReady] = useState(false);
  const [pictureSize, setPictureSize] = useState<string | undefined>(undefined);
  const [isCapturing, setIsCapturing] = useState(false);
  const [capturedPhoto, setCapturedPhoto] = useState<IncidentAttachmentInput | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [permissionChecked, setPermissionChecked] = useState(false);

  // Keep the camera and photo small enough that the whole card (text, picture
  // and buttons) fits on screen, also on a landscape tablet. The box is 4:3 like
  // the camera frame, so the full picture is shown instead of a cropped middle.
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const mediaHeight = Math.round(Math.max(120, Math.min(200, screenHeight * 0.3)));
  const mediaWidth = Math.min(Math.round((mediaHeight * 4) / 3), screenWidth - 72);
  const mediaSize = { width: mediaWidth, height: mediaHeight };

  const resetSnapshotState = useCallback(() => {
    capturingRef.current = false;
    setCountdown(3);
    setCameraReady(false);
    setIsCapturing(false);
    setCapturedPhoto(null);
    setCameraError(null);
  }, []);

  const handleCameraReady = useCallback(async () => {
    try {
      const sizes = await cameraRef.current?.getAvailablePictureSizesAsync();
      if (sizes) setPictureSize(choosePictureSize(sizes));
    } catch {
      // Keep the camera's default size.
    }
    setCameraReady(true);
  }, []);

  const takeFrontPhoto = useCallback(async () => {
    if (capturingRef.current || !cameraRef.current || !cameraReady) return;
    capturingRef.current = true;
    setIsCapturing(true);
    setCameraError(null);

    try {
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.5,
        skipProcessing: false,
      });

      if (!photo?.uri) {
        throw new Error('Front camera did not return an image.');
      }

      setCapturedPhoto({
        uri: photo.uri,
        mimeType: 'image/jpeg',
        fileName: `reporter-snapshot-${Date.now()}.jpg`,
      });
    } catch (err) {
      setCameraError(
        friendlyError(err, 'Failed to capture reporter photo automatically.'),
      );
    } finally {
      capturingRef.current = false;
      setIsCapturing(false);
    }
  }, [cameraReady]);

  useEffect(() => {
    if (!visible) {
      resetSnapshotState();
      setPermissionChecked(false);
      return;
    }

    let active = true;
    resetSnapshotState();

    const ensurePermission = async () => {
      setPermissionChecked(false);
      try {
        if (!permission?.granted) {
          await requestPermission();
        }
      } catch (err) {
        if (active) {
          setCameraError(
            friendlyError(err, 'Unable to request front camera permission.'),
          );
        }
      } finally {
        if (active) {
          setPermissionChecked(true);
        }
      }
    };

    void ensurePermission();
    return () => {
      active = false;
    };
  }, [visible, permission?.granted, requestPermission, resetSnapshotState]);

  useEffect(() => {
    if (
      !visible ||
      !permission?.granted ||
      !cameraReady ||
      capturedPhoto ||
      isCapturing ||
      cameraError
    ) {
      return;
    }

    if (countdown <= 0) {
      void takeFrontPhoto();
      return;
    }

    const timer = setTimeout(() => {
      setCountdown((prev) => prev - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [
    visible,
    permission?.granted,
    cameraReady,
    capturedPhoto,
    isCapturing,
    cameraError,
    countdown,
    takeFrontPhoto,
  ]);

  const handleRetake = () => {
    resetSnapshotState();
  };

  const permissionDenied = permissionChecked && !permission?.granted;
  const showEmergencySkip = Boolean(
    isEmergency && onSkipPhotoForEmergency && (cameraError || permissionDenied),
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onCancel}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={styles.eyebrow}>
            {isEmergency ? 'EMERGENCY REPORTER SNAPSHOT' : 'REPORTER PHOTO VERIFICATION'}
          </Text>
          <Text style={styles.title}>Photo of the Reporter Will Be Taken</Text>
          <Text style={styles.warningText}>
            A front-camera photo of the person submitting this report will be captured for clinic
            and admin review. It is not a silent capture—a 3-second countdown runs once the
            camera is ready.
          </Text>

          {!permissionChecked ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color="#ef4444" />
              <Text style={styles.statusText}>Preparing front camera...</Text>
            </View>
          ) : !permission?.granted ? (
            <View style={styles.centerBox}>
              <Text style={styles.errorText}>
                Front camera permission is required to capture a photo of the reporter.
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setCameraError(null);
                  setCountdown(3);
                  setCameraReady(false);
                  void requestPermission();
                }}
                style={styles.retryButton}
              >
                <Text style={styles.retryButtonText}>Grant Camera Permission</Text>
              </Pressable>
            </View>
          ) : cameraError ? (
            <View style={styles.centerBox}>
              <Text style={styles.errorText}>{cameraError}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={handleRetake}
                style={styles.retryButton}
              >
                <Text style={styles.retryButtonText}>Try Again</Text>
              </Pressable>
            </View>
          ) : capturedPhoto ? (
            <View style={styles.previewSection}>
              <Image
                source={{ uri: capturedPhoto.uri }}
                style={[styles.previewImage, mediaSize]}
                resizeMode="contain"
              />
              <Text style={styles.confirmPrompt}>
                Confirm this photo of the reporter to attach it to your report, or retake it.
              </Text>
            </View>
          ) : (
            <View style={[styles.cameraWrapper, mediaSize]}>
              <CameraView
                ref={cameraRef}
                style={styles.cameraView}
                facing="front"
                pictureSize={pictureSize}
                onCameraReady={() => void handleCameraReady()}
                onMountError={(event) => {
                  setCameraReady(false);
                  setCameraError(
                    friendlyError(event, 'Unable to start the front camera.'),
                  );
                }}
              />
              <View style={styles.countdownOverlay}>
                <View style={styles.countdownBadge}>
                  {isCapturing ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : !cameraReady ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Text style={styles.countdownNumber}>{countdown > 0 ? countdown : '!'}</Text>
                  )}
                </View>
                <Text style={styles.countdownCaption}>
                  {isCapturing
                    ? 'Capturing photo of reporter...'
                    : !cameraReady
                      ? 'Starting front camera preview...'
                      : `Auto-capturing reporter photo in ${Math.max(countdown, 1)}s`}
                </Text>
              </View>
            </View>
          )}

          <View style={styles.actions}>
            {capturedPhoto ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  onPress={handleRetake}
                  style={styles.secondaryButton}
                >
                  <Text style={styles.secondaryButtonText}>Retake</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onConfirmPhoto(capturedPhoto)}
                  style={styles.primaryButton}
                >
                  <Text style={styles.primaryButtonText}>Use Photo & Submit</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  onPress={onCancel}
                  style={styles.secondaryButton}
                >
                  <Text style={styles.secondaryButtonText}>Cancel</Text>
                </Pressable>
                {showEmergencySkip && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={onSkipPhotoForEmergency}
                    style={styles.emergencySkipButton}
                  >
                    <Text style={styles.primaryButtonText}>Submit Emergency Now</Text>
                  </Pressable>
                )}
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(4, 6, 10, 0.88)',
    justifyContent: 'center',
    padding: 18,
  },
  sheet: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    backgroundColor: '#0e1117',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#273244',
    padding: 16,
    gap: 12,
  },
  eyebrow: {
    color: '#ef4444',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  title: {
    color: '#f0f4ff',
    fontSize: 19,
    fontWeight: '800',
  },
  warningText: {
    color: '#fde68a',
    backgroundColor: '#29200c',
    borderColor: '#6b5316',
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    fontSize: 12,
    lineHeight: 17,
  },
  centerBox: {
    height: 180,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#252c36',
    backgroundColor: '#131822',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    gap: 12,
  },
  statusText: {
    color: '#cbd5e1',
    fontSize: 13,
  },
  errorText: {
    color: '#fecaca',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  retryButton: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  retryButtonText: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '700',
  },
  cameraWrapper: {
    alignSelf: 'center',
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#000000',
    position: 'relative',
  },
  cameraView: {
    flex: 1,
  },
  countdownOverlay: {
    position: 'absolute',
    inset: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.25)',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
  },
  countdownBadge: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: 'rgba(185, 28, 28, 0.92)',
    borderWidth: 2,
    borderColor: '#fca5a5',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-end',
  },
  countdownNumber: {
    color: '#ffffff',
    fontSize: 26,
    fontWeight: '900',
  },
  countdownCaption: {
    color: '#ffffff',
    backgroundColor: 'rgba(15, 23, 42, 0.82)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    fontSize: 12,
    fontWeight: '700',
  },
  previewSection: {
    gap: 8,
  },
  previewImage: {
    alignSelf: 'center',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#131822',
  },
  confirmPrompt: {
    color: '#cbd5e1',
    fontSize: 12,
    lineHeight: 17,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  secondaryButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#151923',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  secondaryButtonText: {
    color: '#e2e8f0',
    fontSize: 13,
    fontWeight: '700',
  },
  primaryButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: '#b91c1c',
    borderWidth: 1,
    borderColor: '#ef4444',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  emergencySkipButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: '#991b1b',
    borderWidth: 1,
    borderColor: '#f87171',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  primaryButtonText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '800',
  },
});