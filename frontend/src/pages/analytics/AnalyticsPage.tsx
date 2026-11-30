import { useAnalytics } from '../../hooks/useAnalytics';
import { useLiveRefresh } from '../../hooks/useLiveRefresh';

export default function AnalyticsPage() {
  const { stats, loading, error, fetchDashboardStats } = useAnalytics();
  useLiveRefresh(fetchDashboardStats);
  if (loading) {
    return (
      <div role="status" className="mx-auto max-w-5xl p-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-28 rounded-2xl border border-ink-200 bg-white p-6 shadow-sm animate-pulse" />
          ))}
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="mx-auto max-w-5xl p-6">
        <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-red-800">
          <p className="text-sm font-medium">{error}</p>
          <button
            className="mt-3 rounded-lg bg-primary-700 px-4 py-2 text-sm font-semibold text-white hover:bg-primary-800"
            onClick={() => void fetchDashboardStats()}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink-900">Your exam analytics</h1>
        <p className="mt-1 text-sm text-ink-600">
          Scores include completed multiple-choice exams, topic exams and published teacher grades. Exams with written answers await a final teacher grade. A grade of 60% or higher passes.
        </p>
      </header>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-ink-200 bg-white p-6 shadow-sm">
          <dt className="text-xs font-medium uppercase tracking-wider text-ink-500">Enrolled courses</dt>
          <dd className="mt-2 font-display text-2xl font-bold text-ink-900">{stats?.coursesEnrolled ?? '—'}</dd>
        </div>
        <div className="rounded-2xl border border-ink-200 bg-white p-6 shadow-sm">
          <dt className="text-xs font-medium uppercase tracking-wider text-ink-500">Completed exams</dt>
          <dd className="mt-2 font-display text-2xl font-bold text-ink-900">{stats?.quizzesCompleted ?? '—'}</dd>
        </div>
        <div className="rounded-2xl border border-ink-200 bg-white p-6 shadow-sm">
          <dt className="text-xs font-medium uppercase tracking-wider text-ink-500">Released average score</dt>
          <dd className="mt-2 font-display text-2xl font-bold text-ink-900">{stats?.averageScore != null ? `${stats.averageScore}%` : 'No released results'}</dd>
        </div>
        <div className="rounded-2xl border border-ink-200 bg-white p-6 shadow-sm">
          <dt className="text-xs font-medium uppercase tracking-wider text-ink-500">Pass rate</dt>
          <dd className="mt-2 font-display text-2xl font-bold text-ink-900">{stats?.passRate != null ? `${stats.passRate}%` : 'No released results'}</dd>
        </div>
      </dl>
      {!!stats?.pendingReviews && (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-medium text-amber-900">
          {stats.pendingReviews} result(s) pending teacher review.
        </p>
      )}
    </main>
  );
}
