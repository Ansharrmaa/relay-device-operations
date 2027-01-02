import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './src/theme.css'
import type {
  AdminAuditRow,
  AdminMetrics,
  DeviceKeyMeta,
  FailedJobRow,
  IncidentRow,
  OverviewSnapshot,
  PageName,
  PageResult,
  RetryAuditRow,
  RuleRow,
  Session,
  TimeRangeKey
} from './src/types'
import {
  API_BASE,
  ROLE_PERMS,
  TIMEZONE,
  formatAge,
  formatDateTime,
  formatTime,
  request,
  setCsrfToken
} from './src/api'
import {
  isCriticalIncident,
  isValidTimeRange,
  notifyBrowser,
  playAlertChime
} from './src/utils'
import {
  Card,
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  NavIcon,
  StaleBanner,
  StatusPill,
  ToastContainer,
  type ToastItem
} from './src/components/ui'
import { CommandPalette } from './src/components/CommandPalette'
import { OverviewPage } from './src/pages/Overview'
import { DeviceDetailsPage } from './src/pages/DeviceDetails'
import { RulesPage } from './src/pages/Rules'
import { IncidentDetailsPage } from './src/pages/IncidentDetails'
import { EventsPage } from './src/pages/EventsPage'
import { HealthPage } from './src/pages/HealthPage'

function ProfileDialog({
  session,
  onClose,
  onLogout
}: {
  session: Session
  onClose: () => void
  onLogout: () => void
}) {
  const perms = ROLE_PERMS[session.role] || ROLE_PERMS.VIEWER
  return (
    <Card as="section" className="p-5 space-y-3 page-enter border-[#0F766E]/25">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E2E8F0] pb-3" aria-label="Account profile" role="region">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">Account / Profile</p>
          <h3 className="mt-0.5 font-display text-lg font-semibold text-slate-900 flex flex-wrap items-center gap-2">
            {session.enabled ? (session.username || 'Signed in') : 'Demo operator'}
            <StatusPill label={session.role} tone="teal" dot={false} />
          </h3>
        </div>
        <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={onClose}>
          Close profile
        </button>
      </div>
      <p className="text-xs text-slate-600">
        Mode: <b className="text-slate-900">{session.enabled ? 'Protected (BCrypt + CSRF + Session)' : 'Demo (local walkthrough)'}</b>
        {session.enabled && ' · Idle session timeout: 30 min'}
      </p>
      <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
        {perms.map(p => (
          <li key={p.label} className={p.allowed ? 'text-[#15803D] font-medium' : 'text-slate-400'}>
            <span className="mr-1.5 font-bold" aria-hidden="true">{p.allowed ? '✓' : '✕'}</span>
            {p.label}
          </li>
        ))}
      </ul>
      <p className="text-xs text-slate-500">
        Accounts are configured via environment variables in this deployment. Database-backed users, password updates, and SSO are planned for production.
      </p>
      {session.enabled && (
        <button type="button" className="btn-secondary !min-h-[36px] !text-xs" onClick={onLogout}>
          Sign out
        </button>
      )}
    </Card>
  )
}

