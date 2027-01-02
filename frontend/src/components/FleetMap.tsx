import React, { useMemo, useState } from 'react'
import type { DeviceRow } from '../types'
import { deviceStatus, formatValue } from '../api'
import { StatusPill, statusToneForConnectivity } from './ui'

interface FleetMapProps {
  devices: DeviceRow[]
  now: number
  openByDevice: Map<string, number>
  selectedDevice?: string
  onSelectDevice: (device: DeviceRow) => void
}

// Real equirectangular projection (cos 22.5° corrected) on 380 × 400 viewBox
// Source: simplified Natural Earth India mainland polygon (136 pts)
const INDIA_PATH =
  'M136.1,43.4 L147.9,57.3 L146.8,67 L151.2,73 L150.8,79.1 L142.9,77.5 L146,90.6 L156.8,98.1 ' +
  'L172,106.4 L165.1,111.8 L160.8,122.9 L171.4,127.4 L181.8,133.2 L196.1,139.9 L211.1,141.4 ' +
  'L217.4,147.5 L225.9,148.6 L239.1,151.4 L248.2,151.2 L249.5,146.5 L248.1,138.9 L248.9,133.8 ' +
  'L255.6,131.3 L256.5,140.7 L256.7,143 L266.7,147.5 L273.6,145.7 L282.9,146.5 L291.8,146.1 ' +
  'L292.6,138.8 L288.1,135 L297,133.6 L306.9,124.7 L319.6,117.2 L328.8,120.1 L336.6,115.1 ' +
  'L341.8,122.5 L338,127.5 L349.9,129.2 L350.7,133.7 L346.9,135.9 L347.8,143.2 L339.9,141.1 ' +
  'L325.7,149.3 L326.1,156.1 L320,166 L319.4,171.8 L314.6,181.6 L306,178.9 L305.6,191.2 ' +
  'L303.1,195.2 L304.2,200.3 L298.8,203.1 L293,184.2 L290,184.3 L288.2,191.9 L282.2,185.7 ' +
  'L285.6,179 L290.5,178.3 L295.6,168.2 L289.3,166.2 L279.1,166.4 L268.6,164.7 L267.7,156.5 ' +
  'L262.4,155.9 L253.8,150.8 L249.9,158.8 L257.8,165.1 L250.9,169.5 L248.5,173.9 L255.3,177 ' +
  'L253.4,184.2 L257.2,193.1 L258.9,202.9 L257.3,207.2 L249.9,207.1 L236.3,209.5 L237,218.5 ' +
  'L231.1,225.5 L215.3,233.5 L203.1,247.5 L194.8,254.9 L183.9,262.7 L183.9,268.2 L178.4,271.1 ' +
  'L168.5,275.4 L163.4,276 L160.1,285 L162.4,300.5 L163,310.3 L158.3,321.6 L158.3,341.8 ' +
  'L152.6,342.3 L147.6,351.4 L151,355.3 L141,358.7 L137.3,366.8 L132.9,370.2 L122.5,359.1 ' +
  'L117.4,342.5 L113.2,330.5 L109.3,324.9 L103.5,313.5 L100.8,298.6 L98.9,291.2 L88.9,274.9 ' +
  'L84.4,251.9 L81.1,236.7 L81.1,222.3 L79,211.2 L63.1,218.3 L55.3,216.9 L41,202.5 L46.3,198.2 ' +
  'L43,193.6 L30.2,183.5 L37.5,175.6 L61.6,175.6 L59.4,165.4 L53.3,159.4 L52,150.2 L44.8,144.9 ' +
  'L56.9,132.5 L69.7,133.4 L81.1,120.9 L88,108.9 L98.7,97 L98.5,88.5 L107.8,81.6 L99,75.8 ' +
  'L95.2,67.7 L91.3,57.3 L96.7,52.2 L113.3,55.1 L125.5,53.4 L136.1,43.4 Z'

interface CitySpec {
  x: number
  y: number
  labelSide: 'left' | 'right'
  dy?: number
  short: string
}

