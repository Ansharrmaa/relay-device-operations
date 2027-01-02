import React from 'react'

export type PillTone = 'red' | 'amber' | 'green' | 'neutral' | 'teal'

const PILL_STYLES: Record<PillTone, string> = {
  red: 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]',
  amber: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
  green: 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]',
  teal: 'bg-[#F0FDFA] text-[#0F766E] border-[#99F6E4]',
  neutral: 'bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]'
}

const DOT_STYLES: Record<PillTone, string> = {
  red: 'text-[#DC2626] bg-[#DC2626]',
  amber: 'text-[#D97706] bg-[#D97706]',
  green: 'text-[#16A34A] bg-[#16A34A]',
  teal: 'text-[#0F766E] bg-[#0F766E]',
  neutral: 'text-[#64748B] bg-[#64748B]'
}

export function StatusPill({
  label,
  tone = 'neutral',
  dot = true,
  pulse = false,
  className = ''
}: {
  label: string
  tone?: PillTone
  dot?: boolean
  pulse?: boolean
  className?: string
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide whitespace-nowrap ${PILL_STYLES[tone]} ${className}`}
    >
      {dot && (
        <span
          className={`h-1.5 w-1.5 rounded-full ${DOT_STYLES[tone]} ${pulse ? 'pulse-ring' : ''}`}
          aria-hidden="true"
        />
      )}
      {label}
    </span>
  )
}

export function statusToneForConnectivity(state: string): PillTone {
  if (state === 'Online') return 'green'
  if (state === 'Offline') return 'red'
  return 'neutral'
}

export function statusToneForIncident(state: string): PillTone {
  if (state === 'OPEN') return 'red'
  if (state === 'ACKNOWLEDGED') return 'amber'
  if (state === 'RESOLVED') return 'green'
  return 'neutral'
}

export function statusToneForDelivery(status?: string | null): PillTone {
  if (status === 'DELIVERED') return 'green'
  if (status === 'FAILED') return 'red'
  if (status === 'PENDING') return 'amber'
  return 'neutral'
}

export function Card({
  children,
  className = '',
  interactive = false,
  as: Tag = 'section'
}: {
  children: React.ReactNode
  className?: string
  interactive?: boolean
  as?: 'div' | 'section' | 'article' | 'aside'
}) {
  return <Tag className={`card rounded-xl ${interactive ? 'card-hover' : ''} ${className}`}>{children}</Tag>
}

export function KpiCard({
  label,
  value,
  sublabel,
  accentDot,
  pulseDot = false,
  tint,
  valueClass = 'text-slate-900',
  className = ''
}: {
  label: string
  value: string | number
  sublabel?: string
  accentDot?: PillTone
  pulseDot?: boolean
  tint?: 'teal' | 'sky' | 'green' | 'amber' | 'red' | 'violet'
  valueClass?: string
  className?: string
}) {
  const tintCls = tint ? `tint-${tint}` : ''
  return (
    <article className={`card card-hover rounded-xl p-4 flex flex-col justify-between min-w-0 ${tintCls} ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-600 truncate">{label}</span>
        {accentDot && (
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${DOT_STYLES[accentDot]} ${pulseDot ? 'pulse-ring' : ''}`}
            aria-hidden="true"
          />
        )}
      </div>
      <p className={`mt-2 font-display text-2xl font-semibold tracking-tight tabular-nums ${valueClass}`}>
        {value}
      </p>
      {sublabel && <p className="mt-0.5 text-[11px] text-slate-500 truncate">{sublabel}</p>}
    </article>
  )
}

/* Real-data mini SVG sparkline with smooth animated draw */
export function Sparkline({
  values,
  tone = 'teal',
  height = 28,
  width = 86
}: {
  values: number[]
  tone?: 'teal' | 'red' | 'amber'
  height?: number
  width?: number
}) {
  if (values.length < 2) {
    return <span className="inline-block text-[11px] text-slate-400">—</span>
  }
  const stroke = tone === 'red' ? '#DC2626' : tone === 'amber' ? '#D97706' : '#0F766E'
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = Math.max(1, max - min)
  const pad = 3
  const innerW = width - pad * 2
  const innerH = height - pad * 2
  const pts = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * innerW
    const y = pad + innerH - ((v - min) / span) * innerH
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const last = pts[pts.length - 1].split(',')
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block overflow-visible" aria-hidden="true">
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts.join(' ')}
        className="chart-draw"
      />
      <circle cx={last[0]} cy={last[1]} r="2.6" fill={stroke} />
    </svg>
  )
}

/* Moving ECG / heartbeat wave for Worker health */
export function SignalWave({ active }: { active: boolean }) {
  const color = active ? '#0F766E' : '#D97706'
  const d = active
    ? 'M0 16 L18 16 L24 6 L31 26 L38 11 L43 16 L76 16 L84 16 L90 6 L97 26 L104 11 L109 16 L142 16 L150 16 L156 6 L163 26 L170 11 L175 16 L208 16 L216 16 L222 6 L229 26 L236 11 L241 16 L280 16'
    : 'M0 16 L280 16'
  return (
    <div className="h-8 w-full overflow-hidden rounded-lg bg-slate-50 border border-[#E2E8F0]" aria-hidden="true">
      <svg
        width="200%"
        height="32"
        viewBox="0 0 280 32"
        preserveAspectRatio="none"
        className={active ? 'wave-scroll block' : 'block'}
      >
        <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}

export interface ToastItem {
  id: number
  text: string
  tone: 'success' | 'error' | 'info'
}

export function ToastContainer({
  toasts,
  onDismiss
}: {
  toasts: ToastItem[]
  onDismiss: (id: number) => void
}) {
  if (!toasts.length) return null
  return (
    <div
      className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
      aria-live="polite"
    >
      {toasts.map(t => {
        const cls = t.tone === 'error'
          ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          : t.tone === 'success'
            ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
            : 'bg-white border-[#CBD5E1] text-slate-900'
        const dot = t.tone === 'error' ? 'bg-[#DC2626]' : t.tone === 'success' ? 'bg-[#16A34A]' : 'bg-[#0F766E]'
        return (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            className={`toast-enter pointer-events-auto flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${cls}`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
              <span className="break-words">{t.text}</span>
            </span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              className="text-xs opacity-65 hover:opacity-100 cursor-pointer shrink-0 px-1"
            >
              ✕
            </button>
          </div>
        )
      })}
    </div>
  )
}

export function FilterChip({
  label,
  active,
  count,
  onClick
}: {
  label: string
  active: boolean
  count?: number
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 min-h-[34px] rounded-lg border px-2.5 text-xs font-semibold transition-all duration-150 cursor-pointer whitespace-nowrap active:scale-[0.97] ${
        active
          ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E] shadow-xs'
          : 'border-[#E2E8F0] bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
      }`}
    >
      {label}
      {count !== undefined && (
        <span className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${active ? 'bg-[#CCFBF1] text-[#0F766E]' : 'bg-slate-100 text-slate-600'}`}>
          {count}
        </span>
      )}
    </button>
  )
}

/* Inline battery level progress bar */
export function BatteryBar({ value }: { value?: number | string | null }) {
  if (value == null || value === '') return <span className="text-sm text-slate-400">—</span>
  const pct = Math.max(0, Math.min(100, Number(value)))
  const barCls = pct < 25 ? 'bg-[#DC2626]' : pct < 50 ? 'bg-[#D97706]' : 'bg-[#16A34A]'
  const txtCls = pct < 25 ? 'text-[#B91C1C] font-semibold' : pct < 50 ? 'text-[#B45309] font-medium' : 'text-slate-700'
  return (
    <div className="inline-flex items-center gap-2 tabular-nums">
      <div className="h-2 w-12 overflow-hidden rounded-full bg-slate-100 border border-slate-200/70" aria-hidden="true">
        <div className={`h-full rounded-full transition-all duration-500 ${barCls}`} style={{ width: `${pct}%` }} />
      </div>
      <span className={`text-xs ${txtCls}`}>{value}%</span>
    </div>
  )
}

/* Compact circular radial ring gauge for KPI cards */
export function RadialGauge({
  percent,
  tone = 'teal',
  size = 44
}: {
  percent: number
  tone?: 'teal' | 'green' | 'amber' | 'red'
  size?: number
}) {
  const clamped = Math.max(0, Math.min(100, percent))
  const r = (size - 8) / 2
  const c = 2 * Math.PI * r
  const offset = c - (clamped / 100) * c
  const stroke = tone === 'red' ? '#DC2626' : tone === 'amber' ? '#D97706' : tone === 'green' ? '#16A34A' : '#0F766E'
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90" aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#E2E8F0" strokeWidth="4.5" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={stroke}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
      />
    </svg>
  )
}

/* Animated SVG donut ring for Fleet Connectivity */
export function DonutChart({
  segments,
  centerValue,
  centerLabel,
  size = 76
}: {
  segments: { value: number; color: string; label: string }[]
  centerValue: string
  centerLabel: string
  size?: number
}) {
  const total = Math.max(1, segments.reduce((acc, s) => acc + s.value, 0))
  const r = (size - 12) / 2
  const c = 2 * Math.PI * r
  let cumulative = 0
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90 block" role="img" aria-label={segments.map(s => `${s.label}: ${s.value}`).join(', ')}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#F1F5F9" strokeWidth="9" />
        {segments.map(seg => {
          if (seg.value <= 0) return null
          const dash = (seg.value / total) * c
          const offset = -cumulative
          cumulative += dash
          return (
            <circle
              key={seg.label}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={seg.color}
              strokeWidth="9"
              strokeDasharray={`${dash} ${c}`}
              strokeDashoffset={offset}
              style={{ transition: 'stroke-dasharray 500ms ease, stroke-dashoffset 500ms ease' }}
            />
          )
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none tabular-nums">
        <b className="font-display text-sm font-bold text-slate-900">{centerValue}</b>
        <span className="text-[9px] font-semibold uppercase tracking-wide text-slate-400 mt-0.5">{centerLabel}</span>
      </div>
    </div>
  )
}

export function EmptyState({
  title,
  description,
  action
}: {
  title: string
  description?: string
  action?: React.ReactNode
}) {
  return (
    <div className="card-subtle rounded-xl px-5 py-8 text-center">
      <span className="mx-auto mb-2.5 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white border border-[#E2E8F0] text-[#0F766E] shadow-xs" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M9 12l2 2 4-4" />
        </svg>
      </span>
      <p className="font-display text-sm font-semibold text-slate-900">{title}</p>
      {description && <p className="mt-1 text-xs text-slate-600">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function ErrorBanner({
  message,
  onRetry
}: {
  message: string
  onRetry?: () => void
}) {
  return (
    <div
      role="alert"
      className="alert-critical flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full bg-[#DC2626]" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  )
}

export function StaleBanner({
  hasData,
  onRetry
}: {
  hasData: boolean
  onRetry: () => void
}) {
  return (
    <div
      role="status"
      className="alert-warning flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full text-[#D97706] bg-[#D97706] pulse-ring" aria-hidden="true" />
        <span>
          {hasData
            ? 'Connection interrupted — showing last saved snapshot. Actions are disabled until sync resumes.'
            : 'Connecting to the Relay operations API…'}
        </span>
      </div>
      <button type="button" className="btn-secondary !min-h-[34px] !px-3 !text-xs" onClick={onRetry}>
        Retry now
      </button>
    </div>
  )
}

export function LoadingSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-4" aria-label="Loading" role="status">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="card h-24 rounded-xl shimmer" />
        ))}
      </div>
      <div className="card rounded-xl p-5 space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="h-10 rounded-lg shimmer" />
        ))}
      </div>
    </div>
  )
}

export function NavIcon({ name }: { name: string }) {
  const props = { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  switch (name) {
    case 'Overview':
      return <svg {...props}><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /></svg>
    case 'Devices':
      return <svg {...props}><rect x="4" y="4" width="16" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
    case 'Events':
      return <svg {...props}><path d="M3 12h4l3-7 4 14 3-7h4" /></svg>
    case 'Rules':
      return <svg {...props}><path d="M12 3l8 4v6c0 5-3.5 7.5-8 8-4.5-.5-8-3-8-8V7l8-4z" /><path d="M9 12l2 2 4-4" /></svg>
    case 'Incidents':
      return <svg {...props}><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>
    case 'Health':
      return <svg {...props}><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
    case 'Admin':
      return <svg {...props}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.4 1.09H21a2 2 0 1 1 0 4h-.09c-.63.07-1.14.49-1.51 1z" /></svg>
    default:
      return null
  }
}
