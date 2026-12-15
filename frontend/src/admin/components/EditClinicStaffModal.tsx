import { useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { Card } from './ui/card';
import { Button } from './ui/button';
import { updateClinicStaff, type ClinicStaffEditPayload } from '../api';
import { friendlyError } from '../../connection';

type Props = {
  staff: { responders_id: string | number; name?: string | null; contact_number?: string | null };
  onClose: () => void;
  onSaved: () => void;
};

const inputClass =
  'w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-medium focus:outline-none focus:border-blue-600';

/** Admin form to change a clinic staff member's name and contact number. */
export function EditClinicStaffModal({ staff, onClose, onSaved }: Props) {
  const initialName = (staff.name || '').trim();
  const initialContact = (staff.contact_number || '').trim();
  const [name, setName] = useState(initialName);
  const [contactNumber, setContactNumber] = useState(initialContact);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('Please enter a name.');
      return;
    }

    // Send only what changed.
    const payload: ClinicStaffEditPayload = {};
    if (name.trim() !== initialName) payload.name = name.trim();
    if (contactNumber.trim() !== initialContact) payload.contact_number = contactNumber.trim();
    if (Object.keys(payload).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      await updateClinicStaff(staff.responders_id, payload);
      onSaved();
    } catch (err) {
      setError(friendlyError(err, 'Failed to update clinic staff member.'));
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-staff-title"
    >
      <Card className="bg-white border-sky-100 text-slate-900 w-full max-w-md p-6 space-y-6 relative shadow-2xl rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <h2 id="edit-staff-title" className="text-lg font-bold text-slate-900">Edit Clinic Staff</h2>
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
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-staff-name">Full Name *</label>
            <input
              id="edit-staff-name"
              type="text"
              required
              maxLength={50}
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={inputClass}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1" htmlFor="edit-staff-contact">Contact Number</label>
            <input
              id="edit-staff-contact"
              type="tel"
              maxLength={20}
              autoComplete="off"
              placeholder="e.g., 09123456789"
              value={contactNumber}
              onChange={(event) => setContactNumber(event.target.value)}
              className={inputClass}
            />
          </div>

          {error && (
            <p role="alert" className="text-xs font-semibold text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2">{error}</p>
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
