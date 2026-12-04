# SAFE project

SAFE has three parts to run during development:

- **Django backend** for registration, login, and mirroring user profiles.
- **Admin web dashboard** in `frontend`.
- **User mobile app** in `mobile`, run with Expo Go.

Incident reports are submitted directly from the mobile app to Supabase, and
the admin dashboard reads Supabase directly. Django issues short-lived,
role-scoped Supabase access tokens after authentication. The Supabase Secret
API key and JWT signing key remain on the Django server. Reports include an
incident type, written description, and manually entered location; no responder
alert or emergency-service dispatch is sent.

Use separate PowerShell terminals. Run commands from the project root
`C:\Users\W\Downloads\Safe`; adjust the path if you put the project elsewhere.

## Find your computer's Wi-Fi IP address

For Expo Go on a physical phone, run this in PowerShell:

```powershell
ipconfig
```

Find **IPv4 Address** under **Wireless LAN adapter Wi-Fi** (for example,
`192.168.1.25`). Use this address in two places:

1. In Terminal 1, set `DJANGO_ALLOWED_HOSTS` to include it before starting
   Django.
2. In `C:\Users\W\Downloads\Safe\mobile\.env`, set
   `EXPO_PUBLIC_API_URL=http://YOUR_IP:8000/api/auth`.

Replace `YOUR_IP` with the IPv4 address you found. Do not use the Default
Gateway, `localhost`, or `127.0.0.1` for the phone's Django API URL.

## Configure Supabase

For a new Supabase project, run these SQL files in order in the Supabase SQL
Editor:

1. `backend\supabase\migrations\0001_initial_schema.sql`
2. `backend\supabase\migrations\0002_client_data_access.sql`
3. Apply the remaining migrations in numeric order, through
   `backend\supabase\migrations\0015_remove_responder_department.sql`.

The second migration seeds the app's incident types and adds role-scoped RLS
policies for direct mobile and admin-web data access. If you already ran the
initial schema migration, do not re-run the table-creating `0001` file; apply
any remaining migration files in numeric order.

The notification separation migration is required before using admin
notification deletion or clearing: it removes the cascading link from
`responder_notification` to `notification` and stores clinic notifications
independently. Admin delete/clear actions are also scoped to rows whose
audience is `admin`. Do not skip this migration on an existing project.

The clinic notification management migration initially added clinic-scoped
deletion access. The following dismissal migration revokes that direct delete
access and permits clinic-portal users to dismiss only clinic-staff notification
rows through its scoped RPC.

The clinic notification dismissal migration replaces physical deletion with a
persistent dismissal marker. This keeps earthquake notification deduplication
records in place so feed synchronization will not recreate dismissed alerts.

The PHIVOLCS locality-intensity migration adds columns for verified Cagayan de
Oro intensity and the bulletin's locality-level intensity reports. Apply it
before deploying the updated Django backend.

The incident-type migration inserts the supported incident categories only
when their names are not already present.

The responder department migration removes the obsolete `department` column
from the responder table. Responders continue to use `user_type` for their role.

Before starting Django, set the project URL, server-only API Secret key, and
the project's active legacy HS256 JWT signing secret in the same PowerShell
terminal. The `SUPABASE_SERVICE_ROLE_KEY` mirrors Django user profiles; it is
not the JWT signing key.

```powershell
$env:SUPABASE_URL="https://YOUR_PROJECT_REF.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY="YOUR_SERVER_ONLY_SUPABASE_SECRET_KEY"
$env:SUPABASE_JWT_SECRET="YOUR_LEGACY_SUPABASE_JWT_SIGNING_SECRET"
```

The Supabase project must still accept tokens signed with this legacy HS256 JWT
secret. If the key has been revoked or the project no longer accepts it, token
issuance must be adapted to a signing key trusted by the project before direct
client access can work. Store all secrets only in the Django process
environment or a secret manager. Do not use an `sb_secret_...` API key as the
JWT signing secret. Django does not automatically load
`backend\.env.example`.

The earthquake feed cache defaults to 10 seconds. Set
`EARTHQUAKE_CACHE_TIMEOUT_SECONDS` in the Django environment to override it
(minimum 1 second); shorter values increase requests to the configured PHIVOLCS
feed. The mobile and kiosk apps poll every 5 seconds by default, and the
clinic dashboard polls every 5 seconds. `EXPO_PUBLIC_EARTHQUAKE_POLL_MS` can
override the mobile and kiosk polling interval in milliseconds. These shorter
intervals increase requests to PHIVOLCS; publishing delays and upstream outages
can still affect when an event appears.
For recent in-region feed rows marked as having intensity reports, Django
follows same-origin HTTPS bulletin links and caches extracted locality
intensities for 60 seconds. Missing bulletin data remains unknown; it is not
inferred from the epicenter or a generic intensity.

