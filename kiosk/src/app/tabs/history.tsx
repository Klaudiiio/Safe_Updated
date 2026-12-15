import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Platform,
} from 'react-native';
// react-native's own SafeAreaView does nothing on Android; this one handles the status bar.
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Search,
  Clock,
  MapPin,
  AlertCircle,
  FileText,
  RefreshCw,
} from 'lucide-react-native';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '../../auth/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { diagnoseConnection, friendlyError, trackedFetch } from '../../lib/connection';

interface IncidentRecord {
  id: string | number;
  incident_type: string;
  location: string;
  description: string;
  status: string;
  created_at: string;
}

const RAW_API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:8000';
// Thoroughly clean base URL to prevent duplicate /api or /auth segments
const API_BASE_URL = RAW_API_URL
  .replace(/\/api\/auth\/?$/, '')
  .replace(/\/api\/?$/, '')
  .replace(/\/$/, '');

function normalizeIncidentRecord(raw: unknown, index: number): IncidentRecord {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;

  const nestedType =
    typeof record.incident_types === 'object' && record.incident_types !== null
      ? record.incident_types.incident_name || record.incident_types.name
      : undefined;

  const nestedLocation =
    typeof record.location === 'object' && record.location !== null
      ? record.location.location_description ||
        record.location.location_name ||
        record.location.name
      : typeof record.location === 'string'
      ? record.location
      : undefined;

  const typeLabel =
    record.incident_type ??
    record.type ??
    nestedType ??
    (record.incident_types_id != null
      ? `Incident Type #${record.incident_types_id}`
      : 'General Incident');

  const locationLabel =
    record.location_description ??
    nestedLocation ??
    record.location_name ??
    'Location not specified';

  const timestampLabel =
    record.created_at ??
    record.reported_at ??
    record.timestamp ??
    '';

  return {
    id: record.incident_id ?? record.id ?? index + 1,
    incident_type: String(typeLabel),
    location: String(locationLabel),
    description: typeof record.description === 'string' ? record.description : '',
    status: String(record.status ?? 'pending'),
    created_at: String(timestampLabel),
  };
}

