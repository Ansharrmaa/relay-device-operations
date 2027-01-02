import React, { useEffect, useMemo, useState } from 'react'
import type { IncidentDetail, IncidentRow, NotificationRow, PageResult } from '../types'
import { formatDateTime, formatTime, formatValue, resolutionWarning } from '../api'
import { exportCsv, exportJson, exportTimestamp, formatDuration, incidentSeverity, severityTone } from '../utils'
import { Card, EmptyState, FilterChip, KpiCard, StatusPill, statusToneForDelivery, statusToneForIncident } from '../components/ui'

interface IncidentDetailsPageProps {
  incidents: IncidentRow[]
  allIncidents: IncidentRow[]
  result?: PageResult<IncidentRow>
  allOpenCount: number
  allAckCount: number
  stateFilter: string
  onStateFilter: (state: string) => void
  onFilterDevice: (deviceId: string) => void
  selectedId?: number
  detail?: IncidentDetail
  detailError: string
  deliveries: NotificationRow[]
  now: number
  note: string
  onNoteChange: (val: string) => void
  canAct: boolean
  live: boolean
  busy: boolean
  detailPanelRef: React.RefObject<HTMLElement | null>
  onInspect: (inc: IncidentRow) => void
  onCloseDetail: () => void
  onAction: (inc: IncidentRow, command: 'acknowledge' | 'resolve') => void
  onBulkAction: (items: IncidentRow[], command: 'acknowledge' | 'resolve', bulkNote: string) => Promise<void>
  onTraceEvent: (eventId: string) => void
  onOpenDevice: (deviceId: string) => void
  onNotify: (msg: string) => void
}

