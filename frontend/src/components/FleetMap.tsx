import React, { useMemo, useState } from 'react'
import type { DeviceRow } from '../types'
import { deviceStatus, formatValue } from '../api'
import { StatusPill, statusToneForConnectivity } from './ui'

interface FleetMapProps {
  devices: DeviceRow[]
  now: number
  openByDevice: Map<string, number>
  onSelectDevice: (device: DeviceRow) => void
}

// Normalized coordinates on 360 x 390 minimalist India silhouette
const CITY_COORDS: Record<string, [number, number]> = {
  delhi: [130, 108],
  jaipur: [108, 134],
  ahmedabad: [74, 174],
  kolkata: [242, 186],
  mumbai: [82, 224],
  pune: [96, 238],
  hyderabad: [148, 250],
  bengaluru: [130, 302],
  chennai: [176, 300],
  kochi: [118, 342],
  lucknow: [174, 132],
  nagpur: [152, 202],
  bhopal: [132, 176],
  surat: [78, 196],
  indore: [112, 184],
  chandigarh: [122, 82],
  patna: [212, 148],
  guwahati: [288, 134]
}

const FALLBACK_SPOTS: [number, number][] = [
  [162, 166], [190, 212], [118, 270], [210, 240], [150, 128], [186, 272]
]

function locateDevice(site: string, index: number): [number, number] {
  const s = site.toLowerCase()
  for (const [city, coord] of Object.entries(CITY_COORDS)) {
    if (s.includes(city)) return coord
  }
  return FALLBACK_SPOTS[index % FALLBACK_SPOTS.length]
}

// Clean minimalist vector silhouette of India
const INDIA_PATH =
  'M118,22 L134,18 L152,32 L144,50 L158,64 L172,78 L160,94 L184,112 L212,124 L242,126 ' +
  'L268,120 L294,110 L318,122 L328,138 L312,152 L298,144 L294,166 L282,172 L274,158 ' +
  'L262,174 L248,176 L246,200 L226,204 L214,226 L196,248 L184,274 L178,308 L158,334 ' +
  'L142,360 L128,368 L116,350 L102,322 L88,292 L80,256 L72,226 L66,204 L52,190 ' +
  'L44,174 L58,158 L70,152 L66,136 L86,122 L98,100 L94,76 L104,54 L108,36 Z'

// Central operations hub (Nagpur center) for subtle relay network arcs
const HUB: [number, number] = [152, 202]

