import React from 'react';
import { View, Text, StyleSheet, Image } from 'react-native';
import { Tabs } from 'expo-router';
import EarthquakeAlertModal from '../../components/EarthquakeAlertModal';
import { EarthquakeAlertProvider } from '../../context/EarthquakeAlertContext';
import { Home, History, User } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

function MobileTabs() {
  // Space taken by the status bar (top) and Android's back/home/recent buttons (bottom).
  const insets = useSafeAreaInsets();
  return (
    <>
    <Tabs
      screenOptions={{
        headerShown: true,
        // Header Background Gradient & Border Accent
        headerBackground: () => (
          <LinearGradient
            colors={['#151130', '#1a153b', '#201b50']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={[StyleSheet.absoluteFill, styles.headerBorder]}
          />
        ),
        headerTintColor: '#ffffff',
        headerStyle: { height: 76 + insets.top },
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
          // Slim bar that sits above Android's navigation buttons, leaving more room for the dashboard.
          height: 50 + insets.bottom,
          paddingBottom: 4 + insets.bottom,
          paddingTop: 4,
          elevation: 0,
        },
        tabBarLabelStyle: { fontSize: 10, marginTop: 0 },
        tabBarActiveTintColor: '#818cf8',
        tabBarInactiveTintColor: '#64748b',
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          tabBarIcon: ({ color }) => <Home size={20} color={color} />,
        }}
      />
      <Tabs.Screen
        name="history"
        options={{
          title: 'History',
          tabBarIcon: ({ color }) => <History size={20} color={color} />,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Profile',
          tabBarIcon: ({ color }) => <User size={20} color={color} />,
        }}
      />
    </Tabs>
    <EarthquakeAlertModal />
    </>
  );
}

export default function TabLayout() {
  return (
    <EarthquakeAlertProvider>
      <MobileTabs />
    </EarthquakeAlertProvider>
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
    width: 56,
    height: 56,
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
  brandSubtitle: {
    color: '#94a3b8',
    fontSize: 10,
    fontWeight: '500',
  },
});