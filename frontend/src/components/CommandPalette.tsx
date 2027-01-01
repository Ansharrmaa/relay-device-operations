import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { DeviceRow, IncidentRow, PageName, RuleRow } from '../types'
import { deviceStatus, formatValue } from '../api'
import { StatusPill, statusToneForConnectivity, statusToneForIncident } from './ui'

interface CommandItem {
  id: string
  group: 'Pages' | 'Devices' | 'Incidents' | 'Rules'
  title: string
  subtitle: string
  badge?: React.ReactNode
  run: () => void
}

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  pages: PageName[]
  devices: DeviceRow[]
  incidents: IncidentRow[]
  rules: RuleRow[]
  now: number
  onNavigate: (page: PageName) => void
  onOpenDevice: (id: string) => void
  onOpenIncident: (inc: IncidentRow) => void
  onOpenRules: () => void
}

export function CommandPalette({
  open,
  onClose,
  pages,
  devices,
  incidents,
  rules,
  now,
  onNavigate,
  onOpenDevice,
  onOpenIncident,
  onOpenRules
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIdx(0)
      window.setTimeout(() => inputRef.current?.focus(), 10)
    }
  }, [open])

  const allItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = []
    for (const p of pages) {
      items.push({
        id: `page:${p}`,
        group: 'Pages',
        title: p === 'Overview' ? 'Overview dashboard' : p,
        subtitle: `Go to ${p} page`,
        run: () => onNavigate(p)
      })
    }
    for (const d of devices) {
      const st = deviceStatus(d, now)
      items.push({
        id: `dev:${d.id}`,
        group: 'Devices',
        title: `${d.site} · ${d.id}`,
        subtitle: `Temp ${formatValue('temperature', d.temperature)} · Battery ${formatValue('battery', d.battery)}`,
        badge: <StatusPill label={st} tone={statusToneForConnectivity(st)} className="!py-0 !text-[10px]" />,
        run: () => onOpenDevice(d.id)
      })
    }
    for (const inc of incidents.slice(0, 30)) {
      items.push({
        id: `inc:${inc.id}`,
        group: 'Incidents',
        title: `#${inc.id} · ${inc.name}`,
        subtitle: `Device ${inc.device} · Rule #${inc.rule_id} · ${inc.matches ?? 0} match${inc.matches === 1 ? '' : 'es'}`,
        badge: <StatusPill label={inc.state} tone={statusToneForIncident(inc.state)} className="!py-0 !text-[10px]" />,
        run: () => onOpenIncident(inc)
      })
    }
    for (const r of rules) {
      items.push({
        id: `rule:${r.rule_id}`,
        group: 'Rules',
        title: r.name,
        subtitle: `${r.kind} · ${r.device || 'All devices'} · ${r.enabled ? 'Enabled' : 'Disabled'}`,
        run: () => onOpenRules()
      })
    }
    return items
  }, [pages, devices, incidents, rules, now, onNavigate, onOpenDevice, onOpenIncident, onOpenRules])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allItems.slice(0, 18)
    return allItems.filter(it =>
      it.title.toLowerCase().includes(q) ||
      it.subtitle.toLowerCase().includes(q) ||
      it.group.toLowerCase().includes(q)
    ).slice(0, 24)
  }, [allItems, query])

  useEffect(() => {
    if (activeIdx >= filtered.length) setActiveIdx(0)
  }, [filtered.length, activeIdx])

  if (!open) return null

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx(i => (filtered.length ? (i + 1) % filtered.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0))
    } else if (e.key === 'Enter' && filtered[activeIdx]) {
      e.preventDefault()
      filtered[activeIdx].run()
      onClose()
    }
  }

  let lastGroup = ''
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 px-3 pt-[10vh] backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Quick jump command palette"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl page-enter"
        onClick={e => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-[#E2E8F0] px-4 py-3">
          <svg className="h-4 w-4 text-slate-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            aria-label="Search pages, devices, incidents, or rules"
            placeholder="Jump to device (D5), incident (#12), rule, or page…"
            value={query}
            onChange={e => { setQuery(e.target.value); setActiveIdx(0) }}
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          <kbd className="hidden sm:inline-flex items-center rounded border border-[#E2E8F0] bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">ESC</kbd>
        </div>

        <ul className="max-h-[55vh] overflow-y-auto p-2" role="listbox">
          {filtered.length === 0 ? (
            <li className="px-4 py-8 text-center text-sm text-slate-500">No matches for “{query}”.</li>
          ) : (
            filtered.map((item, idx) => {
              const showHeader = item.group !== lastGroup
              lastGroup = item.group
              const active = idx === activeIdx
              return (
                <React.Fragment key={item.id}>
                  {showHeader && (
                    <li className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-slate-400" aria-hidden="true">
                      {item.group}
                    </li>
                  )}
                  <li role="option" aria-selected={active}>
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => { item.run(); onClose() }}
                      className={`w-full flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${
                        active ? 'bg-[#F0FDFA] text-[#0F766E]' : 'text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className={`text-sm font-medium truncate ${active ? 'text-[#0F766E]' : 'text-slate-900'}`}>{item.title}</p>
                        <p className="text-xs text-slate-500 truncate">{item.subtitle}</p>
                      </div>
                      {item.badge && <div className="shrink-0">{item.badge}</div>}
                    </button>
                  </li>
                </React.Fragment>
              )
            })
          )}
        </ul>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] bg-slate-50 px-4 py-2 text-[11px] text-slate-500">
          <div className="flex items-center gap-3">
            <span><kbd className="rounded border border-[#CBD5E1] bg-white px-1 py-0.5 text-[10px]">↑↓</kbd> navigate</span>
            <span><kbd className="rounded border border-[#CBD5E1] bg-white px-1 py-0.5 text-[10px]">↵</kbd> select</span>
            <span><kbd className="rounded border border-[#CBD5E1] bg-white px-1 py-0.5 text-[10px]">esc</kbd> close</span>
          </div>
          <span>{filtered.length} result{filtered.length === 1 ? '' : 's'}</span>
        </div>
      </div>
    </div>
  )
}
