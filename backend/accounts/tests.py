from datetime import datetime, timedelta, timezone
from io import StringIO
from unittest.mock import MagicMock, patch

import jwt
from django.contrib.auth.models import User
from django.core.cache import cache
from django.core.management import call_command
from django.core.management import CommandError, call_command
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken
import requests

from .earthquake_service import (
    DEFAULT_MAGNITUDE_MONITORING_RADII,
    build_earthquake_notification_rows,
    classify_event,
    EARTHQUAKE_FEED_CACHE_KEY,
    clear_earthquake_caches,
    create_earthquake_notifications_in_supabase,
    extract_verified_cdo_intensity,
    fetch_earthquakes_from_supabase,
    filter_events_for_feed,
    filter_events_for_hardware_alarm_sync,
    get_magnitude_monitoring_radius_km,
    apply_alert_lifecycle_state,
    build_hardware_alarm_state,
    fetch_phivolcs_raw_events,
    is_event_within_magnitude_coverage,
    is_event_within_regional_radius,
    _parse_phivolcs_bulletin_intensities,
    _resolve_phivolcs_bulletin_url,
    sync_earthquakes_to_supabase,
    validate_and_normalize_event,
)
from .models import KioskDevice, UserProfile
from .supabase_tokens import SupabaseTokenNotConfigured, create_supabase_access_token
from .utils import SupabaseRequestFailed, sync_user_to_supabase
from .views import _merge_and_deduplicate_events


def _make_normalized_event(
    ext_id: str = "phivolcs:eq-101",
    magnitude: float = 4.8,
    place: str = "28 km SE of Cagayan de Oro City, Misamis Oriental",
    distance_from_cdo_km: float = 28.0,
    classification: str = "earthquake_alert",
    source: str = "PHIVOLCS",
    minutes_ago: int = 10,
    evaluated_minutes_ago: int = 5,
    reported_intensity: str | None = "IV",
    cdo_intensity: str | None = None,
    other_locality_intensity: str | None = None,
) -> dict:
    now = datetime.now(timezone.utc)
    occurred_at = (now - timedelta(minutes=minutes_ago)).isoformat()
    evaluated_at = (now - timedelta(minutes=evaluated_minutes_ago)).isoformat()
    occ_dt = datetime.fromisoformat(occurred_at)

    return {
        "id": ext_id,
        "external_event_id": ext_id,
        "magnitude": magnitude,
        "place": place,
        "latitude": 8.28,
        "longitude": 124.85,
        "depth_km": 12.0,
        "distance_from_cdo_km": distance_from_cdo_km,
        "reported_intensity": reported_intensity,
        "cdo_intensity": cdo_intensity,
        "other_locality_intensity": other_locality_intensity,
        "classification": classification,
        "source": source,
        "url": "https://earthquake.phivolcs.dost.gov.ph/",
        "event_occurred_at": occurred_at,
        "time": int(occ_dt.timestamp() * 1000),
        "evaluated_at": evaluated_at,
    }


def _mock_http_response(payload, status_code: int = 200, ok: bool | None = None) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.ok = (200 <= status_code < 300) if ok is None else ok
    resp.json.return_value = payload
    resp.text = "" if isinstance(payload, (list, dict)) else str(payload)
    return resp


def _error_message(response) -> str:
    data = getattr(response, "data", None)
    if isinstance(data, dict):
        return str(data.get("detail") or data.get("error") or data)
    return str(data)


def _route_supabase_request(persisted_rows=None):
    """Route mocked requests.request calls cleanly by HTTP method and endpoint."""
    rows_for_lookup = list(persisted_rows or [])

    def _side_effect(method, url, *args, **kwargs):
        upper_method = str(method or "GET").upper()
        url_str = str(url or "")
        params = kwargs.get("params") or {}

        if upper_method == "GET" and "/rest/v1/earthquake_monitoring" in url_str:
            # _fetch_existing_monitoring_rows uses "external_event_id": "in.(...)"
            if "external_event_id" in params and str(params["external_event_id"]).startswith("in.("):
                return _mock_http_response(rows_for_lookup)
            return _mock_http_response(rows_for_lookup)

        if upper_method == "GET" and "/rest/v1/push_tokens" in url_str:
            return _mock_http_response([])

        if upper_method == "POST" and "/rest/v1/earthquake_monitoring" in url_str:
            return _mock_http_response([], status_code=201)

        if upper_method == "POST" and "/rest/v1/notification" in url_str:
            return _mock_http_response([], status_code=201)

        if upper_method == "POST" and "/rest/v1/earthquake_alert_state" in url_str:
            return _mock_http_response([], status_code=201)

        if upper_method == "PATCH" and "/rest/v1/earthquake_monitoring" in url_str:
            ext_filter = str(params.get("external_event_id") or "")
            matched_id = ext_filter.removeprefix("eq.") or "phivolcs:2026-1119-01"
            return _mock_http_response(
                [
                    {
                        "external_event_id": matched_id,
                        "classification": "earthquake_alert",
                        "acknowledged": True,
                        "alert_active": False,
                    }
                ],
                status_code=200,
            )

        return _mock_http_response([], status_code=200)

    return _side_effect


