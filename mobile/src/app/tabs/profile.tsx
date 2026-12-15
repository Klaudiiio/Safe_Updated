import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Alert, ActivityIndicator, Modal, TextInput, KeyboardAvoidingView, Platform, Image } from 'react-native';
import { User, ShieldCheck, BookOpen, LogOut, Edit3, X, Phone, Check, Mail, ChevronDown, Camera, Siren, FileText } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { useAuth } from '../../auth/AuthContext';
import CoursePickerModal from '../../components/CoursePickerModal';
import AvatarCamera, { type CapturedPhoto } from '../../components/AvatarCamera';
import AvatarOptionsModal from '../../components/AvatarOptionsModal';
import EmergencyHotlinesModal from '../../components/EmergencyHotlinesModal';
import TermsModal from '../../components/TermsModal';
import { friendlyError } from '../../lib/connection';
import { PHONE_HELP, normalizeMobileNumber } from '../../lib/phone';

export default function ProfileScreen() {
  const { user, signOut, updateProfile, refreshProfile, updateAvatar } = useAuth();
  const [hotlinesVisible, setHotlinesVisible] = useState(false);
  const [termsVisible, setTermsVisible] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarOptionsVisible, setAvatarOptionsVisible] = useState(false);
  const [avatarLoadFailed, setAvatarLoadFailed] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const avatarUrl = user?.avatar_url || null;

  // Editable profile state initialized empty
  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [studentId, setStudentId] = useState('');
  const idLocked = Boolean(user?.student_id?.trim());
  const [course, setCourse] = useState('');
  const [coursePickerVisible, setCoursePickerVisible] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [saving, setSaving] = useState(false);

  // Fetch fresh profile details once on mount
  useEffect(() => {
    refreshProfile?.().catch(() => {});
  }, [refreshProfile]);

  // Initialize input fields ONLY when the edit modal opens, preventing text-reset loops while typing
  useEffect(() => {
    if (isEditing && user) {
      setName(user.name || user.username || '');
      setUsername(user.username || '');
      setEmail(user.email || '');
      setStudentId(user.student_id || '');
      setCourse(user.course || '');
      setPhoneNumber(user.phone_number || '');
    }
  }, [isEditing, user]);

  // A new signed link means a new picture (or a refreshed link): try showing it again.
  useEffect(() => {
    setAvatarLoadFailed(false);
  }, [avatarUrl]);

  // Crops the centre square, shrinks it to at most 512px and uploads it as JPEG.
  const uploadAvatarImage = async (uri: string, width?: number, height?: number) => {
    setAvatarBusy(true);
    try {
      const context = ImageManipulator.manipulate(uri);
      const side = width && height ? Math.min(width, height) : 0;
      if (width && height && width !== height) {
        context.crop({
          originX: Math.floor((width - side) / 2),
          originY: Math.floor((height - side) / 2),
          width: side,
          height: side,
        });
      }
      if (!side || side > 512) {
        context.resize({ width: 512, height: 512 });
      }
      const rendered = await context.renderAsync();
      const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.7, base64: true });
      if (!saved.base64) throw new Error('Could not prepare the picture. Please try again.');

      await updateAvatar(saved.base64);
    } catch (error) {
      Alert.alert('Profile Picture', friendlyError(error, 'Could not update your profile picture. Please try again.'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const chooseFromGallery = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 1,
      });
      const asset = result.canceled ? null : result.assets?.[0];
      if (asset) await uploadAvatarImage(asset.uri, asset.width, asset.height);
    } catch (error) {
      Alert.alert('Profile Picture', friendlyError(error, 'Could not open your gallery.'));
    }
  };

  const handleCameraCapture = (photo: CapturedPhoto) => {
    setCameraVisible(false);
    void uploadAvatarImage(photo.uri, photo.width, photo.height);
  };

  const removeAvatar = async () => {
    setAvatarBusy(true);
    try {
      await updateAvatar(null);
    } catch (error) {
      Alert.alert('Profile Picture', friendlyError(error, 'Could not remove your profile picture. Please try again.'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const openAvatarOptions = () => {
    if (!avatarBusy) setAvatarOptionsVisible(true);
  };

  const handleSignOut = async () => {
    try {
      setSigningOut(true);
      await signOut();
    } catch (error) {
      Alert.alert('Sign Out Error', 'Could not clear your session. Please try again.');
      setSigningOut(false);
    }
  };

  const handleSaveChanges = async () => {
    if (!name.trim() || !username.trim()) {
      Alert.alert('Validation Error', 'Name and username cannot be empty.');
      return;
    }

    if (!studentId.trim() || !course.trim()) {
      Alert.alert('Validation Error', 'Student / Staff ID and course / department are required.');
      return;
    }

    const trimmedEmail = email.trim();
    if (trimmedEmail && !trimmedEmail.includes('@')) {
      Alert.alert('Validation Error', 'Please enter a valid email address.');
      return;
    }

    // Clinic staff call this number when the user sends a report.
    const mobileNumber = normalizeMobileNumber(phoneNumber);
    if (!mobileNumber) {
      Alert.alert('Validation Error', phoneNumber.trim() ? PHONE_HELP : 'Phone number is required.');
      return;
    }

    setSaving(true);
    try {
      const response = await updateProfile({
        name: name.trim(),
        username: username.trim(),
        email: trimmedEmail,
        student_id: studentId.trim(),
        course: course.trim(),
        phone_number: mobileNumber,
      });

      setSaving(false);
      setIsEditing(false);

      if (response && response.supabase_synced === false) {
        Alert.alert(
          'Profile Saved',
          'Your profile was saved, but it may take a while to update everywhere.'
        );
      } else {
        Alert.alert('Success', 'Your profile was updated.');
      }
    } catch (err) {
      setSaving(false);
      Alert.alert('Error', friendlyError(err, 'Failed to update credentials. Please try again.'));
    }
  };

  return (
    <LinearGradient
      colors={['#F0F6FF', '#E0F2FE', '#BAE6FD']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.gradientContainer}
    >
      {/* Scrolls so Sign Out can be reached on small screens and with large text. */}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.title}>User Profile</Text>
            <Text style={styles.subtitle}>Account settings & details</Text>
          </View>
        </View>

        {/* Clickable Profile Avatar & Card */}
        <TouchableOpacity
          style={styles.profileCard}
          activeOpacity={0.9}
          onPress={() => setIsEditing(true)}
        >
          <TouchableOpacity
            style={styles.avatarBox}
            onPress={openAvatarOptions}
            disabled={avatarBusy}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={avatarUrl ? 'Change profile picture' : 'Add profile picture'}
          >
            {avatarUrl && !avatarLoadFailed ? (
              <Image
                source={{ uri: avatarUrl }}
                style={styles.avatarImage}
                onError={() => setAvatarLoadFailed(true)}
              />
            ) : (
              <User size={36} color="#0284C7" />
            )}
            {avatarBusy && (
              <View style={styles.avatarBusyOverlay}>
                <ActivityIndicator color="#FFFFFF" />
              </View>
            )}
            <View style={styles.editBadge}>
              <Camera size={12} color="#ffffff" />
            </View>
          </TouchableOpacity>
          <Text style={styles.userName}>{user?.name || 'Student User'}</Text>
          <Text style={styles.userRole}>
            @{user?.username || 'student'} • {user?.role ? user.role.toUpperCase() : 'Student'}
          </Text>
          <Text style={styles.tapToEditText}>Tap the photo to change it · tap the card to edit details</Text>
        </TouchableOpacity>

        {/* Details Card */}
        <View style={styles.sectionCard}>
          <View style={styles.infoRow}>
            <ShieldCheck size={18} color="#0284C7" />
            <Text style={styles.infoLabel}>Username:</Text>
            <Text style={styles.infoValue}>{user?.username || 'Not specified'}</Text>
          </View>
          <View style={styles.infoRow}>
            <Mail size={18} color="#0284C7" />
            <Text style={styles.infoLabel}>Email:</Text>
            <Text style={styles.infoValue}>{user?.email || 'Not specified'}</Text>
          </View>
          <View style={styles.infoRow}>
            <BookOpen size={18} color="#0284C7" />
            <Text style={styles.infoLabel}>Student ID:</Text>
            <Text style={styles.infoValue}>{user?.student_id || 'Not specified'}</Text>
          </View>
          <View style={styles.infoRow}>
            <BookOpen size={18} color="#0284C7" />
            <Text style={styles.infoLabel}>Course:</Text>
            <Text style={styles.infoValue}>{user?.course || 'Not specified'}</Text>
          </View>
          <View style={styles.infoRow}>
            <Phone size={18} color="#0284C7" />
            <Text style={styles.infoLabel}>Phone:</Text>
            <Text style={styles.infoValue}>{user?.phone_number || 'Not specified'}</Text>
          </View>
        </View>

        {/* Edit Button */}
        <TouchableOpacity
          style={styles.editButton}
          onPress={() => setIsEditing(true)}
        >
          <Edit3 size={16} color="#0284C7" />
          <Text style={styles.editButtonText}>Edit Credentials</Text>
        </TouchableOpacity>

        {/* Emergency hotlines near USTP-CDO */}
        <TouchableOpacity
          style={styles.hotlinesButton}
          onPress={() => setHotlinesVisible(true)}
          accessibilityRole="button"
        >
          <Siren size={16} color="#DC2626" />
          <Text style={styles.hotlinesButtonText}>Emergency Hotlines</Text>
        </TouchableOpacity>

        <EmergencyHotlinesModal visible={hotlinesVisible} onClose={() => setHotlinesVisible(false)} />

        {/* Terms & Policy, to read again at any time */}
        <TouchableOpacity
          style={styles.termsButton}
          onPress={() => setTermsVisible(true)}
          accessibilityRole="button"
        >
          <FileText size={16} color="#475569" />
          <Text style={styles.termsButtonText}>Terms & Policy</Text>
        </TouchableOpacity>

        <TermsModal visible={termsVisible} onClose={() => setTermsVisible(false)} />

        {/* Sign Out Button */}
        <TouchableOpacity
          style={[styles.signOutButton, signingOut && { opacity: 0.7 }]}
          onPress={handleSignOut}
          disabled={signingOut}
        >
          {signingOut ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <>
              <LogOut size={16} color="#ffffff" />
              <Text style={styles.signOutText}>Sign Out</Text>
            </>
          )}
        </TouchableOpacity>

        <AvatarOptionsModal
          visible={avatarOptionsVisible}
          hasPhoto={Boolean(avatarUrl)}
          onClose={() => setAvatarOptionsVisible(false)}
          onTakePhoto={() => setCameraVisible(true)}
          onChooseFromGallery={() => void chooseFromGallery()}
          onRemovePhoto={() => void removeAvatar()}
        />

        <AvatarCamera
          visible={cameraVisible}
          onClose={() => setCameraVisible(false)}
          onCapture={handleCameraCapture}
        />

        {/* Edit Credentials Modal */}
        <Modal
          visible={isEditing}
          animationType="slide"
          transparent={true}
          onRequestClose={() => setIsEditing(false)}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={styles.modalOverlay}
          >
            <View style={styles.modalContent}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Edit Profile Credentials</Text>
                <TouchableOpacity onPress={() => setIsEditing(false)}>
                  <X size={20} color="#000000" />
                </TouchableOpacity>
              </View>

              <ScrollView
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="always"
              >
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Full Name</Text>
                  <TextInput
                    style={styles.textInput}
                    value={name}
                    onChangeText={setName}
                    placeholder="Enter full name"
                    placeholderTextColor="#94A3B8"
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Username</Text>
                  <TextInput
                    style={styles.textInput}
                    value={username}
                    onChangeText={setUsername}
                    autoCapitalize="none"
                    placeholder="Enter username"
                    placeholderTextColor="#94A3B8"
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Email Address</Text>
                  <TextInput
                    style={styles.textInput}
                    value={email}
                    onChangeText={setEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    placeholder="Enter email address"
                    placeholderTextColor="#94A3B8"
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Student / Staff ID *</Text>
                  {/* Once an ID number is saved it can't be changed here. */}
                  <TextInput
                    style={[styles.textInput, idLocked && styles.textInputLocked]}
                    value={studentId}
                    onChangeText={setStudentId}
                    editable={!idLocked}
                    selectTextOnFocus={!idLocked}
                    placeholder="Enter ID number"
                    placeholderTextColor="#94A3B8"
                  />
                  {idLocked && (
                    <Text style={styles.lockedHint}>Your ID number can't be changed. Contact the admin to correct it.</Text>
                  )}
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Course / Department *</Text>
                  <TouchableOpacity
                    style={[styles.textInput, styles.pickerTrigger]}
                    onPress={() => setCoursePickerVisible(true)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel="Select course or department"
                  >
                    <Text style={[styles.pickerText, !course && styles.pickerPlaceholder]} numberOfLines={1}>
                      {course || 'Select your course'}
                    </Text>
                    <ChevronDown size={18} color="#64748B" />
                  </TouchableOpacity>
                </View>
                <CoursePickerModal
                  visible={coursePickerVisible}
                  selected={course}
                  onSelect={setCourse}
                  onClose={() => setCoursePickerVisible(false)}
                />

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Phone Number</Text>
                  <TextInput
                    style={styles.textInput}
                    value={phoneNumber}
                    onChangeText={setPhoneNumber}
                    keyboardType="phone-pad"
                    placeholder="Enter phone number"
                    placeholderTextColor="#94A3B8"
                  />
                </View>

                <TouchableOpacity
                  style={styles.saveButton}
                  onPress={handleSaveChanges}
                  disabled={saving}
                >
                  {saving ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <>
                      <Check size={16} color="#FFFFFF" />
                      <Text style={styles.saveButtonText}>Save Changes</Text>
                    </>
                  )}
                </TouchableOpacity>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      </ScrollView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  gradientContainer: { flex: 1 },
  scroll: { flex: 1 },
  container: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  title: { fontSize: 22, fontWeight: '800', color: '#000000' },
  subtitle: { fontSize: 13, marginTop: 2, color: '#64748B' },
 
  profileCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: 'center',
    marginBottom: 10,
    shadowColor: '#BAE6FD',
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 2,
  },
  avatarBox: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#F0F6FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
    position: 'relative',
  },
  avatarImage: { width: 58, height: 58, borderRadius: 29 },
  avatarBusyOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 30,
    backgroundColor: 'rgba(15,23,42,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  editBadge: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    backgroundColor: '#0284C7',
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  userName: { fontSize: 18, fontWeight: '800', color: '#000000' },
  userRole: { color: '#0284C7', fontSize: 13, fontWeight: '600', marginTop: 2 },
  tapToEditText: { color: '#64748B', fontSize: 11, marginTop: 4, fontStyle: 'italic' },

  sectionCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 16,
    gap: 4,
    marginBottom: 10,
    shadowColor: '#BAE6FD',
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 2,
  },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 3 },
  infoLabel: { fontSize: 13, width: 95, color: '#64748B', fontWeight: '600' },
  infoValue: { fontSize: 14, fontWeight: '700', flex: 1, color: '#000000' },

  editButton: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    borderRadius: 14,
    gap: 8,
    marginBottom: 8,
    shadowColor: '#BAE6FD',
    shadowOpacity: 0.1,
    shadowRadius: 3,
    elevation: 1,
  },
  editButtonText: { color: '#0284C7', fontSize: 15, fontWeight: '700' },
  hotlinesButton: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 14,
    marginBottom: 10,
  },
  hotlinesButtonText: { color: '#DC2626', fontSize: 15, fontWeight: '700' },
  termsButton: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 14,
    marginBottom: 10,
  },
  termsButtonText: { color: '#475569', fontSize: 15, fontWeight: '700' },

  signOutButton: {
    backgroundColor: '#DC2626',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    borderRadius: 14,
    gap: 8,
    shadowColor: '#EF4444',
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  signOutText: { color: '#ffffff', fontSize: 15, fontWeight: 'bold' },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 22,
    maxHeight: '85%',
    borderWidth: 1,
    borderColor: '#BAE6FD',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    paddingBottom: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#000000',
  },
  inputGroup: {
    marginBottom: 14,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#000000',
    marginBottom: 6,
  },
  textInput: {
    borderWidth: 1,
    borderColor: '#BAE6FD',
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    color: '#000000',
  },
  textInputLocked: { backgroundColor: '#E2E8F0', color: '#475569' },
  lockedHint: { fontSize: 11, color: '#64748B', marginTop: 4 },
  pickerTrigger: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pickerText: { flex: 1, fontSize: 14, color: '#000000', paddingRight: 8 },
  pickerPlaceholder: { color: '#94A3B8' },
  saveButton: {
    backgroundColor: '#0284C7',
    borderRadius: 12,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 10,
    marginBottom: 20,
    shadowColor: '#0284C7',
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  saveButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: 'bold',
  },
});