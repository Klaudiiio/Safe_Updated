# SAFE Kiosk

This is the standalone Expo kiosk app. It shares the mobile app's reporting,
earthquake and sensor screens, history, and push-notification behavior, but
uses a dedicated kiosk account instead of an end-user account. Each
installation has its own identity, so its reports and history belong to that
kiosk.

## Run locally

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env` and set `EXPO_PUBLIC_API_URL`,
   `EXPO_PUBLIC_SUPABASE_URL`, and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
   Use the Django server's LAN-reachable address for `EXPO_PUBLIC_API_URL`
   when testing from a tablet. Do not commit `.env`.
3. Start Expo with `npm start -- --clear`. The kiosk scripts give Node a
   4-GB heap limit and limit Metro to one worker to reduce bundling memory
   pressure.
4. On first launch, enter the kiosk username and password chosen during
   administrator provisioning. They are stored in Expo SecureStore for
   automatic kiosk sign-in.

If iOS bundling reports `DataCloneError` or an out-of-memory error, stop
other local development servers you are not using, stop Expo with Ctrl+C,
then restart it with `npm start -- --clear`.

## Build Android

Set the real EAS project ID in `app.json`, then run:

```powershell
eas build --profile kiosk --platform android
```

Configure the three `EXPO_PUBLIC_*` values in the EAS build environment as
well. The kiosk has its own Expo slug and native bundle identifiers. Install
the internal build only on the dedicated kiosk tablet.

## Provision and revoke devices

Apply the backend migrations and configure Django with `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_JWT_SECRET`. Create the kiosk
account through the admin-only `POST /api/auth/kiosks/` endpoint. The account
password is stored by Django using its password hashing; kiosk credentials
are not stored in a custom Supabase table. The user profile is synchronized
to Supabase for the app's existing report and history integration.

This PowerShell example prompts for both the admin account and the kiosk
username/password. Choose the kiosk credentials in the second prompt:

```powershell
$admin = Get-Credential -Message "SAFE administrator account"
$adminLogin = Invoke-RestMethod `
  -Method Post `
  -Uri "http://127.0.0.1:8000/api/auth/login/" `
  -ContentType "application/json" `
  -Body (@{
    username = $admin.UserName
    password = $admin.GetNetworkCredential().Password
  } | ConvertTo-Json)

$headers = @{ Authorization = "Bearer $($adminLogin.access)" }
$kioskAccount = Get-Credential -Message "Choose kiosk username and password"
$body = @{
  code = "clyde"
  username = $kioskAccount.UserName
  password = $kioskAccount.GetNetworkCredential().Password
  name = "Main Lobby Kiosk"
  location = "Building 8 2nd Floor"
} | ConvertTo-Json

$device = Invoke-RestMethod `
  -Method Post `
  -Uri "http://127.0.0.1:8000/api/auth/kiosks/" `
  -Headers $headers `
  -ContentType "application/json" `
  -Body $body

$device | Select-Object code, username, name, location
```

Admins can also create and manage kiosk accounts from the admin web page under
**Kiosk Accounts**. There they can update the device details and credentials,
activate or deactivate access, and delete an account. Deleting an account also
deletes its linked Django user. The `code` is an internal device identifier;
enter the chosen username and password on the tablet's setup screen.
