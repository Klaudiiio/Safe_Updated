import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Image, useWindowDimensions } from 'react-native';
import { Tabs } from 'expo-router';
import EarthquakeAlertModal from '../../components/EarthquakeAlertModal';
import { EarthquakeAlertProvider, useEarthquakeAlertHost } from '../../context/EarthquakeAlertContext';
import { Home, History, User, ShieldCheck } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../../auth/AuthContext';
import HeaderTelemetry from '../../components/HeaderTelemetry';
import KioskScreensaver from '../../components/KioskScreensaver';
import { useIdleTimer } from '../../context/IdleTimerContext';
import { fetchLatestSensorData } from '../../lib/api';

function KioskTabs() {
  // Space taken by the status bar (top) and Android's back/home/recent buttons (bottom).
  const insets = useSafeAreaInsets();
  const { isKioskMode } = useAuth();
  const { screensaverVisible, wakeFromScreensaver } = useIdleTimer();
  // Landscape tablets get a slim header so the dashboard has more room.
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const headerContentHeight = isLandscape ? 56 : 76;
  const logoSize = isLandscape ? 40 : 56;
  const uiScale = Math.min(1.6, Math.max(1, Math.min(width, height) / 420));
  const telemetryScale = isLandscape ? Math.min(uiScale, 1.15) : uiScale;

  // Temperature and clock sit on the right of the header on every tab.
  const [temperature, setTemperature] = useState<number | null>(null);
  const [sensorLoading, setSensorLoading] = useState(true);
  useEffect(() => {
    let active = true;
    const loadSensorTemperature = async () => {
      try {
        const data = await fetchLatestSensorData();
        if (active && data && typeof data.temperature_c === 'number') {
          setTemperature(data.temperature_c);
        }
      } catch (err) {
        console.error('Failed to load live temperature:', err);
      } finally {
        if (active) setSensorLoading(false);
      }
    };
    loadSensorTemperature();
    const sensorInterval = setInterval(loadSensorTemperature, 10000);
    return () => {
      active = false;
      clearInterval(sensorInterval);
    };
  }, []);

  return (
    <>
    <EarthquakeAlertWake />
    <KioskScreensaver
      visible={screensaverVisible}
      temperature={temperature}
      onWake={wakeFromScreensaver}
    />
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
        headerStyle: { height: headerContentHeight + insets.top },
        // SAFE Logo and Title on the Header Left
        headerLeft: () => (
          <View style={styles.headerLeftContainer}>
            <Image
              source={require('../../../assets/safe-logo.png')}
              style={{ width: logoSize, height: logoSize }}
              resizeMode="contain"
              accessibilityLabel="SAFE logo"
            />
            <View>
              <View style={styles.brandRow}>
                <Text style={styles.brandTitle}>SAFE</Text>
              </View>
              {!isLandscape && <Text style={styles.brandSubtitle}>Campus Emergency Network</Text>}
            </View>
          </View>
        ),
        headerTitle: '',
        headerRight: () => (
          <HeaderTelemetry temperature={temperature} loading={sensorLoading} scale={telemetryScale} />
        ),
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
          tabBarIcon: ({ color, size }) => <History size={size} color={color} />,
        }}
      />
      {isKioskMode ? (
        <Tabs.Screen
          name="kiosk"
          options={{
            title: 'Kiosk',
            tabBarIcon: ({ color, size }) => <ShieldCheck size={size} color={color} />,
          }}
        />
      ) : (
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Profile',
            tabBarIcon: ({ color, size }) => <User size={size} color={color} />,
          }}
        />
      )}
    </Tabs>
    <EarthquakeAlertModal />
    </>
  );
}

/** Closes the idle screen when an earthquake alert comes in, so the alert is seen. */
function EarthquakeAlertWake() {
  const { alert } = useEarthquakeAlertHost();
  const { screensaverVisible, wakeFromScreensaver } = useIdleTimer();
  useEffect(() => {
    if (alert && screensaverVisible) wakeFromScreensaver();
  }, [alert, screensaverVisible, wakeFromScreensaver]);
  return null;
}

export default function TabLayout() {
  return (
    <EarthquakeAlertProvider>
      <KioskTabs />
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