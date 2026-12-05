import React from 'react';
import { View, Text, StyleSheet, Image } from 'react-native';
import { Tabs } from 'expo-router';
import { Home, History, User, ShieldCheck } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../../auth/AuthContext';

export default function TabLayout() {
  // Space taken by the status bar (top) and Android's back/home/recent buttons (bottom).
  const insets = useSafeAreaInsets();
  const { isKioskMode } = useAuth();

  return (
    <Tabs
      screenOptions={{
        headerShown: true,
        // Header Background Gradient & Border Accent
        headerBackground: () => (
          <LinearGradient
            colors={['#151130', '#1a153b', '#231e4d']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={[StyleSheet.absoluteFill, styles.headerBorder]}
          />
        ),
        headerTintColor: '#ffffff',
        headerStyle: { height: 100 + insets.top },
        // SAFE Logo and Title on the Header Left
        headerLeft: () => (
          <View style={styles.headerLeftContainer}>
            <Image
              source={require('../../../assets/safe-logo.png')}
              style={styles.logoImage}
              resizeMode="contain"
              accessibilityLabel="SAFE logo"
            />
            <View>
              <View style={styles.brandRow}>
                <Text style={styles.brandTitle}>SAFE</Text>
                <View style={styles.onlinePill}>
                  <View style={styles.onlineDot} />
                  <Text style={styles.onlineText}>Online</Text>
                </View>
              </View>
              <Text style={styles.brandSubtitle}>Campus Emergency Network</Text>
            </View>
          </View>
        ),
        headerTitle: '',
        // Footer Tab Bar Styling with Gradient and Border
        tabBarBackground: () => (
          <LinearGradient
            colors={['#151130', '#1a153b', '#231e4d']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={[StyleSheet.absoluteFill, styles.tabBarBorder]}
          />
        ),
        tabBarStyle: {
          // Not absolute: screens end above the tab bar instead of scrolling under it.
          borderTopWidth: 1,
          borderTopColor: 'rgba(10, 5, 29, 0.6)', // border-indigo-950/60
          // Sit above Android's navigation buttons.
          height: 62 + insets.bottom,
          paddingBottom: 8 + insets.bottom,
          paddingTop: 8,
          elevation: 0,
        },
        tabBarActiveTintColor: '#818cf8',
        tabBarInactiveTintColor: '#64748b',
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          tabBarIcon: ({ color, size }) => <Home size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="history"
        options={{
          title: 'History',
          headerShown: false,
          tabBarIcon: ({ color, size }) => <History size={size} color={color} />,
        }}
      />
      {isKioskMode ? (
        <Tabs.Screen
          name="kiosk"
          options={{
            title: 'Kiosk',
            headerShown: false,
            tabBarIcon: ({ color, size }) => <ShieldCheck size={size} color={color} />,
          }}
        />
      ) : (
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Profile',
            headerShown: false,
            tabBarIcon: ({ color, size }) => <User size={size} color={color} />,
          }}
        />
      )}
    </Tabs>
  );
}

const styles = StyleSheet.create({
  headerBorder: {
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(10, 5, 29, 0.6)', // border-indigo-950/60
  },
  tabBarBorder: {
    borderTopWidth: 1,
    borderTopColor: 'rgba(10, 5, 29, 0.6)', // border-indigo-950/60
  },
  headerLeftContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 16,
    gap: 10,
  },
  logoImage: {
    width: 72,
    height: 72,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  brandTitle: {
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 0.5,
    color: '#ffffff',
  },
  onlinePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#10b98120',
    borderColor: '#10b98140',
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 10,
    gap: 3,
  },
  onlineDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#10b981',
  },
  onlineText: {
    color: '#10b981',
    fontSize: 9,
    fontWeight: 'bold',
  },
  brandSubtitle: {
    color: '#94a3b8',
    fontSize: 10,
    fontWeight: '500',
  },
});