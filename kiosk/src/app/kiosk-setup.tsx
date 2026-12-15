import { useState } from 'react';
import { router } from 'expo-router';
import {
  ActivityIndicator,
  SafeAreaView,
  StyleSheet,
  Image,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Eye, EyeOff } from 'lucide-react-native';
import { useAuth } from '../auth/AuthContext';
import KeyboardAwareForm from '../components/KeyboardAwareForm';
import { friendlyError } from '../lib/connection';

export default function KioskSetupScreen() {
  const { configureKiosk, kioskSetupError } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const connectKiosk = async () => {
    setError(null);
    setSaving(true);
    try {
      await configureKiosk(username, password);
      router.replace('/tabs');
    } catch (setupError) {
      setError(
        friendlyError(setupError, 'Unable to configure this kiosk device.'),
      );
      // Wrong credentials: clear the password so it can be typed again.
      setPassword('');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAwareForm cardStyle={styles.card} contentStyle={styles.cardContent}>
        <Image
          source={require('../../assets/safe-logo.png')}
          style={styles.brandLogo}
          resizeMode="contain"
          accessibilityLabel="SAFE logo"
        />
        <Text style={styles.title}>Set up this kiosk</Text>

        <TextInput
          disableFullscreenUI
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setUsername}
          placeholder="Kiosk username"
          returnKeyType="done"
          submitBehavior="blurAndSubmit"
          placeholderTextColor="#94a3b8"
          style={styles.input}
          value={username}
        />
        <View style={styles.passwordWrap}>
          <TextInput
            disableFullscreenUI
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
            onChangeText={setPassword}
            placeholder="Kiosk password"
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
            placeholderTextColor="#94a3b8"
            secureTextEntry={!showPassword}
            style={[styles.input, styles.passwordInput]}
            value={password}
          />
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
            onPress={() => setShowPassword((current) => !current)}
            style={styles.eyeButton}
            hitSlop={8}
          >
            {showPassword ? <EyeOff color="#94a3b8" size={20} /> : <Eye color="#94a3b8" size={20} />}
          </TouchableOpacity>
        </View>

        {(error || kioskSetupError) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error || kioskSetupError}
          </Text>
        )}

        <TouchableOpacity
          accessibilityRole="button"
          disabled={saving || !username.trim() || !password}
          onPress={() => void connectKiosk()}
          style={[styles.button, (saving || !username.trim() || !password) && styles.buttonDisabled]}
        >
          {saving ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.buttonText}>Connect Kiosk</Text>
          )}
        </TouchableOpacity>
      </KeyboardAwareForm>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#151130',
  },
  card: {
    maxWidth: 480,
    borderRadius: 24,
    backgroundColor: '#1e1a3b',
    borderWidth: 1,
    borderColor: '#39345b',
  },
  cardContent: { padding: 24 },
  brandLogo: { width: 176, height: 176, marginBottom: 8 },
  title: {
    color: '#fff',
    fontSize: 26,
    fontWeight: '800',
    marginTop: 10,
    marginBottom: 20,
  },
  input: {
    backgroundColor: '#151130',
    borderColor: '#49436f',
    borderWidth: 1,
    borderRadius: 12,
    color: '#fff',
    paddingHorizontal: 14,
    paddingVertical: 13,
    marginBottom: 12,
  },
  passwordWrap: {
    position: 'relative',
    justifyContent: 'center',
  },
  passwordInput: {
    paddingRight: 48,
  },
  eyeButton: {
    position: 'absolute',
    right: 12,
    top: 0,
    bottom: 12,
    justifyContent: 'center',
  },
  error: {
    color: '#fca5a5',
    marginVertical: 8,
  },
  button: {
    backgroundColor: '#4f46e5',
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  buttonDisabled: {
    opacity: 0.55,
  },
  buttonText: {
    color: '#fff',
    fontWeight: '800',
  },
});
