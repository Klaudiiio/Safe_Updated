from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0006_kioskdevice"),
    ]

    operations = [
        migrations.AlterField(
            model_name="userprofile",
            name="role",
            field=models.CharField(
                choices=[
                    ("user", "User"),
                    ("clinic_staff", "Clinic Staff"),
                    ("clinic_portal", "Clinic Portal"),
                    ("admin", "Admin"),
                ],
                db_column="user_type",
                default="user",
                max_length=20,
            ),
        ),
    ]
