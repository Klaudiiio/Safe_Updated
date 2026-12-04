from pathlib import Path
import os
from datetime import timedelta
from dotenv import load_dotenv
from django.core.exceptions import ImproperlyConfigured


# Build paths inside the project like this: BASE_DIR / 'subdir'.
BASE_DIR = Path(__file__).resolve().parent.parent


# Load environment variables from the .env file in the backend root directory
load_dotenv(os.path.join(BASE_DIR, '.env'))


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, '').strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, '').strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name, '').strip().lower()
    if not raw:
        return default
    return raw in ('1', 'true', 'yes', 'on')


def _env_list(name: str, default: list[str] | None = None) -> list[str]:
    raw = os.environ.get(name, '').strip()
    if not raw:
        return default or []
    return [value.strip() for value in raw.split(',') if value.strip()]


DJANGO_ENV = os.environ.get('DJANGO_ENV', 'development').strip().lower()
DEBUG = _env_bool('DJANGO_DEBUG', _env_bool('DEBUG', DJANGO_ENV != 'production'))
if DJANGO_ENV == 'production' and DEBUG:
    raise ImproperlyConfigured('DJANGO_DEBUG must be false in production.')

SECRET_KEY = (
    os.environ.get('DJANGO_SECRET_KEY', '').strip()
    or os.environ.get('SECRET_KEY', '').strip()
)
if not SECRET_KEY:
    if not DEBUG:
        raise ImproperlyConfigured('Set DJANGO_SECRET_KEY in production.')
    SECRET_KEY = 'django-insecure-local-development-only'
elif not DEBUG and SECRET_KEY.startswith('django-insecure-'):
    raise ImproperlyConfigured('DJANGO_SECRET_KEY must be a production secret.')
if not DEBUG and (len(SECRET_KEY) < 50 or len(set(SECRET_KEY)) < 5):
    raise ImproperlyConfigured('DJANGO_SECRET_KEY must be at least 50 characters and sufficiently random.')

SIMPLE_JWT = {
    'ACCESS_TOKEN_LIFETIME': timedelta(days=1),
    'REFRESH_TOKEN_LIFETIME': timedelta(days=7),
    'ROTATE_REFRESH_TOKENS': False,
    'BLACKLIST_AFTER_ROTATION': True,
    'AUTH_HEADER_TYPES': ('Bearer',),
    'ALGORITHM': 'HS256',
}


_local_origins = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
    'http://localhost:5175',
    'http://127.0.0.1:5175',
]
ALLOWED_HOSTS = _env_list(
    'DJANGO_ALLOWED_HOSTS',
    ['localhost', '127.0.0.1'] if DEBUG else [],
)
if not DEBUG and not ALLOWED_HOSTS:
    raise ImproperlyConfigured('Set DJANGO_ALLOWED_HOSTS in production.')
if not DEBUG and '*' in ALLOWED_HOSTS:
    raise ImproperlyConfigured('Wildcard hosts are not allowed in production.')

CORS_ALLOW_ALL_ORIGINS = _env_bool('CORS_ALLOW_ALL_ORIGINS', DEBUG)
if not DEBUG and CORS_ALLOW_ALL_ORIGINS:
    raise ImproperlyConfigured('CORS_ALLOW_ALL_ORIGINS must be false in production.')
CORS_ALLOWED_ORIGINS = _env_list(
    'CORS_ALLOWED_ORIGINS',
    _local_origins if DEBUG else [],
)
# Optional regexes for changing origins such as Vercel preview deployments,
# e.g. ^https://safe-admin-[a-z0-9-]+-yourteam\.vercel\.app$
CORS_ALLOWED_ORIGIN_REGEXES = _env_list('CORS_ALLOWED_ORIGIN_REGEXES')
CSRF_TRUSTED_ORIGINS = _env_list(
    'CSRF_TRUSTED_ORIGINS',
    _local_origins if DEBUG else [],
)


