/**
 * Process-wide Prometheus metrics, no dependencies. Counters and histograms
 * are recorded in memory (they start from zero on restart, which Prometheus
 * handles); gauges that describe the database are computed at scrape time by
 * MetricsService.
 */

type Labels = Record<string, string>;

const key = (labels: Labels) =>
  Object.keys(labels)
    .sort()
    .map((k) => `${k}="${String(labels[k]).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`)
    .join(',');

class Counter {
  private readonly values = new Map<string, number>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  inc(labels: Labels = {}, by = 1) {
    const k = key(labels);
    this.values.set(k, (this.values.get(k) ?? 0) + by);
  }
  render(): string[] {
    const out = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [k, v] of this.values) out.push(`${this.name}${k ? `{${k}}` : ''} ${v}`);
    return out;
  }
}

class Gauge {
  private readonly values = new Map<string, number>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  add(labels: Labels, by: number) {
    const k = key(labels);
    this.values.set(k, (this.values.get(k) ?? 0) + by);
  }
  render(): string[] {
    const out = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`];
    for (const [k, v] of this.values) out.push(`${this.name}${k ? `{${k}}` : ''} ${v}`);
    return out;
  }
}

class Histogram {
  private readonly series = new Map<string, { labels: Labels; buckets: number[]; sum: number; count: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
    readonly bounds: number[],
  ) {}
  observe(labels: Labels, value: number) {
    const k = key(labels);
    let s = this.series.get(k);
    if (!s) this.series.set(k, (s = { labels, buckets: this.bounds.map(() => 0), sum: 0, count: 0 }));
    this.bounds.forEach((b, i) => {
      if (value <= b) s!.buckets[i]++;
    });
    s.sum += value;
    s.count++;
  }
  render(): string[] {
    const out = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const s of this.series.values()) {
      this.bounds.forEach((b, i) => out.push(`${this.name}_bucket{${key({ ...s.labels, le: String(b) })}} ${s.buckets[i]}`));
      out.push(`${this.name}_bucket{${key({ ...s.labels, le: '+Inf' })}} ${s.count}`);
      const k = key(s.labels);
      out.push(`${this.name}_sum${k ? `{${k}}` : ''} ${s.sum}`, `${this.name}_count${k ? `{${k}}` : ''} ${s.count}`);
    }
    return out;
  }
}

export const metrics = {
  aiRequests: new Counter('chathound_ai_requests_total', 'Model API calls by provider kind, purpose (chat or embed) and outcome'),
  aiDuration: new Histogram('chathound_ai_request_duration_seconds', 'Model API call latency', [0.25, 0.5, 1, 2, 5, 10, 20, 40, 80]),
  emailSent: new Counter('chathound_email_sent_total', 'Outgoing replies by email, by outcome (sent, retry, failed)'),
  jobsProcessed: new Counter('chathound_jobs_processed_total', 'Background jobs run, by type and outcome (succeeded, retry, failed)'),
  sseConnections: new Gauge('chathound_sse_connections', 'Open live-update connections (agent console, widget)'),

  render(): string[] {
    return [this.aiRequests, this.aiDuration, this.emailSent, this.jobsProcessed, this.sseConnections].flatMap((m) => m.render());
  },

  /** Times an async call into the AI metrics. */
  async timeAi<T>(kind: string, purpose: string, fn: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      const r = await fn();
      this.aiRequests.inc({ kind, purpose, outcome: 'ok' });
      return r;
    } catch (e) {
      this.aiRequests.inc({ kind, purpose, outcome: 'error' });
      throw e;
    } finally {
      this.aiDuration.observe({ kind, purpose }, (performance.now() - started) / 1000);
    }
  },
};
