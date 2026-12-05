import logging
from typing import Any
from django.conf import settings
import requests


logger = logging.getLogger(__name__)


class SupabaseNotConfigured(Exception):
    pass


class SupabaseRequestFailed(Exception):
    def __init__(self, detail):
        self.detail = detail
        super().__init__(detail)


def _supabase_headers(
    service_role_key: str | None = None,
    *,
    prefer: str = "resolution=merge-duplicates",
    content_type: str = "application/json",
) -> dict[str, str]:
    key = (service_role_key if service_role_key is not None else getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "")).strip()
    headers: dict[str, str] = {
        "apikey": key,
    }
    # New `sb_secret_` / `sb_publishable_` keys are sent via `apikey`; JWT keys also use `Bearer`
    if key and not key.startswith("sb_"):
        headers["Authorization"] = f"Bearer {key}"
    if content_type:
        headers["Content-Type"] = content_type
    if prefer:
        headers["Prefer"] = prefer
    return headers


def supabase_request(
    method: str,
    table_or_path: str,
    *,
    params: dict[str, Any] | None = None,
    payload: Any = None,
    prefer: str = "resolution=merge-duplicates",
    timeout: float = 10.0,
) -> requests.Response:
    supabase_url = getattr(settings, "SUPABASE_URL", "").strip().rstrip("/")
    service_role_key = getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "").strip()

    if not supabase_url or not service_role_key:
        raise SupabaseNotConfigured("Supabase URL or Service Role Key is not configured in Django settings.")

    clean_path = table_or_path.lstrip("/")
    if clean_path.startswith("rest/v1/"):
        url = f"{supabase_url}/{clean_path}"
    else:
        url = f"{supabase_url}/rest/v1/{clean_path}"

    headers = _supabase_headers(service_role_key, prefer=prefer)

    try:
        response = requests.request(
            method=method.upper(),
            url=url,
            params=params,
            json=payload,
            headers=headers,
            timeout=timeout,
        )
    except requests.exceptions.RequestException as e:
        logger.error("Network error during Supabase %s %s: %s", method.upper(), clean_path, str(e))
        raise SupabaseRequestFailed(f"Network error: {str(e)}")

    return response


def sync_user_to_supabase(user, profile):
    supabase_url = getattr(settings, "SUPABASE_URL", "").strip().rstrip("/")
    service_role_key = getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "").strip()
    table_name = getattr(settings, "SUPABASE_USERS_TABLE", "user")

    if not supabase_url or not service_role_key:
        raise SupabaseNotConfigured("Supabase URL or Service Role Key is not configured in Django settings.")

    endpoint = f"{supabase_url}/rest/v1/{table_name}?on_conflict=user_id"
    headers = _supabase_headers(service_role_key, prefer="resolution=merge-duplicates")

    # Map Django user and profile data to your Supabase table columns including email
    payload = {
        "user_id": user.id,
        "username": user.username,
        "email": user.email,
        "name": getattr(profile, "name", ""),
        "student_id": getattr(profile, "student_id", ""),
        "course": getattr(profile, "course", ""),
        "phone_number": getattr(profile, "phone_number", ""),
        "user_type": getattr(profile, "role", "USER"),
    }

    try:
        # 1. Attempt UPSERT via POST
        response = requests.post(endpoint, json=payload, headers=headers, timeout=10)

        # 2. If POST fails or hits a primary/unique key constraint mismatch, fallback to PATCH by username
        if response.status_code not in [200, 201, 204]:
            logger.warning(
                "Upsert returned status %s (%s). Attempting fallback PATCH by username...",
                response.status_code,
                response.text,
            )

            patch_endpoint = f"{supabase_url}/rest/v1/{table_name}?username=eq.{user.username}"
            patch_headers = _supabase_headers(service_role_key, prefer="return=representation")
            response = requests.patch(patch_endpoint, json=payload, headers=patch_headers, timeout=10)

        if response.status_code not in [200, 201, 204]:
            logger.error("Supabase sync completely failed with status %s: %s", response.status_code, response.text)
            raise SupabaseRequestFailed(f"Supabase returned status {response.status_code}: {response.text}")

    except requests.exceptions.RequestException as e:
        logger.error("Network error while syncing user to Supabase: %s", str(e))
        raise SupabaseRequestFailed(f"Network error: {str(e)}")