## 1. Start Django

In Terminal 1:

```powershell
cd C:\Users\W\Downloads\Safe\backend
.\venv\Scripts\python.exe manage.py migrate
$env:DJANGO_ALLOWED_HOSTS="localhost,127.0.0.1,192.168.1.14"
.\venv\Scripts\python.exe manage.py runserver 0.0.0.0:8000
```

Replace `192.168.1.25` with your actual Wi-Fi IPv4 address. The server is
available on this computer at `http://127.0.0.1:8000`; binding to `0.0.0.0`
lets a phone on the same Wi-Fi reach the API. If Windows Firewall prompts,
allow the backend virtual-environment Python on the private network. If the
phone still cannot connect, and this is a trusted Wi-Fi network, open
PowerShell as Administrator and run:

```powershell
Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private
New-NetFirewallRule -DisplayName "SAFE Django API 8000 (Local Subnet)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8000 -Program "C:\Users\W\Downloads\Safe\backend\venv\Scripts\python.exe" -RemoteAddress LocalSubnet -Profile Private
```

This allows only the backend Python executable, TCP port 8000, and devices on
the local subnet. Do not mark an untrusted public hotspot as Private. You do
not need to edit `backend\config\settings.py`.

The built-in Django administration site is at
`http://127.0.0.1:8000/admin/`. Sign in with a Django superuser.

## 2. Start the admin web dashboard

In Terminal 2:

```powershell
cd C:\Users\W\Downloads\Safe\frontend
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env` to your
Supabase project URL and client-safe publishable key. Never use the Secret API
key or JWT signing key in this file. Then run:

```powershell
npm install
npm run dev
```

Open the local URL printed by Vite, usually `http://localhost:5173`, and sign
in with an account whose SAFE profile role is `admin`. The web portal is for
admins only; regular users should use the mobile app.

## 3. Start the user mobile app in Expo Go

In Terminal 3, create and edit the local environment file:

```powershell
cd C:\Users\W\Downloads\Safe\mobile
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Set `EXPO_PUBLIC_API_URL` to your computer's Wi-Fi IPv4 address. For example:

```dotenv
EXPO_PUBLIC_API_URL=http://192.168.1.25:8000/api/auth
EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_SUPABASE_PUBLISHABLE_KEY
```

Use the same Supabase project URL and publishable key as in the frontend
configuration. The publishable key is intended for clients. Never add the
Supabase Secret API key or JWT signing key to mobile `.env`.

Then start Expo:

```powershell
npm install
npx expo start -c
```

Install Expo Go on the phone, connect the phone and computer to the same Wi-Fi,
and scan the QR code. Restart Expo with `npx expo start -c` after changing
`.env`. Use the same IPv4
address in `DJANGO_ALLOWED_HOSTS` and the mobile API URL.

## Admin account

Create a Django superuser if you do not already have an admin account:

```powershell
cd C:\Users\W\Downloads\Safe\backend
.\venv\Scripts\python.exe manage.py createsuperuser
```

The web dashboard checks the SAFE profile role, which must be `admin`. Assign
that role in Django admin under the user profile. Do not use a simple or shared
password outside local testing.

To let admins delete responder records from the web dashboard, apply
`backend\supabase\migrations\0006_admin_responder_delete.sql` to the Supabase
project. The equivalent SQL file is
`backend\accounts\migrations\0009_admin_responder_delete.sql`.

## Clinic portal account

Apply `backend\accounts\migrations\0008_clinic_portal_access.sql` to the
Supabase project to grant the clinic-only role the dashboard's required data
access. The equivalent Supabase CLI migration is
`backend\supabase\migrations\0005_clinic_portal_access.sql`.

Sign in to the admin web dashboard and open **Clinic Portal** to create or
delete clinic portal accounts. Responders, regular users, and admins cannot
sign in to this portal with their existing accounts. Start the clinic web app
with:

```powershell
cd C:\Users\W\Downloads\Safe\Clinic-Staff
npm install
npm run dev
```

Use the clinic portal account created by an admin to sign in.

Responder entries are roster-only accounts and cannot sign in. New responder
accounts have no usable password; Django migration
`accounts.0008_disable_clinic_staff_passwords` disables existing responder
accounts and their passwords.

If a Supabase credential has been shared in chat or another public channel,
rotate it before configuring the backend.

To mirror existing Django accounts after configuring Supabase:

```powershell
cd C:\Users\W\Downloads\Safe\backend
.\venv\Scripts\python.exe manage.py sync_users_to_supabase
```

## Production deployment

The admin and clinic sites are hosted on Vercel, and the Django API runs as a
container on AWS. AWS resources, domains, secrets, and Supabase projects must
still be configured in their respective dashboards; these files do not create
live services.

### Admin and clinic web apps on Vercel

Import the Git repository into Vercel twice, once per web app, and set the
project **Root Directory** to `frontend` (admin) or `Clinic-Staff` (clinic).
Each directory contains a `vercel.json` that builds with Vite into `dist`,
rewrites client-side routes to `index.html`, and adds the security headers.

The local Vite proxy for `/api` does not exist on Vercel, so the API variables
must be the full HTTPS address of the AWS backend. Set these under
**Settings → Environment Variables** (see each app's `.env.production.example`):

- Admin: `VITE_API_BASE_URL=https://YOUR_API_DOMAIN/api/auth`,
  `VITE_SUPABASE_URL`, and `VITE_SUPABASE_PUBLISHABLE_KEY`.