export function IncidentDetailsPage({
  incidents,
  allIncidents,
  result,
  allOpenCount,
  allAckCount,
  stateFilter,
  onStateFilter,
  onFilterDevice,
  selectedId,
  detail,
  detailError,
  deliveries,
  now,
  note,
  onNoteChange,
  canAct,
  live,
  busy,
  detailPanelRef,
  onInspect,
  onCloseDetail,
  onAction,
  onBulkAction,
  onTraceEvent,
  onOpenDevice,
  onNotify
}: IncidentDetailsPageProps) {
  const [checkedIds, setCheckedIds] = useState<Set<number>>(new Set())
  const [bulkNote, setBulkNote] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [reportWindow, setReportWindow] = useState<'7d' | '30d' | 'all'>('all')
  const [activeOnly, setActiveOnly] = useState(false)

  // Drop stale selections if incidents reload or change state
  useEffect(() => {
    setCheckedIds(prev => {
      if (prev.size === 0) return prev
      const visible = new Set(incidents.filter(i => i.state !== 'RESOLVED').map(i => i.id))
      const next = new Set([...prev].filter(id => visible.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [incidents])

  const selected = selectedId !== undefined && detail?.incident?.id === selectedId ? detail.incident : undefined

  const analytics = useMemo(() => {
    const cutoff = reportWindow === '7d' ? now - 7 * 86_400_000 : reportWindow === '30d' ? now - 30 * 86_400_000 : null
    const scoped = cutoff == null ? allIncidents : allIncidents.filter(i => i.opened >= cutoff)
    const ackDurs: number[] = []
    const resDurs: number[] = []
    const byDevice = new Map<string, number>()
    let openInRange = 0, ackInRange = 0
    for (const inc of scoped) {
      byDevice.set(inc.device, (byDevice.get(inc.device) || 0) + 1)
      if (inc.state === 'OPEN') openInRange++
      else if (inc.state === 'ACKNOWLEDGED') ackInRange++
      if (inc.acknowledged && inc.opened && inc.acknowledged >= inc.opened) {
        ackDurs.push(inc.acknowledged - inc.opened)
      }
      if (inc.resolved && inc.opened && inc.resolved >= inc.opened) {
        resDurs.push(inc.resolved - inc.opened)
      }
    }
    const mean = (arr: number[]) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null
    const topDevices = [...byDevice.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
    return {
      mtta: mean(ackDurs),
      mttr: mean(resDurs),
      ackSamples: ackDurs.length,
      resSamples: resDurs.length,
      openInRange,
      ackInRange,
      total: scoped.length,
      topDevices
    }
  }, [allIncidents, reportWindow, now])

  const displayedIncidents = useMemo(
    () => activeOnly ? incidents.filter(i => i.state !== 'RESOLVED') : incidents,
    [incidents, activeOnly]
  )

  const actionableRows = useMemo(() => displayedIncidents.filter(i => i.state !== 'RESOLVED'), [displayedIncidents])
  const selectedRows = useMemo(() => actionableRows.filter(i => checkedIds.has(i.id)), [actionableRows, checkedIds])
  const openSelected = useMemo(() => selectedRows.filter(i => i.state === 'OPEN'), [selectedRows])
  const ackSelected = useMemo(() => selectedRows.filter(i => i.state === 'ACKNOWLEDGED'), [selectedRows])
  const allActionableChecked = actionableRows.length > 0 && actionableRows.every(i => checkedIds.has(i.id))

  function toggleRow(id: number) {
    setCheckedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    if (allActionableChecked) setCheckedIds(new Set())
    else setCheckedIds(new Set(actionableRows.map(i => i.id)))
  }

  async function runBulk(command: 'acknowledge' | 'resolve') {
    const targets = command === 'acknowledge' ? openSelected : ackSelected
    if (!targets.length) return
    setBulkBusy(true)
    try {
      await onBulkAction(targets, command, bulkNote.trim())
      setCheckedIds(new Set())
      setBulkNote('')
    } finally {
      setBulkBusy(false)
    }
  }

  function handleExportCsv() {
    exportCsv(
      `relay-incidents-${exportTimestamp()}.csv`,
      ['id', 'device', 'ruleId', 'ruleName', 'state', 'delivery', 'matches', 'openedAt', 'acknowledgedAt', 'resolvedAt'],
      incidents.map(i => [
        i.id, i.device, i.rule_id, i.name, i.state, i.delivery || 'Imported', i.matches ?? 0,
        new Date(i.opened).toISOString(),
        i.acknowledged ? new Date(i.acknowledged).toISOString() : '',
        i.resolved ? new Date(i.resolved).toISOString() : ''
      ])
    )
    onNotify(`Exported ${incidents.length} incident${incidents.length === 1 ? '' : 's'} to CSV`)
  }

  function handleExportJson() {
    exportJson(`relay-incidents-${exportTimestamp()}.json`, incidents)
    onNotify(`Exported ${incidents.length} incident${incidents.length === 1 ? '' : 's'} to JSON`)
  }

  const deliveryInfo = useMemo(() => {
    if (!selected) return undefined
    const matched = deliveries.find(n => n.incident === selected.id)
    if (matched) return matched
    const row = incidents.find(i => i.id === selected.id)
    if (!row?.delivery) return undefined
    return { incident: selected.id, recipient: '—', status: row.delivery, attempts: 0, error: row.error } as NotificationRow
  }, [selected, deliveries, incidents])

  const timeline = useMemo(() => {
    if (!selected || !detail) return []
    const items: { at: number; title: string; detail: string; tone: 'red' | 'amber' | 'green' | 'neutral' }[] = [
      { at: selected.opened, title: `Incident #${selected.id} opened`, detail: `Rule #${selected.rule_id} v${selected.opening_version} triggered on ${selected.device}`, tone: 'red' }
    ]
    for (const ev of [...(detail.evidence || [])].reverse()) {
      items.push({ at: ev.checked, title: ev.sample ? `Evidence matched (${formatValue(ev.metric, ev.reading)})` : 'Inactivity detected', detail: ev.reason, tone: 'neutral' })
    }
    for (const act of detail.actions || []) {
      items.push({ at: act.acted, title: `${act.state} by ${act.actor}`, detail: act.note || 'No note recorded.', tone: act.state === 'RESOLVED' ? 'green' : 'amber' })
    }
    return items.sort((a, b) => a.at - b.at)
  }, [selected, detail])

  const warning = selected && detail ? resolutionWarning(detail, now) : ''

  return (
    <div className="space-y-5 page-enter">
      {selectedId !== undefined && !selected && !detailError && (
        <Card className="p-5"><p className="text-sm text-slate-600" role="status">Loading incident #{selectedId}…</p></Card>
      )}

      {selected && detail && (
        <article
          ref={detailPanelRef}
          tabIndex={-1}
          aria-label={`Incident #${selected.id}`}
          className="card rounded-2xl p-4 sm:p-6 space-y-5 focus:outline-none border-[#0F766E]/25"
        >
          {/* Header */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-[#E2E8F0] pb-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <b className="font-display text-xl font-semibold text-slate-900 tabular-nums">#{selected.id} · {selected.name}</b>
                <StatusPill label={selected.state} tone={statusToneForIncident(selected.state)} />
                <StatusPill label={incidentSeverity(selected)} tone={severityTone(incidentSeverity(selected))} dot={false} />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
                <button type="button" onClick={() => onOpenDevice(selected.device)} className="rounded bg-[#F0FDFA] border border-[#99F6E4] px-2 py-0.5 font-semibold text-[#0F766E] hover:bg-[#CCFBF1] cursor-pointer">
                  {selected.device}
                </button>
                <span>Rule #{selected.rule_id} v{selected.opening_version}</span>
                <span>·</span>
                <span>Opened {formatDateTime(selected.opened)}</span>
                <span>·</span>
                <span>Revision {selected.revision}</span>
              </div>
            </div>
            <button type="button" className="btn-secondary !min-h-[36px] !px-3 !text-xs shrink-0 self-start" onClick={onCloseDetail}>Close details</button>
          </div>

          {/* Notification delivery card */}
          <div className="card-subtle rounded-xl p-3.5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Notification status</p>
              <p className="text-xs text-slate-700">
                {deliveryInfo
                  ? `Recipient: ${deliveryInfo.recipient || '—'}${deliveryInfo.attempts ? ` · ${deliveryInfo.attempts} attempt${deliveryInfo.attempts === 1 ? '' : 's'}` : ''}${deliveryInfo.error ? ` · ${deliveryInfo.error}` : ''}`
                  : 'Imported historical record — no delivery job tracked.'}
              </p>
            </div>
            <StatusPill label={deliveryInfo?.status || 'Imported'} tone={statusToneForDelivery(deliveryInfo?.status)} className="self-start sm:self-center shrink-0" />
          </div>

          {warning && (
            <div role="status" className="alert-warning rounded-xl px-4 py-3 text-xs">{warning}</div>
          )}

          {/* Action bar */}
          {canAct && selected.state !== 'RESOLVED' ? (
            <fieldset disabled={busy || !live || !!detailError} className="card-subtle rounded-xl p-4 space-y-2.5 border-0">
              <legend className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 float-left w-full mb-1">
                {selected.state === 'OPEN' ? 'Take ownership' : 'Resolve incident'}
              </legend>
              <div className="flex flex-col gap-2 sm:flex-row clear-both">
                <input
                  className="relay-input flex-1"
                  aria-label="Note"
                  placeholder={selected.state === 'OPEN' ? 'Optional acknowledgement note…' : 'Optional repair / resolution note…'}
                  maxLength={500}
                  value={note}
                  onChange={e => onNoteChange(e.target.value)}
                />
                <button type="button" className="btn-primary shrink-0" onClick={() => onAction(selected, selected.state === 'OPEN' ? 'acknowledge' : 'resolve')}>
                  {selected.state === 'OPEN' ? 'Acknowledge' : 'Confirm resolution'}
                </button>
              </div>
              {!live && <p className="text-xs text-[#B45309]">Actions are disabled while the live connection is interrupted.</p>}
            </fieldset>
          ) : !canAct && selected.state !== 'RESOLVED' ? (
            <p className="text-xs text-slate-500">Read-only access: only Operators and Administrators can acknowledge or resolve incidents.</p>
          ) : null}

          {/* Evidence + Timeline */}
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-2.5 min-w-0">
              <h3 className="font-display text-sm font-semibold text-slate-900">Evidence ({(detail.evidence || []).length})</h3>
              {(detail.evidence || []).length === 0 ? (
                <EmptyState title="No evidence attached" />
              ) : (
                <ul className="divide-y divide-[#E2E8F0] rounded-xl border border-[#E2E8F0] bg-white">
                  {detail.evidence.map(ev => (
                    <li key={ev.id} className="flex items-start justify-between gap-3 p-3.5 text-xs">
                      <div className="min-w-0 space-y-0.5 tabular-nums">
                        <div className="flex flex-wrap items-center gap-2">
                          <b className="text-slate-900">{formatTime(ev.checked)}</b>
                          {ev.sample ? (
                            <span className="font-semibold text-[#0F766E]">{formatValue(ev.metric, ev.reading)}</span>
                          ) : (
                            <StatusPill label="Silence" tone="amber" dot={false} className="!py-0 !text-[10px]" />
                          )}
                        </div>
                        <p className="text-slate-700 break-words">{ev.reason}</p>
                        <p className="text-slate-500 break-all">{ev.sample ? `Event ${ev.sample}` : `Last contact ${formatTime(ev.last_contact)}`} · Rule v{ev.version}</p>
                      </div>
                      {ev.sample && (
                        <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs shrink-0" onClick={() => onTraceEvent(ev.sample!)}>Trace</button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2.5 min-w-0">
              <h3 className="font-display text-sm font-semibold text-slate-900">Timeline</h3>
              <ol className="relative space-y-3 border-l-2 border-[#E2E8F0] pl-4 ml-1.5">
                {timeline.map((item, idx) => {
                  const dot = item.tone === 'red' ? 'bg-[#DC2626]' : item.tone === 'amber' ? 'bg-[#D97706]' : item.tone === 'green' ? 'bg-[#16A34A]' : 'bg-[#64748B]'
                  return (
                    <li key={idx} className="relative">
                      <span className={`absolute -left-[22px] top-2 h-2.5 w-2.5 rounded-full ring-4 ring-white ${dot}`} aria-hidden="true" />
                      <div className="card-subtle rounded-xl p-3 space-y-0.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <b className="text-slate-900">{item.title}</b>
                          <span className="text-slate-500 tabular-nums">{formatTime(item.at)}</span>
                        </div>
                        <p className="text-slate-600 break-words">{item.detail}</p>
                      </div>
                    </li>
                  )
                })}
              </ol>
            </div>
          </div>
        </article>
      )}

      {/* SRE Incident Analytics & Executive Summary strip */}
      <section aria-label="Incident analytics" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Executive summary</span>
            <div className="no-print inline-flex rounded-lg border border-[#E3E7EE] bg-white p-0.5" role="group" aria-label="Report window">
              {(['7d', '30d', 'all'] as const).map(w => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={reportWindow === w}
                  onClick={() => setReportWindow(w)}
                  className={`rounded-md px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer ${
                    reportWindow === w ? 'bg-[#0F766E] text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {w === 'all' ? 'All' : w}
                </button>
              ))}
            </div>
          </div>
          <button type="button" className="no-print btn-secondary !min-h-[32px] !px-2.5 !text-xs" onClick={() => window.print()}>
            Print / PDF report
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard
            label="MTTA (Ack time)"
            value={formatDuration(analytics.mtta)}
            sublabel={analytics.ackSamples ? `across ${analytics.ackSamples} acknowledged` : 'no ack history in window'}
            accentDot="amber"
          />
          <KpiCard
            label="MTTR (Resolve time)"
            value={formatDuration(analytics.mttr)}
            sublabel={analytics.resSamples ? `across ${analytics.resSamples} resolved` : 'no resolved history in window'}
            accentDot="green"
          />
          <KpiCard
            label="Active backlog"
            value={analytics.openInRange + analytics.ackInRange}
            sublabel={`${analytics.openInRange} open · ${analytics.ackInRange} ack · ${analytics.total} total`}
            accentDot={analytics.openInRange > 0 ? 'red' : 'neutral'}
            pulseDot={analytics.openInRange > 0}
            valueClass={analytics.openInRange > 0 ? 'text-[#B91C1C]' : 'text-slate-900'}
          />
          <article className="card rounded-xl p-4 flex flex-col justify-between min-w-0">
            <span className="text-xs font-medium text-slate-600">Top noisy devices</span>
            {analytics.topDevices.length === 0 ? (
              <p className="mt-2 font-display text-lg font-semibold text-slate-400">None</p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {analytics.topDevices.map(([devId, count]) => (
                  <button
                    key={devId}
                    type="button"
                    onClick={() => onFilterDevice(devId)}
                    className="inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-800 hover:border-[#0F766E] hover:bg-[#F0FDFA] hover:text-[#0F766E] cursor-pointer tabular-nums transition-colors"
                  >
                    {devId} <span className="rounded bg-white px-1 text-[10px] text-slate-500">{count}</span>
                  </button>
                ))}
              </div>
            )}
            <p className="mt-1.5 text-[11px] text-slate-500">Click a device to filter queue</p>
          </article>
        </div>
      </section>

      {/* Incident queue table */}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#E2E8F0] p-4 sm:px-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">Incident queue</h2>
              <p className="text-xs text-slate-500">Filter by lifecycle state, export reports, or run bulk actions.</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" disabled={incidents.length === 0} onClick={handleExportCsv}>
                Export CSV
              </button>
              <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" disabled={incidents.length === 0} onClick={handleExportJson}>
                Export JSON
              </button>
            </div>
          </div>
          <div className="no-print flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter incidents by state">
              <FilterChip label="All" active={stateFilter === '' && !activeOnly} onClick={() => { setActiveOnly(false); onStateFilter('') }} />
              <FilterChip label="Active only" active={activeOnly} count={allOpenCount + allAckCount} onClick={() => { setActiveOnly(a => !a); onStateFilter('') }} />
              <FilterChip label="OPEN" active={stateFilter === 'OPEN'} count={allOpenCount} onClick={() => { setActiveOnly(false); onStateFilter('OPEN') }} />
              <FilterChip label="ACKNOWLEDGED" active={stateFilter === 'ACKNOWLEDGED'} count={allAckCount} onClick={() => { setActiveOnly(false); onStateFilter('ACKNOWLEDGED') }} />
              <FilterChip label="RESOLVED" active={stateFilter === 'RESOLVED'} onClick={() => { setActiveOnly(false); onStateFilter('RESOLVED') }} />
            </div>
          </div>
        </div>

        {/* Bulk action toolbar */}
        {canAct && selectedRows.length > 0 && (
          <div className="flex flex-col gap-2 border-b border-[#99F6E4] bg-[#F0FDFA] px-4 py-3 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="text-xs font-semibold text-[#0F766E] tabular-nums">
              {selectedRows.length} selected ({openSelected.length} open · {ackSelected.length} acknowledged)
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                className="relay-input !min-h-[34px] !text-xs sm:!w-64 bg-white"
                placeholder="Shared note for bulk action (optional)"
                maxLength={500}
                value={bulkNote}
                onChange={e => setBulkNote(e.target.value)}
              />
              <div className="flex flex-wrap gap-1.5">
                {openSelected.length > 0 && (
                  <button type="button" className="btn-primary !min-h-[34px] !px-3 !text-xs" disabled={!live || busy || bulkBusy} onClick={() => runBulk('acknowledge')}>
                    Acknowledge {openSelected.length}
                  </button>
                )}
                {ackSelected.length > 0 && (
                  <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" disabled={!live || busy || bulkBusy} onClick={() => runBulk('resolve')}>
                    Resolve {ackSelected.length}
                  </button>
                )}
                <button type="button" className="btn-secondary !min-h-[34px] !px-2.5 !text-xs" onClick={() => setCheckedIds(new Set())}>
                  Clear
                </button>
              </div>
            </div>
          </div>
        )}

        {!result ? (
          <div className="p-5 space-y-2.5" role="status" aria-label="Loading incidents">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-11 rounded-lg shimmer" />
            ))}
          </div>
        ) : !displayedIncidents.length ? (
          <div className="p-5"><EmptyState title="No incidents for this view" description="Try changing the state, active-only, or site filter." /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                  {canAct && (
                    <th className="no-print w-10 px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label="Select all active incidents"
                        checked={allActionableChecked}
                        disabled={actionableRows.length === 0}
                        onChange={toggleAll}
                        className="h-4 w-4 rounded border-slate-300 text-[#0F766E] accent-[#0F766E] cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="px-5 py-3">Incident</th>
                  <th className="px-4 py-3">Severity</th>
                  <th className="px-4 py-3">Device</th>
                  <th className="px-4 py-3">State</th>
                  <th className="px-4 py-3">Delivery</th>
                  <th className="px-4 py-3">Matches</th>
                  <th className="px-4 py-3">Opened</th>
                  <th className="no-print px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {displayedIncidents.map(inc => {
                  const isSel = inc.id === selectedId
                  const isChecked = checkedIds.has(inc.id)
                  const canCheck = canAct && inc.state !== 'RESOLVED'
                  const sev = incidentSeverity(inc)
                  return (
                    <tr key={inc.id} className={isSel ? 'bg-[#F0FDFA]' : isChecked ? 'bg-teal-50/40' : 'hover:bg-slate-50/80'}>
                      {canAct && (
                        <td className="no-print px-4 py-3">
                          {canCheck ? (
                            <input
                              type="checkbox"
                              aria-label={`Select incident #${inc.id}`}
                              checked={isChecked}
                              onChange={() => toggleRow(inc.id)}
                              className="h-4 w-4 rounded border-slate-300 text-[#0F766E] accent-[#0F766E] cursor-pointer"
                            />
                          ) : (
                            <span className="inline-block h-4 w-4" aria-hidden="true" />
                          )}
                        </td>
                      )}
                      <td className="px-5 py-3 font-medium text-slate-900">#{inc.id} · {inc.name}</td>
                      <td className="px-4 py-3"><StatusPill label={sev} tone={severityTone(sev)} dot={false} className="!py-0 !text-[10px]" /></td>
                      <td className="px-4 py-3"><span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-700">{inc.device}</span></td>
                      <td className="px-4 py-3"><StatusPill label={inc.state} tone={statusToneForIncident(inc.state)} pulse={inc.state === 'OPEN'} /></td>
                      <td className="px-4 py-3"><StatusPill label={inc.delivery || 'Imported'} tone={statusToneForDelivery(inc.delivery)} dot={false} /></td>
                      <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">{inc.matches ?? 0}</td>
                      <td className="px-4 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">{formatDateTime(inc.opened)}</td>
                      <td className="px-5 py-3 text-right">
                        <div className="flex justify-end gap-1.5">
                          {canAct && inc.state === 'OPEN' && !isSel && (
                            <button type="button" className="btn-primary !min-h-[32px] !px-2.5 !text-xs" disabled={!live || busy} onClick={() => onAction(inc, 'acknowledge')}>Ack</button>
                          )}
                          <button type="button" className={isSel ? 'btn-primary !min-h-[32px] !px-3 !text-xs' : 'btn-secondary !min-h-[32px] !px-3 !text-xs'} onClick={() => onInspect(inc)}>
                            {isSel ? 'Viewing' : 'Inspect'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
