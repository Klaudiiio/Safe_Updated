import { useCallback, useEffect, useState } from 'react';
import { Pencil, RefreshCw, ShieldCheck, Trash2, UserPlus, X } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { matchesSearch, useHeaderSearchTerm } from '../headerSearch';
import {
  createClinicPortalAccount,
  deleteClinicPortalAccount,
  fetchClinicPortalAccounts,
  updateClinicPortalAccount,
  type ClinicPortalAccount,
} from '../api';

export function ClinicPortalAccounts() {
  const headerSearchTerm = useHeaderSearchTerm();
  const [accounts, setAccounts] = useState<ClinicPortalAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [editing, setEditing] = useState<ClinicPortalAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editError, setEditError] = useState('');
  const [saving, setSaving] = useState(false);

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setAccounts(await fetchClinicPortalAccounts());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load clinic portal accounts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      await createClinicPortalAccount({ username, name, email, password });
      setUsername('');
      setName('');
      setEmail('');
      setPassword('');
      setNotice('Clinic portal account created.');
      await loadAccounts();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Failed to create clinic portal account.');
    } finally {
      setSubmitting(false);
    }
  };

  const openEdit = (account: ClinicPortalAccount) => {
    setEditing(account);
    setEditName(account.name || '');
    setEditUsername(account.username);
    setEditEmail(account.email || '');
    setEditPassword('');
    setEditError('');
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    setSaving(true);
    setEditError('');
    try {
      const updated = await updateClinicPortalAccount(editing.id, {
        name: editName,
        username: editUsername,
        email: editEmail,
        ...(editPassword ? { password: editPassword } : {}),
      });
      setEditing(null);
      setNotice(
        `Updated clinic portal account "${updated.username}"${editPassword ? ' and set a new password' : ''}.`
      );
      await loadAccounts();
    } catch (saveError) {
      setEditError(saveError instanceof Error ? saveError.message : 'Failed to update clinic portal account.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (account: ClinicPortalAccount) => {
    if (!window.confirm(`Delete the clinic portal account "${account.username}"?`)) return;
    setDeletingId(account.id);
    setError('');
    setNotice('');
    try {
      await deleteClinicPortalAccount(account.id);
      setNotice(`Deleted clinic portal account "${account.username}".`);
      await loadAccounts();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Failed to delete clinic portal account.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">Clinic Portal Accounts</h1>
        <p className="mt-1 text-sm font-medium text-slate-600">
          Centralized Clinic Portal Account Management for Staff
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

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <Card className="space-y-5 rounded-2xl border-sky-100 bg-white p-6 shadow-md">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-bold text-slate-900">Create account</h2>
              <p className="text-xs text-slate-500">Set up access for the clinic portal.</p>
            </div>
          </div>

          <form onSubmit={handleCreate} className="space-y-4">
            <label className="block text-sm font-semibold text-slate-700">
              Display name
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                autoComplete="name"
              />
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Username
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                required
                autoComplete="username"
              />
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Email (optional)
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
              />
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Initial password
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
              />
              <span className="mt-1 block text-xs font-normal text-slate-500">At least 8 characters.</span>
            </label>
            <Button type="submit" disabled={submitting} className="w-full bg-blue-600 text-white hover:bg-blue-700">
              {submitting ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : <UserPlus className="mr-2 h-4 w-4" />}
              Create clinic account
            </Button>
          </form>
        </Card>

        <Card className="rounded-2xl border-sky-100 bg-white p-6 shadow-md">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="font-bold text-slate-900">Clinic sign-in accounts</h2>
              <p className="text-xs text-slate-500">Only admins can create, edit or delete these accounts.</p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadAccounts()}
              disabled={loading}
              className="border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200 dark:border-slate-300 dark:bg-slate-100 dark:text-slate-700 dark:hover:bg-slate-200"
              aria-label="Refresh accounts"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>

          {loading ? (
            <p className="py-8 text-center text-sm text-slate-500">Loading clinic accounts...</p>
          ) : accounts.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">No clinic portal accounts have been created.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {accounts.filter((account) => matchesSearch(account, headerSearchTerm)).map((account) => (
                <li key={account.id} className="flex items-center justify-between gap-4 py-4">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-900">{account.name || account.username}</p>
                    <p className="truncate text-sm text-slate-600">{account.username}</p>
                    {account.email && <p className="truncate text-xs text-slate-500">{account.email}</p>}
                  </div>
                  <div className="flex shrink-0 gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => openEdit(account)}
                    className="border-sky-200 bg-white text-sky-700 hover:bg-sky-50 dark:bg-white dark:hover:bg-sky-50"
                    aria-label={`Edit ${account.username}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void handleDelete(account)}
                    disabled={deletingId === account.id}
                    className="shrink-0 border-red-200 bg-slate-100 text-red-700 hover:bg-red-50 dark:bg-slate-100 dark:hover:bg-red-50"
                    aria-label={`Delete ${account.username}`}
                  >
                    {deletingId === account.id ? (
                      <RefreshCw className="h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-portal-title"
        >
          <Card className="w-full max-w-md space-y-5 rounded-2xl border-sky-100 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 id="edit-portal-title" className="font-bold text-slate-900">Edit clinic account</h2>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {editError && (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {editError}
              </div>
            )}

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <label className="block text-sm font-semibold text-slate-700">
                Display name
                <input
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal text-slate-900"
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                  required
                  autoComplete="off"
                />
              </label>
              <label className="block text-sm font-semibold text-slate-700">
                Username
                <input
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal text-slate-900"
                  value={editUsername}
                  onChange={(event) => setEditUsername(event.target.value)}
                  required
                  autoComplete="off"
                />
              </label>
              <label className="block text-sm font-semibold text-slate-700">
                Email (optional)
                <input
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal text-slate-900"
                  value={editEmail}
                  onChange={(event) => setEditEmail(event.target.value)}
                  type="email"
                  autoComplete="off"
                />
              </label>
              <label className="block text-sm font-semibold text-slate-700">
                New password
                <input
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal text-slate-900"
                  value={editPassword}
                  onChange={(event) => setEditPassword(event.target.value)}
                  type="password"
                  minLength={8}
                  autoComplete="new-password"
                />
              </label>
              <p className="-mt-2 text-xs text-slate-500">Leave blank to keep the current password.</p>
              <div className="flex justify-end gap-3 border-t border-slate-100 pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditing(null)}
                  className="rounded-xl border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:bg-white dark:border-slate-200 dark:hover:bg-slate-100"
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving} className="rounded-xl bg-blue-600 text-white hover:bg-blue-700">
                  {saving && <RefreshCw className="mr-2 h-4 w-4 animate-spin" />}
                  Save changes
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}
