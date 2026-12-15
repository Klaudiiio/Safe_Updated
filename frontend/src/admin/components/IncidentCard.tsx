import { useEffect, useState } from 'react';
import { AlertCircle, MapPin, Clock, User, Phone, RefreshCw, Image as ImageIcon, EyeOff } from 'lucide-react';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { ReporterPhone } from './ReporterPhone';
import type { Incident } from '../data/mockData';
import { mapDbStatusToUi } from '../data/liveData';
import { createIncidentAttachmentSignedUrl } from '../api';
import { formatReportDateTime } from '../dateTime';
import { friendlyError } from '../../connection';

interface IncidentCardProps {
  incident: Incident | any;
  highlightedId?: string | null;
  onAssignResponder?: (incidentId: string) => void;
  onViewDetails?: (incidentId: string) => void;
  onStatusChange?: (incidentId: string, newStatus: string) => void;
  isUpdating?: boolean;
}

const severityConfig: Record<string, { color: string; iconBg: string; dotColor: string; label: string }> = {
  critical: {
    color: 'bg-red-50 text-red-700 border-red-200',
    iconBg: 'bg-red-600 text-white shadow-xs',
    dotColor: 'bg-red-600',
    label: 'Critical',
  },
  urgent: {
    color: 'bg-red-50 text-red-700 border-red-200',
    iconBg: 'bg-red-600 text-white shadow-xs',
    dotColor: 'bg-red-600',
    label: 'Urgent',
  },
  high: {
    color: 'bg-orange-50 text-orange-700 border-orange-200',
    iconBg: 'bg-orange-600 text-white shadow-xs',
    dotColor: 'bg-orange-600',
    label: 'High',
  },
  medium: {
    color: 'bg-amber-50 text-amber-800 border-amber-200',
    iconBg: 'bg-amber-500 text-white shadow-xs',
    dotColor: 'bg-amber-500',
    label: 'Medium',
  },
  low: {
    color: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    iconBg: 'bg-emerald-600 text-white shadow-xs',
    dotColor: 'bg-emerald-600',
    label: 'Low',
  },
  minor: {
    color: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    iconBg: 'bg-emerald-600 text-white shadow-xs',
    dotColor: 'bg-emerald-600',
    label: 'Minor',
  },
};

const DEFAULT_SEVERITY = {
  color: 'bg-red-50 text-red-700 border-red-200',
  iconBg: 'bg-red-600 text-white shadow-xs',
  dotColor: 'bg-red-600',
  label: 'Urgent',
};

export function IncidentPhotoAttachment({ attachmentPath }: { attachmentPath?: string | null }) {
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);

  useEffect(() => {
    setSignedUrl(null);
    setUrlError(null);
    setLoadingUrl(false);
  }, [attachmentPath]);

  if (!attachmentPath) return null;

  const handleViewPhoto = async () => {
    if (loadingUrl) return;
    setLoadingUrl(true);
    setUrlError(null);
    try {
      const url = await createIncidentAttachmentSignedUrl(attachmentPath, 60);
      setSignedUrl(url);
    } catch (err) {
      setUrlError(friendlyError(err, 'Unable to generate signed photo preview.'));
    } finally {
      setLoadingUrl(false);
    }
  };

  const handleHidePhoto = () => {
    setSignedUrl(null);
    setUrlError(null);
  };

  return (
    <div className="rounded-lg border border-[#E2E8F0] bg-slate-50/80 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
          <ImageIcon className="w-3.5 h-3.5 text-slate-500 flex-shrink-0" />
          <span>Incident Photo Attached</span>
        </div>

        {!signedUrl ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loadingUrl}
            onClick={() => void handleViewPhoto()}
            className="h-7 px-2.5 text-xs font-semibold border-slate-300 bg-white text-slate-800 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            {loadingUrl && <RefreshCw className="w-3 h-3 mr-1 animate-spin" />}
            {loadingUrl ? 'Loading...' : 'View Photo'}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleHidePhoto}
            className="h-7 px-2.5 text-xs font-semibold border-slate-300 bg-white text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <EyeOff className="w-3 h-3 mr-1" />
            Hide Photo
          </Button>
        )}
      </div>

      {urlError && (
        <p className="text-xs font-medium text-red-600" role="alert">
          {urlError}
        </p>
      )}

      {signedUrl && (
        <div className="space-y-1">
          <img
            src={signedUrl}
            alt="Incident photo evidence"
            className="max-h-60 w-full rounded-md border border-slate-200 bg-white object-contain"
          />
          <p className="text-[11px] text-slate-500">
            Temporary signed preview (expires in 60s). Click View Photo again if it expires.
          </p>
        </div>
      )}
    </div>
  );
}

