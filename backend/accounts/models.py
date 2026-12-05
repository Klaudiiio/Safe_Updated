import hashlib
import secrets

from django.contrib.auth.models import User
from django.db import models
from django.utils import timezone


class UserProfile(models.Model):
    ROLE_CHOICES = (
        ('user', 'User'),
        ('clinic_staff', 'Clinic Staff'),
        ('clinic_portal', 'Clinic Portal'),
        ('admin', 'Admin'),
        # Shared kiosk tablet accounts: they sign in only through the kiosk app,
        # never the mobile app, and are not listed with student users.
        ('kiosk', 'Kiosk'),
    )

    user = models.OneToOneField(
        User,
        on_delete=models.CASCADE,
        related_name='profile',
        db_column='user_id',
        primary_key=True,
    )
    role = models.CharField(max_length=20, choices=ROLE_CHOICES, default='user', db_column='user_type')
    name = models.CharField(max_length=50, blank=True)
    student_id = models.CharField(max_length=100, blank=True)
    course = models.CharField(max_length=100, blank=True)
    phone_number = models.CharField(max_length=20, blank=True, null=True)
    # Object path inside the private Supabase Storage bucket (see PROFILE_AVATAR_BUCKET).
    avatar_path = models.CharField(max_length=255, blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'user'

    def __str__(self):
        return f"{self.user.username} ({self.role})"


class KioskDevice(models.Model):
    owner = models.OneToOneField(
        User,
        on_delete=models.CASCADE,
        related_name="kiosk_device",
    )
    code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=120)
    location = models.CharField(max_length=180)
    device_token_hash = models.CharField(max_length=128)
    is_active = models.BooleanField(default=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @staticmethod
    def hash_secret(raw_secret: str) -> str:
        return hashlib.sha256(raw_secret.strip().encode("utf-8")).hexdigest()

    @classmethod
    def generate_secret(cls) -> tuple[str, str]:
        raw_secret = secrets.token_urlsafe(32)
        return raw_secret, cls.hash_secret(raw_secret)

    def verify_secret(self, raw_secret: str) -> bool:
        if not raw_secret or not self.device_token_hash:
            return False
        return secrets.compare_digest(
            self.device_token_hash,
            self.hash_secret(raw_secret),
        )

    def mark_seen(self) -> None:
        self.last_seen_at = timezone.now()
        self.save(update_fields=["last_seen_at", "updated_at"])

    def __str__(self) -> str:
        return f"{self.name} ({self.code})"