from datetime import timezone
import base64
import binascii
import logging
import math
import os
import random
import re
import secrets
import requests
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model
from django.core.exceptions import ValidationError
from django.core.cache import cache
from django.core.mail import send_mail
from django.db import transaction
from django.http import JsonResponse
from django.utils import timezone as dj_timezone
from django.utils.decorators import method_decorator
from django.views.decorators.gzip import gzip_page
from rest_framework import generics, permissions, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView
from django.contrib.auth.password_validation import validate_password


from .earthquake_service import (
    EARTHQUAKE_FEED_CACHE_KEY,
    EARTHQUAKE_LIVE_FETCH_KEY,
    build_hardware_alarm_state,
    classify_event,
    clear_earthquake_caches,
    create_and_sync_simulation_earthquake,
    create_earthquake_notifications_in_supabase,
    fetch_earthquakes_from_supabase,
    filter_events_for_feed,
    get_evaluated_earthquakes,
    get_min_feed_magnitude,
    get_ustp_cdo_coords,
    is_alert_display_active,
    is_alert_currently_active,
    is_simulation_event,
    parse_event_timestamp,
    sync_alert_hardware_state,
    sync_earthquakes_to_supabase,
)
from .models import KioskDevice, UserProfile
from .serializers import (
    AuthTokenSerializer,
    ClinicPortalAuthTokenSerializer,
    MobileAuthTokenSerializer,
    RegisterSerializer,
)
from .supabase_tokens import SupabaseTokenNotConfigured, create_supabase_access_token
from .utils import (
    PROFILE_AVATAR_MAX_BYTES,
    SupabaseNotConfigured,
    SupabaseRequestFailed,
    delete_profile_avatar,
    detect_avatar_image_type,
    get_profile_avatar_url,
    sync_user_to_supabase,
    upload_profile_avatar,
)


User = get_user_model()
logger = logging.getLogger(__name__)


# Cache-backed secure OTP constants (10 mins expiration, max 5 attempts)
OTP_EXPIRY_SECONDS = 600
MAX_ATTEMPTS = 5
SUPABASE_SYNC_ERROR_COOLDOWN_SECONDS = 60


def _event_dedup_key(event: dict) -> str:
    ext_id = event.get("external_event_id") or event.get("id")
    if ext_id:
        return str(ext_id).strip()
    occurred = event.get("event_occurred_at") or event.get("time") or ""
    place = str(event.get("place") or "").strip().lower()
    mag = event.get("magnitude")
    return f"fallback|{occurred}|{place}|{mag}"


def _event_sort_tuple(event: dict) -> tuple[float, float]:
    eval_dt = parse_event_timestamp(event.get("evaluated_at"))
    occ_dt = parse_event_timestamp(event.get("event_occurred_at") or event.get("time"))
    eval_ts = eval_dt.timestamp() if eval_dt else 0.0
    occ_ts = occ_dt.timestamp() if occ_dt else 0.0
    return (eval_ts, occ_ts)


def _merge_verified_intensity_fields(
    preferred: dict,
    fallback: dict,
) -> dict:
    merged = dict(preferred)
    preferred_cdo_intensity = merged.get("cdo_intensity")
    if merged.get("locality_intensities"):
        return merged

    for field in (
        "reported_intensity",
        "cdo_intensity",
        "other_locality_intensity",
        "locality_intensities",
    ):
        if not merged.get(field) and fallback.get(field):
            merged[field] = fallback[field]

    magnitude = merged.get("magnitude")
    distance = merged.get("distance_from_cdo_km")
    if (
        not preferred_cdo_intensity
        and merged.get("cdo_intensity")
        and isinstance(magnitude, (int, float))
        and isinstance(distance, (int, float))
    ):
        merged["classification"] = classify_event(
            magnitude=magnitude,
            distance_from_cdo_km=distance,
            reported_intensity=merged.get("reported_intensity"),
            cdo_intensity=merged["cdo_intensity"],
        )
    return merged


def _merge_and_deduplicate_events(*event_lists: list[dict]) -> list[dict]:
    merged: dict[str, dict] = {}
    for event_list in event_lists:
        if not event_list:
            continue
        for ev in event_list:
            if not isinstance(ev, dict):
                continue
            key = _event_dedup_key(ev)
            existing = merged.get(key)
            if existing is None:
                merged[key] = ev
            elif _event_sort_tuple(ev) >= _event_sort_tuple(existing):
                merged[key] = _merge_verified_intensity_fields(ev, existing)
            else:
                merged[key] = _merge_verified_intensity_fields(existing, ev)

    result = list(merged.values())
    result.sort(
        key=lambda e: parse_event_timestamp(e.get("event_occurred_at") or e.get("time"))
        or parse_event_timestamp("1970-01-01T00:00:00Z"),
        reverse=True,
    )
    return result


def _enrich_event_alert_state(event: dict, now_utc=None) -> dict:
    current_utc = now_utc or dj_timezone.now().astimezone(timezone.utc)
    enriched = dict(event)
    detected_dt = parse_event_timestamp(enriched.get("alert_detected_at"))
    expires_dt = parse_event_timestamp(enriched.get("alert_expires_at"))
    acknowledged_dt = parse_event_timestamp(
        enriched.get("alert_acknowledged_at") or enriched.get("acknowledged_at")
    )

    enriched["alert_detected_at"] = (
        detected_dt.isoformat() if detected_dt else enriched.get("alert_detected_at")
    )
    enriched["alert_expires_at"] = (
        expires_dt.isoformat() if expires_dt else enriched.get("alert_expires_at")
    )
    enriched["acknowledged"] = bool(
        enriched.get("acknowledged", False) or acknowledged_dt is not None
    )
    if acknowledged_dt:
        enriched["alert_acknowledged_at"] = acknowledged_dt.isoformat()
    enriched["alert_active"] = is_alert_currently_active(enriched, now_utc=current_utc)
    enriched["alert_display_active"] = is_alert_display_active(enriched)
    return enriched


# The feed used to write every event back to Supabase on every app poll (each phone
# and kiosk polls every 5 s), which slowed every response. The 30-second sync timer
# does this job now; the feed only fills in if no sync happened for this long.
FEED_SYNC_INTERVAL_SECONDS = 30


def _try_sync_earthquakes_throttled(events: list[dict], context_label: str) -> None:
    if not events:
        return
    error_cache_key = "earthquake_supabase_sync_error_cooldown"
    if cache.get(error_cache_key):
        return
    if not cache.add("earthquake_feed_sync_recent", True, timeout=FEED_SYNC_INTERVAL_SECONDS):
        return
    try:
        sync_earthquakes_to_supabase(events, include_simulations=False)
        cache.delete(error_cache_key)
    except Exception as sync_err:
        cache.set(error_cache_key, str(sync_err), timeout=SUPABASE_SYNC_ERROR_COOLDOWN_SECONDS)
        logger.warning(f"Earthquake Supabase sync failed ({context_label}): {str(sync_err)}")


def _safe_fetch_persisted_earthquakes() -> list[dict]:
    try:
        return fetch_earthquakes_from_supabase()
    except Exception as db_err:
        logger.warning(f"Failed to read persisted earthquakes from Supabase: {str(db_err)}")
        return []


def _get_earthquake_monitoring_metadata() -> tuple[float, list[dict]]:
    """
    Returns the configured magnitude-based monitoring radius bands.

    These bands control feed coverage only. They do not determine whether an
    event is an advisory or an earthquake alert; classification remains the
    responsibility of earthquake_service.
    """
    configured_bands = getattr(
        settings,
        "EARTHQUAKE_MAGNITUDE_MONITORING_RADII",
        None,
    )

    valid_bands = []
    if isinstance(configured_bands, (list, tuple)):
        for band in configured_bands:
            if not isinstance(band, dict):
                continue

            try:
                min_magnitude = float(band.get("min_magnitude"))
                max_magnitude = float(band.get("max_magnitude"))
                radius_km = float(band.get("radius_km"))
            except (TypeError, ValueError):
                continue

            if (
                not all(math.isfinite(value) for value in (
                    min_magnitude,
                    max_magnitude,
                    radius_km,
                ))
                or min_magnitude < 0
                or max_magnitude < min_magnitude
                or radius_km <= 0
            ):
                continue

            valid_bands.append({
                "min_magnitude": min_magnitude,
                "max_magnitude": max_magnitude,
                "radius_km": radius_km,
            })

    if valid_bands:
        valid_bands.sort(key=lambda item: item["min_magnitude"])
        max_radius = max(item["radius_km"] for item in valid_bands)
        return max_radius, valid_bands

    fallback_radius = getattr(
        settings,
        "EARTHQUAKE_MONITORING_MAX_DISTANCE_KM",
        getattr(settings, "EARTHQUAKE_REGIONAL_RADIUS_KM", 600.0),
    )
    try:
        fallback_radius = float(fallback_radius)
    except (TypeError, ValueError):
        fallback_radius = 600.0

    if not math.isfinite(fallback_radius) or fallback_radius <= 0:
        fallback_radius = 600.0

    return fallback_radius, []


def _is_clinic_staff_or_admin(user) -> bool:
    if not user or not getattr(user, "is_authenticated", False):
        return False
    if getattr(user, "is_superuser", False) or getattr(user, "is_staff", False):
        return True
    profile = getattr(user, "profile", None)
    role = (getattr(profile, "role", "") or "").strip().lower()
    return role in {"clinic_staff", "clinic_portal", "admin"}


def _is_admin_user(user) -> bool:
    if not user or not getattr(user, "is_authenticated", False):
        return False
    if getattr(user, "is_superuser", False) or getattr(user, "is_staff", False):
        return True
    profile = getattr(user, "profile", None)
    role = (getattr(profile, "role", "") or "").strip().lower()
    return role == "admin"


def _sync_user_profile_with_supabase(user, profile) -> tuple[bool, str | None]:
    try:
        sync_user_to_supabase(user, profile)
        return True, None
    except (SupabaseNotConfigured, SupabaseRequestFailed) as exc:
        err_str = getattr(exc, "detail", str(exc))
        lower_err = str(err_str).lower()
        if (
            "409" in lower_err
            or "already exists" in lower_err
            or "duplicate key value" in lower_err
            or "violates unique constraint" in lower_err
        ):
            return True, None
        return False, str(err_str)
    except Exception as exc:
        err_str = str(exc)
        lower_err = err_str.lower()
        if (
            "409" in lower_err
            or "already exists" in lower_err
            or "duplicate key value" in lower_err
            or "violates unique constraint" in lower_err
        ):
            return True, None
        return False, err_str


def _serialize_user_payload(user, profile) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "name": profile.name,
        "student_id": profile.student_id,
        "course": profile.course,
        "phone_number": profile.phone_number,
        "role": profile.role,
        "avatar_url": get_profile_avatar_url(profile),
    }


def _run_in_parallel(*calls: Callable[[], Any]) -> list[Any]:
    """
    Run independent Supabase requests at the same time and return their results in order.
    The first exception is re-raised. The calls must not use the Django database.
    """
    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        return [future.result() for future in [pool.submit(call) for call in calls]]


def _get_supabase_admin_config() -> tuple[str, str, dict[str, str]]:
    supabase_url = (
        getattr(settings, "SUPABASE_URL", None) or os.environ.get("SUPABASE_URL", "")
    ).strip().rstrip("/")
    service_key = (
        getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
        or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    ).strip()

    headers = {
        "apikey": service_key,
        "Content-Type": "application/json",
    }
    if service_key and not service_key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {service_key}"

    return supabase_url, service_key, headers


