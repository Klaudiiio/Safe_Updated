import { useEffect, useRef, useState } from 'react';
import { fetchLatestSensorData } from './api';

const CHECK_INTERVAL_MS = 10_000;

/**
 * The last temperature (°C) recorded by the campus sensor, however old it is.
 * If a check fails, the value already on screen is kept.
 */
export function useCampusTemperature(supabaseAccessToken?: string | null): {
  temperature: number | null;
  loading: boolean;
} {
  const [temperature, setTemperature] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const tokenRef = useRef(supabaseAccessToken);

  useEffect(() => {
    tokenRef.current = supabaseAccessToken;
  }, [supabaseAccessToken]);

  useEffect(() => {
    let active = true;
    let inFlight = false;

    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        // An expired login must not hide the reading: the public key can read it too.
        const data = await fetchLatestSensorData(tokenRef.current).catch(() => fetchLatestSensorData());
        if (active && typeof data?.temperature_c === 'number') {
          setTemperature(Math.round(data.temperature_c * 10) / 10);
        }
      } catch (error) {
        console.warn('Failed to load the sensor temperature:', error);
      } finally {
        inFlight = false;
        if (active) setLoading(false);
      }
    };

    void load();
    const interval = setInterval(() => void load(), CHECK_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  return { temperature, loading };
}