const CITY_SPECS: Record<string, CitySpec> = {
  delhi:     { x: 129.2, y: 125.1, labelSide: 'right', short: 'Delhi' },
  jaipur:    { x: 113.7, y: 145.3, labelSide: 'left',  short: 'Jaipur' },
  ahmedabad: { x: 78.4,  y: 191.5, labelSide: 'left',  short: 'Ahmedabad' },
  mumbai:    { x: 81.8,  y: 238.2, labelSide: 'left',  short: 'Mumbai' },
  pune:      { x: 92.5,  y: 244.9, labelSide: 'right', dy: 6, short: 'Pune' },
  hyderabad: { x: 143.3, y: 258.3, labelSide: 'right', short: 'Hyderabad' },
  bengaluru: { x: 133.4, y: 310.8, labelSide: 'left',  dy: 2, short: 'Bengaluru' },
  chennai:   { x: 162.8, y: 309.5, labelSide: 'right', dy: 2, short: 'Chennai' },
  kolkata:   { x: 251.5, y: 196.8, labelSide: 'right', short: 'Kolkata' },
  kochi:     { x: 118.9, y: 346.8, labelSide: 'left',  short: 'Kochi' },
  lucknow:   { x: 170.3, y: 146.0, labelSide: 'right', short: 'Lucknow' },
  bhopal:    { x: 131.4, y: 188.6, labelSide: 'right', short: 'Bhopal' },
  surat:     { x: 81.2,  y: 213.4, labelSide: 'left',  short: 'Surat' },
  indore:    { x: 114.4, y: 195.0, labelSide: 'left',  short: 'Indore' },
  chandigarh:{ x: 124.5, y: 99.9,  labelSide: 'right', short: 'Chandigarh' },
  patna:     { x: 216.2, y: 160.9, labelSide: 'right', short: 'Patna' },
  guwahati:  { x: 288.6, y: 154.4, labelSide: 'right', short: 'Guwahati' }
}

const FALLBACK_SPECS: CitySpec[] = [
  { x: 170, y: 196, labelSide: 'right', short: '' },
  { x: 196, y: 224, labelSide: 'right', short: '' },
  { x: 118, y: 276, labelSide: 'left',  short: '' },
  { x: 198, y: 176, labelSide: 'right', short: '' }
]

const HUB: [number, number] = [149.9, 213.7] // Nagpur geographic center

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
            <linearGradient id="oceanGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#E4F2F8" />
              <stop offset="55%" stopColor="#EBF4F9" />
              <stop offset="100%" stopColor="#EDEBFB" />
            </linearGradient>
            <linearGradient id="indiaLandGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#CCFBF1" />
              <stop offset="48%" stopColor="#F0FDFA" />
              <stop offset="100%" stopColor="#DBEAFE" />
            </linearGradient>
            <filter id="landShadow" x="-8%" y="-6%" width="118%" height="118%">
              <feDropShadow dx="0" dy="4" stdDeviation="5" floodColor="#0F172A" floodOpacity="0.08" />
            </filter>
            <pattern id="mapGridDots" width="18" height="18" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="0.8" fill="#CBD5E1" opacity="0.55" />
            </pattern>
          </defs>

          {/* Soft tinted ocean backdrop & graticule */}
          <rect x="6" y="6" width="368" height="380" rx="16" fill="url(#oceanGrad)" stroke="#C5DAE6" strokeWidth="1" />
          <rect x="6" y="6" width="368" height="380" rx="16" fill="url(#mapGridDots)" />

          {/* Subtle latitude guides */}
          {[116, 214, 312].map(y => (
            <line key={y} x1="16" x2="364" y1={y} y2={y} stroke="#E2E8F0" strokeWidth="0.7" strokeDasharray="3 5" />
          ))}

          {/* Accurate India mainland silhouette */}
          <path
            d={INDIA_PATH}
            fill="url(#indiaLandGrad)"
            stroke="#64748B"
            strokeOpacity="0.55"
            strokeWidth="1.2"
            strokeLinejoin="round"
            filter="url(#landShadow)"
          />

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