# Application definition
INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    # Third party apps
    'rest_framework',
    'rest_framework_simplejwt',
    'corsheaders',
    # Local apps
    'accounts',
]


MIDDLEWARE = [
    # Must stay first: answers load balancer health checks before host
    # validation and the HTTPS redirect (both reject plain-HTTP IP probes).
    'config.health.HealthCheckMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'whitenoise.middleware.WhiteNoiseMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')
SECURE_SSL_REDIRECT = _env_bool('DJANGO_SECURE_SSL_REDIRECT', not DEBUG)
if not DEBUG and not SECURE_SSL_REDIRECT:
    raise ImproperlyConfigured('HTTPS redirects must be enabled in production.')
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SECURE = not DEBUG
SECURE_HSTS_SECONDS = max(
    0,
    _env_int('DJANGO_SECURE_HSTS_SECONDS', 31536000 if not DEBUG else 0),
)
SECURE_HSTS_INCLUDE_SUBDOMAINS = _env_bool(
    'DJANGO_SECURE_HSTS_INCLUDE_SUBDOMAINS',
    False,
)
SECURE_HSTS_PRELOAD = _env_bool('DJANGO_SECURE_HSTS_PRELOAD', False)
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = 'strict-origin-when-cross-origin'
X_FRAME_OPTIONS = 'DENY'


ROOT_URLCONF = 'config.urls'


TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]


WSGI_APPLICATION = 'config.wsgi.application'


# Database
DATABASE_URL = os.environ.get('DATABASE_URL', '').strip()
if DATABASE_URL:
    import dj_database_url

    # Supabase's transaction pooler (port 6543) hands each transaction to a
    # different server connection, so persistent connections and server-side
    # cursors must be disabled. The session pooler (port 5432 on
    # *.pooler.supabase.com) supports both and is IPv4-reachable from AWS;
    # the direct db.<ref>.supabase.co host is IPv6-only by default.
    _uses_transaction_pooler = ':6543' in DATABASE_URL
    DATABASES = {
        'default': dj_database_url.parse(
            DATABASE_URL,
            conn_max_age=_env_int(
                'DATABASE_CONN_MAX_AGE',
                0 if _uses_transaction_pooler else 600,
            ),
            ssl_require=not DEBUG,
        ),
    }
    DATABASES['default']['CONN_HEALTH_CHECKS'] = True
    DATABASES['default']['DISABLE_SERVER_SIDE_CURSORS'] = _env_bool(
        'DATABASE_DISABLE_SERVER_SIDE_CURSORS',
        _uses_transaction_pooler,
    )
elif DEBUG:
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.sqlite3',
            'NAME': BASE_DIR / 'db.sqlite3',
        }
    }
else:
    raise ImproperlyConfigured('Set DATABASE_URL to the production PostgreSQL database.')


# Cache
# Password-reset OTPs, API throttling and the earthquake feed cache must be
# shared by every gunicorn worker and every AWS task, so production defaults
# to the database cache (run `python manage.py createcachetable` once).
# DJANGO_CACHE_BACKEND=locmem keeps the per-process cache for local work.
DJANGO_CACHE_BACKEND = os.environ.get(
    'DJANGO_CACHE_BACKEND',
    'locmem' if DEBUG else 'database',
).strip().lower()
if DJANGO_CACHE_BACKEND == 'database':
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.db.DatabaseCache',
            'LOCATION': 'django_cache',
        },
    }
elif DJANGO_CACHE_BACKEND == 'locmem':
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.locmem.LocMemCache',
        },
    }
else:
    raise ImproperlyConfigured(
        'DJANGO_CACHE_BACKEND must be "database" or "locmem".'
    )


# Password validation
AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]


# Internationalization
LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'UTC'
USE_I18N = True
USE_TZ = True


