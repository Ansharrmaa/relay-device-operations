import React, { useEffect, useMemo, useState } from 'react'
import type { DeviceRow, IncidentRow, OverviewSnapshot, PageResult, RuleRow, SampleRow, TimeRangeKey } from '../types'
import { computeTempStats, deviceStatus, formatAge, formatDateTime, formatTime, formatValue, request } from '../api'
import { TIME_RANGES, rangeCutoffMs } from '../utils'
import {
  Card,
  EmptyState,
  ErrorBanner,
  FilterChip,
  RadialGauge,
  StatusPill,
  statusToneForConnectivity,
  statusToneForDelivery,
  statusToneForIncident
} from '../components/ui'

interface DeviceDetailsProps {
  data: OverviewSnapshot
  selectedDevice: string
  onSelectDevice: (id: string) => void
  onInspectIncident: (incident: IncidentRow) => void
  onTraceEvent: (eventId: string) => void
  historyTick: number
  timeRange: TimeRangeKey
  onTimeRangeChange: (range: TimeRangeKey) => void
}

type ReadingFilter = 'all' | 'temperature' | 'battery' | 'smoke_detected' | 'replay'

function TemperatureChart({
  readings,
  thresholdRule
}: {
  readings: SampleRow[]
  thresholdRule?: RuleRow
}) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null)
  const threshold = thresholdRule?.threshold != null ? Number(thresholdRule.threshold) : null
  const cmp = thresholdRule?.comparison === 'LT' ? 'LT' : 'GT'

  const series = useMemo(
    () => [...readings].filter(r => r.kind === 'temperature').sort((a, b) => a.captured - b.captured),
    [readings]
  )

  const stats = useMemo(() => computeTempStats(series.map(r => Number(r.reading))), [series])

  if (series.length === 0) {
    return (
      <EmptyState
        title="No temperature readings yet"
        description="Once this device reports temperature samples, its trend curve and threshold line will appear here."
      />
    )
  }

  const W = 740
  const H = 240
  const PAD_L = 46
  const PAD_R = 20
  const PAD_T = 22
  const PAD_B = 34
  const innerW = W - PAD_L - PAD_R
  const innerH = H - PAD_T - PAD_B

  const values = series.map(r => Number(r.reading))
  const allY = threshold != null ? [...values, threshold] : values
  const rawMin = Math.min(...allY)
  const rawMax = Math.max(...allY)
  const pad = Math.max(4, (rawMax - rawMin) * 0.16)
  const yMin = Math.floor(rawMin - pad)
  const yMax = Math.ceil(rawMax + pad)
  const ySpan = Math.max(1, yMax - yMin)

  const xAt = (idx: number) => series.length === 1 ? PAD_L + innerW / 2 : PAD_L + (idx / (series.length - 1)) * innerW
  const yAt = (val: number) => PAD_T + innerH - ((val - yMin) / ySpan) * innerH

  const linePath = series.map((r, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(Number(r.reading)).toFixed(1)}`).join(' ')
  const areaPath = series.length > 1
    ? `${linePath} L ${xAt(series.length - 1).toFixed(1)} ${(PAD_T + innerH).toFixed(1)} L ${xAt(0).toFixed(1)} ${(PAD_T + innerH).toFixed(1)} Z`
    : ''

  const gridTicks = Array.from({ length: 5 }, (_, i) => Math.round(yMin + (ySpan * i) / 4))
  const activePoint = activeIdx != null ? series[activeIdx] : null
  const isViolation = (val: number) => threshold != null && (cmp === 'GT' ? val > threshold : val < threshold)

  return (
    <figure className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#0F766E]" />Live</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#DC2626]" />Breaches rule</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full border-2 border-[#D97706] bg-white" />Replay</span>
          {threshold != null && (
            <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dashed border-[#DC2626]" />Limit {cmp === 'GT' ? '>' : '<'} {threshold}°C</span>
          )}
        </div>
        {stats && (
          <div className="flex flex-wrap gap-3 tabular-nums text-[11px] font-medium text-slate-600">
            <span>Min <b className="text-slate-900">{stats.min}°C</b></span>
            <span>Avg <b className="text-slate-900">{stats.avg}°C</b></span>
            <span>Max <b className={isViolation(stats.max) ? 'text-[#B91C1C]' : 'text-slate-900'}>{stats.max}°C</b></span>
          </div>
        )}
      </div>

      <div className="relative card-subtle rounded-xl p-2 sm:p-3 overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[300px] h-auto block" role="img" aria-label={`Temperature chart with ${series.length} readings`}>
          <defs>
            <linearGradient id="tempLightArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0F766E" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#0F766E" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="tempLineGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#0F766E" />
              <stop offset="70%" stopColor="#0F766E" />
              <stop offset="100%" stopColor={values.some(isViolation) ? '#DC2626' : '#0F766E'} />
            </linearGradient>
            <pattern id="dangerHatch" width="8" height="8" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
              <line x1="0" y1="0" x2="0" y2="8" stroke="#DC2626" strokeWidth="1.5" opacity="0.14" />
            </pattern>
          </defs>

          {/* Soft red danger zone shading beyond threshold */}
          {threshold != null && (
            <rect
              x={PAD_L}
              y={cmp === 'GT' ? PAD_T : yAt(threshold)}
              width={innerW}
              height={Math.max(0, cmp === 'GT' ? yAt(threshold) - PAD_T : PAD_T + innerH - yAt(threshold))}
              fill="url(#dangerHatch)"
            />
          )}

          {gridTicks.map(tick => {
            const y = yAt(tick)
            return (
              <g key={tick}>
                <line x1={PAD_L} x2={W - PAD_R} y1={y} y2={y} stroke="#E2E8F0" strokeWidth="1" />
                <text x={PAD_L - 8} y={y + 4} textAnchor="end" fill="#64748B" fontSize="11" className="tabular-nums">{tick}°</text>
              </g>
            )
          })}

          {threshold != null && (
            <line x1={PAD_L} x2={W - PAD_R} y1={yAt(threshold)} y2={yAt(threshold)} stroke="#DC2626" strokeWidth="1.5" strokeDasharray="6 4" opacity="0.85" className="threshold-march" />
          )}

          {areaPath && <path d={areaPath} fill="url(#tempLightArea)" className="chart-area-fade" />}
          {series.length > 1 && <path key={series.map(s => s.id).join(',')} d={linePath} fill="none" stroke="url(#tempLineGrad)" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" className="chart-draw" />}

          {/* Vertical hover crosshair */}
          {activeIdx != null && (
            <line
              x1={xAt(activeIdx)}
              x2={xAt(activeIdx)}
              y1={PAD_T}
              y2={PAD_T + innerH}
              stroke="#0F766E"
              strokeWidth="1"
              strokeDasharray="3 3"
              opacity="0.5"
            />
          )}

          {threshold != null && (
            <g>
              <rect x={PAD_L + 6} y={Math.max(4, yAt(threshold) - 21)} width="98" height="17" rx="4" fill="#FEF2F2" stroke="#FECACA" />
              <text x={PAD_L + 55} y={Math.max(16, yAt(threshold) - 9)} textAnchor="middle" fill="#B91C1C" fontSize="10.5" fontWeight="600">
                {cmp === 'GT' ? '>' : '<'} {threshold}°C limit
              </text>
            </g>
          )}

          {series.map((r, i) => {
            const val = Number(r.reading)
            const x = xAt(i), y = yAt(val)
            const bad = isViolation(val)
            const stroke = r.replay ? '#D97706' : bad ? '#DC2626' : '#0F766E'
            const fill = r.replay ? '#FFFFFF' : bad ? '#DC2626' : '#0F766E'
            return (
              <g key={r.id}>
                {bad && !r.replay && (
                  <circle cx={x} cy={y} r="5" fill="#DC2626" className="breach-halo" aria-hidden="true" />
                )}
                <circle
                  cx={x}
                  cy={y}
                  r={activeIdx === i ? 6.8 : r.replay ? 5 : 4.2}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={r.replay ? 2.2 : 1.5}
                  tabIndex={0}
                  role="button"
                  aria-label={`${val}°C at ${formatTime(r.captured)}${r.replay ? ' (replayed)' : ''}`}
                  onMouseEnter={() => setActiveIdx(i)}
                  onMouseLeave={() => setActiveIdx(null)}
                  onFocus={() => setActiveIdx(i)}
                  onBlur={() => setActiveIdx(null)}
                  className="cursor-pointer transition-all duration-150"
                />
              </g>
            )
          })}

          <text x={PAD_L} y={H - 10} fill="#64748B" fontSize="11" className="tabular-nums">{formatTime(series[0].captured)}</text>
          {series.length > 2 && <text x={W / 2} y={H - 10} textAnchor="middle" fill="#64748B" fontSize="11" className="tabular-nums">{formatTime(series[Math.floor(series.length / 2)].captured)}</text>}
          {series.length > 1 && <text x={W - PAD_R} y={H - 10} textAnchor="end" fill="#64748B" fontSize="11" className="tabular-nums">{formatTime(series[series.length - 1].captured)}</text>}
        </svg>

        {/* Floating glass hover tooltip */}
        {activePoint && activeIdx != null && (
          <div
            className="chart-tooltip pointer-events-none absolute z-20 hidden sm:block w-52 rounded-xl px-3 py-2 text-xs tabular-nums"
            style={{
              left: `${Math.max(4, Math.min(68, (xAt(activeIdx) / W) * 100 - 12))}%`,
              top: '10px'
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <b className={`font-display text-sm ${isViolation(Number(activePoint.reading)) ? 'text-[#B91C1C]' : 'text-[#0F766E]'}`}>
                {formatValue('temperature', activePoint.reading)}
              </b>
              {activePoint.replay && <StatusPill label="Replay" tone="amber" dot={false} className="!py-0 !text-[9px]" />}
            </div>
            <p className="mt-0.5 text-[11px] text-slate-600">{formatDateTime(activePoint.captured)}</p>
            <p className="mt-0.5 text-[10px] text-slate-500 truncate">{activePoint.reason || activePoint.status}</p>
          </div>
        )}
      </div>

      <figcaption className="min-h-[18px] text-xs text-slate-600 tabular-nums">
        {activePoint ? (
          <>Selected: <b className="text-slate-900">{formatValue('temperature', activePoint.reading)}</b> at {formatDateTime(activePoint.captured)}{activePoint.replay ? ' · Replay' : ''} · {activePoint.reason || activePoint.status}</>
        ) : (
          <span className="text-slate-500">Hover or focus any point to inspect exact capture time, value, and rule outcome.</span>
        )}
      </figcaption>
    </figure>
  )
}

export function DeviceDetailsPage({
  data,
  selectedDevice,
  onSelectDevice,
  onInspectIncident,
  onTraceEvent,
  historyTick,
  timeRange,
  onTimeRangeChange
}: DeviceDetailsProps) {
  const activeId = selectedDevice || data.devices[0]?.id || ''
  const activeDevice: DeviceRow | undefined = data.devices.find(d => d.id === activeId)
  const [samples, setSamples] = useState<SampleRow[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [readingFilter, setReadingFilter] = useState<ReadingFilter>('all')
  const [fleetQuery, setFleetQuery] = useState('')

  const visibleFleet = useMemo(() => {
    const q = fleetQuery.trim().toLowerCase()
    if (!q) return data.devices
    return data.devices.filter(d => d.id.toLowerCase().includes(q) || d.site.toLowerCase().includes(q))
  }, [data.devices, fleetQuery])

  useEffect(() => {
    if (!activeId) return
    let alive = true
    setLoading(true)
    request<PageResult<SampleRow>>(`/history/events?deviceId=${encodeURIComponent(activeId)}&limit=100`)
      .then(res => { if (alive) { setSamples(res.items || []); setLoadError('') } })
      .catch(e => { if (alive) setLoadError((e as Error).message) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [activeId, historyTick])

  const thresholdRule = useMemo(() => (
    data.rules.find(r => r.enabled && r.kind === 'THRESHOLD' && r.metric === 'temperature' && r.device === activeId)
    || data.rules.find(r => r.enabled && r.kind === 'THRESHOLD' && r.metric === 'temperature' && !r.device)
  ), [data.rules, activeId])

  const relatedIncidents = useMemo(() => data.incidents.filter(i => i.device === activeId), [data.incidents, activeId])

  const rangedSamples = useMemo(() => {
    const cutoff = rangeCutoffMs(timeRange, data.now)
    return cutoff == null ? samples : samples.filter(s => s.captured >= cutoff)
  }, [samples, timeRange, data.now])

  const filteredSamples = useMemo(() => rangedSamples.filter(s => {
    if (readingFilter === 'replay') return s.replay
    if (readingFilter === 'all') return true
    return s.kind === readingFilter
  }), [rangedSamples, readingFilter])

  if (!data.devices.length) {
    return <EmptyState title="No devices registered" description="Add devices from the Admin tab to start monitoring." />
  }

  const st = activeDevice ? deviceStatus(activeDevice, data.now) : 'Never seen'
  const replayCount = rangedSamples.filter(s => s.replay).length

  return (
    <div className="grid gap-5 xl:grid-cols-[270px_1fr] page-enter">
      {/* Left structured device list */}
      <Card as="aside" className="p-3 h-fit xl:sticky xl:top-[76px] space-y-2">
        <div className="px-1 space-y-2">
          <p className="px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Fleet ({data.devices.length})</p>
          <input
            type="search"
            aria-label="Search fleet devices"
            placeholder="Search site or ID…"
            value={fleetQuery}
            onChange={e => setFleetQuery(e.target.value)}
            className="relay-input !min-h-[34px] !text-xs"
          />
        </div>
        <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-1 max-h-[60vh] overflow-y-auto">
          {visibleFleet.length === 0 ? (
            <p className="px-2 py-4 text-xs text-slate-500 text-center">No matching devices.</p>
          ) : visibleFleet.map(d => {
            const dStatus = deviceStatus(d, data.now)
            const selected = d.id === activeId
            return (
              <button
                key={d.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onSelectDevice(d.id)}
                className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors cursor-pointer ${
                  selected
                    ? 'border-[#0F766E] bg-[#F0FDFA]'
                    : 'border-transparent hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-sm font-semibold text-slate-900 truncate">{d.site}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{d.id}</span>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 text-xs tabular-nums">
                  <span className="font-semibold text-slate-700">{formatValue('temperature', d.temperature)}</span>
                  <StatusPill label={dStatus} tone={statusToneForConnectivity(dStatus)} className="!px-2 !py-0 !text-[10px]" />
                </div>
              </button>
            )
          })}
        </div>
      </Card>

      {/* Main device workspace */}
      {activeDevice && (
        <div className="space-y-5 min-w-0">
          <section aria-label={`Latest readings for ${activeDevice.id}`} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <article className="card card-hover rounded-xl p-4 flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <span className="text-xs font-medium text-slate-600 block">Temperature</span>
                <p className="mt-1.5 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                  {formatValue('temperature', activeDevice.temperature)}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 truncate tabular-nums">{activeDevice.temperatureAt ? `Captured ${formatTime(activeDevice.temperatureAt)}` : 'No reading yet'}</p>
              </div>
              {activeDevice.temperature != null && (
                <RadialGauge
                  percent={Math.min(100, (Number(activeDevice.temperature) / Math.max(100, Number(thresholdRule?.threshold ?? 100))) * 100)}
                  tone={thresholdRule && (thresholdRule.comparison === 'GT' ? Number(activeDevice.temperature) > Number(thresholdRule.threshold) : Number(activeDevice.temperature) < Number(thresholdRule.threshold)) ? 'red' : 'teal'}
                />
              )}
            </article>
            <article className="card card-hover rounded-xl p-4 flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <span className="text-xs font-medium text-slate-600 block">Battery</span>
                <p className="mt-1.5 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                  {formatValue('battery', activeDevice.battery)}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 truncate tabular-nums">{activeDevice.batteryAt ? `Captured ${formatTime(activeDevice.batteryAt)}` : 'No reading yet'}</p>
              </div>
              {activeDevice.battery != null && (
                <RadialGauge
                  percent={Number(activeDevice.battery)}
                  tone={Number(activeDevice.battery) < 25 ? 'red' : Number(activeDevice.battery) < 50 ? 'amber' : 'green'}
                />
              )}
            </article>
            <article className="card rounded-xl p-4 flex flex-col justify-between min-w-0">
              <span className="text-xs font-medium text-slate-600">Smoke sensor</span>
              <div className="mt-2">
                {activeDevice.smoke == null ? (
                  <p className="font-display text-2xl font-semibold text-slate-900">—</p>
                ) : Number(activeDevice.smoke) > 0 ? (
                  <StatusPill label="Smoke detected" tone="red" />
                ) : (
                  <StatusPill label="Clear" tone="green" />
                )}
              </div>
              <p className="mt-1 text-[11px] text-slate-500 tabular-nums">{activeDevice.smokeAt ? `Captured ${formatTime(activeDevice.smokeAt)}` : 'No reading yet'}</p>
            </article>
            <article className="card rounded-xl p-4 flex flex-col justify-between min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-xs font-medium text-slate-600">Connectivity</span>
                <StatusPill label={st} tone={statusToneForConnectivity(st)} className="!px-2 !py-0 !text-[10px]" />
              </div>
              <p className="mt-2 font-display text-xl font-semibold text-slate-900 tabular-nums">
                {activeDevice.contact ? formatAge(Math.max(0, data.now - activeDevice.contact)) : 'Never'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">{activeDevice.contact ? `Seen ${formatTime(activeDevice.contact)}` : 'Awaiting heartbeat'}</p>
            </article>
          </section>

          {loadError && <ErrorBanner message={loadError} />}

          {/* Chart */}
          <Card className="p-4 sm:p-5 space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Temperature trend · {activeDevice.site} <span className="text-[#0F766E]">{activeDevice.id}</span>
                </h2>
                <p className="text-xs text-slate-500">
                  {thresholdRule
                    ? `Threshold from "${thresholdRule.name}" v${thresholdRule.version} (${thresholdRule.comparison === 'GT' ? '>' : '<'} ${thresholdRule.threshold}°C)`
                    : 'No enabled temperature threshold rule applies to this device.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {replayCount > 0 && <StatusPill label={`${replayCount} replayed`} tone="amber" />}
                <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-slate-50 p-0.5" role="group" aria-label="Time range">
                  {TIME_RANGES.map(r => (
                    <button
                      key={r.key}
                      type="button"
                      aria-pressed={timeRange === r.key}
                      onClick={() => onTimeRangeChange(r.key)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                        timeRange === r.key ? 'bg-white text-[#0F766E] shadow-xs border border-[#CBD5E1]/70' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {loading && !samples.length ? (
              <div className="h-56 rounded-xl bg-slate-100 animate-pulse" role="status" aria-label="Loading chart" />
            ) : (
              <TemperatureChart readings={rangedSamples} thresholdRule={thresholdRule} />
            )}
          </Card>

          {/* Related incidents table */}
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-3.5 sm:px-5">
              <h2 className="font-display text-base font-semibold text-slate-900">Related incidents</h2>
              <span className="text-xs text-slate-500 tabular-nums">{relatedIncidents.length} total</span>
            </div>
            {relatedIncidents.length === 0 ? (
              <div className="p-5"><EmptyState title="No incidents for this device" description="Rules have not triggered any cases on this device." /></div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                      <th className="px-4 py-2.5">Case</th>
                      <th className="px-4 py-2.5">State</th>
                      <th className="px-4 py-2.5">Rule</th>
                      <th className="px-4 py-2.5">Delivery</th>
                      <th className="px-4 py-2.5">Matches</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] text-sm">
                    {relatedIncidents.map(inc => (
                      <tr key={inc.id} className="hover:bg-slate-50/80">
                        <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">#{inc.id} · {inc.name}</td>
                        <td className="px-4 py-3"><StatusPill label={inc.state} tone={statusToneForIncident(inc.state)} /></td>
                        <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">Rule {inc.rule_id} v{inc.opening_version}</td>
                        <td className="px-4 py-3"><StatusPill label={inc.delivery || 'Imported'} tone={statusToneForDelivery(inc.delivery)} dot={false} /></td>
                        <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">{inc.matches ?? 0}</td>
                        <td className="px-4 py-3 text-right"><button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" onClick={() => onInspectIncident(inc)}>Inspect</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* Filtered recent readings table */}
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-3.5 sm:px-5">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">Reading history</h2>
                <p className="text-xs text-slate-500">Captured vs received timestamps with replay markers.</p>
              </div>
              <div className="flex flex-wrap gap-1">
                <FilterChip label="All" active={readingFilter === 'all'} onClick={() => setReadingFilter('all')} />
                <FilterChip label="Temp" active={readingFilter === 'temperature'} onClick={() => setReadingFilter('temperature')} />
                <FilterChip label="Battery" active={readingFilter === 'battery'} onClick={() => setReadingFilter('battery')} />
                <FilterChip label="Smoke" active={readingFilter === 'smoke_detected'} onClick={() => setReadingFilter('smoke_detected')} />
                <FilterChip label="Replay" active={readingFilter === 'replay'} count={replayCount} onClick={() => setReadingFilter('replay')} />
              </div>
            </div>
            {filteredSamples.length === 0 ? (
              <div className="p-5"><EmptyState title="No readings match this filter" /></div>
            ) : (
              <ul className="divide-y divide-[#E2E8F0]">
                {filteredSamples.slice(0, 20).map(ev => (
                  <li key={ev.id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-5 hover:bg-slate-50/80">
                    <div className="min-w-0 space-y-0.5 text-xs tabular-nums">
                      <div className="flex flex-wrap items-center gap-2">
                        <b className="text-sm text-slate-900">{formatValue(ev.kind, ev.reading)}</b>
                        <span className="text-slate-500">{ev.kind}</span>
                        {ev.replay && <StatusPill label="Replay" tone="amber" dot={false} className="!py-0 !text-[10px]" />}
                      </div>
                      <p className="text-slate-500">Captured {formatTime(ev.captured)} · Received {formatTime(ev.received)}</p>
                      <p className="text-slate-700 break-words">{ev.reason || ev.status}</p>
                    </div>
                    <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs shrink-0" onClick={() => onTraceEvent(ev.id)}>Trace</button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </div>
  )
}