def _resolve_supabase_user_ids(user, supabase_url: str, headers: dict[str, str]) -> list[str]:
    candidate_ids: list[str] = []
    if getattr(user, "id", None) is not None:
        candidate_ids.append(str(user.id).strip())

    username = (getattr(user, "username", "") or "").strip()
    email = (getattr(user, "email", "") or "").strip()

    for filter_param in (
        {"username": f"eq.{username}"} if username else None,
        {"email": f"eq.{email}"} if email else None,
    ):
        if not filter_param:
            continue
        try:
            lookup_resp = requests.get(
                f"{supabase_url}/rest/v1/user",
                headers=headers,
                params={"select": "user_id,id", **filter_param},
                timeout=10,
            )
            if lookup_resp.ok and isinstance(lookup_resp.json(), list):
                for u_row in lookup_resp.json():
                    if not isinstance(u_row, dict):
                        continue
                    for key in ("user_id", "id"):
                        val = u_row.get(key)
                        if val is not None and str(val).strip() and str(val).strip() not in candidate_ids:
                            candidate_ids.append(str(val).strip())
        except requests.RequestException as lookup_exc:
            logger.warning("Failed to look up Supabase user ID for %s: %s", username or email, lookup_exc)

    return candidate_ids


def _normalize_incident_history_item(
    row: dict,
    type_lookup: dict[str, str],
    location_lookup: dict[str, str],
) -> dict:
    incident_id = row.get("incident_id") if row.get("incident_id") is not None else row.get("id")

    raw_type_id = (
        row.get("incident_types_id")
        if row.get("incident_types_id") is not None
        else row.get("incident_type_id")
        if row.get("incident_type_id") is not None
        else row.get("type_id")
    )
    nested_type = row.get("incident_types")
    nested_type_name = (
        nested_type.get("incident_name") or nested_type.get("name")
        if isinstance(nested_type, dict)
        else None
    )

    incident_type = (
        row.get("incident_type")
        or row.get("type")
        or nested_type_name
        or (type_lookup.get(str(raw_type_id)) if raw_type_id is not None else None)
        or "Medical Emergency"
    )

    nested_loc = row.get("location")
    nested_loc_name = (
        nested_loc.get("location_description")
        or nested_loc.get("location_name")
        or nested_loc.get("name")
        if isinstance(nested_loc, dict)
        else None
    )
    raw_loc_id = row.get("location_id")

    location = (
        row.get("location_description")
        or (nested_loc if isinstance(nested_loc, str) and nested_loc.strip() else nested_loc_name)
        or row.get("location_name")
        or (location_lookup.get(str(raw_loc_id)) if raw_loc_id is not None else None)
        or "Campus"
    )

    created_at = (
        row.get("created_at")
        or row.get("reported_at")
        or row.get("timestamp")
        or ""
    )

    return {
        **row,
        "id": incident_id,
        "incident_id": incident_id,
        "incident_type": str(incident_type),
        "location": str(location),
        "created_at": str(created_at),
        "status": str(row.get("status") or "pending"),
    }


def _password_reset_cache_key(email: str) -> str:
    return f"password_reset_otp:{email.strip().lower()}"


def _resolve_reset_user(identifier: str):
    cleaned = (identifier or "").strip()
    if not cleaned:
        return None
    user = User.objects.filter(email__iexact=cleaned).first()
    if user:
        return user
    return User.objects.filter(username__iexact=cleaned).first()


def _password_reset_flow(data: dict[str, Any]) -> str:
    flow = str(data.get("flow") or "").strip().lower()
    if not flow and data.get("admin_flow"):
        return "admin"
    return flow


def _password_reset_flow_allowed(user, flow: str) -> bool:
    profile = getattr(user, "profile", None)
    role = str(getattr(profile, "role", "") or "").strip().lower()
    if role == "clinic_staff":
        return False
    if not flow:
        return True
    if flow == "admin":
        return role == "admin"
    if flow == "clinic_portal":
        return role == "clinic_portal"
    return False


class RegisterPushTokenView(APIView):
    """
    Registers or updates an authenticated user's Expo push token for background/closed alerts.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        push_token = str(
            data.get("expo_push_token") or data.get("token") or data.get("push_token") or ""
        ).strip()
        platform = str(data.get("platform") or "unknown").strip().lower()

        if not push_token:
            return Response(
                {"detail": "expo_push_token is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        cache.set(
            f"expo_push_token:user:{request.user.pk}:{platform}",
            {
                "user_id": request.user.pk,
                "username": request.user.username,
                "expo_push_token": push_token,
                "platform": platform,
                "updated_at": dj_timezone.now().astimezone(timezone.utc).isoformat(),
            },
            timeout=60 * 60 * 24 * 30,
        )

        supabase_url, service_key, headers = _get_supabase_admin_config()
        persisted = False
        if supabase_url and service_key:
            try:
                resp = requests.post(
                    f"{supabase_url}/rest/v1/push_tokens?on_conflict=expo_push_token",
                    headers={
                        **headers,
                        "Prefer": "resolution=merge-duplicates,return=minimal",
                    },
                    json={
                        "user_id": request.user.pk,
                        "expo_push_token": push_token,
                        "platform": platform,
                        "updated_at": dj_timezone.now().astimezone(timezone.utc).isoformat(),
                    },
                    timeout=10,
                )
                persisted = resp.ok
            except requests.RequestException as exc:
                logger.warning("Failed to persist push token to Supabase: %s", exc)

        return Response(
            {
                "message": "Push token registered.",
                "expo_push_token": push_token,
                "platform": platform,
                "persisted": persisted,
            },
            status=status.HTTP_200_OK,
        )


class CreateClinicStaffView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can create clinic staff accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        username = str(data.get("username") or "").strip()
        email = str(data.get("email") or "").strip()

        if not username:
            return Response(
                {"error": "Username is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if User.objects.filter(username=username).exists():
            return Response(
                {"error": "Username already taken."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if email and User.objects.filter(email=email).exists():
            return Response(
                {"error": "Email already registered."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        staff_user = User.objects.create_user(
            username=username,
            email=email,
            password=None,
            is_staff=True,
            is_active=False,
        )
        staff_profile, _ = UserProfile.objects.get_or_create(user=staff_user)
        staff_profile.name = str(data.get("name") or username).strip()
        staff_profile.student_id = str(data.get("student_id") or "").strip()
        staff_profile.course = str(data.get("course") or "").strip()
        staff_profile.phone_number = str(data.get("phone_number") or "").strip()
        staff_profile.role = "clinic_staff"
        staff_profile.save()

        supabase_synced, sync_warning = _sync_user_profile_with_supabase(staff_user, staff_profile)

        return Response(
            {
                "message": "Clinic staff account created successfully.",
                "supabase_synced": supabase_synced,
                "sync_warning": sync_warning,
                "user": _serialize_user_payload(staff_user, staff_profile),
            },
            status=status.HTTP_201_CREATED,
        )


class ClinicStaffDetailView(APIView):
    """
    Admin-only edit of a clinic staff member's name and contact number.

    Staff members are rows in public.responder, not login accounts; clinic logins are
    managed by ClinicPortalAccountsView.
    """

    permission_classes = [permissions.IsAuthenticated]

    def patch(self, request, responders_id: int):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can edit clinic staff."},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        changes: dict[str, str | None] = {}

        if "name" in data:
            name = str(data.get("name") or "").strip()
            if not name:
                return Response({"detail": "Name cannot be empty."}, status=status.HTTP_400_BAD_REQUEST)
            if len(name) > 50:
                return Response(
                    {"detail": "Name must be 50 characters or fewer."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            changes["name"] = name

        if "contact_number" in data:
            contact_number = str(data.get("contact_number") or "").strip()
            if contact_number and not re.fullmatch(r"\+?[\d\s()-]{7,20}", contact_number):
                return Response(
                    {"detail": "Please enter a valid contact number."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            changes["contact_number"] = contact_number or None

        if not changes:
            return Response({"detail": "Nothing to update."}, status=status.HTTP_400_BAD_REQUEST)

        supabase_url, service_key, headers = _get_supabase_admin_config()
        if not supabase_url or not service_key:
            logger.error("ClinicStaffDetailView is missing the Supabase configuration.")
            return Response(
                {"detail": "The staff member was not updated. Please try again later."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        try:
            response = requests.patch(
                f"{supabase_url}/rest/v1/responder",
                headers={**headers, "Prefer": "return=representation"},
                params={
                    "responders_id": f"eq.{responders_id}",
                    "select": "responders_id,name,contact_number,availability_status",
                },
                json=changes,
                timeout=(5, 20),
            )
            response.raise_for_status()
            rows = response.json()
        except (requests.RequestException, ValueError) as exc:
            logger.exception("Could not update clinic staff %s: %s", responders_id, exc)
            return Response(
                {"detail": "The staff member was not updated. Please try again."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        if not rows:
            return Response(
                {"detail": "Staff member not found. They may have been deleted."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(rows[0], status=status.HTTP_200_OK)


class ClinicPortalAccountsView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can manage clinic portal accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        accounts = User.objects.filter(profile__role="clinic_portal").order_by("username")
        return Response(
            [
                {
                    "id": account.pk,
                    "username": account.username,
                    "email": account.email,
                    "name": account.profile.name,
                }
                for account in accounts
            ],
            status=status.HTTP_200_OK,
        )

    def post(self, request):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can manage clinic portal accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        username = str(data.get("username") or "").strip()
        password = str(data.get("password") or "")
        email = str(data.get("email") or "").strip()
        name = str(data.get("name") or username).strip()

        if not username or not password:
            return Response(
                {"detail": "Username and password are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if len(password) < 8:
            return Response(
                {"detail": "Password must be at least 8 characters long."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if User.objects.filter(username=username).exists():
            return Response(
                {"detail": "Username already taken."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if email and User.objects.filter(email__iexact=email).exists():
            return Response(
                {"detail": "Email already registered."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            portal_user = User.objects.create_user(
                username=username,
                email=email,
                password=password,
            )
            profile, _ = UserProfile.objects.get_or_create(user=portal_user)
            profile.name = name
            profile.role = "clinic_portal"
            profile.save(update_fields=["name", "role"])

        return Response(
            {
                "id": portal_user.pk,
                "username": portal_user.username,
                "email": portal_user.email,
                "name": profile.name,
            },
            status=status.HTTP_201_CREATED,
        )

    def patch(self, request, user_id: int):
        """Edit a clinic portal account: name, username, email and, if given, a new password."""
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can manage clinic portal accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        portal_user = User.objects.filter(pk=user_id, profile__role="clinic_portal").first()
        if portal_user is None:
            return Response(
                {"detail": "Clinic portal account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        data = request.data if isinstance(request.data, dict) else {}
        username = str(data.get("username", portal_user.username) or "").strip()
        email = str(data.get("email", portal_user.email) or "").strip()
        name = str(data.get("name", portal_user.profile.name) or "").strip() or username
        password = str(data.get("password") or "")

        if not username:
            return Response({"detail": "Username is required."}, status=status.HTTP_400_BAD_REQUEST)
        if password and len(password) < 8:
            return Response(
                {"detail": "Password must be at least 8 characters long."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        others = User.objects.exclude(pk=portal_user.pk)
        if others.filter(username=username).exists():
            return Response({"detail": "Username already taken."}, status=status.HTTP_400_BAD_REQUEST)
        if email and others.filter(email__iexact=email).exists():
            return Response({"detail": "Email already registered."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            portal_user.username = username
            portal_user.email = email
            if password:
                portal_user.set_password(password)
            portal_user.save()
            profile = portal_user.profile
            profile.name = name
            profile.save(update_fields=["name"])

        return Response(
            {
                "id": portal_user.pk,
                "username": portal_user.username,
                "email": portal_user.email,
                "name": profile.name,
            },
            status=status.HTTP_200_OK,
        )

    def delete(self, request, user_id: int):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can manage clinic portal accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        portal_user = User.objects.filter(
            pk=user_id,
            profile__role="clinic_portal",
        ).first()
        if portal_user is None:
            return Response(
                {"detail": "Clinic portal account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        portal_user.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class CreateUserView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can create user accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        username = str(data.get("username") or "").strip()
        password = str(data.get("password") or "")
        email = str(data.get("email") or "").strip()

        if not username or not password:
            return Response(
                {"error": "Username and password are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if len(password.strip()) < 6:
            return Response(
                {"error": "Password must be at least 6 characters long."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if User.objects.filter(username=username).exists():
            return Response(
                {"error": "Username already taken."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if email and User.objects.filter(email=email).exists():
            return Response(
                {"error": "Email already registered."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        requested_role = str(data.get("role") or "user").strip().lower()
        role = requested_role if requested_role in {"user", "student"} else "user"

        new_user = User.objects.create_user(
            username=username,
            email=email,
            password=password,
        )
        new_profile, _ = UserProfile.objects.get_or_create(user=new_user)
        new_profile.name = str(data.get("name") or username).strip()
        new_profile.student_id = str(data.get("student_id") or "").strip()
        new_profile.course = str(data.get("course") or "").strip()
        new_profile.phone_number = str(data.get("phone_number") or "").strip()
        new_profile.role = role
        new_profile.save()

        supabase_synced, sync_warning = _sync_user_profile_with_supabase(new_user, new_profile)

        return Response(
            {
                "message": "User account created successfully.",
                "supabase_synced": supabase_synced,
                "sync_warning": sync_warning,
                "user": _serialize_user_payload(new_user, new_profile),
            },
            status=status.HTTP_201_CREATED,
        )


class UserDeleteView(APIView):
    """
    Admin-only delete of a standard (student/user) account.

    Runs on the server because the admin's Supabase login may not delete rows in
    public."user"; there the delete was silently refused. Deleting the Django user
    removes its profile row (public."user"); the database then clears that user from
    incidents (SET NULL, so report history stays) and removes their push tokens.
    """

    permission_classes = [permissions.IsAuthenticated]

    def delete(self, request, user_id: int):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can delete user accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        if request.user.pk == user_id:
            return Response(
                {"detail": "You cannot delete your own account."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        target = User.objects.filter(pk=user_id).select_related("profile").first()
        if target is None:
            return Response(
                {"detail": "User not found. It may already have been deleted."},
                status=status.HTTP_404_NOT_FOUND,
            )

        profile = getattr(target, "profile", None)
        role = (getattr(profile, "role", "") or "user").strip().lower()
        if target.is_staff or target.is_superuser or role not in {"user", "student"}:
            return Response(
                {"detail": "Only student/user accounts can be deleted here."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        avatar_path = getattr(profile, "avatar_path", None)
        target.delete()

        if avatar_path:
            try:
                delete_profile_avatar(avatar_path)
            except Exception:  # the account is gone; a leftover picture is harmless
                logger.warning("Could not remove avatar %s for deleted user %s", avatar_path, user_id)

        return Response(status=status.HTTP_204_NO_CONTENT)

    # Field name -> (max length, label) for the admin edit below.
    EDITABLE_PROFILE_FIELDS = {
        "name": (50, "Name"),
        "student_id": (100, "ID number"),
        "course": (100, "Course"),
        "phone_number": (20, "Phone number"),
    }

    def patch(self, request, user_id: int):
        """
        Admin-only edit of a student/user account: name, username, email, ID number,
        course, phone number and (optionally) a new password. Only fields sent are changed.
        """
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can edit user accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        target = User.objects.filter(pk=user_id).select_related("profile").first()
        if target is None:
            return Response(
                {"detail": "User not found. It may have been deleted."},
                status=status.HTTP_404_NOT_FOUND,
            )

        profile, _ = UserProfile.objects.get_or_create(user=target)
        role = (profile.role or "user").strip().lower()
        if target.is_staff or target.is_superuser or role not in {"user", "student"}:
            return Response(
                {"detail": "Only student/user accounts can be edited here."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = request.data if isinstance(request.data, dict) else {}
        bad = lambda message: Response({"detail": message}, status=status.HTTP_400_BAD_REQUEST)

        if "username" in data:
            username = str(data.get("username") or "").strip()
            if not username:
                return bad("Username cannot be empty.")
            if len(username) > 150:
                return bad("Username must be 150 characters or fewer.")
            if User.objects.filter(username=username).exclude(pk=target.pk).exists():
                return bad("Username already taken.")
            target.username = username

        if "email" in data:
            email = str(data.get("email") or "").strip()
            if email and User.objects.filter(email=email).exclude(pk=target.pk).exists():
                return bad("Email already registered.")
            target.email = email

        password = str(data.get("password") or "")
        if password:
            if len(password.strip()) < 6:
                return bad("Password must be at least 6 characters long.")
            target.set_password(password)

        for field, (max_length, label) in self.EDITABLE_PROFILE_FIELDS.items():
            if field not in data:
                continue
            value = str(data.get(field) or "").strip()
            if len(value) > max_length:
                return bad(f"{label} must be {max_length} characters or fewer.")
            if field == "name" and not value:
                return bad("Name cannot be empty.")
            setattr(profile, field, value)

        target.save()
        profile.save()

        supabase_synced, sync_warning = _sync_user_profile_with_supabase(target, profile)

        return Response(
            {
                "message": "User account updated.",
                "password_changed": bool(password),
                "supabase_synced": supabase_synced,
                "sync_warning": sync_warning,
                "user": _serialize_user_payload(target, profile),
            },
            status=status.HTTP_200_OK,
        )


class UserAvatarListView(APIView):
    """
    Admin-only: profile picture links for every account that has one, as
    {"avatars": {"<user_id>": "<signed url>"}}. Pictures live in a private Supabase
    bucket that only the server can sign links for, so the admin Users tab reads them here.
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Only admin users can view user profile pictures."},
                status=status.HTTP_403_FORBIDDEN,
            )

        avatars: dict[str, str] = {}
        profiles = (
            UserProfile.objects.exclude(avatar_path__isnull=True)
            .exclude(avatar_path="")
            .only("user_id", "avatar_path")
        )
        for profile in profiles:
            url = get_profile_avatar_url(profile)
            if url:
                avatars[str(profile.user_id)] = url

        return Response({"avatars": avatars})


