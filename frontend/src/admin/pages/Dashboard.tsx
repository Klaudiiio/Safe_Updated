import { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertCircle, Users, TrendingUp, MapPin, ClipboardList, Filter, BellRing } from 'lucide-react';
import { Card } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { IncidentCard } from '../components/IncidentCard';
import { ResponderCard } from '../components/ResponderCard';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { DataNotice } from '../DataNotice';
import {
  formatAdminImpactLabel,
  useAdminData,
  type EarthquakeAlertRecord,
  type MagnitudeMonitoringBand,
} from '../useAdminData';
import type { Incident } from '../data/mockData';
import { mapDbStatusToUi } from '../data/liveData';

type FeedStatusFilter = 'all' | 'pending' | 'assigned' | 'resolved';

function buildDailyIncidentCounts(incidents: Incident[], currentDate: Date) {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(currentDate.getTime());
    date.setDate(date.getDate() - (6 - index));
    const dateLabel = date.toLocaleDateString(undefined, { weekday: 'short' });
    const count = incidents.filter((incident) => (
      incident.reportedAt && new Date(incident.reportedAt).toDateString() === date.toDateString()
    )).length;
    return { day: dateLabel, count };
  });
}

function getApplicableRadiusForMagnitude(
  magnitude: number | null | undefined,
  bands: MagnitudeMonitoringBand[],
  fallbackRadius: number | null | undefined
): number | null {
  if (typeof magnitude === 'number' && Number.isFinite(magnitude)) {
    const matched = bands.find(
      (b) => magnitude >= Number(b.min_magnitude) && magnitude <= Number(b.max_magnitude)
    );
    if (matched) return Number(matched.radius_km);
  }
  return typeof fallbackRadius === 'number' && Number.isFinite(fallbackRadius)
    ? fallbackRadius
    : null;
}

