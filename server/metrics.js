// Reliability numbers from the jobs table: latency percentiles and failure rates.
// Exposed at GET /api/metrics so the quality bar (p50/p95, failure rate) is measured, not guessed.

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

export function summarizeJobs(jobs) {
  const slots = jobs.flatMap((j) => Object.values(j.results || {}).filter((r) => ['succeeded', 'failed'].includes(r.status)));
  const optionMs = slots.map((r) => r.ms).filter((ms) => Number.isFinite(ms));
  const byStatus = {};
  for (const j of jobs) byStatus[j.status] = (byStatus[j.status] || 0) + 1;
  // Latency is how long a job took to finish. A cancelled job stopped early and an interrupted one stopped when the
  // server did, so their times say nothing about it.
  const finished = jobs.filter((j) => ['succeeded', 'partial', 'failed'].includes(j.status)).map((j) => j.ms);
  const failedOptions = slots.filter((r) => r.status === 'failed').length;
  const retried = slots.filter((r) => r.attempts > 1).length;
  return {
    jobs: { total: jobs.length, byStatus, p50Ms: percentile(finished, 50), p95Ms: percentile(finished, 95) },
    options: {
      total: slots.length,
      failureRate: slots.length ? Number((failedOptions / slots.length).toFixed(4)) : null,
      retryRate: slots.length ? Number((retried / slots.length).toFixed(4)) : null,
      p50Ms: percentile(optionMs, 50),
      p95Ms: percentile(optionMs, 95)
    }
  };
}