- Clinic: `VITE_API_BASE_URL=https://YOUR_API_DOMAIN/api/auth`,
  `VITE_DJANGO_API_URL=https://YOUR_API_DOMAIN`, `VITE_SUPABASE_URL`, and
  `VITE_SUPABASE_ANON_KEY` (the Supabase publishable key).

Vite inlines these at build time, so redeploy after changing them. Only the
Supabase publishable/anon key belongs in browser builds; never add the
service-role key or Django signing secret to Vercel.

The API must be served from a domain with a publicly trusted certificate (for
example an Application Load Balancer with an ACM certificate). Browsers block
an HTTPS Vercel site from calling a bare IP address or a self-signed
certificate. Add the Vercel production domains to the backend's
`CORS_ALLOWED_ORIGINS` and `CSRF_TRUSTED_ORIGINS`; to also allow Vercel preview
deployments, set `CORS_ALLOWED_ORIGIN_REGEXES`.

### Django API on Amazon ECS Express Mode

The API container definition is in `backend\Dockerfile`. Build and publish
the image to Amazon ECR from the repository root. Set the AWS region and
account ID in PowerShell, then create the repository once:

```powershell
$env:AWS_REGION = "YOUR_AWS_REGION"
$env:AWS_ACCOUNT_ID = (aws sts get-caller-identity --query Account --output text)
aws ecr create-repository --region $env:AWS_REGION --repository-name safe-backend --image-scanning-configuration scanOnPush=true
```

For each release, in the same PowerShell session, build and push a
commit-tagged image:

```powershell
$ecrHost = "$($env:AWS_ACCOUNT_ID).dkr.ecr.$($env:AWS_REGION).amazonaws.com"
$tag = (git rev-parse --short HEAD).Trim()
$imageUri = "$ecrHost/safe-backend:$tag"
aws ecr get-login-password --region $env:AWS_REGION |
  docker login --username AWS --password-stdin $ecrHost
docker build -f backend\Dockerfile -t $imageUri backend
docker push $imageUri
```

Configure an ECS Express Mode service from the tagged ECR image. Set its
container port to `8080` and health check path to `/health/`. The health
endpoint is answered before host validation and the HTTPS redirect, so plain
HTTP load balancer probes to the task IP return `200`. Configure a
custom HTTPS API domain, and include both the service hostname and API domain
in `DJANGO_ALLOWED_HOSTS`. Use AWS RDS PostgreSQL for Django's `DATABASE_URL`;
the existing Supabase project continues to provide the app's Supabase-backed
data, authentication, realtime, and storage. Put ECS and RDS in a network
configuration that lets the service reach RDS privately; allow database
traffic only from the ECS service security group. The service also needs
outbound access to Supabase, PHIVOLCS, and the configured email provider.

Set the runtime environment values from `backend\.env.example` in the ECS
service. Store credentials in AWS Secrets Manager and reference them from the
task definition, not in this repository:

