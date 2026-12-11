import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

/** What the earthquake alert modal shows, prepared by the dashboard. */
export interface EarthquakeAlertView {
  key: string;
  classificationLabel: string;
  magnitudeLine: string;
  occurredLine: string | null;
  metaLine: string;
  reportUrl: string;
  onDismiss: () => void;
}

interface EarthquakeAlertContextValue {
  alert: EarthquakeAlertView | null;
  publishEarthquakeAlert: (alert: EarthquakeAlertView | null) => void;
}

const noop = () => {};
const EarthquakeAlertContext = createContext<EarthquakeAlertContextValue>({
  alert: null,
  publishEarthquakeAlert: noop,
});

/**
 * Lets the dashboard (which detects earthquakes and plays the siren) hand the current alert
 * to the tab layout, so the alert modal is shown on every tab.
 */
export function EarthquakeAlertProvider({ children }: { children: React.ReactNode }) {
  const [alert, setAlert] = useState<EarthquakeAlertView | null>(null);
  const publishEarthquakeAlert = useCallback((next: EarthquakeAlertView | null) => {
    setAlert(next);
  }, []);
  const value = useMemo(() => ({ alert, publishEarthquakeAlert }), [alert, publishEarthquakeAlert]);
  return <EarthquakeAlertContext.Provider value={value}>{children}</EarthquakeAlertContext.Provider>;
}

export function useEarthquakeAlertHost(): EarthquakeAlertContextValue {
  return useContext(EarthquakeAlertContext);
}
