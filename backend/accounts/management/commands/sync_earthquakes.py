
import logging
import math

from datetime import timezone

from django.conf import settings
from django.core.cache import cache
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone as dj_timezone

from accounts.earthquake_service import (
    EARTHQUAKE_FEED_CACHE_KEY,
    EARTHQUAKE_LIVE_FETCH_KEY,
    fetch_earthquakes_from_supabase,
    filter_events_for_hardware_alarm_sync,
    get_evaluated_earthquakes,
    get_ustp_cdo_coords,
    is_alert_currently_active,
    sync_alert_hardware_state,
    sync_earthquakes_to_supabase,
)

from accounts.views import (
    _get_earthquake_monitoring_metadata,
    _merge_and_deduplicate_events,
)


logger = logging.getLogger(__name__)

DEFAULT_CACHE_KEY = EARTHQUAKE_FEED_CACHE_KEY
DEFAULT_CACHE_TIMEOUT_SECONDS = 10
# Longer than a few timer runs, short enough that web requests take over if it stops.
LIVE_FETCH_CLAIM_SECONDS = 120


class Command(BaseCommand):
    help = (
        "Fetch, validate, classify, and sync PHIVOLCS earthquake "
        "monitoring events and alert notifications."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--cache-timeout",
            type=int,
            default=int(
                getattr(
                    settings,
                    "EARTHQUAKE_CACHE_TIMEOUT_SECONDS",
                    DEFAULT_CACHE_TIMEOUT_SECONDS,
                )
            ),
            help=(
                "Cache TTL in seconds for the evaluated earthquake "
                "payload (default: 10)."
            ),
        )

        parser.add_argument(
            "--skip-supabase",
            action="store_true",
            help=(
                "Evaluate and cache events without writing to Supabase."
            ),
        )

    def handle(self, *args, **options):
        cache_timeout = max(
            10,
            int(options["cache_timeout"]),
        )

        skip_supabase = bool(options["skip_supabase"])

        now_utc = dj_timezone.now().astimezone(timezone.utc)

        # ---------------------------------------------------------
        # 1. Fetch and evaluate PHIVOLCS earthquake events
        # ---------------------------------------------------------
        # This command asks PHIVOLCS, so web requests do not have to.
        cache.set(EARTHQUAKE_LIVE_FETCH_KEY, True, timeout=LIVE_FETCH_CLAIM_SECONDS)

        try:
            evaluated_events = get_evaluated_earthquakes()

            if not isinstance(evaluated_events, list):
                evaluated_events = []

            if not skip_supabase:
                sync_earthquakes_to_supabase(evaluated_events)

        except Exception as exc:
            logger.exception(
                "Failed to sync PHIVOLCS earthquake events."
            )

            raise CommandError(
                f"PHIVOLCS sync failed: {exc}"
            ) from exc

        # ---------------------------------------------------------
        # 2. Retrieve persisted earthquake events
        # ---------------------------------------------------------
        persisted_events = []

        if not skip_supabase:
            try:
                persisted_events = fetch_earthquakes_from_supabase()

                if not isinstance(persisted_events, list):
                    persisted_events = []

            except Exception as db_exc:
                logger.warning(
                    "Could not read persisted earthquakes after sync: %s",
                    db_exc,
                )

        # ---------------------------------------------------------
        # 3. Merge and deduplicate earthquake events
        # ---------------------------------------------------------
        merged_events = _merge_and_deduplicate_events(
            persisted_events,
            evaluated_events,
        )

        if not isinstance(merged_events, list):
            merged_events = []

        # ---------------------------------------------------------
        # 4. Update the current alert state
        # ---------------------------------------------------------
        for event in merged_events:
            if not isinstance(event, dict):
                continue

            event["alert_active"] = is_alert_currently_active(
                event,
                now_utc=now_utc,
            )

        # ---------------------------------------------------------
        # 5. Synchronize hardware alarm states
        # ---------------------------------------------------------
        if (
            not skip_supabase
            and getattr(
                settings,
                "ENABLE_EARTHQUAKE_HARDWARE_SYNC",
                False,
            )
        ):
            try:
                hardware_candidates = (
                    filter_events_for_hardware_alarm_sync(
                        merged_events
                    )
                )

                sync_alert_hardware_state(
                    hardware_candidates
                )

            except Exception as hw_exc:
                logger.warning(
                    "Hardware alarm state sync failed during "
                    "scheduled run: %s",
                    hw_exc,
                )

        # ---------------------------------------------------------
        # 6. Get USTP CDO monitoring configuration
        # ---------------------------------------------------------
        cdo_lat, cdo_lon = get_ustp_cdo_coords()

        radius_km, magnitude_monitoring_radii = (
            _get_earthquake_monitoring_metadata()
        )

        blind_zone_km = float(
            getattr(
                settings,
                "EARTHQUAKE_BLIND_ZONE_RADIUS_KM",
                15.0,
            )
        )

        try:
            min_magnitude_filter = float(
                getattr(
                    settings,
                    "EARTHQUAKE_MIN_FEED_MAGNITUDE",
                    0.0,
                )
            )

            if (
                not math.isfinite(min_magnitude_filter)
                or min_magnitude_filter < 0
            ):
                min_magnitude_filter = 0.0

        except (TypeError, ValueError):
            min_magnitude_filter = 0.0

        # ---------------------------------------------------------
        # 7. Build the cached earthquake feed payload
        # ---------------------------------------------------------
        payload = {
            "center": {
                "latitude": cdo_lat,
                "longitude": cdo_lon,
            },

            "radius_km": radius_km,

            "blind_zone_km": blind_zone_km,

            "magnitude_monitoring_radii": (
                magnitude_monitoring_radii
            ),

            "min_magnitude_filter": min_magnitude_filter,

            "source": "PHIVOLCS",

            "events": merged_events,

            "phivolcs_reference_url": (
                "https://www.phivolcs.dost.gov.ph/"
            ),
        }

        cache.set(
            DEFAULT_CACHE_KEY,
            payload,
            timeout=cache_timeout,
        )

        # ---------------------------------------------------------
        # 8. Calculate synchronization statistics
        # ---------------------------------------------------------
        valid_events = [
            event
            for event in merged_events
            if isinstance(event, dict)
        ]

        alert_events_count = sum(
            1
            for event in valid_events
            if str(
                event.get("classification") or ""
            ).strip().lower() == "earthquake_alert"
        )

        active_alerts_count = sum(
            1
            for event in valid_events
            if bool(event.get("alert_active"))
        )

        # ---------------------------------------------------------
        # 9. Display command result
        # ---------------------------------------------------------
        self.stdout.write(
            self.style.SUCCESS(
                f"Synced {len(evaluated_events)} validated "
                f"PHIVOLCS event(s) "
                f"({alert_events_count} earthquake_alert event(s), "
                f"{active_alerts_count} active alert(s)); "
                f"cached {len(valid_events)} total event(s) "
                f"(cache TTL: {cache_timeout}s, "
                f"monitoring radius: {radius_km} km, "
                f"minimum magnitude: {min_magnitude_filter}, "
                f"supabase={'skipped' if skip_supabase else 'synced'})."
            )
        )
