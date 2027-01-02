import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { DeviceRow, RuleRow } from '../types'
import { describeRule, formatDateTime, request } from '../api'
import { Card, EmptyState, ErrorBanner, FilterChip, KpiCard, StatusPill } from '../components/ui'

interface RulesPageProps {
  rules: RuleRow[]
  devices: DeviceRow[]
  admin: boolean
  live: boolean
  busy: boolean
  draft?: Partial<RuleRow>
  onEdit: (rule?: Partial<RuleRow>) => void
  onSave: (body: Record<string, any>, editingId?: number) => void
}

function RuleHistoryModal({ rule, onClose }: { rule: RuleRow; onClose: () => void }) {
  const [versions, setVersions] = useState<RuleRow[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    const ids = Array.from({ length: rule.version }, (_, i) => rule.version - i).slice(0, 10)
    Promise.all(ids.map(v => request<RuleRow>(`/rules/${rule.rule_id}?version=${v}`)))
      .then(rows => { if (alive) { setVersions(rows); setError('') } })
      .catch(e => { if (alive) setError((e as Error).message) })
      .finally(() => { if (alive) setLoading(false) })
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => { alive = false; window.removeEventListener('keydown', onKey) }
  }, [rule.rule_id, rule.version, onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="rule-hist-title">
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <div className="card relative z-10 w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Rule #{rule.rule_id} · Version history</p>
            <h3 id="rule-hist-title" className="font-display text-lg font-semibold text-slate-900">{rule.name}</h3>
          </div>
          <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={onClose}>Close</button>
        </div>
        {error && <ErrorBanner message={error} />}
        {loading ? (
          <p className="text-sm text-slate-500">Loading versions…</p>
        ) : (
          <ol className="divide-y divide-[#E2E8F0] rounded-xl border border-[#E2E8F0]">
            {versions.map(v => (
              <li key={v.version} className="p-3.5 space-y-1 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <b className="font-display text-sm text-slate-900">v{v.version}</b>
                    <StatusPill label={v.enabled ? 'Enabled' : 'Disabled'} tone={v.enabled ? 'green' : 'neutral'} className="!py-0 !text-[10px]" />
                    {v.ends == null && <StatusPill label="Current" tone="teal" dot={false} className="!py-0 !text-[10px]" />}
                  </div>
                  <span className="text-slate-500 tabular-nums">{v.starts ? formatDateTime(v.starts) : 'Seeded'}</span>
                </div>
                <p className="text-slate-700">{describeRule(v)}</p>
                <p className="text-slate-500">Recipient: {v.recipient}{v.ends ? ` · Replaced ${formatDateTime(v.ends)}` : ''}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

function RuleDrawerForm({
  rule,
  devices,
  busy,
  live,
  onSave,
  onCancel
}: {
  rule: Partial<RuleRow>
  devices: DeviceRow[]
  busy: boolean
  live: boolean
  onSave: (body: Record<string, any>) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(rule.name || '')
  const [kind, setKind] = useState(rule.kind || 'THRESHOLD')
  const [metric, setMetric] = useState(rule.metric || 'temperature')
  const [target, setTarget] = useState(rule.device || '')
  const [cmp, setCmp] = useState<'GT' | 'LT'>(rule.comparison === 'LT' ? 'LT' : 'GT')
  const [limit, setLimit] = useState(String(rule.threshold ?? 80))
  const [duration, setDuration] = useState(String(rule.seconds || 30))
  const [recipient, setRecipient] = useState(rule.recipient || 'Asha')
  const [enabled, setEnabled] = useState(rule.enabled ?? true)
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const firstInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    firstInput.current?.focus()
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const errors: Record<string, string> = {}
  if (!name.trim()) errors.name = 'Rule name is required.'
  else if (name.trim().length > 100) errors.name = 'Keep rule name under 100 characters.'
  if (!recipient.trim()) errors.recipient = 'Recipient is required.'
  else if (recipient.trim().length > 120) errors.recipient = 'Keep recipient under 120 characters.'
  if (kind === 'THRESHOLD') {
    const num = Number(limit)
    if (limit.trim() === '' || !Number.isFinite(num)) errors.limit = 'Enter a valid numeric threshold.'
    else if (metric === 'battery' && (num < 0 || num > 100)) errors.limit = 'Battery limit must be between 0 and 100.'
    else if (Math.abs(num) >= 10_000_000) errors.limit = 'Limit must be below 10,000,000.'
  }
  if (kind === 'INACTIVITY') {
    const sec = Number(duration)
    if (!Number.isInteger(sec) || sec < 1 || sec > 31_536_000) errors.duration = 'Enter whole seconds from 1 to 31,536,000.'
  }
  const hasErrors = Object.keys(errors).length > 0

  const scope = target || 'any compatible device'
  const unit = metric === 'temperature' ? '°C' : '%'
  const preview = kind === 'THRESHOLD'
    ? `Alert ${recipient.trim() || 'operator'} when ${scope} reports ${metric} ${cmp === 'GT' ? 'above' : 'below'} ${limit || '?'}${unit}. A reading of exactly ${limit || '?'}${unit} does not match.`
    : kind === 'NAMED_EVENT'
      ? `Alert ${recipient.trim() || 'operator'} when ${scope} reports smoke detected (true).`
      : `Alert ${recipient.trim() || 'operator'} when ${scope} has no fresh contact for ${duration || '?'} seconds.`

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setTouched({ name: true, recipient: true, limit: true, duration: true })
    if (hasErrors) return
    onSave({
      name: name.trim(),
      targetDeviceId: target || null,
      recipient: recipient.trim(),
      enabled,
      kind,
      expectedVersion: rule.version,
      eventType: kind === 'THRESHOLD' ? metric : kind === 'NAMED_EVENT' ? 'smoke_detected' : null,
      comparison: kind === 'THRESHOLD' ? cmp : undefined,
      limit: kind === 'THRESHOLD' ? Number(limit) : undefined,
      durationSeconds: kind === 'INACTIVITY' ? Number(duration) : undefined
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-labelledby="rule-drawer-title">
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px]" onClick={onCancel} aria-hidden="true" />
      <aside className="drawer-enter relative z-10 flex h-full max-h-[100dvh] w-full max-w-xl flex-col overflow-hidden bg-white border-l border-[#E2E8F0] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-5 py-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">
              {rule.rule_id ? `Rule #${rule.rule_id} · Version ${rule.version}` : 'New alerting rule'}
            </p>
            <h2 id="rule-drawer-title" className="font-display text-xl font-semibold text-slate-900">
              {rule.rule_id ? 'Edit rule' : 'Create a rule'}
            </h2>
          </div>
          <button type="button" className="btn-secondary !min-h-[36px] !px-3 !text-xs" onClick={onCancel}>Close</button>
        </div>

        <form onSubmit={submit} noValidate className="flex flex-1 flex-col overflow-y-auto px-5 py-4 space-y-4">
          <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
            Rule name
            <input
              ref={firstInput}
              className={`relay-input ${touched.name && errors.name ? '!border-[#DC2626]' : ''}`}
              value={name}
              maxLength={100}
              onChange={e => setName(e.target.value)}
              onBlur={() => setTouched(t => ({ ...t, name: true }))}
              placeholder="e.g. High freezer temperature"
            />
            {touched.name && errors.name && <span role="alert" className="text-xs font-normal text-[#B91C1C]">{errors.name}</span>}
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
              Target device
              <select className="relay-input" value={target} onChange={e => setTarget(e.target.value)}>
                <option value="">All devices</option>
                {devices.map(d => <option key={d.id} value={d.id}>{d.site} · {d.id}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
              Rule type
              <select className="relay-input" value={kind} onChange={e => setKind(e.target.value)}>
                <option value="THRESHOLD">Threshold</option>
                <option value="NAMED_EVENT">Smoke detected</option>
                <option value="INACTIVITY">No contact</option>
              </select>
            </label>
          </div>

          {kind === 'THRESHOLD' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
                Metric
                <select className="relay-input" value={metric} onChange={e => setMetric(e.target.value)}>
                  <option value="temperature">Temperature</option>
                  <option value="battery">Battery</option>
                </select>
              </label>
              <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
                Condition
                <select className="relay-input" value={cmp} onChange={e => setCmp(e.target.value as 'GT' | 'LT')}>
                  <option value="GT">Above (&gt;)</option>
                  <option value="LT">Below (&lt;)</option>
                </select>
              </label>
              <label className="grid gap-1.5 text-xs font-semibold text-slate-700 sm:col-span-2">
                Limit ({unit})
                <input
                  className={`relay-input tabular-nums ${touched.limit && errors.limit ? '!border-[#DC2626]' : ''}`}
                  type="number"
                  step="0.001"
                  value={limit}
                  onChange={e => setLimit(e.target.value)}
                  onBlur={() => setTouched(t => ({ ...t, limit: true }))}
                />
                {touched.limit && errors.limit && <span role="alert" className="text-xs font-normal text-[#B91C1C]">{errors.limit}</span>}
              </label>
            </div>
          )}

          {kind === 'INACTIVITY' && (
            <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
              Silent duration (seconds)
              <input
                className={`relay-input tabular-nums ${touched.duration && errors.duration ? '!border-[#DC2626]' : ''}`}
                type="number"
                min={1}
                max={31536000}
                step={1}
                value={duration}
                onChange={e => setDuration(e.target.value)}
                onBlur={() => setTouched(t => ({ ...t, duration: true }))}
              />
              {touched.duration && errors.duration && <span role="alert" className="text-xs font-normal text-[#B91C1C]">{errors.duration}</span>}
            </label>
          )}

          <label className="grid gap-1.5 text-xs font-semibold text-slate-700">
            Inbox recipient
            <input
              className={`relay-input ${touched.recipient && errors.recipient ? '!border-[#DC2626]' : ''}`}
              value={recipient}
              maxLength={120}
              onChange={e => setRecipient(e.target.value)}
              onBlur={() => setTouched(t => ({ ...t, recipient: true }))}
            />
            {touched.recipient && errors.recipient && <span role="alert" className="text-xs font-normal text-[#B91C1C]">{errors.recipient}</span>}
          </label>

          <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
            <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} className="h-4 w-4 accent-[#0F766E]" />
            Rule enabled
          </label>

          <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0F766E]">Plain-language preview</p>
            <p className="text-sm text-slate-800 leading-relaxed">{preview}</p>
            <p className="text-xs text-slate-600">Changes apply to future readings only. Existing open incidents remain active.</p>
          </div>

          <div className="mt-auto flex flex-wrap gap-2 pt-4 border-t border-[#E2E8F0]">
            <button type="submit" className="btn-primary flex-1 sm:flex-none" disabled={!live || busy}>
              {busy ? 'Saving…' : 'Save rule'}
            </button>
            <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
          </div>
        </form>
      </aside>
    </div>
  )
}

export function RulesPage({ rules, devices, admin, live, busy, draft, onEdit, onSave }: RulesPageProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all')
  const [typeFilter, setTypeFilter] = useState<'all' | 'THRESHOLD' | 'NAMED_EVENT' | 'INACTIVITY'>('all')
  const [search, setSearch] = useState('')
  const [historyRule, setHistoryRule] = useState<RuleRow | null>(null)

  const stats = useMemo(() => ({
    total: rules.length,
    enabled: rules.filter(r => r.enabled).length,
    threshold: rules.filter(r => r.kind === 'THRESHOLD').length,
    smoke: rules.filter(r => r.kind === 'NAMED_EVENT').length,
    inactivity: rules.filter(r => r.kind === 'INACTIVITY').length
  }), [rules])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rules.filter(r => {
      if (statusFilter === 'enabled' && !r.enabled) return false
      if (statusFilter === 'disabled' && r.enabled) return false
      if (typeFilter !== 'all' && r.kind !== typeFilter) return false
      if (q && !r.name.toLowerCase().includes(q) && !(r.device || '').toLowerCase().includes(q) && !r.recipient.toLowerCase().includes(q)) return false
      return true
    })
  }, [rules, statusFilter, typeFilter, search])

  function toggleEnabled(r: RuleRow) {
    onSave({
      name: r.name,
      targetDeviceId: r.device || null,
      recipient: r.recipient,
      enabled: !r.enabled,
      kind: r.kind,
      expectedVersion: r.version,
      eventType: r.kind === 'THRESHOLD' ? r.metric : r.kind === 'NAMED_EVENT' ? 'smoke_detected' : null,
      comparison: r.kind === 'THRESHOLD' ? r.comparison : undefined,
      limit: r.kind === 'THRESHOLD' ? Number(r.threshold) : undefined,
      durationSeconds: r.kind === 'INACTIVITY' ? Number(r.seconds) : undefined
    }, r.rule_id)
  }

  return (
    <div className="space-y-5 page-enter">
      {/* KPI summary */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <KpiCard label="Total rules" value={stats.total} accentDot="neutral" />
        <KpiCard label="Enabled" value={stats.enabled} accentDot="green" valueClass="text-[#15803D]" />
        <KpiCard label="Threshold" value={stats.threshold} accentDot="teal" />
        <KpiCard label="Smoke" value={stats.smoke} accentDot="amber" />
        <KpiCard label="Inactivity" value={stats.inactivity} accentDot="neutral" />
      </section>

      {!admin && (
        <div role="status" className="card-subtle rounded-xl px-4 py-2.5 text-xs text-slate-600 flex items-center gap-2">
          <StatusPill label="Read-only" tone="neutral" dot={false} className="!py-0 !text-[10px]" />
          <span>Only administrators can create, enable, disable, or edit alerting rules.</span>
        </div>
      )}

      {/* Structured Rules table */}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#E2E8F0] p-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Search rules"
              placeholder="Search rules…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="relay-input !min-h-[36px] !w-full sm:!w-56"
            />
            <div className="flex flex-wrap gap-1">
              <FilterChip label="All" active={statusFilter === 'all'} onClick={() => setStatusFilter('all')} />
              <FilterChip label="Enabled" active={statusFilter === 'enabled'} onClick={() => setStatusFilter('enabled')} />
              <FilterChip label="Disabled" active={statusFilter === 'disabled'} onClick={() => setStatusFilter('disabled')} />
            </div>
            <select
              aria-label="Filter by rule type"
              value={typeFilter}
              onChange={e => setTypeFilter(e.target.value as any)}
              className="relay-input !min-h-[36px] !w-auto"
            >
              <option value="all">All types</option>
              <option value="THRESHOLD">Threshold</option>
              <option value="NAMED_EVENT">Smoke</option>
              <option value="INACTIVITY">Inactivity</option>
            </select>
          </div>
          {admin && (
            <button type="button" className="btn-primary shrink-0 self-start lg:self-center" disabled={!live || busy} onClick={() => onEdit({})}>
              + New rule
            </button>
          )}
        </div>

        {filtered.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No matching rules"
              description="Adjust filters or create a new rule."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                  <th className="px-5 py-3">Rule</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Condition</th>
                  <th className="px-4 py-3">Recipient</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {filtered.map(r => (
                  <tr key={r.rule_id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-5 py-3.5 align-middle">
                      <div className="flex items-center gap-2">
                        <b className="font-display text-slate-900">{r.name}</b>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 tabular-nums">v{r.version}</span>
                      </div>
                      <span className="text-xs text-slate-500">Rule #{r.rule_id}</span>
                    </td>
                    <td className="px-4 py-3.5 align-middle"><StatusPill label={r.kind.replace('_', ' ')} tone="teal" dot={false} /></td>
                    <td className="px-4 py-3.5 align-middle text-xs text-slate-700">{describeRule(r)}</td>
                    <td className="px-4 py-3.5 align-middle text-xs font-medium text-slate-700">{r.recipient}</td>
                    <td className="px-4 py-3.5 align-middle"><StatusPill label={r.enabled ? 'Enabled' : 'Disabled'} tone={r.enabled ? 'green' : 'neutral'} /></td>
                    <td className="px-5 py-3.5 align-middle">
                      <div className="flex justify-end gap-1.5 flex-wrap">
                        <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" onClick={() => setHistoryRule(r)}>History</button>
                        {admin && (
                          <>
                            <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" disabled={!live || busy} onClick={() => toggleEnabled(r)}>
                              {r.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" disabled={!live || busy} onClick={() => onEdit(r)}>Edit</button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {draft && admin && (
        <RuleDrawerForm
          rule={draft}
          devices={devices}
          busy={busy}
          live={live}
          onSave={body => onSave(body, draft.rule_id)}
          onCancel={() => onEdit(undefined)}
        />
      )}
      {historyRule && <RuleHistoryModal rule={historyRule} onClose={() => setHistoryRule(null)} />}
    </div>
  )
}
