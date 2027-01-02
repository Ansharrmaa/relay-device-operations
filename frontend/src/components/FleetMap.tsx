import React, { useMemo, useState } from 'react'
import type { DeviceRow } from '../types'
import { deviceStatus, formatValue } from '../api'
import { StatusPill, statusToneForConnectivity } from './ui'
import {
  INDIA_ISLAND_PATHS,
  INDIA_LAKSHADWEEP_DOTS,
  INDIA_LAT_GUIDES,
  INDIA_MAINLAND_PATH
} from '../data/indiaMap'

interface FleetMapProps {
  devices: DeviceRow[]
  now: number
  openByDevice: Map<string, number>
  selectedDevice?: string
  onSelectDevice: (device: DeviceRow) => void
}

interface CitySpec {
  x: number
  y: number
  labelSide: 'left' | 'right'
  dy?: number
  short: string
}

// Exact Web Mercator projection matching indiaMap.ts (380 × 392 viewBox)
const CITY_SPECS: Record<string, CitySpec> = {
  delhi:     { x: 131.0, y: 127.2, labelSide: 'right', short: 'Delhi' },
  jaipur:    { x: 115.9, y: 147.5, labelSide: 'left',  short: 'Jaipur' },
  ahmedabad: { x: 81.9,  y: 193.0, labelSide: 'left',  short: 'Ahmedabad' },
  mumbai:    { x: 85.1,  y: 237.8, labelSide: 'left',  short: 'Mumbai' },
  pune:      { x: 95.5,  y: 244.0, labelSide: 'right', dy: 5, short: 'Pune' },
  hyderabad: { x: 144.5, y: 256.7, labelSide: 'right', short: 'Hyderabad' },
  bengaluru: { x: 135.1, y: 305.1, labelSide: 'left',  dy: 2, short: 'Bengaluru' },
  chennai:   { x: 163.4, y: 303.9, labelSide: 'right', dy: 2, short: 'Chennai' },
  kolkata:   { x: 249.2, y: 198.2, labelSide: 'right', short: 'Kolkata' },
  kochi:     { x: 121.0, y: 338.0, labelSide: 'left',  short: 'Kochi' },
  lucknow:   { x: 170.6, y: 148.3, labelSide: 'right', short: 'Lucknow' },
  bhopal:    { x: 133.2, y: 190.3, labelSide: 'right', short: 'Bhopal' },
  surat:     { x: 84.6,  y: 214.2, labelSide: 'left',  short: 'Surat' },
  indore:    { x: 116.7, y: 196.5, labelSide: 'left',  short: 'Indore' },
  chandigarh:{ x: 126.5, y: 101.3, labelSide: 'right', short: 'Chandigarh' },
  patna:     { x: 215.0, y: 163.1, labelSide: 'right', short: 'Patna' },
  guwahati:  { x: 284.9, y: 156.6, labelSide: 'right', short: 'Guwahati' }
}

const FALLBACK_SPECS: CitySpec[] = [
  { x: 170, y: 196, labelSide: 'right', short: '' },
  { x: 196, y: 224, labelSide: 'right', short: '' },
  { x: 118, y: 276, labelSide: 'left',  short: '' },
  { x: 198, y: 176, labelSide: 'right', short: '' }
]

const HUB: [number, number] = [150.9, 214.4] // Nagpur geographic center

function locateDevice(site: string, index: number): CitySpec {
  const s = site.toLowerCase()
  for (const [city, spec] of Object.entries(CITY_SPECS)) {
    if (s.includes(city)) return spec
  }
  return FALLBACK_SPECS[index % FALLBACK_SPECS.length]
}

