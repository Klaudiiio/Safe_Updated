import React from 'react';
import { Linking, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AlertTriangle, ExternalLink, MapPin } from 'lucide-react-native';
import { EVACUATION_AREAS, EVACUATION_STEPS } from '../constants/evacuationAreas';
import { useEarthquakeAlertHost } from '../context/EarthquakeAlertContext';

/** The earthquake alert, drawn by the tab layout so it shows on every tab. */
export default function EarthquakeAlertModal() {
  const { alert } = useEarthquakeAlertHost();

  return (
    <Modal
      visible={Boolean(alert)}
      transparent={true}
      animationType="fade"
      onRequestClose={() => {}}
    >
      {alert && (
        <View style={styles.centeredModalOverlay}>
          <View style={styles.quakeCenteredCard}>
            {/* Scrolls on small screens; Dismiss below always stays in view. */}
            <ScrollView
              style={styles.quakeScroll}
              contentContainerStyle={styles.quakeScrollContent}
            >
              <View style={styles.quakeIconCircle}>
                <AlertTriangle size={42} color="#EF4444" />
              </View>

              <Text style={styles.quakeClassificationBadge}>
                {alert.classificationLabel}
              </Text>

              <Text style={styles.quakeModalTitle}>POTENTIAL IMPACT ALERT</Text>

              <Text style={styles.quakeMagnitudeText}>{alert.magnitudeLine}</Text>
              {alert.occurredLine ? (
                <Text style={styles.quakeDateTimeText}>{alert.occurredLine}</Text>
              ) : null}
              <Text style={styles.quakeMetaText}>{alert.metaLine}</Text>

              <View style={styles.quakeModalDivider} />

              <View style={styles.quakeInstructionsBox}>
                <Text style={styles.quakeInstructionHeader}>DROP, COVER, AND HOLD ON</Text>
                <Text style={styles.quakeInstructionBody}>
                  Drop to your hands and knees; take cover under sturdy furniture and protect your head and neck; hold on until the shaking stops.
                </Text>
              </View>

              <View style={[styles.quakeInstructionsBox, styles.evacuationBox]}>
                <View style={styles.evacuationHeaderRow}>
                  <MapPin size={14} color="#4ADE80" />
                  <Text style={styles.evacuationHeader}>AFTER THE SHAKING: EVACUATE</Text>
                </View>
                {EVACUATION_STEPS.map((step, index) => (
                  <View key={step} style={styles.evacuationStep}>
                    <Text style={styles.evacuationStepNumber}>{index + 1}.</Text>
                    <Text style={styles.evacuationStepText}>{step}</Text>
                  </View>
                ))}
                {EVACUATION_AREAS.length > 0 ? (
                  <View style={styles.evacuationAreas}>
                    <Text style={styles.evacuationAreasTitle}>
                      {EVACUATION_AREAS.length > 1 ? 'USTP CDO evacuation areas' : 'USTP CDO evacuation area'}
                    </Text>
                    {EVACUATION_AREAS.map((area) => (
                      <View key={area.name} style={styles.evacuationArea}>
                        <Text style={styles.evacuationAreaName}>{area.name}</Text>
                        {area.note ? (
                          <Text style={styles.evacuationAreaNote}>{area.note}</Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>

              {alert.reportUrl ? (
                <TouchableOpacity
                  style={styles.quakeLinkBtn}
                  onPress={() => Linking.openURL(alert.reportUrl)}
                >
                  <Text style={styles.quakeLinkText}>View PHIVOLCS Report</Text>
                  <ExternalLink size={12} color="#60A5FA" />
                </TouchableOpacity>
              ) : null}
            </ScrollView>

            <View style={styles.quakeButtonRow}>
              <TouchableOpacity
                style={styles.quakeDismissActionBtn}
                onPress={alert.onDismiss}
              >
                <Text style={styles.quakeDismissText}>Dismiss</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  centeredModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  quakeCenteredCard: {
    width: '100%',
    maxWidth: 400,
    maxHeight: '100%',
    backgroundColor: '#1E293B',
    borderRadius: 28,
    padding: 24,
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#EF4444',
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 20,
    elevation: 20,
  },
  quakeScroll: {
    width: '100%',
    flexGrow: 0,
    flexShrink: 1,
  },
  quakeScrollContent: {
    alignItems: 'center',
  },
  quakeIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#FEF2F2',
    borderWidth: 2,
    borderColor: '#FCA5A5',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  quakeClassificationBadge: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FBBF24',
    backgroundColor: 'rgba(127, 29, 29, 0.75)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    letterSpacing: 0.8,
    marginBottom: 6,
  },
  quakeModalTitle: {
    fontSize: 22,
    fontWeight: '900',
    color: '#EF4444',
    textAlign: 'center',
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  quakeMagnitudeText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 4,
  },
  quakeDateTimeText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FCA5A5',
    textAlign: 'center',
    marginTop: 4,
    marginBottom: 2,
  },
  quakeMetaText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#94A3B8',
    textAlign: 'center',
    marginBottom: 16,
  },
  quakeModalDivider: {
    width: '100%',
    height: 1,
    backgroundColor: '#334155',
    marginBottom: 16,
  },
  quakeInstructionsBox: {
    width: '100%',
    backgroundColor: '#0F172A',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#334155',
    marginBottom: 16,
  },
  quakeInstructionHeader: {
    fontSize: 12,
    fontWeight: '800',
    color: '#F87171',
    textAlign: 'center',
    marginBottom: 6,
    letterSpacing: 0.5,
  },
  quakeInstructionBody: {
    fontSize: 12,
    fontWeight: '500',
    color: '#CBD5E1',
    textAlign: 'center',
    lineHeight: 18,
  },
  evacuationBox: {
    borderColor: '#16A34A',
  },
  evacuationHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginBottom: 8,
  },
  evacuationHeader: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '800',
    color: '#4ADE80',
    letterSpacing: 0.5,
  },
  evacuationStep: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 6,
  },
  evacuationStepNumber: {
    fontSize: 13,
    fontWeight: '800',
    color: '#4ADE80',
    lineHeight: 19,
  },
  evacuationStepText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
    color: '#E2E8F0',
    lineHeight: 19,
  },
  evacuationAreas: {
    borderTopWidth: 1,
    borderTopColor: '#334155',
    marginTop: 4,
    paddingTop: 10,
    gap: 6,
  },
  evacuationAreasTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#94A3B8',
  },
  evacuationArea: {
    gap: 1,
  },
  evacuationAreaName: {
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  evacuationAreaNote: {
    fontSize: 12,
    color: '#CBD5E1',
  },
  quakeLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 20,
  },
  quakeLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#60A5FA',
    textDecorationLine: 'underline',
  },
  quakeButtonRow: {
    width: '100%',
    paddingTop: 12,
  },
  quakeDismissActionBtn: {
    width: '100%',
    minHeight: 46,
    borderRadius: 23,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#DC2626',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  quakeDismissText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
});
