// Formats 09171234567 as "0917 123 4567" (the spaces also keep the first 0 in Excel).
// Anything that cannot be part of a phone number is dropped.
export function formatPhone(value: unknown): string {
  const cleaned = String(value ?? '').replace(/[^\d+() -]/g, '').trim();
  if (!/\d/.test(cleaned)) return '';
  const mobile = /^(?:\+?63|0)?(9\d{2})(\d{3})(\d{4})$/.exec(cleaned.replace(/[() -]/g, ''));
  return mobile ? `0${mobile[1]} ${mobile[2]} ${mobile[3]}` : cleaned;
}

/** The reporter's number as a link that starts a call; shows `fallback` when there is none. */
export function ReporterPhone({
  phone,
  fallback = null,
}: {
  phone: unknown;
  fallback?: string | null;
}) {
  const formatted = formatPhone(phone);
  if (!formatted) return fallback ? <span>{fallback}</span> : null;
  return (
    <a
      href={`tel:${formatted.replace(/[^\d+]/g, '')}`}
      onClick={(event) => event.stopPropagation()}
      title="Call the reporter"
      className="font-semibold text-blue-700 hover:underline whitespace-nowrap"
    >
      {formatted}
    </a>
  );
}
