import type { ConnectivityState, DeviceRow, IncidentDetail, RuleRow } from './types'

export const API_BASE = '/api/v1'
export const TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'

let csrfToken = ''
export function setCsrfToken(token: string) {
  csrfToken = token || ''
}

export async function request<T = any>(
  path: string,
  body?: Record<string, any>,
  method: string = body !== undefined ? 'POST' : 'GET'
): Promise<T> {
  const headers: Record<string, string> = body !== undefined ? { 'Content-Type': 'application/json' } : {}
  if (csrfToken && method !== 'GET') headers['X-CSRF-TOKEN'] = csrfToken
  const r = await fetch(API_BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  if (r.status === 401 && path !== '/auth/session') {
    window.dispatchEvent(new Event('session-expired'))
  }
  const text = await r.text()
  if (!r.ok) {
    let problem: Record<string, any> = {}
    try { problem = JSON.parse(text) } catch {}
    const details = Object.entries(problem.fields || {}).map(([k, v]) => `${k} ${v}`).join(', ')
    throw new Error([problem.message || `Request failed (${r.status})`, details].filter(Boolean).join(' '))
  }
  return (text ? JSON.parse(text) : null) as T
}

export function formatTime(ms?: number | null): string {
  return ms ? new Date(ms).toLocaleTimeString('en-GB') : '—'
}

export function formatDateTime(ms?: number | null): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })} ${d.toLocaleTimeString('en-GB')}`
}

export function formatAge(ms?: number | null): string {
  if (ms == null) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`
}

export function formatValue(metric?: string | null, value?: number | string | null): string {
  if (value == null || value === '') return '—'
  if (metric === 'smoke_detected') return Number(value) > 0 ? 'Smoke' : 'Clear'
  return `${value}${metric === 'battery' ? '%' : '°C'}`
}

export function deviceStatus(device: DeviceRow, now: number): ConnectivityState {
  if (!device.contact) return 'Never seen'
  return now - device.contact >= 30_000 ? 'Offline' : 'Online'
}

export function describeRule(r: RuleRow): string {
  const scope = r.device || 'All compatible devices'
  if (r.kind === 'INACTIVITY') return `${scope} · No contact ≥ ${r.seconds}s`
  if (r.kind === 'NAMED_EVENT') return `${scope} · ${r.metric} = true`
  const unit = r.metric === 'battery' ? '%' : '°C'
  const op = r.comparison === 'GT' ? '>' : '<'
  return `${scope} · ${r.metric} ${op} ${r.threshold}${unit}`
}

export function computeTempStats(values: number[]): { min: number; max: number; avg: number } | null {
  if (!values.length) return null
  let min = values[0], max = values[0], sum = 0
  for (const v of values) {
    if (v < min) min = v
    if (v > max) max = v
    sum += v
  }
  return { min, max, avg: Math.round((sum / values.length) * 10) / 10 }
}

export function resolutionWarning(info: IncidentDetail | undefined, now: number): string {
  const inc = info?.incident
  if (!inc || inc.state !== 'ACKNOWLEDGED' || inc.kind === 'INACTIVITY') return ''
  const latest = (info?.latestReadings || []).find(r => r.kind === inc.metric)
  if (!latest) return 'No latest reading is available for this metric yet — verify recovery before resolving.'
  if (now - latest.captured > 60_000) {
    return `Latest ${inc.metric} reading (${formatValue(inc.metric, latest.reading)}) is older than 60s — verify repair before resolving.`
  }
  const val = Number(latest.reading)
  const violating = inc.kind === 'NAMED_EVENT'
    ? val > 0
    : inc.comparison === 'GT' ? val > Number(inc.threshold) : val < Number(inc.threshold)
  return violating
    ? `Latest ${inc.metric} reading (${formatValue(inc.metric, latest.reading)}) still violates this rule. Confirm repair or add a note explaining closure.`
    : ''
}

export const ROLE_PERMS: Record<string, { label: string; allowed: boolean }[]> = {
  VIEWER: [
    { label: 'Monitor overview, devices, events, incidents, rules & health', allowed: true },
    { label: 'Acknowledge and resolve incidents', allowed: false },
    { label: 'Create and edit alerting rules', allowed: false },
    { label: 'Recover failed jobs & view retry audit', allowed: false },
    { label: 'Register devices & rotate device keys', allowed: false },
    { label: 'Access Actuator metrics & diagnostics', allowed: false }
  ],
  OPERATOR: [
    { label: 'Monitor overview, devices, events, incidents, rules & health', allowed: true },
    { label: 'Acknowledge and resolve incidents', allowed: true },
    { label: 'Create and edit alerting rules', allowed: false },
    { label: 'Recover failed jobs & view retry audit', allowed: false },
    { label: 'Register devices & rotate device keys', allowed: false },
    { label: 'Access Actuator metrics & diagnostics', allowed: false }
  ],
  ADMIN: [
    { label: 'Monitor overview, devices, events, incidents, rules & health', allowed: true },
    { label: 'Acknowledge and resolve incidents', allowed: true },
    { label: 'Create and edit alerting rules', allowed: true },
    { label: 'Recover failed jobs & view retry audit', allowed: true },
    { label: 'Register devices & rotate device keys', allowed: true },
    { label: 'Access Actuator metrics & diagnostics', allowed: true }
  ],
  DEMO: [
    { label: 'Monitor overview, devices, events, incidents, rules & health', allowed: true },
    { label: 'Acknowledge and resolve incidents (actor: Asha)', allowed: true },
    { label: 'Create and edit alerting rules', allowed: true },
    { label: 'Recover failed jobs & view retry audit (requires protected mode)', allowed: false },
    { label: 'Register devices & rotate device keys (requires protected mode)', allowed: false },
    { label: 'Access Actuator metrics & diagnostics (requires protected mode)', allowed: false }
  ]
}
