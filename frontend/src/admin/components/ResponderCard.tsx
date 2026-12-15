import type { ReactNode } from 'react';
import { Phone, Shield, User } from 'lucide-react';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { formatResponderStatusLabel } from '../responderStatus';

interface ResponderCardProps {
  responder: any;
  // Buttons shown at the bottom of the card.
  children?: ReactNode;
}

export function ResponderCard({ responder, children }: ResponderCardProps) {
  const statusStr = (responder.status || responder.availability_status || 'available').toLowerCase();
  const isAvailable = statusStr === 'available';
  const isUnavailable = statusStr === 'offline' || statusStr === 'unknown';

  const badgeColor = isAvailable
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : isUnavailable
    ? 'bg-slate-100 text-slate-600 border-slate-200'
    : 'bg-amber-50 text-amber-700 border-amber-200';

  return (
    <Card className="bg-white border-[#E2E8F0] shadow-xs p-4 space-y-3 hover:shadow-sm transition-all rounded-xl">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-slate-100 border border-[#E2E8F0] flex items-center justify-center flex-shrink-0 text-slate-600">
            <User className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-slate-900 font-bold text-xs truncate">{responder.name || 'Unnamed Staff'}</h3>
          </div>
        </div>
        <Badge className={`${badgeColor} text-[10px] font-bold uppercase flex-shrink-0 rounded-md px-2 py-0.5 border`}>
          {formatResponderStatusLabel(statusStr)}
        </Badge>
      </div>

      <div className="space-y-1.5 text-xs text-slate-600 pt-2.5 border-t border-slate-100">
        <div className="flex items-center gap-2">
          <Phone className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
          <span className="truncate text-slate-700">{responder.contact_number || responder.phone || 'No contact provided'}</span>
        </div>
        <div className="flex items-center gap-2">
          <Shield className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
          <span className="text-slate-500">Role: <strong className="text-slate-900 font-bold">{responder.user_type || 'Responder'}</strong></span>
        </div>
      </div>

      {children && <div className="flex justify-end gap-2">{children}</div>}
    </Card>
  );
}