import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { ConnectivityState, DeviceRow, IncidentRow, OverviewSnapshot } from '../types'
import { deviceStatus, formatAge, formatTime, formatValue } from '../api'
import { incidentSeverity, severityTone } from '../utils'
import {
  BatteryBar,
  Card,
  DonutChart,
  EmptyState,
  FilterChip,
  KpiCard,
  SignalWave,
  Sparkline,
  StatusPill,
  statusToneForConnectivity,
  statusToneForDelivery,
  statusToneForIncident
} from '../components/ui'
import { FleetMap } from '../components/FleetMap'

interface OverviewProps {
  data: OverviewSnapshot
  selectedDevice: string
  onSelectDevice: (id: string) => void
  onOpenDevice: (id: string) => void
  onInspectIncident: (incident: IncidentRow) => void
  onQuickAcknowledge: (incident: IncidentRow) => void
  onTraceEvent: (eventId: string) => void
  onGoToPage: (page: 'Rules' | 'Health' | 'Incidents' | 'Events') => void
  onQuickNewRule: () => void
  onSendDemo: (deviceId: string, temp: number) => void
  admin: boolean
  canAct: boolean
  live: boolean
  busy: boolean
}

type ConnFilter = 'All' | ConnectivityState
type FeedFilter = 'All' | 'Matched' | 'Replay'
type SortKey = 'site' | 'status' | 'temperature' | 'battery' | 'contact'

