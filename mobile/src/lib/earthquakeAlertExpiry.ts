export interface EarthquakeAlertRecord {
  id?: string | number | null;
  external_event_id?: string | null;
  classification?: string | null;
  alert_active?: boolean | null;
  alert_display_active?: boolean | null;
  alert_expires_at?: string | null;
  acknowledged?: boolean | null;
  dismissed?: boolean | null;
}

export function getEarthquakeEventKey(
  event: EarthquakeAlertRecord | null | undefined
): string {
  if (!event) return "";
  return String(event.external_event_id ?? event.id ?? "").trim();
}

export function getAlertExpiresAtMs(
  event: EarthquakeAlertRecord | null | undefined
): number | null {
  if (!event || !event.alert_expires_at) return null;
  const parsedMs = Date.parse(String(event.alert_expires_at));
  return Number.isFinite(parsedMs) ? parsedMs : null;
}

export function isAlertActive(
  event: EarthquakeAlertRecord | null | undefined
): boolean {
  if (!event) return false;

  const classification = String(event.classification ?? "")
    .trim()
    .toLowerCase();
  if (classification !== "earthquake_alert") return false;

  // Server acknowledgements and hardware expiry must not dismiss this device's alert.
  return true;
}

export function mergeEarthquakeFeed<T extends EarthquakeAlertRecord>(
  previous: readonly T[],
  incoming: readonly T[]
): T[] {
  const eventsByKey = new Map<string, T>();
  const incomingByKey = new Map<string, T>();
  const eventsWithoutKey: T[] = [];

  for (const event of incoming) {
    const key = getEarthquakeEventKey(event);
    if (key) {
      eventsByKey.set(key, event);
      incomingByKey.set(key, event);
    } else {
      eventsWithoutKey.push(event);
    }
  }

  for (const event of previous) {
    const key = getEarthquakeEventKey(event);
    if (!key || !isAlertActive(event)) continue;

    const refreshedEvent = incomingByKey.get(key);
    const refreshedClassification = String(refreshedEvent?.classification ?? '')
      .trim()
      .toLowerCase();
    if (!refreshedEvent || refreshedClassification !== 'earthquake_alert') {
      eventsByKey.set(key, event);
    }
  }

  return [...eventsByKey.values(), ...eventsWithoutKey];
}