export function FleetMap({ devices, now, openByDevice, selectedDevice = '', onSelectDevice }: FleetMapProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)

  const pins = useMemo(
    () => devices.map((d, idx) => {
      const spec = locateDevice(d.site, idx)
      const st = deviceStatus(d, now)
      const active = openByDevice.get(d.id) || 0
      const category = active > 0 ? 'alert' : st === 'Online' ? 'online' : st === 'Offline' ? 'offline' : 'never'
      const pinColor =
        category === 'alert' ? '#DC2626' :
        category === 'online' ? '#16A34A' :
        category === 'offline' ? '#D97706' : '#64748B'
      return { device: d, spec, st, active, category, pinColor }
    }),
    [devices, now, openByDevice]
  )

  const legendCounts = useMemo(() => {
    let alert = 0, online = 0, offline = 0, never = 0
    for (const p of pins) {
      if (p.category === 'alert') alert++
      else if (p.category === 'online') online++
      else if (p.category === 'offline') offline++
      else never++
    }
    return { alert, online, offline, never }
  }, [pins])

  const hovered = hoveredId ? pins.find(p => p.device.id === hoveredId) : null

  return (
    <div className="flex flex-col items-center">
      <div className="relative w-full max-w-[380px] aspect-[380/392]">
        <svg viewBox="0 0 380 392" className="w-full h-full block overflow-visible" role="img" aria-label="Regional India fleet status map">
          <defs>
            <linearGradient id="oceanGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F4F6F9" />
              <stop offset="100%" stopColor="#EFF2F6" />
            </linearGradient>
            <linearGradient id="indiaLandGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#F9FAFB" />
            </linearGradient>
            <filter id="landShadow" x="-8%" y="-6%" width="118%" height="118%">
              <feDropShadow dx="0" dy="4" stdDeviation="5" floodColor="#0F172A" floodOpacity="0.08" />
            </filter>
            <pattern id="mapGridDots" width="18" height="18" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="0.8" fill="#CBD5E1" opacity="0.55" />
            </pattern>
          </defs>

          {/* Clean monochrome map frame & graticule */}
          <rect x="6" y="6" width="368" height="380" rx="12" fill="url(#oceanGrad)" stroke="#E3E7EE" strokeWidth="1" />
          <rect x="6" y="6" width="368" height="380" rx="12" fill="url(#mapGridDots)" />

          {/* Exact projected latitude guides (10°N, 20°N, 30°N) */}
          {INDIA_LAT_GUIDES.map(y => (
            <line key={y} x1="16" x2="364" y1={y} y2={y} stroke="#E2E8F0" strokeWidth="0.7" strokeDasharray="3 5" />
          ))}

          {/* High-resolution composite India boundary + islands (Data{Meet}, CC BY 4.0) */}
          <g filter="url(#landShadow)">
            <path
              d={INDIA_MAINLAND_PATH}
              fill="url(#indiaLandGrad)"
              stroke="#475569"
              strokeOpacity="0.62"
              strokeWidth="0.95"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {INDIA_ISLAND_PATHS.map((d, i) => (
              <path
                key={`isl-${i}`}
                d={d}
                fill="url(#indiaLandGrad)"
                stroke="#475569"
                strokeOpacity="0.62"
                strokeWidth="0.85"
                strokeLinejoin="round"
              />
            ))}
            {INDIA_LAKSHADWEEP_DOTS.map(([lx, ly], i) => (
              <circle
                key={`lk-${i}`}
                cx={lx}
                cy={ly}
                r="1"
                fill="#FFFFFF"
                stroke="#475569"
                strokeOpacity="0.6"
                strokeWidth="0.7"
              />
            ))}
          </g>

          {/* Relay network arcs from Nagpur hub */}
          {pins.map(p => {
            const mx = (HUB[0] + p.spec.x) / 2
            const my = (HUB[1] + p.spec.y) / 2 - 12
            const isHi = hoveredId === p.device.id || selectedDevice === p.device.id
            return (
              <path
                key={`arc-${p.device.id}`}
                d={`M${HUB[0]},${HUB[1]} Q${mx},${my} ${p.spec.x},${p.spec.y}`}
                fill="none"
                stroke={p.category === 'alert' ? '#DC2626' : p.category === 'online' ? '#0F766E' : '#94A3B8'}
                strokeWidth={isHi ? 1.6 : 1}
                opacity={isHi ? 0.85 : p.category === 'alert' ? 0.45 : 0.25}
                className={p.category === 'alert' || p.category === 'online' ? 'signal-arc' : ''}
              />
            )
          })}

          {/* Hub pulse ring */}
          <circle cx={HUB[0]} cy={HUB[1]} r="4.5" fill="#0F766E" opacity="0.18" />
          <circle cx={HUB[0]} cy={HUB[1]} r="2.2" fill="#0F766E" opacity="0.75" />

          {/* Interactive device pins */}
          {pins.map(p => {
            const { x, y, labelSide, dy = 0 } = p.spec
            const isHover = hoveredId === p.device.id
            const isSelected = selectedDevice === p.device.id
            const textAnchor = labelSide === 'right' ? 'start' : 'end'
            const tx = labelSide === 'right' ? x + 9 : x - 9
            const ty = y + 3.2 + dy

            return (
              <g
                key={p.device.id}
                transform={`translate(${x},${y})`}
                role="button"
                tabIndex={0}
                aria-label={`${p.device.site} (${p.device.id}): ${p.st}, ${formatValue('temperature', p.device.temperature)}${p.active > 0 ? `, ${p.active} active alert${p.active > 1 ? 's' : ''}` : ''}`}
                onMouseEnter={() => setHoveredId(p.device.id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={() => setHoveredId(p.device.id)}
                onBlur={() => setHoveredId(null)}
                onClick={() => onSelectDevice(p.device)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectDevice(p.device) } }}
                className="cursor-pointer focus:outline-none"
              >
                {isSelected && (
                  <circle r="11" fill="none" stroke="#0F766E" strokeWidth="1.8" strokeDasharray="3 2" />
                )}
                {(p.category === 'alert' || p.category === 'online') && (
                  <circle r="6" fill={p.pinColor} className="breach-halo" opacity="0.32" />
                )}
                <circle
                  r={isHover || isSelected ? 6.8 : 5}
                  fill={p.pinColor}
                  stroke="#FFFFFF"
                  strokeWidth="1.8"
                  style={{ transition: 'r 140ms ease' }}
                />
                {/* Tiny white halo behind label for crisp readability over lines */}
                <text
                  x={tx - x}
                  y={ty - y}
                  textAnchor={textAnchor}
                  fontSize="9.2"
                  fontWeight="700"
                  stroke="#FFFFFF"
                  strokeWidth="3"
                  strokeLinejoin="round"
                  opacity="0.92"
                  className="pointer-events-none select-none"
                >
                  {p.device.id}
                </text>
                <text
                  x={tx - x}
                  y={ty - y}
                  textAnchor={textAnchor}
                  fontSize="9.2"
                  fontWeight="700"
                  fill={p.category === 'alert' ? '#991B1B' : isHover || isSelected ? '#0F766E' : '#1E293B'}
                  className="pointer-events-none select-none"
                >
                  {p.device.id}
                </text>
              </g>
            )
          })}
        </svg>

        {/* Smart edge-aware floating glass tooltip */}
        {hovered && (
          <div
            className="chart-tooltip pointer-events-none absolute z-20 w-44 rounded-xl p-2.5 text-xs"
            style={{
              left: hovered.spec.x > 190
                ? `${Math.max(3, (hovered.spec.x / 380) * 100 - 50)}%`
                : `${Math.min(50, (hovered.spec.x / 380) * 100 + 9)}%`,
              top: `${Math.max(3, Math.min(72, (hovered.spec.y / 392) * 100 - 12))}%`
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <b className="font-display text-slate-900 truncate">{hovered.device.site}</b>
              <span className="rounded bg-slate-100 px-1 py-0 text-[10px] font-semibold text-slate-600">{hovered.device.id}</span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <StatusPill label={hovered.st} tone={statusToneForConnectivity(hovered.st)} className="!px-1.5 !py-0 !text-[9px]" />
              {hovered.active > 0 && (
                <span className="rounded bg-[#FEF2F2] px-1.5 py-0 text-[10px] font-bold text-[#B91C1C]">
                  {hovered.active} alert{hovered.active > 1 ? 's' : ''}
                </span>
              )}
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px] tabular-nums text-slate-600">
              <span>Temp <b className="text-slate-900">{formatValue('temperature', hovered.device.temperature)}</b></span>
              <span>Batt <b className="text-slate-900">{formatValue('battery', hovered.device.battery)}</b></span>
            </div>
          </div>
        )}
      </div>

      {/* Live mutually-exclusive legend counts */}
      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1 text-[10.5px] font-medium text-slate-600 tabular-nums">
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#DC2626]" />Active alert <b className="text-slate-900">{legendCounts.alert}</b></span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#16A34A]" />Online <b className="text-slate-900">{legendCounts.online}</b></span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#D97706]" />Offline <b className="text-slate-900">{legendCounts.offline}</b></span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#64748B]" />Never seen <b className="text-slate-900">{legendCounts.never}</b></span>
      </div>
    </div>
  )
}