export function IncidentCard({
  incident,
  highlightedId,
  onAssignResponder,
  onViewDetails,
  onStatusChange,
  isUpdating = false
}: IncidentCardProps) {
  const sevKey = (incident.severity || incident.priority || 'urgent').toLowerCase();
  const severity = severityConfig[sevKey] || DEFAULT_SEVERITY;

  const reporterName = incident.reporterName || incident.reporter || incident.user?.username || incident.users?.username || 'Anonymous';
  const timeReported = incident.timeReported || incident.time || incident.date || 'Today';
  const reportedDateTime = formatReportDateTime((incident as any).reportedAt);
  const buildingText = incident.building || incident.location || 'Main Campus';
  const attachmentPath =
    typeof incident.attachmentUrl === 'string' && incident.attachmentUrl.trim()
      ? incident.attachmentUrl.trim()
      : typeof incident.attachment_url === 'string' && incident.attachment_url.trim()
      ? incident.attachment_url.trim()
      : null;

  const currentUiStatus = mapDbStatusToUi(incident.status);
  const incidentIdStr = String(incident.id || incident.incident_id);
  const isHighlighted = highlightedId === incidentIdStr;

  return (
    <Card
      id={`incident-card-${incidentIdStr}`}
      className={`transition-all duration-300 p-4 rounded-xl ${
        isHighlighted
          ? 'bg-indigo-50/90 border-2 border-indigo-500 ring-4 ring-indigo-400/30 shadow-xl scale-[1.01]'
          : 'bg-white border-[#E2E8F0] shadow-xs hover:shadow-sm'
      }`}
    >
      <div className="space-y-3">
        {/* Header */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 flex-1 min-w-0">
            <div className={`w-9 h-9 rounded-lg ${severity.iconBg} flex items-center justify-center flex-shrink-0`}>
              <AlertCircle className="w-4 h-4 text-white" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="text-slate-900 font-bold text-xs truncate">{incident.type || incident.incident_types?.incident_name || 'Emergency Report'}</h3>
              <p className="text-slate-400 text-[11px] mt-0.5 font-mono">ID: #{incidentIdStr}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-end sm:self-auto">
            <Badge className={`${severity.color} border text-[11px] font-semibold rounded-md px-2 py-0.5`}>
              <div className={`w-1.5 h-1.5 rounded-full ${severity.dotColor} animate-pulse mr-1.5`}></div>
              {severity.label}
            </Badge>

            {/* Integrated Status Dropdown */}
            <div className="flex items-center gap-1.5 bg-slate-50 border border-[#E2E8F0] px-2 py-1 rounded-lg">
              <span className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Status:</span>
              {isUpdating && <RefreshCw className="w-3 h-3 text-blue-600 animate-spin" />}
              <select
                disabled={isUpdating}
                value={currentUiStatus}
                onChange={(e) => onStatusChange?.(incidentIdStr, e.target.value)}
                className="bg-transparent text-xs text-slate-800 font-semibold focus:outline-none cursor-pointer disabled:opacity-50"
              >
                <option value="pending" className="bg-white text-slate-800">Pending</option>
                <option value="assigned" className="bg-white text-slate-800">Assigned</option>
                <option value="resolved" className="bg-white text-slate-800">Resolved</option>
              </select>
            </div>
          </div>
        </div>

        {/* Details */}
        <div className="space-y-1.5 text-xs pt-1 text-slate-600">
          <div className="flex items-center gap-2">
            <User className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
            <span className="text-slate-500">Reporter:</span>
            <span className="font-semibold text-slate-900 truncate">{reporterName}</span>
          </div>
          <div className="flex items-center gap-2">
            <Phone className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
            <span className="text-slate-500">Phone:</span>
            <ReporterPhone phone={incident.reporterPhone} fallback="Not given" />
          </div>
          <div className="flex items-center gap-2">
            <MapPin className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
            <span className="text-slate-500">Location:</span>
            <span className="font-semibold text-slate-900 truncate">{buildingText}</span>
          </div>
          <div className="flex items-center gap-2">
            <Clock className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
            <span className="text-slate-500">Reported:</span>
            <span className="font-semibold text-slate-900">{reportedDateTime ?? timeReported}</span>
            {reportedDateTime && timeReported && <span className="text-slate-400">({timeReported})</span>}
          </div>
        </div>

        {/* Description */}
        {incident.description && (
          <p className="text-xs text-slate-600 bg-slate-50 p-2.5 rounded-lg border border-[#E2E8F0] line-clamp-2">
            {incident.description}
          </p>
        )}

        {/* On-Demand Private Photo Preview */}
        <IncidentPhotoAttachment attachmentPath={attachmentPath} />

        {/* Assigned Responder */}
        {incident.assignedResponder && (
          <div className="flex items-center gap-2 p-2 bg-blue-50/60 rounded-lg border border-blue-100">
            <Phone className="w-3.5 h-3.5 text-blue-600" />
            <span className="text-xs text-slate-500">Assigned to:</span>
            <span className="text-xs text-slate-900 font-bold">{incident.assignedResponder}</span>
          </div>
        )}

        {/* Actions */}
        <div className="flex gap-2 pt-1">
          {currentUiStatus === 'pending' && onAssignResponder && (
            <Button
              size="sm"
              onClick={() => onAssignResponder(incidentIdStr)}
              className="flex-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg h-8 shadow-xs cursor-pointer"
            >
              <User className="w-3.5 h-3.5 mr-1" />
              Assign Responder
            </Button>
          )}
          {onViewDetails && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onViewDetails(incidentIdStr)}
              className="flex-1 border-[#E2E8F0] bg-white text-slate-700 hover:text-slate-900 hover:bg-slate-50 text-xs font-medium rounded-lg h-8 shadow-xs cursor-pointer"
            >
              View Details
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}