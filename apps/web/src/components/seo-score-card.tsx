import type { SeoReport, SeoCheckStatus } from '@scribe/core';
import { Card } from './ui';

const STATUS_ORDER: Record<SeoCheckStatus, number> = { fail: 0, warn: 1, pass: 2 };

const STATUS_LABEL: Record<SeoCheckStatus, string> = {
  pass: 'pass',
  warn: 'fix',
  fail: 'fail',
};

const STATUS_COLOR: Record<SeoCheckStatus, string> = {
  pass: 'text-ok',
  warn: 'text-warn',
  fail: 'text-danger',
};

const VERDICT_LABEL: Record<SeoCheckStatus, string> = {
  pass: 'Strong',
  warn: 'Needs fixes',
  fail: 'Needs work',
};

const RING_COLOR: Record<SeoCheckStatus, string> = {
  pass: 'var(--color-ok)',
  warn: 'var(--color-warn)',
  fail: 'var(--color-danger)',
};

/**
 * Renders the advisory deterministic SEO report for an article. Surfaces the
 * score, verdict, and the failing/critical flags so a reviewer can triage at a
 * glance, then the full checklist. Display-only — it does not (and must not)
 * change the article's status or the human approval gate.
 */
export function SeoScoreCard({ report }: { report: SeoReport | null }) {
  if (!report) {
    return (
      <Card title="SEO score">
        <p className="text-sm text-muted">
          Not scored yet. Generate or save the draft to score it.
        </p>
      </Card>
    );
  }

  const checks = [...report.checks].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  const blockers = checks.filter((c) => c.status === 'fail').length;
  const fixes = checks.filter((c) => c.status === 'warn').length;
  const ringPct = Math.max(0, Math.min(100, Math.round(report.score)));
  const ringHex = RING_COLOR[report.verdict];

  return (
    <Card title="SEO score">
      <div className="flex items-center gap-4">
        <div
          role="img"
          aria-label={`SEO score ${report.score} out of 100`}
          className="flex size-[76px] shrink-0 items-center justify-center rounded-full"
          style={{
            background: `conic-gradient(${ringHex} 0 ${ringPct}%, var(--color-panel-2) ${ringPct}% 100%)`,
          }}
        >
          <div className="flex size-[62px] items-center justify-center rounded-full bg-panel font-mono text-[22px] font-medium text-fg">
            {report.score}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[15px] font-bold text-fg">{VERDICT_LABEL[report.verdict]}</div>
          <div className="mt-0.5 text-[13px] text-muted">
            {fixes} {fixes === 1 ? 'fix' : 'fixes'}, {blockers}{' '}
            {blockers === 1 ? 'blocker' : 'blockers'}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-caption">
            {report.wordCount.toLocaleString()} words · advisory
          </div>
        </div>
      </div>

      <ul className="mt-4 grid gap-2 border-t border-border pt-3.5">
        {checks.map((check) => (
          <li key={check.id} className="grid gap-0.5 text-[13px]">
            <div className="flex items-baseline justify-between gap-2.5">
              <span className="min-w-0 text-fg">
                {check.label}
                {check.critical ? (
                  <span className="ml-1.5 font-mono text-[11px] text-caption">(critical)</span>
                ) : null}
              </span>
              <span className={`shrink-0 font-mono text-xs ${STATUS_COLOR[check.status]}`}>
                {STATUS_LABEL[check.status]}
              </span>
            </div>
            {check.status !== 'pass' ? (
              <span className="text-xs leading-5 text-muted">{check.detail}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
