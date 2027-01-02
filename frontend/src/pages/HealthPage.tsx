import React from 'react'
import type { HealthSnapshot } from '../types'
import { formatAge, formatTime } from '../api'
import { Card, EmptyState, KpiCard, SignalWave, StatusPill, statusToneForDelivery } from '../components/ui'

interface HealthPageProps {
  health: HealthSnapshot
  admin: boolean
  isStrictAdmin: boolean
  authEnabled: boolean
  live: boolean
  busy: boolean
  onToggleReceiver: () => void
  onGoToAdmin: () => void
  onOpenIncident: (incidentId: number) => void
}

export function HealthPage({ health, admin, isStrictAdmin, authEnabled, live, busy, onToggleReceiver, onGoToAdmin, onOpenIncident }: HealthPageProps) {
  const maxPending = health.maxPending || 5000
  const queuePct = Math.min(100, Math.round((health.waiting / Math.max(1, maxPending)) * 100))

  return (
    <div className="space-y-5 page-enter">
      {/* KPI telemetry strip */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard
          label="Worker"
          value={health.workerEnabled === false ? 'Paused' : 'Active'}
          sublabel={`Last ran ${formatTime(health.worker)}`}
          accentDot={health.workerEnabled === false ? 'amber' : 'green'}
          valueClass={health.workerEnabled === false ? 'text-[#B45309]' : 'text-[#15803D]'}
        />
        <KpiCard label="Heartbeat age" value={formatAge(health.lastRunAgeMs)} sublabel="worker loop" accentDot="teal" />
        <KpiCard label="Pending events" value={health.waiting} sublabel={`limit ${maxPending}`} accentDot={health.waiting > 0 ? 'amber' : 'neutral'} />
        <KpiCard label="Oldest pending" value={formatAge(health.oldestPendingMs)} sublabel="queue lag" accentDot="neutral" />
        <KpiCard label="Failed events" value={health.failed} sublabel="terminal retries" accentDot={health.failed > 0 ? 'red' : 'neutral'} valueClass={health.failed > 0 ? 'text-[#B91C1C]' : 'text-slate-900'} />
        <KpiCard label="Alerts queue" value={`${health.notificationsPending ?? 0} / ${health.notificationsFailed ?? 0}`} sublabel="pending / failed" accentDot={(health.notificationsFailed ?? 0) > 0 ? 'red' : 'neutral'} />
      </section>

      {/* Capacity & Controls bar */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-slate-900">Ingestion backpressure capacity</h3>
            <span className="text-xs text-slate-500 tabular-nums">{health.waiting} / {maxPending} ({queuePct}%)</span>
          </div>
          <SignalWave active={health.workerEnabled !== false} />
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div className={`h-full progress-animated transition-all duration-500 ${queuePct >= 80 ? 'bg-[#DC2626]' : queuePct >= 50 ? 'bg-[#D97706]' : 'bg-[#0F766E]'}`} style={{ width: `${Math.max(queuePct, health.waiting > 0 ? 4 : 0)}%` }} />
          </div>
          <p className="text-xs text-slate-600">
            Above {maxPending} pending events, new non-duplicate writes return <code className="rounded bg-slate-100 px-1 py-0.5">429 + Retry-After: 2</code>.
            {health.deviceRatePerSec && health.deviceRatePerSec > 0
              ? ` Per-device rate limit: ${health.deviceRatePerSec}/s.`
              : ' Per-device rate limit: disabled (0).'}
          </p>
        </Card>

        <Card className="p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-slate-900">Recovery & receiver controls</h3>
            <StatusPill label={health.receiver ? 'Receiver online' : 'Receiver paused'} tone={health.receiver ? 'green' : 'amber'} />
          </div>
          {admin && health.demo && (
            <button type="button" className="btn-secondary !min-h-[38px]" disabled={!live || busy} onClick={onToggleReceiver}>
              {health.receiver ? 'Pause demo inbox' : 'Restore demo inbox'}
            </button>
          )}
          {isStrictAdmin ? (
            <p className="text-xs text-slate-600">
              Failed-job recovery and device key management are in the{' '}
              <button type="button" className="font-semibold text-[#0F766E] hover:underline cursor-pointer" onClick={onGoToAdmin}>Admin</button> tab.
            </p>
          ) : (
            <p className="text-xs text-slate-600">
              {authEnabled
                ? 'Only administrators can inspect failed-job details or trigger manual retries.'
                : 'Failed-job recovery and device key management require protected mode (OPS_AUTH_ENABLED=true) signed in as admin.'}
            </p>
          )}
        </Card>
      </div>

      {/* Recent notifications table */}
      <Card className="overflow-hidden">
        <div className="border-b border-[#E2E8F0] px-4 py-3.5 sm:px-5">
          <h2 className="font-display text-base font-semibold text-slate-900">Recent notifications</h2>
          <p className="text-xs text-slate-500">Latest opening alert deliveries and retry attempts.</p>
        </div>
        {!health.deliveries.length ? (
          <div className="p-5"><EmptyState title="No notifications yet" /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                  <th className="px-5 py-2.5">Incident</th>
                  <th className="px-4 py-2.5">Recipient</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Attempts</th>
                  <th className="px-5 py-2.5">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {health.deliveries.map(n => (
                  <tr key={n.incident} className="hover:bg-slate-50/80">
                    <td className="px-5 py-3 font-medium tabular-nums">
                      <button type="button" className="font-semibold text-[#0F766E] hover:underline cursor-pointer" onClick={() => onOpenIncident(n.incident)}>
                        #{n.incident} →
                      </button>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{n.recipient}</td>
                    <td className="px-4 py-3"><StatusPill label={n.status} tone={statusToneForDelivery(n.status)} /></td>
                    <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">{n.attempts}</td>
                    <td className="px-5 py-3 text-xs text-[#B91C1C]">{n.error || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Demo inbox table */}
      {health.demo && (
        <Card className="overflow-hidden">
          <div className="border-b border-[#E2E8F0] px-4 py-3.5 sm:px-5">
            <h2 className="font-display text-base font-semibold text-slate-900">Demo inbox</h2>
            <p className="text-xs text-slate-500">Local MySQL inbox simulating external delivery when no webhook URL is configured.</p>
          </div>
          {!health.inbox || !health.inbox.length ? (
            <div className="p-5"><EmptyState title="No delivered inbox messages yet" /></div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                    <th className="px-5 py-2.5">Incident</th>
                    <th className="px-4 py-2.5">Recipient</th>
                    <th className="px-5 py-2.5 text-right">Delivered at</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] text-sm">
                  {health.inbox.map(m => (
                    <tr key={m.incident} className="hover:bg-slate-50/80">
                      <td className="px-5 py-3 font-medium tabular-nums">
                        <button type="button" className="font-semibold text-[#0F766E] hover:underline cursor-pointer" onClick={() => onOpenIncident(m.incident)}>
                          Incident #{m.incident} →
                        </button>
                      </td>
                      <td className="px-4 py-3 text-slate-700">{m.recipient}</td>
                      <td className="px-5 py-3 text-right text-xs text-[#15803D] font-medium tabular-nums">{formatTime(m.received)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
