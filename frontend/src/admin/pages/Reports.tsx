import { useCallback, useEffect, useMemo, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import { Card } from '../components/ui/card';
import { DataNotice } from '../DataNotice';
import { fetchIncidentsForReport } from '../api';
import { formatReportDateTime } from '../dateTime';
import type { Incident } from '../data/mockData';
import {
  MONTH_NAMES,
  buildReportStats,
  incidentPlace,
  incidentsInPeriod,
  manilaParts,
  periodLabel,
  periodRange,
  previousPeriod,
  topRows,
  type CountRow,
  type ReportPeriod,
} from '../reportStats';
import { friendlyError } from '../../connection';

const FIRST_YEAR = 2025;
const MAX_ROWS = 10;
const STATUS_LABELS = { pending: 'Pending', assigned: 'Assigned', resolved: 'Resolved' } as const;

const selectClass =
  'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-medium focus:outline-none focus:border-blue-600 cursor-pointer';

interface LoadedReport {
  period: ReportPeriod;
  incidents: Incident[];
  previousTotal: number;
  generatedAt: Date;
}

function StatTile({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <p className="text-xs font-semibold text-slate-600">{label}</p>
      <p className="text-2xl font-extrabold text-slate-900">{value}</p>
      {note && <p className="text-xs text-slate-600">{note}</p>}
    </div>
  );
}

/** Upright bars for each day or month. Each count is printed above its bar. */
function TrendChart({ rows }: { rows: CountRow[] }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <div className="flex h-44 items-end gap-0.5 border-b border-slate-300">
      {rows.map((row) => (
        <div
          key={row.label}
          title={`${row.label}: ${row.count}`}
          className="flex h-full min-w-0 flex-1 flex-col items-center justify-end"
        >
          <span className="text-[10px] font-semibold text-slate-700">{row.count || ''}</span>
          <div
            className="report-bar w-full max-w-10 rounded-t bg-sky-600"
            style={{ height: `${(row.count / max) * 85}%` }}
          />
        </div>
      ))}
    </div>
  );
}

function TrendLabels({ rows }: { rows: CountRow[] }) {
  return (
    <div className="mt-1 flex gap-0.5">
      {rows.map((row) => (
        <span key={row.label} className="min-w-0 flex-1 text-center text-[10px] text-slate-600">
          {row.label}
        </span>
      ))}
    </div>
  );
}

