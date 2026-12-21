import { useState, useMemo, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search, Filter, Download, FileText, Printer } from 'lucide-react';
import { Card } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { ReporterPhone, formatPhone } from '../components/ReporterPhone';
import { DataNotice } from '../DataNotice';
import { useSharedAdminData } from '../context/AdminDataContext';
import { mapDbStatusToUi } from '../data/liveData';
import { formatReportDate, formatReportDateTime, formatReportTime } from '../dateTime';

const FLOOR_NOT_GIVEN = 'Floor not specified';

/** The floor named in a reported location, e.g. "Building 23, 3rd Floor" gives "3rd Floor". */
function floorFromLocation(location: unknown): string {
  const match = String(location ?? '').match(/\b(?:(?:ground|\d+(?:st|nd|rd|th))\s+floor|floor\s+\d+)\b/i);
  return match ? match[0] : FLOOR_NOT_GIVEN;
}

export function IncidentLogs() {
  const { incidents, logs, loading, error } = useSharedAdminData();
  const [searchParams] = useSearchParams();
  const urlSearchTerm = searchParams.get('q') || '';
  const [searchTerm, setSearchTerm] = useState(urlSearchTerm);
  // A search from the header bar arrives as ?q=...
  useEffect(() => {
    setSearchTerm(urlSearchTerm);
  }, [urlSearchTerm]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const dataSource = useMemo(() => {
    const logByIncidentKey = new Map<string, any>();
    for (const logItem of logs || []) {
      const rawLog = logItem as Record<string, any>;
      const logKey = String(rawLog?.incidentId ?? rawLog?.incident_id ?? '').trim();
      if (logKey && !logByIncidentKey.has(logKey)) {
        logByIncidentKey.set(logKey, rawLog);
      }
    }

    return (incidents || []).map((inc: any, index: number) => {
      const incidentId = inc?.id ?? inc?.incident_id ?? index + 1;
      const incidentKey = String(incidentId).trim();
      const matchingLog =
        logByIncidentKey.get(incidentKey) ??
        (logs || []).find((logItem: any) => String((logItem as Record<string, any>)?.id ?? '') === incidentKey);

      const rawStatus = inc?.status ?? matchingLog?.status ?? 'PENDING';
      const normalizedStatus = mapDbStatusToUi(rawStatus).toUpperCase();

      const incidentType =
        inc?.type ||
        inc?.incident_name ||
        inc?.incident_types?.incident_name ||
        matchingLog?.type ||
        'Medical Emergency';

      // Show the reporter's name; the username goes underneath when there is one.
      const reporterUsername = String(inc?.reporterUsername || '').trim();
      const reporter =
        inc?.reporterName ||
        inc?.reporterUsername ||
        inc?.users?.username ||
        inc?.username ||
        inc?.user_name ||
        matchingLog?.reporterUsername ||
        matchingLog?.username ||
        matchingLog?.reporter ||
        'anonymous';

      const timestamp =
        inc?.reportedAt ||
        inc?.reported_at ||
        inc?.created_at ||
        matchingLog?.timestamp ||
        matchingLog?.time ||
        matchingLog?.action_time ||
        matchingLog?.date ||
        'Today';

      const building = inc?.building || matchingLog?.building || 'Main Campus';
      const floor =
        inc?.floor ||
        inc?.location ||
        inc?.location_description ||
        matchingLog?.floor ||
        floorFromLocation(building);
      const assignedResponder = inc?.assignedResponder || '—';
      const priority =
        inc?.severity ||
        inc?.priority ||
        inc?.priority_level ||
        matchingLog?.priority ||
        'urgent';

      return {
        id: inc?.incident_id ?? inc?.id ?? matchingLog?.id ?? index + 1,
        incidentId,
        type: incidentType,
        action: matchingLog?.action || `Reported ${incidentType}`,
        reporter,
        reporterPhone: formatPhone(inc?.reporterPhone),
        reporterUsername: reporterUsername && reporterUsername !== reporter ? reporterUsername : '',
        timestamp,
        building,
        floor,
        assignedResponder,
        status: normalizedStatus,
        priority,
      };
    });
  }, [incidents, logs]);

  const filteredLogs = useMemo(() => {
    const searchedAndFiltered = dataSource.filter((item: any) => {
      const idStr = String(item.incidentId || '');
      const typeStr = String(item.type || '');
      const reporterStr = String(item.reporter || '');
      const buildingStr = String(item.building || '');
      const assignedResponderStr = String(item.assignedResponder || '');
      const statusStr = String(item.status || '');

      const matchesSearch =
        idStr.toLowerCase().includes(searchTerm.toLowerCase()) ||
        typeStr.toLowerCase().includes(searchTerm.toLowerCase()) ||
        reporterStr.toLowerCase().includes(searchTerm.toLowerCase()) ||
        buildingStr.toLowerCase().includes(searchTerm.toLowerCase()) ||
        assignedResponderStr.toLowerCase().includes(searchTerm.toLowerCase()) ||
        statusStr.toLowerCase().includes(searchTerm.toLowerCase());

      const matchesStatus =
        statusFilter === 'ALL' || statusStr.toUpperCase() === statusFilter.toUpperCase();

      return matchesSearch && matchesStatus;
    });

    const isStrictlyCritical = (inc: any) => {
      const p = (inc.priority || '').toLowerCase();
      const t = (inc.type || '').toLowerCase();
      return p === 'critical' || t.includes('critical');
    };

    const isHighOrUrgent = (inc: any) => {
      const p = (inc.priority || '').toLowerCase();
      const t = (inc.type || '').toLowerCase();
      return p === 'urgent' || p === 'high' || t.includes('urgent') || t.includes('severe');
    };

    const strictCriticalList = searchedAndFiltered.filter(isStrictlyCritical);
    const urgentOrHighList = searchedAndFiltered.filter(
      (inc: any) => !isStrictlyCritical(inc) && isHighOrUrgent(inc)
    );
    const lowList = searchedAndFiltered.filter(
      (inc: any) => !isStrictlyCritical(inc) && !isHighOrUrgent(inc)
    );

    const criticalList = [...strictCriticalList, ...urgentOrHighList];

    const result: any[] = [];
    let critIndex = 0;
    let lowIndex = 0;

    while (critIndex < criticalList.length || lowIndex < lowList.length) {
      const criticalChunk = criticalList.slice(critIndex, critIndex + 5);
      if (criticalChunk.length > 0) {
        result.push(...criticalChunk);
        critIndex += criticalChunk.length;
      }

      if (lowIndex < lowList.length) {
        result.push(lowList[lowIndex]);
        lowIndex += 1;
      } else if (criticalChunk.length === 0) {
        break;
      }
    }

    return result;
  }, [dataSource, searchTerm, statusFilter]);

  const totalIncidents = incidents.length;
  const resolvedIncidents = incidents.filter((i: any) => mapDbStatusToUi(i.status) === 'resolved').length;

  const mostCommonType = useMemo(() => {
    if (!incidents.length) return 'None';
    const counts: Record<string, number> = {};
    incidents.forEach((inc: any) => {
      const typeName = inc.type || 'Emergency Report';
      counts[typeName] = (counts[typeName] || 0) + 1;
    });
    return Object.keys(counts).reduce((a, b) => (counts[a] > counts[b] ? a : b), 'None');
  }, [incidents]);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  const handleDownloadPdf = async () => {
    if (!filteredLogs.length) return;
    setExporting(true);
    setExportError('');
    try {
      // Loaded on the first download, so the page itself stays light.
      const { buildIncidentLogsPdf } = await import('../incidentLogsPdf');
      const now = new Date();
      const filters = [
        statusFilter === 'ALL' ? 'All statuses.' : `Status: ${statusFilter.toLowerCase()}.`,
        searchTerm.trim() ? `Search: "${searchTerm.trim()}".` : '',
      ].filter(Boolean).join(' ');
      const pdf = buildIncidentLogsPdf(
        filteredLogs.map((item: any) => ({
          id: `#${item.incidentId}`,
          type: String(item.type),
          reporter: String(item.reporter),
          phone: String(item.reporterPhone || ''),
          reported: formatReportDateTime(item.timestamp) ?? String(item.timestamp),
          location: `${item.building} ${item.floor}`,
          responder: String(item.assignedResponder),
          status: `${item.status.slice(0, 1)}${item.status.slice(1).toLowerCase()}`,
        })),
        { generated: formatReportDateTime(now) ?? '', filters }
      );
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(now);
      pdf.save(`incident_logs_${day}.pdf`);
    } catch (downloadError) {
      console.error('Could not create the incident logs PDF:', downloadError);
      setExportError('Could not create the PDF. Refresh the page and try again.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <DataNotice loading={loading} error={error} />
      {exportError && <DataNotice loading={false} error={exportError} />}

      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white/40 backdrop-blur-sm p-5 rounded-2xl border border-sky-100 shadow-sm">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 mb-1">Incident Logs & Records</h1>
          <p className="text-slate-700 text-sm font-semibold">
            Detailed tracking of reporters, occurrence times, and location logs
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/reports"
          className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-xl font-bold text-xs transition-all shadow-md w-fit"
        >
          <Printer className="w-4 h-4" />
          Print Reports
        </Link>
        <button
          onClick={() => void handleDownloadPdf()}
          disabled={!filteredLogs.length || exporting}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold text-xs transition-all shadow-md w-fit cursor-pointer"
        >
          <Download className="w-4 h-4" />
          {exporting ? 'Creating PDF...' : 'Download PDF'}
        </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <Card className="bg-white border-sky-100/60 shadow-md p-4 rounded-2xl">
        <div className="flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="relative flex-1 w-full">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search by ID, type, reporter, or building..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-4 py-2 text-sm text-slate-900 font-medium placeholder-slate-400 focus:outline-none focus:border-blue-600 transition-all"
            />
          </div>
          <div className="flex items-center gap-2 w-full md:w-auto">
            <Filter className="w-4 h-4 text-slate-500" />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-medium focus:outline-none focus:border-blue-600 w-full md:w-auto cursor-pointer"
            >
              <option value="ALL">All Status</option>
              <option value="PENDING">Pending</option>
              <option value="ASSIGNED">Assigned</option>
              <option value="RESOLVED">Resolved</option>
            </select>
          </div>
        </div>
      </Card>

      {/* Analytics Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="bg-white border-sky-100/60 shadow-md p-5 rounded-2xl">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
            Total Incidents
          </p>
          <p className="text-2xl font-extrabold text-slate-900">{totalIncidents}</p>
          <p className="text-xs text-slate-400 mt-2 font-medium">All time logs</p>
        </Card>

        <Card className="bg-white border-emerald-200 shadow-md p-5 rounded-2xl">
          <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider mb-1">
            Resolved Incidents
          </p>
          <p className="text-2xl font-extrabold text-emerald-600">{resolvedIncidents}</p>
          <p className="text-xs text-slate-400 mt-2 font-medium">Successfully closed</p>
        </Card>

        <Card className="bg-white border-sky-200 shadow-md p-5 rounded-2xl">
          <p className="text-xs font-semibold text-sky-800 uppercase tracking-wider mb-1">
            Most Common Type
          </p>
          <p className="text-lg font-extrabold text-slate-900 truncate">{mostCommonType}</p>
          <p className="text-xs text-slate-400 mt-2 font-medium">Based on active logs</p>
        </Card>
      </div>

      {/* Logs Table */}
      <Card className="bg-white border-sky-100/60 shadow-md rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50 text-xs font-bold text-slate-700 uppercase tracking-wider">
                <th className="px-6 py-4">Incident ID</th>
                <th className="px-6 py-4">Incident Type</th>
                <th className="px-6 py-4">Reporter</th>
                <th className="px-6 py-4">When It Happened</th>
                <th className="px-6 py-4">Building & Floor</th>
                <th className="px-6 py-4">Assigned Responder / Staff</th>
                <th className="px-6 py-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm text-slate-700">
              {filteredLogs.map((item: any, index: number) => {
                const statusStr = (item.status || 'PENDING').toUpperCase();
                const isResolved = statusStr === 'RESOLVED';
                const isPending = statusStr === 'PENDING';
                const isAssigned = statusStr === 'ASSIGNED';

                return (
                  <tr
                    key={`${item.incidentId}-${index}`}
                    className="hover:bg-slate-50/80 transition-colors"
                  >
                    <td className="px-6 py-4 font-mono text-xs text-blue-600 font-bold">
                      #{item.incidentId}
                    </td>
                    <td className="px-6 py-4 font-bold text-slate-900">{item.type}</td>
                    <td className="px-6 py-4 text-xs">
                      <div className="font-bold text-slate-900 text-sm">{item.reporter}</div>
                      {item.reporterUsername && (
                        <div className="text-blue-700 font-mono font-semibold">@{item.reporterUsername}</div>
                      )}
                      <ReporterPhone phone={item.reporterPhone} />
                    </td>
                    <td className="px-6 py-4 text-xs whitespace-nowrap font-medium">
                      {formatReportDate(item.timestamp) ? (
                        <>
                          <div className="font-bold text-slate-900 text-sm">{formatReportDate(item.timestamp)}</div>
                          <div className="text-slate-500 text-xs">{formatReportTime(item.timestamp)}</div>
                        </>
                      ) : (
                        item.timestamp
                      )}
                    </td>
                    <td className="px-6 py-4 text-slate-600 text-xs font-medium">
                      <div className="font-bold text-slate-900">{item.building}</div>
                      <div className="text-slate-500">{item.floor}</div>
                    </td>
                    <td className="px-6 py-4 text-slate-600 text-xs font-medium">
                      {item.assignedResponder}
                    </td>
                    <td className="px-6 py-4">
                      <Badge
                        className={
                          isResolved
                            ? 'bg-emerald-100 text-emerald-700 border-emerald-200 font-bold'
                            : isAssigned
                            ? 'bg-blue-100 text-blue-700 border-blue-200 font-bold'
                            : isPending
                            ? 'bg-sky-100 text-sky-800 border-sky-200 font-bold'
                            : 'bg-red-100 text-red-700 border-red-200 font-bold'
                        }
                      >
                        {statusStr}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
              {!loading && filteredLogs.length === 0 && (
                <tr className="hover:bg-transparent">
                  <td colSpan={7} className="py-12 text-center text-slate-500">
                    <FileText className="w-12 h-12 mx-auto mb-3 text-slate-400 stroke-1" />
                    <p className="text-base font-bold text-slate-900">No matching incident logs.</p>
                    <p className="text-xs text-slate-500 mt-1 font-medium">
                      New activity records will populate here automatically.
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}