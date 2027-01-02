export type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER' | 'DEMO' | ''

export interface Session {
  enabled: boolean
  username?: string
  role: Role | string
  csrf?: string
}

export interface DeviceRow {
  id: string
  site: string
  contact: number | null
  revision: number
  measured?: number | null
  temperature?: number | string | null
  temperatureAt?: number | null
  battery?: number | string | null
  batteryAt?: number | null
  smoke?: number | string | null
  smokeAt?: number | null
}

export interface SampleRow {
  id: string
  device: string
  kind: string
  reading: number | string
  captured: number
  received: number
  replay: boolean
  status: string
  attempts?: number
  due?: number
  reason?: string | null
  processed?: number | null
  trace_id?: string | null
}

export interface RuleRow {
  rule_id: number
  version: number
  name: string
  device: string | null
  kind: 'THRESHOLD' | 'NAMED_EVENT' | 'INACTIVITY' | string
  metric: string | null
  comparison: 'GT' | 'LT' | null
  threshold: number | string | null
  seconds: number | null
  recipient: string
  enabled: boolean
  starts?: number
  ends?: number | null
}

export interface IncidentRow {
  id: number
  device: string
  rule_id: number
  opening_version: number
  state: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | string
  opened: number
  acknowledged?: number | null
  resolved?: number | null
  revision: number
  name: string
  kind?: string
  metric?: string | null
  comparison?: string | null
  threshold?: number | string | null
  seconds?: number | null
  delivery?: string | null
  error?: string | null
  matches?: number
}

export interface DecisionRow {
  id: number
  device: string
  sample: string | null
  rule_id: number
  version: number
  reason: string
  checked: number
  last_contact?: number | null
  reading?: number | string | null
  metric?: string | null
  incident?: number | null
}

export interface ActionEntry {
  incident: number
  state: string
  actor: string
  note?: string | null
  acted: number
}

export interface IncidentDetail {
  incident: IncidentRow
  evidence: DecisionRow[]
  actions: ActionEntry[]
  latestReadings: SampleRow[]
}

export interface EventDetail {
  sample: SampleRow
  decisions: DecisionRow[]
}

export interface NotificationRow {
  incident: number
  recipient: string
  status: string
  attempts: number
  due?: number
  error?: string | null
  delivered?: number | null
}

export interface InboxRow {
  incident: number
  recipient: string
  received: number
}

export interface HealthSnapshot {
  worker: number
  receiver: boolean
  demo: boolean
  waiting: number
  failed: number
  oldestPendingMs?: number
  workerEnabled?: boolean
  lastRunAgeMs?: number | null
  maxPending?: number
  deviceRatePerSec?: number
  notificationsPending?: number
  notificationsFailed?: number
  deliveries: NotificationRow[]
  inbox?: InboxRow[]
}

export interface OverviewSnapshot {
  devices: DeviceRow[]
  sparklines?: Record<string, (number | string)[]>
  incidents: IncidentRow[]
  events: SampleRow[]
  rules: RuleRow[]
  health: HealthSnapshot
  now: number
  recent: number
  open: number
  ack: number
}

export type TimeRangeKey = '15m' | '1h' | '6h' | '24h' | 'all'
export type SeverityTier = 'CRITICAL' | 'WARNING' | 'INFO'

export interface DeviceKeyMeta {
  device: string
  site: string
  enabled: boolean | null
  rotated: number | null
}

export interface AdminMetrics {
  accepted: number
  duplicate: number
  rejectedOverload: number
  rejectedRateLimit: number
  queuePending: number
  workerLastRunAgeMs: number
  hikariActive: number
  hikariIdle: number
  hikariMax: number
  uptimeSeconds: number
}

export interface AdminAuditRow {
  id: number
  action: string
  entity_type: string
  entity_id: string
  actor: string
  summary: string
  created: number
}

export interface PageResult<T> {
  items: T[]
  nextCursor: string | null
  serverTime?: number
}

export interface FailedJobRow {
  id: string | number
  device: string
  attempts: number
  error?: string | null
  created: number
  version: number
}

export interface RetryAuditRow {
  id: number
  queue: string
  jobId: string
  previousAttempts: number
  previousError?: string | null
  actor: string
  reason: string
  requested: number
}

export type ConnectivityState = 'Online' | 'Offline' | 'Never seen'
export type PageName = 'Overview' | 'Devices' | 'Events' | 'Rules' | 'Incidents' | 'Health' | 'Admin'