export function OverviewPage({
  data,
  selectedDevice,
  onSelectDevice,
  onOpenDevice,
  onInspectIncident,
  onQuickAcknowledge,
  onTraceEvent,
  onGoToPage,
  onQuickNewRule,
  onSendDemo,
  admin,
  canAct,
  live,
  busy
}: OverviewProps) {
  const [connFilter, setConnFilter] = useState<ConnFilter>('All')
  const [feedFilter, setFeedFilter] = useState<FeedFilter>('All')
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('site')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [clockTick, setClockTick] = useState(0)
  const [peekDeviceId, setPeekDeviceId] = useState<string | null>(null)
  const prevEventIds = useRef<Set<string>>(new Set())
  const [freshEventIds, setFreshEventIds] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!peekDeviceId) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPeekDeviceId(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [peekDeviceId])

  // Lightweight 1s live elapsed-time ticker for "Seen Xs ago"
  useEffect(() => {
    const t = window.setInterval(() => setClockTick(c => c + 1), 1000)
    return () => window.clearInterval(t)
  }, [])
  const liveNow = Math.max(data.now, Date.now() + (clockTick * 0))

  // Build real temperature sparkline arrays from backend per-device summary (falls back to recent events)
  const sparkByDevice = useMemo(() => {
    const map = new Map<string, number[]>()
    if (data.sparklines) {
      for (const [devId, vals] of Object.entries(data.sparklines)) {
        map.set(devId, vals.map(v => Number(v)).filter(Number.isFinite))
      }
      return map
    }
    for (const ev of [...data.events].reverse()) {
      if (ev.kind !== 'temperature') continue
      const arr = map.get(ev.device) || []
      arr.push(Number(ev.reading))
      if (arr.length > 10) arr.shift()
      map.set(ev.device, arr)
    }
    return map
  }, [data.sparklines, data.events])

  useEffect(() => {
    const incoming = new Set(data.events.map(e => e.id))
    if (prevEventIds.current.size > 0) {
      const added = new Set<string>()
      incoming.forEach(id => {
        if (!prevEventIds.current.has(id)) added.add(id)
      })
      if (added.size > 0) {
        setFreshEventIds(added)
        const timer = window.setTimeout(() => setFreshEventIds(new Set()), 1200)
        prevEventIds.current = incoming
        return () => window.clearTimeout(timer)
      }
    }
    prevEventIds.current = incoming
  }, [data.events])

  const counts = useMemo(() => {
    let online = 0, offline = 0, neverSeen = 0
    for (const d of data.devices) {
      const st = deviceStatus(d, data.now)
      if (st === 'Online') online++
      else if (st === 'Offline') offline++
      else neverSeen++
    }
    return { online, offline, neverSeen }
  }, [data.devices, data.now])

  const activeIncidents = useMemo(
    () => data.incidents.filter(i => (!selectedDevice || i.device === selectedDevice) && i.state !== 'RESOLVED'),
    [data.incidents, selectedDevice]
  )

  const openByDevice = useMemo(() => {
    const map = new Map<string, number>()
    for (const i of activeIncidents) map.set(i.device, (map.get(i.device) || 0) + 1)
    return map
  }, [activeIncidents])

  const openByDeviceAll = useMemo(() => {
    const map = new Map<string, number>()
    for (const i of data.incidents) {
      if (i.state !== 'RESOLVED') map.set(i.device, (map.get(i.device) || 0) + 1)
    }
    return map
  }, [data.incidents])

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase()
    const rows = data.devices.filter(d => {
      if (selectedDevice && d.id !== selectedDevice) return false
      if (connFilter !== 'All' && deviceStatus(d, data.now) !== connFilter) return false
      if (q && !d.id.toLowerCase().includes(q) && !d.site.toLowerCase().includes(q)) return false
      return true
    })
    const dir = sortDir === 'asc' ? 1 : -1
    const rank = (d: DeviceRow) => {
      const s = deviceStatus(d, data.now)
      return s === 'Offline' ? 0 : s === 'Never seen' ? 1 : 2
    }
    return [...rows].sort((a, b) => {
      switch (sortKey) {
        case 'status': return (rank(a) - rank(b)) * dir
        case 'temperature': return ((Number(a.temperature ?? -9999)) - (Number(b.temperature ?? -9999))) * dir
        case 'battery': return ((Number(a.battery ?? -1)) - (Number(b.battery ?? -1))) * dir
        case 'contact': return ((a.contact ?? 0) - (b.contact ?? 0)) * dir
        default: return a.site.localeCompare(b.site) * dir || a.id.localeCompare(b.id)
      }
    })
  }, [data.devices, data.now, selectedDevice, connFilter, search, sortKey, sortDir])

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortKey(key); setSortDir(key === 'site' ? 'asc' : 'desc') }
  }

  const recentEvents = useMemo(() => {
    return data.events.filter(e => {
      if (selectedDevice && e.device !== selectedDevice) return false
      if (feedFilter === 'Replay' && !e.replay) return false
      if (feedFilter === 'Matched') {
        const r = (e.reason || '').toLowerCase()
        if (!r.includes('opened') && !r.includes('grouped')) return false
      }
      return true
    }).slice(0, 8)
  }, [data.events, selectedDevice, feedFilter])

  const ruleBreakdown = useMemo(() => {
    const enabled = data.rules.filter(r => r.enabled).length
    const threshold = data.rules.filter(r => r.kind === 'THRESHOLD').length
    const smoke = data.rules.filter(r => r.kind === 'NAMED_EVENT').length
    const inactivity = data.rules.filter(r => r.kind === 'INACTIVITY').length
    return { total: data.rules.length, enabled, threshold, smoke, inactivity }
  }, [data.rules])

  const totalDevices = Math.max(1, data.devices.length)
  const onlinePct = Math.round((counts.online / totalDevices) * 100)
  const offlinePct = Math.round((counts.offline / totalDevices) * 100)
  const neverPct = Math.max(0, 100 - onlinePct - offlinePct)

  const urgentIncident = useMemo(() => {
    const rank = (s: string) => s === 'CRITICAL' ? 0 : s === 'WARNING' ? 1 : 2
    const opens = activeIncidents.filter(i => i.state === 'OPEN')
    if (opens.length) return [...opens].sort((a, b) => rank(incidentSeverity(a)) - rank(incidentSeverity(b)))[0]
    return activeIncidents[0]
  }, [activeIncidents])
  const hasCritical = data.open > 0
  const hasWarning = !hasCritical && (data.ack > 0 || counts.offline > 0)
  const bannerClass = hasCritical ? 'alert-critical' : hasWarning ? 'alert-warning' : 'alert-healthy'
  const bannerTone = hasCritical ? 'red' : hasWarning ? 'amber' : 'green'
  const bannerLabel = hasCritical ? 'Action required' : hasWarning ? 'Monitoring' : 'All systems healthy'
  const bannerHeadline = hasCritical
    ? `${data.open} open incident${data.open === 1 ? ' needs' : 's need'} operator attention`
    : hasWarning
      ? `${data.ack} acknowledged · ${counts.offline} offline device${counts.offline === 1 ? '' : 's'}`
      : `All ${counts.online} reporting device${counts.online === 1 ? '' : 's'} operating normally`
  const bannerSub = hasCritical && urgentIncident
    ? `Most urgent: #${urgentIncident.id} · ${urgentIncident.device} · ${urgentIncident.name} (${urgentIncident.matches ?? 1} match${urgentIncident.matches === 1 ? '' : 'es'})`
    : hasWarning
      ? 'Review active incidents or inspect offline devices below.'
      : 'Zero unresolved incidents across monitored sites.'

  const sortArrow = (key: SortKey) => sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''

  return (
    <div className="space-y-5 page-enter">
      {/* 1. Alert banner */}
      <section className={`${bannerClass} rounded-xl p-4 sm:px-5 sm:py-4 transition-colors duration-200`}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill label={bannerLabel} tone={bannerTone} pulse={hasCritical} />
              <span className="text-xs opacity-80 tabular-nums">Synced {formatTime(data.now)}</span>
            </div>
            <h2 className="font-display text-lg font-semibold text-slate-900">{bannerHeadline}</h2>
            <p className="text-sm text-slate-700 break-words">{bannerSub}</p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {urgentIncident && canAct && urgentIncident.state === 'OPEN' && (
              <button
                type="button"
                className="btn-primary"
                disabled={!live || busy}
                onClick={() => onQuickAcknowledge(urgentIncident)}
              >
                Acknowledge #{urgentIncident.id}
              </button>
            )}
            {urgentIncident && (
              <button
                type="button"
                className={canAct && urgentIncident.state === 'OPEN' ? 'btn-secondary' : 'btn-primary'}
                onClick={() => onInspectIncident(urgentIncident)}
              >
                Inspect #{urgentIncident.id}
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={() => onGoToPage('Incidents')}
            >
              View queue
            </button>
          </div>
        </div>
      </section>

      {/* 2. Executive KPI row — neutral by default, tint ONLY on active anomalies */}
      <section aria-label="Fleet KPIs" className="stagger-grid grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard label="Registered" value={data.devices.length} sublabel="across sites" accentDot="neutral" />
        <KpiCard
          label="Online rate"
          value={`${onlinePct}%`}
          sublabel={`${counts.online} of ${data.devices.length} reporting`}
          accentDot={counts.online > 0 ? 'green' : 'neutral'}
          pulseDot={counts.online > 0}
          valueClass={counts.online > 0 ? 'text-[#047857]' : 'text-[#111827]'}
        />
        <KpiCard
          label="Offline / unseen"
          value={counts.offline + counts.neverSeen}
          sublabel={`${counts.offline} offline · ${counts.neverSeen} never`}
          accentDot={counts.offline > 0 ? 'red' : counts.neverSeen > 0 ? 'amber' : 'neutral'}
          pulseDot={counts.offline > 0}
          tint={counts.offline > 0 ? 'red' : undefined}
          valueClass={counts.offline > 0 ? 'text-[#B91C1C]' : 'text-[#111827]'}
        />
        <KpiCard
          label="Open incidents"
          value={data.open}
          sublabel="awaiting owner"
          accentDot={data.open > 0 ? 'red' : 'neutral'}
          pulseDot={data.open > 0}
          tint={data.open > 0 ? 'red' : undefined}
          valueClass={data.open > 0 ? 'text-[#B91C1C]' : 'text-[#111827]'}
        />
        <KpiCard
          label="Acknowledged"
          value={data.ack}
          sublabel="in progress"
          accentDot={data.ack > 0 ? 'amber' : 'neutral'}
          tint={data.ack > 0 ? 'amber' : undefined}
          valueClass={data.ack > 0 ? 'text-[#B45309]' : 'text-[#111827]'}
        />
        <KpiCard
          label="Events · 5 min"
          value={data.recent}
          sublabel={`${data.health.waiting} queued · ${data.health.failed} failed`}
          accentDot="teal"
          valueClass="text-[#0F766E]"
        />
      </section>

      {/* 3. Structured Fleet Health Donut + Rules + Worker + Interactive India Map */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-7 grid gap-4 sm:grid-cols-2">
          <Card className="p-4 sm:col-span-2 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4 min-w-0">
              <DonutChart
                size={84}
                centerValue={`${onlinePct}%`}
                centerLabel="online"
                segments={[
                  { value: counts.online, color: '#16A34A', label: 'Online' },
                  { value: counts.offline, color: '#DC2626', label: 'Offline' },
                  { value: counts.neverSeen, color: '#94A3B8', label: 'Never seen' }
                ]}
              />
              <div className="space-y-1.5 min-w-0">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900">Fleet connectivity</h3>
                  <p className="text-xs text-slate-500 tabular-nums">{data.devices.length} registered sites reporting</p>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600 tabular-nums">
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#16A34A]" />Online {counts.online}</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#DC2626]" />Offline {counts.offline}</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#94A3B8]" />Never seen {counts.neverSeen}</span>
                </div>
              </div>
            </div>
            <div className="flex h-2.5 w-full sm:w-36 shrink-0 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`Online ${onlinePct}%, Offline ${offlinePct}%, Never seen ${neverPct}%`}>
              {onlinePct > 0 && <div className="bg-[#16A34A] progress-animated transition-all duration-500" style={{ width: `${onlinePct}%` }} />}
              {offlinePct > 0 && <div className="bg-[#DC2626] progress-animated transition-all duration-500" style={{ width: `${offlinePct}%` }} />}
              {neverPct > 0 && <div className="bg-[#94A3B8] transition-all duration-500" style={{ width: `${neverPct}%` }} />}
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">Active rules</h3>
              <div className="flex items-center gap-2">
                {admin && (
                  <button type="button" className="text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer" disabled={!live || busy} onClick={onQuickNewRule}>
                    + New
                  </button>
                )}
                <button type="button" className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer" onClick={() => onGoToPage('Rules')}>
                  Manage →
                </button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
              <div className="card-subtle rounded-lg py-2 px-1">
                <p className="font-display text-lg font-semibold text-[#111827]">{ruleBreakdown.threshold}</p>
                <p className="text-[10px] font-medium uppercase tracking-wide text-slate-500">Threshold</p>
              </div>
              <div className="card-subtle rounded-lg py-2 px-1">
                <p className="font-display text-lg font-semibold text-[#111827]">{ruleBreakdown.smoke}</p>
                <p className="text-[10px] font-medium uppercase tracking-wide text-slate-500">Smoke</p>
              </div>
              <div className="card-subtle rounded-lg py-2 px-1">
                <p className="font-display text-lg font-semibold text-[#111827]">{ruleBreakdown.inactivity}</p>
                <p className="text-[10px] font-medium uppercase tracking-wide text-slate-500">Inactivity</p>
              </div>
            </div>
            <p className="text-xs text-slate-500">{ruleBreakdown.enabled} enabled of {ruleBreakdown.total} configured rules</p>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">Worker &amp; queue</h3>
              <button type="button" className="text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer" onClick={() => onGoToPage('Health')}>
                Diagnostics →
              </button>
            </div>
            <SignalWave active={data.health.workerEnabled !== false} />
            <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
              <div className="card-subtle rounded-lg p-2">
                <span className="text-slate-500 block">Worker</span>
                <b className={data.health.workerEnabled === false ? 'text-[#B45309]' : 'text-[#15803D]'}>
                  {data.health.workerEnabled === false ? 'Paused' : 'Active'}
                </b>
              </div>
              <div className="card-subtle rounded-lg p-2">
                <span className="text-slate-500 block">Heartbeat age</span>
                <b className="text-slate-900">{formatAge(data.health.lastRunAgeMs)}</b>
              </div>
            </div>
            <p className="text-xs text-slate-500 tabular-nums">
              {data.health.notificationsPending ?? 0} pending · {data.health.notificationsFailed ?? 0} failed notifications
            </p>
          </Card>
        </div>

        <Card className="lg:col-span-5 p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2 mb-1">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">Regional fleet map</h3>
              <p className="text-[11px] text-slate-500">Hover any site for live readings · click for quick peek</p>
            </div>
            <StatusPill label={`${data.devices.length} sites`} tone="teal" dot={false} className="!text-[10px]" />
          </div>
          <FleetMap
            devices={data.devices}
            now={data.now}
            openByDevice={openByDeviceAll}
            selectedDevice={selectedDevice}
            onSelectDevice={dev => setPeekDeviceId(dev.id)}
          />
        </Card>
      </div>

      {/* 4. Filterable & sortable Fleet Devices table */}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#E2E8F0] p-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">Fleet devices</h2>
            <p className="text-xs text-slate-500">Click column headers to sort, or select any device for trends and incidents.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Search devices"
              placeholder="Search site or ID…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="relay-input !min-h-[36px] !w-full sm:!w-44"
            />
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by connectivity">
              <FilterChip label="All" active={connFilter === 'All'} count={data.devices.length} onClick={() => setConnFilter('All')} />
              <FilterChip label="Online" active={connFilter === 'Online'} count={counts.online} onClick={() => setConnFilter('Online')} />
              <FilterChip label="Offline" active={connFilter === 'Offline'} count={counts.offline} onClick={() => setConnFilter('Offline')} />
              <FilterChip label="Never seen" active={connFilter === 'Never seen'} count={counts.neverSeen} onClick={() => setConnFilter('Never seen')} />
            </div>
          </div>
        </div>

        {filteredDevices.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No matching devices"
              description="Try clearing the site, search, or connectivity filter."
              action={
                <button type="button" className="btn-secondary !min-h-[36px] !text-xs" onClick={() => { setConnFilter('All'); setSearch(''); onSelectDevice('') }}>
                  Reset filters
                </button>
              }
            />
          </div>
        ) : (
          <>
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                    <th className="px-5 py-3"><button type="button" className="hover:text-slate-900 cursor-pointer" onClick={() => toggleSort('site')}>SITE · DEVICE{sortArrow('site')}</button></th>
                    <th className="px-4 py-3"><button type="button" className="hover:text-slate-900 cursor-pointer" onClick={() => toggleSort('status')}>STATUS{sortArrow('status')}</button></th>
                    <th className="px-4 py-3"><button type="button" className="hover:text-slate-900 cursor-pointer" onClick={() => toggleSort('temperature')}>TEMPERATURE{sortArrow('temperature')}</button></th>
                    <th className="px-4 py-3">TREND</th>
                    <th className="px-4 py-3"><button type="button" className="hover:text-slate-900 cursor-pointer" onClick={() => toggleSort('battery')}>BATTERY{sortArrow('battery')}</button></th>
                    <th className="px-4 py-3">SMOKE</th>
                    <th className="px-4 py-3"><button type="button" className="hover:text-slate-900 cursor-pointer" onClick={() => toggleSort('contact')}>LAST CONTACT{sortArrow('contact')}</button></th>
                    <th className="px-4 py-3">INCIDENTS</th>
                    <th className="px-5 py-3 text-right">ACTION</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {filteredDevices.map(d => {
                    const st = deviceStatus(d, data.now)
                    const activeCount = openByDevice.get(d.id) || 0
                    return (
                      <tr key={d.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-5 py-3.5 align-middle">
                          <button type="button" onClick={() => setPeekDeviceId(d.id)} className="text-left group cursor-pointer" title="Click for quick peek">
                            <span className="font-display text-sm font-semibold text-slate-900 group-hover:text-[#0F766E]">{d.site}</span>
                            <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-600">{d.id}</span>
                          </button>
                        </td>
                        <td className="px-4 py-3.5 align-middle"><StatusPill label={st} tone={statusToneForConnectivity(st)} pulse={st === 'Offline'} /></td>
                        <td className="px-4 py-3.5 align-middle tabular-nums text-sm font-semibold text-slate-900">
                          {formatValue('temperature', d.temperature)}
                          {d.temperatureAt ? <span className="block text-[11px] font-normal text-slate-500">{formatTime(d.temperatureAt)}</span> : null}
                        </td>
                        <td className="px-4 py-3.5 align-middle">
                          <Sparkline values={sparkByDevice.get(d.id) || []} tone={activeCount > 0 ? 'red' : 'teal'} />
                        </td>
                        <td className="px-4 py-3.5 align-middle"><BatteryBar value={d.battery} /></td>
                        <td className="px-4 py-3.5 align-middle">
                          {d.smoke == null ? <span className="text-sm text-slate-400">—</span> : Number(d.smoke) > 0 ? <StatusPill label="Smoke" tone="red" pulse /> : <StatusPill label="Clear" tone="green" />}
                        </td>
                        <td className="px-4 py-3.5 align-middle tabular-nums text-xs text-slate-600">
                          {d.contact ? `${formatAge(Math.max(0, liveNow - d.contact))} ago` : 'Never'}
                          {d.contact ? <span className="block text-[11px] text-slate-400">{formatTime(d.contact)}</span> : null}
                        </td>
                        <td className="px-4 py-3.5 align-middle">{activeCount > 0 ? <StatusPill label={`${activeCount} active`} tone="red" /> : <span className="text-xs text-slate-500">None</span>}</td>
                        <td className="px-5 py-3.5 align-middle text-right">
                          <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={() => onOpenDevice(d.id)}>Inspect</button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid gap-3 p-4 sm:grid-cols-2 lg:hidden">
              {filteredDevices.map(d => {
                const st = deviceStatus(d, data.now)
                const activeCount = openByDevice.get(d.id) || 0
                return (
                  <article key={d.id} className="card-subtle rounded-xl p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-display text-sm font-semibold text-slate-900">{d.site}</p>
                        <p className="text-xs font-semibold text-slate-500">{d.id}</p>
                      </div>
                      <StatusPill label={st} tone={statusToneForConnectivity(st)} />
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                      <div><span className="block text-slate-500">Temp</span><b className="text-slate-900">{formatValue('temperature', d.temperature)}</b></div>
                      <div><span className="block text-slate-500">Battery</span><b className="text-slate-900">{formatValue('battery', d.battery)}</b></div>
                      <div><span className="block text-slate-500">Smoke</span><b className="text-slate-900">{formatValue('smoke_detected', d.smoke)}</b></div>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E2E8F0] text-xs">
                      <span className="text-slate-500 tabular-nums">Seen {formatTime(d.contact)}{activeCount > 0 ? ` · ${activeCount} active` : ''}</span>
                      <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" onClick={() => onOpenDevice(d.id)}>Details →</button>
                    </div>
                  </article>
                )
              })}
            </div>
          </>
        )}
      </Card>

      {/* Optional Demo Send Strip */}
      {admin && data.health.demo && (
        <Card className="p-4 sm:px-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Simulator quick send · <span className="text-[#0F766E]">{selectedDevice || 'D1'}</span>
            </h3>
            <p className="text-xs text-slate-500">Local demo control — sends a live temperature reading via POST /api/v1/events.</p>
          </div>
          <fieldset disabled={!live || busy} className="flex flex-wrap gap-2 border-0 p-0">
            {[75, 95, 96, 72].map(val => (
              <button
                key={val}
                type="button"
                className={val >= 95 ? 'btn-danger-outline !min-h-[36px] whitespace-nowrap' : 'btn-secondary !min-h-[36px] !text-xs whitespace-nowrap'}
                onClick={() => onSendDemo(selectedDevice || 'D1', val)}
              >
                Send {val}°C
              </button>
            ))}
          </fieldset>
        </Card>
      )}

      {/* 5. Active Incidents + Live Activity Feed */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="overflow-hidden min-w-0">
          <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-3.5 sm:px-5">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">Active incidents</h2>
              <p className="text-xs text-slate-500">Open and acknowledged cases requiring tracking.</p>
            </div>
            <span className="text-xs font-semibold text-slate-500 tabular-nums whitespace-nowrap">{activeIncidents.length} active</span>
          </div>
          {activeIncidents.length === 0 ? (
            <div className="p-5">
              <EmptyState title="No active incidents" description="All alerts for this view are resolved." />
            </div>
          ) : (
            <ul className="divide-y divide-[#E2E8F0]">
              {activeIncidents.map(inc => (
                <li key={inc.id} className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5 hover:bg-slate-50/80 transition-colors">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-sm font-semibold text-slate-900 tabular-nums">#{inc.id}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-700">{inc.device}</span>
                      <StatusPill label={inc.state} tone={statusToneForIncident(inc.state)} pulse={inc.state === 'OPEN'} />
                      <StatusPill label={incidentSeverity(inc)} tone={severityTone(incidentSeverity(inc))} dot={false} className="!py-0 !text-[10px]" />
                    </div>
                    <p className="text-sm font-medium text-slate-800 break-words">{inc.name}</p>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                      <span>{inc.matches ?? 0} match{inc.matches === 1 ? '' : 'es'}</span>
                      <span>·</span>
                      <StatusPill label={inc.delivery || 'Imported'} tone={statusToneForDelivery(inc.delivery)} dot={false} className="!py-0 !text-[10px]" />
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-1.5 shrink-0">
                    {canAct && inc.state === 'OPEN' && (
                      <button type="button" className="btn-primary !min-h-[34px] !px-2.5 !text-xs" disabled={!live || busy} onClick={() => onQuickAcknowledge(inc)}>Ack</button>
                    )}
                    <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={() => onInspectIncident(inc)}>Inspect</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="overflow-hidden min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-3.5 sm:px-5">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">Live activity</h2>
              <p className="text-xs text-slate-500">Real-time event feed with decision outcomes.</p>
            </div>
            <div className="flex gap-1">
              {(['All', 'Matched', 'Replay'] as FeedFilter[]).map(f => (
                <FilterChip key={f} label={f} active={feedFilter === f} onClick={() => setFeedFilter(f)} />
              ))}
            </div>
          </div>
          {recentEvents.length === 0 ? (
            <div className="p-5">
              <EmptyState title="No matching events" description="Adjust the feed filter or send a reading." />
            </div>
          ) : (
            <ul className="divide-y divide-[#E2E8F0]">
              {recentEvents.map(ev => (
                <li key={ev.id} className={`flex items-start justify-between gap-3 px-4 py-3 sm:px-5 hover:bg-slate-50/80 transition-colors ${freshEventIds.has(ev.id) ? 'live-flash' : ''}`}>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                      <span className="text-slate-500">{formatTime(ev.received)}</span>
                      <span className="font-semibold text-[#0F766E]">{ev.device}</span>
                      <b className="text-slate-900">{formatValue(ev.kind, ev.reading)}</b>
                      {ev.replay && <StatusPill label="Replay" tone="amber" dot={false} className="!py-0 !text-[10px]" />}
                    </div>
                    <p className="text-xs text-slate-600 break-words">{ev.reason || ev.status}</p>
                  </div>
                  <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs shrink-0" onClick={() => onTraceEvent(ev.id)}>Trace</button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Device Quick-Peek slide-over drawer */}
      {(() => {
        const peekDev = peekDeviceId ? data.devices.find(d => d.id === peekDeviceId) : null
        if (!peekDev) return null
        const pStatus = deviceStatus(peekDev, data.now)
        const pIncidents = activeIncidents.filter(i => i.device === peekDev.id)
        const pSpark = sparkByDevice.get(peekDev.id) || []
        return (
          <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Quick peek ${peekDev.site}`}>
            <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-[2px]" onClick={() => setPeekDeviceId(null)} aria-hidden="true" />
            <aside className="drawer-enter relative z-10 flex w-full max-w-md flex-col bg-white shadow-2xl border-l border-[#E2E8F0]">
              <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-5 py-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-display text-lg font-semibold text-slate-900">{peekDev.site}</h3>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-600">{peekDev.id}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <StatusPill label={pStatus} tone={statusToneForConnectivity(pStatus)} pulse={pStatus === 'Offline'} />
                    <span className="text-xs text-slate-500 tabular-nums">
                      {peekDev.contact ? `Seen ${formatAge(Math.max(0, liveNow - peekDev.contact))} ago` : 'Awaiting heartbeat'}
                    </span>
                  </div>
                </div>
                <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" onClick={() => setPeekDeviceId(null)}>Close</button>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-5">
                <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
                  <div className="card-subtle rounded-xl p-3">
                    <span className="text-slate-500 block">Temperature</span>
                    <b className="mt-1 block font-display text-base text-slate-900">{formatValue('temperature', peekDev.temperature)}</b>
                  </div>
                  <div className="card-subtle rounded-xl p-3">
                    <span className="text-slate-500 block">Battery</span>
                    <div className="mt-1.5"><BatteryBar value={peekDev.battery} /></div>
                  </div>
                  <div className="card-subtle rounded-xl p-3">
                    <span className="text-slate-500 block">Smoke</span>
                    <div className="mt-1.5">
                      {peekDev.smoke == null ? <b className="text-slate-400">—</b> : Number(peekDev.smoke) > 0 ? <StatusPill label="Smoke" tone="red" className="!px-1.5 !py-0 !text-[10px]" /> : <StatusPill label="Clear" tone="green" className="!px-1.5 !py-0 !text-[10px]" />}
                    </div>
                  </div>
                </div>

                <div className="card-subtle rounded-xl p-4 space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Recent temperature trend</p>
                  {pSpark.length >= 2 ? (
                    <Sparkline values={pSpark} tone={pIncidents.length > 0 ? 'red' : 'teal'} width={340} height={64} />
                  ) : (
                    <p className="text-xs text-slate-500">Not enough temperature readings yet.</p>
                  )}
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Active incidents ({pIncidents.length})</p>
                  {pIncidents.length === 0 ? (
                    <p className="rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2.5 text-xs text-[#166534]">No active incidents on this device.</p>
                  ) : (
                    <ul className="space-y-2">
                      {pIncidents.map(inc => (
                        <li key={inc.id} className="card-subtle rounded-xl p-3 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">#{inc.id} · {inc.name}</p>
                            <StatusPill label={inc.state} tone={statusToneForIncident(inc.state)} dot={false} className="!mt-1 !py-0 !text-[10px]" />
                          </div>
                          <button type="button" className="btn-secondary !min-h-[30px] !px-2.5 !text-xs shrink-0" onClick={() => { setPeekDeviceId(null); onInspectIncident(inc) }}>
                            Inspect
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="border-t border-[#E2E8F0] p-4 flex gap-2">
                <button type="button" className="btn-primary flex-1" onClick={() => { setPeekDeviceId(null); onOpenDevice(peekDev.id) }}>
                  Open full device page →
                </button>
              </div>
            </aside>
          </div>
        )
      })()}
    </div>
  )
}
