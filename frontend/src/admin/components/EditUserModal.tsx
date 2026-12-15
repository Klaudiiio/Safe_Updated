import { useState } from 'react';
import { Eye, EyeOff, RefreshCw, X } from 'lucide-react';
import { Card } from './ui/card';
import { Button } from './ui/button';
import { updateUser, type UserEditPayload } from '../api';
import { friendlyError } from '../../connection';

type EditableUser = {
  user_id?: string | number;
  id?: string | number;
  name?: string | null;
  username?: string | null;
  student_id?: string | null;
  course?: string | null;
  phone_number?: string | null;
};

type Props = {
  user: EditableUser;
  onClose: () => void;
  onSaved: () => void;
};

const inputClass =
  'w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-medium focus:outline-none focus:border-blue-600';

/** Admin form to change a student/user account's details and, optionally, its password. */
export function EditUserModal({ user, onClose, onSaved }: Props) {
  const userId = user.user_id ?? user.id ?? '';
  const initial = {
    name: user.name || '',
    username: user.username || '',
    student_id: user.student_id || '',
    course: user.course || '',
    phone_number: user.phone_number || '',
  };

  const [form, setForm] = useState(initial);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const setField = (field: keyof typeof initial) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [field]: event.target.value }));

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');

    if (!form.name.trim()) {
      setError('Please enter a name.');
      return;
    }
    if (!form.username.trim()) {
      setError('Please enter a username.');
      return;
    }
    if (password && password.trim().length < 6) {
      setError('The new password must be at least 6 characters long.');
      return;
    }

    // Send only what changed.
    const payload: UserEditPayload = {};
    (Object.keys(initial) as (keyof typeof initial)[]).forEach((field) => {
      if (form[field].trim() !== initial[field].trim()) payload[field] = form[field].trim();
    });
    if (password) payload.password = password;

    if (Object.keys(payload).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      const result = await updateUser(userId, payload);
      if (result.sync_warning) {
        alert('Saved, but it may take a while to update everywhere.');
      } else if (result.password_changed) {
        alert('Saved. The new password works the next time this user signs in.');
      }
      onSaved();
    } catch (err) {
      setError(friendlyError(err, 'Failed to update user.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <Card className="bg-white border-sky-100 text-slate-900 w-full max-w-md p-6 space-y-6 relative shadow-2xl rounded-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Edit User</h2>
            <p className="text-xs text-slate-500 font-mono">ID: {userId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-name">Full Name *</label>
            <input id="edit-name" type="text" required maxLength={50} value={form.name} onChange={setField('name')} className={inputClass} />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-username">Username *</label>
            <input id="edit-username" type="text" required maxLength={150} autoComplete="off" value={form.username} onChange={setField('username')} className={inputClass} />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-student-id">ID Number</label>
            <input id="edit-student-id" type="text" maxLength={100} value={form.student_id} onChange={setField('student_id')} className={inputClass} />
            <p className="text-[11px] text-slate-500 mt-1">Users can't change this themselves.</p>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-course">Course / Department</label>
            <input id="edit-course" type="text" maxLength={100} value={form.course} onChange={setField('course')} className={inputClass} />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-phone">Phone Number</label>
            <input id="edit-phone" type="text" maxLength={20} value={form.phone_number} onChange={setField('phone_number')} className={inputClass} />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-password">New Password</label>
            <div className="relative">
              <input
                id="edit-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Leave blank to keep the current password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={`${inputClass} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Min. 6 characters.</p>
          </div>

          {error && (
            <p className="text-xs font-semibold text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2">{error}</p>
          )}

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-semibold rounded-xl"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-2 rounded-xl shadow-sm"
            >
              {saving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
              Save Changes
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