export function Dashboard() {
  const {
    incidents,
    responders,
    earthquakeAlerts,
    radius_km,
    blind_zone_km,
    magnitude_monitoring_radii,
    updateIncidentStatus,
    loading,
    error,
  } = useAdminData() as any;
  const [currentDate] = useState(() => new Date());
  const [dismissedAlertIds, setDismissedAlertIds] = useState<Record<string, boolean>>({});
  const [feedStatusFilter, setFeedStatusFilter] = useState<FeedStatusFilter>('all');

  const activeEarthquakeAlerts: EarthquakeAlertRecord[] = useMemo(() => {
    const list: EarthquakeAlertRecord[] = Array.isArray(earthquakeAlerts) ? earthquakeAlerts : [];
    return list.filter((eq) => !dismissedAlertIds[String(eq.external_event_id || eq.id)]);
  }, [earthquakeAlerts, dismissedAlertIds]);

  const leadingEarthquake = activeEarthquakeAlerts[0] ?? null;
  const monitoringBands: MagnitudeMonitoringBand[] = Array.isArray(magnitude_monitoring_radii)
    ? magnitude_monitoring_radii
    : [];
  const applicableRadiusKm = leadingEarthquake
    ? getApplicableRadiusForMagnitude(leadingEarthquake.magnitude, monitoringBands, radius_km)
    : typeof radius_km === 'number'
    ? radius_km
    : null;

  const normalizedIncidents: Incident[] = useMemo(
    () =>
      (incidents || []).map((i: any) => ({
        ...i,
        status: mapDbStatusToUi(i.status),
      })),
    [incidents]
  );

  // Prioritization: Pending (1) -> Assigned (2) -> Resolved (3)
  const getStatusPriority = (status?: string): number => {
    const s = mapDbStatusToUi(status);
    if (s === 'pending') return 1;
    if (s === 'assigned') return 2;
    if (s === 'resolved') return 3;
    return 4;
  };

  const prioritizedAndFilteredIncidents = useMemo(() => {
    let list = [...normalizedIncidents];

    if (feedStatusFilter !== 'all') {
      list = list.filter((item) => mapDbStatusToUi(item.status) === feedStatusFilter);
    }

    return list.sort((a, b) => getStatusPriority(a.status) - getStatusPriority(b.status));
  }, [normalizedIncidents, feedStatusFilter]);

  // Active incidents are non-resolved incidents (Pending + Assigned)
  const activeIncidents = useMemo(() => {
    return normalizedIncidents.filter((i: Incident) => mapDbStatusToUi(i.status) !== 'resolved');
  }, [normalizedIncidents]);

  const availableResponders = responders.filter((r: any) => {
    const statusStr = ((r as any).status || (r as any).availability_status || '').toLowerCase();
    return statusStr === 'available';
  });

  const pendingReports = normalizedIncidents.filter((i: Incident) => mapDbStatusToUi(i.status) === 'pending').length;
  const assignedReports = normalizedIncidents.filter((i: Incident) => mapDbStatusToUi(i.status) === 'assigned').length;

  const dailyIncidents = buildDailyIncidentCounts(normalizedIncidents, currentDate);
  const incidentTypeCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const incident of normalizedIncidents) {
      const key = String(incident.type || 'Unknown');
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return Array.from(map.entries()).map(([type, count]) => ({ type, count }));
  }, [normalizedIncidents]);

  const otherIntensityValue = leadingEarthquake
    ? leadingEarthquake.other_locality_intensity ||
      (!leadingEarthquake.cdo_intensity ? leadingEarthquake.reported_intensity || null : null)
    : null;

  return (
    <div className="space-y-6">
      <DataNotice loading={loading} error={error} />

      {/* Active Earthquake Alert Banner */}
      {leadingEarthquake && (
        <Card className="bg-rose-50 border-2 border-rose-500 shadow-md p-4 rounded-2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 animate-pulse">
                <BellRing className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge className="bg-rose-600 text-white text-[10px] font-extrabold uppercase tracking-wider">
                    {formatAdminImpactLabel(leadingEarthquake.classification)}
                  </Badge>
                  <span className="text-xs font-bold text-rose-800">
                    {leadingEarthquake.source || 'PHIVOLCS'}
                  </span>
                  {applicableRadiusKm != null && (
                    <span className="text-[11px] font-semibold text-rose-900 bg-rose-100 px-2 py-0.5 rounded-full">
                      Band Radius: {applicableRadiusKm} km
                    </span>
                  )}
                  {typeof blind_zone_km === 'number' && (
                    <span className="text-[11px] font-semibold text-slate-700 bg-white/80 px-2 py-0.5 rounded-full">
                      Blind Zone: {blind_zone_km} km
                    </span>
                  )}
                </div>
                <p className="text-sm font-extrabold text-slate-900 mt-0.5">
                  {leadingEarthquake.title ||
                    `Magnitude ${
                      leadingEarthquake.magnitude != null
                        ? `M${Number(leadingEarthquake.magnitude).toFixed(1)}`
                        : 'Alert'
                    } — ${leadingEarthquake.place}`}
                </p>
                <p className="text-xs text-slate-700 font-medium">
                  {leadingEarthquake.place}
                  {leadingEarthquake.distance_from_cdo_km != null
                    ? ` • ${Number(leadingEarthquake.distance_from_cdo_km).toFixed(1)} km from USTP CDO`
                    : ''}
                </p>
                <div className="text-[11px] text-slate-700 flex flex-wrap gap-x-4 gap-y-0.5">
                  <span>
                    <strong>Verified CDO locality intensity:</strong>{' '}
                    {leadingEarthquake.cdo_intensity || 'None verified for CDO'}
                  </span>
                  <span>
                    <strong>PHIVOLCS-reported intensity for another locality:</strong>{' '}
                    {otherIntensityValue || 'None reported'}
                  </span>
                </div>
                {monitoringBands.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {monitoringBands.map((band, idx) => (
                      <span
                        key={`${band.min_magnitude}-${band.max_magnitude}-${idx}`}
                        className="text-[10px] font-bold text-slate-800 bg-white/90 border border-rose-200 px-2 py-0.5 rounded-md"
                      >
                        M {Number(band.min_magnitude).toFixed(1)}–{Number(band.max_magnitude).toFixed(1)}: {band.radius_km} km
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Link to="/notifications">
                <Button size="sm" className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl cursor-pointer">
                  Inspect Alerts
                </Button>
              </Link>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setDismissedAlertIds((prev) => ({
                    ...prev,
                    [String(leadingEarthquake.external_event_id || leadingEarthquake.id)]: true,
                  }))
                }
                className="bg-white text-rose-700 border-rose-200 hover:bg-rose-100 text-xs font-bold rounded-xl cursor-pointer"
              >
                Dismiss
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Page Header */}
      <div className="mb-4 bg-white/40 backdrop-blur-sm p-5 rounded-2xl border border-sky-100 shadow-sm">
        <h1 className="text-2xl font-extrabold text-slate-900 mb-1">SAFE Medical Emergency Monitoring Center</h1>
        <p className="text-slate-700 text-sm font-semibold">University of Science and Technology of Southern Philippines</p>
      </div>

      {/* Hero Stats */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="bg-white border-sky-100/60 shadow-md p-5 rounded-2xl hover:shadow-lg transition-all">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-slate-500 text-xs font-semibold uppercase tracking-wider mb-1">Active Incidents</p>
              <p className="text-3xl font-extrabold text-slate-900">{activeIncidents.length}</p>
              <p className="text-rose-600 text-xs mt-2 font-bold">Requires Attention</p>
            </div>
            <div className="w-12 h-12 bg-rose-100 rounded-xl flex items-center justify-center">
              <AlertCircle className="w-6 h-6 text-rose-600" />
            </div>
          </div>
        </Card>

        <Card className="bg-white border-sky-100/60 shadow-md p-5 rounded-2xl hover:shadow-lg transition-all">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-slate-500 text-xs font-semibold uppercase tracking-wider mb-1">Available Responders</p>
              <p className="text-3xl font-extrabold text-slate-900">{availableResponders.length}</p>
              <p className="text-emerald-600 text-xs mt-2 font-bold">Ready to Respond</p>
            </div>
            <div className="w-12 h-12 bg-emerald-100 rounded-xl flex items-center justify-center">
              <Users className="w-6 h-6 text-emerald-600" />
            </div>
          </div>
        </Card>

        <Card className="bg-white border-sky-100/60 shadow-md p-5 rounded-2xl hover:shadow-lg transition-all">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-slate-500 text-xs font-semibold uppercase tracking-wider mb-1">Assigned Cases</p>
              <p className="text-3xl font-extrabold text-slate-900">{assignedReports}</p>
              <p className="text-blue-600 text-xs mt-2 font-bold">Under Management</p>
            </div>
            <div className="w-12 h-12 bg-blue-100 rounded-xl flex items-center justify-center">
              <ClipboardList className="w-6 h-6 text-blue-600" />
            </div>
          </div>
        </Card>

        <Card className="bg-white border-sky-100/60 shadow-md p-5 rounded-2xl hover:shadow-lg transition-all">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-slate-500 text-xs font-semibold uppercase tracking-wider mb-1">Pending Reports</p>
              <p className="text-3xl font-extrabold text-slate-900">{pendingReports}</p>
              <p className="text-sky-600 text-xs mt-2 font-bold">Awaiting Assignment</p>
            </div>
            <div className="w-12 h-12 bg-sky-100 rounded-xl flex items-center justify-center">
              <Activity className="w-6 h-6 text-sky-600" />
            </div>
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column */}
        <div className="lg:col-span-2 space-y-6">
          {/* Live Incident Feed (Scrollable, Prioritized, Filterable) */}
          <Card className="bg-white border-sky-100/60 shadow-md p-6 rounded-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-rose-100 rounded-xl flex items-center justify-center">
                  <AlertCircle className="w-5 h-5 text-rose-600" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">Incident Feed</h2>
                  <p className="text-xs text-slate-500">Prioritized & Filtered Feed</p>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="flex items-center space-x-1.5 bg-sky-50 border border-sky-200 px-3 py-1.5 rounded-xl">
                  <Filter className="w-3.5 h-3.5 text-sky-600" />
                  <select
                    value={feedStatusFilter}
                    onChange={(e) => setFeedStatusFilter(e.target.value as FeedStatusFilter)}
                    className="bg-transparent text-xs font-semibold text-sky-900 focus:outline-none cursor-pointer capitalize"
                  >
                    <option value="all">All Status</option>
                    <option value="pending">Pending</option>
                    <option value="assigned">Assigned</option>
                    <option value="resolved">Resolved</option>
                  </select>
                </div>

                <Badge className="bg-rose-100 text-rose-700 border-rose-200 font-bold px-3 py-1">
                  <div className="w-2 h-2 bg-rose-600 rounded-full animate-pulse mr-1.5"></div>
                  {activeIncidents.length} Active
                </Badge>
              </div>
            </div>

            <div className="space-y-3 max-h-[500px] overflow-y-auto pr-2">
              {prioritizedAndFilteredIncidents.map((incident) => (
                <IncidentCard
                  key={incident.id}
                  incident={incident}
                  onStatusChange={(incidentId, newStatus) => updateIncidentStatus(incidentId, newStatus)}
                />
              ))}
              {!loading && !error && prioritizedAndFilteredIncidents.length === 0 && (
                <p className="py-6 text-center text-sm text-slate-400">No incident reports found for this filter.</p>
              )}
            </div>
          </Card>

          {/* Incident locations */}
          <Card className="bg-white border-sky-100/60 shadow-md p-6 rounded-2xl">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 bg-sky-100 rounded-xl flex items-center justify-center">
                <MapPin className="w-5 h-5 text-sky-700" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Incident Locations</h2>
                <p className="text-xs text-slate-500">Location details from incident reports</p>
              </div>
            </div>
            <div className="space-y-3">
              {activeIncidents.slice(0, 5).map((incident: Incident) => (
                <div key={incident.id} className="flex items-center justify-between rounded-xl border border-sky-100 bg-sky-50/40 p-3.5">
                  <div className="flex items-start gap-3 min-w-0">
                    <MapPin className="mt-0.5 h-4 w-4 text-sky-600 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900">{incident.type}</p>
                      <p className="text-xs text-slate-600">
                        {incident.building}{incident.location !== '—' ? `, ${incident.location}` : ''}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
              {!loading && !error && activeIncidents.length === 0 && (
                <p className="py-6 text-center text-sm text-slate-400">No active incidents to locate.</p>
              )}
            </div>
          </Card>

          {/* System Analytics */}
          <Card className="bg-white border-sky-100/60 shadow-md p-6 rounded-2xl">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 bg-sky-100 rounded-xl flex items-center justify-center">
                <TrendingUp className="w-5 h-5 text-sky-700" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">System Analytics</h2>
                <p className="text-xs text-slate-500">Incident trends and statistics</p>
              </div>
            </div>

            <div>
              <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider mb-3">Daily Incident Count</h3>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={dailyIncidents}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="day" stroke="#94a3b8" style={{ fontSize: '12px' }} />
                  <YAxis stroke="#94a3b8" style={{ fontSize: '12px' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#ffffff',
                      border: '1px solid #e2e8f0',
                      borderRadius: '12px',
                      boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'
                    }}
                    labelStyle={{ color: '#0f172a', fontWeight: 'bold' }}
                  />
                  <Bar dataKey="count" fill="#0284c7" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Common Incidents */}
            <div className="mt-6 pt-6 border-t border-slate-100">
              <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider mb-3">Common Medical Incidents</h3>
              <div className="space-y-3">
                {incidentTypeCounts.map((item: { type: string; count: number }) => (
                  <div key={item.type} className="flex items-center gap-3">
                    <div className="flex-1 flex items-center gap-3">
                      <span className="text-sm font-medium text-slate-700 w-32 truncate">{item.type}</span>
                      <div className="flex-1 bg-slate-100 rounded-full h-2.5 overflow-hidden">
                        <div
                          className="bg-sky-500 h-2.5 rounded-full transition-all"
                          style={{ width: `${Math.min((item.count / Math.max(incidents.length, 1)) * 100, 100)}%` }}
                        ></div>
                      </div>
                      {!loading && !error && incidentTypeCounts.length === 0 && (
                        <p className="text-xs text-slate-400">No incident statistics available.</p>
                      )}
                    </div>
                    <span className="text-sm font-bold text-slate-900 w-8 text-right">{item.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </Card>
        </div>

        {/* Right Column */}
        <div className="space-y-6">
          {/* Responder Management - Filtered to Available Only */}
          <Card className="bg-white border-sky-100/60 shadow-md p-6 rounded-2xl">
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-emerald-100 rounded-xl flex items-center justify-center">
                  <Users className="w-5 h-5 text-emerald-600" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">Available Responders</h2>
                  <p className="text-xs text-slate-500">Medical response team ready</p>
                </div>
              </div>
              <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 font-bold px-2.5 py-0.5">
                {availableResponders.length} Available
              </Badge>
            </div>
            <div className="space-y-3 max-h-[400px] overflow-y-auto pr-2">
              {availableResponders.map((responder: any) => (
                <ResponderCard
                  key={responder.id}
                  responder={responder}
                />
              ))}
              {!loading && !error && availableResponders.length === 0 && (
                <p className="py-4 text-center text-xs text-slate-400">No available responders found.</p>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}