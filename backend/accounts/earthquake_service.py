try:
    import truststore
    truststore.inject_into_ssl()
except ImportError:
    truststore = None

from datetime import datetime, timedelta, timezone
import hashlib
import json
from html import unescape
import logging
import math
import os
import re
import time
from typing import Any
from urllib.parse import urljoin, urlparse
import uuid
from zoneinfo import ZoneInfo

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone as dj_timezone
import requests

logger = logging.getLogger(__name__)

PST_TZ = ZoneInfo("Asia/Manila")

# Default USTP CDO campus coordinates (override via Django settings if needed)
DEFAULT_USTP_CDO_LAT = 8.481207
DEFAULT_USTP_CDO_LON = 124.669641

DEFAULT_BLIND_ZONE_RADIUS_KM = 15.0
DEFAULT_REGIONAL_RADIUS_KM = 600.0
DEFAULT_ADVISORY_MIN_MAGNITUDE = 3.0
DEFAULT_ADVISORY_MIN_INTENSITY = "III"
DEFAULT_MIN_FEED_MAGNITUDE = 0.0

VALID_EARTHQUAKE_CLASSIFICATIONS: tuple[str, ...] = (
    "monitoring",
    "advisory",
    "earthquake_alert",
)

# Configurable monitoring coverage bands. These are engineering starting
# parameters, not official PHIVOLCS impact boundaries or warning thresholds.
DEFAULT_MAGNITUDE_MONITORING_RADII = [
    {"min_magnitude": 0.0, "max_magnitude": 2.9, "radius_km": 25.0},
    {"min_magnitude": 3.0, "max_magnitude": 3.9, "radius_km": 50.0},
    {"min_magnitude": 4.0, "max_magnitude": 4.9, "radius_km": 100.0},
    {"min_magnitude": 5.0, "max_magnitude": 5.9, "radius_km": 150.0},
    {"min_magnitude": 6.0, "max_magnitude": 6.9, "radius_km": 250.0},
    {"min_magnitude": 7.0, "max_magnitude": 7.9, "radius_km": 400.0},
    {"min_magnitude": 8.0, "max_magnitude": 12.0, "radius_km": 600.0},
]

# A PHIVOLCS locality only counts as Cagayan de Oro when it names the city itself.
# Barangay names alone (Carmen, Agusan, Puerto, ...) are NOT enough: they also match
# other places such as Carmen (Bohol/Cotabato/Agusan del Norte), Agusan del Norte/Sur
# and Puerto Princesa. Each pattern is matched as whole words, case-insensitively.
CDO_LOCALITY_PATTERNS: tuple[str, ...] = (
    r"cagayan\s+de\s+oro",
    r"cdo",
    r"ustp",
)
_CDO_LOCALITY_RE = re.compile(
    r"\b(?:" + "|".join(CDO_LOCALITY_PATTERNS) + r")\b",
    re.IGNORECASE,
)

DEFAULT_HISTORY_MAX_AGE_DAYS = 30.0
# A push is sent once per earthquake alert, and only if the alert was first detected
# within this window (so an old alert is never pushed again after a restart or a
# cache clear). The "already pushed" marker is kept a little longer than the
# history window the feed still shows.
EXPO_PUSH_MAX_ALERT_AGE_SECONDS = 15 * 60
EXPO_PUSH_SENT_MARKER_TTL_SECONDS = 31 * 24 * 60 * 60
DEFAULT_ALERT_ACTIVE_SECONDS = 60.0
# Supabase returns at most 1000 rows per request by default. Larger pages mean fewer
# round trips: the 30-day history took 8 s in pages of 100 and 2 s in pages of 1000.
DEFAULT_SUPABASE_PAGE_SIZE = 1000
MAX_SUPABASE_HISTORY_ROWS = 2000
EARTHQUAKE_NOTIFICATION_AUDIENCES: tuple[str, ...] = ("admin", "clinic_staff")

DEFAULT_SUPABASE_CONNECT_TIMEOUT = 5.0
DEFAULT_SUPABASE_READ_TIMEOUT = 10.0
DEFAULT_SUPABASE_RETRIES = 2
DEFAULT_SUPABASE_LOOKUP_CHUNK_SIZE = 100
DEFAULT_SUPABASE_CACHE_TTL_SECONDS = 15.0
PHIVOLCS_BULLETIN_INTENSITY_CACHE_TTL_SECONDS = 60
MAX_PHIVOLCS_BULLETIN_INTENSITY_LOOKUPS_PER_FEED = 20
EARTHQUAKE_FEED_CACHE_KEY = "phivolcs_ustp_cdo_earthquakes_v3"
# Set by whoever is asking PHIVOLCS (the sync timer, or one web request when the timer
# is not running), so the other requests answer from the saved events instead.
EARTHQUAKE_LIVE_FETCH_KEY = "earthquake_feed_live_fetch"

_MONITORING_LOOKUP_CACHE: dict[str, tuple[float, dict[str, dict[str, Any]]]] = {}
_PERSISTED_HISTORY_CACHE: dict[str, tuple[float, Any, list[dict[str, Any]]]] = {}

INTENSITY_ORDER: dict[str, int] = {
    "I": 1,
    "II": 2,
    "III": 3,
    "IV": 4,
    "V": 5,
    "VI": 6,
    "VII": 7,
    "VIII": 8,
    "IX": 9,
    "X": 10,
}

DEFAULT_THRESHOLD_BANDS: list[dict[str, Any]] = [
    {"min_km": 15.0, "max_km": 40.0, "min_mag": 4.5, "min_intensity": "IV"},
    {"min_km": 40.0, "max_km": 100.0, "min_mag": 5.5, "min_intensity": "V"},
    {"min_km": 100.0, "max_km": 200.0, "min_mag": 6.5, "min_intensity": "VI"},
]


# Each gunicorn worker keeps its own in-memory copy of the persisted history, so
# clearing it in one worker is not enough. This shared marker (in the Django cache,
# which every worker and the sync timer can see) tells the others to reload too.
EARTHQUAKE_HISTORY_VERSION_KEY = "earthquake_history_version"


def _shared_history_version() -> Any:
    try:
        return cache.get(EARTHQUAKE_HISTORY_VERSION_KEY)
    except Exception:  # cache unreachable: fall back to the per-worker TTL
        return None


def clear_earthquake_caches() -> None:
    _MONITORING_LOOKUP_CACHE.clear()
    _PERSISTED_HISTORY_CACHE.clear()
    try:
        cache.set(EARTHQUAKE_HISTORY_VERSION_KEY, time.time_ns(), timeout=None)
    except Exception as exc:
        logger.warning("Could not publish earthquake cache reset to other workers: %s", exc)


def get_blind_zone_radius_km() -> float:
    return max(
        0.0,
        float(getattr(settings, "EARTHQUAKE_BLIND_ZONE_RADIUS_KM", DEFAULT_BLIND_ZONE_RADIUS_KM)),
    )


def get_regional_radius_km() -> float:
    """Return the configured regional listing radius, capped at 600 km."""
    configured_radius = _extract_number(
        getattr(settings, "EARTHQUAKE_REGIONAL_RADIUS_KM", DEFAULT_REGIONAL_RADIUS_KM)
    )
    if configured_radius is None or configured_radius <= 0:
        return DEFAULT_REGIONAL_RADIUS_KM

    return min(configured_radius, DEFAULT_REGIONAL_RADIUS_KM)


def get_min_feed_magnitude() -> float:
    return max(
        0.0,
        float(getattr(settings, "EARTHQUAKE_MIN_FEED_MAGNITUDE", DEFAULT_MIN_FEED_MAGNITUDE)),
    )


def get_history_max_age_days() -> float:
    return max(
        1.0,
        float(getattr(settings, "EARTHQUAKE_HISTORY_MAX_AGE_DAYS", DEFAULT_HISTORY_MAX_AGE_DAYS)),
    )


def get_alert_active_seconds() -> float:
    return max(
        1.0,
        float(getattr(settings, "EARTHQUAKE_ALERT_ACTIVE_SECONDS", DEFAULT_ALERT_ACTIVE_SECONDS)),
    )


def get_threshold_bands() -> list[dict[str, Any]]:
    configured = getattr(settings, "EARTHQUAKE_THRESHOLD_BANDS", None)
    if isinstance(configured, (list, tuple)) and configured:
        return list(configured)
    return list(DEFAULT_THRESHOLD_BANDS)


def normalize_intensity(intensity: str | None) -> str | None:
    """Normalize Roman/numeric PHIVOLCS intensity strings to I..X or None."""
    if not intensity:
        return None

    cleaned = str(intensity).strip().upper()
    if not cleaned:
        return None

    roman_match = re.search(r"\b(X|IX|VIII|VII|VI|V|IV|III|II|I)\b", cleaned)
    if roman_match:
        return roman_match.group(1)

    arabic_to_roman = {
        "1": "I",
        "2": "II",
        "3": "III",
        "4": "IV",
        "5": "V",
        "6": "VI",
        "7": "VII",
        "8": "VIII",
        "9": "IX",
        "10": "X",
    }

    num_match = re.fullmatch(r"(10|[1-9])", cleaned)
    if num_match:
        return arabic_to_roman.get(num_match.group(1))

    return None


def intensity_rank(intensity: str | None) -> int:
    normalized = normalize_intensity(intensity)
    if not normalized:
        return 0
    return INTENSITY_ORDER.get(normalized, 0)


def is_explicit_cdo_locality(locality_name: Any) -> bool:
    """
    Return True ONLY when a locality label explicitly names Cagayan de Oro
    or an explicitly associated locality. Never assumes epicenter is CDO.
    """
    if not isinstance(locality_name, str):
        return False
    cleaned = " ".join(locality_name.split())
    if not cleaned:
        return False
    return bool(_CDO_LOCALITY_RE.search(cleaned))


