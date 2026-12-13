import { useEffect, useRef, useState } from 'react';
import { fetchLatestSensorData } from './api';

// Fixed campus position (same as the backend's USTP-CDO default). The device's GPS is never used.
const WEATHER_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=8.4812&longitude=124.6696&current=temperature_2m&timeformat=unixtime&timezone=UTC';

const CHECK_INTERVAL_MS = 60_000;
/** A sensor reading older than this means the sensor stopped sending, so the weather is used. */
const SENSOR_MAX_AGE_MS = 30 * 60_000;
/** The weather service updates every 15 minutes; asking more often only uses data. */
const WEATHER_REFRESH_MS = 15 * 60_000;
/** Without a connection, show the last weather value for at most this long. */
const WEATHER_MAX_AGE_MS = 2 * 60 * 60_000;
const WEATHER_TIMEOUT_MS = 15_000;

let cachedWeather: { celsius: number; fetchedAt: number } | null = null;

function parseTimestamp(value?: string): number {
  if (!value) return NaN;
  // A timestamp saved without a time zone is UTC in Supabase.
  const hasZone = /(Z|[+-]\d{2}(:?\d{2})?)$/i.test(value);
  return Date.parse(hasZone ? value : `${value.replace(' ', 'T')}Z`);
}

async function readSensor(token?: string | null): Promise<number | null> {
  const data = await fetchLatestSensorData(token);
  if (!data || typeof data.temperature_c !== 'number') return null;
  const age = Date.now() - parseTimestamp(data.recorded_at);
  return age <= SENSOR_MAX_AGE_MS ? data.temperature_c : null;
}

async function readWeather(): Promise<number | null> {
  if (cachedWeather && Date.now() - cachedWeather.fetchedAt < WEATHER_REFRESH_MS) {
    return cachedWeather.celsius;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEATHER_TIMEOUT_MS);
  try {
    const response = await fetch(WEATHER_URL, { signal: controller.signal });
    if (!response.ok) throw new Error(`Weather service answered ${response.status}.`);
    const body = (await response.json()) as { current?: { temperature_2m?: unknown } };
    const celsius = body.current?.temperature_2m;
    if (typeof celsius !== 'number') throw new Error('Weather service sent no temperature.');
    cachedWeather = { celsius, fetchedAt: Date.now() };
  } catch (error) {
    console.warn('Failed to load the weather temperature:', error);
  } finally {
    clearTimeout(timer);
  }
  return cachedWeather && Date.now() - cachedWeather.fetchedAt <= WEATHER_MAX_AGE_MS
    ? cachedWeather.celsius
    : null;
}

/**
 * Campus temperature in °C: the campus sensor while it is sending readings,
 * otherwise the current outdoor temperature for the campus from Open-Meteo.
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

    const show = (celsius: number | null) => {
      if (!active) return;
      setTemperature(celsius === null ? null : Math.round(celsius * 10) / 10);
      setLoading(false);
    };

    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const sensor = await readSensor(tokenRef.current).catch((error) => {
          console.warn('Failed to load the sensor temperature:', error);
          return null;
        });
        show(sensor ?? (await readWeather()));
      } finally {
        inFlight = false;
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