export default function HistoryScreen() {
  const { session, updateSession, signOut, isKioskMode } = useAuth() as {
    session: any;
    updateSession?: (newSession: any) => Promise<void>;
    signOut?: () => Promise<void>;
    isKioskMode: boolean;
  };
  const { isDark } = useTheme();

  const [reports, setReports] = useState<IncidentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Fetch incident history through your Django backend API with automatic token refresh on 401
  const fetchMyReports = useCallback(
    async (isRefresh = false) => {
      if (!session?.access) {
        setLoading(false);
        return;
      }

      try {
        if (!isRefresh) {
          setLoading(true);
        }
        setError(null);

        const makeRequest = async (token: string) => {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 60000);

          try {
            const response = await trackedFetch(`${API_BASE_URL}/api/auth/incidents/`, {
              headers: {
                Authorization: `Bearer ${token}`,
              },
              signal: controller.signal,
            });
            clearTimeout(timeoutId);
            return response;
          } catch (err) {
            clearTimeout(timeoutId);
            throw err;
          }
        };

        let response = await makeRequest(session.access);

        // If unauthorized (401), attempt to refresh token once
        if (response.status === 401 && session.refresh) {
          try {
            const refreshResponse = await trackedFetch(`${API_BASE_URL}/api/auth/token/refresh/`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ refresh: session.refresh }),
            });

            if (refreshResponse.ok) {
              const refreshData = await refreshResponse.json();
              if (refreshData.access) {
                const updatedSession = {
                  ...session,
                  access: refreshData.access,
                  refresh: refreshData.refresh ?? session.refresh,
                };

                if (updateSession) {
                  await updateSession(updatedSession);
                }

                // Retry request with the new access token
                response = await makeRequest(refreshData.access);
              }
            }
          } catch (refreshErr) {
            console.error('Token refresh network error:', refreshErr);
          }
        }

        const data = await response.json().catch(() => null);

        if (!response.ok) {
          if (response.status === 401) {
            if (signOut) {
              await signOut();
            } else if (updateSession) {
              await updateSession(null);
            }
            throw new Error('Your session has expired. Please sign in again.');
          }
          const serverMessage =
            data && typeof data === 'object'
              ? (data as Record<string, any>).error ||
                (data as Record<string, any>).detail ||
                (data as Record<string, any>).message
              : null;
          throw new Error(
            typeof serverMessage === 'string' && serverMessage.trim()
              ? serverMessage
              : `Server returned status ${response.status}`
          );
        }

        const rawList: unknown[] | null = Array.isArray(data)
          ? data
          : Array.isArray(data?.incidents)
          ? data.incidents
          : Array.isArray(data?.results)
          ? data.results
          : null;

        if (!rawList) {
          throw new Error('Unexpected response format from server.');
        }

        setReports(rawList.map((item: unknown, idx: number) => normalizeIncidentRecord(item, idx)));
      } catch (err: any) {
        if (err?.name === 'AbortError' || err?.message?.includes('aborted')) {
          await diagnoseConnection(`${API_BASE_URL}/api/auth/incidents/`);
        }
        setError(friendlyError(err, 'Could not load your reports. Please try again.'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [session, updateSession, signOut]
  );

  // Automatically fetch reports when navigating into this tab from other tabs
  useFocusEffect(
    useCallback(() => {
      void fetchMyReports();
    }, [fetchMyReports])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void fetchMyReports(true);
  };

  // Filter list based on search query
  const filteredReports = reports.filter((r) => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return true;
    return (
      r.incident_type?.toLowerCase().includes(q) ||
      r.location?.toLowerCase().includes(q) ||
      r.description?.toLowerCase().includes(q) ||
      r.status?.toLowerCase().includes(q)
    );
  });

  const getStatusBadge = (status: string) => {
    const s = (status || 'pending').trim().toLowerCase();
    if (s === 'resolved' || s === 'completed' || s === 'closed' || s === 'cancelled') {
      return { bg: '#10b98120', border: '#10b98140', text: '#10b981', label: 'Resolved' };
    }
    if (s === 'responding' || s === 'in_progress' || s === 'active' || s === 'assigned' || s === 'accepted' || s === 'dispatched') {
      return { bg: '#f59e0b20', border: '#f59e0b40', text: '#f59e0b', label: 'Assigned' };
    }
    return { bg: '#ef444420', border: '#ef444440', text: '#ef4444', label: 'Pending' };
  };

  const dynamicStyles = {
    container: { backgroundColor: isDark ? '#060913' : '#f8fafc' },
    card: {
      backgroundColor: isDark ? '#0f172a' : '#ffffff',
      borderColor: isDark ? '#1e293b' : '#e2e8f0',
    },
    textMain: { color: isDark ? '#ffffff' : '#000000' },
    textSub: { color: isDark ? '#94a3b8' : '#64748b' },
    input: {
      backgroundColor: isDark ? '#0b1322' : '#ffffff',
      borderColor: isDark ? '#1e293b' : '#cbd5e1',
      color: isDark ? '#ffffff' : '#000000',
    },
  };

  return (
    <SafeAreaView edges={[]} style={[styles.safeArea, dynamicStyles.container]}>
      <View style={styles.container}>
        {/* Header Title */}
        <View style={styles.headerRow}>
          <Text style={[styles.title, dynamicStyles.textMain]}>
            {isKioskMode ? 'Kiosk Incident History' : 'Incident History'}
          </Text>
          <TouchableOpacity onPress={handleRefresh} style={styles.refreshBtn}>
            <RefreshCw size={18} color={isDark ? '#94a3b8' : '#64748b'} />
          </TouchableOpacity>
        </View>

        {/* Search Bar */}
        <View style={styles.searchBox}>
          <Search size={18} color={isDark ? '#64748b' : '#94a3b8'} style={styles.searchIcon} />
          <TextInput
            disableFullscreenUI
            style={[styles.searchInput, dynamicStyles.input]}
            placeholder="Search reports by type, location..."
            placeholderTextColor={isDark ? '#64748b' : '#94a3b8'}
            value={searchQuery}
            onChangeText={setSearchQuery}
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
          />
        </View>

        {/* Content Area */}
        {loading && !refreshing ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#3b82f6" />
            <Text style={[styles.loadingText, dynamicStyles.textSub]}>
              Loading your history reports...
            </Text>
          </View>
        ) : error ? (
          <View style={styles.centerBox}>
            <AlertCircle
              size={36}
              color={error === 'Connection is slow' ? '#f59e0b' : '#ef4444'}
            />
            <Text
              style={[
                styles.errorText,
                error === 'Connection is slow' && styles.warningText,
              ]}
            >
              {error === 'Connection is slow'
                ? '⚠️ Connection is slow. Please check your network.'
                : error}
            </Text>
            <TouchableOpacity style={styles.retryBtn} onPress={handleRefresh}>
              <Text style={styles.retryText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : filteredReports.length === 0 ? (
          <View style={styles.centerBox}>
            <FileText size={48} color={isDark ? '#334155' : '#cbd5e1'} />
            <Text style={[styles.emptyText, dynamicStyles.textMain]}>No past reports found</Text>
            <Text style={[styles.emptySub, dynamicStyles.textSub]}>
              Any emergency or incident report submitted will appear here.
            </Text>
          </View>
        ) : (
          <FlatList
            data={filteredReports}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            keyExtractor={(item, idx) => String(item.id || idx)}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                tintColor="#3b82f6"
              />
            }
            contentContainerStyle={styles.listContainer}
            renderItem={({ item }) => {
              const badge = getStatusBadge(item.status);
              const dateObj = new Date(item.created_at);
              const formattedDate = isNaN(dateObj.getTime())
                ? 'Recently'
                : dateObj.toLocaleDateString([], {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  });
              const formattedTime = isNaN(dateObj.getTime())
                ? ''
                : dateObj.toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  });

              return (
                <View style={[styles.card, dynamicStyles.card]}>
                  <View style={styles.cardHeader}>
                    <Text style={[styles.incidentType, dynamicStyles.textMain]}>
                      {item.incident_type || 'General Incident'}
                    </Text>
                    <View
                      style={[
                        styles.badge,
                        { backgroundColor: badge.bg, borderColor: badge.border },
                      ]}
                    >
                      <Text style={[styles.badgeText, { color: badge.text }]}>
                        {badge.label}
                      </Text>
                    </View>
                  </View>

                  {/* Location */}
                  <View style={styles.detailRow}>
                    <MapPin size={14} color="#3b82f6" />
                    <Text style={[styles.detailText, dynamicStyles.textSub]}>
                      {item.location || 'Location not specified'}
                    </Text>
                  </View>

                  {/* Description */}
                  {Boolean(item.description) && (
                    <Text
                      style={[styles.descriptionText, dynamicStyles.textSub]}
                      numberOfLines={3}
                    >
                      {item.description}
                    </Text>
                  )}

                  {/* Footer / Time */}
                  <View style={styles.cardFooter}>
                    <Clock size={12} color={isDark ? '#64748b' : '#94a3b8'} />
                    <Text style={styles.timeText}>
                      {formattedDate} {formattedTime ? `• ${formattedTime}` : ''}
                    </Text>
                  </View>
                </View>
              );
            }}
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'android' ? 16 : 8,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  title: { fontSize: 22, fontWeight: 'bold' },
  refreshBtn: { padding: 8 },
  searchBox: { position: 'relative', marginBottom: 16 },
  searchIcon: { position: 'absolute', left: 12, top: 14, zIndex: 1 },
  searchInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 40,
    paddingRight: 16,
    paddingVertical: 10,
    fontSize: 14,
  },
  centerBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 30,
    marginTop: 40,
  },
  loadingText: { marginTop: 12, fontSize: 14, textAlign: 'center' },
  errorText: { color: '#ef4444', fontSize: 14, marginTop: 8, textAlign: 'center' },
  warningText: { color: '#f59e0b' },
  retryBtn: {
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: '#3b82f6',
    borderRadius: 8,
  },
  retryText: { color: '#ffffff', fontWeight: 'bold', fontSize: 13 },
  emptyText: { fontSize: 16, fontWeight: 'bold', marginTop: 12 },
  emptySub: { fontSize: 13, textAlign: 'center', marginTop: 6 },
  listContainer: { paddingBottom: 30 },
  card: { borderWidth: 1, borderRadius: 14, padding: 16, marginBottom: 12 },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  incidentType: { fontSize: 15, fontWeight: 'bold', flex: 1, marginRight: 8 },
  badge: {
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  badgeText: { fontSize: 11, fontWeight: 'bold' },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  detailText: { fontSize: 13, fontWeight: '500' },
  descriptionText: { fontSize: 13, marginBottom: 12, lineHeight: 18 },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderTopWidth: 1,
    borderTopColor: '#1e293b20',
    paddingTop: 8,
  },
  timeText: { color: '#64748b', fontSize: 11, fontWeight: '500' },
});