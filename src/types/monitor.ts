export type CarrierKey = 'ct' | 'cu' | 'cm';

export type ProbeMode = 'tcp' | 'http';

export interface CarrierTarget {
  key: CarrierKey;
  label: string;
  shortLabel: string;
  region: string;
  host: string;
  port: number;
  mode: ProbeMode;
  url?: string;
}

export interface CarrierMetrics {
  key: CarrierKey;
  label: string;
  target: string;
  mode: ProbeMode;
  latencyMs: number | null;
  lossPct: number;
  jitterMs: number | null;
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  sent: number;
  lost: number;
  status: 'ok' | 'warn' | 'down' | 'pending';
  lastCheckedAt: number;
  error?: string;
}

export interface NodeSample {
  ts: number;
  cpuPct: number;
  memPct: number;
  memUsedBytes: number;
  memTotalBytes: number;
  swapPct: number;
  swapUsedBytes: number;
  swapTotalBytes: number;
  diskPct: number;
  diskUsedBytes: number;
  diskTotalBytes: number;
  netRxBps: number;
  netTxBps: number;
  netRxTotal: number;
  netTxTotal: number;
  load1: number;
  load5: number;
  load15: number;
  uptimeSec: number;
  ctMs: number | null;
  ctLoss: number;
  cuMs: number | null;
  cuLoss: number;
  cmMs: number | null;
  cmLoss: number;
}

export interface NodeInfo {
  id: string;
  name: string;
  region: string;
  provider: string;
  role: 'local' | 'remote';
  hostname: string;
  os: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  memTotalBytes: number;
  diskTotalBytes: number;
  online: boolean;
  lastSeenAt: number;
  createdAt: number;
  latest: NodeSample | null;
  carriers: Record<CarrierKey, CarrierMetrics>;
  token?: string;
}

export interface ProbeConfig {
  intervalSec: number;
  timeoutMs: number;
  windowSize: number;
  targets: Record<CarrierKey, CarrierTarget>;
}

export interface StreamInitPayload {
  nodes: NodeInfo[];
  probeConfig: ProbeConfig;
  histories: Record<string, NodeSample[]>;
  serverTime: number;
}

export interface StreamSamplePayload {
  nodeId: string;
  node: NodeInfo;
  sample: NodeSample;
}

export type TimeRange = '10m' | '1h' | '6h' | '24h';

export type NavTab = 'nodes' | 'overview' | 'settings';

export interface AuthStatus {
  authenticated: boolean;
  needsSetup: boolean;
  publicRead: boolean;
  adminUser: string;
  user: string | null;
  source: 'env' | 'stored' | 'none';
}