# Static files (CSS, JavaScript, Images)
STATIC_URL = '/static/'
STATIC_ROOT = BASE_DIR / 'staticfiles'
STORAGES = {
    'default': {
        'BACKEND': 'django.core.files.storage.FileSystemStorage',
    },
    'staticfiles': {
        'BACKEND': 'whitenoise.storage.CompressedManifestStaticFilesStorage',
    },
}


# Default primary key field type
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'


# REST Framework Configuration
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': (
        'rest_framework_simplejwt.authentication.JWTAuthentication',
    ),
    'DEFAULT_PERMISSION_CLASSES': [
        'rest_framework.permissions.IsAuthenticated',
    ],
    'DEFAULT_THROTTLE_RATES': {
        'kiosk_auth': '10/minute',
    },
}


# Supabase server credentials properly pulled from environment variables (server-side only)
SUPABASE_URL = os.environ.get('SUPABASE_URL', '').strip().rstrip('/')
SUPABASE_SERVICE_ROLE_KEY = os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '').strip()
SUPABASE_USERS_TABLE = 'user'
SUPABASE_JWT_SECRET = os.environ.get('SUPABASE_JWT_SECRET', '').strip()

if not DEBUG:
    required_production_settings = {
        'CORS_ALLOWED_ORIGINS': CORS_ALLOWED_ORIGINS,
        'CSRF_TRUSTED_ORIGINS': CSRF_TRUSTED_ORIGINS,
        'SUPABASE_URL': SUPABASE_URL,
        'SUPABASE_SERVICE_ROLE_KEY': SUPABASE_SERVICE_ROLE_KEY,
        'SUPABASE_JWT_SECRET': SUPABASE_JWT_SECRET,
        'EMAIL_HOST_USER': os.environ.get('EMAIL_HOST_USER', '').strip(),
        'EMAIL_HOST_PASSWORD': os.environ.get('EMAIL_HOST_PASSWORD', '').strip(),
        'DEFAULT_FROM_EMAIL': os.environ.get('DEFAULT_FROM_EMAIL', '').strip(),
        'PHIVOLCS_EARTHQUAKE_FEED_URL': os.environ.get(
            'PHIVOLCS_EARTHQUAKE_FEED_URL', ''
        ).strip(),
    }
    missing_production_settings = [
        name for name, value in required_production_settings.items() if not value
    ]
    if missing_production_settings:
        raise ImproperlyConfigured(
            'Set required production settings: '
            + ', '.join(missing_production_settings)
        )


# PHIVOLCS earthquake monitoring & USTP Cagayan de Oro configuration (server-side only)
EARTHQUAKE_DISPLAY_HISTORY_DAYS = _env_float(
    'EARTHQUAKE_DISPLAY_HISTORY_DAYS', 30.0
)

EARTHQUAKE_ALERT_ACTIVE_SECONDS = _env_float(
    'EARTHQUAKE_ALERT_ACTIVE_SECONDS', 60.0
)

EARTHQUAKE_CACHE_TIMEOUT_SECONDS = max(
    1,
    _env_int('EARTHQUAKE_CACHE_TIMEOUT_SECONDS', 10),
)

PHIVOLCS_EARTHQUAKE_FEED_URL = os.environ.get(
    'PHIVOLCS_EARTHQUAKE_FEED_URL', ''
).strip()

USTP_CDO_LAT = _env_float('USTP_CDO_LAT', 8.481207)
USTP_CDO_LON = _env_float('USTP_CDO_LON', 124.669641)

EARTHQUAKE_MAX_AGE_HOURS = _env_float(
    'EARTHQUAKE_MAX_AGE_HOURS', 24.0
)

EARTHQUAKE_BLIND_ZONE_RADIUS_KM = _env_float(
    'EARTHQUAKE_BLIND_ZONE_RADIUS_KM', 15.0
)

# Maximum magnitude-based monitoring coverage
EARTHQUAKE_REGIONAL_RADIUS_KM = _env_float(
    'EARTHQUAKE_REGIONAL_RADIUS_KM', 600.0
)

