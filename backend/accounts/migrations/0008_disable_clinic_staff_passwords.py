from django.contrib.auth.hashers import make_password
from django.db import migrations


def disable_clinic_staff_accounts(apps, schema_editor):
    User = apps.get_model("auth", "User")
    UserProfile = apps.get_model("accounts", "UserProfile")

    user_ids = UserProfile.objects.filter(role="clinic_staff").values_list("user_id", flat=True)
    for user in User.objects.filter(pk__in=user_ids).iterator():
        user.password = make_password(None)
        user.is_active = False
        user.save(update_fields=["password", "is_active"])


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0007_userprofile_clinic_portal_role"),
    ]

    operations = [
        migrations.RunPython(
            disable_clinic_staff_accounts,
            migrations.RunPython.noop,
        ),
    ]