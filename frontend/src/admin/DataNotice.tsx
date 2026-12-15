interface DataNoticeProps {
  loading: boolean;
  error: string | null;
}

export function DataNotice({ loading, error }: DataNoticeProps) {
  if (!loading && !error) return null;

  return (
    <div
      role={error ? 'alert' : 'status'}
      className={`mb-5 rounded-xl border p-4 text-sm ${
        error
          ? 'border-amber-300 bg-amber-50 text-amber-900'
          : 'border-slate-200 bg-white text-slate-600'
      }`}
    >
      {error ?? 'Loading...'}
    </div>
  );
}
