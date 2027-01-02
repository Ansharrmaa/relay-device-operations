import React, { useMemo, useState } from 'react'
import type { EventDetail, PageResult, SampleRow, TimeRangeKey } from '../types'
import { formatDateTime, formatTime, formatValue } from '../api'
import { TIME_RANGES, exportCsv, exportJson, exportTimestamp, rangeCutoffMs } from '../utils'
import { Card, EmptyState, FilterChip, StatusPill } from '../components/ui'

interface EventsPageProps {
  events: SampleRow[]
  result?: PageResult<SampleRow>
  now: number
  timeRange: TimeRangeKey
  onTimeRangeChange: (range: TimeRangeKey) => void
  traceId: string
  traceDetail?: EventDetail
  onTrace: (id: string) => void
  onCloseTrace: () => void
  onOpenIncident: (incidentId: number) => void
  onNotify: (msg: string) => void
}

type EventFilter = 'all' | 'live' | 'replay' | 'failed'

export function EventsPage({
  events,
  result,
  now,
  timeRange,
  onTimeRangeChange,
  traceId,
  traceDetail,
  onTrace,
  onCloseTrace,
  onOpenIncident,
  onNotify
}: EventsPageProps) {
  const [filter, setFilter] = useState<EventFilter>('all')

  const filtered = useMemo(() => {
    const cutoff = rangeCutoffMs(timeRange, now)
    return events.filter(e => {
      if (cutoff != null && e.received < cutoff) return false
      if (filter === 'live') return !e.replay
      if (filter === 'replay') return e.replay
      if (filter === 'failed') return e.status === 'FAILED'
      return true
    })
  }, [events, filter, timeRange, now])

  function handleExportCsv() {
    exportCsv(
      `relay-events-${exportTimestamp()}.csv`,
      ['eventId', 'device', 'kind', 'reading', 'replay', 'status', 'reason', 'capturedAt', 'receivedAt', 'traceId'],
      filtered.map(ev => [
        ev.id, ev.device, ev.kind, ev.reading, ev.replay ? 'true' : 'false', ev.status,
        ev.reason || '', new Date(ev.captured).toISOString(), new Date(ev.received).toISOString(), ev.trace_id || ''
      ])
    )
    onNotify(`Exported ${filtered.length} event${filtered.length === 1 ? '' : 's'} to CSV`)
  }

  function handleExportJson() {
    exportJson(`relay-events-${exportTimestamp()}.json`, filtered)
    onNotify(`Exported ${filtered.length} event${filtered.length === 1 ? '' : 's'} to JSON`)
  }

  const sample = traceDetail?.sample?.id === traceId ? traceDetail.sample : undefined

  return (
    <div className="space-y-5 page-enter">
      {/* Event trace inspection card */}
      {sample && traceDetail && (
        <Card className="p-4 sm:p-5 space-y-4 border-[#0F766E]/30">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#E2E8F0] pb-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Event trace</p>
              <h3 className="font-display text-base font-semibold text-slate-900 break-all">{sample.id}</h3>
            </div>
            <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs shrink-0" onClick={onCloseTrace}>Close trace</button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs tabular-nums">
            <div className="card-subtle rounded-lg p-2.5"><span className="text-slate-500 block">Device · Value</span><b className="text-slate-900">{sample.device} · {formatValue(sample.kind, sample.reading)}</b></div>
            <div className="card-subtle rounded-lg p-2.5"><span className="text-slate-500 block">Captured</span><b className="text-slate-900">{formatDateTime(sample.captured)}</b></div>
            <div className="card-subtle rounded-lg p-2.5"><span className="text-slate-500 block">Received</span><b className="text-slate-900">{formatDateTime(sample.received)}</b></div>
            <div className="card-subtle rounded-lg p-2.5"><span className="text-slate-500 block">Status / Lag</span><b className="text-slate-900">{sample.status} · {Math.max(0, sample.received - sample.captured)}ms</b></div>
          </div>
          <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
            <span>Reason: <b className="text-slate-800">{sample.reason || sample.status}</b></span>
            {sample.trace_id && <span className="break-all">Trace ID: <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">{sample.trace_id}</code></span>}
          </div>
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-slate-700">Rule decisions ({(traceDetail.decisions || []).length})</p>
            {(traceDetail.decisions || []).length === 0 ? (
              <p className="text-xs text-slate-500">No individual rule evaluation rows recorded for this sample.</p>
            ) : (
              <ul className="divide-y divide-[#E2E8F0] rounded-lg border border-[#E2E8F0] text-xs">
                {traceDetail.decisions.map(d => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div>
                      <b className="text-slate-900">Rule #{d.rule_id} v{d.version}</b>
                      <span className="ml-2 text-slate-600">{d.reason}</span>
                    </div>
                    {d.incident && (
                      <button type="button" className="text-[#0F766E] font-semibold hover:underline cursor-pointer" onClick={() => onOpenIncident(d.incident!)}>
                        Incident #{d.incident} →
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

      {/* Structured Events table */}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#E2E8F0] p-4 sm:px-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">Event history</h2>
              <p className="text-xs text-slate-500">Every ingested sample with capture vs receipt timestamp and rule decision.</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" disabled={filtered.length === 0} onClick={handleExportCsv}>
                Export CSV
              </button>
              <button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" disabled={filtered.length === 0} onClick={handleExportJson}>
                Export JSON
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              <FilterChip label="All" active={filter === 'all'} onClick={() => setFilter('all')} />
              <FilterChip label="Live" active={filter === 'live'} onClick={() => setFilter('live')} />
              <FilterChip label="Replay" active={filter === 'replay'} onClick={() => setFilter('replay')} />
              <FilterChip label="Failed" active={filter === 'failed'} onClick={() => setFilter('failed')} />
            </div>
            <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-slate-50 p-0.5" role="group" aria-label="Time range">
              {TIME_RANGES.map(r => (
                <button
                  key={r.key}
                  type="button"
                  aria-pressed={timeRange === r.key}
                  onClick={() => onTimeRangeChange(r.key)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    timeRange === r.key ? 'bg-white text-[#0F766E] shadow-xs border border-[#CBD5E1]/70' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {!result ? (
          <div className="p-5 space-y-2.5" role="status" aria-label="Loading events">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-11 rounded-lg shimmer" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-5"><EmptyState title="No readings match this selection" description="Adjust filters or send a new reading." /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0]">
                  <th className="px-5 py-3">Received</th>
                  <th className="px-4 py-3">Device</th>
                  <th className="px-4 py-3">Reading</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Decision / Status</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {filtered.map(ev => (
                  <tr key={ev.id} className={ev.id === traceId ? 'bg-[#F0FDFA]' : 'hover:bg-slate-50/80'}>
                    <td className="px-5 py-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">{new Date(ev.received).toLocaleDateString('en-GB')} · {formatTime(ev.received)}</td>
                    <td className="px-4 py-3"><span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-700">{ev.device}</span></td>
                    <td className="px-4 py-3 tabular-nums"><b className="text-slate-900">{formatValue(ev.kind, ev.reading)}</b> <span className="text-xs text-slate-500">{ev.kind}</span></td>
                    <td className="px-4 py-3">{ev.replay ? <StatusPill label="Replay" tone="amber" dot={false} /> : <StatusPill label="Live" tone="green" dot={false} />}</td>
                    <td className="px-4 py-3 text-xs text-slate-700 max-w-xs truncate">{ev.reason || ev.status}</td>
                    <td className="px-5 py-3 text-right"><button type="button" className="btn-secondary !min-h-[32px] !px-2.5 !text-xs" onClick={() => onTrace(ev.id)}>Trace</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