function RecoveryPanel({
  receiver,
  live,
  tick,
  onChanged
}: {
  receiver: boolean
  live: boolean
  tick: number
  onChanged: () => void
}) {
  const [failedEvents, setFailedEvents] = useState<FailedJobRow[]>([])
  const [failedNotes, setFailedNotes] = useState<FailedJobRow[]>([])
  const [audit, setAudit] = useState<RetryAuditRow[]>([])
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [recError, setRecError] = useState('')
  const [recNotice, setRecNotice] = useState('')
  const [busyKey, setBusyKey] = useState('')

  async function loadAll() {
    try {
      const [ev, no, au] = await Promise.all([
        request<FailedJobRow[]>('/operations/failures/events?limit=25'),
        request<FailedJobRow[]>('/operations/failures/notifications?limit=25'),
        request<RetryAuditRow[]>('/operations/retries?limit=25')
      ])
      setFailedEvents(ev); setFailedNotes(no); setAudit(au); setRecError('')
    } catch (e) { setRecError((e as Error).message) }
  }

  useEffect(() => { loadAll() }, [tick])

  async function loadOlderAudit() {
    const last = audit.at(-1)
    if (!last) return
    try {
      const more = await request<RetryAuditRow[]>('/operations/retries?limit=25&before=' + last.id)
      if (more.length) setAudit(prev => [...prev, ...more])
    } catch (e) { setRecError((e as Error).message) }
  }

  async function retryJob(queue: 'events' | 'notifications', job: FailedJobRow) {
    const key = `${queue}:${job.id}`
    const reason = (reasons[key] || '').trim()
    if (!reason) { setRecError('Enter a reason before retrying.'); return }
    setBusyKey(key); setRecError(''); setRecNotice('')
    try {
      await request(`/operations/failures/${queue}/${encodeURIComponent(String(job.id))}/retry`, {
        expectedVersion: job.version, reason
      })
      setReasons(prev => ({ ...prev, [key]: '' }))
      setRecNotice(`Requeued ${queue} job ${job.id}.`)
    } catch (e) { setRecError((e as Error).message) }
    finally { setBusyKey(''); await loadAll(); onChanged() }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-semibold text-slate-900">Admin recovery</h3>
          <p className="text-xs text-slate-500">Manually requeue terminally failed jobs with mandatory audit reason.</p>
        </div>
        <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={loadAll}>Refresh queues</button>
      </div>
      {recError && <ErrorBanner message={recError} />}
      {recNotice && <div role="status" className="alert-healthy rounded-xl px-4 py-2.5 text-sm">{recNotice}</div>}

      <div className="space-y-2.5">
        <h4 className="font-display text-sm font-semibold text-slate-800">Failed events ({failedEvents.length})</h4>
        {!failedEvents.length ? (
          <EmptyState title="No failed events" description="All ingested events are healthy or completed." />
        ) : failedEvents.map(job => {
          const key = `events:${job.id}`
          return (
            <div key={key} className="card-subtle rounded-xl p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <b className="font-display text-slate-900 break-all">{job.id}</b>
                <StatusPill label={job.device} tone="teal" dot={false} />
                <span className="text-xs text-slate-600 tabular-nums">{job.attempts} attempts · {job.error || 'Processing failed'} · {formatTime(job.created)}</span>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input className="relay-input flex-1" aria-label={`Retry reason for event ${job.id}`} placeholder="Reason for manual retry" maxLength={300} value={reasons[key] || ''} onChange={e => setReasons(p => ({ ...p, [key]: e.target.value }))} />
                <button className="btn-primary shrink-0" disabled={!live || busyKey === key} onClick={() => retryJob('events', job)}>Retry event</button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="space-y-2.5">
        <h4 className="font-display text-sm font-semibold text-slate-800">Failed notifications ({failedNotes.length})</h4>
        {!receiver && failedNotes.length > 0 && (
          <div role="status" className="alert-warning rounded-xl px-4 py-2.5 text-xs">Restore the receiver before retrying failed notifications.</div>
        )}
        {!failedNotes.length ? (
          <EmptyState title="No failed notifications" description="Delivery queue has no terminal failures." />
        ) : failedNotes.map(job => {
          const key = `notifications:${job.id}`
          return (
            <div key={key} className="card-subtle rounded-xl p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <b className="font-display text-slate-900">Incident #{job.id}</b>
                <StatusPill label={job.device} tone="teal" dot={false} />
                <span className="text-xs text-slate-600 tabular-nums">{job.attempts} attempts · {job.error || 'Delivery failed'} · {formatTime(job.created)}</span>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input className="relay-input flex-1" aria-label={`Retry reason for notification ${job.id}`} placeholder="Reason for manual retry" maxLength={300} value={reasons[key] || ''} onChange={e => setReasons(p => ({ ...p, [key]: e.target.value }))} />
                <button className="btn-primary shrink-0" disabled={!live || !receiver || busyKey === key} onClick={() => retryJob('notifications', job)}>Retry notification</button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="space-y-2.5">
        <h4 className="font-display text-sm font-semibold text-slate-800">Retry audit history</h4>
        {!audit.length ? (
          <p className="text-xs text-slate-500">No manual retries recorded yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#E2E8F0]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                  <th className="px-4 py-2.5">ID</th>
                  <th className="px-4 py-2.5">Queue / Job</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Reason</th>
                  <th className="px-4 py-2.5 text-right">Requested</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] tabular-nums">
                {audit.map(entry => (
                  <tr key={entry.id} className="hover:bg-slate-50/80">
                    <td className="px-4 py-2.5 font-semibold text-slate-900">#{entry.id}</td>
                    <td className="px-4 py-2.5 text-slate-700">{entry.queue} · {entry.jobId}</td>
                    <td className="px-4 py-2.5 text-slate-700">{entry.actor} ({entry.previousAttempts} prior)</td>
                    <td className="px-4 py-2.5 text-slate-600">{entry.reason}</td>
                    <td className="px-4 py-2.5 text-right text-slate-500 whitespace-nowrap">{formatTime(entry.requested)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {audit.length >= 25 && (
          <button type="button" className="btn-secondary !min-h-[34px] !text-xs" onClick={loadOlderAudit}>Load older audit entries</button>
        )}
      </div>
    </div>
  )
}

function formatUptime(sec: number): string {
  if (!sec || sec < 0) return '—'
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

function AdminMetricsPanel({ live, tick }: { live: boolean; tick: number }) {
  const [metrics, setMetrics] = useState<AdminMetrics | null>(null)
  const [metricsError, setMetricsError] = useState('')
  const [loading, setLoading] = useState(false)

  async function loadMetrics() {
    setLoading(true); setMetricsError('')
    try {
      const m = await request<AdminMetrics>('/operations/metrics')
      setMetrics(m)
    } catch (err) {
      setMetricsError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadMetrics() }, [tick])

  const totalRejected = metrics ? metrics.rejectedOverload + metrics.rejectedRateLimit : 0
  const workerStale = metrics ? metrics.workerLastRunAgeMs > 15_000 : false

  const cards = metrics
    ? [
        { label: 'Events accepted', value: metrics.accepted.toLocaleString(), sub: 'Since JVM start', tone: 'text-slate-900' },
        { label: 'Duplicates deduped', value: metrics.duplicate.toLocaleString(), sub: 'Idempotent 200 OK', tone: 'text-slate-900' },
        {
          label: '429 rejections',
          value: totalRejected.toLocaleString(),
          sub: `${metrics.rejectedOverload} overload · ${metrics.rejectedRateLimit} rate limit`,
          tone: totalRejected > 0 ? 'text-[#B45309]' : 'text-slate-900'
        },
        {
          label: 'Queue pending',
          value: metrics.queuePending.toLocaleString(),
          sub: 'Awaiting worker claim',
          tone: metrics.queuePending > 100 ? 'text-[#B45309]' : 'text-slate-900'
        },
        {
          label: 'Worker age',
          value: formatAge(metrics.workerLastRunAgeMs),
          sub: workerStale ? 'Above 15s threshold' : 'Active poll loop',
          tone: workerStale ? 'text-[#B91C1C]' : 'text-[#0F766E]'
        },
        {
          label: 'HikariCP pool',
          value: `${metrics.hikariActive} / ${metrics.hikariMax}`,
          sub: `${metrics.hikariIdle} idle connections`,
          tone: metrics.hikariMax > 0 && metrics.hikariActive >= metrics.hikariMax ? 'text-[#B91C1C]' : 'text-slate-900'
        }
      ]
    : []

  return (
    <Card className="p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold text-slate-900">Platform metrics</h3>
          <p className="text-xs text-slate-500">
            Live Micrometer counters &amp; pool gauges via <code>/api/v1/operations/metrics</code>
            {metrics ? ` · Uptime ${formatUptime(metrics.uptimeSeconds)}` : ''}
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary !min-h-[34px] !px-3 !text-xs whitespace-nowrap"
          disabled={!live || loading}
          onClick={loadMetrics}
        >
          {loading ? 'Refreshing…' : 'Refresh metrics'}
        </button>
      </div>
      {metricsError && <ErrorBanner message={metricsError} />}
      {!metrics && !metricsError ? (
        <LoadingSkeleton rows={2} />
      ) : metrics ? (
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {cards.map(c => (
            <div key={c.label} className="rounded-xl border border-[#E3E7EE] bg-[#FAFBFD] px-3.5 py-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{c.label}</p>
              <p className={`mt-1 font-display text-xl font-semibold tabular-nums ${c.tone}`}>{c.value}</p>
              <p className="mt-0.5 text-[11px] text-slate-500 truncate" title={c.sub}>{c.sub}</p>
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  )
}

function AdminAuditPanel({ live, tick }: { live: boolean; tick: number }) {
  const [rows, setRows] = useState<AdminAuditRow[] | null>(null)
  const [auditError, setAuditError] = useState('')
  const [loading, setLoading] = useState(false)

  async function loadAudit() {
    setLoading(true); setAuditError('')
    try {
      const data = await request<AdminAuditRow[]>('/operations/audit?limit=30')
      setRows(data)
    } catch (err) {
      setAuditError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadAudit() }, [tick])

  const actionTone = (action: string) => {
    if (action === 'DEVICE_DISABLED') return 'amber' as const
    if (action === 'KEY_ROTATED') return 'teal' as const
    if (action === 'DEVICE_ENABLED' || action === 'DEVICE_REGISTERED') return 'green' as const
    return 'neutral' as const
  }

  return (
    <Card className="p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold text-slate-900">Platform audit log</h3>
          <p className="text-xs text-slate-500">Tracks device onboarding, key rotations, enable/disable toggles, and rule changes.</p>
        </div>
        <button
          type="button"
          className="btn-secondary !min-h-[34px] !px-3 !text-xs whitespace-nowrap"
          disabled={!live || loading}
          onClick={loadAudit}
        >
          {loading ? 'Refreshing…' : 'Refresh audit'}
        </button>
      </div>
      {auditError && <ErrorBanner message={auditError} />}
      {!rows && !auditError ? (
        <LoadingSkeleton rows={3} />
      ) : rows && rows.length === 0 ? (
        <EmptyState title="No admin changes recorded yet" description="Registering devices, rotating keys, toggling access, or editing rules will appear here." />
      ) : rows ? (
        <div className="overflow-x-auto rounded-xl border border-[#E3E7EE]">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E3E7EE]">
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Entity</th>
                <th className="px-4 py-2.5">Actor</th>
                <th className="px-4 py-2.5">Summary</th>
                <th className="px-4 py-2.5 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3E7EE]">
              {rows.map(row => (
                <tr key={row.id} className="hover:bg-slate-50/80">
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <StatusPill label={row.action.replace(/_/g, ' ')} tone={actionTone(row.action)} dot={false} className="!text-[10px]" />
                  </td>
                  <td className="px-4 py-2.5 text-xs font-medium text-slate-700 whitespace-nowrap">
                    {row.entity_type} · <span className="text-[#0F766E]">{row.entity_id}</span>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">{row.actor}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-700 min-w-[200px]">{row.summary}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500 text-right tabular-nums whitespace-nowrap">{formatDateTime(row.created)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  )
}

function DeviceAdminPanel({
  devices,
  live,
  tick,
  onChanged
}: {
  devices: { id: string; site: string }[]
  live: boolean
  tick: number
  onChanged: () => void
}) {
  const [newId, setNewId] = useState('')
  const [newSite, setNewSite] = useState('')
  const [devError, setDevError] = useState('')
  const [devNotice, setDevNotice] = useState('')
  const [issuedKey, setIssuedKey] = useState<{ deviceId: string; key: string } | null>(null)
  const [busyKey, setBusyKey] = useState('')
  const [confirmRotateId, setConfirmRotateId] = useState<string | null>(null)
  const [keyMeta, setKeyMeta] = useState<Record<string, DeviceKeyMeta>>({})

  async function loadKeyMeta() {
    try {
      const list = await request<DeviceKeyMeta[]>('/devices/keys')
      const map: Record<string, DeviceKeyMeta> = {}
      for (const row of list) map[row.device] = row
      setKeyMeta(map)
    } catch {}
  }

  useEffect(() => { loadKeyMeta() }, [tick, devices.length])

  async function register(e: React.FormEvent) {
    e.preventDefault()
    setBusyKey('register'); setDevError(''); setDevNotice(''); setIssuedKey(null)
    try {
      const res = await request('/devices', { id: newId.trim(), site: newSite.trim() })
      setIssuedKey({ deviceId: res.deviceId, key: res.deviceKey })
      setDevNotice(`Registered device ${res.deviceId} (${res.site}).`)
      setNewId(''); setNewSite('')
      await loadKeyMeta()
      onChanged()
    } catch (err) { setDevError((err as Error).message) }
    finally { setBusyKey('') }
  }

  async function rotate(deviceId: string) {
    setBusyKey(`rotate:${deviceId}`); setConfirmRotateId(null); setDevError(''); setDevNotice(''); setIssuedKey(null)
    try {
      const res = await request(`/devices/${encodeURIComponent(deviceId)}/rotate-key`, {})
      setIssuedKey({ deviceId: res.deviceId, key: res.deviceKey })
      setDevNotice(`Rotated device key for ${res.deviceId}. Old key is now rejected.`)
      await loadKeyMeta()
      onChanged()
    } catch (err) { setDevError((err as Error).message) }
    finally { setBusyKey('') }
  }

  async function toggleEnabled(deviceId: string, nextEnabled: boolean) {
    setBusyKey(`toggle:${deviceId}`); setConfirmRotateId(null); setDevError(''); setDevNotice('')
    try {
      await request(`/devices/${encodeURIComponent(deviceId)}/enabled`, { enabled: nextEnabled })
      setDevNotice(nextEnabled ? `Enabled credentials for ${deviceId}.` : `Disabled credentials for ${deviceId}. History is preserved.`)
      await loadKeyMeta()
      onChanged()
    } catch (err) { setDevError((err as Error).message) }
    finally { setBusyKey('') }
  }

  return (
    <Card className="p-4 sm:p-5 space-y-4">
      <div>
        <h3 className="font-display text-base font-semibold text-slate-900">Device onboarding &amp; key rotation</h3>
        <p className="text-xs text-slate-500">Keys are SHA-256 hashed in MySQL, toggled without deleting history, and rotated with zero restart.</p>
      </div>
      {devError && <ErrorBanner message={devError} />}
      {devNotice && <div role="status" className="alert-healthy rounded-xl px-4 py-2.5 text-sm">{devNotice}</div>}
      {issuedKey && (
        <div role="status" className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-4 space-y-2 break-all">
          <p className="text-sm font-semibold text-slate-900">
            One-time key for {issuedKey.deviceId}:{' '}
            <code className="rounded bg-white border border-[#CBD5E1] px-2 py-0.5 text-[#0F766E]">{issuedKey.key}</code>
          </p>
          <p className="text-xs text-slate-600">
            Shown once — store it securely in the device environment (<code>X-Device-Key</code>).
          </p>
          <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={() => navigator.clipboard?.writeText(issuedKey.key).catch(() => {})}>
            Copy key
          </button>
        </div>
      )}
      <form onSubmit={register} className="card-subtle rounded-xl p-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-xs font-semibold text-slate-700">
            Device ID
            <input className="relay-input" placeholder="e.g. D10" pattern="[a-zA-Z0-9_-]{1,40}" maxLength={40} value={newId} onChange={e => setNewId(e.target.value)} required />
          </label>
          <label className="grid gap-1 text-xs font-semibold text-slate-700">
            Site name
            <input className="relay-input" placeholder="e.g. Kochi" maxLength={100} value={newSite} onChange={e => setNewSite(e.target.value)} required />
          </label>
        </div>
        <button className="btn-primary" disabled={!live || busyKey === 'register'}>Register device</button>
      </form>
      <div className="overflow-x-auto rounded-xl border border-[#E3E7EE]">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E3E7EE]">
              <th className="px-4 py-2.5">Site · Device</th>
              <th className="px-4 py-2.5">Key status</th>
              <th className="px-4 py-2.5">Last rotated</th>
              <th className="px-4 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E3E7EE]">
            {devices.map(d => {
              const meta = keyMeta[d.id]
              const hasKey = meta ? meta.enabled !== null : false
              const isEnabled = meta?.enabled !== null && Boolean(meta?.enabled)
              return (
                <tr key={d.id} className="hover:bg-slate-50/80">
                  <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">{d.site} · <span className="text-[#0F766E]">{d.id}</span></td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {!meta ? (
                      <span className="text-xs text-slate-400">—</span>
                    ) : !hasKey ? (
                      <StatusPill label="No DB key" tone="amber" dot={false} className="!text-[10px]" />
                    ) : isEnabled ? (
                      <StatusPill label="Enabled" tone="green" dot={false} className="!text-[10px]" />
                    ) : (
                      <StatusPill label="Disabled" tone="neutral" dot={false} className="!text-[10px]" />
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    {meta?.rotated ? formatDateTime(meta.rotated) : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {confirmRotateId === d.id ? (
                      <div className="inline-flex items-center gap-1.5 justify-end">
                        <button type="button" className="btn-danger-outline !min-h-[32px] !px-2.5 !text-xs whitespace-nowrap" disabled={!live || busyKey === `rotate:${d.id}`} onClick={() => rotate(d.id)}>
                          Confirm rotate
                        </button>
                        <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs whitespace-nowrap" onClick={() => setConfirmRotateId(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1.5 justify-end">
                        {hasKey && (
                          <button
                            type="button"
                            className="btn-secondary !min-h-[34px] !px-3 !text-xs whitespace-nowrap"
                            disabled={!live || busyKey === `toggle:${d.id}`}
                            onClick={() => toggleEnabled(d.id, !isEnabled)}
                          >
                            {isEnabled ? 'Disable' : 'Enable'}
                          </button>
                        )}
                        <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs whitespace-nowrap" disabled={!live || busyKey === `rotate:${d.id}`} onClick={() => setConfirmRotateId(d.id)}>
                          Rotate key
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function SessionGate() {
  const [session, setSession] = useState<Session>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [showPw, setShowPw] = useState(false)

  async function refresh(preserveMessage = false) {
    try {
      const result = await request<Session>('/auth/session')
      setCsrfToken(result.csrf || '')
      setSession(result)
    } catch {
      if (!preserveMessage) setMessage('Cannot connect to Relay. Check that the API is running.')
    }
  }

  useEffect(() => {
    function expired() {
      try {
        for (const k of Object.keys(window.sessionStorage)) {
          if (k.startsWith('relay.snap.')) window.sessionStorage.removeItem(k)
        }
      } catch {}
      setSession(undefined)
      setMessage('Your session ended. Please sign in again.')
      refresh(true)
    }
    window.addEventListener('session-expired', expired)
    refresh()
    return () => window.removeEventListener('session-expired', expired)
  }, [])

  if (session?.role) {
    return (
      <App
        session={session}
        logout={async () => {
          try {
            await request('/auth/logout', {})
            try {
              for (const k of Object.keys(window.sessionStorage)) {
                if (k.startsWith('relay.snap.')) window.sessionStorage.removeItem(k)
              }
            } catch {}
            setSession(undefined)
            setMessage('')
            await refresh()
          } catch {
            setMessage('Sign out failed. Check your connection and retry.')
          }
        }}
        message={message}
      />
    )
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-[#F4F7FA]">
      {/* Left animated enterprise hero panel (desktop) */}
      <div className="login-hero-bg hidden lg:flex relative overflow-hidden flex-col justify-between p-12 text-white">
        <div className="login-hero-grid pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative z-10 flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 border border-white/25 font-display font-bold text-lg shadow-sm" aria-hidden="true">◈</span>
          <div>
            <span className="font-display text-base font-bold tracking-[0.24em] block">RELAY</span>
            <span className="text-[11px] text-teal-100/80">Real-Time Operations Console</span>
          </div>
        </div>

        {/* Animated brand topology artwork */}
        <div className="relative z-10 space-y-6 max-w-md">
          <svg viewBox="0 0 360 150" className="w-full h-auto block opacity-95" aria-hidden="true">
            <path d="M55,105 Q115,30 180,75" fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth="1.6" className="signal-arc" />
            <path d="M180,75 Q245,25 305,65" fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth="1.6" className="signal-arc" />
            <path d="M90,32 Q140,42 180,75" fill="none" stroke="rgba(167,243,208,0.55)" strokeWidth="1.5" className="signal-arc" />
            <path d="M180,75 Q225,120 278,118" fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth="1.5" className="signal-arc" />
            <circle cx="180" cy="75" r="24" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.35)" strokeWidth="1.2" className="breach-halo" />
            <circle cx="180" cy="75" r="10" fill="#FFFFFF" />
            <circle cx="55" cy="105" r="6" fill="#5EEAD4" stroke="#FFFFFF" strokeWidth="1.5" />
            <circle cx="90" cy="32" r="5.5" fill="#A7F3D0" stroke="#FFFFFF" strokeWidth="1.5" />
            <circle cx="305" cy="65" r="6" fill="#5EEAD4" stroke="#FFFFFF" strokeWidth="1.5" />
            <circle cx="278" cy="118" r="5" fill="#FDE68A" stroke="#FFFFFF" strokeWidth="1.5" />
          </svg>
          <div className="space-y-3">
            <h2 className="font-display text-3xl font-semibold leading-tight tracking-tight">Real-time fleet monitoring, rules, and incident response.</h2>
            <p className="text-sm text-teal-50/90 leading-relaxed">
              Built for distributed device operations with durable ingestion, idempotent retries, role-based access control, and full decision traceability.
            </p>
          </div>
          <ul className="space-y-2 pt-1 text-xs text-teal-50/90">
            <li className="flex items-center gap-2"><span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-white/15 text-[10px]">✓</span>Fair per-device processing &amp; overload protection</li>
            <li className="flex items-center gap-2"><span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-white/15 text-[10px]">✓</span>Versioned threshold, smoke &amp; inactivity alerting</li>
            <li className="flex items-center gap-2"><span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-white/15 text-[10px]">✓</span>Auditable acknowledge, resolve &amp; bulk workflows</li>
          </ul>
        </div>
        <p className="relative z-10 text-xs text-teal-100/75">Appscrip Forward Deployed Engineer · Operations Console</p>
      </div>

      {/* Right clean login card */}
      <div className="flex items-center justify-center p-4 sm:p-8">
        <Card as="div" className="w-full max-w-md rounded-2xl p-6 sm:p-8 space-y-5 shadow-md">
          <div className="flex items-center gap-2.5 lg:hidden">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F766E] text-white font-display font-bold" aria-hidden="true">◈</span>
            <span className="font-display text-sm font-bold tracking-[0.2em] text-slate-900">RELAY</span>
          </div>
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-900">Sign in to Relay</h1>
            <p className="mt-1 text-sm text-slate-500">Enter your operations account credentials to continue.</p>
          </div>
          {message && <ErrorBanner message={message} />}
          {!session ? (
            message ? (
              <button type="button" className="btn-primary w-full" onClick={() => refresh()}>Retry</button>
            ) : (
              <p className="text-sm text-slate-500">Connecting…</p>
            )
          ) : (
            <form
              className="space-y-4"
              onSubmit={async e => {
                e.preventDefault()
                const fields = new FormData(e.currentTarget)
                setBusy(true); setMessage('')
                try {
                  const csrfHeaders: Record<string, string> = {}
                  if (session.csrf) csrfHeaders['X-CSRF-TOKEN'] = session.csrf
                  const r = await fetch(API_BASE + '/auth/login', {
                    method: 'POST',
                    headers: csrfHeaders,
                    body: new URLSearchParams({
                      username: String(fields.get('username')),
                      password: String(fields.get('password'))
                    })
                  })
                  if (!r.ok) {
                    setMessage(
                      r.status === 401
                        ? 'Invalid username or password.'
                        : r.status === 429
                          ? 'Too many failed attempts. Wait 30 seconds and try again.'
                          : 'Sign in failed. Please retry.'
                    )
                    await refresh(true)
                  } else {
                    await refresh()
                  }
                } catch {
                  setMessage('Cannot reach the API. Please retry.')
                } finally {
                  setBusy(false)
                }
              }}
            >
              <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
                Username
                <input className="relay-input" name="username" autoComplete="username" placeholder="admin, operator, or viewer" required />
              </label>
              <div className="grid gap-1.5">
                <label htmlFor="login-password" className="text-xs font-semibold text-slate-700">Password</label>
                <div className="relative">
                  <input id="login-password" className="relay-input pr-12" name="password" type={showPw ? 'text' : 'password'} autoComplete="current-password" required />
                  <button
                    type="button"
                    onClick={() => setShowPw(v => !v)}
                    aria-label={showPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[11px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
                  >
                    {showPw ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>
              <button type="submit" className="btn-primary w-full" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          )}
        </Card>
      </div>
    </div>
  )
}

const VALID_PAGES: PageName[] = ['Overview', 'Devices', 'Incidents', 'Events', 'Rules', 'Health', 'Admin']

function parseRouteFromLocation(isStrictAdmin: boolean): {
  page: PageName
  device: string
  issue?: number
  state: string
  trace: string
  range: TimeRangeKey
} {
  const pathParts = window.location.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  const params = new URLSearchParams(window.location.search)
  const head = (pathParts[0] || '').toLowerCase()
  const rawRange = params.get('range')
  const range: TimeRangeKey = isValidTimeRange(rawRange) ? rawRange : 'all'
  const rawState = (params.get('state') || '').toUpperCase()
  const state = rawState === 'OPEN' || rawState === 'ACKNOWLEDGED' || rawState === 'RESOLVED' ? rawState : ''
  const rawDevice = params.get('device') || ''
  const rawTrace = params.get('trace') || ''

  let page: PageName = 'Overview'
  let device = rawDevice
  let issue: number | undefined
  let trace = rawTrace

  if (head === 'devices') {
    page = 'Devices'
    if (pathParts[1]) device = decodeURIComponent(pathParts[1])
  } else if (head === 'incidents') {
    page = 'Incidents'
    if (pathParts[1] && /^\d+$/.test(pathParts[1])) issue = Number(pathParts[1])
  } else if (head === 'events') {
    page = 'Events'
    if (pathParts[1]) trace = decodeURIComponent(pathParts[1])
  } else if (head === 'rules') {
    page = 'Rules'
  } else if (head === 'health') {
    page = 'Health'
  } else if (head === 'admin' && isStrictAdmin) {
    page = 'Admin'
  }

  return { page, device, issue, state, trace, range }
}

function buildRouteUrl(opts: {
  page: PageName
  device: string
  issue?: number
  state: string
  trace: string
  range: TimeRangeKey
}): string {
  const base = opts.page === 'Overview'
    ? '/'
    : opts.page === 'Devices'
      ? (opts.device ? `/devices/${encodeURIComponent(opts.device)}` : '/devices')
      : opts.page === 'Incidents'
        ? (opts.issue != null ? `/incidents/${opts.issue}` : '/incidents')
        : `/${opts.page.toLowerCase()}`
  const params = new URLSearchParams()
  if (opts.device && (opts.page === 'Overview' || opts.page === 'Incidents' || opts.page === 'Events')) {
    params.set('device', opts.device)
  }
  if (opts.state && opts.page === 'Incidents') params.set('state', opts.state)
  if (opts.trace && opts.page === 'Events') params.set('trace', opts.trace)
  if (opts.range !== 'all' && (opts.page === 'Devices' || opts.page === 'Events')) params.set('range', opts.range)
  const qs = params.toString()
  return qs ? `${base}?${qs}` : base
}

function App({ session, logout, message }: { session: Session; logout: () => void; message: string }) {
  const admin = session.role === 'ADMIN' || session.role === 'DEMO'
  const isStrictAdmin = session.role === 'ADMIN'
  const canAct = admin || session.role === 'OPERATOR'

  const monitoringItems: PageName[] = ['Overview', 'Devices', 'Incidents', 'Events']
  const systemItems: PageName[] = isStrictAdmin ? ['Rules', 'Health', 'Admin'] : ['Rules', 'Health']
  const allNavItems = [...monitoringItems, ...systemItems]

  const snapKey = `relay.snap.${session.username || 'demo'}`
  const initialRoute = useRef(parseRouteFromLocation(isStrictAdmin))
  const [data, update] = useState<OverviewSnapshot | undefined>(() => {
    try {
      const raw = window.sessionStorage.getItem(snapKey)
      return raw ? (JSON.parse(raw) as OverviewSnapshot) : undefined
    } catch { return undefined }
  })
  const [loadFailed, setLoadFailed] = useState(false)
  const [page, go] = useState<PageName>(initialRoute.current.page)
  const [device, select] = useState(initialRoute.current.device)
  const [issue, inspect] = useState<number | undefined>(initialRoute.current.issue)
  const [timeRange, setTimeRange] = useState<TimeRangeKey>(initialRoute.current.range)
  const [profileOpen, setProfileOpen] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [paused, setPaused] = useState(false)
  const [pendingUpdates, setPendingUpdates] = useState(0)
  const [soundEnabled, setSoundEnabled] = useState(() => {
    try { return window.localStorage.getItem('relay.alertSound') === '1' } catch { return false }
  })
  const [browserAlertsEnabled, setBrowserAlertsEnabled] = useState(() => {
    try { return window.localStorage.getItem('relay.browserAlerts') === '1' } catch { return false }
  })
  const [notifPermission, setNotifPermission] = useState<string>(() => (
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  ))
  const [note, write] = useState('')
  const [draft, edit] = useState<Partial<RuleRow>>()
  const [info, show] = useState<any>()
  const [error, warn] = useState('')
  const [busy, lock] = useState(false)
  const [live, online] = useState(false)
  const [sseUp, setSseUp] = useState(false)
  const [trace, traceId] = useState(initialRoute.current.trace)
  const [state, filter] = useState(initialRoute.current.state)
  const [historyTick, bumpHistory] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const toastSeq = useRef(0)
  const detailPanel = useRef<HTMLElement>(null)
  const connected = useRef(false)
  const pausedRef = useRef(false)
  const seenOpenIds = useRef<Set<number> | null>(null)
  const soundRef = useRef(soundEnabled)
  const browserAlertsRef = useRef(browserAlertsEnabled)
  const seq = useRef(0)
  const loadInFlight = useRef(false)
  const loadQueued = useRef(false)
  const lastSessionCheck = useRef(0)

  useEffect(() => { pausedRef.current = paused }, [paused])
  useEffect(() => { soundRef.current = soundEnabled; try { window.localStorage.setItem('relay.alertSound', soundEnabled ? '1' : '0') } catch {} }, [soundEnabled])
  useEffect(() => { browserAlertsRef.current = browserAlertsEnabled; try { window.localStorage.setItem('relay.browserAlerts', browserAlertsEnabled ? '1' : '0') } catch {} }, [browserAlertsEnabled])

  // Sync URL with current view & filters
  useEffect(() => {
    const next = buildRouteUrl({ page, device, issue, state, trace, range: timeRange })
    const cur = window.location.pathname + window.location.search
    if (cur !== next) window.history.replaceState(null, '', next)
  }, [page, device, issue, state, trace, timeRange])

  useEffect(() => {
    function onPop() {
      const r = parseRouteFromLocation(isStrictAdmin)
      go(r.page)
      select(r.device)
      inspect(r.issue)
      filter(r.state)
      traceId(r.trace)
      setTimeRange(r.range)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [isStrictAdmin])

  function pushToast(text: string, tone: ToastItem['tone'] = 'success') {
    const id = ++toastSeq.current
    setToasts(prev => [...prev.slice(-3), { id, text, tone }])
    window.setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 3500)
  }

  async function load(force = false) {
    if (loadInFlight.current && force !== true) {
      loadQueued.current = true
      return
    }
    loadInFlight.current = true
    const n = ++seq.current
    try {
      const snapshot = await request<OverviewSnapshot>('/overview')
      if (n !== seq.current) return
      // Detect newly opened incidents and trigger opt-in sound/browser alerts
      const openRows = snapshot.incidents.filter(i => i.state === 'OPEN')
      const nextOpenIds = new Set(openRows.map(i => i.id))
      if (seenOpenIds.current !== null) {
        const brandNew = openRows.filter(i => !seenOpenIds.current!.has(i.id))
        if (brandNew.length > 0) {
          const top = brandNew[0]
          const critical = brandNew.some(isCriticalIncident)
          if (soundRef.current) playAlertChime(critical)
          if (browserAlertsRef.current) {
            notifyBrowser(
              critical ? `Critical Relay alert: ${top.name}` : `New Relay incident #${top.id}`,
              `${top.device} · ${top.name}${brandNew.length > 1 ? ` (+${brandNew.length - 1} more)` : ''}`,
              () => openIncident(top)
            )
          }
          pushToast(`New incident #${top.id} (${top.device}): ${top.name}`, critical ? 'error' : 'info')
        }
      }
      seenOpenIds.current = nextOpenIds
      try { window.sessionStorage.setItem(snapKey, JSON.stringify(snapshot)) } catch {}
      setLoadFailed(false)
      update(snapshot); online(true); setSseUp(connected.current)
    } catch {
      if (n === seq.current) { setLoadFailed(true); online(false); setSseUp(false) }
    } finally {
      loadInFlight.current = false
      if (loadQueued.current && !pausedRef.current) {
        loadQueued.current = false
        void load()
      }
    }
  }

  function togglePause() {
    if (pausedRef.current) {
      setPaused(false)
      pausedRef.current = false
      setPendingUpdates(0)
      load()
      bumpHistory(t => t + 1)
      pushToast('Live stream resumed', 'info')
    } else {
      setPaused(true)
      pausedRef.current = true
      pushToast('Live updates paused', 'info')
    }
  }

  async function toggleBrowserAlerts() {
    if (typeof Notification === 'undefined') {
      pushToast('Browser notifications are not supported in this browser.', 'error')
      return
    }
    if (browserAlertsEnabled) {
      setBrowserAlertsEnabled(false)
      return
    }
    let perm = Notification.permission
    if (perm === 'default') {
      try { perm = await Notification.requestPermission() } catch { perm = 'denied' }
      setNotifPermission(perm)
    }
    if (perm === 'granted') {
      setBrowserAlertsEnabled(true)
      pushToast('Browser notifications enabled', 'success')
    } else {
      setBrowserAlertsEnabled(false)
      pushToast('Notification permission denied in browser settings.', 'error')
    }
  }

  useEffect(() => {
    const s = new EventSource(API_BASE + '/stream')
    function refresh() {
      if (pausedRef.current) {
        setPendingUpdates(c => c + 1)
        return
      }
      load()
      bumpHistory(t => t + 1)
    }
    s.onopen = () => {
      connected.current = true; setSseUp(true)
      if (!pausedRef.current) refresh()
    }
    s.onerror = () => {
      connected.current = false; setSseUp(false)
      const nowMs = Date.now()
      if (session.enabled && nowMs - lastSessionCheck.current > 15_000) {
        lastSessionCheck.current = nowMs
        request<Session>('/auth/session')
          .then(res => { if (!res?.role) window.dispatchEvent(new Event('session-expired')) })
          .catch(() => {})
      }
    }
    s.onmessage = e => {
      try {
        const msg = JSON.parse(e.data)
        if (Array.isArray(msg.changes) && msg.changes.length) {
          if (pausedRef.current) setPendingUpdates(c => c + msg.changes.length)
          else refresh()
        }
      } catch {}
    }
    load()
    const t = window.setInterval(() => {
      if (pausedRef.current) return
      if (connected.current) load()
      else refresh()
    }, 5000)
    return () => { s.close(); window.clearInterval(t) }
  }, [session.enabled])

  const history = page === 'Events' || page === 'Incidents'
  const [cursors, turn] = useState<string[]>([])
  const [result, put] = useState<PageResult<any>>()
  const cursor = cursors.at(-1) || ''

  useEffect(() => {
    if (!history) return
    let active = true
    const query = new URLSearchParams({
      deviceId: device,
      state: page === 'Events' ? '' : state,
      cursor,
      limit: '15'
    })
    request<PageResult<any>>(`/history/${page.toLowerCase()}?${query}`)
      .then(r => { if (active) { put(r); setHistoryError('') } })
      .catch(e => { if (active) setHistoryError(e.message) })
    return () => { active = false }
  }, [page, device, state, cursor, cursor === '' ? historyTick : 0])

  function reset() {
    turn([]); put(undefined); show(undefined); traceId(''); inspect(undefined); setHistoryError(''); setDetailError('')
  }

  const list = result?.items || []
  const selected = page === 'Incidents' && issue !== undefined && info?.incident?.id === issue ? info.incident as IncidentRow : undefined
  const selectedId = selected?.id

  useEffect(() => { if (selectedId !== undefined) detailPanel.current?.focus() }, [selectedId])

  useEffect(() => {
    let active = true
    const path = page === 'Events' && trace ? `/events/${trace}` : page === 'Incidents' && issue ? `/incidents/${issue}` : ''
    if (!path) { setDetailError(''); return }
    request(path)
      .then(x => { if (active) { show(x); setDetailError('') } })
      .catch(e => { if (active) setDetailError(e.message) })
    return () => { active = false }
  }, [page, issue, trace, historyTick])

  async function command(path: string, body: Record<string, any>, method = 'POST', successMsg?: string) {
    lock(true); warn('')
    try {
      await request(path, body, method)
      edit(undefined); write(''); bumpHistory(t => t + 1)
      if (successMsg) pushToast(successMsg, 'success')
    } catch (e) {
      const msg = (e as Error).message
      warn(msg); pushToast(msg, 'error'); bumpHistory(t => t + 1)
    } finally {
      await load(); lock(false)
    }
  }

  async function bulkCommand(items: IncidentRow[], cmd: 'acknowledge' | 'resolve', bulkNote: string) {
    lock(true); warn('')
    const results = await Promise.allSettled(
      items.map(inc => request(`/incidents/${inc.id}/${cmd}`, { note: bulkNote, expectedRevision: inc.revision }, 'POST'))
    )
    const okCount = results.filter(r => r.status === 'fulfilled').length
    const failCount = results.length - okCount
    if (failCount === 0) {
      pushToast(`${cmd === 'acknowledge' ? 'Acknowledged' : 'Resolved'} ${okCount} incident${okCount === 1 ? '' : 's'}`, 'success')
    } else {
      const msg = `${okCount} succeeded, ${failCount} failed (one or more incidents changed).`
      warn(msg)
      pushToast(msg, 'error')
    }
    bumpHistory(t => t + 1)
    await load()
    lock(false)
  }

  // Keyboard shortcuts: Ctrl/Cmd+K = quick jump, r = refresh, 1-6 = switch tabs (ignored while typing)
  useEffect(() => {
    const tabs: PageName[] = VALID_PAGES.filter(p => p !== 'Admin' || isStrictAdmin)
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen(o => !o)
        return
      }
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'r' || e.key === 'R') {
        setPendingUpdates(0)
        load(); bumpHistory(t => t + 1); pushToast('Synced latest data', 'info')
      } else if (e.key >= '1' && e.key <= '7') {
        const target = tabs[Number(e.key) - 1]
        if (target) navigate(target)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isStrictAdmin])

  function navigate(p: PageName) {
    go(p); reset(); warn(''); filter(''); setMobileNavOpen(false)
  }

  function openIncident(i: IncidentRow) {
    if (page !== 'Incidents') navigate('Incidents')
    if (issue === i.id) { detailPanel.current?.focus(); return }
    write(''); setDetailError('')
    inspect(i.id)
  }

  function openDevice(id: string) { select(id); navigate('Devices') }

  const connText = loadFailed
    ? 'Reconnecting · read only'
    : !live
      ? 'Syncing…'
      : sseUp ? '● Connected' : '● Connected · polling'
  const connTone = loadFailed ? 'amber' : !live ? 'teal' : 'green'
  const displayName = session.enabled ? (session.username || 'User') : 'Demo'
  const avatarChar = displayName.charAt(0).toUpperCase()

  const renderNavSection = (title: string, items: PageName[]) => (
    <div className="space-y-1">
      <p className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-slate-400">{title}</p>
      {items.map(p => {
        const active = p === page
        const badge = p === 'Incidents' && data && data.open > 0
          ? { val: data.open, cls: 'bg-[#FEF2F2] text-[#B91C1C]' }
          : p === 'Health' && data && data.health.failed > 0
            ? { val: data.health.failed, cls: 'bg-[#FEF2F2] text-[#B91C1C]' }
            : null
        return (
          <button
            key={p}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => navigate(p)}
            className={`relative w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 cursor-pointer ${
              active
                ? 'bg-[#F0F4F4] text-[#0F766E] font-semibold border border-[#D8E5E3]'
                : 'text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#111827] border border-transparent'
            }`}
          >
            {active && <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[#0F766E]" aria-hidden="true" />}
            <span className="flex items-center gap-2.5"><NavIcon name={p} />{p}</span>
            {badge && <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${badge.cls}`}>{badge.val}</span>}
          </button>
        )
      })}
    </div>
  )

  return (
    <div className="min-h-screen flex">
      {/* Desktop fixed left sidebar */}
      <aside className="hidden lg:flex lg:w-[244px] lg:shrink-0 lg:flex-col lg:sticky lg:top-0 lg:h-screen sidebar-surface">
        <div className="flex items-center gap-2.5 px-5 py-4 border-b border-[#E2E8F0]">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#0F766E] text-white font-display text-sm font-bold" aria-hidden="true">◈</span>
          <div className="leading-tight">
            <b className="font-display text-sm font-bold tracking-[0.18em] text-slate-900 block">RELAY</b>
            <span className="text-[11px] text-slate-500">Operations Console</span>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4" aria-label="Main navigation">
          {renderNavSection('Monitoring', monitoringItems)}
          {renderNavSection('System', systemItems)}
        </nav>
        <div className="border-t border-[#E2E8F0] p-3 space-y-2">
          <div className="flex items-center gap-2.5 rounded-lg bg-slate-50 px-2.5 py-2 border border-[#E2E8F0]">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#0F766E] text-white text-xs font-bold">{avatarChar}</span>
            <div className="min-w-0 leading-tight">
              <p className="text-xs font-semibold text-slate-900 truncate">{displayName}</p>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[#0F766E]">{session.role}</p>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile / tablet slide-over sidebar drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />
          <aside className="relative z-10 flex w-64 max-w-[82vw] flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-[#E2E8F0]">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#0F766E] text-white font-display text-xs font-bold">◈</span>
                <b className="font-display text-sm tracking-[0.18em] text-slate-900">RELAY</b>
              </div>
              <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" onClick={() => setMobileNavOpen(false)}>Close</button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
              {renderNavSection('Monitoring', monitoringItems)}
              {renderNavSection('System', systemItems)}
            </nav>
          </aside>
        </div>
      )}

      {/* Main content area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Sticky light top header */}
        <header className="panel-header sticky top-0 z-30">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                aria-label="Open menu"
                className="btn-secondary lg:hidden !min-h-[36px] !px-2.5 !text-sm"
                onClick={() => setMobileNavOpen(true)}
              >
                ☰
              </button>
              <div className="min-w-0">
                <p className="hidden sm:block text-[10px] font-semibold uppercase tracking-widest text-slate-500">
                  Operations / {page}
                </p>
                <h1 className="font-display text-lg sm:text-xl font-semibold text-slate-900 truncate leading-tight">
                  {page === 'Overview' ? 'Device operations' : page}
                </h1>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Quick jump search"
                className="btn-secondary !min-h-[34px] !px-2.5 !text-xs inline-flex items-center gap-2 text-slate-600"
                title="Quick jump (Ctrl+K)"
              >
                <svg className="h-3.5 w-3.5 md:hidden" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                </svg>
                <span className="hidden md:inline">Search</span>
                <kbd className="hidden md:inline rounded border border-[#CBD5E1] bg-slate-50 px-1 py-0 text-[10px] font-semibold text-slate-500">Ctrl K</kbd>
              </button>

              <button
                type="button"
                onClick={togglePause}
                aria-pressed={paused}
                className={paused
                  ? 'inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#FCD34D] bg-[#FFFBEB] px-2.5 text-xs font-semibold text-[#B45309] hover:bg-[#FEF3C7] cursor-pointer transition-colors'
                  : 'btn-secondary !min-h-[34px] !px-2.5 !text-xs'}
                title={paused ? 'Resume live SSE updates' : 'Pause live updates so rows do not jump'}
              >
                <span>{paused ? `Resume${pendingUpdates > 0 ? ` · ${pendingUpdates} new` : ''}` : 'Pause live'}</span>
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setAlertsOpen(o => !o)}
                  aria-expanded={alertsOpen}
                  className={soundEnabled || browserAlertsEnabled
                    ? 'inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] px-2.5 text-xs font-semibold text-[#0F766E] cursor-pointer'
                    : 'btn-secondary !min-h-[34px] !px-2.5 !text-xs'}
                  title="Configure browser & sound alerts"
                >
                  <span>Alerts</span>
                  {(soundEnabled || browserAlertsEnabled) && <span className="h-1.5 w-1.5 rounded-full bg-[#0F766E]" aria-hidden="true" />}
                </button>
                {alertsOpen && (
                  <div className="absolute right-0 mt-2 w-72 rounded-xl border border-[#E2E8F0] bg-white p-3.5 shadow-xl z-40 space-y-3 text-xs">
                    <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                      <b className="font-display text-sm text-slate-900">Alert notifications</b>
                      <button type="button" className="text-slate-400 hover:text-slate-700 cursor-pointer" onClick={() => setAlertsOpen(false)}>Close</button>
                    </div>
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <div>
                        <p className="font-semibold text-slate-800">Sound chime</p>
                        <p className="text-[11px] text-slate-500">Soft tone on newly opened incidents</p>
                      </div>
                      <input type="checkbox" checked={soundEnabled} onChange={e => setSoundEnabled(e.target.checked)} className="h-4 w-4 accent-[#0F766E] cursor-pointer" />
                    </label>
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <div>
                        <p className="font-semibold text-slate-800">Browser popup</p>
                        <p className="text-[11px] text-slate-500">
                          {notifPermission === 'unsupported' ? 'Not supported' : notifPermission === 'denied' ? 'Blocked in browser settings' : 'Notify while viewing another tab'}
                        </p>
                      </div>
                      <input type="checkbox" checked={browserAlertsEnabled} onChange={toggleBrowserAlerts} className="h-4 w-4 accent-[#0F766E] cursor-pointer" />
                    </label>
                    <button
                      type="button"
                      className="btn-secondary !min-h-[32px] w-full !text-xs"
                      onClick={() => {
                        playAlertChime(true)
                        if (browserAlertsEnabled) notifyBrowser('Relay test alert', 'Sound and browser notifications are working.')
                        pushToast('Played test alert chime', 'info')
                      }}
                    >
                      Test alert
                    </button>
                  </div>
                )}
              </div>

              <StatusPill label={paused ? 'Paused' : connText} tone={paused ? 'amber' : connTone} dot={false} className="!text-[11px]" />
              <span className="hidden xl:inline text-xs text-slate-500 tabular-nums">{formatTime(data?.now || 0)} ({TIMEZONE})</span>
              <button type="button" title="Refresh data (shortcut: R)" className="btn-secondary !min-h-[34px] !px-2.5 !text-xs hidden sm:inline-flex" onClick={() => { setPendingUpdates(0); load(); bumpHistory(t => t + 1); pushToast('Refreshed snapshot', 'info') }}>
                Refresh
              </button>
              <button type="button" className="btn-secondary !min-h-[34px] !px-2.5 !text-xs" onClick={() => setProfileOpen(p => !p)}>
                {profileOpen ? 'Hide profile' : 'Profile'}
              </button>
              {session.enabled && (
                <button type="button" className="btn-secondary !min-h-[34px] !px-2.5 !text-xs" onClick={logout}>
                  Sign out
                </button>
              )}
            </div>
          </div>

          {/* Mobile quick tab strip so primary navigation works even without opening drawer */}
          <nav className="flex gap-1 overflow-x-auto border-t border-[#E2E8F0] px-3 py-1.5 lg:hidden" aria-label="Quick navigation">
            {[...monitoringItems, ...systemItems].map(p => (
              <button
                key={p}
                type="button"
                aria-current={p === page ? 'page' : undefined}
                onClick={() => navigate(p)}
                className={`shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  p === page ? 'bg-[#0F766E] text-white font-semibold' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {p}
              </button>
            ))}
          </nav>
        </header>

        <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-5 sm:px-6 space-y-5">
          {profileOpen && <ProfileDialog session={session} onClose={() => setProfileOpen(false)} onLogout={logout} />}
          {message && <ErrorBanner message={message} />}

          {/* Optional site filter row */}
          {['Overview', 'Events', 'Incidents'].includes(page) && data && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500">
                {device ? `Filtered to device ${device}` : `Showing all ${data.devices.length} registered devices`}
              </p>
              <select
                aria-label="Filter devices"
                value={device}
                onChange={e => { select(e.target.value); reset() }}
                className="relay-input !min-h-[36px] !w-full sm:!w-auto sm:!min-w-[240px] sm:!max-w-[360px] pr-8"
              >
                <option value="">All sites</option>
                {data.devices.map(d => <option key={d.id} value={d.id}>{d.site} · {d.id}</option>)}
              </select>
            </div>
          )}

          {loadFailed && <StaleBanner hasData={!!data} onRetry={() => load(true)} />}
          {error && <ErrorBanner message={error} />}
          {history && live && historyError && <ErrorBanner message={`Could not refresh the list. ${historyError}`} />}
          {history && live && detailError && (
            <ErrorBanner message={`Could not refresh details. ${detailError}`} onRetry={() => bumpHistory(t => t + 1)} />
          )}

          {!data ? (
            <LoadingSkeleton rows={4} />
          ) : (
            <>
              {page === 'Overview' && (
                <OverviewPage
                  data={data}
                  selectedDevice={device}
                  onSelectDevice={select}
                  onOpenDevice={openDevice}
                  onInspectIncident={openIncident}
                  onQuickAcknowledge={inc => command(`/incidents/${inc.id}/acknowledge`, { note: '', expectedRevision: inc.revision }, 'POST', `Acknowledged incident #${inc.id}`)}
                  onTraceEvent={id => { navigate('Events'); traceId(id) }}
                  onGoToPage={p => navigate(p)}
                  onQuickNewRule={() => { navigate('Rules'); edit({}) }}
                  onSendDemo={(dev, value) => command('/events', {
                    eventId: crypto.randomUUID(),
                    deviceId: dev,
                    timestamp: new Date().toISOString(),
                    eventType: 'temperature',
                    payload: { value, unit: 'C' }
                  }, 'POST', `Sent ${value}°C to ${dev}`)}
                  admin={admin}
                  canAct={canAct}
                  live={live}
                  busy={busy}
                />
              )}

              {page === 'Devices' && (
                <DeviceDetailsPage
                  data={data}
                  selectedDevice={device}
                  onSelectDevice={select}
                  onInspectIncident={openIncident}
                  onTraceEvent={id => { navigate('Events'); traceId(id) }}
                  historyTick={historyTick}
                  timeRange={timeRange}
                  onTimeRangeChange={setTimeRange}
                />
              )}

              {page === 'Incidents' && (
                <IncidentDetailsPage
                  incidents={list}
                  allIncidents={data.incidents}
                  result={result}
                  allOpenCount={data.open}
                  allAckCount={data.ack}
                  stateFilter={state}
                  onStateFilter={val => { filter(val); reset() }}
                  onFilterDevice={devId => { select(devId); reset() }}
                  selectedId={issue}
                  detail={info}
                  detailError={detailError}
                  deliveries={data.health.deliveries}
                  now={data.now}
                  note={note}
                  onNoteChange={write}
                  canAct={canAct}
                  live={live}
                  busy={busy}
                  detailPanelRef={detailPanel}
                  onInspect={openIncident}
                  onCloseDetail={() => { inspect(undefined); show(undefined); write('') }}
                  onAction={(inc, cmd) => command(`/incidents/${inc.id}/${cmd}`, { note, expectedRevision: inc.revision }, 'POST', `${cmd === 'acknowledge' ? 'Acknowledged' : 'Resolved'} incident #${inc.id}`)}
                  onBulkAction={bulkCommand}
                  onTraceEvent={id => { navigate('Events'); traceId(id) }}
                  onOpenDevice={openDevice}
                  onNotify={msg => pushToast(msg, 'success')}
                />
              )}

              {page === 'Events' && (
                <EventsPage
                  events={list}
                  result={result}
                  now={data.now}
                  timeRange={timeRange}
                  onTimeRangeChange={setTimeRange}
                  traceId={trace}
                  traceDetail={info}
                  onTrace={traceId}
                  onCloseTrace={() => { traceId(''); show(undefined) }}
                  onOpenIncident={incId => { navigate('Incidents'); inspect(incId) }}
                  onNotify={msg => pushToast(msg, 'success')}
                />
              )}

              {history && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!cursors.length}
                    onClick={() => { turn(cursors.slice(0, -1)); show(undefined); inspect(undefined); traceId('') }}
                  >
                    ← Newer
                  </button>
                  <span className="text-sm text-slate-600 tabular-nums">Page {cursors.length + 1}</span>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!result?.nextCursor}
                    onClick={() => { turn([...cursors, result!.nextCursor!]); put(undefined); show(undefined); inspect(undefined); traceId('') }}
                  >
                    Older →
                  </button>
                </div>
              )}

              {page === 'Rules' && (
                <RulesPage
                  rules={data.rules}
                  devices={data.devices}
                  admin={admin}
                  live={live}
                  busy={busy}
                  draft={draft}
                  onEdit={edit}
                  onSave={(body, editingId) => command(`/rules${editingId ? '/' + editingId : ''}`, body, editingId ? 'PATCH' : 'POST', editingId ? `Updated rule #${editingId}` : 'Created new rule')}
                />
              )}

              {page === 'Health' && (
                <HealthPage
                  health={data.health}
                  admin={admin}
                  isStrictAdmin={isStrictAdmin}
                  authEnabled={session.enabled}
                  live={live}
                  busy={busy}
                  onToggleReceiver={() => command('/demo/receiver?enabled=' + !data.health.receiver, {}, 'POST', data.health.receiver ? 'Demo inbox paused' : 'Demo inbox restored')}
                  onGoToAdmin={() => navigate('Admin')}
                  onOpenIncident={incId => { navigate('Incidents'); inspect(incId) }}
                />
              )}

              {page === 'Admin' && isStrictAdmin && (
                <div className="space-y-5 page-enter">
                  <AdminMetricsPanel live={live} tick={historyTick} />
                  <DeviceAdminPanel devices={data.devices} live={live} tick={historyTick} onChanged={() => { bumpHistory(t => t + 1); load() }} />
                  <Card className="p-4 sm:p-5">
                    <RecoveryPanel receiver={!!data.health.receiver} live={live} tick={historyTick} onChanged={() => { bumpHistory(t => t + 1); load() }} />
                  </Card>
                  <AdminAuditPanel live={live} tick={historyTick} />
                </div>
              )}
            </>
          )}
        </main>
      </div>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        pages={allNavItems}
        devices={data?.devices || []}
        incidents={data?.incidents || []}
        rules={data?.rules || []}
        now={data?.now || Date.now()}
        onNavigate={navigate}
        onOpenDevice={openDevice}
        onOpenIncident={openIncident}
        onOpenRules={() => navigate('Rules')}
      />
      <ToastContainer toasts={toasts} onDismiss={id => setToasts(prev => prev.filter(t => t.id !== id))} />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<SessionGate />)