export function FleetMap({ devices, now, openByDevice, onSelectDevice }: FleetMapProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)

  const pins = useMemo(
    () => devices.map((d, idx) => {
      const [x, y] = locateDevice(d.site, idx)
      const st = deviceStatus(d, now)
      const active = openByDevice.get(d.id) || 0
      const pinColor = active > 0 ? '#DC2626' : st === 'Online' ? '#16A34A' : st === 'Offline' ? '#D97706' : '#64748B'
      return { device: d, x, y, st, active, pinColor }
    }),
    [devices, now, openByDevice]
  )

  const hovered = hoveredId ? pins.find(p => p.device.id === hoveredId) : null

  return (
    <div className="relative flex flex-col items-center">
      <div className="relative w-full max-w-[330px] aspect-[360/385]">
        <svg viewBox="0 0 360 385" className="w-full h-full block" role="img" aria-label="Regional India fleet status map">
          <defs>
            <linearGradient id="indiaFill" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#F0FDFA" />
              <stop offset="55%" stopColor="#F1F5F9" />
              <stop offset="100%" stopColor="#E2E8F0" stopOpacity="0.65" />
            </linearGradient>
            <pattern id="mapDots" width="16" height="16" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="0.9" fill="#CBD5E1" opacity="0.55" />
            </pattern>
          </defs>

          <rect x="0" y="0" width="360" height="385" rx="14" fill="url(#mapDots)" opacity="0.45" />

          {/* Silhouette */}
          <path d={INDIA_PATH} fill="url(#indiaFill)" stroke="#94A3B8" strokeWidth="1.25" strokeLinejoin="round" />

          {/* Subtle relay network arcs from central hub */}
          {pins.map(p => {
            if (p.device.id === 'HUB') return null
            const mx = (HUB[0] + p.x) / 2
            const my = (HUB[1] + p.y) / 2 - 14
            return (
              <path
                key={`arc-${p.device.id}`}
                d={`M${HUB[0]},${HUB[1]} Q${mx},${my} ${p.x},${p.y}`}
                fill="none"
                stroke={p.active > 0 ? '#DC2626' : '#0F766E'}
                strokeWidth="1"
                opacity={hoveredId === p.device.id ? 0.65 : 0.22}
                className={p.st === 'Online' || p.active > 0 ? 'signal-arc' : ''}
              />
            )
          })}

          {/* Central hub marker */}
          <circle cx={HUB[0]} cy={HUB[1]} r="2.8" fill="#0F766E" opacity="0.4" />

          {/* Interactive device pins */}
          {pins.map(p => {
            const isHover = hoveredId === p.device.id
            const labelRight = p.x < 190
            return (
              <g
                key={p.device.id}
                transform={`translate(${p.x},${p.y})`}
                role="button"
                tabIndex={0}
                aria-label={`${p.device.site} (${p.device.id}): ${p.st}, ${formatValue('temperature', p.device.temperature)}`}
                onMouseEnter={() => setHoveredId(p.device.id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={() => setHoveredId(p.device.id)}
                onBlur={() => setHoveredId(null)}
                onClick={() => onSelectDevice(p.device)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectDevice(p.device) } }}
                className="cursor-pointer focus:outline-none"
              >
                {(p.active > 0 || p.st === 'Online') && (
                  <circle r="6" fill={p.pinColor} className="breach-halo" opacity="0.35" />
                )}
                <circle
                  r={isHover ? 7.5 : 5.5}
                  fill={p.pinColor}
                  stroke="#FFFFFF"
                  strokeWidth="2"
                  style={{ transition: 'r 150ms ease' }}
                />
                <text
                  x={labelRight ? 9 : -9}
                  y="3.5"
                  textAnchor={labelRight ? 'start' : 'end'}
                  fontSize="9.5"
                  fontWeight={isHover || p.active > 0 ? '700' : '600'}
                  fill={p.active > 0 ? '#991B1B' : isHover ? '#0F766E' : '#334155'}
                  className="pointer-events-none select-none"
                >
                  {p.device.id}
                </text>
              </g>
            )
          })}
        </svg>

        {/* Floating glass tooltip */}
        {hovered && (
          <div
            className="chart-tooltip pointer-events-none absolute z-20 w-44 rounded-xl p-2.5 text-xs"
            style={{
              left: hovered.x > 180 ? `${Math.max(4, (hovered.x / 360) * 100 - 48)}%` : `${Math.min(52, (hovered.x / 360) * 100 + 4)}%`,
              top: `${Math.max(2, Math.min(72, (hovered.y / 385) * 100 - 12))}%`
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <b className="font-display text-slate-900 truncate">{hovered.device.site}</b>
              <span className="rounded bg-slate-100 px-1 py-0 text-[10px] font-semibold text-slate-600">{hovered.device.id}</span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <StatusPill label={hovered.st} tone={statusToneForConnectivity(hovered.st)} className="!px-1.5 !py-0 !text-[9px]" />
              {hovered.active > 0 && <span className="text-[10px] font-bold text-[#B91C1C]">{hovered.active} alert{hovered.active > 1 ? 's' : ''}</span>}
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px] tabular-nums text-slate-600">
              <span>Temp <b className="text-slate-900">{formatValue('temperature', hovered.device.temperature)}</b></span>
              <span>Batt <b className="text-slate-900">{formatValue('battery', hovered.device.battery)}</b></span>
            </div>
          </div>
        )}
      </div>

      {/* Compact legend */}
      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[10px] font-medium text-slate-500">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#DC2626]" />Active alert</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#16A34A]" />Online</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#D97706]" />Offline</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#64748B]" />Never seen</span>
      </div>
    </div>
  )
}
