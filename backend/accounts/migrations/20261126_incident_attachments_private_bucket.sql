-- Create a private bucket for incident evidence photos
insert into public.incident_types (incident_name, priority_level, description)
values ('Emergency', 'URGENT', 'Emergency report submitted from the kiosk')
on conflict (incident_name) do nothing;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'incident-attachments',
  'incident-attachments',
  false,
  5242880, -- 5 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Reporters can upload only into their own numeric user-ID folder: <sub claim>/...
drop policy if exists "Reporters can upload own incident attachments" on storage.objects;
create policy "Reporters can upload own incident attachments"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'incident-attachments'
  and coalesce(auth.jwt() ->> 'sub', '') <> ''
  and (storage.foldername(name))[1] = (auth.jwt() ->> 'sub')
);

-- Reporters can read only attachments inside their own numeric user-ID folder: <sub claim>/...
drop policy if exists "Reporters can read own incident attachments" on storage.objects;
create policy "Reporters can read own incident attachments"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'incident-attachments'
  and coalesce(auth.jwt() ->> 'sub', '') <> ''
  and (storage.foldername(name))[1] = (auth.jwt() ->> 'sub')
);

-- Clinic staff and admins can read attachments when app_role is clinic_staff or admin
drop policy if exists "Clinic staff and admins can read incident attachments" on storage.objects;
create policy "Clinic staff and admins can read incident attachments"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'incident-attachments'
  and lower(coalesce(auth.jwt() ->> 'app_role', '')) in ('clinic_staff', 'admin')
);