def extract_verified_cdo_intensity(raw_item: dict[str, Any] | None) -> str | None:
    """
    Extract PHIVOLCS intensity ONLY from:
    - an explicit verified CDO intensity field in JSON/payload, or
    - a parsed detail bulletin locality entry with an explicit locality name.
    Never treats epicenter or generic reported intensity as CDO intensity.
    """
    if not isinstance(raw_item, dict):
        return None

    explicit_cdo = _first_present(
        raw_item,
        ("cdo_intensity", "verified_cdo_intensity"),
    )
    if explicit_cdo is not None:
        normalized = normalize_intensity(
            explicit_cdo
            if isinstance(explicit_cdo, str)
            else str(explicit_cdo)
        )
        if normalized:
            return normalized

    locality_entries = raw_item.get("locality_intensities") or raw_item.get("intensities")
    if isinstance(locality_entries, (list, tuple)):
        cdo_intensities: list[str] = []
        for entry in locality_entries:
            if not isinstance(entry, dict):
                continue
            locality_label = _first_present(
                entry,
                ("locality", "place", "area", "location_name"),
            )
            intensity_raw = _first_present(
                entry,
                ("intensity", "reported_intensity", "phivolcs_intensity"),
            )
            if is_explicit_cdo_locality(locality_label) and intensity_raw is not None:
                normalized = normalize_intensity(
                    intensity_raw
                    if isinstance(intensity_raw, str)
                    else str(intensity_raw)
                )
                if normalized:
                    cdo_intensities.append(normalized)
        return max(cdo_intensities, key=intensity_rank, default=None)

    return None


def normalize_locality_intensities(raw_entries: Any) -> list[dict[str, str]]:
    if not isinstance(raw_entries, (list, tuple)):
        return []

    normalized_entries: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for entry in raw_entries:
        if not isinstance(entry, dict):
            continue
        locality = _first_present(
            entry,
            ("locality", "place", "area", "location_name"),
        )
        intensity_raw = _first_present(
            entry,
            ("intensity", "reported_intensity", "phivolcs_intensity"),
        )
        if locality is None or intensity_raw is None:
            continue

        locality_label = str(locality).strip()
        intensity = normalize_intensity(str(intensity_raw))
        if not locality_label or not intensity:
            continue

        identity = (locality_label.casefold(), intensity)
        if identity in seen:
            continue
        seen.add(identity)
        normalized_entries.append(
            {"locality": locality_label, "intensity": intensity}
        )
    return normalized_entries


def highest_locality_intensity(
    locality_intensities: list[dict[str, str]],
    *,
    exclude_cdo: bool = False,
) -> str | None:
    intensities = [
        entry["intensity"]
        for entry in locality_intensities
        if not exclude_cdo or not is_explicit_cdo_locality(entry["locality"])
    ]
    return max(intensities, key=intensity_rank, default=None)