class LoginResponseTests(TestCase):
    def setUp(self):
        cache.clear()

    @patch("accounts.views.sync_user_to_supabase")
    @patch("accounts.serializers.sync_user_to_supabase")
    def test_login_returns_authenticated_user_role_and_syncs_profile(
        self,
        serializer_sync,
        view_sync,
    ):
        user = User.objects.create_user(username="safe-admin", password="test-password")
        user.profile.role = "admin"
        user.profile.save()

        response = APIClient().post(
            "/api/auth/login/",
            {"username": "safe-admin", "password": "test-password"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["user"]["id"], user.id)
        self.assertEqual(response.data["user"]["role"], "admin")
        self.assertTrue(response.data["supabase_synced"])
        self.assertIsNone(response.data["sync_warning"])
        self.assertTrue(serializer_sync.called or view_sync.called)

    @patch("accounts.views.sync_user_to_supabase", side_effect=SupabaseRequestFailed("Supabase failure"))
    @patch(
        "accounts.serializers.sync_user_to_supabase",
        side_effect=SupabaseRequestFailed("Supabase failure"),
    )
    def test_login_succeeds_and_reports_when_supabase_sync_fails(
        self,
        _serializer_sync,
        _view_sync,
    ):
        User.objects.create_user(username="local-only", password="test-password")

        response = APIClient().post(
            "/api/auth/login/",
            {"username": "local-only", "password": "test-password"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["supabase_synced"])
        self.assertEqual(response.data["sync_warning"], "Supabase failure")


class ClinicPortalAccountTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="portal-admin", password="admin-password")
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    def test_admin_can_create_list_and_delete_clinic_portal_account(self):
        response = self.client.post(
            "/api/auth/clinic-portal-accounts/",
            {
                "username": "clinic-main",
                "name": "Main Clinic",
                "email": "clinic@example.test",
                "password": "ClinicPass123!",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        clinic_user = User.objects.get(username="clinic-main")
        self.assertEqual(clinic_user.profile.role, "clinic_portal")
        self.assertFalse(clinic_user.is_staff)
        self.assertEqual(
            self.client.get("/api/auth/clinic-portal-accounts/").data[0]["username"],
            "clinic-main",
        )

        response = self.client.delete(
            f"/api/auth/clinic-portal-accounts/{clinic_user.pk}/"
        )
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(User.objects.filter(pk=clinic_user.pk).exists())

    @patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
    def test_admin_can_create_responder_without_password(self, _sync_user):
        response = self.client.post(
            "/api/auth/clinic-staff/create/",
            {
                "username": "responder-no-login",
                "name": "Responder No Login",
                "email": "responder-no-login@example.test",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        responder = User.objects.get(username="responder-no-login")
        self.assertEqual(responder.profile.role, "clinic_staff")
        self.assertFalse(responder.is_active)
        self.assertFalse(responder.has_usable_password())

    def test_non_admin_cannot_manage_clinic_portal_accounts(self):
        responder = User.objects.create_user(username="portal-responder", password="staff-password")
        responder.profile.role = "clinic_staff"
        responder.profile.save(update_fields=["role"])
        self.client.force_authenticate(user=responder)

        response = self.client.post(
            "/api/auth/clinic-portal-accounts/",
            {
                "username": "clinic-main",
                "password": "ClinicPass123!",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(User.objects.filter(username="clinic-main").exists())

    @patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
    @patch("accounts.serializers.sync_user_to_supabase")
    def test_only_clinic_portal_role_can_use_clinic_login(self, _serializer_sync, _view_sync):
        portal_user = User.objects.create_user(
            username="clinic-login",
            password="clinic-password",
        )
        portal_user.profile.role = "clinic_portal"
        portal_user.profile.save(update_fields=["role"])

        response = APIClient().post(
            "/api/auth/clinic-login/",
            {"username": "clinic-login", "password": "clinic-password"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["user"]["role"], "clinic_portal")

        response = APIClient().post(
            "/api/auth/login/",
            {"username": "clinic-login", "password": "clinic-password"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

        for username, role in (
            ("login-responder", "clinic_staff"),
            ("login-user", "user"),
            ("login-admin", "admin"),
        ):
            account = User.objects.create_user(username=username, password="valid-password")
            account.profile.role = role
            account.profile.save(update_fields=["role"])

            response = APIClient().post(
                "/api/auth/clinic-login/",
                {"username": username, "password": "valid-password"},
                format="json",
            )
            self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

        responder_login = APIClient().post(
            "/api/auth/login/",
            {"username": "login-responder", "password": "valid-password"},
            format="json",
        )
        self.assertEqual(responder_login.status_code, status.HTTP_401_UNAUTHORIZED)


class MobileLoginRestrictionTests(TestCase):
    def setUp(self):
        cache.clear()

    @patch("accounts.views.sync_user_to_supabase")
    @patch("accounts.serializers.sync_user_to_supabase")
    def test_mobile_login_restriction(self, _serializer_sync, _view_sync):
        student_user = User.objects.create_user(username="student1", password="test-password")
        student_user.profile.role = "student"
        student_user.profile.save()

        response = APIClient().post(
            "/api/auth/login/mobile/",
            {"username": "student1", "password": "test-password"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["user"]["role"], "student")

        standard_user = User.objects.create_user(username="user1", password="test-password")
        standard_user.profile.role = "user"
        standard_user.profile.save()

        response = APIClient().post(
            "/api/auth/login/mobile/",
            {"username": "user1", "password": "test-password"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["user"]["role"], "user")

        admin_user = User.objects.create_user(username="admin1", password="test-password")
        admin_user.profile.role = "admin"
        admin_user.profile.save()

        response = APIClient().post(
            "/api/auth/login/mobile/",
            {"username": "admin1", "password": "test-password"},
            format="json",
        )
        self.assertEqual(response.status_code, 401)
        self.assertIn("No active account found", str(response.data))

        staff_user = User.objects.create_user(username="staff1", password="test-password")
        staff_user.profile.role = "clinic_staff"
        staff_user.profile.save()

        response = APIClient().post(
            "/api/auth/login/mobile/",
            {"username": "staff1", "password": "test-password"},
            format="json",
        )
        self.assertEqual(response.status_code, 401)
        self.assertIn("No active account found", str(response.data))


class RegistrationTests(TestCase):
    def setUp(self):
        cache.clear()

    @patch("accounts.views.sync_user_to_supabase")
    @patch("accounts.serializers.sync_user_to_supabase")
    def test_registration_creates_user_and_syncs_profile_without_password(
        self,
        serializer_sync,
        view_sync,
    ):
        response = APIClient().post(
            "/api/auth/register/",
            {
                "username": "safe-user",
                "email": "safe@example.com",
                "password": "safe-user-password",
                "name": "Safe User",
                "student_id": "STU-1",
                "course": "Computer Science",
                "phone_number": "555-0100",
                "role": "admin",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["user"]["role"], "user")
        self.assertTrue(response.data["supabase_synced"])
        user = User.objects.get(username="safe-user")
        self.assertTrue(user.check_password("safe-user-password"))
        self.assertEqual(user.profile.name, "Safe User")
        self.assertEqual(user.profile.student_id, "STU-1")
        self.assertTrue(serializer_sync.called or view_sync.called)

    @patch("accounts.views.sync_user_to_supabase", side_effect=SupabaseRequestFailed("Supabase failure"))
    @patch(
        "accounts.serializers.sync_user_to_supabase",
        side_effect=SupabaseRequestFailed("Supabase failure"),
    )
    def test_registration_reports_unavailable_supabase_sync(
        self,
        _serializer_sync,
        _view_sync,
    ):
        response = APIClient().post(
            "/api/auth/register/",
            {
                "username": "failed-sync",
                "email": "failed@example.com",
                "password": "safe-user-password",
                "name": "Failed Sync",
                "student_id": "STU-2",
                "course": "BS Information Technology",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 201)
        self.assertFalse(response.data["supabase_synced"])
        self.assertIn("sync_warning", response.data)

    @patch("accounts.views.sync_user_to_supabase")
    @patch("accounts.serializers.sync_user_to_supabase")
    def test_registration_requires_student_id_and_course(self, _serializer_sync, _view_sync):
        base = {
            "username": "missing-fields",
            "email": "missing@example.com",
            "password": "safe-user-password",
            "name": "Missing Fields",
        }
        for payload in (
            base,
            {**base, "student_id": "  ", "course": "BS Data Science"},
            {**base, "student_id": "STU-3", "course": ""},
        ):
            response = APIClient().post("/api/auth/register/", payload, format="json")
            self.assertEqual(response.status_code, 400)
        self.assertFalse(User.objects.filter(username="missing-fields").exists())


class ProfileSyncEndpointTests(TestCase):
    @patch("accounts.views.sync_user_to_supabase")
    def test_authenticated_user_can_retry_profile_sync(self, sync_user):
        user = User.objects.create_user(username="sync-owner", password="test-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.post("/api/auth/profile/sync/")

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data["supabase_synced"])
        self.assertIsNone(response.data["sync_warning"])
        sync_user.assert_called_once_with(user, user.profile)

    @patch(
        "accounts.views.sync_user_to_supabase",
        side_effect=SupabaseRequestFailed("Supabase failure"),
    )
    def test_sync_endpoint_reports_supabase_failure(self, _sync_user):
        user = User.objects.create_user(username="sync-failure", password="test-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.post("/api/auth/profile/sync/")

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["supabase_synced"])
        self.assertEqual(response.data["sync_warning"], "Supabase failure")

    def test_sync_endpoint_requires_authentication(self):
        response = APIClient().post("/api/auth/profile/sync/")
        self.assertEqual(response.status_code, 401)


class ProfileUpdateTests(TestCase):
    @patch("accounts.views.sync_user_to_supabase")
    def test_authenticated_user_can_update_profile_and_sync_to_supabase(self, sync_user):
        user = User.objects.create_user(username="update-user", password="test-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.put(
            "/api/auth/profile/update/",
            {
                "name": "Updated Name",
                "username": "new-username-val",
                "email": "updated@campus.edu",
                "student_id": "STU-999",
                "course": "Information Technology",
                "phone_number": "555-9999",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["user"]["name"], "Updated Name")
        self.assertEqual(response.data["user"]["username"], "new-username-val")
        self.assertEqual(response.data["user"]["email"], "updated@campus.edu")
        self.assertEqual(response.data["user"]["student_id"], "STU-999")
        self.assertTrue(response.data["supabase_synced"])
        sync_user.assert_called_once()

    @patch(
        "accounts.views.sync_user_to_supabase",
        side_effect=SupabaseRequestFailed("Supabase timeout"),
    )
    def test_profile_update_handles_username_change_and_sync_failure(self, sync_user):
        user = User.objects.create_user(username="old-username", password="test-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.put(
            "/api/auth/profile/update/",
            {
                "name": "Clyde Olana",
                "username": "new-username",
                "email": "olanaclyde0@gmail.com",
                "student_id": "2028303202",
                "course": "Information Technology",
                "phone_number": "81645161",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["supabase_synced"])
        self.assertEqual(response.data["sync_warning"], "Supabase timeout")

        user.refresh_from_db()
        self.assertEqual(user.username, "new-username")
        self.assertEqual(user.email, "olanaclyde0@gmail.com")
        self.assertEqual(user.profile.name, "Clyde Olana")
        self.assertEqual(user.profile.student_id, "2028303202")


class UserEmailSyncTests(TestCase):
    @patch("accounts.utils.requests.post")
    def test_user_email_included_in_supabase_sync_payload(self, mock_post):
        mock_post.return_value = MagicMock(status_code=201, text="")
        user = User.objects.create_user(
            username="email-sync-user",
            email="syncme@campus.edu",
            password="test-password",
        )
        user.profile.name = "Email Sync"
        user.profile.save()

        sync_user_to_supabase(user, user.profile)

        self.assertTrue(mock_post.called)
        payload = mock_post.call_args.kwargs.get("json", {})
        self.assertEqual(payload.get("email"), "syncme@campus.edu")


class PasswordChangeTests(TestCase):
    def test_responder_cannot_set_a_password(self):
        user = User.objects.create_user(username="pwd-responder", password="old-password")
        user.profile.role = "clinic_staff"
        user.profile.save(update_fields=["role"])
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.post(
            "/api/auth/profile/change-password/",
            {
                "current_password": "old-password",
                "new_password": "new-secure-password",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        user.refresh_from_db()
        self.assertTrue(user.check_password("old-password"))

    def test_authenticated_user_can_change_password(self):
        user = User.objects.create_user(username="pwd-user", password="old-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.post(
            "/api/auth/profile/change-password/",
            {
                "current_password": "old-password",
                "new_password": "new-secure-password",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["message"], "Password updated successfully.")
        user.refresh_from_db()
        self.assertTrue(user.check_password("new-secure-password"))

    def test_password_change_requires_correct_current_password(self):
        user = User.objects.create_user(username="pwd-user2", password="old-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.post(
            "/api/auth/profile/change-password/",
            {
                "current_password": "wrong-password",
                "new_password": "new-secure-password",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("Current password is incorrect", response.data["error"])

    def test_password_change_enforces_minimum_length(self):
        user = User.objects.create_user(username="pwd-user3", password="old-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.post(
            "/api/auth/profile/change-password/",
            {
                "current_password": "old-password",
                "new_password": "short",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("at least 6 characters", response.data["error"])

    def test_password_change_requires_authentication(self):
        response = APIClient().post(
            "/api/auth/profile/change-password/",
            {
                "current_password": "old-password",
                "new_password": "new-secure-password",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 401)


class SupabaseAccessTokenTests(TestCase):
    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_JWT_SECRET="test-signing-secret-with-at-least-32-bytes",
    )
    def test_custom_token_contains_only_server_authorized_user_claims(self):
        user = User.objects.create_user(username="supabase-admin", password="test-password")
        user.profile.role = "admin"
        user.profile.save()

        token = create_supabase_access_token(user, user.profile)
        claims = jwt.decode(
            token,
            "test-signing-secret-with-at-least-32-bytes",
            algorithms=["HS256"],
            audience="authenticated",
            options={"verify_iss": False},
        )

        self.assertEqual(claims["sub"], str(user.pk))
        self.assertEqual(claims["role"], "authenticated")
        self.assertEqual(claims["app_role"], "admin")
        self.assertNotIn("password", claims)

    @override_settings(SUPABASE_URL="", SUPABASE_JWT_SECRET="")
    def test_token_generation_requires_server_supabase_configuration(self):
        user = User.objects.create_user(username="no-supabase-token", password="test-password")

        with self.assertRaises(SupabaseTokenNotConfigured):
            create_supabase_access_token(user, user.profile)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_JWT_SECRET="test-signing-secret-with-at-least-32-bytes",
    )
    def test_authenticated_user_can_request_a_fresh_supabase_token(self):
        user = User.objects.create_user(username="token-refresh", password="test-password")
        client = APIClient()
        client.force_authenticate(user=user)

        response = client.post("/api/auth/token/supabase/")

        self.assertEqual(response.status_code, 200)
        self.assertIn("supabase_access_token", response.data)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_JWT_SECRET="test-signing-secret-with-at-least-32-bytes",
    )
    @patch("accounts.views.sync_user_to_supabase")
    @patch("accounts.serializers.sync_user_to_supabase")
    def test_login_includes_supabase_access_token(self, _serializer_sync, _view_sync):
        User.objects.create_user(username="login-token", password="test-password")

        response = APIClient().post(
            "/api/auth/login/",
            {"username": "login-token", "password": "test-password"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertIsInstance(response.data["supabase_access_token"], str)


class TokenRefreshTests(TestCase):
    def test_refresh_for_existing_user_still_succeeds(self):
        user = User.objects.create_user(
            username="refresh-existing-user",
            password="test-password",
        )
        refresh = RefreshToken.for_user(user)

        response = APIClient().post(
            "/api/auth/token/refresh/",
            {"refresh": str(refresh)},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("access", response.data)

    def test_refresh_for_deleted_user_returns_unauthorized(self):
        user = User.objects.create_user(
            username="refresh-deleted-user",
            password="test-password",
        )
        refresh = RefreshToken.for_user(user)
        user.delete()

        response = APIClient().post(
            "/api/auth/token/refresh/",
            {"refresh": str(refresh)},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertIn("sign in again", response.data["detail"].lower())


class UserTableMappingTests(TestCase):
    def test_profile_uses_exact_user_table_and_column_names(self):
        self.assertEqual(UserProfile._meta.db_table, "user")
        self.assertEqual(UserProfile._meta.get_field("user").column, "user_id")
        self.assertEqual(UserProfile._meta.get_field("role").column, "user_type")

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="sb_secret_test-key",
    )
    @patch("accounts.utils.requests.post")
    def test_new_supabase_secret_key_is_not_sent_as_bearer_token(self, mock_post):
        mock_post.return_value = MagicMock(status_code=201, text="")
        user = User.objects.create_user(username="secret-key-user", password="local-password")

        sync_user_to_supabase(user, user.profile)

        headers = mock_post.call_args.kwargs.get("headers", {})
        self.assertEqual(headers.get("apikey"), "sb_secret_test-key")
        self.assertNotIn("Authorization", headers)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="legacy-service-role-jwt",
    )
    @patch("accounts.utils.requests.post")
    def test_legacy_service_role_key_is_sent_as_bearer_token(self, mock_post):
        mock_post.return_value = MagicMock(status_code=201, text="")
        user = User.objects.create_user(username="legacy-key-user", password="local-password")

        sync_user_to_supabase(user, user.profile)

        headers = mock_post.call_args.kwargs.get("headers", {})
        self.assertEqual(headers.get("apikey"), "legacy-service-role-jwt")
        self.assertEqual(headers.get("Authorization"), "Bearer legacy-service-role-jwt")


class SupabaseBackfillCommandTests(TestCase):
    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-server-key",
    )
    @patch("accounts.management.commands.sync_users_to_supabase.sync_user_to_supabase")
    def test_command_syncs_existing_profiles(self, sync_user):
        first_user = User.objects.create_user(username="backfill-one", password="test-password")
        second_user = User.objects.create_user(username="backfill-two", password="test-password")
        output = StringIO()

        call_command("sync_users_to_supabase", stdout=output)

        self.assertEqual(sync_user.call_count, 2)
        self.assertIn(f"Synchronized local user {first_user.pk}.", output.getvalue())
        self.assertIn(f"Synchronized local user {second_user.pk}.", output.getvalue())
        self.assertIn("2 synchronized, 0 failed", output.getvalue())

    @override_settings(SUPABASE_URL="", SUPABASE_SERVICE_ROLE_KEY="")
    def test_command_requires_supabase_credentials(self):
        with self.assertRaisesMessage(CommandError, "Set SUPABASE_URL"):
            call_command("sync_users_to_supabase", stdout=StringIO(), stderr=StringIO())


class PasswordResetOtpTests(TestCase):
    def setUp(self):
        cache.clear()
        self.admin_user = User.objects.create_user(
            username="admin-reset",
            email="admin@campus.edu",
            password="old-secure-password",
        )
        self.admin_user.profile.role = "admin"
        self.admin_user.profile.save()

    @patch("accounts.views.send_mail", return_value=1)
    def test_password_reset_request_generates_and_sends_otp(self, mock_send_mail):
        response = APIClient().post(
            "/api/auth/password-reset/",
            {"email": "admin@campus.edu"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        mock_send_mail.assert_called_once()
        cached = cache.get("password_reset_otp:admin@campus.edu")
        self.assertIsNotNone(cached)
        self.assertEqual(len(cached["otp"]), 6)

    @patch("accounts.views.send_mail", return_value=1)
    def test_password_reset_request_restricts_non_admin_in_admin_flow(self, mock_send_mail):
        User.objects.create_user(
            username="student-reset",
            email="student@campus.edu",
            password="old-password",
        )
        response = APIClient().post(
            "/api/auth/password-reset/",
            {"email": "student@campus.edu", "admin_flow": True},
            format="json",
        )
        self.assertEqual(response.status_code, 404)
        mock_send_mail.assert_not_called()

    @patch("accounts.views.send_mail", return_value=1)
    def test_password_reset_request_rejects_responder_accounts(self, mock_send_mail):
        responder = User.objects.create_user(
            username="responder-reset",
            email="responder@campus.edu",
            password="old-password",
            is_active=False,
        )
        responder.profile.role = "clinic_staff"
        responder.profile.save(update_fields=["role"])

        response = APIClient().post(
            "/api/auth/password-reset/",
            {"email": "responder@campus.edu"},
            format="json",
        )

        self.assertEqual(response.status_code, 404)
        mock_send_mail.assert_not_called()

    @patch("accounts.views.send_mail", return_value=1)
    def test_password_reset_request_and_verification_support_clinic_portal_flow(self, mock_send_mail):
        clinic_user = User.objects.create_user(
            username="clinic-reset",
            email="clinic@campus.edu",
            password="old-password",
        )
        clinic_user.profile.role = "clinic_portal"
        clinic_user.profile.save(update_fields=["role"])

        client = APIClient()
        request_response = client.post(
            "/api/auth/password-reset/",
            {"email": "clinic@campus.edu", "flow": "clinic_portal"},
            format="json",
        )

        self.assertEqual(request_response.status_code, 200)
        mock_send_mail.assert_called_once()
        cached = cache.get("password_reset_otp:clinic@campus.edu")
        self.assertEqual(cached["user_id"], clinic_user.pk)
        self.assertEqual(cached["flow"], "clinic_portal")

        verify_response = client.post(
            "/api/auth/verify-otp/",
            {
                "email": "clinic@campus.edu",
                "otp": cached["otp"],
                "flow": "clinic_portal",
            },
            format="json",
        )
        self.assertEqual(verify_response.status_code, 200)

        mismatched_flow_response = client.post(
            "/api/auth/verify-otp/",
            {"email": "clinic@campus.edu", "otp": cached["otp"], "flow": "admin"},
            format="json",
        )
        self.assertEqual(mismatched_flow_response.status_code, 400)

        reset_response = client.post(
            "/api/auth/confirm-password-reset/",
            {
                "email": "clinic@campus.edu",
                "otp": cached["otp"],
                "new_password": "new-clinic-password",
                "flow": "clinic_portal",
            },
            format="json",
        )
        self.assertEqual(reset_response.status_code, 200)
        clinic_user.refresh_from_db()
        self.assertTrue(clinic_user.check_password("new-clinic-password"))

    def test_verify_otp_success_and_failure(self):
        cache.set(
            "password_reset_otp:admin@campus.edu",
            {"user_id": self.admin_user.pk, "otp": "654321", "attempts": 0, "verified": False},
            timeout=600,
        )

        client = APIClient()

        res_fail = client.post(
            "/api/auth/verify-otp/",
            {"email": "admin@campus.edu", "otp": "000000"},
            format="json",
        )
        self.assertEqual(res_fail.status_code, 400)
        self.assertTrue(
            any(
                phrase in _error_message(res_fail).lower()
                for phrase in ("invalid", "expired", "otp")
            )
        )

        res_success = client.post(
            "/api/auth/verify-otp/",
            {"email": "admin@campus.edu", "otp": "654321"},
            format="json",
        )
        self.assertEqual(res_success.status_code, 200)

    def test_verify_otp_locks_out_after_max_attempts(self):
        cache.set(
            "password_reset_otp:admin@campus.edu",
            {"user_id": self.admin_user.pk, "otp": "654321", "attempts": 5, "verified": False},
            timeout=600,
        )

        response = APIClient().post(
            "/api/auth/verify-otp/",
            {"email": "admin@campus.edu", "otp": "654321"},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertTrue(
            any(
                phrase in _error_message(response).lower()
                for phrase in ("maximum", "attempts", "exceeded", "locked")
            )
        )

    def test_confirm_password_reset_updates_password_and_clears_cache(self):
        cache.set(
            "password_reset_otp:admin@campus.edu",
            {"user_id": self.admin_user.pk, "otp": "654321", "attempts": 0, "verified": True},
            timeout=600,
        )

        response = APIClient().post(
            "/api/auth/confirm-password-reset/",
            {
                "email": "admin@campus.edu",
                "otp": "654321",
                "new_password": "brand-new-secure-password",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.admin_user.refresh_from_db()
        self.assertTrue(self.admin_user.check_password("brand-new-secure-password"))
        self.assertIsNone(cache.get("password_reset_otp:admin@campus.edu"))

    def test_confirm_password_reset_rejects_short_passwords(self):
        cache.set(
            "password_reset_otp:admin@campus.edu",
            {"user_id": self.admin_user.pk, "otp": "654321", "attempts": 0, "verified": True},
            timeout=600,
        )

        response = APIClient().post(
            "/api/auth/confirm-password-reset/",
            {
                "email": "admin@campus.edu",
                "otp": "654321",
                "new_password": "short",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertTrue(
            any(
                phrase in _error_message(response).lower()
                for phrase in ("6 characters", "at least 6", "short", "password")
            )
        )


class EarthquakeMonitoringSyncTests(TestCase):
    def setUp(self):
        cache.clear()
        clear_earthquake_caches()

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
        ENABLE_EXPO_PUSH_ALERTS=False,
    )
    @patch(
        "requests.request",
        side_effect=_route_supabase_request(
            persisted_rows=[
                {
                    "external_event_id": "phivolcs:eq-existing-intensity",
                    "reported_intensity": "IV",
                    "cdo_intensity": "IV",
                    "locality_intensities": [
                        {"locality": "Cagayan de Oro City", "intensity": "IV"},
                    ],
                    "alert_detected_at": None,
                    "alert_expires_at": None,
                    "alert_active": False,
                    "alert_display_active": False,
                    "acknowledged": False,
                    "alert_acknowledged_at": None,
                    "acknowledged_at": None,
                }
            ],
        ),
    )
    def test_sync_preserves_verified_intensity_when_feed_has_no_new_report(
        self,
        mock_req,
    ):
        event = _make_normalized_event(
            ext_id="phivolcs:eq-existing-intensity",
            reported_intensity=None,
            cdo_intensity=None,
        )
        event["locality_intensities"] = []

        sync_earthquakes_to_supabase([event])

        sync_calls = []
        for request_call in mock_req.call_args_list:
            method = request_call.kwargs.get("method") or (
                request_call.args[0] if request_call.args else ""
            )
            url = request_call.kwargs.get("url") or (
                request_call.args[1] if len(request_call.args) > 1 else ""
            )
            if (
                str(method).upper() == "POST"
                and "earthquake_monitoring?on_conflict=external_event_id" in str(url)
            ):
                sync_calls.append(request_call)

        self.assertTrue(sync_calls)
        sync_call = sync_calls[-1]
        row = sync_call.kwargs["json"][0]
        self.assertEqual(row["reported_intensity"], "IV")
        self.assertEqual(row["cdo_intensity"], "IV")
        self.assertEqual(
            row["locality_intensities"],
            [{"locality": "Cagayan de Oro City", "intensity": "IV"}],
        )

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("requests.request", side_effect=_route_supabase_request())
    def test_sync_payload_columns_merge_duplicates_and_omits_ack_hardware_fields(self, mock_req):
        ev1 = _make_normalized_event(
            ext_id="phivolcs:eq-dup-1",
            magnitude=4.6,
            place="25 km SE of Cagayan de Oro, Philippines",
            distance_from_cdo_km=25.0,
            classification="earthquake_alert",
            minutes_ago=20,
            evaluated_minutes_ago=15,
        )
        ev1_updated = _make_normalized_event(
            ext_id="phivolcs:eq-dup-1",
            magnitude=4.9,
            place="25 km SE of Cagayan de Oro, Philippines",
            distance_from_cdo_km=25.0,
            classification="earthquake_alert",
            minutes_ago=20,
            evaluated_minutes_ago=2,
        )
        ev1_updated["cdo_intensity"] = "IV"
        ev1_updated["locality_intensities"] = [
            {"locality": "Cagayan de Oro City", "intensity": "IV"},
            {"locality": "Bukidnon", "intensity": "III"},
        ]

        sync_earthquakes_to_supabase([ev1, ev1_updated])

        sync_calls = [
            call
            for call in mock_req.call_args_list
            if "earthquake_monitoring?on_conflict=external_event_id"
            in str(call.kwargs.get("url") or (call.args[1] if len(call.args) > 1 else ""))
        ]
        self.assertTrue(sync_calls)
        last_call = sync_calls[-1]
        headers = last_call.kwargs.get("headers", {})
        payload = last_call.kwargs.get("json")

        self.assertEqual(headers.get("Prefer"), "resolution=merge-duplicates,return=minimal")
        self.assertIsInstance(payload, list)
        self.assertEqual(len(payload), 1)

        row = payload[0]
        self.assertEqual(row["external_event_id"], "phivolcs:eq-dup-1")
        self.assertEqual(row["magnitude"], 4.9)
        self.assertEqual(row["distance_from_cdo_km"], 25.0)
        self.assertEqual(row["classification"], "earthquake_alert")
        self.assertEqual(row["source"], "PHIVOLCS")
        self.assertEqual(row["cdo_intensity"], "IV")
        self.assertEqual(
            row["locality_intensities"],
            ev1_updated["locality_intensities"],
        )
        self.assertIn("event_occurred_at", row)
        self.assertIn("evaluated_at", row)

        forbidden_fields = {
            "buzzer_enabled",
            "led_enabled",
            "led_color",
            "alert_pattern",
            "acknowledged_by",
            "acknowledged_at",
        }
        self.assertTrue(forbidden_fields.isdisjoint(set(row.keys())))

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("requests.request")
    def test_fetch_earthquakes_from_supabase_maps_api_shape(self, mock_req):
        ev = _make_normalized_event(
            ext_id="phivolcs:eq-m18-db",
            magnitude=1.8,
            place="15 km SE of Cagayan de Oro, Misamis Oriental",
            distance_from_cdo_km=15.0,
            classification="monitoring",
            reported_intensity=None,
            minutes_ago=12,
            evaluated_minutes_ago=8,
        )
        mock_req.return_value = _mock_http_response(
            [
                {
                    "id": 99,
                    "external_event_id": ev["external_event_id"],
                    "magnitude": ev["magnitude"],
                    "place": ev["place"],
                    "depth_km": ev["depth_km"],
                    "distance_from_cdo_km": ev["distance_from_cdo_km"],
                    "reported_intensity": ev["reported_intensity"],
                    "classification": ev["classification"],
                    "source": ev["source"],
                    "event_occurred_at": ev["event_occurred_at"],
                    "evaluated_at": ev["evaluated_at"],
                }
            ]
        )

        rows = fetch_earthquakes_from_supabase(limit=25)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], "phivolcs:eq-m18-db")
        self.assertEqual(rows[0]["external_event_id"], "phivolcs:eq-m18-db")
        self.assertEqual(rows[0]["magnitude"], 1.8)
        self.assertEqual(rows[0]["classification"], "monitoring")
        self.assertEqual(rows[0]["event_occurred_at"], ev["event_occurred_at"])
        self.assertIsInstance(rows[0]["time"], int)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
        EARTHQUAKE_HISTORY_MAX_AGE_DAYS=30.0,
    )
    @patch("requests.request")
    def test_supabase_history_includes_regional_events_but_excludes_outside_radius(self, mock_req):
        now = datetime.now(timezone.utc)
        ev_29d = _make_normalized_event(
            ext_id="phivolcs:eq-29d",
            magnitude=3.2,
            place="22 km SE of Cagayan de Oro",
            distance_from_cdo_km=22.0,
            classification="advisory",
            minutes_ago=29 * 24 * 60,
        )
        ev_31d = _make_normalized_event(
            ext_id="phivolcs:eq-31d",
            magnitude=4.8,
            place="25 km SE of Cagayan de Oro",
            distance_from_cdo_km=25.0,
            classification="earthquake_alert",
            minutes_ago=31 * 24 * 60,
        )
        ev_far = _make_normalized_event(
            ext_id="phivolcs:eq-260km",
            magnitude=3.2,
            place="Distant Fault Zone",
            distance_from_cdo_km=260.0,
            classification="monitoring",
            minutes_ago=2 * 24 * 60,
        )
        ev_outside_region = _make_normalized_event(
            ext_id="phivolcs:eq-601km",
            magnitude=3.2,
            place="Outside Regional Zone",
            distance_from_cdo_km=601.0,
            classification="monitoring",
            minutes_ago=1 * 24 * 60,
        )

        mock_req.return_value = _mock_http_response(
            [
                {
                    "id": 1,
                    "external_event_id": ev_29d["external_event_id"],
                    "magnitude": ev_29d["magnitude"],
                    "place": ev_29d["place"],
                    "depth_km": ev_29d["depth_km"],
                    "distance_from_cdo_km": ev_29d["distance_from_cdo_km"],
                    "reported_intensity": ev_29d["reported_intensity"],
                    "classification": ev_29d["classification"],
                    "source": "PHIVOLCS",
                    "event_occurred_at": ev_29d["event_occurred_at"],
                    "evaluated_at": ev_29d["evaluated_at"],
                },
                {
                    "id": 2,
                    "external_event_id": ev_31d["external_event_id"],
                    "magnitude": ev_31d["magnitude"],
                    "place": ev_31d["place"],
                    "depth_km": ev_31d["depth_km"],
                    "distance_from_cdo_km": ev_31d["distance_from_cdo_km"],
                    "reported_intensity": ev_31d["reported_intensity"],
                    "classification": ev_31d["classification"],
                    "source": "PHIVOLCS",
                    "event_occurred_at": ev_31d["event_occurred_at"],
                    "evaluated_at": ev_31d["evaluated_at"],
                },
                {
                    "id": 3,
                    "external_event_id": ev_far["external_event_id"],
                    "magnitude": ev_far["magnitude"],
                    "place": ev_far["place"],
                    "depth_km": ev_far["depth_km"],
                    "distance_from_cdo_km": ev_far["distance_from_cdo_km"],
                    "reported_intensity": ev_far["reported_intensity"],
                    "classification": ev_far["classification"],
                    "source": "PHIVOLCS",
                    "event_occurred_at": ev_far["event_occurred_at"],
                    "evaluated_at": ev_far["evaluated_at"],
                },
                {
                    "id": 4,
                    "external_event_id": ev_outside_region["external_event_id"],
                    "magnitude": ev_outside_region["magnitude"],
                    "place": ev_outside_region["place"],
                    "depth_km": ev_outside_region["depth_km"],
                    "distance_from_cdo_km": ev_outside_region["distance_from_cdo_km"],
                    "reported_intensity": ev_outside_region["reported_intensity"],
                    "classification": ev_outside_region["classification"],
                    "source": "PHIVOLCS",
                    "event_occurred_at": ev_outside_region["event_occurred_at"],
                    "evaluated_at": ev_outside_region["evaluated_at"],
                },
            ]
        )

        rows = fetch_earthquakes_from_supabase()
        self.assertEqual(
            [r["external_event_id"] for r in rows],
            ["phivolcs:eq-260km", "phivolcs:eq-29d"],
        )

        params = mock_req.call_args.kwargs["params"]
        cutoff_str = params["event_occurred_at"].removeprefix("gte.")
        cutoff_dt = datetime.fromisoformat(cutoff_str)
        expected_30d = now - timedelta(days=30)
        self.assertLess(abs((cutoff_dt - expected_30d).total_seconds()), 10)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
        EARTHQUAKE_HISTORY_PAGE_SIZE=2,
        EARTHQUAKE_HISTORY_MAX_ROWS=10,
    )
    @patch("requests.request")
    def test_supabase_history_paginates_across_multiple_batches(self, mock_req):
        page_1_rows = [
            {
                "id": 1,
                "external_event_id": "phivolcs:p1-a",
                "magnitude": 2.5,
                "place": "Page 1 A",
                "depth_km": 10.0,
                "distance_from_cdo_km": 20.0,
                "classification": "monitoring",
                "source": "PHIVOLCS",
                "event_occurred_at": (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat(),
            },
            {
                "id": 2,
                "external_event_id": "phivolcs:p1-b",
                "magnitude": 2.7,
                "place": "Page 1 B",
                "depth_km": 12.0,
                "distance_from_cdo_km": 24.0,
                "classification": "monitoring",
                "source": "PHIVOLCS",
                "event_occurred_at": (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat(),
            },
        ]
        page_2_rows = [
            {
                "id": 3,
                "external_event_id": "phivolcs:p2-c",
                "magnitude": 3.1,
                "place": "Page 2 C",
                "depth_km": 14.0,
                "distance_from_cdo_km": 30.0,
                "classification": "advisory",
                "source": "PHIVOLCS",
                "event_occurred_at": (datetime.now(timezone.utc) - timedelta(hours=4)).isoformat(),
            }
        ]

        mock_req.side_effect = [
            _mock_http_response(page_1_rows),
            _mock_http_response(page_2_rows),
        ]

        rows = fetch_earthquakes_from_supabase()
        self.assertEqual(mock_req.call_count, 2)
        self.assertEqual(
            [r["external_event_id"] for r in rows],
            ["phivolcs:p1-a", "phivolcs:p1-b", "phivolcs:p2-c"],
        )

    def test_merge_and_deduplicate_removes_duplicates_and_keeps_newest(self):
        db_older = _make_normalized_event(
            ext_id="phivolcs:eq-merge-1",
            magnitude=4.4,
            evaluated_minutes_ago=25,
            cdo_intensity="IV",
            other_locality_intensity="III",
        )
        db_older["locality_intensities"] = [
            {"locality": "Cagayan de Oro City", "intensity": "IV"},
            {"locality": "Bukidnon", "intensity": "III"},
        ]
        live_newer = _make_normalized_event(
            ext_id="phivolcs:eq-merge-1",
            magnitude=4.7,
            evaluated_minutes_ago=1,
            classification="advisory",
            reported_intensity=None,
            cdo_intensity=None,
        )
        live_newer["locality_intensities"] = []
        m1_8_recorded = _make_normalized_event(
            ext_id="phivolcs:eq-m18",
            magnitude=1.8,
            classification="monitoring",
            evaluated_minutes_ago=6,
        )

        merged = _merge_and_deduplicate_events([db_older, m1_8_recorded], [live_newer])
        by_id = {item["external_event_id"]: item for item in merged}

        self.assertEqual(len(merged), 2)
        self.assertEqual(by_id["phivolcs:eq-merge-1"]["magnitude"], 4.7)
        self.assertEqual(
            by_id["phivolcs:eq-merge-1"]["reported_intensity"],
            "IV",
        )
        self.assertEqual(by_id["phivolcs:eq-merge-1"]["cdo_intensity"], "IV")
        self.assertEqual(
            by_id["phivolcs:eq-merge-1"]["classification"],
            "earthquake_alert",
        )
        self.assertEqual(
            by_id["phivolcs:eq-merge-1"]["locality_intensities"],
            db_older["locality_intensities"],
        )
        self.assertEqual(by_id["phivolcs:eq-m18"]["magnitude"], 1.8)

        fresh_non_cdo_report = _make_normalized_event(
            ext_id="phivolcs:eq-merge-1",
            evaluated_minutes_ago=0,
            reported_intensity="III",
            cdo_intensity=None,
            other_locality_intensity="III",
        )
        fresh_non_cdo_report["locality_intensities"] = [
            {"locality": "Iligan City", "intensity": "III"},
        ]
        refreshed = _merge_and_deduplicate_events(
            [db_older],
            [fresh_non_cdo_report],
        )[0]
        self.assertIsNone(refreshed["cdo_intensity"])
        self.assertEqual(
            refreshed["locality_intensities"],
            fresh_non_cdo_report["locality_intensities"],
        )

    @override_settings(
        EARTHQUAKE_MIN_FEED_MAGNITUDE=4.0,
        EARTHQUAKE_CACHE_TIMEOUT_SECONDS=10,
    )
    @patch("requests.request", side_effect=_route_supabase_request())
    @patch("accounts.views.cache")
    @patch("accounts.views._try_sync_earthquakes_throttled")
    @patch("accounts.views.get_evaluated_earthquakes")
    @patch("accounts.views._safe_fetch_persisted_earthquakes")
    def test_feed_cutoff_filters_m1_8_by_default_and_includes_when_min_magnitude_zero(
        self,
        mock_db_fetch,
        mock_eval_fetch,
        _mock_sync,
        mock_cache,
        _mock_req,
    ):
        mock_cache.get.return_value = None
        m1_8 = _make_normalized_event(
            ext_id="phivolcs:eq-m18",
            magnitude=1.8,
            distance_from_cdo_km=15.0,
            classification="monitoring",
            minutes_ago=8,
        )
        m4_6 = _make_normalized_event(
            ext_id="phivolcs:eq-m46",
            magnitude=4.6,
            distance_from_cdo_km=25.0,
            classification="earthquake_alert",
            minutes_ago=4,
        )
        mock_db_fetch.return_value = [m1_8]
        mock_eval_fetch.return_value = [m4_6]

        staff_user = User.objects.create_user(username="feed-staff", password="test-password")
        staff_user.profile.role = "clinic_staff"
        staff_user.profile.save()

        client = APIClient()
        client.force_authenticate(user=staff_user)

        resp_default = client.get("/api/auth/earthquakes/")
        self.assertEqual(resp_default.status_code, 200)
        self.assertEqual([e["id"] for e in resp_default.json()["events"]], ["phivolcs:eq-m46"])

        resp_all = client.get("/api/auth/earthquakes/?min_magnitude=0")
        self.assertEqual(resp_all.status_code, 200)
        self.assertCountEqual(
            [e["id"] for e in resp_all.json()["events"]],
            ["phivolcs:eq-m18", "phivolcs:eq-m46"],
        )
        self.assertEqual(mock_cache.set.call_args.kwargs["timeout"], 10)


class MagnitudeMonitoringCoverageTests(TestCase):
    EXPECTED_BANDS = [
        (0.0, 2.9, 25.0),
        (3.0, 3.9, 50.0),
        (4.0, 4.9, 100.0),
        (5.0, 5.9, 150.0),
        (6.0, 6.9, 250.0),
        (7.0, 7.9, 400.0),
        (8.0, 12.0, 600.0),
    ]

    def test_default_magnitude_bands_return_expected_monitoring_radii(self):
        for min_mag, max_mag, expected_radius in self.EXPECTED_BANDS:
            with self.subTest(magnitude_range=(min_mag, max_mag)):
                midpoint = round((min_mag + max_mag) / 2.0, 2)
                self.assertEqual(
                    get_magnitude_monitoring_radius_km(midpoint),
                    expected_radius,
                )

    def test_magnitude_12_uses_600km_radius(self):
        self.assertEqual(get_magnitude_monitoring_radius_km(12.0), 600.0)
        self.assertTrue(is_event_within_magnitude_coverage(12.0, 600.0))
        self.assertFalse(is_event_within_magnitude_coverage(12.0, 600.1))
        self.assertTrue(is_event_within_regional_radius(600.0))
        self.assertFalse(is_event_within_regional_radius(600.1))

    @override_settings(
        EARTHQUAKE_REGIONAL_RADIUS_KM=900.0,
        EARTHQUAKE_MAGNITUDE_MONITORING_RADII=[
            {"min_magnitude": 0.0, "max_magnitude": 12.0, "radius_km": 900.0},
        ],
    )
    def test_regional_radius_is_capped_at_600_km(self):
        self.assertTrue(is_event_within_regional_radius(600.0))
        self.assertFalse(is_event_within_regional_radius(600.1))

    def test_magnitude_band_lower_and_upper_boundaries_are_inclusive(self):
        for min_mag, max_mag, expected_radius in self.EXPECTED_BANDS:
            with self.subTest(magnitude=min_mag):
                self.assertEqual(
                    get_magnitude_monitoring_radius_km(min_mag),
                    expected_radius,
                )

            with self.subTest(magnitude=max_mag):
                self.assertEqual(
                    get_magnitude_monitoring_radius_km(max_mag),
                    expected_radius,
                )

    def test_magnitude_monitoring_radius_rejects_invalid_magnitudes(self):
        invalid_values = [
            None,
            "",
            "not-a-magnitude",
            float("nan"),
            float("inf"),
            float("-inf"),
            -0.1,
            12.1,
            True,
        ]

        for magnitude in invalid_values:
            with self.subTest(magnitude=magnitude):
                self.assertIsNone(get_magnitude_monitoring_radius_km(magnitude))

    def test_magnitude_monitoring_radius_accepts_numeric_strings(self):
        self.assertEqual(get_magnitude_monitoring_radius_km("4.5"), 100.0)
        self.assertEqual(get_magnitude_monitoring_radius_km("M6.4"), 250.0)

    def test_event_inside_each_magnitude_radius_is_included(self):
        for min_mag, max_mag, radius in self.EXPECTED_BANDS:
            magnitude = round((min_mag + max_mag) / 2.0, 2)

            with self.subTest(magnitude=magnitude, distance=radius - 0.1):
                self.assertTrue(
                    is_event_within_magnitude_coverage(
                        magnitude,
                        radius - 0.1,
                    )
                )

    def test_event_exactly_on_magnitude_radius_boundary_is_included(self):
        for min_mag, max_mag, radius in self.EXPECTED_BANDS:
            magnitude = round((min_mag + max_mag) / 2.0, 2)

            with self.subTest(magnitude=magnitude, distance=radius):
                self.assertTrue(
                    is_event_within_magnitude_coverage(magnitude, radius)
                )

    def test_event_outside_magnitude_radius_is_excluded(self):
        for min_mag, max_mag, radius in self.EXPECTED_BANDS:
            magnitude = round((min_mag + max_mag) / 2.0, 2)

            with self.subTest(magnitude=magnitude, distance=radius + 0.1):
                self.assertFalse(
                    is_event_within_magnitude_coverage(
                        magnitude,
                        radius + 0.1,
                    )
                )

    def test_coverage_check_rejects_missing_or_invalid_values(self):
        invalid_cases = [
            (None, 10.0),
            (4.5, None),
            ("invalid", 10.0),
            (4.5, "invalid"),
            (float("nan"), 10.0),
            (4.5, float("nan")),
            (float("inf"), 10.0),
            (4.5, float("inf")),
            (-1.0, 10.0),
            (4.5, -1.0),
            (13.0, 10.0),
        ]

        for magnitude, distance in invalid_cases:
            with self.subTest(magnitude=magnitude, distance=distance):
                self.assertFalse(
                    is_event_within_magnitude_coverage(magnitude, distance)
                )

    @override_settings(
        EARTHQUAKE_MAGNITUDE_MONITORING_RADII=[
            {"min_magnitude": 0.0, "max_magnitude": 2.9, "radius_km": 30.0},
            {"min_magnitude": 3.0, "max_magnitude": 3.9, "radius_km": 60.0},
            {"min_magnitude": 4.0, "max_magnitude": 4.9, "radius_km": 120.0},
        ]
    )
    def test_custom_monitoring_radius_settings_are_used(self):
        self.assertEqual(get_magnitude_monitoring_radius_km(2.0), 30.0)
        self.assertEqual(get_magnitude_monitoring_radius_km(3.5), 60.0)
        self.assertEqual(get_magnitude_monitoring_radius_km(4.5), 120.0)

        self.assertTrue(is_event_within_magnitude_coverage(4.5, 120.0))
        self.assertFalse(is_event_within_magnitude_coverage(4.5, 120.1))

    def test_feed_filter_rejects_events_with_missing_or_invalid_regional_data(self):
        events = [
            {
                "id": "missing-magnitude",
                "distance_from_cdo_km": 10.0,
            },
            {
                "id": "missing-distance",
                "magnitude": 4.5,
            },
            {
                "id": "invalid-magnitude",
                "magnitude": "unknown",
                "distance_from_cdo_km": 10.0,
            },
            {
                "id": "invalid-distance",
                "magnitude": 4.5,
                "distance_from_cdo_km": "unknown",
            },
            {
                "id": "negative-distance",
                "magnitude": 4.5,
                "distance_from_cdo_km": -5.0,
            },
        ]

        self.assertEqual(filter_events_for_feed(events, min_magnitude=0.0), [])

    def test_feed_filter_does_not_change_event_classification(self):
        event = {
            "id": "regional-monitoring-event",
            "magnitude": 2.1,
            "distance_from_cdo_km": 350.0,
            "reported_intensity": "VI",
            "classification": "monitoring",
        }
        outside_region = {
            "id": "outside-regional-zone",
            "magnitude": 3.2,
            "distance_from_cdo_km": 601.0,
            "classification": "monitoring",
        }

        filtered = filter_events_for_feed([event, outside_region], min_magnitude=0.0)

        self.assertEqual(len(filtered), 1)
        self.assertEqual(filtered[0]["id"], "regional-monitoring-event")
        self.assertEqual(filtered[0]["classification"], "monitoring")

    def test_feed_filter_includes_600km_boundary_and_excludes_events_beyond(self):
        events = [
            {
                "id": "regional-boundary",
                "magnitude": 3.2,
                "distance_from_cdo_km": 600.0,
            },
            {
                "id": "outside-regional-zone",
                "magnitude": 3.2,
                "distance_from_cdo_km": 600.1,
            },
        ]

        filtered = filter_events_for_feed(events, min_magnitude=0.0)

        self.assertEqual([event["id"] for event in filtered], ["regional-boundary"])


class EarthquakeNotificationDeliveryTests(TestCase):
    def setUp(self):
        cache.clear()
        clear_earthquake_caches()
        self.staff_user = User.objects.create_user(
            username="notif-clinic-staff",
            password="test-password",
            is_staff=True,
        )
        self.staff_user.profile.role = "clinic_staff"
        self.staff_user.profile.save()

    def test_builds_admin_alerts_and_clinic_alerts_and_advisories(self):
        alert_ev = _make_normalized_event(
            ext_id="phivolcs:eq-alert-1",
            magnitude=5.2,
            place="25 km SE of Cagayan de Oro City",
            distance_from_cdo_km=25.0,
            classification="earthquake_alert",
            source="PHIVOLCS",
        )
        advisory_ev = _make_normalized_event(
            ext_id="phivolcs:eq-adv-1",
            magnitude=3.4,
            place="25 km SE of Cagayan de Oro City",
            distance_from_cdo_km=25.0,
            classification="advisory",
            source="PHIVOLCS",
        )

        rows = build_earthquake_notification_rows([alert_ev, advisory_ev])
        alerts = [row for row in rows if row["notification_type"] == "earthquake_alert"]
        advisories = [row for row in rows if row["notification_type"] == "earthquake_advisory"]
        self.assertEqual(len(alerts), 2)
        self.assertEqual({row["audience"] for row in alerts}, {"admin", "clinic_staff"})
        self.assertEqual(len(advisories), 1)
        self.assertEqual(advisories[0]["audience"], "clinic_staff")
        self.assertEqual(advisories[0]["earthquake_event_id"], "phivolcs:eq-adv-1")

        by_audience = {row["audience"]: row for row in alerts}
        self.assertEqual(by_audience["admin"]["dedup_key"], "eq_alert:phivolcs:eq-alert-1:admin")
        self.assertEqual(
            by_audience["clinic_staff"]["dedup_key"],
            "eq_alert:phivolcs:eq-alert-1:clinic_staff",
        )
        self.assertEqual(by_audience["admin"]["earthquake_event_id"], "phivolcs:eq-alert-1")

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("requests.request", side_effect=_route_supabase_request())
    def test_duplicate_refresh_uses_ignore_duplicates_on_dedup_key(self, mock_req):
        alert_ev = _make_normalized_event(
            ext_id="phivolcs:eq-dup-alert",
            magnitude=4.9,
            classification="earthquake_alert",
        )

        first_count = create_earthquake_notifications_in_supabase([alert_ev])
        second_count = create_earthquake_notifications_in_supabase([alert_ev, alert_ev])

        self.assertEqual(first_count, 2)
        self.assertEqual(second_count, 2)

        notif_calls = [
            call
            for call in mock_req.call_args_list
            if "/rest/v1/notification?"
            in str(call.kwargs.get("url") or (call.args[1] if len(call.args) > 1 else ""))
        ]
        responder_notif_calls = [
            call
            for call in mock_req.call_args_list
            if "/rest/v1/responder_notification?"
            in str(call.kwargs.get("url") or (call.args[1] if len(call.args) > 1 else ""))
        ]
        self.assertEqual(len(notif_calls), 2)
        self.assertEqual(len(responder_notif_calls), 2)

        for call in notif_calls:
            url = call.kwargs.get("url") or (call.args[1] if len(call.args) > 1 else "")
            headers = call.kwargs.get("headers", {})
            payload = call.kwargs.get("json")
            self.assertIn("on_conflict=dedup_key", url)
            self.assertEqual(
                headers.get("Prefer"),
                "resolution=ignore-duplicates,return=minimal",
            )
            self.assertEqual(len(payload), 1)
            self.assertEqual(payload[0]["audience"], "admin")

        for call in responder_notif_calls:
            payload = call.kwargs.get("json")
            self.assertEqual(len(payload), 1)
            self.assertEqual(payload[0]["recipient_type"], "clinic")
            self.assertIsNone(payload[0]["responders_id"])
            self.assertNotIn("notification_id", payload[0])

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("requests.request", side_effect=_route_supabase_request())
    def test_simulate_earthquake_endpoint_creates_notifications_for_both_audiences(self, mock_req):
        client = APIClient()
        client.force_authenticate(user=self.staff_user)

        response = client.post(
            "/api/auth/earthquakes/simulate/",
            {
                "magnitude": 6.1,
                "place": "Simulated Drill Zone, CDO",
                "classification": "earthquake_alert",
                "depth_km": 14.0,
                "distance_from_cdo_km": 22.0,
                "reported_intensity": "VI",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["event"]["source"], "Simulation Test")

        admin_notification_calls = [
            call
            for call in mock_req.call_args_list
            if "/rest/v1/notification?"
            in (call.kwargs.get("url") or (call.args[1] if len(call.args) > 1 else ""))
        ]
        clinic_notification_calls = [
            call
            for call in mock_req.call_args_list
            if "/rest/v1/responder_notification?"
            in (call.kwargs.get("url") or (call.args[1] if len(call.args) > 1 else ""))
        ]
        self.assertTrue(admin_notification_calls)
        self.assertTrue(clinic_notification_calls)
        admin_payload = admin_notification_calls[-1].kwargs["json"]
        clinic_payload = clinic_notification_calls[-1].kwargs["json"]
        self.assertEqual({row["audience"] for row in admin_payload}, {"admin"})
        self.assertEqual({row["audience"] for row in clinic_payload}, {"clinic_staff"})
        for row in admin_payload + clinic_payload:
            self.assertEqual(row["notification_type"], "earthquake_alert")
            self.assertEqual(row["magnitude"], 6.1)
        self.assertTrue(all(row["recipient_type"] == "clinic" for row in clinic_payload))
        self.assertTrue(all("notification_id" not in row for row in clinic_payload))

        sim_event = response.data["event"]
        hardware_events = filter_events_for_hardware_alarm_sync([sim_event])
        self.assertEqual(hardware_events, [])


class PhivolcsOnlyClassificationTests(TestCase):
    def test_bulletin_parser_extracts_locality_levels_and_highest_intensity(self):
        bulletin = """
        <!-- 7 Intensity-Data -->
        Intensity IV - Cagayan de Oro City, MISAMIS ORIENTAL;
        Iligan City, LANAO DEL NORTE
        Intensity III - Bukidnon
        <!-- End Intensities-Data -->
        """

        intensities = _parse_phivolcs_bulletin_intensities(bulletin)

        self.assertEqual(
            intensities,
            [
                {"locality": "Cagayan de Oro City, MISAMIS ORIENTAL", "intensity": "IV"},
                {"locality": "Iligan City, LANAO DEL NORTE", "intensity": "IV"},
                {"locality": "Bukidnon", "intensity": "III"},
            ],
        )

    def test_bulletin_parser_keeps_empty_or_missing_sections_unknown(self):
        self.assertEqual(
            _parse_phivolcs_bulletin_intensities(
                "<!-- 7 Intensity-Data --><!-- End Intensities-Data -->"
            ),
            [],
        )
        self.assertEqual(
            _parse_phivolcs_bulletin_intensities(
                "<!-- 7 Intensity-Data -->No intensity reports"
            ),
            [],
        )

    def test_multiple_cdo_localities_use_the_highest_reported_level(self):
        intensity = extract_verified_cdo_intensity(
            {
                "locality_intensities": [
                    {"locality": "Cagayan de Oro City", "intensity": "III"},
                    {"locality": "Carmen, Cagayan de Oro", "intensity": "IV"},
                ]
            }
        )

        self.assertEqual(intensity, "IV")

    def test_bulletin_url_resolution_normalizes_relative_paths_and_blocks_external_urls(self):
        feed_url = "https://earthquake.phivolcs.dost.gov.ph/"

        self.assertEqual(
            _resolve_phivolcs_bulletin_url(
                feed_url,
                r"2026_Earthquake_Information\November\event.html",
            ),
            "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/November/event.html",
        )
        self.assertIsNone(
            _resolve_phivolcs_bulletin_url(
                feed_url,
                "https://attacker.example/event.html",
            )
        )
        self.assertIsNone(
            _resolve_phivolcs_bulletin_url(
                "http://earthquake.phivolcs.dost.gov.ph/",
                "event.html",
            )
        )

    @override_settings(
        PHIVOLCS_EARTHQUAKE_FEED_URL="https://earthquake.phivolcs.dost.gov.ph/"
    )
    @patch("accounts.earthquake_service._fetch_phivolcs_response")
    def test_html_feed_fetches_marked_bulletin_and_derives_locality_fields(
        self,
        mock_fetch,
    ):
        now = datetime.now(timezone.utc)
        feed_response = MagicMock()
        feed_response.json.side_effect = ValueError("HTML feed")
        feed_response.text = f"""
        <table>
          <tr>
            <td><a href="2026_Earthquake_Information\\November\\event.html">
              {now.isoformat()}
            </a></td>
            <td>8.4812</td><td>124.6696</td><td>12</td>
            <td><font color="blue">4.8</font></td>
            <td>Near Cagayan de Oro City</td>
          </tr>
        </table>
        """
        bulletin_response = MagicMock()
        bulletin_response.status_code = 200
        bulletin_response.text = """
        <!-- 7 Intensity-Data -->
        Intensity IV - Cagayan de Oro City, MISAMIS ORIENTAL;
        Iligan City, LANAO DEL NORTE
        Intensity III - Bukidnon
        <!-- End Intensities-Data -->
        """
        mock_fetch.side_effect = [feed_response, bulletin_response]

        events = fetch_phivolcs_raw_events()

        self.assertEqual(mock_fetch.call_count, 2)
        self.assertEqual(
            mock_fetch.call_args_list[1].args[0],
            "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/November/event.html",
        )
        self.assertEqual(events[0]["reported_intensity"], "IV")
        self.assertEqual(events[0]["cdo_intensity"], "IV")
        self.assertEqual(events[0]["other_locality_intensity"], "IV")
        self.assertEqual(len(events[0]["locality_intensities"]), 3)

        normalized = validate_and_normalize_event(events[0], now_utc=now)
        self.assertIsNotNone(normalized)
        self.assertEqual(normalized["reported_intensity"], "IV")
        self.assertEqual(normalized["cdo_intensity"], "IV")

    @override_settings(
        PHIVOLCS_EARTHQUAKE_FEED_URL="https://earthquake.phivolcs.dost.gov.ph/"
    )
    @patch("accounts.earthquake_service._fetch_phivolcs_response")
    def test_bulletin_fetch_failure_does_not_discard_feed_event(self, mock_fetch):
        now = datetime.now(timezone.utc)
        feed_response = MagicMock()
        feed_response.json.side_effect = ValueError("HTML feed")
        feed_response.text = f"""
        <table><tr>
          <td><a href="event.html">{now.isoformat()}</a></td>
          <td>8.4812</td><td>124.6696</td><td>12</td>
          <td><font color="blue">4.8</font></td><td>Near CDO</td>
        </tr></table>
        """
        mock_fetch.side_effect = [
            feed_response,
            requests.exceptions.Timeout("bulletin timed out"),
        ]

        events = fetch_phivolcs_raw_events()

        self.assertEqual(len(events), 1)
        self.assertNotIn("reported_intensity", events[0])
        self.assertEqual(
            events[0]["url"],
            "https://earthquake.phivolcs.dost.gov.ph/event.html",
        )

    def test_outside_magnitude_monitoring_coverage_returns_monitoring(self):
        self.assertEqual(
            classify_event(6.5, 900.0, cdo_intensity="VI"),
            "monitoring",
        )

    def test_generic_reported_intensity_does_not_imply_cdo_shaking(self):
        self.assertEqual(
            classify_event(3.2, 220.0, reported_intensity="VI", cdo_intensity=None),
            "monitoring",
        )

    def test_explicit_cdo_locality_intensity_is_used_for_classification(self):
        # Within 15-40 km threshold band (min_mag=4.5, min_intensity="IV")
        self.assertEqual(
            classify_event(4.8, 25.0, cdo_intensity="IV"),
            "earthquake_alert",
        )
        # Within M5.0-5.9 coverage (150 km) and outside threshold bands, with CDO intensity
        self.assertEqual(
            classify_event(5.2, 120.0, cdo_intensity="VI"),
            "advisory",
        )

    def test_validate_and_normalize_event_accepts_phivolcs_fields_only(self):
        now_utc = datetime.now(timezone.utc)
        normalized = validate_and_normalize_event(
            {
                "id": "2026-1119-01",
                "date_time": (now_utc - timedelta(minutes=5)).isoformat(),
                "latitude": 8.4812,
                "longitude": 124.6696,
                "depth": 12.0,
                "magnitude": 4.8,
                "location": "25 km SE of Cagayan de Oro City, Misamis Oriental",
            },
            now_utc=now_utc,
        )
        self.assertIsNotNone(normalized)
        self.assertEqual(normalized["external_event_id"], "phivolcs:2026-1119-01")
        self.assertEqual(normalized["source"], "PHIVOLCS")
        self.assertIn(
            normalized["classification"],
            {"monitoring", "advisory", "earthquake_alert"},
        )

    def test_live_regional_event_outside_alert_band_is_retained_as_monitoring(self):
        now_utc = datetime.now(timezone.utc)
        normalized = validate_and_normalize_event(
            {
                "id": "regional-m21",
                "date_time": (now_utc - timedelta(minutes=5)).isoformat(),
                "latitude": 11.04,
                "longitude": 122.32,
                "depth": 12.0,
                "magnitude": 2.1,
                "location": "Regional Seismic Event",
            },
            now_utc=now_utc,
        )

        self.assertIsNotNone(normalized)
        self.assertGreater(
            normalized["distance_from_cdo_km"],
            get_magnitude_monitoring_radius_km(2.1),
        )
        self.assertEqual(normalized["classification"], "monitoring")


class EarthquakeAlertExpirationAndAckTests(TestCase):
    def setUp(self):
        cache.clear()
        clear_earthquake_caches()
        self.client = APIClient()
        self.staff_user = User.objects.create_user(
            username="clinic_staff_test",
            password="StrongTestPassword123!",
            is_staff=True,
        )
        self.staff_user.profile.role = "clinic_staff"
        self.staff_user.profile.save()
        self.client.force_authenticate(user=self.staff_user)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("requests.request", side_effect=_route_supabase_request())
    def test_simulate_earthquake_sets_expiration_window_and_active_flag(self, _mock_req):
        payload = {
            "magnitude": 6.2,
            "place": "Test Seismic Zone, Philippines",
            "depth_km": 15,
            "distance_from_cdo_km": 20,
            "reported_intensity": "VI",
            "classification": "earthquake_alert",
        }

        response = self.client.post(
            "/api/auth/earthquakes/simulate/",
            payload,
            format="json",
        )

        self.assertIn(response.status_code, (status.HTTP_200_OK, status.HTTP_201_CREATED))
        data = response.json()
        event = data.get("event", data)
        self.assertFalse(bool(event.get("acknowledged")))
        self.assertEqual(event.get("classification"), "earthquake_alert")
        self.assertTrue(bool(event.get("alert_display_active")))

    @override_settings(EARTHQUAKE_ALERT_ACTIVE_SECONDS=60)
    def test_visual_alert_persists_after_hardware_alarm_expiry_until_acknowledged(self):
        now = datetime.now(timezone.utc)
        event = {
            "classification": "earthquake_alert",
            "alert_detected_at": (now - timedelta(minutes=2)).isoformat(),
            "alert_expires_at": (now - timedelta(minutes=1)).isoformat(),
            "alert_display_active": False,
            "acknowledged": False,
        }

        active_event = apply_alert_lifecycle_state(
            event,
            existing_row={"alert_display_active": False},
            now_utc=now,
        )

        self.assertFalse(active_event["alert_active"])
        self.assertTrue(active_event["alert_display_active"])
        self.assertFalse(
            build_hardware_alarm_state(active_event, now_utc=now)["buzzer_enabled"]
        )

        acknowledged_event = apply_alert_lifecycle_state(
            {**event, "acknowledged": True},
            now_utc=now,
        )
        self.assertFalse(acknowledged_event["alert_display_active"])

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("requests.request")
    def test_feed_preserves_expired_and_acknowledged_events_in_history(self, mock_req):
        now = datetime.now(timezone.utc)
        expired_alert = {
            "external_event_id": "eq-expired-1",
            "magnitude": 5.8,
            "place": "Surigao del Sur, Philippines",
            "depth_km": 12,
            "distance_from_cdo_km": 145.0,
            "classification": "earthquake_alert",
            "source": "PHIVOLCS",
            "event_occurred_at": (now - timedelta(minutes=10)).isoformat(),
            "alert_detected_at": (now - timedelta(minutes=10)).isoformat(),
            "alert_expires_at": (now - timedelta(minutes=5)).isoformat(),
            "alert_active": False,
            "acknowledged": False,
        }
        acknowledged_alert = {
            "external_event_id": "eq-acked-2",
            "magnitude": 6.0,
            "place": "Davao Oriental, Philippines",
            "depth_km": 18,
            "distance_from_cdo_km": 210.0,
            "classification": "earthquake_alert",
            "source": "PHIVOLCS",
            "event_occurred_at": (now - timedelta(minutes=2)).isoformat(),
            "alert_detected_at": (now - timedelta(seconds=30)).isoformat(),
            "alert_expires_at": (now + timedelta(minutes=2)).isoformat(),
            "alert_active": False,
            "acknowledged": True,
        }
        monitoring_event = {
            "external_event_id": "eq-mon-3",
            "magnitude": 3.4,
            "place": "Misamis Oriental, Philippines",
            "depth_km": 8,
            "distance_from_cdo_km": 35.0,
            "classification": "monitoring",
            "source": "PHIVOLCS",
            "event_occurred_at": (now - timedelta(minutes=1)).isoformat(),
            "alert_detected_at": None,
            "alert_expires_at": None,
            "alert_active": False,
            "acknowledged": False,
        }

        mock_req.side_effect = _route_supabase_request(
            [expired_alert, acknowledged_alert, monitoring_event]
        )

        response = self.client.get("/api/auth/earthquakes/")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        events = response.json().get("events", [])
        event_ids = [ev.get("external_event_id") for ev in events]

        self.assertIn("eq-acked-2", event_ids)
        self.assertIn("eq-mon-3", event_ids)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.get_evaluated_earthquakes")
    @patch("requests.request")
    def test_alerts_only_feed_is_one_alert_query_without_phivolcs(self, mock_req, mock_phivolcs):
        now = datetime.now(timezone.utc)
        alert = {
            "external_event_id": "eq-alert-only-1",
            "magnitude": 6.0,
            "place": "Simulated Seismic Zone, Cagayan de Oro",
            "depth_km": 10,
            "distance_from_cdo_km": 20.0,
            "classification": "earthquake_alert",
            "source": "Simulation Test",
            "event_occurred_at": (now - timedelta(seconds=5)).isoformat(),
            "alert_detected_at": (now - timedelta(seconds=5)).isoformat(),
            "alert_expires_at": (now + timedelta(minutes=1)).isoformat(),
            "alert_active": True,
            "acknowledged": False,
        }
        mock_req.side_effect = _route_supabase_request([alert])

        response = self.client.get("/api/auth/earthquakes/?alerts_only=1")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        body = response.json()
        self.assertTrue(body["alerts_only"])
        self.assertEqual([ev["external_event_id"] for ev in body["events"]], ["eq-alert-only-1"])
        mock_phivolcs.assert_not_called()
        quake_reads = [
            c for c in mock_req.call_args_list
            if "/rest/v1/earthquake_monitoring" in str(c.args[1] if len(c.args) > 1 else c.kwargs.get("url"))
        ]
        self.assertEqual(len(quake_reads), 1)
        self.assertEqual(
            (quake_reads[0].kwargs.get("params") or {}).get("classification"),
            "eq.earthquake_alert",
        )

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.patch")
    @patch("requests.request", side_effect=_route_supabase_request())
    def test_acknowledge_earthquake_alert_uses_exact_external_event_id(self, _mock_req, mock_patch):
        event_id = "phivolcs:2026-1119-01"
        mock_patch.return_value = _mock_http_response(
            [
                {
                    "external_event_id": event_id,
                    "classification": "earthquake_alert",
                    "acknowledged": True,
                    "alert_active": False,
                }
            ],
            status_code=200,
        )

        response = self.client.post(f"/api/auth/earthquakes/{event_id}/acknowledge/")

        self.assertIn(response.status_code, (status.HTTP_200_OK, status.HTTP_204_NO_CONTENT))
        mock_patch.assert_called_once()
        self.assertEqual(
            mock_patch.call_args.kwargs.get("params"),
            {"external_event_id": f"eq.{event_id}"},
        )

    def test_acknowledge_earthquake_alert_requires_authentication(self):
        unauth_client = APIClient()
        response = unauth_client.post("/api/auth/earthquakes/phivolcs:2026-1119-01/acknowledge/")
        self.assertIn(
            response.status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )


def reply_by_table(replies):
    """Mock requests.get for views that query several Supabase tables at the same time."""
    return lambda url, **kwargs: replies[url.rsplit("/", 1)[-1]]


@override_settings(
    SUPABASE_URL="https://project.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
)
@patch("accounts.views.requests.patch")
class ClinicStaffEditTests(TestCase):
    URL = "/api/auth/clinic-staff/7/"

    def setUp(self):
        self.admin = User.objects.create_user(username="staff_editor", password="pw12345678")
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    def test_admin_updates_name_and_contact_number(self, mock_patch):
        mock_patch.return_value.json.return_value = [{"responders_id": 7, "name": "Maria"}]

        response = self.client.patch(
            self.URL,
            {"name": " Maria ", "contact_number": "09171234567", "availability_status": "offline"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(mock_patch.call_args.kwargs["params"]["responders_id"], "eq.7")
        # Only these two fields can be changed here.
        self.assertEqual(
            mock_patch.call_args.kwargs["json"],
            {"name": "Maria", "contact_number": "09171234567"},
        )

    def test_invalid_values_are_rejected(self, mock_patch):
        for payload in ({}, {"name": " "}, {"name": "x" * 51}, {"contact_number": "call me"}):
            response = self.client.patch(self.URL, payload, format="json")
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, payload)
        mock_patch.assert_not_called()

    def test_missing_staff_member_returns_404(self, mock_patch):
        mock_patch.return_value.json.return_value = []
        response = self.client.patch(self.URL, {"name": "Maria"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_clinic_account_cannot_edit_staff(self, mock_patch):
        clinic = User.objects.create_user(username="clinic_editor", password="pw12345678")
        clinic.profile.role = "clinic_portal"
        clinic.profile.save(update_fields=["role"])
        self.client.force_authenticate(user=clinic)
        response = self.client.patch(self.URL, {"name": "Maria"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        mock_patch.assert_not_called()


class IncidentAssignmentAndDispatchTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.staff_user = User.objects.create_user(
            username="clinic_dispatcher",
            password="StrongTestPassword123!",
            is_staff=True,
        )
        self.staff_user.profile.role = "clinic_staff"
        self.staff_user.profile.save()
        self.client.force_authenticate(user=self.staff_user)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.post")
    def test_flagged_incident_unassignment_uses_transactional_rpc(self, mock_post):
        rpc_response = MagicMock(
            ok=True,
            text='{"incident_id": 126, "status": "PENDING", "has_responder_assignment": false, "repaired": true}',
        )
        rpc_response.json.return_value = {
            "incident_id": 126,
            "status": "PENDING",
            "has_responder_assignment": False,
            "repaired": True,
        }
        mock_post.return_value = rpc_response

        response = self.client.post("/api/auth/incidents/126/unassign/", format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["status"], "PENDING")
        self.assertFalse(response.data["has_responder_assignment"])
        self.assertTrue(response.data["repaired"])
        self.assertTrue(mock_post.call_args.args[0].endswith("/rpc/unassign_incident_responder_tx"))
        self.assertEqual(mock_post.call_args.kwargs["json"], {"p_incident_id": 126})

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.post")
    def test_flagged_incident_unassignment_surfaces_missing_supabase_rpc(self, mock_post):
        mock_post.return_value = MagicMock(
            ok=False,
            status_code=404,
            text='{"code":"PGRST202","message":"Could not find the function"}',
        )

        response = self.client.post("/api/auth/incidents/126/unassign/", format="json")

        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertIn("0010_separate_notification_tables.sql", response.data["detail"])

    def test_non_clinic_user_cannot_unassign_flagged_incidents(self):
        user = User.objects.create_user(username="regular_incident_unassigner")
        user.profile.role = "user"
        user.profile.save()
        self.client.force_authenticate(user=user)

        response = self.client.post("/api/auth/incidents/126/unassign/", format="json")

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.get")
    def test_dispatch_data_flags_inconsistent_assignments(self, mock_get):
        def response_for(rows):
            response = MagicMock(ok=True, text="[]")
            response.json.return_value = rows
            return response

        responses = [
            [
                {"incident_id": 126, "status": "ACCEPTED"},
                {"incident_id": 127, "status": "PENDING"},
                {"incident_id": 128, "status": "PENDING"},
            ],
            [],
            [],
            [{"responders_id": 7, "name": "Responder 7", "availability_status": "busy"}],
            [],
            [
                {
                    "responder_notification_id": 501,
                    "incident_id": 127,
                    "responders_id": 7,
                    "recipient_type": "responder",
                    "status": "ASSIGNED",
                },
                {
                    "responder_notification_id": 502,
                    "incident_id": 128,
                    "responders_id": 7,
                    "recipient_type": "responder",
                    "status": "SUPERSEDED",
                },
                {
                    "responder_notification_id": 503,
                    "incident_id": 126,
                    "responders_id": None,
                    "recipient_type": "clinic",
                    "status": "PENDING",
                },
            ],
            [],
        ]
        tables = [
            "incident",
            "incident_types",
            "location",
            "responder",
            "user",
            "responder_notification",
            "logs",
        ]
        mock_get.side_effect = reply_by_table(
            {table: response_for(rows) for table, rows in zip(tables, responses)}
        )

        response = self.client.get("/api/auth/dispatch/data/")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        incidents = {row["incident_id"]: row for row in response.data["incidents"]}
        self.assertTrue(incidents[126]["assignment_mismatch"])
        self.assertFalse(incidents[126]["has_responder_assignment"])
        self.assertTrue(incidents[127]["assignment_mismatch"])
        self.assertTrue(incidents[127]["has_responder_assignment"])
        self.assertFalse(incidents[128]["assignment_mismatch"])
        self.assertFalse(incidents[128]["has_responder_assignment"])
        self.assertNotIn("notifications", response.data)
        responder_request = next(
            call
            for call in mock_get.call_args_list
            if call.kwargs.get("params", {}).get("select", "").startswith("responders_id,name")
        )
        self.assertNotIn("department", responder_request.kwargs["params"]["select"])

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.get")
    def test_dispatch_data_includes_reporter_phone_number(self, mock_get):
        def response_for(rows):
            response = MagicMock(ok=True, text="[]")
            response.json.return_value = rows
            return response

        rows_by_table = {
            "incident": [
                # The number added to the account after the report was sent.
                {"incident_id": 1, "user_id": 5, "status": "PENDING"},
                # Account deleted: the copy saved on the report is used.
                {
                    "incident_id": 2,
                    "user_id": None,
                    "reporter_phone_number": "09181112222",
                    "status": "PENDING",
                },
                # Kiosk report: no personal number.
                {"incident_id": 3, "user_id": 6, "status": "PENDING"},
            ],
            "incident_types": [],
            "location": [],
            "responder": [],
            "user": [
                {"user_id": 5, "username": "ana", "name": "Ana", "phone_number": "09171234567"},
                {"user_id": 6, "username": "kiosk", "name": "Kiosk", "phone_number": ""},
            ],
            "responder_notification": [],
            "logs": [],
        }
        mock_get.side_effect = reply_by_table(
            {table: response_for(rows) for table, rows in rows_by_table.items()}
        )

        response = self.client.get("/api/auth/dispatch/data/")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        phones = {
            row["incident_id"]: row["reporter_phone_number"]
            for row in response.data["incidents"]
        }
        self.assertEqual(phones, {1: "09171234567", 2: "09181112222", 3: None})

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.patch")
    @patch("accounts.views.requests.post")
    @patch("accounts.views.requests.get")
    def test_successful_assignment_marks_incident_accepted(self, mock_get, mock_post, mock_patch):
        inc_lookup = MagicMock(ok=True, text='[{"incident_id": 126, "status": "pending"}]')
        inc_lookup.json.return_value = [{"incident_id": 126, "status": "pending"}]

        resp_lookup = MagicMock(
            ok=True,
            text='[{"responders_id": 7, "name": "Responder 7", "availability_status": "available"}]',
        )
        resp_lookup.json.return_value = [
            {"responders_id": 7, "name": "Responder 7", "availability_status": "available"}
        ]
        mock_get.side_effect = reply_by_table({"incident": inc_lookup, "responder": resp_lookup})

        rpc_resp = MagicMock(
            ok=True,
            text='{"notification_id": 901, "incident_id": 126, "responders_id": 7, "status": "ACCEPTED"}',
        )
        rpc_resp.json.return_value = {
            "notification_id": 901,
            "incident_id": 126,
            "responders_id": 7,
            "status": "ACCEPTED",
        }
        mock_post.return_value = rpc_resp
        mock_patch.return_value = MagicMock(ok=True, text="")

        response = self.client.post(
            "/api/auth/incidents/126/assign/",
            {"responders_id": 7, "message": "Assigned to Incident #126"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["status"], "ACCEPTED")
        self.assertEqual(response.data["responders_id"], 7)
        self.assertEqual(
            mock_post.call_args.kwargs["json"]["p_incident_status"],
            "ACCEPTED",
        )
        self.assertEqual(
            mock_patch.call_args.kwargs["json"],
            {"availability_status": "busy"},
        )

        # The current database function marks the responder busy itself: no extra request.
        mock_patch.reset_mock()
        rpc_resp.json.return_value = {
            **rpc_resp.json.return_value,
            "availability_status": "busy",
        }
        response = self.client.post(
            "/api/auth/incidents/126/assign/",
            {"responders_id": 7},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        mock_patch.assert_not_called()

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.post")
    @patch("accounts.views.requests.get")
    def test_assignment_rejects_responder_who_is_not_available(self, mock_get, mock_post):
        inc_lookup = MagicMock(ok=True, text='[{"incident_id": 126, "status": "pending"}]')
        inc_lookup.json.return_value = [{"incident_id": 126, "status": "pending"}]
        resp_lookup = MagicMock(
            ok=True,
            text='[{"responders_id": 7, "name": "Responder 7", "availability_status": "busy"}]',
        )
        resp_lookup.json.return_value = [
            {"responders_id": 7, "name": "Responder 7", "availability_status": "busy"}
        ]
        mock_get.side_effect = reply_by_table({"incident": inc_lookup, "responder": resp_lookup})

        response = self.client.post(
            "/api/auth/incidents/126/assign/",
            {"responders_id": 7},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        mock_post.assert_not_called()

    def test_assignment_endpoint_does_not_allow_manual_resolution(self):
        response = self.client.post(
            "/api/auth/incidents/126/assign/",
            {"responders_id": 7, "status": "resolved"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.post")
    def test_resolving_incident_releases_its_assigned_responder(self, mock_post):
        rpc_resp = MagicMock(
            ok=True,
            text='{"incident_id": 126, "responders_id": 7, "status": "resolved", "availability_status": "available"}',
        )
        rpc_resp.json.return_value = {
            "incident_id": 126,
            "responders_id": 7,
            "status": "resolved",
            "availability_status": "available",
        }
        mock_post.return_value = rpc_resp

        response = self.client.post(
            "/api/auth/incidents/126/resolve/",
            {},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["status"], "resolved")
        self.assertEqual(response.data["availability_status"], "available")
        self.assertEqual(
            mock_post.call_args.args[0],
            "https://project.supabase.co/rest/v1/rpc/resolve_incident_tx",
        )
        self.assertEqual(
            mock_post.call_args.kwargs["json"],
            {"p_incident_id": 126},
        )

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.post")
    def test_resolving_incident_without_active_assignment_is_rejected(self, mock_post):
        mock_post.return_value = MagicMock(
            ok=False,
            status_code=400,
            text="ACTIVE_ASSIGNMENT_NOT_FOUND",
        )

        response = self.client.post(
            "/api/auth/incidents/126/resolve/",
            {},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.post")
    def test_missing_resolution_rpc_returns_actionable_error(self, mock_post):
        mock_post.return_value = MagicMock(
            ok=False,
            status_code=404,
            text='{"code":"PGRST202","message":"Could not find the function public.resolve_incident_tx"}',
        )

        response = self.client.post(
            "/api/auth/incidents/126/resolve/",
            {},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertIn("0010_separate_notification_tables.sql", response.data["detail"])

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.get")
    def test_missing_or_invalid_responder_rejected(self, mock_get):
        bad_resp = self.client.post(
            "/api/auth/incidents/126/assign/",
            {"responders_id": 0},
            format="json",
        )
        self.assertEqual(bad_resp.status_code, status.HTTP_400_BAD_REQUEST)

        inc_lookup = MagicMock(ok=True, text='[{"incident_id": 126, "status": "pending"}]')
        inc_lookup.json.return_value = [{"incident_id": 126, "status": "pending"}]

        missing_resp_lookup = MagicMock(ok=True, text="[]")
        missing_resp_lookup.json.return_value = []
        mock_get.side_effect = reply_by_table(
            {"incident": inc_lookup, "responder": missing_resp_lookup}
        )

        not_found_resp = self.client.post(
            "/api/auth/incidents/126/assign/",
            {"responders_id": 999},
            format="json",
        )
        self.assertEqual(not_found_resp.status_code, status.HTTP_404_NOT_FOUND)

    @override_settings(
        SUPABASE_URL="https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    @patch("accounts.views.requests.patch")
    @patch("accounts.views.requests.post")
    @patch("accounts.views.requests.get")
    def test_failed_assignment_does_not_mark_incident_accepted(
        self, mock_get, mock_post, mock_patch
    ):
        inc_lookup = MagicMock(ok=True, text='[{"incident_id": 126, "status": "pending"}]')
        inc_lookup.json.return_value = [{"incident_id": 126, "status": "pending"}]

        resp_lookup = MagicMock(
            ok=True,
            text='[{"responders_id": 7, "name": "Responder 7", "availability_status": "available"}]',
        )
        resp_lookup.json.return_value = [
            {"responders_id": 7, "name": "Responder 7", "availability_status": "available"}
        ]
        mock_get.side_effect = reply_by_table({"incident": inc_lookup, "responder": resp_lookup})

        rpc_fail = MagicMock(ok=False, status_code=500, text="RPC error")
        notif_ok = MagicMock(ok=True, status_code=201, text='[{"notification_id": 55}]')
        notif_ok.json.return_value = [{"notification_id": 55}]
        link_fail = MagicMock(ok=False, status_code=500, text="Insert failed")
        mock_post.side_effect = [rpc_fail, notif_ok, link_fail]

        response = self.client.post(
            "/api/auth/incidents/126/assign/",
            {"responders_id": 7},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        admin_notification = mock_post.call_args_list[1].kwargs["json"]
        self.assertEqual(admin_notification["audience"], "admin")
        standalone_rows = mock_post.call_args_list[2].kwargs["json"]
        self.assertEqual(len(standalone_rows), 2)
        self.assertEqual(
            [row["recipient_type"] for row in standalone_rows],
            ["responder", "clinic"],
        )
        self.assertTrue(all("notification_id" not in row for row in standalone_rows))
        mock_patch.assert_not_called()


class KioskDeviceAuthenticationTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(
            username="kiosk_admin",
            password="StrongTestPassword123!",
            is_staff=True,
        )
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.client.force_authenticate(user=self.admin)

    @patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
    def test_admin_can_register_and_authenticate_a_kiosk(self, _mock_sync):
        create_response = self.client.post(
            "/api/auth/kiosks/",
            {
                "code": "clyde",
                "username": "kiosk_clyde",
                "password": "StrongTestPassword123!",
                "name": "Main Lobby Kiosk",
                "location": "Building 8",
            },
            format="json",
        )
        self.assertEqual(create_response.status_code, status.HTTP_201_CREATED)
        self.assertNotIn("device_token_hash", create_response.data)
        self.assertNotIn("password", create_response.data)
        self.assertNotIn("device_secret", create_response.data)
        self.assertEqual(create_response.data["code"], "clyde")
        self.assertEqual(create_response.data["username"], "kiosk_clyde")
        kiosk_user = User.objects.get(username="kiosk_clyde")
        self.assertNotEqual(kiosk_user.password, "StrongTestPassword123!")
        self.assertTrue(kiosk_user.check_password("StrongTestPassword123!"))

        auth_client = APIClient()
        with patch("accounts.views.create_supabase_access_token", return_value="supabase-jwt"):
            auth_response = auth_client.post(
                "/api/auth/kiosks/authenticate/",
                {
                    "username": "kiosk_clyde",
                    "password": "StrongTestPassword123!",
                },
                format="json",
            )

        self.assertEqual(auth_response.status_code, status.HTTP_200_OK)
        self.assertEqual(auth_response.data["supabase_access_token"], "supabase-jwt")
        self.assertEqual(auth_response.data["kiosk"]["location"], "Building 8")

    @patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
    def test_admin_can_update_deactivate_and_delete_a_kiosk_account(self, _mock_sync):
        create_response = self.client.post(
            "/api/auth/kiosks/",
            {
                "code": "lobby",
                "username": "kiosk_lobby",
                "password": "StrongTestPassword123!",
                "name": "Lobby Kiosk",
                "location": "Building 8",
            },
            format="json",
        )
        self.assertEqual(create_response.status_code, status.HTTP_201_CREATED)
        kiosk_id = create_response.data["id"]
        owner_id = User.objects.get(username="kiosk_lobby").pk

        update_response = self.client.patch(
            f"/api/auth/kiosks/{kiosk_id}/",
            {
                "code": "main-lobby",
                "username": "kiosk_main_lobby",
                "password": "EvenStrongerKioskPassword456!",
                "name": "Main Lobby Kiosk",
                "location": "Building 8, Floor 2",
                "is_active": False,
            },
            format="json",
        )

        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        self.assertEqual(update_response.data["id"], kiosk_id)
        self.assertEqual(update_response.data["code"], "main-lobby")
        self.assertEqual(update_response.data["username"], "kiosk_main_lobby")
        self.assertFalse(update_response.data["is_active"])
        self.assertNotIn("password", update_response.data)
        self.assertNotIn("device_token_hash", update_response.data)
        owner = User.objects.get(pk=owner_id)
        self.assertEqual(owner.username, "kiosk_main_lobby")
        self.assertFalse(owner.is_active)
        self.assertTrue(owner.check_password("EvenStrongerKioskPassword456!"))
        self.assertEqual(owner.profile.name, "Main Lobby Kiosk")

        disabled_auth_response = APIClient().post(
            "/api/auth/kiosks/authenticate/",
            {
                "username": "kiosk_main_lobby",
                "password": "EvenStrongerKioskPassword456!",
            },
            format="json",
        )
        self.assertNotEqual(disabled_auth_response.status_code, status.HTTP_200_OK)

        enable_response = self.client.patch(
            f"/api/auth/kiosks/{kiosk_id}/",
            {"is_active": True},
            format="json",
        )
        self.assertEqual(enable_response.status_code, status.HTTP_200_OK)
        owner.refresh_from_db()
        self.assertTrue(owner.is_active)
        with patch("accounts.views.create_supabase_access_token", return_value="supabase-jwt"):
            enabled_auth_response = APIClient().post(
                "/api/auth/kiosks/authenticate/",
                {
                    "username": "kiosk_main_lobby",
                    "password": "EvenStrongerKioskPassword456!",
                },
                format="json",
            )
        self.assertEqual(enabled_auth_response.status_code, status.HTTP_200_OK)

        delete_response = self.client.delete(f"/api/auth/kiosks/{kiosk_id}/")
        self.assertEqual(delete_response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(KioskDevice.objects.filter(pk=kiosk_id).exists())
        self.assertFalse(User.objects.filter(pk=owner_id).exists())

    def test_non_admin_cannot_manage_kiosk_accounts(self):
        user = User.objects.create_user(username="regular_kiosk_manager")
        user.profile.role = "user"
        user.profile.save(update_fields=["role"])
        _, secret_hash = KioskDevice.generate_secret()
        kiosk = KioskDevice.objects.create(
            owner=user,
            code="protected-kiosk",
            name="Protected Kiosk",
            location="Building 8",
            device_token_hash=secret_hash,
        )
        responder = User.objects.create_user(username="regular_responder")
        responder.profile.role = "user"
        responder.profile.save(update_fields=["role"])
        self.client.force_authenticate(user=responder)

        patch_response = self.client.patch(
            f"/api/auth/kiosks/{kiosk.pk}/",
            {"is_active": False},
            format="json",
        )
        delete_response = self.client.delete(f"/api/auth/kiosks/{kiosk.pk}/")

        self.assertEqual(patch_response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(delete_response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(KioskDevice.objects.filter(pk=kiosk.pk).exists())

    def test_kiosk_registration_rejects_weak_password(self):
        response = self.client.post(
            "/api/auth/kiosks/",
            {
                "code": "weak-password",
                "username": "kiosk_weak",
                "password": "123",
                "name": "Weak Password Kiosk",
                "location": "Building 8",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("password_errors", response.data)
        self.assertFalse(User.objects.filter(username="kiosk_weak").exists())

    def test_kiosk_login_rejects_wrong_password(self):
        user = User.objects.create_user(
            username="kiosk_wrong_password",
            password="StrongTestPassword123!",
        )
        user.profile.role = "user"
        user.profile.save(update_fields=["role"])
        _, secret_hash = KioskDevice.generate_secret()
        KioskDevice.objects.create(
            owner=user,
            code="wrong-password",
            name="Wrong Password Kiosk",
            location="Building 8",
            device_token_hash=secret_hash,
        )

        response = APIClient().post(
            "/api/auth/kiosks/authenticate/",
            {"username": user.username, "password": "WrongPassword123!"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_invalid_kiosk_secret_is_rejected(self):
        user = User.objects.create_user(username="kiosk_main_lobby")
        user.profile.role = "user"
        user.profile.save(update_fields=["role"])
        KioskDevice.objects.create(
            owner=user,
            code="main-lobby",
            name="Main Lobby Kiosk",
            location="Building 8",
            device_token_hash=KioskDevice.hash_secret("correct-secret"),
        )

        response = self.client.post(
            "/api/auth/kiosks/authenticate/",
            {"code": "main-lobby", "device_secret": "wrong-secret"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    @patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
    @patch(
        "accounts.views.create_supabase_access_token",
        side_effect=SupabaseTokenNotConfigured("missing configuration"),
    )
    def test_missing_supabase_jwt_configuration_fails_authentication(
        self, _mock_token, _mock_sync
    ):
        user = User.objects.create_user(
            username="kiosk_jwt_missing",
            password="StrongTestPassword123!",
        )
        user.profile.role = "user"
        user.profile.save(update_fields=["role"])
        _, secret_hash = KioskDevice.generate_secret()
        KioskDevice.objects.create(
            owner=user,
            code="jwt-missing",
            name="JWT Missing Kiosk",
            location="Building 8",
            device_token_hash=secret_hash,
        )

        response = APIClient().post(
            "/api/auth/kiosks/authenticate/",
            {"username": user.username, "password": "StrongTestPassword123!"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertNotIn("supabase_access_token", response.data)

class HealthCheckMiddlewareTests(TestCase):
    @override_settings(ALLOWED_HOSTS=["api.example.com"], SECURE_SSL_REDIRECT=True)
    def test_load_balancer_probe_bypasses_host_check_and_https_redirect(self):
        response = self.client.get("/health/", HTTP_HOST="10.0.1.25:8080")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    @override_settings(ALLOWED_HOSTS=["api.example.com"], SECURE_SSL_REDIRECT=True)
    def test_other_paths_still_enforce_host_check(self):
        response = self.client.get("/api/auth/profile/", HTTP_HOST="10.0.1.25:8080")

        self.assertEqual(response.status_code, 400)

    def test_health_rejects_non_get_methods(self):
        response = self.client.post("/health/")

        self.assertEqual(response.status_code, 405)


JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 64
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


@override_settings(SUPABASE_URL="https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY="sb_secret_test")
class ProfileAvatarTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="avatar-owner", password="test-password")
        UserProfile.objects.get_or_create(user=self.user)
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _upload(self, content, name="avatar.jpg", content_type="image/jpeg"):
        from django.core.files.uploadedfile import SimpleUploadedFile

        return self.client.post(
            "/api/auth/profile/avatar/",
            {"avatar": SimpleUploadedFile(name, content, content_type=content_type)},
            format="multipart",
        )

    @patch("accounts.utils.requests.post")
    def test_upload_saves_path_and_returns_signed_url(self, mock_post):
        upload_response = MagicMock(status_code=200)
        sign_response = MagicMock(status_code=200)
        sign_response.json.return_value = {"signedURL": "/object/sign/profile-avatars/x.jpg?token=abc"}
        mock_post.side_effect = [upload_response, sign_response]

        response = self._upload(JPEG_BYTES)

        self.assertEqual(response.status_code, 200)
        self.user.profile.refresh_from_db()
        path = self.user.profile.avatar_path
        self.assertTrue(path.startswith(f"{self.user.pk}/") and path.endswith(".jpg"))
        upload_url = mock_post.call_args_list[0].args[0]
        self.assertIn(f"/storage/v1/object/profile-avatars/{path}", upload_url)
        self.assertEqual(
            response.data["user"]["avatar_url"],
            "https://example.supabase.co/storage/v1/object/sign/profile-avatars/x.jpg?token=abc",
        )

    @patch("accounts.utils.requests.post")
    def test_upload_accepts_base64_json(self, mock_post):
        import base64

        sign_response = MagicMock(status_code=200)
        sign_response.json.return_value = {"signedURL": "/object/sign/profile-avatars/b.jpg?token=b"}
        mock_post.side_effect = [MagicMock(status_code=200), sign_response]

        response = self.client.post(
            "/api/auth/profile/avatar/",
            {"avatar_base64": base64.b64encode(JPEG_BYTES).decode()},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(mock_post.call_args_list[0].kwargs["data"], JPEG_BYTES)
        self.user.profile.refresh_from_db()
        self.assertTrue(self.user.profile.avatar_path.endswith(".jpg"))

    @patch("accounts.utils.requests.post")
    def test_base64_upload_rejects_bad_data(self, mock_post):
        import base64

        for payload in (
            {"avatar_base64": "!!!not-base64!!!"},
            {"avatar_base64": base64.b64encode(b"plain text").decode()},
            {"avatar_base64": ""},
        ):
            response = self.client.post("/api/auth/profile/avatar/", payload, format="json")
            self.assertEqual(response.status_code, 400)
        mock_post.assert_not_called()

    @patch("accounts.utils.requests.delete")
    @patch("accounts.utils.requests.post")
    def test_replacing_picture_deletes_old_file(self, mock_post, mock_delete):
        self.user.profile.avatar_path = f"{self.user.pk}/old.png"
        self.user.profile.save()
        sign_response = MagicMock(status_code=200)
        sign_response.json.return_value = {"signedURL": "/object/sign/profile-avatars/new.png?token=1"}
        mock_post.side_effect = [MagicMock(status_code=200), sign_response]
        mock_delete.return_value = MagicMock(status_code=200)

        response = self._upload(PNG_BYTES, name="a.png", content_type="image/png")

        self.assertEqual(response.status_code, 200)
        self.user.profile.refresh_from_db()
        self.assertTrue(self.user.profile.avatar_path.endswith(".png"))
        self.assertNotEqual(self.user.profile.avatar_path, f"{self.user.pk}/old.png")
        self.assertEqual(mock_delete.call_args.kwargs["json"], {"prefixes": [f"{self.user.pk}/old.png"]})

    @patch("accounts.utils.requests.post")
    def test_rejects_non_image_and_oversized_files(self, mock_post):
        response = self._upload(b"not an image at all", name="evil.jpg")
        self.assertEqual(response.status_code, 400)

        response = self._upload(JPEG_BYTES + b"\x00" * (2 * 1024 * 1024), name="big.jpg")
        self.assertEqual(response.status_code, 400)

        mock_post.assert_not_called()
        self.user.profile.refresh_from_db()
        self.assertFalse(self.user.profile.avatar_path)

    @patch("accounts.utils.requests.post")
    def test_storage_failure_keeps_old_picture(self, mock_post):
        self.user.profile.avatar_path = f"{self.user.pk}/old.jpg"
        self.user.profile.save()
        mock_post.return_value = MagicMock(status_code=500, text="boom")

        response = self._upload(JPEG_BYTES)

        self.assertEqual(response.status_code, 502)
        self.user.profile.refresh_from_db()
        self.assertEqual(self.user.profile.avatar_path, f"{self.user.pk}/old.jpg")

    @patch("accounts.utils.requests.delete")
    def test_delete_removes_picture(self, mock_delete):
        self.user.profile.avatar_path = f"{self.user.pk}/old.jpg"
        self.user.profile.save()
        mock_delete.return_value = MagicMock(status_code=200)

        response = self.client.delete("/api/auth/profile/avatar/")

        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.data["user"]["avatar_url"])
        self.user.profile.refresh_from_db()
        self.assertFalse(self.user.profile.avatar_path)
        mock_delete.assert_called_once()

    def test_requires_authentication(self):
        response = APIClient().delete("/api/auth/profile/avatar/")
        self.assertEqual(response.status_code, 401)


@override_settings(SUPABASE_URL="https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY="sb_secret_test")
class EarthquakePushDedupTests(TestCase):
    TOKEN = "ExponentPushToken[abc123]"

    def setUp(self):
        cache.clear()

    def _alert(self, ext_id="evt-1", detected_minutes_ago=1, **extra):
        detected = datetime.now(timezone.utc) - timedelta(minutes=detected_minutes_ago)
        return {
            "external_event_id": ext_id,
            "classification": "earthquake_alert",
            "magnitude": 5.8,
            "place": "20 km N of Cagayan de Oro",
            "distance_from_cdo_km": 20.0,
            "source": "PHIVOLCS",
            "event_occurred_at": detected.isoformat(),
            "alert_detected_at": detected.isoformat(),
            "acknowledged": False,
            **extra,
        }

    def _mock_requests(self, mock_request):
        token_resp = MagicMock(ok=True)
        token_resp.json.return_value = [{"expo_push_token": self.TOKEN}]
        push_resp = MagicMock(ok=True)

        def side_effect(method, url, **kwargs):
            return token_resp if "push_tokens" in url else push_resp

        mock_request.side_effect = side_effect

    def _push_calls(self, mock_request):
        return [c for c in mock_request.call_args_list if "exp.host" in c.args[1]]

    @patch("accounts.earthquake_service._supabase_request_with_retry")
    def test_same_alert_is_pushed_only_once(self, mock_request):
        from accounts.earthquake_service import send_expo_earthquake_push_notifications

        self._mock_requests(mock_request)
        event = self._alert()

        self.assertEqual(send_expo_earthquake_push_notifications([event]), 1)
        self.assertEqual(send_expo_earthquake_push_notifications([event]), 0)
        self.assertEqual(send_expo_earthquake_push_notifications([event, dict(event)]), 0)
        self.assertEqual(len(self._push_calls(mock_request)), 1)

    @patch("accounts.earthquake_service._supabase_request_with_retry")
    def test_old_acknowledged_and_non_alert_events_are_not_pushed(self, mock_request):
        from accounts.earthquake_service import send_expo_earthquake_push_notifications

        self._mock_requests(mock_request)
        events = [
            self._alert("old", detected_minutes_ago=60),
            self._alert("acked", acknowledged=True),
            self._alert("advisory", classification="advisory"),
            self._alert("sim", source="Simulation Test", is_simulation=True),
        ]

        self.assertEqual(send_expo_earthquake_push_notifications(events), 0)
        self.assertEqual(self._push_calls(mock_request), [])

    @patch("accounts.earthquake_service._supabase_request_with_retry")
    def test_new_alert_is_pushed_after_an_earlier_one(self, mock_request):
        from accounts.earthquake_service import send_expo_earthquake_push_notifications

        self._mock_requests(mock_request)
        self.assertEqual(send_expo_earthquake_push_notifications([self._alert("a")]), 1)
        self.assertEqual(
            send_expo_earthquake_push_notifications([self._alert("a"), self._alert("b")]),
            1,
        )


class CdoLocalityMatchingTests(TestCase):
    def test_only_cagayan_de_oro_itself_counts(self):
        from accounts.earthquake_service import is_explicit_cdo_locality

        for label in (
            "Cagayan de Oro City, Misamis Oriental",
            "CAGAYAN DE ORO CITY",
            "Lapasan, Cagayan de Oro",
            "USTP CDO",
        ):
            self.assertTrue(is_explicit_cdo_locality(label), label)

        for label in (
            "Carmen, Agusan del Norte",
            "Agusan del Sur",
            "Puerto Princesa City",
            "Cagayan, Cagayan",
            "Carmen, Bohol",
            "Misamis Oriental",
            "Ocdoc",
            "",
            None,
        ):
            self.assertFalse(is_explicit_cdo_locality(label), label)

    def test_cdo_intensity_ignores_other_towns(self):
        self.assertIsNone(
            extract_verified_cdo_intensity(
                {"locality_intensities": [{"locality": "Carmen, Agusan del Norte", "intensity": "V"}]}
            )
        )
        self.assertEqual(
            extract_verified_cdo_intensity(
                {
                    "locality_intensities": [
                        {"locality": "Carmen, Agusan del Norte", "intensity": "VI"},
                        {"locality": "Cagayan de Oro City", "intensity": "IV"},
                    ]
                }
            ),
            "IV",
        )


class UserAvatarListTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="avatar-admin", password="admin-password")
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    @patch("accounts.views.get_profile_avatar_url", side_effect=lambda p: f"https://signed/{p.avatar_path}")
    def test_admin_gets_links_only_for_users_with_pictures(self, _sign):
        with_pic = User.objects.create_user(username="has-picture", password="pw123456")
        with_pic.profile.avatar_path = f"{with_pic.pk}/face.jpg"
        with_pic.profile.save(update_fields=["avatar_path"])
        User.objects.create_user(username="no-picture", password="pw123456")

        response = self.client.get("/api/auth/users/avatars/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.data["avatars"],
            {str(with_pic.pk): f"https://signed/{with_pic.pk}/face.jpg"},
        )

    def test_non_admin_is_refused(self):
        student = User.objects.create_user(username="avatar-student", password="pw123456")
        client = APIClient()
        client.force_authenticate(user=student)
        self.assertEqual(client.get("/api/auth/users/avatars/").status_code, 403)


@patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
class UserEditTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="edit-admin", password="admin-password")
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)
        self.student = User.objects.create_user(username="edit-student", password="old-password")
        self.student.profile.name = "Old Name"
        self.student.profile.student_id = "2020-0001"
        self.student.profile.save()

    def test_admin_edits_details_id_and_password(self, sync):
        response = self.client.patch(
            f"/api/auth/users/{self.student.pk}/",
            {
                "name": "New Name",
                "username": "new-student",
                "student_id": "2020-9999",
                "course": "BSIT",
                "phone_number": "09171234567",
                "password": "new-password",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.student.refresh_from_db()
        self.student.profile.refresh_from_db()
        self.assertEqual(self.student.username, "new-student")
        self.assertEqual(self.student.profile.name, "New Name")
        self.assertEqual(self.student.profile.student_id, "2020-9999")
        self.assertEqual(self.student.profile.course, "BSIT")
        self.assertTrue(self.student.check_password("new-password"))
        self.assertTrue(response.data["password_changed"])
        sync.assert_called_once()

    def test_blank_password_keeps_the_old_one(self, _sync):
        response = self.client.patch(
            f"/api/auth/users/{self.student.pk}/",
            {"course": "BSCS", "password": ""},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.student.refresh_from_db()
        self.assertTrue(self.student.check_password("old-password"))
        self.assertFalse(response.data["password_changed"])

    def test_rejects_taken_username_and_short_password(self, _sync):
        User.objects.create_user(username="taken-name", password="pw123456")
        url = f"/api/auth/users/{self.student.pk}/"
        self.assertEqual(
            self.client.patch(url, {"username": "taken-name"}, format="json").status_code, 400
        )
        self.assertEqual(
            self.client.patch(url, {"password": "123"}, format="json").status_code, 400
        )
        self.student.refresh_from_db()
        self.assertEqual(self.student.username, "edit-student")

    def test_non_admin_and_staff_targets_are_refused(self, _sync):
        other = APIClient()
        other.force_authenticate(user=self.student)
        self.assertEqual(
            other.patch(f"/api/auth/users/{self.student.pk}/", {"name": "X"}, format="json").status_code,
            403,
        )
        staff = User.objects.create_user(username="edit-staff", password="pw123456", is_staff=True)
        self.assertEqual(
            self.client.patch(f"/api/auth/users/{staff.pk}/", {"name": "X"}, format="json").status_code,
            400,
        )


class UserDeleteTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="delete-admin", password="admin-password")
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    def test_admin_deletes_student_and_profile_row(self):
        student = User.objects.create_user(username="student-to-delete", password="pw123456")

        response = self.client.delete(f"/api/auth/users/{student.pk}/")

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(User.objects.filter(pk=student.pk).exists())
        self.assertFalse(UserProfile.objects.filter(user_id=student.pk).exists())

    @patch("accounts.views.delete_profile_avatar")
    def test_deleting_user_removes_their_avatar(self, mock_delete_avatar):
        student = User.objects.create_user(username="student-with-avatar", password="pw123456")
        student.profile.avatar_path = f"{student.pk}/abc.jpg"
        student.profile.save(update_fields=["avatar_path"])

        response = self.client.delete(f"/api/auth/users/{student.pk}/")

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        mock_delete_avatar.assert_called_once_with(f"{student.pk}/abc.jpg")

    def test_non_admin_cannot_delete(self):
        student = User.objects.create_user(username="plain-student", password="pw123456")
        other = User.objects.create_user(username="other-student", password="pw123456")
        client = APIClient()
        client.force_authenticate(user=student)

        response = client.delete(f"/api/auth/users/{other.pk}/")

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(User.objects.filter(pk=other.pk).exists())

    def test_admin_cannot_delete_staff_accounts_or_self(self):
        staff = User.objects.create_user(username="clinic-staff-1", password="pw123456")
        staff.profile.role = "clinic_staff"
        staff.profile.save(update_fields=["role"])

        self.assertEqual(
            self.client.delete(f"/api/auth/users/{staff.pk}/").status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self.client.delete(f"/api/auth/users/{self.admin.pk}/").status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertTrue(User.objects.filter(pk=staff.pk).exists())

    def test_missing_user_returns_404(self):
        response = self.client.delete("/api/auth/users/999999/")
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)


@patch("accounts.serializers.sync_user_to_supabase")
@patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
class KioskAccountSeparationTests(TestCase):
    PASSWORD = "StrongTestPassword123!"

    def setUp(self):
        self.admin = User.objects.create_user(username="sep_admin", password=self.PASSWORD, is_staff=True)
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    def _create_kiosk(self, username="kiosk_sep"):
        response = self.client.post(
            "/api/auth/kiosks/",
            {
                "code": username.replace("_", "-"),
                "username": username,
                "password": self.PASSWORD,
                "name": "Separation Kiosk",
                "location": "Building 9 1st Floor",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        return User.objects.get(username=username)

    def test_new_kiosk_account_gets_kiosk_role(self, *_mocks):
        kiosk_user = self._create_kiosk()
        kiosk_user.profile.refresh_from_db()
        self.assertEqual(kiosk_user.profile.role, "kiosk")

    def test_kiosk_account_cannot_sign_in_to_mobile_or_web(self, *_mocks):
        self._create_kiosk()
        for endpoint in ("/api/auth/login/mobile/", "/api/auth/login/"):
            response = APIClient().post(
                endpoint, {"username": "kiosk_sep", "password": self.PASSWORD}, format="json"
            )
            self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED, endpoint)

    def test_old_user_role_kiosk_is_blocked_from_mobile_and_upgraded_on_kiosk_login(self, *_mocks):
        kiosk_user = self._create_kiosk("kiosk_legacy")
        kiosk_user.profile.role = "user"  # how kiosks were created before
        kiosk_user.profile.save(update_fields=["role"])

        mobile = APIClient().post(
            "/api/auth/login/mobile/", {"username": "kiosk_legacy", "password": self.PASSWORD}, format="json"
        )
        self.assertEqual(mobile.status_code, status.HTTP_401_UNAUTHORIZED)

        with patch("accounts.views.create_supabase_access_token", return_value="supabase-jwt"):
            kiosk = APIClient().post(
                "/api/auth/kiosks/authenticate/",
                {"username": "kiosk_legacy", "password": self.PASSWORD},
                format="json",
            )
        self.assertEqual(kiosk.status_code, status.HTTP_200_OK)
        kiosk_user.profile.refresh_from_db()
        self.assertEqual(kiosk_user.profile.role, "kiosk")

    def test_student_cannot_sign_in_as_kiosk_and_still_uses_mobile(self, *_mocks):
        User.objects.create_user(username="student_sep", password=self.PASSWORD)

        with patch("accounts.views.create_supabase_access_token", return_value="supabase-jwt"):
            kiosk = APIClient().post(
                "/api/auth/kiosks/authenticate/",
                {"username": "student_sep", "password": self.PASSWORD},
                format="json",
            )
        self.assertEqual(kiosk.status_code, status.HTTP_401_UNAUTHORIZED)

        with patch("accounts.serializers.create_supabase_access_token", return_value="supabase-jwt"):
            mobile = APIClient().post(
                "/api/auth/login/mobile/", {"username": "student_sep", "password": self.PASSWORD}, format="json"
            )
        self.assertEqual(mobile.status_code, status.HTTP_200_OK)

    def test_admin_user_delete_refuses_kiosk_accounts(self, *_mocks):
        kiosk_user = self._create_kiosk("kiosk_keep")
        response = self.client.delete(f"/api/auth/users/{kiosk_user.pk}/")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(User.objects.filter(pk=kiosk_user.pk).exists())


class EarthquakeAlertLatencyTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_cache_reset_in_one_worker_reaches_other_workers(self):
        from accounts import earthquake_service as svc

        key = "shared-key"
        version = svc._shared_history_version()
        svc._PERSISTED_HISTORY_CACHE[key] = (0.0, version, [{"id": "old"}])
        # Another worker handles the test alert: it clears its memory and bumps the marker.
        svc.clear_earthquake_caches()
        svc._PERSISTED_HISTORY_CACHE[key] = (0.0, version, [{"id": "old"}])  # this worker's stale copy

        self.assertNotEqual(svc._shared_history_version(), version)

    @patch("accounts.views.sync_earthquakes_to_supabase")
    def test_feed_sync_runs_at_most_once_per_interval(self, mock_sync):
        from accounts.views import _try_sync_earthquakes_throttled

        for _ in range(5):
            _try_sync_earthquakes_throttled([{"id": "x"}], context_label="test")

        self.assertEqual(mock_sync.call_count, 1)


class EarthquakeSyncSkipsUnchangedRowsTests(TestCase):
    def test_unchanged_row_is_not_rewritten(self):
        from accounts.earthquake_service import _monitoring_row_unchanged

        existing = {
            "external_event_id": "phivolcs:abc",
            "magnitude": 4.2,
            "event_occurred_at": "2026-12-06T01:02:03+00:00",
            "evaluated_at": "2026-12-06T01:05:00+00:00",
            "alert_active": False,
            "locality_intensities": [{"place": "CDO", "intensity": "II"}],
        }
        row = {
            "external_event_id": "phivolcs:abc",
            "magnitude": "4.2",
            "event_occurred_at": "2026-12-06T01:02:03.000Z",
            "evaluated_at": "2026-12-06T09:00:00+00:00",  # bookkeeping only
            "alert_active": False,
            "locality_intensities": [{"intensity": "II", "place": "CDO"}],
        }
        self.assertTrue(_monitoring_row_unchanged(row, existing))
        self.assertFalse(_monitoring_row_unchanged({**row, "alert_active": True}, existing))
        self.assertFalse(_monitoring_row_unchanged(row, None))

    @patch("accounts.earthquake_service._fetch_existing_monitoring_rows", return_value={})
    @patch("accounts.earthquake_service._supabase_request_with_retry")
    @override_settings(SUPABASE_URL="https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY="service")
    def test_routine_sync_skips_persisted_simulation_rows(self, mock_request, _mock_existing):
        from accounts.earthquake_service import sync_earthquakes_to_supabase

        sim_from_db = {
            "external_event_id": "sim:20261206090534:41fe2a3c",
            "event_occurred_at": "2026-12-06T09:05:34+00:00",
            "classification": "advisory",
            "source": "Simulation Test",
        }
        result = sync_earthquakes_to_supabase([sim_from_db])

        self.assertIsNone(result)
        mock_request.assert_not_called()


class ClinicPortalAccountEditTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="portal-edit-admin", password="admin-password")
        self.admin.profile.role = "admin"
        self.admin.profile.save(update_fields=["role"])
        self.portal = User.objects.create_user(
            username="clinic-desk", email="desk@example.com", password="old-password"
        )
        self.portal.profile.role = "clinic_portal"
        self.portal.profile.name = "Clinic Desk"
        self.portal.profile.save(update_fields=["role", "name"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)
        self.url = f"/api/auth/clinic-portal-accounts/{self.portal.pk}/"

    def test_admin_edits_name_username_email_and_password(self):
        response = self.client.patch(
            self.url,
            {"name": "Main Clinic", "username": "main-clinic", "email": "main@example.com", "password": "new-password-1"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.portal.refresh_from_db()
        self.assertEqual(self.portal.username, "main-clinic")
        self.assertEqual(self.portal.email, "main@example.com")
        self.assertEqual(self.portal.profile.name, "Main Clinic")
        self.assertTrue(self.portal.check_password("new-password-1"))

    def test_blank_password_keeps_the_old_one(self):
        response = self.client.patch(self.url, {"name": "Renamed", "password": ""}, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.portal.refresh_from_db()
        self.assertTrue(self.portal.check_password("old-password"))
        self.assertEqual(self.portal.username, "clinic-desk")

    def test_rejects_taken_username_and_short_password(self):
        User.objects.create_user(username="taken-name", password="pw123456")

        taken = self.client.patch(self.url, {"username": "taken-name"}, format="json")
        short = self.client.patch(self.url, {"password": "short"}, format="json")

        self.assertEqual(taken.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(short.status_code, status.HTTP_400_BAD_REQUEST)
        self.portal.refresh_from_db()
        self.assertEqual(self.portal.username, "clinic-desk")

    def test_cannot_edit_non_portal_account_or_as_non_admin(self):
        student = User.objects.create_user(username="some-student", password="pw123456")
        not_portal = self.client.patch(
            f"/api/auth/clinic-portal-accounts/{student.pk}/", {"username": "x"}, format="json"
        )
        self.assertEqual(not_portal.status_code, status.HTTP_404_NOT_FOUND)

        self.client.force_authenticate(user=student)
        forbidden = self.client.patch(self.url, {"username": "hijack"}, format="json")
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)


@patch("accounts.views._sync_user_profile_with_supabase", return_value=(True, None))
class StudentIdLockTests(TestCase):
    def setUp(self):
        self.student = User.objects.create_user(username="locked-id-student", password="pw123456")
        self.client = APIClient()
        self.client.force_authenticate(user=self.student)

    def test_first_id_can_be_set_then_is_locked(self, _sync):
        first = self.client.put("/api/auth/profile/update/", {"student_id": "2021-00001"}, format="json")
        self.assertEqual(first.status_code, status.HTTP_200_OK)

        change = self.client.put("/api/auth/profile/update/", {"student_id": "2021-99999"}, format="json")
        self.assertEqual(change.status_code, status.HTTP_400_BAD_REQUEST)
        self.student.profile.refresh_from_db()
        self.assertEqual(self.student.profile.student_id, "2021-00001")

    def test_resending_the_same_id_with_other_changes_works(self, _sync):
        self.student.profile.student_id = "2021-00001"
        self.student.profile.save(update_fields=["student_id"])

        response = self.client.put(
            "/api/auth/profile/update/", {"student_id": "2021-00001", "course": "BSIT"}, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.student.profile.refresh_from_db()
        self.assertEqual(self.student.profile.course, "BSIT")


class EarthquakeFeedWhenPhivolcsIsDownTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.client = APIClient()
        user = User.objects.create_user(username="quake_reader", password="StrongTestPassword123!")
        self.client.force_authenticate(user=user)

    def _saved_event(self):
        occurred_at = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
        return {
            "id": "saved-1",
            "external_event_id": "saved-1",
            "magnitude": 4.1,
            "place": "Northern Mindanao",
            "time": occurred_at,
            "event_occurred_at": occurred_at,
            "distance_from_cdo_km": 40.0,
            "classification": "monitoring",
            "source": "PHIVOLCS",
        }

    @patch("accounts.views.get_evaluated_earthquakes")
    @patch("accounts.views.fetch_earthquakes_from_supabase")
    def test_saved_events_are_served_without_waiting_for_phivolcs_again(self, mock_saved, mock_live):
        mock_saved.return_value = [self._saved_event()]
        mock_live.side_effect = requests.exceptions.ConnectTimeout("PHIVOLCS is down")

        for _ in range(3):
            response = self.client.get("/api/auth/earthquakes/")
            self.assertEqual(response.status_code, 200)
            self.assertEqual([event["id"] for event in response.json()["events"]], ["saved-1"])

        self.assertEqual(mock_live.call_count, 1)

    @patch("accounts.views.get_evaluated_earthquakes")
    @patch("accounts.views.fetch_earthquakes_from_supabase", return_value=[])
    def test_without_saved_events_the_failure_is_reported(self, _mock_saved, mock_live):
        mock_live.side_effect = requests.exceptions.ConnectTimeout("PHIVOLCS is down")

        response = self.client.get("/api/auth/earthquakes/")

        self.assertEqual(response.status_code, 502)


class EarthquakeFeedServesTimerCopyTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.client = APIClient()
        user = User.objects.create_user(username="quake_fast_reader", password="StrongTestPassword123!")
        self.client.force_authenticate(user=user)

    def _event(self, event_id, **overrides):
        now = datetime.now(timezone.utc)
        occurred_at = (now - timedelta(seconds=10)).isoformat()
        return {
            "id": event_id,
            "external_event_id": event_id,
            "magnitude": 6.0,
            "place": "Northern Mindanao",
            "time": occurred_at,
            "event_occurred_at": occurred_at,
            "evaluated_at": occurred_at,
            "distance_from_cdo_km": 20.0,
            "classification": "earthquake_alert",
            "source": "PHIVOLCS",
            "alert_detected_at": occurred_at,
            "alert_expires_at": (now + timedelta(minutes=2)).isoformat(),
            "acknowledged": False,
            **overrides,
        }

    def _get(self, **headers):
        response = self.client.get("/api/auth/earthquakes/", **headers)
        self.assertEqual(response.status_code, 200)
        return response

    @patch("accounts.views.sync_earthquakes_to_supabase")
    @patch("accounts.views.get_evaluated_earthquakes")
    @patch("accounts.views.fetch_earthquakes_from_supabase")
    def test_timer_copy_is_served_with_current_alerts_and_nothing_slow(self, mock_saved, mock_live, mock_sync):
        cache.set(EARTHQUAKE_FEED_CACHE_KEY, {"events": [
            self._event("quiet", classification="monitoring", alert_detected_at=None, alert_expires_at=None),
            self._event("acked", evaluated_at=datetime.now(timezone.utc).isoformat()),
        ]}, timeout=45)
        acked_at = datetime.now(timezone.utc).isoformat()
        mock_saved.return_value = [
            self._event("acked", acknowledged=True, alert_acknowledged_at=acked_at),
            self._event("new-alert"),
        ]

        events = {event["id"]: event for event in self._get().json()["events"]}

        self.assertEqual(set(events), {"quiet", "acked", "new-alert"})
        self.assertTrue(events["new-alert"]["alert_active"])
        self.assertTrue(events["acked"]["acknowledged"])
        self.assertFalse(events["acked"]["alert_active"])
        mock_saved.assert_called_once_with(alerts_only=True)
        mock_live.assert_not_called()
        mock_sync.assert_not_called()

    @patch("accounts.views.fetch_earthquakes_from_supabase", side_effect=RuntimeError("Supabase is down"))
    def test_timer_copy_is_still_served_when_alerts_cannot_be_read(self, _mock_saved):
        cache.set(EARTHQUAKE_FEED_CACHE_KEY, {"events": [self._event("kept")]}, timeout=45)

        self.assertEqual([event["id"] for event in self._get().json()["events"]], ["kept"])

    @patch("accounts.views.fetch_earthquakes_from_supabase", return_value=[])
    def test_feed_is_compressed(self, _mock_saved):
        cache.set(
            EARTHQUAKE_FEED_CACHE_KEY, {"events": [self._event(f"q-{n}") for n in range(50)]}, timeout=45
        )

        self.assertEqual(self._get(HTTP_ACCEPT_ENCODING="gzip")["Content-Encoding"], "gzip")

    @patch("accounts.views.sync_earthquakes_to_supabase")
    @patch("accounts.views.get_evaluated_earthquakes")
    @patch("accounts.views.fetch_earthquakes_from_supabase")
    def test_live_check_saves_only_what_phivolcs_sent(self, mock_saved, mock_live, mock_sync):
        mock_saved.return_value = [self._event("saved")]
        mock_live.return_value = [self._event("live")]

        events = self._get().json()["events"]

        self.assertCountEqual([event["id"] for event in events], ["saved", "live"])
        self.assertEqual([event["id"] for event in mock_sync.call_args.args[0]], ["live"])

    @patch("accounts.views.get_evaluated_earthquakes")
    @patch("accounts.views.fetch_earthquakes_from_supabase")
    @patch(
        "accounts.management.commands.sync_earthquakes.get_evaluated_earthquakes",
        side_effect=requests.exceptions.ConnectTimeout("PHIVOLCS is down"),
    )
    def test_requests_leave_phivolcs_to_the_timer(self, _mock_timer_fetch, mock_saved, mock_live):
        mock_saved.return_value = [self._event("saved")]
        with self.assertRaises(CommandError):
            call_command("sync_earthquakes")

        self.assertEqual([event["id"] for event in self._get().json()["events"]], ["saved"])
        mock_live.assert_not_called()