EARTHQUAKE_LIVE_FETCH_INTERVAL_SECONDS = 60


def _with_current_alerts(events: list[dict]) -> list[dict]:
    """
    Bring the sync timer's copy of the feed (up to 45 s old) up to date with the alerts
    saved in Supabase, so new and acknowledged alerts show without waiting for the timer.
    Reads only the few alert rows, not the whole history.
    """
    try:
        alert_rows = fetch_earthquakes_from_supabase(alerts_only=True)
    except Exception as alerts_err:
        logger.warning("Could not read earthquake alerts from Supabase: %s", alerts_err)
        return events

    acknowledged_at = {
        _event_dedup_key(row): row.get("alert_acknowledged_at")
        for row in alert_rows
        if row.get("acknowledged")
    }
    merged = _merge_and_deduplicate_events(alert_rows, events)
    for index, event in enumerate(merged):
        key = _event_dedup_key(event)
        if key in acknowledged_at and not event.get("acknowledged"):
            merged[index] = {
                **event,
                "acknowledged": True,
                "alert_acknowledged_at": acknowledged_at[key],
            }
    return merged


# The full list is about 750 KB; compressed it is a small fraction of that.
@method_decorator(gzip_page, name="dispatch")
class EarthquakeFeedAPI(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        now_utc = dj_timezone.now().astimezone(timezone.utc)

        cdo_lat, cdo_lon = get_ustp_cdo_coords()
        radius_km, magnitude_monitoring_radii = (
            _get_earthquake_monitoring_metadata()
        )
        blind_zone_km = float(
            getattr(settings, "EARTHQUAKE_BLIND_ZONE_RADIUS_KM", 15.0)
        )
        cache_key = EARTHQUAKE_FEED_CACHE_KEY

        requested_min_mag_raw = request.query_params.get("min_magnitude")
        try:
            requested_min_mag = (
                float(requested_min_mag_raw)
                if (
                    requested_min_mag_raw is not None
                    and str(requested_min_mag_raw).strip() != ""
                )
                else get_min_feed_magnitude()
            )
            if not math.isfinite(requested_min_mag) or requested_min_mag < 0:
                raise ValueError
        except (TypeError, ValueError):
            return Response(
                {
                    "error": (
                        "Invalid min_magnitude query parameter. "
                        "Please provide a valid non-negative number."
                    )
                },
                status=400,
            )

        # The mobile and kiosk apps only raise alerts, so they ask for ?alerts_only=1:
        # earthquake_alert rows from Supabase (one small query, a few KB) instead of the
        # whole 30-day history (hundreds of events) on every 5-second check.
        if str(request.query_params.get("alerts_only") or "").strip().lower() in {"1", "true", "yes"}:
            try:
                alert_rows = fetch_earthquakes_from_supabase(alerts_only=True)
            except Exception as alerts_err:
                logger.warning("Could not read earthquake alerts from Supabase: %s", alerts_err)
                return Response(
                    {"error": "Earthquake alerts are temporarily unavailable."},
                    status=503,
                )
            alert_events = filter_events_for_feed(
                [_enrich_event_alert_state(event, now_utc=now_utc) for event in alert_rows],
                min_magnitude=requested_min_mag,
            )
            return JsonResponse(
                {
                    "alerts_only": True,
                    "events": alert_events,
                    "count": len(alert_events),
                },
                safe=False,
            )

        # Normal case: the sync timer has already merged and saved everything and left the
        # finished list here. Reading the history or saving it again would only add a wait.
        cached_data = cache.get(cache_key)

        if isinstance(cached_data, dict):
            merged_events = [
                _enrich_event_alert_state(event, now_utc=now_utc)
                for event in _with_current_alerts(cached_data.get("events") or [])
            ]
            filtered_events = filter_events_for_feed(
                merged_events,
                min_magnitude=requested_min_mag,
            )
            return JsonResponse(
                {
                    **cached_data,
                    "center": {
                        "latitude": cdo_lat,
                        "longitude": cdo_lon,
                    },
                    "radius_km": radius_km,
                    "blind_zone_km": blind_zone_km,
                    "magnitude_monitoring_radii": magnitude_monitoring_radii,
                    "events": filtered_events,
                    "min_magnitude_filter": requested_min_mag,
                },
                safe=False,
            )

        persisted_events = _safe_fetch_persisted_earthquakes()

        def _saved_events_response() -> JsonResponse:
            return JsonResponse(
                {
                    "center": {
                        "latitude": cdo_lat,
                        "longitude": cdo_lon,
                    },
                    "radius_km": radius_km,
                    "blind_zone_km": blind_zone_km,
                    "magnitude_monitoring_radii": magnitude_monitoring_radii,
                    "source": "PHIVOLCS",
                    "events": filter_events_for_feed(
                        [
                            _enrich_event_alert_state(event, now_utc=now_utc)
                            for event in persisted_events
                        ],
                        min_magnitude=requested_min_mag,
                    ),
                    "min_magnitude_filter": requested_min_mag,
                    "phivolcs_reference_url": "https://www.phivolcs.dost.gov.ph/",
                }
            )

        # Asking PHIVOLCS can take up to a minute when it is down, longer than the web
        # server allows. Let one request try at a time; the others answer from the events
        # already saved in Supabase. The marker is set before trying, so it also holds when
        # that request is cut off.
        if persisted_events and not cache.add(
            EARTHQUAKE_LIVE_FETCH_KEY, True, timeout=EARTHQUAKE_LIVE_FETCH_INTERVAL_SECONDS
        ):
            return _saved_events_response()

        try:
            evaluated_events = get_evaluated_earthquakes()
            merged_events = [
                _enrich_event_alert_state(event, now_utc=now_utc)
                for event in _merge_and_deduplicate_events(
                    persisted_events,
                    evaluated_events,
                )
            ]
            # Only what PHIVOLCS just sent: the other events came from Supabase, and
            # checking all of them again took over 20 seconds.
            _try_sync_earthquakes_throttled(
                evaluated_events,
                context_label="live_feed",
            )

            payload = {
                "center": {
                    "latitude": cdo_lat,
                    "longitude": cdo_lon,
                },
                "radius_km": radius_km,
                "blind_zone_km": blind_zone_km,
                "magnitude_monitoring_radii": magnitude_monitoring_radii,
                "source": "PHIVOLCS",
                "events": merged_events,
                "phivolcs_reference_url": "https://www.phivolcs.dost.gov.ph/",
            }

            cache.set(
                cache_key,
                payload,
                timeout=settings.EARTHQUAKE_CACHE_TIMEOUT_SECONDS,
            )
            filtered_events = filter_events_for_feed(
                merged_events,
                min_magnitude=requested_min_mag,
            )
            return JsonResponse(
                {
                    **payload,
                    "events": filtered_events,
                    "min_magnitude_filter": requested_min_mag,
                }
            )

        except requests.RequestException as exc:
            if persisted_events:
                logger.warning(
                    "PHIVOLCS live fetch failed, returning persisted events: %s",
                    str(exc),
                )
                return _saved_events_response()

            logger.error("PHIVOLCS Earthquake feed fetch error: %s", str(exc))
            return Response(
                {
                    "error": "Failed to fetch earthquake data from PHIVOLCS.",
                    "details": str(exc),
                },
                status=502,
            )

        except Exception as exc:
            logger.error("PHIVOLCS Earthquake feed error: %s", str(exc))
            return Response(
                {
                    "error": "Failed to process earthquake monitoring data.",
                    "details": str(exc),
                },
                status=500,
            )


class IncidentListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        supabase_url, service_key, headers = _get_supabase_admin_config()

        if not supabase_url or not service_key:
            logger.error("IncidentListView missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.")
            return Response(
                {"error": "Incident history service is not configured."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        user_ids = _resolve_supabase_user_ids(request.user, supabase_url, headers)
        if not user_ids:
            logger.warning("IncidentListView could not resolve user ID for %s.", request.user)
            return Response(
                {"error": "Unable to identify authenticated user."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            params: dict[str, str] = {
                "select": "*",
                "order": "reported_at.desc",
            }
            if len(user_ids) == 1:
                params["user_id"] = f"eq.{user_ids[0]}"
            else:
                params["user_id"] = f"in.({','.join(user_ids)})"

            resp = requests.get(
                f"{supabase_url}/rest/v1/incident",
                headers=headers,
                params=params,
                timeout=10,
            )
            resp.raise_for_status()
            raw_incidents = resp.json()
            if not isinstance(raw_incidents, list):
                logger.error("IncidentListView received non-list payload from Supabase.")
                return Response(
                    {"error": "Invalid response format from incident store."},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            type_lookup: dict[str, str] = {}
            try:
                types_resp = requests.get(
                    f"{supabase_url}/rest/v1/incident_types",
                    headers=headers,
                    params={"select": "*"},
                    timeout=10,
                )
                if types_resp.ok and isinstance(types_resp.json(), list):
                    for t_row in types_resp.json():
                        if isinstance(t_row, dict):
                            tid = t_row.get("incident_types_id") if t_row.get("incident_types_id") is not None else t_row.get("id")
                            tname = t_row.get("incident_name") or t_row.get("name")
                            if tid is not None and tname:
                                type_lookup[str(tid)] = str(tname)
            except requests.RequestException as types_exc:
                logger.warning("IncidentListView failed to fetch incident_types lookup: %s", types_exc)

            location_lookup: dict[str, str] = {}
            try:
                locs_resp = requests.get(
                    f"{supabase_url}/rest/v1/location",
                    headers=headers,
                    params={"select": "*"},
                    timeout=10,
                )
                if locs_resp.ok and isinstance(locs_resp.json(), list):
                    for loc_row in locs_resp.json():
                        if isinstance(loc_row, dict):
                            lid = loc_row.get("location_id") if loc_row.get("location_id") is not None else loc_row.get("id")
                            lname = (
                                loc_row.get("location_description")
                                or loc_row.get("location_name")
                                or loc_row.get("name")
                            )
                            if lid is not None and lname:
                                location_lookup[str(lid)] = str(lname)
            except requests.RequestException as locs_exc:
                logger.warning("IncidentListView failed to fetch location lookup: %s", locs_exc)

            normalized = [
                _normalize_incident_history_item(row, type_lookup, location_lookup)
                for row in raw_incidents
                if isinstance(row, dict)
            ]
            return Response({"incidents": normalized}, status=status.HTTP_200_OK)

        except requests.RequestException as exc:
            logger.exception("IncidentListView failed to query Supabase for user %s: %s", request.user.pk, exc)
            return Response(
                {"error": "Failed to fetch incident history from database."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        except ValueError as exc:
            logger.exception("IncidentListView failed to decode Supabase response for user %s: %s", request.user.pk, exc)
            return Response(
                {"error": "Invalid JSON response from database."},
                status=status.HTTP_502_BAD_GATEWAY,
            )


class AssignIncidentResponderView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, incident_id: int):
        if not _is_clinic_staff_or_admin(request.user):
            return Response(
                {"detail": "Forbidden: clinic staff or admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        raw_responder_id = data.get("responders_id")
        try:
            responders_id = int(raw_responder_id)
            if responders_id <= 0:
                raise ValueError()
        except (TypeError, ValueError):
            return Response(
                {"detail": "A valid positive integer responders_id is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        requested_status = str(data.get("status") or "").strip().upper()
        if requested_status in {"RESOLVED", "COMPLETED", "CLOSED"}:
            return Response(
                {"detail": "Use the resolve incident endpoint to close an assignment."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        incident_status = "ACCEPTED"

        supabase_url, service_key, headers = _get_supabase_admin_config()
        if not supabase_url or not service_key:
            logger.error("AssignIncidentResponderView missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.")
            return Response(
                {"detail": "Supabase service configuration is missing."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        service_headers = {
            **headers,
            "Prefer": "return=representation",
        }

        try:
            inc_resp, resp_lookup = _run_in_parallel(
                lambda: requests.get(
                    f"{supabase_url}/rest/v1/incident",
                    headers=service_headers,
                    params={"select": "incident_id,status", "incident_id": f"eq.{incident_id}"},
                    timeout=10,
                ),
                lambda: requests.get(
                    f"{supabase_url}/rest/v1/responder",
                    headers=service_headers,
                    params={
                        "select": "responders_id,name,availability_status",
                        "responders_id": f"eq.{responders_id}",
                    },
                    timeout=10,
                ),
            )
            if not inc_resp.ok:
                return Response(
                    {"detail": "Failed to verify incident record.", "error": inc_resp.text},
                    status=status.HTTP_502_BAD_GATEWAY,
                )
            inc_rows = inc_resp.json() if inc_resp.text else []
            if not isinstance(inc_rows, list) or not inc_rows:
                return Response(
                    {"detail": f"Incident #{incident_id} was not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )
            if str(inc_rows[0].get("status") or "").strip().upper() in {
                "RESOLVED",
                "COMPLETED",
                "CLOSED",
            }:
                return Response(
                    {"detail": "A resolved incident cannot be assigned."},
                    status=status.HTTP_409_CONFLICT,
                )
            if str(inc_rows[0].get("status") or "").strip().upper() in {
                "ACCEPTED",
                "ASSIGNED",
                "ACTIVE",
                "RESPONDING",
                "IN_PROGRESS",
                "IN PROGRESS",
                "DISPATCHED",
            }:
                return Response(
                    {"detail": "This incident already has an assignment."},
                    status=status.HTTP_409_CONFLICT,
                )

            if not resp_lookup.ok:
                return Response(
                    {"detail": "Failed to verify responder record.", "error": resp_lookup.text},
                    status=status.HTTP_502_BAD_GATEWAY,
                )
            resp_rows = resp_lookup.json() if resp_lookup.text else []
            if not isinstance(resp_rows, list) or not resp_rows:
                return Response(
                    {"detail": f"Responder #{responders_id} was not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )
            if str(resp_rows[0].get("availability_status") or "").strip().lower() != "available":
                return Response(
                    {"detail": "The selected responder is not available."},
                    status=status.HTTP_409_CONFLICT,
                )

            rpc_resp = requests.post(
                f"{supabase_url}/rest/v1/rpc/assign_incident_responder_tx",
                headers=service_headers,
                json={
                    "p_incident_id": incident_id,
                    "p_responders_id": responders_id,
                    "p_notification_type": str(data.get("notification_type") or "incident_assignment").strip(),
                    "p_target": str(data.get("target") or "responder").strip(),
                    "p_message": str(data.get("message") or f"Assigned to Incident #{incident_id}").strip(),
                    "p_priority": str(data.get("priority") or "normal").strip(),
                    "p_delivery_status": str(data.get("delivery_status") or "PENDING").strip(),
                    "p_incident_status": incident_status,
                },
                timeout=10,
            )

            if rpc_resp.ok:
                rpc_data = rpc_resp.json() if rpc_resp.text else {}
                result_obj = rpc_data[0] if isinstance(rpc_data, list) and rpc_data else rpc_data
                # The current database function already marks the responder busy and says so;
                # only an older version of it needs this extra request.
                already_busy = (
                    isinstance(result_obj, dict)
                    and result_obj.get("availability_status") == "busy"
                )
                availability_resp = None if already_busy else requests.patch(
                    f"{supabase_url}/rest/v1/responder",
                    headers=service_headers,
                    params={"responders_id": f"eq.{responders_id}"},
                    json={"availability_status": "busy"},
                    timeout=10,
                )
                if availability_resp is not None and not availability_resp.ok:
                    return Response(
                        {
                            "detail": (
                                "Responder assigned, but failed to update availability."
                            ),
                            "error": availability_resp.text,
                        },
                        status=status.HTTP_502_BAD_GATEWAY,
                    )
                return Response(
                    {
                        "notification_id": result_obj.get("notification_id") if isinstance(result_obj, dict) else None,
                        "incident_id": incident_id,
                        "responders_id": responders_id,
                        "responder_name": resp_rows[0].get("name"),
                        "status": incident_status,
                    },
                    status=status.HTTP_201_CREATED,
                )

            rpc_error = str(rpc_resp.text or "")
            if "RESPONDER_NOT_AVAILABLE" in rpc_error:
                return Response(
                    {"detail": "The selected responder is no longer available."},
                    status=status.HTTP_409_CONFLICT,
                )
            if "INCIDENT_ALREADY_RESOLVED" in rpc_error:
                return Response(
                    {"detail": "A resolved incident cannot be assigned."},
                    status=status.HTTP_409_CONFLICT,
                )
            if "INCIDENT_ALREADY_ASSIGNED" in rpc_error:
                return Response(
                    {"detail": "This incident already has an assignment."},
                    status=status.HTTP_409_CONFLICT,
                )

            notif_payload = {
                "incident_id": incident_id,
                "notification_type": str(data.get("notification_type") or "incident_assignment").strip(),
                "target": str(data.get("target") or "responder").strip(),
                "title": f"Incident Assignment - Incident #{incident_id}",
                "message": str(data.get("message") or f"Assigned to Incident #{incident_id}").strip(),
                "priority": str(data.get("priority") or "normal").strip(),
                "audience": "admin",
                "delivery_status": str(data.get("delivery_status") or "PENDING").strip(),
            }
            notif_resp = requests.post(
                f"{supabase_url}/rest/v1/notification",
                headers=service_headers,
                json=notif_payload,
                timeout=10,
            )
            if not notif_resp.ok:
                return Response(
                    {"detail": "Failed to create notification.", "error": notif_resp.text},
                    status=notif_resp.status_code,
                )

            created_notifs = notif_resp.json()
            notification_id = (
                created_notifs[0].get("notification_id")
                if isinstance(created_notifs, list) and created_notifs and isinstance(created_notifs[0], dict)
                else None
            )
            if notification_id is None:
                return Response(
                    {"detail": "Notification created without notification_id."},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            assignment_title = notif_payload["title"]
            responder_notification_rows = [
                {
                    "incident_id": incident_id,
                    "responders_id": responders_id,
                    "notification_type": notif_payload["notification_type"],
                    "target": "responder",
                    "title": assignment_title,
                    "message": notif_payload["message"],
                    "priority": notif_payload["priority"],
                    "delivery_status": notif_payload["delivery_status"],
                    "audience": "responder",
                    "recipient_type": "responder",
                    "status": "ASSIGNED",
                },
                {
                    "incident_id": incident_id,
                    "notification_type": notif_payload["notification_type"],
                    "target": "clinic",
                    "title": assignment_title,
                    "message": notif_payload["message"],
                    "priority": notif_payload["priority"],
                    "delivery_status": notif_payload["delivery_status"],
                    "audience": "clinic_staff",
                    "recipient_type": "clinic",
                    "status": "ASSIGNED",
                },
            ]
            assign_resp = requests.post(
                f"{supabase_url}/rest/v1/responder_notification",
                headers=service_headers,
                json=responder_notification_rows,
                timeout=10,
            )
            if not assign_resp.ok:
                return Response(
                    {"detail": "Failed to assign responder.", "error": assign_resp.text},
                    status=assign_resp.status_code,
                )

            status_resp = requests.patch(
                f"{supabase_url}/rest/v1/incident",
                headers=service_headers,
                params={"incident_id": f"eq.{incident_id}"},
                json={"status": incident_status},
                timeout=10,
            )
            if not status_resp.ok:
                return Response(
                    {"detail": "Responder assigned, but failed to update incident status.", "error": status_resp.text},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            availability_resp = requests.patch(
                f"{supabase_url}/rest/v1/responder",
                headers=service_headers,
                params={"responders_id": f"eq.{responders_id}"},
                json={"availability_status": "busy"},
                timeout=10,
            )
            if not availability_resp.ok:
                return Response(
                    {"detail": "Responder assigned, but failed to update availability.", "error": availability_resp.text},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            return Response(
                {
                    "notification_id": notification_id,
                    "incident_id": incident_id,
                    "responders_id": responders_id,
                    "responder_name": resp_rows[0].get("name"),
                    "status": incident_status,
                },
                status=status.HTTP_201_CREATED,
            )

        except requests.RequestException as exc:
            logger.exception("Error assigning responder %s to incident %s: %s", responders_id, incident_id, exc)
            return Response(
                {"detail": f"Failed to communicate with Supabase: {exc}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )


class ResolveIncidentView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, incident_id: int):
        if not _is_clinic_staff_or_admin(request.user):
            return Response(
                {"detail": "Forbidden: clinic staff or admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        supabase_url, service_key, headers = _get_supabase_admin_config()
        if not supabase_url or not service_key:
            logger.error("ResolveIncidentView missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.")
            return Response(
                {"detail": "Supabase service configuration is missing."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        service_headers = {
            **headers,
            "Prefer": "return=representation",
        }

        try:
            rpc_resp = requests.post(
                f"{supabase_url}/rest/v1/rpc/resolve_incident_tx",
                headers=service_headers,
                json={"p_incident_id": incident_id},
                timeout=10,
            )
            if not rpc_resp.ok:
                rpc_error = str(rpc_resp.text or "")
                rpc_error_lower = rpc_error.lower()
                if (
                    "pgrst202" in rpc_error_lower
                    or "could not find the function" in rpc_error_lower
                    or "schema cache" in rpc_error_lower
                ):
                    return Response(
                        {
                            "detail": (
                                "Incident resolution is not enabled in Supabase yet. "
                                "Apply backend/supabase/migrations/"
                                "0010_separate_notification_tables.sql, then retry."
                            )
                        },
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                if "INCIDENT_NOT_FOUND" in rpc_error:
                    return Response(
                        {"detail": f"Incident #{incident_id} was not found."},
                        status=status.HTTP_404_NOT_FOUND,
                    )
                if "ACTIVE_ASSIGNMENT_NOT_FOUND" in rpc_error:
                    return Response(
                        {"detail": "This incident has no active responder assignment."},
                        status=status.HTTP_409_CONFLICT,
                    )
                if "INCIDENT_ALREADY_RESOLVED" in rpc_error:
                    return Response(
                        {"detail": "This incident is already resolved."},
                        status=status.HTTP_409_CONFLICT,
                    )
                logger.error(
                    "ResolveIncidentView RPC failed for incident %s (%s): %s",
                    incident_id,
                    rpc_resp.status_code,
                    rpc_error,
                )
                return Response(
                    {"detail": "Failed to resolve incident.", "error": rpc_error},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            payload = rpc_resp.json() if rpc_resp.text else {}
            result_obj = payload[0] if isinstance(payload, list) and payload else payload
            return Response(
                result_obj if isinstance(result_obj, dict) else {
                    "incident_id": incident_id,
                    "status": "resolved",
                },
                status=status.HTTP_200_OK,
            )
        except requests.RequestException as exc:
            logger.exception("Error resolving incident %s: %s", incident_id, exc)
            return Response(
                {"detail": f"Failed to communicate with Supabase: {exc}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )


class UnassignFlaggedIncidentView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, incident_id: int):
        if not _is_clinic_staff_or_admin(request.user):
            return Response(
                {"detail": "Forbidden: clinic staff or admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        supabase_url, service_key, headers = _get_supabase_admin_config()
        if not supabase_url or not service_key:
            logger.error("UnassignFlaggedIncidentView missing Supabase service configuration.")
            return Response(
                {"detail": "Supabase service configuration is missing."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        service_headers = {
            **headers,
            "Prefer": "return=representation",
        }

        try:
            rpc_resp = requests.post(
                f"{supabase_url}/rest/v1/rpc/unassign_incident_responder_tx",
                headers=service_headers,
                json={"p_incident_id": incident_id},
                timeout=10,
            )
            if not rpc_resp.ok:
                rpc_error = str(rpc_resp.text or "")
                rpc_error_lower = rpc_error.lower()
                if (
                    "pgrst202" in rpc_error_lower
                    or "could not find the function" in rpc_error_lower
                    or "schema cache" in rpc_error_lower
                ):
                    return Response(
                        {
                            "detail": (
                                "Automatic incident unassignment is not enabled in Supabase yet. "
                                "Apply backend/supabase/migrations/"
                                "0010_separate_notification_tables.sql, then retry."
                            )
                        },
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                if "INCIDENT_NOT_FOUND" in rpc_error:
                    return Response(
                        {"detail": f"Incident #{incident_id} was not found."},
                        status=status.HTTP_404_NOT_FOUND,
                    )
                if "INCIDENT_ALREADY_RESOLVED" in rpc_error:
                    return Response(
                        {"detail": "A closed incident cannot be automatically unassigned."},
                        status=status.HTTP_409_CONFLICT,
                    )
                logger.error(
                    "UnassignFlaggedIncidentView RPC failed for incident %s (%s): %s",
                    incident_id,
                    rpc_resp.status_code,
                    rpc_error,
                )
                return Response(
                    {"detail": "Failed to unassign flagged incident.", "error": rpc_error},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            payload = rpc_resp.json() if rpc_resp.text else {}
            result_obj = payload[0] if isinstance(payload, list) and payload else payload
            return Response(
                result_obj if isinstance(result_obj, dict) else {
                    "incident_id": incident_id,
                    "status": "PENDING",
                    "has_responder_assignment": False,
                },
                status=status.HTTP_200_OK,
            )
        except requests.RequestException as exc:
            logger.exception("Error unassigning flagged incident %s: %s", incident_id, exc)
            return Response(
                {"detail": f"Failed to communicate with Supabase: {exc}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )


class DispatchDataView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        if not _is_clinic_staff_or_admin(request.user):
            return Response(
                {"detail": "Forbidden: clinic staff or admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        supabase_url, service_key, headers = _get_supabase_admin_config()
        if not supabase_url or not service_key:
            logger.error(
                "DispatchDataView missing Supabase configuration (url_present=%s, key_present=%s).",
                bool(supabase_url),
                bool(service_key),
            )
            return Response(
                {"detail": "Supabase service configuration is missing."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        service_headers = {
            **headers,
        }

        def _fetch_rest(endpoint: str, params: dict[str, str], label: str) -> list[dict]:
            last_exc: Exception | None = None
            for attempt in range(2):
                try:
                    resp = requests.get(
                        f"{supabase_url}/rest/v1/{endpoint}",
                        headers=service_headers,
                        params=params,
                        timeout=(5, 20),
                    )
                    if not resp.ok:
                        upstream_status = resp.status_code
                        upstream_body = (resp.text or "")[:1000]
                        logger.error(
                            "DispatchDataView upstream Supabase error on %s (%s): status=%s body=%s",
                            endpoint,
                            label,
                            upstream_status,
                            upstream_body,
                        )
                        raise requests.HTTPError(
                            f"Supabase {endpoint} returned {upstream_status}: {upstream_body}",
                            response=resp,
                        )
                    data = resp.json() if resp.text else []
                    return data if isinstance(data, list) else []
                except (requests.exceptions.Timeout, requests.exceptions.ConnectionError) as net_exc:
                    last_exc = net_exc
                    if attempt == 0:
                        logger.warning(
                            "DispatchDataView transient network issue on %s (%s), retrying once: %s",
                            endpoint,
                            label,
                            net_exc,
                        )
                        continue
                    raise
            if last_exc:
                raise last_exc
            return []

        try:
            def _fetch_users() -> list[dict]:
                try:
                    return _fetch_rest(
                        "user",
                        {"select": "user_id,username,name,phone_number", "limit": "2000"},
                        "users_lookup",
                    )
                except requests.RequestException as users_exc:
                    logger.warning("DispatchDataView failed to fetch user lookup: %s", users_exc)
                    return []

            # Seven independent tables: fetched together, the page waits for the slowest
            # one instead of for all of them in a row.
            (
                raw_incidents,
                incident_types,
                locations,
                responders,
                user_rows,
                responder_notifications,
                logs,
            ) = _run_in_parallel(
                lambda: _fetch_rest(
                    "incident",
                    {"select": "*", "order": "reported_at.desc", "limit": "500"},
                    "incidents",
                ),
                lambda: _fetch_rest("incident_types", {"select": "*"}, "incident_types"),
                lambda: _fetch_rest("location", {"select": "*"}, "locations"),
                lambda: _fetch_rest(
                    "responder",
                    {"select": "responders_id,name,contact_number,availability_status,user_type"},
                    "responders",
                ),
                _fetch_users,
                lambda: _fetch_rest(
                    "responder_notification", {"select": "*"}, "responder_notifications"
                ),
                lambda: _fetch_rest(
                    "logs", {"select": "*", "order": "action_time.desc", "limit": "500"}, "logs"
                ),
            )

            users_by_id: dict[str, dict] = {}
            for u_row in user_rows:
                if not isinstance(u_row, dict):
                    continue
                uid = u_row.get("user_id") if u_row.get("user_id") is not None else u_row.get("id")
                if uid is not None and str(uid).strip():
                    users_by_id[str(uid).strip()] = u_row

            type_by_id = {
                str(t.get("incident_types_id") if t.get("incident_types_id") is not None else t.get("id")): t
                for t in incident_types
                if isinstance(t, dict)
            }
            responder_by_id = {
                str(r.get("responders_id")): r
                for r in responders
                if isinstance(r, dict) and r.get("responders_id") is not None
            }
            current_assignment_by_incident: dict[str, dict] = {}
            for rn in responder_notifications:
                if not isinstance(rn, dict):
                    continue
                if str(rn.get("recipient_type") or "").strip().lower() != "responder":
                    continue
                rn_status = str(rn.get("status") or "").strip().upper()
                if rn_status in {"RESOLVED", "COMPLETED", "CANCELLED", "SUPERSEDED"}:
                    continue
                inc_id_str = str(rn.get("incident_id") or "").strip()
                resp_id_str = str(rn.get("responders_id") or "").strip()
                resp_obj = responder_by_id.get(resp_id_str)
                if inc_id_str and resp_obj:
                    current_assignment_by_incident[inc_id_str] = {
                        "responders_id": resp_obj.get("responders_id"),
                        "responder_name": resp_obj.get("name"),
                        "responder_status": resp_obj.get("availability_status"),
                        "assignment_status": rn_status or "ASSIGNED",
                        "responder_notification_id": rn.get("responder_notification_id"),
                    }

            enriched_incidents = []
            for inc in raw_incidents:
                if not isinstance(inc, dict):
                    continue
                inc_id = inc.get("incident_id") if inc.get("incident_id") is not None else inc.get("id")
                inc_id_str = str(inc_id or "").strip()
                type_id = (
                    inc.get("incident_types_id")
                    if inc.get("incident_types_id") is not None
                    else inc.get("incident_type_id")
                    if inc.get("incident_type_id") is not None
                    else inc.get("type_id")
                )
                matched_type = type_by_id.get(str(type_id or ""))
                assignment = current_assignment_by_incident.get(inc_id_str)
                raw_status_upper = str(inc.get("status") or "").strip().upper()
                is_assigned_status = raw_status_upper in {
                    "ACCEPTED",
                    "ASSIGNED",
                    "ACTIVE",
                    "RESPONDING",
                    "IN_PROGRESS",
                    "IN PROGRESS",
                    "DISPATCHED",
                }
                has_responder = assignment is not None
                assignment_mismatch = (is_assigned_status and not has_responder) or (
                    has_responder
                    and not is_assigned_status
                    and raw_status_upper not in {"RESOLVED", "COMPLETED", "CLOSED", "CANCELLED"}
                )

                raw_user_id = inc.get("user_id")
                user_id_str = str(raw_user_id).strip() if raw_user_id is not None else ""
                matched_user = users_by_id.get(user_id_str, {}) if user_id_str else {}
                # Live account first; otherwise the copy saved on the incident when it
                # was filed (supabase migration 0021), which survives account deletion.
                reporter_username = (
                    str(matched_user.get("username") or "").strip()
                    or str(inc.get("reporter_username") or "").strip()
                    or str(inc.get("username") or "").strip()
                    or None
                )
                reporter_full_name = (
                    str(matched_user.get("name") or "").strip()
                    or str(inc.get("reporter_name") or "").strip()
                    or None
                )
                reporter_phone_number = (
                    str(matched_user.get("phone_number") or "").strip()
                    or str(inc.get("reporter_phone_number") or "").strip()
                    or None
                )

                enriched_incidents.append(
                    {
                        **inc,
                        "incident_id": inc_id,
                        "username": reporter_username,
                        "reporter_username": reporter_username,
                        "reporter_full_name": reporter_full_name,
                        "reporter_name": reporter_username or reporter_full_name,
                        "reporter_phone_number": reporter_phone_number,
                        "incident_name": (matched_type or {}).get("incident_name") or "Incident",
                        "priority_level": (matched_type or {}).get("priority_level") or "MINOR",
                        "assigned_responder_id": assignment["responders_id"] if assignment else None,
                        "assigned_responder_name": assignment["responder_name"] if assignment else None,
                        "has_responder_assignment": has_responder,
                        "assignment_state": "assigned" if has_responder else "unassigned",
                        "assignment_mismatch": assignment_mismatch,
                    }
                )

            return Response(
                {
                    "incidents": enriched_incidents,
                    "incident_types": incident_types,
                    "locations": locations,
                    "responders": responders,
                    "responder_notifications": responder_notifications,
                    "logs": logs,
                },
                status=status.HTTP_200_OK,
            )
        except requests.RequestException as exc:
            resp = getattr(exc, "response", None)
            upstream_status = getattr(resp, "status_code", None)
            upstream_body = (getattr(resp, "text", "") or "")[:1000] if resp is not None else ""
            logger.exception(
                "DispatchDataView failed to load dispatch data (upstream_status=%s, upstream_body=%s): %s",
                upstream_status,
                upstream_body,
                exc,
            )
            return Response(
                {
                    "detail": f"Failed to load dispatch data: {exc}",
                    "upstream_status": upstream_status,
                    "upstream_body": upstream_body or None,
                },
                status=status.HTTP_502_BAD_GATEWAY,
            )


class SimulateEarthquakeView(APIView):
    """
    Protected endpoint allowing Clinic Staff or Admin users to create and persist
    a strictly isolated Simulation Test earthquake event (source='Simulation Test',
    is_simulation=True) without bypassing coverage/parameter validation.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        if not _is_clinic_staff_or_admin(request.user):
            return Response(
                {"detail": "Only clinic staff or admin users can trigger earthquake simulations."},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}

        classification = str(data.get("classification") or "earthquake_alert").strip()
        if classification not in {"monitoring", "advisory", "earthquake_alert"}:
            return Response(
                {"detail": "Invalid classification value."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            magnitude = float(data.get("magnitude", 6.2))
            depth_km = float(data.get("depth_km", 15.0))
            distance_km = float(data.get("distance_from_cdo_km", 20.0))
        except (TypeError, ValueError):
            return Response(
                {"detail": "Numeric fields (magnitude, depth_km, distance_from_cdo_km) must be valid numbers."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        place = str(data.get("place") or "Simulated Seismic Zone, Cagayan de Oro").strip()
        raw_intensity = data.get("reported_intensity", "VI")
        reported_intensity = (
            str(raw_intensity).strip() or None
            if raw_intensity is not None
            else None
        )

        try:
            event = create_and_sync_simulation_earthquake(
                magnitude=magnitude,
                place=place,
                classification=classification,
                depth_km=depth_km,
                distance_from_cdo_km=distance_km,
                reported_intensity=reported_intensity,
                created_by=request.user.username,
            )
            if not is_simulation_event(event):
                return Response(
                    {"detail": "Simulation event isolation check failed."},
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                )
            notifications_created = create_earthquake_notifications_in_supabase(
                [event],
                include_simulations=True,
            )
        except ValueError as val_exc:
            return Response(
                {"detail": str(val_exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as exc:
            logger.error(f"Earthquake simulation sync error: {str(exc)}")
            return Response(
                {"detail": f"Failed to persist simulation to Supabase: {str(exc)}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        clear_earthquake_caches()
        cache.delete(EARTHQUAKE_FEED_CACHE_KEY)
        enriched_event = _enrich_event_alert_state(event)

        return Response(
            {
                "detail": "Simulation earthquake created and synced.",
                "event": enriched_event,
                "notifications_created": notifications_created,
            },
            status=status.HTTP_201_CREATED,
        )


def _serialize_kiosk_device(device: KioskDevice) -> dict[str, Any]:
    return {
        "id": device.pk,
        "code": device.code,
        "username": device.owner.get_username(),
        "name": device.name,
        "location": device.location,
        "is_active": device.is_active,
        "last_seen_at": device.last_seen_at,
    }


class KioskDeviceListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        devices = KioskDevice.objects.select_related("owner").order_by("name")
        return Response(
            {"kiosks": [_serialize_kiosk_device(device) for device in devices]},
            status=status.HTTP_200_OK,
        )

    def post(self, request):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        code = str(data.get("code") or "").strip().lower()
        name = str(data.get("name") or "").strip()
        location = str(data.get("location") or "").strip()
        username = str(data.get("username") or "").strip()
        password = data.get("password")

        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,63}", code):
            return Response(
                {"detail": "code must be 2-64 lowercase letters, numbers, underscores, or hyphens."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            username = User._meta.get_field("username").clean(username, None)
        except ValidationError as exc:
            return Response(
                {"detail": "A valid kiosk username is required.", "username_errors": exc.messages},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not isinstance(password, str) or not password:
            return Response(
                {"detail": "A kiosk password is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            validate_password(password, user=User(username=username))
        except ValidationError as exc:
            return Response(
                {"detail": "The kiosk password does not meet the password requirements.", "password_errors": exc.messages},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not name or len(name) > 120 or not location or len(location) > 180:
            return Response(
                {"detail": "A name (max 120 characters) and location (max 180 characters) are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if KioskDevice.objects.filter(code__iexact=code).exists():
            return Response(
                {"detail": "A kiosk with that code already exists."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if User.objects.filter(username__iexact=username).exists():
            return Response(
                {"detail": "A user account already exists with that username."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        _, secret_hash = KioskDevice.generate_secret()
        with transaction.atomic():
            kiosk_user = User.objects.create_user(
                username=username,
                password=password,
                email="",
            )
            profile, _ = UserProfile.objects.get_or_create(user=kiosk_user)
            profile.role = "kiosk"
            profile.name = name[:50]
            profile.save(update_fields=["role", "name"])
            kiosk = KioskDevice.objects.create(
                owner=kiosk_user,
                code=code,
                name=name,
                location=location,
                device_token_hash=secret_hash,
            )
            supabase_synced, sync_warning = _sync_user_profile_with_supabase(
                kiosk_user,
                profile,
            )

        return Response(
            {
                **_serialize_kiosk_device(kiosk),
                "supabase_synced": supabase_synced,
                "sync_warning": sync_warning,
            },
            status=status.HTTP_201_CREATED,
        )


class KioskDeviceDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def patch(self, request, kiosk_id: int):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        kiosk = KioskDevice.objects.select_related("owner").filter(pk=kiosk_id).first()
        if kiosk is None:
            return Response(
                {"detail": "Kiosk account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        data = request.data if isinstance(request.data, dict) else {}
        code = kiosk.code
        if "code" in data:
            code = str(data.get("code") or "").strip().lower()
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,63}", code):
                return Response(
                    {"detail": "code must be 2-64 lowercase letters, numbers, underscores, or hyphens."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if KioskDevice.objects.filter(code__iexact=code).exclude(pk=kiosk.pk).exists():
                return Response(
                    {"detail": "A kiosk with that code already exists."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        username = kiosk.owner.get_username()
        if "username" in data:
            try:
                username = User._meta.get_field("username").clean(
                    str(data.get("username") or "").strip(),
                    None,
                )
            except ValidationError as exc:
                return Response(
                    {
                        "detail": "A valid kiosk username is required.",
                        "username_errors": exc.messages,
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if User.objects.filter(username__iexact=username).exclude(pk=kiosk.owner_id).exists():
                return Response(
                    {"detail": "A user account already exists with that username."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        name = str(data.get("name", kiosk.name) or "").strip()
        location = str(data.get("location", kiosk.location) or "").strip()
        if not name or len(name) > 120 or not location or len(location) > 180:
            return Response(
                {"detail": "A name (max 120 characters) and location (max 180 characters) are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        is_active = kiosk.is_active
        if "is_active" in data:
            if not isinstance(data["is_active"], bool):
                return Response(
                    {"detail": "is_active must be a boolean."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            is_active = data["is_active"]

        password = data.get("password")
        if password not in (None, ""):
            if not isinstance(password, str):
                return Response(
                    {"detail": "Password must be a string."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            password_user = User(
                username=username,
                email=kiosk.owner.email,
                first_name=kiosk.owner.first_name,
                last_name=kiosk.owner.last_name,
            )
            try:
                validate_password(password, user=password_user)
            except ValidationError as exc:
                return Response(
                    {
                        "detail": "The kiosk password does not meet the password requirements.",
                        "password_errors": exc.messages,
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

        profile_changed = username != kiosk.owner.get_username() or name != kiosk.name
        with transaction.atomic():
            kiosk.code = code
            kiosk.name = name
            kiosk.location = location
            kiosk.is_active = is_active
            kiosk.save(update_fields=["code", "name", "location", "is_active", "updated_at"])

            owner = kiosk.owner
            owner_fields = []
            if username != owner.get_username():
                owner.username = username
                owner_fields.append("username")
            if password:
                owner.set_password(password)
                owner_fields.append("password")
            if owner.is_active != is_active:
                owner.is_active = is_active
                owner_fields.append("is_active")
            if owner_fields:
                owner.save(update_fields=owner_fields)

            profile, _ = UserProfile.objects.get_or_create(user=owner)
            profile.name = name[:50]
            profile.save(update_fields=["name"])

        supabase_synced, sync_warning = (True, None)
        if profile_changed:
            supabase_synced, sync_warning = _sync_user_profile_with_supabase(
                owner,
                profile,
            )

        return Response(
            {
                **_serialize_kiosk_device(kiosk),
                "supabase_synced": supabase_synced,
                "sync_warning": sync_warning,
            },
            status=status.HTTP_200_OK,
        )

    def delete(self, request, kiosk_id: int):
        if not _is_admin_user(request.user):
            return Response(
                {"detail": "Admin role required."},
                status=status.HTTP_403_FORBIDDEN,
            )

        kiosk = KioskDevice.objects.select_related("owner").filter(pk=kiosk_id).first()
        if kiosk is None:
            return Response(
                {"detail": "Kiosk account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        kiosk.owner.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class KioskAuthenticateView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "kiosk_auth"

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        username = str(data.get("username") or "").strip()
        password = data.get("password")
        code = str(data.get("code") or "").strip().lower()
        device_secret = str(data.get("device_secret") or "").strip()

        if username and isinstance(password, str) and password:
            kiosk = KioskDevice.objects.select_related("owner").filter(
                owner__username__iexact=username,
            ).first()
            authenticated_user = (
                authenticate(
                    request,
                    username=kiosk.owner.get_username(),
                    password=password,
                )
                if kiosk
                else None
            )
            if not kiosk or not authenticated_user or authenticated_user.pk != kiosk.owner_id:
                return Response(
                    {"detail": "Invalid kiosk credentials."},
                    status=status.HTTP_401_UNAUTHORIZED,
                )
        elif code and device_secret:
            kiosk = KioskDevice.objects.select_related("owner").filter(code=code).first()
            if not kiosk or not kiosk.verify_secret(device_secret):
                return Response(
                    {"detail": "Invalid kiosk credentials."},
                    status=status.HTTP_401_UNAUTHORIZED,
                )
        else:
            return Response(
                {"detail": "Invalid kiosk credentials."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        if not kiosk.is_active:
            return Response(
                {"detail": "This kiosk device is disabled."},
                status=status.HTTP_403_FORBIDDEN,
            )

        profile, _ = UserProfile.objects.get_or_create(user=kiosk.owner)
        if profile.role == "user":
            # Kiosks created before the separate "kiosk" role existed.
            profile.role = "kiosk"
            profile.save(update_fields=["role"])
        if profile.role != "kiosk" or not kiosk.owner.is_active:
            return Response(
                {"detail": "The kiosk account is not permitted to report incidents."},
                status=status.HTTP_403_FORBIDDEN,
            )
        supabase_synced, sync_warning = _sync_user_profile_with_supabase(
            kiosk.owner,
            profile,
        )
        if not supabase_synced:
            return Response(
                {
                    "detail": "The kiosk account could not sync with Supabase.",
                    "sync_warning": sync_warning,
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        refresh = RefreshToken.for_user(kiosk.owner)
        try:
            supabase_access_token = create_supabase_access_token(
                kiosk.owner,
                profile,
            )
        except SupabaseTokenNotConfigured as exc:
            logger.error("Kiosk authentication requires Supabase JWT configuration: %s", exc)
            return Response(
                {"detail": "Kiosk authentication requires Supabase JWT configuration."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        kiosk.mark_seen()
        return Response(
            {
                "access": str(refresh.access_token),
                "refresh": str(refresh),
                "supabase_access_token": supabase_access_token,
                "user": _serialize_user_payload(kiosk.owner, profile),
                "kiosk": {
                    "code": kiosk.code,
                    "name": kiosk.name,
                    "location": kiosk.location,
                },
            },
            status=status.HTTP_200_OK,
        )


class AcknowledgeEarthquakeAlertView(APIView):
    """
    Acknowledges an earthquake alert using its exact external_event_id first
    (with numeric row id fallback only if needed), preserving acknowledgment state
    and silencing physical hardware alarms for non-simulation events.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, event_id: str):
        if not _is_clinic_staff_or_admin(request.user):
            return Response(
                {"detail": "Only clinic staff or admin users can acknowledge earthquake alerts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        stored_event_id = str(event_id or "").strip()
        if not stored_event_id:
            return Response(
                {"detail": "Earthquake event ID is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        supabase_url, service_key, headers = _get_supabase_admin_config()
        if not supabase_url or not service_key:
            return Response(
                {"detail": "Supabase configuration is missing."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        now_utc = dj_timezone.now().astimezone(timezone.utc)
        now_iso = now_utc.isoformat()

        patch_headers = {
            **headers,
            "Prefer": "return=representation",
        }

        patch_payload = {
            "acknowledged": True,
            "acknowledged_by": request.user.id,
            "acknowledged_at": now_iso,
            "alert_active": False,
            "alert_display_active": False,
            "buzzer_enabled": False,
            "led_enabled": False,
            "alert_pattern": "none",
        }

        try:
            resp = requests.patch(
                f"{supabase_url}/rest/v1/earthquake_monitoring",
                params={"external_event_id": f"eq.{stored_event_id}"},
                headers=patch_headers,
                json=patch_payload,
                timeout=10,
            )
            if not resp.ok:
                logger.error(
                    "Failed to acknowledge earthquake %s in Supabase (%s): %s",
                    stored_event_id,
                    resp.status_code,
                    resp.text,
                )
                return Response(
                    {"detail": f"Failed to update alert acknowledgment in Supabase: {resp.text}"},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            updated_rows = resp.json() if resp.text else []
            if isinstance(updated_rows, list) and not updated_rows and stored_event_id.isdigit():
                fallback_resp = requests.patch(
                    f"{supabase_url}/rest/v1/earthquake_monitoring",
                    params={"id": f"eq.{stored_event_id}"},
                    headers=patch_headers,
                    json=patch_payload,
                    timeout=10,
                )
                if fallback_resp.ok:
                    fallback_rows = fallback_resp.json() if fallback_resp.text else []
                    if isinstance(fallback_rows, list) and fallback_rows:
                        updated_rows = fallback_rows
        except Exception as exc:
            logger.exception("Error acknowledging earthquake %s: %s", stored_event_id, exc)
            return Response(
                {"detail": f"Error acknowledging earthquake alert: {exc}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        row = (
            updated_rows[0]
            if isinstance(updated_rows, list) and updated_rows
            else {"external_event_id": stored_event_id, **patch_payload}
        )
        matched_event_id = str(
            row.get("external_event_id") or row.get("id") or stored_event_id
        ).strip()

        if getattr(settings, "ENABLE_EARTHQUAKE_HARDWARE_SYNC", False) and not is_simulation_event(row):
            try:
                silenced_event = {
                    **row,
                    "classification": "earthquake_alert",
                    "acknowledged": True,
                    "alert_active": False,
                    **build_hardware_alarm_state(None, now_utc=now_utc),
                }
                sync_alert_hardware_state([silenced_event])
            except Exception as hw_exc:
                logger.warning("Hardware alarm silence sync warning for %s: %s", matched_event_id, hw_exc)

        clear_earthquake_caches()
        cache.delete("phivolcs_ustp_cdo_earthquakes")

        expires_dt = parse_event_timestamp(row.get("alert_expires_at"))
        return Response(
            {
                "detail": "Earthquake alert acknowledged.",
                "event_id": matched_event_id,
                "classification": row.get("classification", "earthquake_alert"),
                "alert_active": False,
                "alert_display_active": False,
                "acknowledged": True,
                "acknowledged_by": request.user.id,
                "alert_acknowledged_at": now_iso,
                "alert_expires_at": (
                    expires_dt.isoformat() if expires_dt else row.get("alert_expires_at")
                ),
            },
            status=status.HTTP_200_OK,
        )


class LoginView(TokenObtainPairView):
    serializer_class = AuthTokenSerializer

    def post(self, request, *args, **kwargs):
        response = super().post(request, *args, **kwargs)

        if response.status_code == 200:
            username = request.data.get("username")
            try:
                user = User.objects.get(username=username)
                synced, warning = _sync_user_profile_with_supabase(user, user.profile)
                response.data["supabase_synced"] = synced
                response.data["sync_warning"] = warning
            except User.DoesNotExist:
                pass

        return response


class ClinicPortalLoginView(LoginView):
    serializer_class = ClinicPortalAuthTokenSerializer


class MobileLoginView(TokenObtainPairView):
    serializer_class = MobileAuthTokenSerializer

    def post(self, request, *args, **kwargs):
        response = super().post(request, *args, **kwargs)

        if response.status_code == 200:
            username = request.data.get("username")
            try:
                user = User.objects.get(username=username)
                synced, warning = _sync_user_profile_with_supabase(user, user.profile)
                response.data["supabase_synced"] = synced
                response.data["sync_warning"] = warning
            except User.DoesNotExist:
                pass

        return response


class SyncProfileView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        synced, warning = _sync_user_profile_with_supabase(request.user, request.user.profile)
        return Response({
            "supabase_synced": synced,
            "sync_warning": warning,
        })


class ProfileDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        profile, _ = UserProfile.objects.get_or_create(user=user)
        return Response(_serialize_user_payload(user, profile), status=status.HTTP_200_OK)


class UpdateProfileView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def put(self, request):
        user = request.user
        profile, _ = UserProfile.objects.get_or_create(user=user)

        data = request.data if isinstance(request.data, dict) else {}
        new_username = data.get("username")
        new_email = data.get("email")

        # The ID number is fixed once set; only an admin (Django admin) can correct it.
        current_student_id = (profile.student_id or "").strip()
        requested_student_id = str(data.get("student_id", current_student_id) or "").strip()
        if current_student_id and requested_student_id != current_student_id:
            return Response(
                {"error": "Only an admin can change your ID number."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if new_username and new_username != user.username:
            if User.objects.filter(username=new_username).exclude(pk=user.pk).exists():
                return Response({"error": "Username already taken."}, status=status.HTTP_400_BAD_REQUEST)
            user.username = new_username

        if new_email and new_email != user.email:
            if User.objects.filter(email=new_email).exclude(pk=user.pk).exists():
                return Response({"error": "Email already registered."}, status=status.HTTP_400_BAD_REQUEST)
            user.email = new_email

        user.save()

        profile.name = data.get("name", profile.name)
        profile.student_id = data.get("student_id", profile.student_id)
        profile.course = data.get("course", profile.course)
        profile.phone_number = data.get("phone_number", profile.phone_number)
        profile.save()

        supabase_synced, sync_warning = _sync_user_profile_with_supabase(user, profile)

        return Response({
            "message": "Profile updated successfully.",
            "supabase_synced": supabase_synced,
            "sync_warning": sync_warning,
            "user": _serialize_user_payload(user, profile),
        }, status=status.HTTP_200_OK)


class ProfileAvatarView(APIView):
    """
    Upload (POST) or remove (DELETE) the signed-in user's profile picture.

    POST accepts either JSON `{"avatar_base64": "<base64 JPEG/PNG/WebP>"}` (used by
    the mobile app) or a multipart file field named `avatar`.
    """

    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def post(self, request):
        too_large = Response(
            {"detail": "The picture is too large. The maximum size is 2 MB."},
            status=status.HTTP_400_BAD_REQUEST,
        )
        upload = request.FILES.get("avatar")
        encoded = request.data.get("avatar_base64") if upload is None else None

        if upload is not None:
            if upload.size > PROFILE_AVATAR_MAX_BYTES:
                return too_large
            data = upload.read()
        elif isinstance(encoded, str) and encoded.strip():
            encoded = encoded.strip()
            if encoded.startswith("data:") and "," in encoded:
                encoded = encoded.split(",", 1)[1]
            # 4 base64 characters encode 3 bytes.
            if len(encoded) > (PROFILE_AVATAR_MAX_BYTES * 4) // 3 + 4:
                return too_large
            try:
                data = base64.b64decode(encoded, validate=True)
            except (binascii.Error, ValueError):
                return Response({"detail": "The picture data is not valid."}, status=status.HTTP_400_BAD_REQUEST)
            if len(data) > PROFILE_AVATAR_MAX_BYTES:
                return too_large
        else:
            return Response({"detail": "Choose a picture to upload."}, status=status.HTTP_400_BAD_REQUEST)

        image_type = detect_avatar_image_type(data)
        if image_type is None:
            return Response(
                {"detail": "Only JPEG, PNG or WebP pictures are allowed."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        content_type, extension = image_type

        user = request.user
        profile, _ = UserProfile.objects.get_or_create(user=user)
        # A new file name each time so phones never show a cached old picture.
        object_path = f"{user.pk}/{secrets.token_hex(8)}.{extension}"

        try:
            upload_profile_avatar(object_path, data, content_type)
        except (SupabaseNotConfigured, SupabaseRequestFailed) as exc:
            logger.error("Avatar upload failed for user %s: %s", user.pk, exc)
            return Response(
                {"detail": "Could not save your picture right now. Please try again."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        old_path = profile.avatar_path
        profile.avatar_path = object_path
        profile.save(update_fields=["avatar_path"])
        if old_path and old_path != object_path:
            delete_profile_avatar(old_path)

        return Response({"user": _serialize_user_payload(user, profile)}, status=status.HTTP_200_OK)

    def delete(self, request):
        user = request.user
        profile, _ = UserProfile.objects.get_or_create(user=user)
        old_path = profile.avatar_path
        if old_path:
            profile.avatar_path = None
            profile.save(update_fields=["avatar_path"])
            delete_profile_avatar(old_path)
        return Response({"user": _serialize_user_payload(user, profile)}, status=status.HTTP_200_OK)


class ChangePasswordView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        user = request.user
        if str(getattr(getattr(user, "profile", None), "role", "")).lower() == "clinic_staff":
            return Response(
                {"error": "Responder accounts do not use password sign-in."},
                status=status.HTTP_403_FORBIDDEN,
            )
        current_password = request.data.get("current_password")
        new_password = request.data.get("new_password")

        if not current_password or not new_password:
            return Response({"error": "Current and new passwords are required."}, status=status.HTTP_400_BAD_REQUEST)

        if not user.check_password(current_password):
            return Response({"error": "Current password is incorrect."}, status=status.HTTP_400_BAD_REQUEST)

        if len(str(new_password).strip()) < 6:
            return Response({"error": "New password must be at least 6 characters long."}, status=status.HTTP_400_BAD_REQUEST)

        user.set_password(new_password)
        user.save()

        return Response({"message": "Password updated successfully."}, status=status.HTTP_200_OK)


class ExistingUserTokenRefreshView(TokenRefreshView):
    def post(self, request, *args, **kwargs):
        try:
            return super().post(request, *args, **kwargs)
        except User.DoesNotExist:
            return Response(
                {
                    "detail": (
                        "The account for this session no longer exists. "
                        "Sign in again."
                    )
                },
                status=status.HTTP_401_UNAUTHORIZED,
            )


class SupabaseTokenView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        return Response({
            "supabase_access_token": create_supabase_access_token(
                request.user,
                request.user.profile,
            ),
        })


class RegisterView(generics.CreateAPIView):
    queryset = User.objects.all()
    permission_classes = [permissions.AllowAny]
    serializer_class = RegisterSerializer

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()

        supabase_synced, sync_warning = _sync_user_profile_with_supabase(user, user.profile)

        refresh = RefreshToken.for_user(user)
        try:
            supabase_access_token = create_supabase_access_token(user, user.profile)
        except SupabaseTokenNotConfigured:
            supabase_access_token = None

        return Response({
            "message": "User registered successfully.",
            "supabase_synced": supabase_synced,
            "sync_warning": sync_warning,
            "access": str(refresh.access_token),
            "refresh": str(refresh),
            "supabase_access_token": supabase_access_token,
            "user": _serialize_user_payload(user, user.profile),
        }, status=status.HTTP_201_CREATED)


class PasswordResetRequestView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        identifier = str(
            data.get("email") or data.get("username") or data.get("target") or ""
        ).strip()
        flow = _password_reset_flow(data)

        if not identifier:
            return Response(
                {"error": "Email address is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if flow not in {"", "admin", "clinic_portal"}:
            return Response(
                {"error": "Invalid password reset flow."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = _resolve_reset_user(identifier)
        if (
            not user
            or not (user.email or "").strip()
            or not _password_reset_flow_allowed(user, flow)
        ):
            return Response(
                {"error": "No account with that email address was found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        normalized_email = user.email.strip().lower()
        otp_code = f"{random.randint(0, 999999):06d}"
        cache_key = _password_reset_cache_key(normalized_email)
        cache.set(
            cache_key,
            {
                "user_id": user.pk,
                "otp": otp_code,
                "attempts": 0,
                "verified": False,
                "flow": flow,
            },
            timeout=OTP_EXPIRY_SECONDS,
        )

        try:
            send_mail(
                subject="SAFE Password Reset Verification Code",
                message=(
                    f"Your password reset verification code is: {otp_code}\n\n"
                    f"This code will expire in {OTP_EXPIRY_SECONDS // 60} minutes."
                ),
                from_email=getattr(settings, "DEFAULT_FROM_EMAIL", None)
                or getattr(settings, "EMAIL_HOST_USER", None)
                or "noreply@safe.local",
                recipient_list=[user.email.strip()],
                fail_silently=False,
            )
        except Exception as exc:
            logger.exception("Failed to send password reset OTP to %s: %s", normalized_email, exc)
            return Response(
                {"error": "Failed to send verification code email."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        return Response(
            {
                "message": "Verification code sent to your email.",
                "email": normalized_email,
            },
            status=status.HTTP_200_OK,
        )


class VerifyOtpView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        identifier = str(
            data.get("email") or data.get("username") or data.get("target") or ""
        ).strip()
        otp = str(data.get("otp") or data.get("code") or "").strip()
        flow = _password_reset_flow(data)

        if not identifier or not otp:
            return Response(
                {"error": "Email and OTP code are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = _resolve_reset_user(identifier)
        normalized_email = (
            user.email.strip().lower()
            if user and (user.email or "").strip()
            else identifier.lower()
        )
        cache_key = _password_reset_cache_key(normalized_email)
        record = cache.get(cache_key)

        if not isinstance(record, dict):
            return Response(
                {"error": "OTP code has expired or is invalid. Please request a new one."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if (
            not user
            or record.get("user_id") != user.pk
            or str(record.get("flow") or "") != flow
            or not _password_reset_flow_allowed(user, flow)
        ):
            return Response(
                {"error": "OTP code has expired or is invalid. Please request a new one."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        attempts = int(record.get("attempts", 0))
        if attempts >= MAX_ATTEMPTS:
            cache.delete(cache_key)
            return Response(
                {"error": "Maximum OTP verification attempts exceeded. Please request a new code."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if str(record.get("otp", "")) != otp:
            record["attempts"] = attempts + 1
            cache.set(cache_key, record, timeout=OTP_EXPIRY_SECONDS)
            remaining = max(0, MAX_ATTEMPTS - record["attempts"])
            return Response(
                {
                    "error": "Invalid OTP code.",
                    "attempts_remaining": remaining,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        record["verified"] = True
        cache.set(cache_key, record, timeout=OTP_EXPIRY_SECONDS)

        return Response(
            {
                "message": "OTP verified successfully.",
                "verified": True,
            },
            status=status.HTTP_200_OK,
        )


class ConfirmPasswordResetView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        identifier = str(
            data.get("email") or data.get("username") or data.get("target") or ""
        ).strip()
        otp = str(data.get("otp") or data.get("code") or "").strip()
        flow = _password_reset_flow(data)
        new_password = str(
            data.get("new_password") or data.get("password") or ""
        )

        if not identifier or not new_password:
            return Response(
                {"error": "Email and new password are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if len(new_password.strip()) < 6:
            return Response(
                {"error": "Password must be at least 6 characters long."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = _resolve_reset_user(identifier)
        if not user:
            return Response(
                {"error": "Account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        normalized_email = (user.email or identifier).strip().lower()
        cache_key = _password_reset_cache_key(normalized_email)
        record = cache.get(cache_key)

        if not isinstance(record, dict):
            return Response(
                {"error": "Password reset session has expired. Please request a new OTP code."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if (
            record.get("user_id") != user.pk
            or str(record.get("flow") or "") != flow
            or not _password_reset_flow_allowed(user, flow)
        ):
            return Response(
                {"error": "Password reset session has expired. Please request a new OTP code."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        is_verified = bool(record.get("verified"))
        if not is_verified:
            attempts = int(record.get("attempts", 0))
            if attempts >= MAX_ATTEMPTS:
                cache.delete(cache_key)
                return Response(
                    {"error": "Maximum OTP verification attempts exceeded. Please request a new code."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not otp or str(record.get("otp", "")) != otp:
                record["attempts"] = attempts + 1
                cache.set(cache_key, record, timeout=OTP_EXPIRY_SECONDS)
                return Response(
                    {"error": "OTP code is invalid or has not been verified."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        user.set_password(new_password)
        user.save()
        cache.delete(cache_key)

        return Response(
            {"message": "Password reset successfully."},
            status=status.HTTP_200_OK,
        )