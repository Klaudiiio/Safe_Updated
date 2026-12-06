import { useCallback, useEffect, useState } from 'react';
import { Ban, Monitor, Pencil, RefreshCw, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { matchesSearch, useHeaderSearchTerm } from '../headerSearch';
import {
  createKioskAccount,
  deleteKioskAccount,
  fetchKioskAccounts,
  updateKioskAccount,
  type KioskAccount,
  type KioskAccountInput,
} from '../api';

type KioskAccountForm = KioskAccountInput;
type KioskAccountEditForm = Omit<KioskAccountForm, 'password'> & { password: string };

const emptyCreateForm: KioskAccountForm = {
  code: '',
  username: '',
  name: '',
  location: '',
  password: '',
};

export function KioskAccounts() {
  const headerSearchTerm = useHeaderSearchTerm();
  const [accounts, setAccounts] = useState<KioskAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [editing, setEditing] = useState<KioskAccount | null>(null);
  const [editForm, setEditForm] = useState<KioskAccountEditForm | null>(null);
  const [createForm, setCreateForm] = useState<KioskAccountForm>(emptyCreateForm);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [syncWarning, setSyncWarning] = useState('');

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setAccounts(await fetchKioskAccounts());
      setError('');
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load kiosk accounts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchKioskAccounts()
      .then((loadedAccounts) => {
        if (active) setAccounts(loadedAccounts);
      })
      .catch((loadError) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Failed to load kiosk accounts.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    setNotice('');
    setSyncWarning('');
    try {
      const created = await createKioskAccount(createForm);
      setCreateForm(emptyCreateForm);
      setNotice('Kiosk account created.');
      setSyncWarning(created.sync_warning || '');
      await loadAccounts();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Failed to create kiosk account.');
    } finally {
      setSubmitting(false);
    }
  };

  const startEditing = (account: KioskAccount) => {
    setEditing(account);
    setSyncWarning('');
    setEditForm({
      code: account.code,
      username: account.username,
      name: account.name,
      location: account.location,
      password: '',
    });
    setError('');
    setNotice('');
  };

  const handleUpdate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing || !editForm) return;
    setBusyId(editing.id);
    setError('');
    setNotice('');
    setSyncWarning('');
    try {
      const { password, ...details } = editForm;
      const updated = await updateKioskAccount(editing.id, password ? { ...details, password } : details);
      setEditing(null);
      setEditForm(null);
      setNotice(`Updated kiosk account "${editForm.username}".`);
      setSyncWarning(updated.sync_warning || '');
      await loadAccounts();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Failed to update kiosk account.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleActive = async (account: KioskAccount) => {
    setBusyId(account.id);
    setError('');
    setNotice('');
    setSyncWarning('');
    try {
      await updateKioskAccount(account.id, { is_active: !account.is_active });
      setNotice(
        account.is_active
          ? `Deactivated kiosk account "${account.username}".`
          : `Activated kiosk account "${account.username}".`,
      );
      await loadAccounts();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Failed to change kiosk account status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (account: KioskAccount) => {
    if (!window.confirm(`Delete the kiosk account "${account.username}"? This cannot be undone.`)) return;
    setBusyId(account.id);
    setError('');
    setNotice('');
    setSyncWarning('');
    try {
      await deleteKioskAccount(account.id);
      if (editing?.id === account.id) {
        setEditing(null);
        setEditForm(null);
      }
      setNotice(`Deleted kiosk account "${account.username}".`);
      await loadAccounts();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Failed to delete kiosk account.');
    } finally {
      setBusyId(null);
    }
  };

  const updateCreateField = (field: keyof KioskAccountForm, value: string) => {
    setCreateForm((current) => ({ ...current, [field]: value }));
  };

  const updateEditField = (field: keyof KioskAccountEditForm, value: string) => {
    setEditForm((current) => (current ? { ...current, [field]: value } : current));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">Kiosk Accounts</h1>
        <p className="mt-1 text-sm font-medium text-slate-600">
          Create and manage kiosk accounts
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}
      {syncWarning && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          The kiosk account was saved, but its Supabase profile could not be synchronized: {syncWarning}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)]">
        <Card className="space-y-5 rounded-2xl border-sky-100 bg-white p-6 shadow-md">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-bold text-slate-900">Create kiosk account</h2>
              <p className="text-xs text-slate-500">Each kiosk has its own credentials and device code.</p>
            </div>
          </div>

          <form onSubmit={handleCreate} className="space-y-4">
            <label className="block text-sm font-semibold text-slate-700">
              Kiosk name
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                value={createForm.name}
                onChange={(event) => updateCreateField('name', event.target.value)}
                maxLength={120}
                required
              />
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Location
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                value={createForm.location}
                onChange={(event) => updateCreateField('location', event.target.value)}
                maxLength={180}
                required
              />
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Device code
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                value={createForm.code}
                onChange={(event) => updateCreateField('code', event.target.value)}
                pattern="[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}"
                maxLength={64}
                required
              />
              <span className="mt-1 block text-xs font-normal text-slate-500">
                2-64 letters, numbers, underscores, or hyphens.
              </span>
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Username
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                value={createForm.username}
                onChange={(event) => updateCreateField('username', event.target.value)}
                autoComplete="username"
                maxLength={150}
                required
              />
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Initial password
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                type="password"
                value={createForm.password}
                onChange={(event) => updateCreateField('password', event.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
              />
              <span className="mt-1 block text-xs font-normal text-slate-500">
                The password must also meet the server's password requirements.
              </span>
            </label>
            <Button type="submit" disabled={submitting} className="w-full bg-blue-600 text-white hover:bg-blue-700">
              {submitting ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : <UserPlus className="mr-2 h-4 w-4" />}
              Create kiosk account
            </Button>
          </form>
        </Card>

        <Card className="rounded-2xl border-sky-100 bg-white p-6 shadow-md">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="font-bold text-slate-900">Kiosk sign-in accounts</h2>
              <p className="text-xs text-slate-500">Edit credentials, disable access, or delete an account.</p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadAccounts()}
              disabled={loading}
              className="border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200 dark:border-slate-300 dark:bg-slate-100 dark:text-slate-700 dark:hover:bg-slate-200"
              aria-label="Refresh kiosk accounts"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>

          {editing && editForm && (
            <form onSubmit={handleUpdate} className="mb-5 space-y-3 rounded-xl border border-sky-100 bg-sky-50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-slate-900">Edit {editing.username}</h3>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => { setEditing(null); setEditForm(null); }}
                  className="border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200 dark:border-slate-300 dark:bg-slate-100 dark:text-slate-700 dark:hover:bg-slate-200"
                >
                  Cancel
                </Button>
              </div>
              {([
                ['name', 'Kiosk name', 120],
                ['location', 'Location', 180],
                ['code', 'Device code', 64],
                ['username', 'Username', 150],
              ] as const).map(([field, label, maxLength]) => (
                <label key={field} className="block text-sm font-semibold text-slate-700">
                  {label}
                  <input
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal"
                    value={editForm[field]}
                    onChange={(event) => updateEditField(field, event.target.value)}
                    pattern={field === 'code' ? '[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}' : undefined}
                    maxLength={maxLength}
                    required
                  />
                </label>
              ))}
              <label className="block text-sm font-semibold text-slate-700">
                New password (leave blank to keep current password)
                <input
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal"
                  type="password"
                  value={editForm.password}
                  onChange={(event) => updateEditField('password', event.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                />
              </label>
              <Button type="submit" disabled={busyId === editing.id} className="bg-blue-600 text-white hover:bg-blue-700">
                {busyId === editing.id && <RefreshCw className="mr-2 h-4 w-4 animate-spin" />}
                Save changes
              </Button>
            </form>
          )}

          {loading ? (
            <p className="py-8 text-center text-sm text-slate-500">Loading kiosk accounts...</p>
          ) : accounts.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">No kiosk accounts have been created.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {accounts.filter((account) => matchesSearch(account, headerSearchTerm)).map((account) => (
                <li key={account.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <Monitor className="mt-1 h-5 w-5 shrink-0 text-slate-500" />
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">{account.name || account.username}</p>
                      <p className="truncate text-sm text-slate-600">{account.username} | {account.code}</p>
                      <p className="truncate text-xs text-slate-500">
                        {account.location} | Last seen: {account.last_seen_at ? new Date(account.last_seen_at).toLocaleString() : 'Never'}
                      </p>
                      <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                        account.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'
                      }`}>
                        {account.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => startEditing(account)}
                      className="border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200 dark:border-slate-300 dark:bg-slate-100 dark:text-slate-700 dark:hover:bg-slate-200"
                      aria-label={`Edit ${account.username}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleToggleActive(account)}
                      disabled={busyId === account.id}
                      className="border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200 dark:border-slate-300 dark:bg-slate-100 dark:text-slate-700 dark:hover:bg-slate-200"
                      aria-label={`${account.is_active ? 'Deactivate' : 'Activate'} ${account.username}`}
                    >
                      {busyId === account.id ? (
                        <RefreshCw className="h-4 w-4 animate-spin" />
                      ) : account.is_active ? (
                        <Ban className="h-4 w-4" />
                      ) : (
                        <ShieldCheck className="h-4 w-4" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleDelete(account)}
                      disabled={busyId === account.id}
                      className="border-red-200 bg-slate-100 text-red-700 hover:bg-red-50 dark:bg-slate-100 dark:hover:bg-red-50"
                      aria-label={`Delete ${account.username}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
