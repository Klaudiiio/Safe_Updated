from django.urls import path
from rest_framework_simplejwt.views import TokenRefreshView
from .views import (
    AcknowledgeEarthquakeAlertView,
    AssignIncidentResponderView,
    ChangePasswordView,
    ConfirmPasswordResetView,
    CreateClinicStaffView,
    CreateUserView,
    DispatchDataView,
    EarthquakeFeedAPI,
    IncidentListView,
    KioskAuthenticateView,
    KioskDeviceListCreateView,
    LoginView,
    MobileLoginView,
    PasswordResetRequestView,
    ProfileDetailView,
    RegisterPushTokenView,
    RegisterView,
    ResolveIncidentView,
    SimulateEarthquakeView,
    SupabaseTokenView,
    SyncProfileView,
    UpdateProfileView,
    VerifyOtpView,
)


urlpatterns = [
    path("register/", RegisterView.as_view(), name="register"),
    path("push-tokens/register/", RegisterPushTokenView.as_view(), name="register-push-token"),
    path("kiosks/", KioskDeviceListCreateView.as_view(), name="kiosk-device-list-create"),
    path("kiosks/authenticate/", KioskAuthenticateView.as_view(), name="kiosk-authenticate"),
    path(
        "earthquakes/<str:event_id>/acknowledge/",
        AcknowledgeEarthquakeAlertView.as_view(),
        name="earthquake-alert-acknowledge",
    ),
    path("login/", LoginView.as_view(), name="login"),
    path("login/mobile/", MobileLoginView.as_view(), name="mobile-login"),
    path("token/refresh/", TokenRefreshView.as_view(), name="refresh"),
    path("token/supabase/", SupabaseTokenView.as_view(), name="supabase-token"),
    path("profile/", ProfileDetailView.as_view(), name="profile-detail"),
    path("profile/sync/", SyncProfileView.as_view(), name="profile-sync"),
    path("profile/update/", UpdateProfileView.as_view(), name="profile-update"),
    path("profile/change-password/", ChangePasswordView.as_view(), name="profile-change-password"),
    path("clinic-staff/create/", CreateClinicStaffView.as_view(), name="clinic-staff-create"),
    path("users/create/", CreateUserView.as_view(), name="user-create"),
    path("incidents/", IncidentListView.as_view(), name="incident-list"),
    path(
        "incidents/<int:incident_id>/assign/",
        AssignIncidentResponderView.as_view(),
        name="assign-incident-responder",
    ),
    path(
        "incidents/<int:incident_id>/resolve/",
        ResolveIncidentView.as_view(),
        name="resolve-incident",
    ),
    path(
        "dispatch/data/",
        DispatchDataView.as_view(),
        name="dispatch-data",
    ),
    path("earthquakes/", EarthquakeFeedAPI.as_view(), name="earthquake-feed"),
    path("earthquakes/simulate/", SimulateEarthquakeView.as_view(), name="simulate-earthquake"),

    # Password Reset OTP Endpoints
    path("password-reset/", PasswordResetRequestView.as_view(), name="password_reset_request"),
    path("verify-otp/", VerifyOtpView.as_view(), name="verify_otp"),
    path("confirm-password-reset/", ConfirmPasswordResetView.as_view(), name="confirm_password_reset"),
]