import datetime
import jwt
from django.conf import settings


class SupabaseTokenNotConfigured(Exception):
    pass


def create_supabase_access_token(user, profile):
    jwt_secret = getattr(settings, "SUPABASE_JWT_SECRET", None)
    if not jwt_secret:
        raise SupabaseTokenNotConfigured(
            "SUPABASE_JWT_SECRET is not configured in Django settings."
        )

    now_utc = datetime.datetime.now(datetime.timezone.utc)
    ttl_seconds = max(
        60,
        int(getattr(settings, "SUPABASE_JWT_EXPIRES_IN_SECONDS", 3600)),
    )
    issued_at = int(now_utc.timestamp())
    expires_at = issued_at + ttl_seconds

    payload = {
        "sub": str(user.id),
        "aud": "authenticated",
        "role": "authenticated",
        "app_role": getattr(profile, "role", "user"),
        "email": user.email or "",
        "iat": issued_at,
        "exp": expires_at,
    }

    token = jwt.encode(payload, jwt_secret, algorithm="HS256")
    return token if isinstance(token, str) else token.decode("utf-8")