# ---------------------------------------------------------------------------
# Profile pictures (Supabase Storage, private bucket)
# ---------------------------------------------------------------------------

PROFILE_AVATAR_BUCKET = "profile-avatars"
PROFILE_AVATAR_MAX_BYTES = 2 * 1024 * 1024  # 2 MB
PROFILE_AVATAR_URL_TTL_SECONDS = 7 * 24 * 60 * 60  # signed links last 7 days
_AVATAR_URL_CACHE_SECONDS = 6 * 24 * 60 * 60  # re-sign a day before the link expires


def detect_avatar_image_type(data: bytes) -> tuple[str, str] | None:
    """Return (content_type, extension) from the file's magic bytes, or None."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp", "webp"
    return None


def _storage_config() -> tuple[str, str]:
    supabase_url = getattr(settings, "SUPABASE_URL", "").strip().rstrip("/")
    service_role_key = getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not supabase_url or not service_role_key:
        raise SupabaseNotConfigured("Supabase URL or Service Role Key is not configured in Django settings.")
    return supabase_url, service_role_key


def _avatar_cache_key(object_path: str) -> str:
    return f"profile-avatar-url:{object_path}"


def upload_profile_avatar(object_path: str, data: bytes, content_type: str) -> None:
    supabase_url, key = _storage_config()
    headers = _supabase_headers(key, prefer="", content_type=content_type)
    headers["x-upsert"] = "true"
    headers["cache-control"] = "3600"
    try:
        response = requests.post(
            f"{supabase_url}/storage/v1/object/{PROFILE_AVATAR_BUCKET}/{object_path}",
            data=data,
            headers=headers,
            timeout=20,
        )
    except requests.exceptions.RequestException as exc:
        raise SupabaseRequestFailed(f"Network error: {exc}")
    if response.status_code not in (200, 201):
        raise SupabaseRequestFailed(
            f"Supabase Storage returned status {response.status_code}: {response.text}"
        )


def delete_profile_avatar(object_path: str) -> None:
    """Best-effort removal of an old picture; failures are only logged."""
    if not object_path:
        return
    from django.core.cache import cache

    cache.delete(_avatar_cache_key(object_path))
    try:
        supabase_url, key = _storage_config()
        response = requests.delete(
            f"{supabase_url}/storage/v1/object/{PROFILE_AVATAR_BUCKET}",
            json={"prefixes": [object_path]},
            headers=_supabase_headers(key, prefer=""),
            timeout=10,
        )
        if response.status_code not in (200, 204):
            logger.warning("Could not delete avatar %s: %s %s", object_path, response.status_code, response.text)
    except (SupabaseNotConfigured, requests.exceptions.RequestException) as exc:
        logger.warning("Could not delete avatar %s: %s", object_path, exc)


def get_profile_avatar_url(profile) -> str | None:
    """Signed, time-limited URL for the profile picture, or None if unavailable."""
    object_path = (getattr(profile, "avatar_path", None) or "").strip()
    if not object_path:
        return None

    from django.core.cache import cache

    cache_key = _avatar_cache_key(object_path)
    cached = cache.get(cache_key)
    if cached:
        return cached

    try:
        supabase_url, key = _storage_config()
        response = requests.post(
            f"{supabase_url}/storage/v1/object/sign/{PROFILE_AVATAR_BUCKET}/{object_path}",
            json={"expiresIn": PROFILE_AVATAR_URL_TTL_SECONDS},
            headers=_supabase_headers(key, prefer=""),
            timeout=10,
        )
    except (SupabaseNotConfigured, requests.exceptions.RequestException) as exc:
        logger.warning("Could not sign avatar URL for %s: %s", object_path, exc)
        return None

    if response.status_code != 200:
        logger.warning("Could not sign avatar URL for %s: %s %s", object_path, response.status_code, response.text)
        return None

    try:
        signed_path = response.json().get("signedURL") or response.json().get("signedUrl") or ""
    except ValueError:
        signed_path = ""
    if not signed_path:
        return None

    if signed_path.startswith("http"):
        url = signed_path
    else:
        if not signed_path.startswith("/storage/v1"):
            signed_path = f"/storage/v1{'' if signed_path.startswith('/') else '/'}{signed_path}"
        url = f"{supabase_url}{signed_path}"

    cache.set(cache_key, url, _AVATAR_URL_CACHE_SECONDS)
    return url
