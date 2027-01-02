import type { IncidentRow, TimeRangeKey } from './types'

export const TIME_RANGES: { key: TimeRangeKey; label: string; ms: number | null }[] = [
  { key: '15m', label: '15m', ms: 15 * 60_000 },
  { key: '1h', label: '1h', ms: 60 * 60_000 },
  { key: '6h', label: '6h', ms: 6 * 60 * 60_000 },
  { key: '24h', label: '24h', ms: 24 * 60 * 60_000 },
  { key: 'all', label: 'All', ms: null }
]

export function rangeCutoffMs(range: TimeRangeKey, now: number): number | null {
  const found = TIME_RANGES.find(r => r.key === range)
  return found && found.ms != null ? now - found.ms : null
}

export function isValidTimeRange(value: string | null): value is TimeRangeKey {
  return value === '15m' || value === '1h' || value === '6h' || value === '24h' || value === 'all'
}

export function formatDuration(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (min < 60) return sec > 0 ? `${min}m ${sec}s` : `${min}m`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`
}

// Guard CSV cells against spreadsheet formula injection (=, +, -, @, tab, CR)
function csvCell(raw: unknown): string {
  const str = raw == null ? '' : String(raw)
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`
  return safe
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function exportCsv(filename: string, headers: string[], rows: unknown[][]) {
  const lines = [headers.map(csvCell).join(',')]
  for (const row of rows) lines.push(row.map(csvCell).join(','))
  triggerDownload(filename, lines.join('\r\n'), 'text/csv;charset=utf-8;')
}

export function exportJson(filename: string, data: unknown) {
  triggerDownload(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8;')
}

export function exportTimestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
}

export function isCriticalIncident(inc: IncidentRow): boolean {
  const name = (inc.name || '').toLowerCase()
  return inc.metric === 'smoke_detected' || name.includes('smoke') || name.includes('runaway')
}

export function incidentSeverity(inc: IncidentRow): 'CRITICAL' | 'WARNING' | 'INFO' {
  if (isCriticalIncident(inc)) return 'CRITICAL'
  if (inc.kind === 'INACTIVITY') return 'INFO'
  const name = (inc.name || '').toLowerCase()
  if (name.includes('silence') || name.includes('offline') || name.includes('contact')) return 'INFO'
  return 'WARNING'
}

export function severityTone(sev: 'CRITICAL' | 'WARNING' | 'INFO'): 'red' | 'amber' | 'neutral' {
  return sev === 'CRITICAL' ? 'red' : sev === 'WARNING' ? 'amber' : 'neutral'
}

let audioCtx: AudioContext | null = null

export function playAlertChime(critical: boolean) {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    if (!audioCtx) audioCtx = new Ctx()
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
    const now = audioCtx.currentTime
    const notes = critical ? [784, 988, 1175] : [660, 880]
    notes.forEach((freq, idx) => {
      const osc = audioCtx!.createOscillator()
      const gain = audioCtx!.createGain()
      osc.type = critical ? 'triangle' : 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.11)
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11)
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.11 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22)
      osc.connect(gain)
      gain.connect(audioCtx!.destination)
      osc.start(now + idx * 0.11)
      osc.stop(now + idx * 0.11 + 0.24)
    })
  } catch {}
}

export function notifyBrowser(title: string, body: string, onClick?: () => void) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    const n = new Notification(title, { body, tag: `relay-${title}` })
    if (onClick) {
      n.onclick = () => {
        window.focus()
        onClick()
        n.close()
      }
    }
  } catch {}
}
