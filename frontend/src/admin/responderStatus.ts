export function formatResponderStatusLabel(status: string | null | undefined): string {
  const normalized = String(status ?? '').trim().toLowerCase();
  if (['available', 'on_duty'].includes(normalized)) return 'On Duty';
  if (['offline', 'off_duty', 'unavailable'].includes(normalized)) return 'Off Duty';
  if (['busy', 'assigned', 'responding', 'on-call'].includes(normalized)) return 'Busy';
  return normalized ? `${normalized[0].toUpperCase()}${normalized.slice(1)}` : 'Unknown';
}