def get_threshold_band_for_distance(
    distance_from_cdo_km: float,
    bands: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Return the matching threshold band for a given distance in kilometers."""
    if distance_from_cdo_km < 0:
        return None

    active_bands = bands if bands is not None else get_threshold_bands()

    for band in active_bands:
        min_km = band.get("min_km")
        max_km = band.get("max_km")

        lower_ok = True if min_km is None else distance_from_cdo_km > float(min_km)
        upper_ok = True if max_km is None else distance_from_cdo_km <= float(max_km)

        if lower_ok and upper_ok:
            return band

    return None


def get_ustp_cdo_coords() -> tuple[float, float]:
    lat = float(
        getattr(settings, "USTP_CDO_LAT", os.environ.get("USTP_CDO_LAT", DEFAULT_USTP_CDO_LAT))
    )
    lon = float(
        getattr(settings, "USTP_CDO_LON", os.environ.get("USTP_CDO_LON", DEFAULT_USTP_CDO_LON))
    )
    return lat, lon


def calculate_distance_km(
    lat1: float,
    lon1: float,
    lat2: float,
    lon2: float,
) -> float:
    earth_radius_km = 6371.0

    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)

    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2) ** 2
    )

    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return round(earth_radius_km * c, 2)


def _first_present(raw_item: dict[str, Any], keys: tuple[str, ...]) -> Any:
    for key in keys:
        if key in raw_item and raw_item[key] is not None and raw_item[key] != "":
            return raw_item[key]
    return None


def format_event_time_pht(event: dict[str, Any]) -> str | None:
    """When the earthquake happened, in Philippine time, e.g. 'Dec 5, 2026 2:13 PM PHT'."""
    for key in ("event_occurred_at", "time", "occurred_at"):
        occurred = parse_event_timestamp(event.get(key))
        if occurred is not None:
            local = occurred.astimezone(PST_TZ)
            hour12 = local.hour % 12 or 12
            period = "AM" if local.hour < 12 else "PM"
            return f"{local:%b} {local.day}, {local.year} {hour12}:{local.minute:02d} {period} PHT"
    return None


def parse_event_timestamp(raw_time: Any) -> datetime | None:
    """Parse an ISO string, PHIVOLCS/PST date string, or epoch timestamp into UTC."""
    if raw_time is None or raw_time == "":
        return None

    if isinstance(raw_time, (int, float)) and not isinstance(raw_time, bool):
        if math.isnan(raw_time) or math.isinf(raw_time) or raw_time <= 0:
            return None

        try:
            ts = float(raw_time) / 1000.0 if raw_time > 1e11 else float(raw_time)
            return datetime.fromtimestamp(ts, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None

    if isinstance(raw_time, str):
        cleaned = raw_time.strip()
        if not cleaned:
            return None

        for suffix in (" PST", " PHT", " +08:00 PST", " +08 PST"):
            if cleaned.upper().endswith(suffix):
                cleaned = cleaned[: -len(suffix)].strip()
                try:
                    dt = datetime.fromisoformat(cleaned)
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=PST_TZ)
                    return dt.astimezone(timezone.utc)
                except (ValueError, OverflowError, OSError):
                    break

        try:
            dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=PST_TZ)
            return dt.astimezone(timezone.utc)
        except (ValueError, OverflowError, OSError):
            pass

        for fmt in (
            "%d %B %Y - %I:%M %p",
            "%d %b %Y - %I:%M %p",
            "%Y/%m/%d %H:%M:%S",
            "%m/%d/%Y %H:%M:%S",
            "%m/%d/%Y %I:%M %p",
        ):
            try:
                dt = datetime.strptime(cleaned, fmt)
                return dt.replace(tzinfo=PST_TZ).astimezone(timezone.utc)
            except (ValueError, OverflowError, OSError):
                continue

        return None

    return None


def _build_external_event_id(
    raw_item: dict[str, Any],
    occurred_at: datetime,
    lat: float,
    lon: float,
) -> str | None:
    explicit_id = _first_present(
        raw_item,
        ("id", "external_event_id", "event_id", "bulletin_id", "eq_id"),
    )

    if explicit_id:
        raw_str = str(explicit_id).strip()
        return raw_str if raw_str.startswith("phivolcs:") else f"phivolcs:{raw_str}"

    mag_val = _first_present(raw_item, ("magnitude", "mag"))
    fingerprint = f"phivolcs|{occurred_at.isoformat()}|{lat:.4f}|{lon:.4f}|{mag_val}"
    digest = hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()[:16]

    return f"phivolcs:{digest}"


def _extract_number(value: Any) -> float | None:
    if value is None or value == "" or isinstance(value, bool):
        return None

    if isinstance(value, (int, float)):
        num = float(value)
        return None if (math.isnan(num) or math.isinf(num)) else num

    if isinstance(value, str):
        match = re.search(r"[-+]?\d+(?:\.\d+)?", value.strip())
        if not match:
            return None

        num = float(match.group(0))
        return None if (math.isnan(num) or math.isinf(num)) else num

    return None


def get_magnitude_monitoring_radius_km(magnitude: Any) -> float | None:
    """Return the configured monitoring radius for an earthquake magnitude."""
    mag = _extract_number(magnitude)

    if mag is None or not (0.0 <= mag <= 12.0):
        return None

    configured = getattr(
        settings,
        "EARTHQUAKE_MAGNITUDE_MONITORING_RADII",
        DEFAULT_MAGNITUDE_MONITORING_RADII,
    )

    bands = (
        list(configured)
        if isinstance(configured, (list, tuple)) and configured
        else list(DEFAULT_MAGNITUDE_MONITORING_RADII)
    )

    for band in bands:
        try:
            min_mag = float(band["min_magnitude"])
            max_mag = float(band["max_magnitude"])
            radius = float(band["radius_km"])
        except (KeyError, TypeError, ValueError):
            continue

        if min_mag <= mag <= max_mag and radius > 0 and math.isfinite(radius):
            return radius

    return None


def get_max_magnitude_monitoring_radius_km() -> float:
    """Return the largest valid configured monitoring radius."""
    configured = getattr(
        settings,
        "EARTHQUAKE_MAGNITUDE_MONITORING_RADII",
        DEFAULT_MAGNITUDE_MONITORING_RADII,
    )

    bands = (
        list(configured)
        if isinstance(configured, (list, tuple)) and configured
        else list(DEFAULT_MAGNITUDE_MONITORING_RADII)
    )

    radii = []

    for band in bands:
        try:
            radius = float(band["radius_km"])
        except (KeyError, TypeError, ValueError):
            continue

        if radius > 0 and math.isfinite(radius):
            radii.append(radius)

    return max(radii, default=DEFAULT_REGIONAL_RADIUS_KM)


def is_event_within_magnitude_coverage(
    magnitude: Any,
    distance_from_cdo_km: Any,
) -> bool:
    """Reject events whose magnitude/distance cannot be evaluated or exceed coverage."""
    mag = _extract_number(magnitude)
    distance = _extract_number(distance_from_cdo_km)

    if mag is None or distance is None or distance < 0:
        return False

    radius = get_magnitude_monitoring_radius_km(mag)
    return radius is not None and distance <= radius


def is_event_within_regional_radius(distance_from_cdo_km: Any) -> bool:
    distance = _extract_number(distance_from_cdo_km)

    return (
        distance is not None
        and distance >= 0
        and distance <= get_regional_radius_km()
    )


def classify_event(
    magnitude: float,
    distance_from_cdo_km: float,
    reported_intensity: str | None = None,
    cdo_intensity: str | None = None,
) -> str:
    """
    PHIVOLCS-only event classification:
    - Outside magnitude monitoring coverage -> 'monitoring'
    - Inside coverage:
        * 'monitoring' when below advisory criteria
        * 'advisory' when advisory criteria are met
        * 'earthquake_alert' when configured threshold band criteria are met
    Never uses generic/epicenter reported_intensity as CDO intensity.
    """
    mag = _extract_number(magnitude)
    dist = _extract_number(distance_from_cdo_km)

    if mag is None or dist is None or not is_event_within_magnitude_coverage(mag, dist):
        return "monitoring"

    verified_cdo_rank = intensity_rank(cdo_intensity)
    advisory_min_mag = float(
        getattr(settings, "EARTHQUAKE_ADVISORY_MIN_MAGNITUDE", DEFAULT_ADVISORY_MIN_MAGNITUDE)
    )
    advisory_min_intensity = getattr(
        settings,
        "EARTHQUAKE_ADVISORY_MIN_INTENSITY",
        DEFAULT_ADVISORY_MIN_INTENSITY,
    )
    advisory_min_rank = intensity_rank(advisory_min_intensity)

    blind_zone_km = get_blind_zone_radius_km()
    if dist <= blind_zone_km:
        if verified_cdo_rank > 0 and verified_cdo_rank >= advisory_min_rank:
            return "advisory"
        if mag >= max(advisory_min_mag, 4.0):
            return "advisory"
        return "monitoring"

    band = get_threshold_band_for_distance(dist)
    if band is not None:
        min_mag = float(band.get("min_mag", 99.0))
        min_rank = intensity_rank(band.get("min_intensity"))

        if mag >= min_mag and (min_rank <= 0 or verified_cdo_rank >= min_rank):
            return "earthquake_alert"

        if mag >= advisory_min_mag or (verified_cdo_rank > 0 and verified_cdo_rank >= advisory_min_rank):
            return "advisory"

        return "monitoring"

    if mag >= advisory_min_mag or (verified_cdo_rank > 0 and verified_cdo_rank >= advisory_min_rank):
        return "advisory"

    return "monitoring"


def is_alert_currently_active(
    event: dict[str, Any],
    now_utc: datetime | None = None,
) -> bool:
    """
    Return True only when an event is classified as `earthquake_alert`, is not
    acknowledged, and now_utc is earlier than alert_expires_at.
    """
    if not isinstance(event, dict):
        return False

    classification = str(event.get("classification") or "").strip().lower()

    if classification != "earthquake_alert":
        return False

    if bool(event.get("acknowledged")):
        return False

    expires_at = parse_event_timestamp(event.get("alert_expires_at"))

    if expires_at is None:
        return False

    current_utc = now_utc or dj_timezone.now().astimezone(timezone.utc)
    return current_utc < expires_at


def is_alert_display_active(event: dict[str, Any]) -> bool:
    """Keep an unacknowledged visual alert active independently of hardware expiry."""
    if not isinstance(event, dict):
        return False
    if str(event.get("classification") or "").strip().lower() != "earthquake_alert":
        return False
    return not bool(event.get("acknowledged"))


def apply_alert_lifecycle_state(
    event: dict[str, Any],
    existing_row: dict[str, Any] | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """
    Preserve acknowledgment state and detection/expiration timestamps across
    revalidations and syncs without erasing lifecycle fields when downgrading.
    """
    current_utc = now_utc or dj_timezone.now().astimezone(timezone.utc)
    existing = existing_row if isinstance(existing_row, dict) else {}
    updated = dict(event)

    existing_detected = parse_event_timestamp(
        existing.get("alert_detected_at") or updated.get("alert_detected_at")
    )
    existing_expires = parse_event_timestamp(
        existing.get("alert_expires_at") or updated.get("alert_expires_at")
    )
    existing_ack_at = parse_event_timestamp(
        existing.get("alert_acknowledged_at")
        or existing.get("acknowledged_at")
        or updated.get("alert_acknowledged_at")
        or updated.get("acknowledged_at")
    )

    acknowledged = bool(
        existing.get("acknowledged", False)
        or updated.get("acknowledged", False)
        or existing_ack_at is not None
    )

    classification = str(updated.get("classification") or "").strip().lower()

    if classification == "earthquake_alert":
        detected_dt = existing_detected or current_utc
        expires_dt = existing_expires or (
            detected_dt + timedelta(seconds=get_alert_active_seconds())
        )
        updated["alert_detected_at"] = detected_dt.isoformat()
        updated["alert_expires_at"] = expires_dt.isoformat()
    else:
        updated["alert_detected_at"] = (
            existing_detected.isoformat() if existing_detected else None
        )
        updated["alert_expires_at"] = (
            existing_expires.isoformat() if existing_expires else None
        )

    updated["acknowledged"] = acknowledged
    if existing_ack_at is not None:
        updated["alert_acknowledged_at"] = existing_ack_at.isoformat()

    updated["alert_active"] = (
        False
        if acknowledged
        else is_alert_currently_active(updated, now_utc=current_utc)
    )
    updated["alert_display_active"] = is_alert_display_active(updated)

    return updated


def filter_events_for_feed(
    events: list[dict[str, Any]],
    min_magnitude: float | None = None,
) -> list[dict[str, Any]]:
    """Filter regional feed events by minimum magnitude and maximum CDO radius."""
    cutoff = (
        max(0.0, float(min_magnitude))
        if min_magnitude is not None
        else get_min_feed_magnitude()
    )

    filtered: list[dict[str, Any]] = []

    for event in events or []:
        if not isinstance(event, dict):
            continue

        magnitude = _extract_number(event.get("magnitude"))
        distance = _extract_number(event.get("distance_from_cdo_km"))

        if magnitude is None or magnitude < cutoff:
            continue

        if not is_event_within_regional_radius(distance):
            continue

        filtered.append(event)

    return filtered


def is_simulation_event(event: dict[str, Any]) -> bool:
    """Return True when an earthquake event is an isolated Simulation Test record."""
    if not isinstance(event, dict):
        return False

    source_val = str(event.get("source") or "").strip()
    is_sim_flag = event.get("is_simulation") is True
    return source_val == "Simulation Test" and is_sim_flag


def filter_events_for_hardware_alarm_sync(
    events: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Exclude Simulation Test records before syncing to physical alarm controllers."""
    return [
        event for event in (events or [])
        if not is_simulation_event(event)
    ]


def build_hardware_alarm_state(
    event: dict[str, Any] | None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """
    Return hardware alarm fields for a non-simulation event.
    Once expired or acknowledged, turn buzzer/LED/alert_active off.
    """
    active = is_alert_currently_active(event, now_utc=now_utc) if event else False

    if not active or not event:
        return {
            "alert_active": False,
            "buzzer_enabled": False,
            "led_enabled": False,
            "alert_pattern": "none",
        }

    return {
        "alert_active": True,
        "buzzer_enabled": True,
        "led_enabled": True,
        "led_color": event.get("led_color") or "red",
        "alert_pattern": event.get("alert_pattern") or "strobe",
    }


def _supabase_rest_headers(
    service_key: str,
    prefer: str | None = None,
) -> dict[str, str]:
    headers = {
        "apikey": service_key,
        "Content-Type": "application/json",
    }

    if not service_key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {service_key}"

    if prefer:
        headers["Prefer"] = prefer

    return headers


def _supabase_timeout() -> tuple[float, float]:
    connect_timeout = max(
        1.0,
        float(getattr(settings, "SUPABASE_CONNECT_TIMEOUT", DEFAULT_SUPABASE_CONNECT_TIMEOUT)),
    )

    read_timeout = max(
        1.0,
        float(getattr(settings, "SUPABASE_READ_TIMEOUT", DEFAULT_SUPABASE_READ_TIMEOUT)),
    )

    return connect_timeout, read_timeout


def _supabase_cache_ttl_seconds() -> float:
    return max(
        0.0,
        float(getattr(settings, "SUPABASE_CACHE_TTL_SECONDS", DEFAULT_SUPABASE_CACHE_TTL_SECONDS)),
    )


def _supabase_request_with_retry(
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    params: dict[str, Any] | None = None,
    json_payload: Any = None,
) -> requests.Response:
    retries = max(
        0,
        int(getattr(settings, "SUPABASE_FETCH_RETRIES", DEFAULT_SUPABASE_RETRIES)),
    )

    timeout = _supabase_timeout()
    last_exc: Exception | None = None

    for attempt in range(retries + 1):
        try:
            resp = requests.request(
                method=method,
                url=url,
                headers=headers,
                params=params,
                json=json_payload,
                timeout=timeout,
            )

            if resp.status_code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(0.5 * (2 ** attempt))
                continue

            return resp

        except requests.exceptions.RequestException as exc:
            last_exc = exc

            if attempt < retries:
                time.sleep(0.5 * (2 ** attempt))
                continue

            raise

    assert last_exc is not None
    raise last_exc


def _fetch_existing_monitoring_rows(
    supabase_url: str,
    service_key: str,
    external_event_ids: list[str],
) -> dict[str, dict[str, Any]]:
    """Fetch existing alert lifecycle fields for given external_event_ids."""
    lookup_ids = sorted({
        str(eid).strip()
        for eid in (external_event_ids or [])
        if eid and not str(eid).strip().lower().startswith("sim:")
    })

    if not lookup_ids:
        return {}

    ttl = _supabase_cache_ttl_seconds()
    cache_key = f"{supabase_url}:{','.join(lookup_ids)}"
    now_mono = time.monotonic()

    if ttl > 0.0 and cache_key in _MONITORING_LOOKUP_CACHE:
        cached_at, cached_rows = _MONITORING_LOOKUP_CACHE[cache_key]

        if (now_mono - cached_at) < ttl:
            return {k: dict(v) for k, v in cached_rows.items()}

    by_id: dict[str, dict[str, Any]] = {}

    chunk_size = max(
        1,
        int(getattr(settings, "SUPABASE_LOOKUP_CHUNK_SIZE", DEFAULT_SUPABASE_LOOKUP_CHUNK_SIZE)),
    )

    for idx in range(0, len(lookup_ids), chunk_size):
        chunk = lookup_ids[idx: idx + chunk_size]
        quoted_ids = ",".join(f'"{ext_id}"' for ext_id in chunk)

        response = _supabase_request_with_retry(
            "GET",
            f"{supabase_url}/rest/v1/earthquake_monitoring",
            params={
                # All columns, so unchanged rows can be skipped instead of rewritten.
                "select": "*",
                "external_event_id": f"in.({quoted_ids})",
            },
            headers=_supabase_rest_headers(service_key),
        )

        if not response.ok:
            raise RuntimeError(
                f"Supabase existing earthquake lookup failed "
                f"({response.status_code}): {response.text}"
            )

        payload = response.json()

        if isinstance(payload, list):
            for row in payload:
                if isinstance(row, dict) and row.get("external_event_id"):
                    by_id[str(row["external_event_id"]).strip()] = row

    if ttl > 0.0:
        _MONITORING_LOOKUP_CACHE[cache_key] = (now_mono, by_id)

    return by_id


def build_earthquake_notification_rows(
    events: list[dict[str, Any]],
    audiences: tuple[str, ...] = EARTHQUAKE_NOTIFICATION_AUDIENCES,
    *,
    include_simulations: bool = False,
) -> list[dict[str, Any]]:
    """
    Build deduplicated admin and clinic notification rows.

    Simulation events are excluded unless explicitly requested.
    """
    rows: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    now_iso = dj_timezone.now().astimezone(timezone.utc).isoformat()

    for event in events or []:
        if not isinstance(event, dict):
            continue

        is_sim = is_simulation_event(event)

        if is_sim and not include_simulations:
            continue

        classification = str(event.get("classification") or "").strip().lower()
        if classification not in {"earthquake_alert", "advisory"}:
            continue

        ext_id = str(
            event.get("external_event_id") or event.get("id") or ""
        ).strip()

        if not ext_id:
            continue

        mag_val = _extract_number(event.get("magnitude"))
        mag_label = f"M{mag_val:.1f}" if mag_val is not None else "Earthquake"

        place = str(event.get("place") or "Unknown Location").strip()

        source = (
            "Simulation Test"
            if is_sim
            else str(event.get("source") or "PHIVOLCS").strip()
        )

        dist_val = _extract_number(event.get("distance_from_cdo_km"))

        dist_label = (
            f"{dist_val:.1f} km from USTP CDO"
            if dist_val is not None
            else "Regional zone"
        )

        cdo_intensity = normalize_intensity(
            event.get("cdo_intensity")
            if isinstance(event.get("cdo_intensity"), str)
            else (
                str(event.get("cdo_intensity"))
                if event.get("cdo_intensity") is not None
                else None
            )
        )

        intensity_label = f" | CDO Intensity {cdo_intensity}" if cdo_intensity else ""

        prefix = "TEST / SIMULATION — " if is_sim else ""
        sim_suffix = (
            " [TEST / SIMULATION — Non-live test event]"
            if is_sim
            else ""
        )

        alert_label = "Earthquake Advisory" if classification == "advisory" else "Earthquake Alert"
        title = f"{prefix}{alert_label}: {mag_label} — {place}"

        occurred_label = format_event_time_pht(event)
        occurred_text = f" on {occurred_label}" if occurred_label else ""

        message = (
            f"{prefix}[{source}] {alert_label.lower()} for {mag_label} near {place}{occurred_text} "
            f"({dist_label}{intensity_label}). Drop, Cover, and Hold On."
            f"{sim_suffix}"
        )

        for audience in audiences:
            aud = str(audience).strip()

            if aud not in EARTHQUAKE_NOTIFICATION_AUDIENCES:
                continue

            if classification == "advisory" and aud != "clinic_staff":
                continue

            notification_type = "earthquake_advisory" if classification == "advisory" else "earthquake_alert"
            dedup_key = f"eq_{'advisory' if classification == 'advisory' else 'alert'}:{ext_id}:{aud}"

            if dedup_key in seen_keys:
                continue

            seen_keys.add(dedup_key)

            rows.append({
                "incident_id": None,
                "notification_type": notification_type,
                "earthquake_event_id": ext_id,
                "title": title,
                "message": message,
                "audience": aud,
                "magnitude": round(mag_val, 1) if mag_val is not None else None,
                "place": place,
                "distance_from_cdo_km": round(dist_val, 2) if dist_val is not None else None,
                "dedup_key": dedup_key,
                "sent_at": now_iso,
            })

    return rows


def send_expo_earthquake_push_notifications(
    events: list[dict[str, Any]],
) -> int:
    """
    Send Expo push notifications for real (non-simulation) earthquake_alert
    events to registered Expo push tokens stored in Supabase.
    """
    now_utc = dj_timezone.now().astimezone(timezone.utc)
    max_age = timedelta(seconds=EXPO_PUSH_MAX_ALERT_AGE_SECONDS)

    candidates: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for ev in events or []:
        if not isinstance(ev, dict) or is_simulation_event(ev):
            continue
        if str(ev.get("classification") or "").strip().lower() != "earthquake_alert":
            continue
        if bool(ev.get("acknowledged")):
            continue
        ext_id = str(ev.get("external_event_id") or ev.get("id") or "").strip()
        if not ext_id or ext_id in seen_ids:
            continue
        detected_at = parse_event_timestamp(ev.get("alert_detected_at"))
        if detected_at is None or now_utc - detected_at > max_age:
            continue
        seen_ids.add(ext_id)
        candidates.append(ev)

    if not candidates:
        return 0

    supabase_url = (
        getattr(settings, "SUPABASE_URL", None)
        or os.environ.get("SUPABASE_URL", "")
    ).strip().rstrip("/")

    service_key = (
        getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
        or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    ).strip()

    if not supabase_url or not service_key:
        return 0

    try:
        token_resp = _supabase_request_with_retry(
            "GET",
            f"{supabase_url}/rest/v1/push_tokens",
            params={"select": "expo_push_token", "limit": "500"},
            headers=_supabase_rest_headers(service_key),
        )

        if not token_resp.ok:
            return 0

        token_rows = token_resp.json()

        if not isinstance(token_rows, list):
            return 0

    except Exception:
        return 0

    expo_tokens: list[str] = []
    seen_tokens: set[str] = set()

    for row in token_rows:
        if not isinstance(row, dict):
            continue

        tok = str(row.get("expo_push_token") or "").strip()

        if (
            tok.startswith("ExponentPushToken[")
            or tok.startswith("ExpoPushToken[")
        ) and tok not in seen_tokens:
            seen_tokens.add(tok)
            expo_tokens.append(tok)

    if not expo_tokens:
        return 0

    expo_push_url = str(
        getattr(
            settings,
            "EXPO_PUSH_SEND_URL",
            "https://exp.host/--/api/v2/push/send",
        )
    ).strip()

    expo_access_token = str(
        getattr(settings, "EXPO_ACCESS_TOKEN", None)
        or os.environ.get("EXPO_ACCESS_TOKEN", "")
    ).strip()

    push_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
    }

    if expo_access_token:
        push_headers["Authorization"] = f"Bearer {expo_access_token}"

    alert_events: list[dict[str, Any]] = []
    for ev in candidates:
        ext_id = str(ev.get("external_event_id") or ev.get("id") or "").strip()
        if cache.add(
            f"earthquake_push_sent:{ext_id}",
            now_utc.isoformat(),
            timeout=EXPO_PUSH_SENT_MARKER_TTL_SECONDS,
        ):
            alert_events.append(ev)

    if not alert_events:
        return 0

    messages: list[dict[str, Any]] = []

    for event in alert_events:
        ext_id = str(
            event.get("external_event_id") or event.get("id") or ""
        ).strip()

        mag_val = _extract_number(event.get("magnitude"))
        mag_label = f"M{mag_val:.1f}" if mag_val is not None else "Earthquake"

        place = str(event.get("place") or "Unknown Location").strip()

        dist_val = _extract_number(event.get("distance_from_cdo_km"))

        dist_label = (
            f"{dist_val:.1f} km from USTP CDO"
            if dist_val is not None
            else "Regional zone"
        )

        occurred_label = format_event_time_pht(event)
        occurred_text = f" on {occurred_label}" if occurred_label else ""

        for tok in expo_tokens:
            messages.append({
                "to": tok,
                "sound": "default",
                "priority": "high",
                "channelId": "emergency-alerts",
                "title": f"Earthquake Alert: {mag_label} — {place}",
                "body": (
                    f"{mag_label} earthquake near {place}{occurred_text} "
                    f"({dist_label}). Drop, Cover, and Hold On."
                ),
                "data": {
                    "id": ext_id,
                    "external_event_id": ext_id,
                    "earthquake_event_id": ext_id,
                    "classification": "earthquake_alert",
                    "type": "earthquake_alert",
                    "magnitude": mag_val,
                    "place": place,
                    "distance_from_cdo_km": dist_val,
                    "depth_km": event.get("depth_km"),
                    "reported_intensity": event.get("reported_intensity"),
                    "cdo_intensity": event.get("cdo_intensity"),
                    "source": event.get("source", "PHIVOLCS"),
                    "event_occurred_at": event.get("event_occurred_at"),
                    "alert_detected_at": event.get("alert_detected_at"),
                    "alert_expires_at": event.get("alert_expires_at"),
                    "alert_active": event.get("alert_active", True),
                    "alert_display_active": event.get("alert_display_active", False),
                },
            })

    sent_count = 0

    for idx in range(0, len(messages), 100):
        chunk = messages[idx: idx + 100]

        try:
            resp = _supabase_request_with_retry(
                "POST",
                expo_push_url,
                headers=push_headers,
                json_payload=chunk,
            )

            if resp.ok:
                sent_count += len(chunk)

        except Exception:
            continue

    return sent_count


def create_earthquake_notifications_in_supabase(
    events: list[dict[str, Any]],
    audiences: tuple[str, ...] = EARTHQUAKE_NOTIFICATION_AUDIENCES,
    *,
    include_simulations: bool = False,
) -> int:
    """
    Store admin earthquake notifications in public.notification and clinic
    earthquake notifications in standalone public.responder_notification rows.
    Both tables use dedup_key so repeated feed refreshes do not create duplicates.
    """
    rows = build_earthquake_notification_rows(
        events,
        audiences=audiences,
        include_simulations=include_simulations,
    )

    if not rows:
        return 0

    supabase_url = (
        getattr(settings, "SUPABASE_URL", None)
        or os.environ.get("SUPABASE_URL", "")
    ).strip().rstrip("/")

    service_key = (
        getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
        or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    ).strip()

    if not supabase_url or not service_key:
        return 0

    request_headers = _supabase_rest_headers(
        service_key,
        prefer="resolution=ignore-duplicates,return=minimal",
    )
    admin_rows = [row for row in rows if row["audience"] == "admin"]
    clinic_rows = [
        {
            **row,
            "recipient_type": "clinic",
            "responders_id": None,
            "status": "PENDING",
            "assigned_at": row["sent_at"],
        }
        for row in rows
        if row["audience"] == "clinic_staff"
    ]

    for table, table_rows in (
        ("notification", admin_rows),
        ("responder_notification", clinic_rows),
    ):
        if not table_rows:
            continue

        response = _supabase_request_with_retry(
            "POST",
            f"{supabase_url}/rest/v1/{table}?on_conflict=dedup_key",
            headers=request_headers,
            json_payload=table_rows,
        )

        if not response.ok:
            raise RuntimeError(
                f"Supabase earthquake notification sync failed for {table} "
                f"({response.status_code}): {response.text}"
            )

    return len(rows)


def create_and_sync_simulation_earthquake(
    *,
    magnitude: float = 6.2,
    place: str = "Simulated Seismic Zone, Cagayan de Oro",
    classification: str = "earthquake_alert",
    depth_km: float = 15.0,
    distance_from_cdo_km: float = 20.0,
    reported_intensity: str | None = "VI",
    latitude: float | None = None,
    longitude: float | None = None,
    url: str = "https://earthquake.phivolcs.dost.gov.ph/",
    created_by: str | None = None,
) -> dict[str, Any]:
    """
    Create a normalized, isolated simulation earthquake record
    (source='Simulation Test', is_simulation=True) without bypassing
    coverage/parameter validation, and persist it to Supabase.
    """
    mag_val = _extract_number(magnitude)
    dist_val = _extract_number(distance_from_cdo_km)
    depth_val = _extract_number(depth_km) if depth_km is not None else None

    if mag_val is None or not (0.0 <= mag_val <= 12.0):
        raise ValueError("Simulation magnitude must be between 0.0 and 12.0.")
    if dist_val is None or dist_val < 0.0:
        raise ValueError("Simulation distance_from_cdo_km must be a non-negative number.")
    if not is_event_within_magnitude_coverage(mag_val, dist_val):
        raise ValueError(
            f"Simulation distance ({dist_val} km) exceeds monitoring coverage for magnitude {mag_val}."
        )
    if depth_val is not None and depth_val < -10.0:
        raise ValueError("Simulation depth_km cannot be less than -10.0 km.")

    now_utc = dj_timezone.now().astimezone(timezone.utc)
    occurred_iso = now_utc.isoformat()

    ext_id = (
        f"sim:{now_utc.strftime('%Y%m%d%H%M%S')}:"
        f"{uuid.uuid4().hex[:8]}"
    )

    cdo_lat, cdo_lon = get_ustp_cdo_coords()

    lat = round(float(latitude), 4) if latitude is not None else round(cdo_lat, 4)
    lon = round(float(longitude), 4) if longitude is not None else round(cdo_lon, 4)

    dist = round(dist_val, 2)
    depth = round(depth_val, 2) if depth_val is not None else None
    mag = round(mag_val, 1)

    clean_place = str(place).strip() or "Simulated Seismic Zone, Cagayan de Oro"

    formatted_place = (
        clean_place
        if clean_place.startswith("[SIMULATION]")
        else f"[SIMULATION] {clean_place}"
    )

    normalized_intensity = normalize_intensity(reported_intensity) or reported_intensity
    cdo_intensity = normalized_intensity if is_explicit_cdo_locality(clean_place) else None

    normalized_event: dict[str, Any] = {
        "id": ext_id,
        "external_event_id": ext_id,
        "magnitude": mag,
        "place": formatted_place,
        "latitude": lat,
        "longitude": lon,
        "depth_km": depth,
        "distance_from_cdo_km": dist,
        "reported_intensity": normalized_intensity,
        "cdo_intensity": cdo_intensity,
        "classification": classification,
        "source": "Simulation Test",
        "is_simulation": True,
        "simulated_by": created_by,
        "url": url,
        "event_occurred_at": occurred_iso,
        "time": int(now_utc.timestamp() * 1000),
        "evaluated_at": occurred_iso,
    }

    synced_event = sync_earthquakes_to_supabase(
        [normalized_event],
        include_simulations=True,
        return_synced=True,
    )

    return synced_event or normalized_event


def validate_and_normalize_event(
    raw_item: dict[str, Any],
    now_utc: datetime | None = None,
) -> dict[str, Any] | None:
    """Validate required fields and reject malformed, stale, or out-of-coverage events."""
    if not isinstance(raw_item, dict):
        return None

    raw_ts = _first_present(
        raw_item,
        ("occurred_at", "event_occurred_at", "time", "date_time", "datetime", "date"),
    )

    occurred_at = parse_event_timestamp(raw_ts)

    if occurred_at is None:
        return None

    current_utc = now_utc or dj_timezone.now().astimezone(timezone.utc)

    max_age_hours = float(
        getattr(settings, "EARTHQUAKE_MAX_AGE_HOURS", 24.0)
    )

    if occurred_at < (current_utc - timedelta(hours=max_age_hours)):
        return None

    if occurred_at > (current_utc + timedelta(minutes=15)):
        return None

    lat = _extract_number(_first_present(raw_item, ("latitude", "lat")))
    lon = _extract_number(_first_present(raw_item, ("longitude", "lon", "lng")))
    mag = _extract_number(_first_present(raw_item, ("magnitude", "mag")))

    if lat is None or lon is None or mag is None:
        return None

    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None

    if not (0.0 <= mag <= 12.0):
        return None

    ext_id = _build_external_event_id(raw_item, occurred_at, lat, lon)

    if not ext_id:
        return None

    cdo_lat, cdo_lon = get_ustp_cdo_coords()

    distance_km = calculate_distance_km(cdo_lat, cdo_lon, lat, lon)

    if not is_event_within_regional_radius(distance_km):
        return None

    raw_depth = _first_present(raw_item, ("depth_km", "depth"))
    depth_km: float | None = None

    d_val = _extract_number(raw_depth)

    if d_val is not None and d_val >= -10.0:
        depth_km = round(d_val, 2)

    raw_intensity = _first_present(
        raw_item,
        ("reported_intensity", "intensity", "phivolcs_intensity", "max_intensity"),
    )

    reported_intensity = normalize_intensity(
        raw_intensity
        if isinstance(raw_intensity, str)
        else (str(raw_intensity) if raw_intensity is not None else None)
    )

    locality_intensities = normalize_locality_intensities(
        raw_item.get("locality_intensities") or raw_item.get("intensities")
    )
    locality_max_intensity = highest_locality_intensity(locality_intensities)
    if intensity_rank(locality_max_intensity) > intensity_rank(reported_intensity):
        reported_intensity = locality_max_intensity

    cdo_intensity = extract_verified_cdo_intensity(
        {
            **raw_item,
            "locality_intensities": locality_intensities,
        }
    )
    other_locality_intensity = highest_locality_intensity(
        locality_intensities,
        exclude_cdo=True,
    )
    evaluated_at = dj_timezone.now().astimezone(timezone.utc)

    classification = classify_event(
        magnitude=mag,
        distance_from_cdo_km=distance_km,
        reported_intensity=reported_intensity,
        cdo_intensity=cdo_intensity,
    )

    place_raw = _first_present(raw_item, ("place", "location", "epicenter"))
    place = fix_mojibake_degrees(str(place_raw).strip()) if place_raw else ""

    if not place:
        place = f"PHIVOLCS Seismic Event ({lat:.2f}, {lon:.2f})"

    url_raw = _first_present(raw_item, ("url", "link", "bulletin_url"))

    url = (
        str(url_raw).strip()
        if url_raw
        else "https://earthquake.phivolcs.dost.gov.ph/"
    )

    return apply_alert_lifecycle_state(
        {
            "id": ext_id,
            "external_event_id": ext_id,
            "magnitude": round(mag, 1),
            "place": place,
            "latitude": round(lat, 4),
            "longitude": round(lon, 4),
            "depth_km": depth_km,
            "distance_from_cdo_km": distance_km,
            "reported_intensity": reported_intensity,
            "cdo_intensity": cdo_intensity,
            "other_locality_intensity": other_locality_intensity,
            "locality_intensities": locality_intensities,
            "classification": classification,
            "source": "PHIVOLCS",
            "url": url,
            "event_occurred_at": occurred_at.isoformat(),
            "time": int(occurred_at.timestamp() * 1000),
            "evaluated_at": evaluated_at.isoformat(),
        },
        now_utc=current_utc,
    )


def _extract_items_from_payload(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]

    if isinstance(payload, dict):
        for key in (
            "events",
            "data",
            "items",
            "earthquakes",
            "bulletins",
            "results",
            "records",
        ):
            nested = payload.get(key)

            if isinstance(nested, list):
                return [item for item in nested if isinstance(item, dict)]

            if isinstance(nested, dict):
                extracted = _extract_items_from_payload(nested)

                if extracted:
                    return extracted

    return []


def _parse_html_table_events(html_text: str) -> list[dict[str, Any]]:
    """
    Fallback parser if the configured PHIVOLCS URL returns an HTML bulletin table.
    Follows bulletin links only when PHIVOLCS marks the row as having intensity data.
    """
    rows = re.findall(
        r"\<tr[^>]*>(.*?)\</tr>",
        html_text,
        flags=re.IGNORECASE | re.DOTALL,
    )

    events: list[dict[str, Any]] = []

    for row in rows:
        cells = re.findall(
            r"\<td[^>]*>(.*?)\</td>",
            row,
            flags=re.IGNORECASE | re.DOTALL,
        )

        if len(cells) < 5:
            continue

        cleaned_cells = [
            unescape(re.sub(r"<[^>]+>", " ", cell)).replace("\xa0", " ")
            for cell in cells
        ]

        cleaned_cells = [
            re.sub(r"\s+", " ", cell).strip()
            for cell in cleaned_cells
        ]

        link_match = re.search(
            r"href\s*=\s*[\"']([^\"']+)[\"']",
            row,
            flags=re.IGNORECASE,
        )

        url = link_match.group(1).strip() if link_match else None

        has_intensity_marker = any(
            re.search(
                r"\bcolor\s*(?:=|:)\s*[\"']?\s*(?:blue|#0000ff)\b",
                cell,
                flags=re.IGNORECASE,
            )
            for cell in (cells[0], cells[4])
        )

        events.append(
            {
                "date_time": cleaned_cells[0],
                "latitude": cleaned_cells[1],
                "longitude": cleaned_cells[2],
                "depth": cleaned_cells[3],
                "magnitude": cleaned_cells[4],
                "location": cleaned_cells[5] if len(cleaned_cells) > 5 else "",
                "url": url,
                "_has_reported_intensity_marker": has_intensity_marker,
            }
        )

    return events


def _resolve_phivolcs_bulletin_url(feed_url: str, bulletin_url: str | None) -> str | None:
    if not bulletin_url:
        return None

    feed = urlparse(feed_url)
    feed_host = (feed.hostname or "").lower()
    if (
        feed.scheme.lower() != "https"
        or not feed_host
        or not (
            feed_host == "phivolcs.dost.gov.ph"
            or feed_host.endswith(".phivolcs.dost.gov.ph")
        )
    ):
        return None

    resolved = urljoin(feed_url, unescape(bulletin_url).strip().replace("\\", "/"))
    parsed = urlparse(resolved)
    try:
        port = parsed.port
    except ValueError:
        return None
    if (
        parsed.scheme.lower() != "https"
        or parsed.hostname != feed.hostname
        or parsed.username
        or parsed.password
        or port not in (None, 443)
    ):
        return None
    return resolved


def _parse_phivolcs_bulletin_intensities(
    html_text: str,
) -> list[dict[str, str]]:
    start = re.search(
        r"<!--\s*7\s+Intensity-Data\s*-->",
        html_text,
        flags=re.IGNORECASE,
    )
    if not start:
        return []

    section_start = start.end()
    end = re.search(
        r"<!--\s*End Intensities-Data\s*-->",
        html_text[section_start:],
        flags=re.IGNORECASE,
    )
    if not end:
        return []

    section = html_text[section_start : section_start + end.start()]
    section = re.sub(r"<br\s*/?>", "; ", section, flags=re.IGNORECASE)
    section = re.sub(r"<[^>]+>", " ", section)
    text = re.sub(r"\s+", " ", unescape(section)).strip()
    intensity_pattern = re.compile(
        r"\bIntensity\s*(X|IX|VIII|VII|VI|V|IV|III|II|I)\s*[-:–—]\s*"
        r"(.*?)(?=\bIntensity\s*(?:X|IX|VIII|VII|VI|V|IV|III|II|I)\s*[-:–—]|\Z)",
        flags=re.IGNORECASE,
    )

    entries: list[dict[str, str]] = []
    for match in intensity_pattern.finditer(text):
        intensity = normalize_intensity(match.group(1))
        if not intensity:
            continue
        for locality_group in re.split(r"\s*;\s*", match.group(2)):
            localities = re.split(
                r"(?:,\s*|\s+)and\s+",
                locality_group,
                flags=re.IGNORECASE,
            )
            for locality in localities:
                label = locality.strip(" \t\r\n,;:-")
                if label:
                    entries.append(
                        {"locality": label, "intensity": intensity}
                    )

    return normalize_locality_intensities(entries)


def _fetch_phivolcs_bulletin_intensities(
    bulletin_url: str,
) -> list[dict[str, str]]:
    cache_key = "phivolcs_bulletin_intensities:" + hashlib.sha256(
        bulletin_url.encode("utf-8")
    ).hexdigest()
    cached = cache.get(cache_key)
    if isinstance(cached, list):
        return [dict(entry) for entry in cached if isinstance(entry, dict)]

    try:
        response = _fetch_phivolcs_response(
            bulletin_url,
            allow_redirects=False,
        )
    except requests.exceptions.RequestException as exc:
        logger.warning("Failed to fetch PHIVOLCS bulletin %s: %s", bulletin_url, exc)
        return []

    if 300 <= response.status_code < 400:
        logger.warning(
            "Refusing redirected PHIVOLCS bulletin URL %s",
            bulletin_url,
        )
        return []

    intensities = _parse_phivolcs_bulletin_intensities(response.text)
    cache.set(
        cache_key,
        intensities,
        timeout=PHIVOLCS_BULLETIN_INTENSITY_CACHE_TTL_SECONDS,
    )
    return intensities


def _enrich_phivolcs_html_events(
    events: list[dict[str, Any]],
    feed_url: str,
) -> list[dict[str, Any]]:
    bulletin_lookups = 0
    for event in events:
        has_intensity_marker = bool(
            event.pop("_has_reported_intensity_marker", False)
        )
        bulletin_url = _resolve_phivolcs_bulletin_url(
            feed_url,
            event.get("url"),
        )
        event["url"] = bulletin_url or feed_url
        if (
            not has_intensity_marker
            or not bulletin_url
            or bulletin_lookups >= MAX_PHIVOLCS_BULLETIN_INTENSITY_LOOKUPS_PER_FEED
            or validate_and_normalize_event(event) is None
        ):
            continue

        bulletin_lookups += 1
        locality_intensities = _fetch_phivolcs_bulletin_intensities(
            bulletin_url
        )
        if not locality_intensities:
            continue

        event["locality_intensities"] = locality_intensities
        event["reported_intensity"] = highest_locality_intensity(
            locality_intensities
        )
        event["cdo_intensity"] = extract_verified_cdo_intensity(event)
        event["other_locality_intensity"] = highest_locality_intensity(
            locality_intensities,
            exclude_cdo=True,
        )

    return events


def fix_mojibake_degrees(text: str) -> str:
    """Repair a degree sign that was decoded with the wrong charset ("32Â° E" -> "32° E")."""
    return text.replace("Â°", "°").replace("Â ", " ")


# The PHIVOLCS site sends only its own certificate, without the GlobalSign intermediate
# that links it to a trusted root, so normal verification fails with "unable to get
# local issuer certificate". We verify it against certifi's roots plus that intermediate
# (downloaded from GlobalSign: CN=GlobalSign GCC R46 OV TLS CA 2025, valid until
# 2029-06-23). Certificate checking stays on.
PHIVOLCS_INTERMEDIATE_CERTS_DIR = os.path.join(os.path.dirname(__file__), "certs")
_PHIVOLCS_CA_BUNDLE_PATH: str | None = None


def get_phivolcs_ca_bundle() -> str | bool:
    """Return a CA bundle path with certifi's roots and the bundled intermediates."""
    global _PHIVOLCS_CA_BUNDLE_PATH
    if _PHIVOLCS_CA_BUNDLE_PATH and os.path.exists(_PHIVOLCS_CA_BUNDLE_PATH):
        return _PHIVOLCS_CA_BUNDLE_PATH
    try:
        import certifi
        import tempfile

        parts: list[str] = []
        with open(certifi.where(), encoding="utf-8") as fh:
            parts.append(fh.read())
        for name in sorted(os.listdir(PHIVOLCS_INTERMEDIATE_CERTS_DIR)):
            if name.endswith(".pem"):
                with open(os.path.join(PHIVOLCS_INTERMEDIATE_CERTS_DIR, name), encoding="utf-8") as fh:
                    parts.append(fh.read())
        bundle = "\n".join(parts)
        digest = hashlib.sha256(bundle.encode("utf-8")).hexdigest()[:16]
        path = os.path.join(tempfile.gettempdir(), f"safe_phivolcs_ca_{digest}.pem")
        if not os.path.exists(path):
            tmp_path = f"{path}.{os.getpid()}.tmp"
            with open(tmp_path, "w", encoding="utf-8") as fh:
                fh.write(bundle)
            os.replace(tmp_path, path)
        _PHIVOLCS_CA_BUNDLE_PATH = path
        return path
    except Exception as exc:  # fall back to requests' default verification
        logger.warning("Could not build the PHIVOLCS CA bundle: %s", exc)
        return True


def _fetch_phivolcs_response(
    feed_url: str,
    *,
    allow_redirects: bool = True,
) -> requests.Response:
    retries = max(0, int(getattr(settings, "PHIVOLCS_FETCH_RETRIES", 2)))

    connect_timeout = float(getattr(settings, "PHIVOLCS_CONNECT_TIMEOUT", 5.0))
    read_timeout = float(getattr(settings, "PHIVOLCS_READ_TIMEOUT", 15.0))
    verify_ssl = getattr(settings, "PHIVOLCS_VERIFY_SSL", True)
    if verify_ssl is True:
        verify_ssl = get_phivolcs_ca_bundle()

    headers = {
        "User-Agent": "SAFE-USTP-Clinic-Dispatch/1.0",
        "Accept": "application/json, text/html, */*",
    }

    last_exc: Exception | None = None

    for attempt in range(retries + 1):
        try:
            resp = requests.get(
                feed_url,
                timeout=(connect_timeout, read_timeout),
                headers=headers,
                verify=verify_ssl,
                allow_redirects=allow_redirects,
            )

            resp.raise_for_status()
            # PHIVOLCS serves UTF-8 without naming a charset, so requests falls back to
            # ISO-8859-1 and the degree sign turns into "Â°". Read it as UTF-8 instead.
            content_type = resp.headers.get("Content-Type", "").lower()
            if "charset" not in content_type:
                resp.encoding = "utf-8"
            return resp

        except requests.exceptions.RequestException as exc:
            last_exc = exc

            if attempt < retries:
                time.sleep(0.5 * (attempt + 1))

    assert last_exc is not None
    raise last_exc


def fetch_phivolcs_raw_events() -> list[dict[str, Any]]:
    """
    Fetch raw PHIVOLCS earthquake items from the configured source.
    Supports JSON arrays, wrapped JSON objects, and HTML bulletin tables.
    """
    feed_url = (
        getattr(settings, "PHIVOLCS_EARTHQUAKE_FEED_URL", None)
        or os.environ.get("PHIVOLCS_EARTHQUAKE_FEED_URL", "")
    ).strip()

    if not feed_url:
        return []

    resp = _fetch_phivolcs_response(feed_url)

    try:
        payload = resp.json()
        return _extract_items_from_payload(payload)
    except ValueError:
        return _enrich_phivolcs_html_events(
            _parse_html_table_events(resp.text),
            feed_url,
        )


def get_evaluated_earthquakes(
    raw_items: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    source_items = (
        raw_items
        if raw_items is not None
        else fetch_phivolcs_raw_events()
    )

    now_utc = dj_timezone.now().astimezone(timezone.utc)
    normalized: list[dict[str, Any]] = []

    for item in source_items:
        parsed = validate_and_normalize_event(item, now_utc=now_utc)

        if parsed is not None:
            normalized.append(parsed)

    normalized.sort(
        key=lambda event: event["event_occurred_at"],
        reverse=True,
    )

    return normalized


def _normalize_persisted_row(
    row: dict[str, Any],
    now_utc: datetime | None = None,
) -> dict[str, Any] | None:
    """
    Revalidate a persisted row from Supabase public.earthquake_monitoring safely:
    - Recompute classification only from magnitude, distance, and verified intensity.
    - Preserve acknowledgment state and detection/expiration timestamps.
    """
    if not isinstance(row, dict):
        return None

    ext_id_raw = row.get("external_event_id") or row.get("id")

    if not ext_id_raw:
        return None

    ext_id = str(ext_id_raw).strip()

    occurred_at = parse_event_timestamp(row.get("event_occurred_at"))

    if occurred_at is None:
        return None

    mag_val = _extract_number(row.get("magnitude"))
    dist_val = _extract_number(row.get("distance_from_cdo_km"))
    depth_val = _extract_number(row.get("depth_km"))
    lat_val = _extract_number(row.get("latitude"))
    lon_val = _extract_number(row.get("longitude"))

    if dist_val is None and lat_val is not None and lon_val is not None:
        cdo_lat, cdo_lon = get_ustp_cdo_coords()
        dist_val = calculate_distance_km(cdo_lat, cdo_lon, lat_val, lon_val)

    if not is_event_within_regional_radius(dist_val):
        return None

    reported_intensity = normalize_intensity(
        row.get("reported_intensity")
        if isinstance(row.get("reported_intensity"), str)
        else (
            str(row.get("reported_intensity"))
            if row.get("reported_intensity") is not None
            else None
        )
    )
    locality_intensities = normalize_locality_intensities(
        row.get("locality_intensities")
    )
    locality_max_intensity = highest_locality_intensity(locality_intensities)
    if intensity_rank(locality_max_intensity) > intensity_rank(reported_intensity):
        reported_intensity = locality_max_intensity

    cdo_intensity = extract_verified_cdo_intensity(
        {
            **row,
            "locality_intensities": locality_intensities,
        }
    )
    other_locality_intensity = highest_locality_intensity(
        locality_intensities,
        exclude_cdo=True,
    )

    recomputed_classification = classify_event(
        magnitude=float(mag_val),
        distance_from_cdo_km=float(dist_val),
        reported_intensity=reported_intensity,
        cdo_intensity=cdo_intensity,
    )
    classification = (
        recomputed_classification
        if recomputed_classification in VALID_EARTHQUAKE_CLASSIFICATIONS
        else "monitoring"
    )

    place_raw = row.get("place")

    place = (
        str(place_raw).strip()
        if place_raw
        else f"PHIVOLCS Seismic Event ({ext_id})"
    )

    current_utc = now_utc or dj_timezone.now().astimezone(timezone.utc)

    evaluated_dt = parse_event_timestamp(row.get("evaluated_at"))

    evaluated_at = (
        evaluated_dt.isoformat()
        if evaluated_dt
        else occurred_at.isoformat()
    )

    detected_dt = parse_event_timestamp(row.get("alert_detected_at"))
    expires_dt = parse_event_timestamp(row.get("alert_expires_at"))
    ack_at_dt = parse_event_timestamp(
        row.get("alert_acknowledged_at") or row.get("acknowledged_at")
    )

    acknowledged = bool(row.get("acknowledged", False) or ack_at_dt is not None)

    source_str = str(row.get("source") or "PHIVOLCS").strip()

    event_dict: dict[str, Any] = {
        "id": ext_id,
        "external_event_id": ext_id,
        "magnitude": round(mag_val, 1) if mag_val is not None else None,
        "place": place,
        "depth_km": round(depth_val, 2) if depth_val is not None else None,
        "distance_from_cdo_km": round(dist_val, 2) if dist_val is not None else 0.0,
        "reported_intensity": reported_intensity,
        "cdo_intensity": cdo_intensity,
        "other_locality_intensity": other_locality_intensity,
        "locality_intensities": locality_intensities,
        "classification": classification,
        "source": source_str,
        "is_simulation": (
            source_str == "Simulation Test"
            and bool(row.get("is_simulation", False))
        ),
        "url": str(
            row.get("url") or "https://earthquake.phivolcs.dost.gov.ph/"
        ).strip(),
        "event_occurred_at": occurred_at.isoformat(),
        "time": int(occurred_at.timestamp() * 1000),
        "evaluated_at": evaluated_at,
        "alert_detected_at": detected_dt.isoformat() if detected_dt else None,
        "alert_expires_at": expires_dt.isoformat() if expires_dt else None,
        "acknowledged": acknowledged,
    }
    if ack_at_dt is not None:
        event_dict["alert_acknowledged_at"] = ack_at_dt.isoformat()

    event_dict = apply_alert_lifecycle_state(event_dict, existing_row=row, now_utc=current_utc)

    if lat_val is not None:
        event_dict["latitude"] = round(lat_val, 4)

    if lon_val is not None:
        event_dict["longitude"] = round(lon_val, 4)

    return event_dict


def fetch_earthquakes_from_supabase(
    limit: int | None = None,
    alerts_only: bool = False,
) -> list[dict[str, Any]]:
    """
    Read persisted earthquake monitoring rows from Supabase via PostgREST
    over the configured history window, ordered by event_occurred_at descending.

    alerts_only reads only earthquake_alert rows (usually none or a few): one small
    query instead of paging through the whole history.
    """
    supabase_url = (
        getattr(settings, "SUPABASE_URL", None)
        or os.environ.get("SUPABASE_URL", "")
    ).rstrip("/")

    service_key = (
        getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
        or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    )

    if not supabase_url or not service_key:
        return []

    now_utc = dj_timezone.now().astimezone(timezone.utc)

    history_days = get_history_max_age_days()
    cutoff_dt = now_utc - timedelta(days=history_days)
    cutoff_iso = cutoff_dt.isoformat()

    page_size = max(
        1,
        int(getattr(settings, "EARTHQUAKE_HISTORY_PAGE_SIZE", DEFAULT_SUPABASE_PAGE_SIZE)),
    )

    max_total_rows = max(
        page_size,
        int(getattr(settings, "EARTHQUAKE_HISTORY_MAX_ROWS", MAX_SUPABASE_HISTORY_ROWS)),
    )

    target_cap = (
        min(int(limit), max_total_rows)
        if limit is not None
        else max_total_rows
    )

    ttl = _supabase_cache_ttl_seconds()

    cache_key = f"{supabase_url}:{target_cap}:{page_size}:{history_days}:{'alerts' if alerts_only else 'all'}"
    now_mono = time.monotonic()

    shared_version = _shared_history_version() if ttl > 0.0 else None

    if ttl > 0.0 and cache_key in _PERSISTED_HISTORY_CACHE:
        cached_at, cached_version, cached_rows = _PERSISTED_HISTORY_CACHE[cache_key]

        if (now_mono - cached_at) < ttl and cached_version == shared_version:
            return [dict(item) for item in cached_rows]

    offset = 0
    collected_raw_rows: list[dict[str, Any]] = []

    while len(collected_raw_rows) < target_cap:
        batch_limit = min(
            page_size,
            target_cap - len(collected_raw_rows),
        )

        response = _supabase_request_with_retry(
            "GET",
            f"{supabase_url}/rest/v1/earthquake_monitoring",
            params={
                "select": (
                    "id,external_event_id,magnitude,place,depth_km,distance_from_cdo_km,"
                    "reported_intensity,cdo_intensity,locality_intensities,"
                    "classification,source,event_occurred_at,evaluated_at,"
                    "alert_detected_at,alert_expires_at,alert_active,"
                    "alert_display_active,acknowledged"
                ),
                "event_occurred_at": f"gte.{cutoff_iso}",
                **({"classification": "eq.earthquake_alert"} if alerts_only else {}),
                "order": "event_occurred_at.desc",
                "limit": str(batch_limit),
                "offset": str(offset),
            },
            headers=_supabase_rest_headers(service_key),
        )

        if not response.ok:
            raise RuntimeError(
                f"Supabase earthquake fetch failed "
                f"({response.status_code}): {response.text}"
            )

        payload = response.json()

        if not isinstance(payload, list) or not payload:
            break

        dict_rows = [
            row for row in payload
            if isinstance(row, dict)
        ]

        collected_raw_rows.extend(dict_rows)

        if len(payload) < batch_limit:
            break

        offset += len(payload)

    normalized: list[dict[str, Any]] = []

    for row in collected_raw_rows:
        occurred_at = parse_event_timestamp(row.get("event_occurred_at"))

        if occurred_at is None or occurred_at < cutoff_dt:
            continue

        parsed = _normalize_persisted_row(
            row,
            now_utc=now_utc,
        )

        if parsed is not None:
            normalized.append(parsed)

    normalized.sort(
        key=lambda event: event["event_occurred_at"],
        reverse=True,
    )

    if ttl > 0.0:
        _PERSISTED_HISTORY_CACHE[cache_key] = (
            now_mono,
            shared_version,
            normalized,
        )

    return normalized


def sync_alert_hardware_state(
    events: list[dict[str, Any]],
) -> None:
    """
    Update server-side alert output state when an active, unexpired,
    unacknowledged earthquake_alert is present.

    Simulation Test records are explicitly excluded.
    """
    supabase_url = (
        getattr(settings, "SUPABASE_URL", None)
        or os.environ.get("SUPABASE_URL", "")
    ).rstrip("/")

    service_key = (
        getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
        or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    )

    table_name = getattr(
        settings,
        "EARTHQUAKE_HARDWARE_STATE_TABLE",
        "earthquake_alert_state",
    )

    if not supabase_url or not service_key or not table_name:
        return

    now_utc = dj_timezone.now().astimezone(timezone.utc)

    hardware_events = filter_events_for_hardware_alarm_sync(events)

    active_alert = next(
        (
            event
            for event in hardware_events
            if is_alert_currently_active(event, now_utc=now_utc)
        ),
        None,
    )

    alarm_state = build_hardware_alarm_state(
        active_alert,
        now_utc=now_utc,
    )

    now_iso = now_utc.isoformat()

    payload = {
        "device_id": getattr(
            settings,
            "EARTHQUAKE_HARDWARE_DEVICE_ID",
            "clinic-alarm-controller",
        ),
        "alert_active": alarm_state["alert_active"],
        "acknowledged": False if active_alert is not None else True,
        "active_event_id": (
            active_alert.get("external_event_id")
            if active_alert
            else None
        ),
        "classification": (
            active_alert.get("classification")
            if active_alert
            else "monitoring"
        ),
        "buzzer_enabled": alarm_state["buzzer_enabled"],
        "led_enabled": alarm_state["led_enabled"],
        "alert_pattern": alarm_state["alert_pattern"],
        "updated_at": now_iso,
    }

    response = _supabase_request_with_retry(
        "POST",
        f"{supabase_url}/rest/v1/{table_name}?on_conflict=device_id",
        headers=_supabase_rest_headers(
            service_key,
            prefer="resolution=merge-duplicates,return=minimal",
        ),
        json_payload=payload,
    )

    if not response.ok:
        raise RuntimeError(
            f"Supabase hardware state sync failed "
            f"({response.status_code}): {response.text}"
        )


# Bookkeeping column that changes on every evaluation; on its own it is not a change.
_MONITORING_ROW_IGNORED_FIELDS = frozenset({"evaluated_at"})


def _comparable_monitoring_value(value: Any) -> Any:
    if value is None or value == "" or value == []:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return round(float(value), 6)
    if isinstance(value, str):
        text = value.strip()
        try:
            return round(float(text), 6)
        except ValueError:
            pass
        try:  # timestamps: Supabase and Python format the same instant differently
            parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return round(parsed.timestamp(), 3)
        except ValueError:
            return text
    if isinstance(value, (list, dict)):
        return json.dumps(value, sort_keys=True, default=str)
    return value


def _monitoring_row_unchanged(row: dict[str, Any], existing_row: dict[str, Any] | None) -> bool:
    """
    True when writing ``row`` would not change the stored row. Every write to
    earthquake_monitoring is broadcast by Supabase Realtime to every open app, so
    rewriting ~560 unchanged rows each sync flooded phones and kiosks.
    """
    if not existing_row:
        return False
    for field, value in row.items():
        if field in _MONITORING_ROW_IGNORED_FIELDS:
            continue
        if field not in existing_row:
            return False
        if _comparable_monitoring_value(value) != _comparable_monitoring_value(existing_row[field]):
            return False
    return True


def sync_earthquakes_to_supabase(
    events: list[dict[str, Any]],
    *,
    include_simulations: bool = False,
    return_synced: bool = False,
) -> dict[str, Any] | None:
    """
    Upsert validated earthquake event fields into public.earthquake_monitoring,
    preserving existing alert lifecycle state and keeping simulations isolated.
    """
    supabase_url = (
        getattr(settings, "SUPABASE_URL", None)
        or os.environ.get("SUPABASE_URL", "")
    ).rstrip("/")

    service_key = (
        getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
        or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    )

    if not supabase_url or not service_key or not events:
        return None

    now_utc = dj_timezone.now().astimezone(timezone.utc)

    candidate_ids = [
        str(ev.get("external_event_id") or ev.get("id")).strip()
        for ev in events
        if (ev.get("external_event_id") or ev.get("id"))
        and ev.get("event_occurred_at")
    ]

    existing_by_id = _fetch_existing_monitoring_rows(
        supabase_url,
        service_key,
        candidate_ids,
    )

    rows_by_ext_id: dict[str, dict[str, Any]] = {}
    synced_events: list[dict[str, Any]] = []

    for event in events:
        ext_id = event.get("external_event_id") or event.get("id")
        occurred_at = event.get("event_occurred_at")

        if not ext_id or not occurred_at:
            continue

        key = str(ext_id).strip()

        # Simulation rows read back from Supabase lack the in-memory simulation flag,
        # so also go by their "sim:" id; otherwise every sync rewrote all test alerts.
        if not include_simulations and (
            is_simulation_event(event) or key.lower().startswith("sim:")
        ):
            continue

        lifecycle_event = apply_alert_lifecycle_state(
            event,
            existing_row=existing_by_id.get(key),
            now_utc=now_utc,
        )
        existing_row = existing_by_id.get(key) or {}
        locality_intensities = (
            lifecycle_event.get("locality_intensities")
            or existing_row.get("locality_intensities")
            or []
        )
        has_current_locality_report = bool(
            lifecycle_event.get("locality_intensities")
        )

        rows_by_ext_id[key] = {
            "external_event_id": key,
            "magnitude": lifecycle_event.get("magnitude"),
            "place": lifecycle_event.get("place"),
            "depth_km": lifecycle_event.get("depth_km"),
            "distance_from_cdo_km": lifecycle_event.get("distance_from_cdo_km"),
            "reported_intensity": (
                lifecycle_event.get("reported_intensity")
                or existing_row.get("reported_intensity")
            ),
            "cdo_intensity": (
                lifecycle_event.get("cdo_intensity")
                or (
                    None
                    if has_current_locality_report
                    else existing_row.get("cdo_intensity")
                )
            ),
            "locality_intensities": locality_intensities,
            "classification": lifecycle_event.get("classification", "monitoring"),
            "source": lifecycle_event.get("source", "PHIVOLCS"),
            "event_occurred_at": occurred_at,
            "evaluated_at": lifecycle_event.get("evaluated_at") or now_utc.isoformat(),
            "alert_detected_at": lifecycle_event.get("alert_detected_at"),
            "alert_expires_at": lifecycle_event.get("alert_expires_at"),
            "alert_active": lifecycle_event.get("alert_active", False),
            "alert_display_active": lifecycle_event.get("alert_display_active", False),
            "acknowledged": lifecycle_event.get("acknowledged", False),
        }

        synced_events.append(lifecycle_event)

    rows = [
        row
        for key, row in rows_by_ext_id.items()
        if not _monitoring_row_unchanged(row, existing_by_id.get(key))
    ]

    if not rows:
        return None

    response = _supabase_request_with_retry(
        "POST",
        f"{supabase_url}/rest/v1/earthquake_monitoring?on_conflict=external_event_id",
        headers=_supabase_rest_headers(
            service_key,
            prefer="resolution=merge-duplicates,return=minimal",
        ),
        json_payload=rows,
    )

    if not response.ok:
        raise RuntimeError(
            f"Supabase earthquake sync failed "
            f"({response.status_code}): {response.text}"
        )

    clear_earthquake_caches()

    notification_events = [
        event
        for event in synced_events
        if include_simulations or not is_simulation_event(event)
    ]

    if notification_events:
        create_earthquake_notifications_in_supabase(
            notification_events,
            include_simulations=include_simulations,
        )

    real_alert_events = [
        event
        for event in synced_events
        if not is_simulation_event(event)
    ]

    if real_alert_events and getattr(settings, "ENABLE_EXPO_PUSH_ALERTS", True):
        try:
            send_expo_earthquake_push_notifications(real_alert_events)
        except Exception:
            pass

    if getattr(settings, "ENABLE_EARTHQUAKE_HARDWARE_SYNC", False):
        hardware_events = filter_events_for_hardware_alarm_sync(
            synced_events
        )
        sync_alert_hardware_state(hardware_events)

    if return_synced and synced_events:
        return synced_events[0]

    return None