- Secret values: `DJANGO_SECRET_KEY`, `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
  `SUPABASE_JWT_SECRET`, and `EMAIL_HOST_PASSWORD`.
- Other required settings: `DJANGO_ENV=production`, `DJANGO_DEBUG=false`,
  `DJANGO_ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS`,
  `SUPABASE_URL`, `EMAIL_HOST=smtp.gmail.com`, `EMAIL_PORT=587`,
  `EMAIL_USE_TLS=true`, `EMAIL_HOST_USER=safe.ustp@gmail.com`,
  `DEFAULT_FROM_EMAIL=SAFE:MEAS Support <safe.ustp@gmail.com>`,
  `PHIVOLCS_EARTHQUAKE_FEED_URL=https://earthquake.phivolcs.dost.gov.ph/`,
  and `EARTHQUAKE_CACHE_TIMEOUT_SECONDS=10`.

The CORS and CSRF origin lists must contain the HTTPS admin and clinic domains.
Keep the Supabase service-role and JWT signing secrets on the backend only.
Password-reset email uses `safe.ustp@gmail.com`; set
`EMAIL_HOST_PASSWORD` to an App Password for that account. Rotate the App
Password before deployment if it has ever been committed to source control.

Before deploying an API release, run
`python manage.py migrate --noinput && python manage.py createcachetable` once
as a one-off ECS task using the new image and the same database configuration.
Do not run schema migrations independently in multiple service replicas.
Production uses Django's database cache (`DJANGO_CACHE_BACKEND=database`) so
password-reset OTPs and throttling work across every task and survive restarts.

Also apply the Supabase SQL migrations through
`backend\supabase\migrations\0017_lock_django_internal_tables.sql` in the
Supabase SQL editor; Django migrations do not apply Supabase SQL files.
`0016_push_tokens.sql` creates the table used for Expo push notifications. If
Django's `DATABASE_URL` points at Supabase Postgres instead of RDS, re-run
`0017_lock_django_internal_tables.sql` after each `migrate`/`createcachetable`
so Django's tables (password hashes, sessions, OTP cache) are not readable
through Supabase's public REST API. In that case use the Supabase **session
pooler** connection string; the direct `db.<ref>.supabase.co` host is IPv6-only.

Earthquake feed checks are otherwise demand-triggered by active clients. For
uninterrupted monitoring when no clients are connected, add an Amazon
EventBridge Scheduler rule that runs the same task definition every minute with
the command override `python manage.py sync_earthquakes`.

`backend\.env.example` lists local development variables and
`backend\.env.production.example` lists the AWS production variables. Do not
copy development values into AWS production. HSTS is enabled for the API host;
subdomain-wide HSTS and browser preload remain disabled until every relevant
subdomain is confirmed to use HTTPS.

### Android apps on Expo EAS

The `preview` profiles create internal Android APKs; `production` creates
Android App Bundles for store distribution. From each app directory, initialize
its own EAS project before building:

```powershell
cd C:\Users\W\Downloads\Safe\mobile
npx eas-cli init
npx eas-cli build --platform android --profile preview
npx eas-cli build --platform android --profile production

cd C:\Users\W\Downloads\Safe\kiosk
npx eas-cli init
npx eas-cli build --platform android --profile preview
npx eas-cli build --platform android --profile production
```

Set `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_SUPABASE_URL`, and
`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in each EAS project's `preview` and
`production` environments. The mobile app API URL ends in `/api/auth`; the
kiosk app API URL is the backend origin. Use HTTPS production URLs. Production
builds poll the configured earthquake feed every five seconds by default;
`EXPO_PUBLIC_EARTHQUAKE_POLL_MS` can override that interval. Production
Android builds disable cleartext HTTP traffic. Verify each app's Android
package identifier is available and correct before publishing to Google Play.
Configure Android FCM credentials in EAS before expecting remote push
notifications, and test push delivery and notification sounds in a built app;
Expo Go is not a production push-notification test environment.

### Before publishing

- Run backend checks/tests and production builds for all four client apps.
- Test sign-in, email verification/reset, incident submissions, notifications,
  earthquake alerts, and kiosk setup against staging services.
- Complete the institution's privacy review and user disclosures for incident
  reports, location data, and reporter photos before public release.
- Apply Supabase migrations separately; Django `migrate` does not apply the
  Supabase SQL files.
- The local `backend\.env` and `Clinic-Staff\.env` files have been removed from
  the Git index while keeping the local copies. Commit those removals;
  `.gitignore` ignores future environment files. Rotate any real credentials
  they contained, because removing the files does not erase Git history.