function CountTable({ title, rows, total }: { title: string; rows: CountRow[]; total: number }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <section className="break-inside-avoid">
      <h3 className="mb-2 text-sm font-bold text-slate-900">{title}</h3>
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-slate-300 text-left text-xs text-slate-600">
            <th className="w-[45%] py-1 font-semibold">Name</th>
            <th className="py-1 font-semibold" aria-label="Bar" />
            <th className="w-14 py-1 text-right font-semibold">Count</th>
            <th className="w-14 py-1 text-right font-semibold">Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-b border-slate-100">
              <td className="break-words py-1.5 pr-2 text-slate-800">{row.label}</td>
              <td className="py-1.5">
                <div
                  className="report-bar h-2.5 rounded-r bg-sky-600"
                  style={{ width: `${(row.count / max) * 100}%` }}
                />
              </td>
              <td className="py-1.5 text-right font-bold text-slate-900">{row.count}</td>
              <td className="py-1.5 text-right text-slate-700">
                {total ? Math.round((row.count / total) * 100) : 0}%
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function Reports() {
  const [today] = useState(() => manilaParts(Date.now()));
  const [kind, setKind] = useState<'monthly' | 'yearly'>('monthly');
  const [year, setYear] = useState(today.year);
  const [month, setMonth] = useState(today.month);
  const [includeList, setIncludeList] = useState(true);
  const [report, setReport] = useState<LoadedReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const period: ReportPeriod = useMemo(
    () => ({ year, month: kind === 'monthly' ? month : null }),
    [kind, year, month]
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      setReport(null);
      const before = previousPeriod(period);
      try {
        const rows = await fetchIncidentsForReport(
          periodRange(before).startMs,
          periodRange(period).endMs,
          signal
        );
        if (signal?.aborted) return;
        setReport({
          period,
          incidents: incidentsInPeriod(rows, period),
          previousTotal: incidentsInPeriod(rows, before).length,
          generatedAt: new Date(),
        });
      } catch (loadError) {
        if (signal?.aborted) return;
        setError(friendlyError(loadError, 'Could not load the report. Try again.'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [period]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const stats = useMemo(
    () => (report ? buildReportStats(report.incidents, report.period) : null),
    [report]
  );

  // The browser suggests the page title as the file name for "Save as PDF".
  const print = () => {
    if (!report) return;
    const title = document.title;
    document.title = `SAFE incident report - ${periodLabel(report.period)}`;
    window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
    window.print();
  };

  const years = Array.from(
    { length: Math.max(1, today.year - FIRST_YEAR + 1) },
    (_, index) => today.year - index
  );
  const lastMonth = year === today.year ? today.month : 12;
  const inProgress = Boolean(report && report.generatedAt.getTime() < periodRange(report.period).endMs);
  const isMonthly = report?.period.month != null;

  return (
    <div className="space-y-6 print:space-y-0">
      <div className="print:hidden">
        <DataNotice loading={loading} error={error} />
      </div>

      <div className="print:hidden flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white/40 backdrop-blur-sm p-5 rounded-2xl border border-sky-100 shadow-sm">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 mb-1">Reports</h1>
          <p className="text-slate-700 text-sm font-semibold">
            Incident statistics by month or year, ready to print or save as PDF
          </p>
        </div>
        <button
          type="button"
          onClick={print}
          disabled={!report}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold text-xs transition-all shadow-md w-fit cursor-pointer"
        >
          <Printer className="w-4 h-4" />
          Print report
        </button>
      </div>

      <Card className="print:hidden bg-white border-sky-100/60 shadow-md p-4 rounded-2xl">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Report type"
            value={kind}
            onChange={(event) => setKind(event.target.value as 'monthly' | 'yearly')}
            className={selectClass}
          >
            <option value="monthly">Monthly report</option>
            <option value="yearly">Yearly statistics</option>
          </select>
          {kind === 'monthly' && (
            <select
              aria-label="Month"
              value={month}
              onChange={(event) => setMonth(Number(event.target.value))}
              className={selectClass}
            >
              {MONTH_NAMES.slice(0, lastMonth).map((name, index) => (
                <option key={name} value={index + 1}>{name}</option>
              ))}
            </select>
          )}
          <select
            aria-label="Year"
            value={year}
            onChange={(event) => {
              const nextYear = Number(event.target.value);
              setYear(nextYear);
              if (nextYear === today.year) setMonth((current) => Math.min(current, today.month));
            }}
            className={selectClass}
          >
            {years.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
          {kind === 'monthly' && (
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={includeList}
                onChange={(event) => setIncludeList(event.target.checked)}
              />
              Include the list of incidents
            </label>
          )}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="ml-auto flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </Card>

      {report && stats && (
        <article className="mx-auto max-w-4xl space-y-6 rounded-2xl border border-slate-200 bg-white p-8 text-slate-800 shadow-md print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
          <header className="flex items-center gap-4 border-b-2 border-slate-800 pb-4">
            <img src="/safe-logo.png" alt="SAFE logo" className="h-16 w-16 object-contain" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-slate-600">
                University of Science and Technology of Southern Philippines, Cagayan de Oro
              </p>
              <h2 className="text-xl font-extrabold text-slate-900">
                {isMonthly ? 'Monthly Incident Report' : 'Yearly Incident Statistics'}: {periodLabel(report.period)}
              </h2>
              <p className="text-xs text-slate-600">
                Generated {formatReportDateTime(report.generatedAt)}
                {inProgress ? `. This ${isMonthly ? 'month' : 'year'} is not over yet, so the numbers may still change.` : ''}
              </p>
            </div>
          </header>

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 print:grid-cols-4">
            <StatTile
              label="Total incidents"
              value={stats.total}
              note={`${periodLabel(previousPeriod(report.period))}: ${report.previousTotal}`}
            />
            <StatTile
              label="Resolved"
              value={stats.resolved}
              note={stats.resolvedPercent === null ? undefined : `${stats.resolvedPercent}% of total`}
            />
            <StatTile label="Assigned" value={stats.assigned} note="Being handled" />
            <StatTile label="Pending" value={stats.pending} note="Not yet assigned" />
          </section>

          {stats.total === 0 ? (
            <p className="py-8 text-center text-sm text-slate-600">
              No incidents were reported in {periodLabel(report.period)}.
            </p>
          ) : (
            <>
              <section className="break-inside-avoid">
                <h3 className="mb-2 text-sm font-bold text-slate-900">
                  Incidents per {isMonthly ? 'day' : 'month'}
                </h3>
                <TrendChart rows={stats.trend} />
                <TrendLabels rows={stats.trend} />
              </section>
              <CountTable title="Incidents by type" rows={topRows(stats.byType, MAX_ROWS)} total={stats.total} />
              <CountTable title="Incidents by location" rows={topRows(stats.byLocation, MAX_ROWS)} total={stats.total} />
              <CountTable title="Incidents by time of day" rows={stats.byTimeOfDay} total={stats.total} />

              {isMonthly && includeList && (
                <section>
                  <h3 className="mb-2 text-sm font-bold text-slate-900">List of incidents</h3>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-300 text-left text-slate-600">
                        <th className="py-1 pr-2 font-semibold">ID</th>
                        <th className="py-1 pr-2 font-semibold">Reported</th>
                        <th className="py-1 pr-2 font-semibold">Type</th>
                        <th className="py-1 pr-2 font-semibold">Location</th>
                        <th className="py-1 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.incidents.map((incident) => (
                        <tr key={incident.id} className="break-inside-avoid border-b border-slate-100 align-top">
                          <td className="py-1 pr-2">#{incident.id}</td>
                          <td className="whitespace-nowrap py-1 pr-2">{formatReportDateTime(incident.reportedAt)}</td>
                          <td className="py-1 pr-2">{incident.type}</td>
                          <td className="break-words py-1 pr-2">{incidentPlace(incident)}</td>
                          <td className="py-1">{STATUS_LABELS[incident.status]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}
            </>
          )}
        </article>
      )}
    </div>
  );
}
