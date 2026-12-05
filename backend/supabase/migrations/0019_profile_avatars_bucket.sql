-- Private bucket for mobile users' profile pictures.
--
-- Only the Django backend (service-role key) reads and writes this bucket:
-- it uploads to <user_id>/<random>.<ext> and hands the app short-lived signed
-- URLs. No storage.objects policies are added, so anon/authenticated clients
-- cannot list, read or write it directly.
--
-- The matching `avatar_path` column on public."user" is added by the Django
-- migration accounts/0009_userprofile_avatar_path (run `manage.py migrate`).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-avatars',
  'profile-avatars',
  false,
  2097152, -- 2 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
