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
import { useAuth } from '../auth/AuthContext';

export default function KioskSetupScreen() {
  const { configureKiosk, kioskSetupError } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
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
        setupError instanceof Error
          ? setupError.message
          : 'Unable to configure this kiosk device.',
      );
      // Wrong credentials: clear the password so it can be typed again.
      setPassword('');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.card}>
        <Image
          source={require('../../assets/safe-logo.png')}
          style={styles.brandLogo}
          resizeMode="contain"
          accessibilityLabel="SAFE logo"
        />
        <Text style={styles.title}>Set up this kiosk</Text>
        <Text style={styles.description}>
          Enter the kiosk username and password created by your administrator.
          They are stored securely on this tablet for kiosk sign-in.
        </Text>

        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setUsername}
          placeholder="Kiosk username"
          placeholderTextColor="#94a3b8"
          style={styles.input}
          value={username}
        />
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setPassword}
          placeholder="Kiosk password"
          placeholderTextColor="#94a3b8"
          secureTextEntry
          style={styles.input}
          value={password}
        />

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
        <Text style={styles.footnote}>
          Device credentials are stored securely on this tablet.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#151130',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    borderRadius: 24,
    padding: 24,
    backgroundColor: '#1e1a3b',
    borderWidth: 1,
    borderColor: '#39345b',
  },
  brandLogo: { width: 176, height: 176, marginBottom: 8 },
  title: {
    color: '#fff',
    fontSize: 26,
    fontWeight: '800',
    marginTop: 10,
  },
  description: {
    color: '#cbd5e1',
    lineHeight: 21,
    marginTop: 8,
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
  footnote: {
    color: '#94a3b8',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 16,
  },
});