EARTHQUAKE_MONITORING_MAX_DISTANCE_KM = _env_float(
    'EARTHQUAKE_MONITORING_MAX_DISTANCE_KM', 600.0
)

EARTHQUAKE_STRICT_REGIONAL_RADIUS = _env_bool(
    'EARTHQUAKE_STRICT_REGIONAL_RADIUS', True
)

# Allow the feed to include all magnitudes.
# Actual coverage is determined by EARTHQUAKE_MAGNITUDE_MONITORING_RADII.
EARTHQUAKE_MIN_FEED_MAGNITUDE = _env_float(
    'EARTHQUAKE_MIN_FEED_MAGNITUDE', 0.0
)

# Magnitude-based monitoring coverage in kilometers.
# These are configurable engineering starting values, not official
# PHIVOLCS impact-radius thresholds.
EARTHQUAKE_MAGNITUDE_MONITORING_RADII = [
    {'min_magnitude': 0.0, 'max_magnitude': 2.9, 'radius_km': 25.0},
    {'min_magnitude': 3.0, 'max_magnitude': 3.9, 'radius_km': 50.0},
    {'min_magnitude': 4.0, 'max_magnitude': 4.9, 'radius_km': 100.0},
    {'min_magnitude': 5.0, 'max_magnitude': 5.9, 'radius_km': 150.0},
    {'min_magnitude': 6.0, 'max_magnitude': 6.9, 'radius_km': 250.0},
    {'min_magnitude': 7.0, 'max_magnitude': 7.9, 'radius_km': 400.0},
    {'min_magnitude': 8.0, 'max_magnitude': 12.0, 'radius_km': 600.0},
]

# Classification thresholds used with PHIVOLCS magnitude, distance, and
# verified Cagayan de Oro locality intensity.
EARTHQUAKE_ADVISORY_MIN_MAGNITUDE = _env_float(
    'EARTHQUAKE_ADVISORY_MIN_MAGNITUDE', 3.0
)

EARTHQUAKE_ADVISORY_MIN_INTENSITY = (
    os.environ.get('EARTHQUAKE_ADVISORY_MIN_INTENSITY', 'III').strip() or 'III'
)

EARTHQUAKE_THRESHOLD_BANDS = [
    {
        'min_km': 15.0,
        'max_km': 40.0,
        'min_mag': 4.5,
        'min_intensity': 'IV',
    },
    {
        'min_km': 40.0,
        'max_km': 100.0,
        'min_mag': 5.5,
        'min_intensity': 'V',
    },
    {
        'min_km': 100.0,
        'max_km': 200.0,
        'min_mag': 6.5,
        'min_intensity': 'VI',
    },
]

LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'handlers': {
        'console': {
            'class': 'logging.StreamHandler',
        },
    },
    'loggers': {
        'accounts': {
            'handlers': ['console'],
            'level': 'INFO',
        },
        'django.security': {
            'handlers': ['console'],
            'level': 'WARNING',
            'propagate': False,
        },
        'django.request': {
            'handlers': ['console'],
            'level': 'WARNING',
            'propagate': False,
        },
    },
}


# Email Configuration for Password Reset OTP (SMTP)
EMAIL_BACKEND = os.environ.get('EMAIL_BACKEND', 'django.core.mail.backends.smtp.EmailBackend')
EMAIL_HOST = os.environ.get('EMAIL_HOST', 'smtp.gmail.com')
EMAIL_PORT = _env_int('EMAIL_PORT', 587)
EMAIL_USE_TLS = _env_bool('EMAIL_USE_TLS', True)
EMAIL_HOST_USER = os.environ.get('EMAIL_HOST_USER', 'safe.ustp@gmail.com')
EMAIL_HOST_PASSWORD = os.environ.get('EMAIL_HOST_PASSWORD', '').strip()
DEFAULT_FROM_EMAIL = os.environ.get(
    'DEFAULT_FROM_EMAIL',
    'SAFE:MEAS Support <safe.ustp@gmail.com>',
)