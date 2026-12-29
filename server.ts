import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import type {
  CarrierKey,
  CarrierMetrics,
  CarrierTarget,
  NodeInfo,
  NodeSample,
  ProbeConfig,
  ProbeMode,
  TimeRange,
} from './src/types/monitor.ts';
import { handleMcpPayload } from './shared/mcp.ts';

dotenv.config();

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_READ = process.env.PUBLIC_READ !== 'false';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

const LOCAL_NODE_ID = 'local';
const SAMPLE_INTERVAL_MS = 2000;
const MAX_HIGHRES_POINTS = 360;
const MAX_ARCHIVE_POINTS = 1440;
const ARCHIVE_BUCKET_MS = 60_000;
const NODE_OFFLINE_AFTER_MS = 180_000;

interface ProbeAttempt {
  ts: number;
  ok: boolean;
  latencyMs: number | null;
  error?: string;
}

interface StoredAdmin {
  user: string;
  passwordHash: string;
}

interface PersistedState {
  probeConfig: ProbeConfig;
  adminAuth?: StoredAdmin;
  remoteNodes: Array<Omit<NodeInfo, 'online' | 'latest' | 'carriers'> & { token: string }>;
}

interface PersistedHistory {
  highRes: Record<string, NodeSample[]>;
  archive: Record<string, NodeSample[]>;
}

const DEFAULT_PROBE_CONFIG: ProbeConfig = {
  intervalSec: 5,
  timeoutMs: 2500,
  windowSize: 30,
  targets: {
    ct: {
      key: 'ct',
      label: '中国电信',
      shortLabel: '电信',
      region: '上海/全国骨干',
      host: 'www.189.cn',
      port: 443,
      mode: 'tcp',
      url: 'https://www.189.cn',
    },
    cu: {
      key: 'cu',
      label: '中国联通',
      shortLabel: '联通',
      region: '北京/全国骨干',
      host: 'www.10010.com',
      port: 443,
      mode: 'tcp',
      url: 'https://www.10010.com',
    },
    cm: {
      key: 'cm',
      label: '中国移动',
      shortLabel: '移动',
      region: '广州/全国骨干',
      host: 'www.10086.cn',
      port: 443,
      mode: 'tcp',
      url: 'https://www.10086.cn',
    },
  },
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function emptyCarrier(target: CarrierTarget): CarrierMetrics {
  return {
    key: target.key,
    label: target.label,
    target: target.mode === 'http' && target.url ? target.url : `${target.host}:${target.port}`,
    mode: target.mode,
    latencyMs: null,
    lossPct: 0,
    jitterMs: null,
    avgMs: null,
    minMs: null,
    maxMs: null,
    sent: 0,
    lost: 0,
    status: 'pending',
    lastCheckedAt: 0,
  };
}

function sanitizeNodeForClient(node: NodeInfo): NodeInfo {
  const { token: _token, ...safe } = node;
  return safe;
}

function safeTokenCompare(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

let storedAdmin: StoredAdmin | null = null;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

function envAdminConfig(): { user: string; password: string } | null {
  const password = (process.env.ADMIN_PASSWORD || '').trim();
  if (!password) return null;
  const user = (process.env.ADMIN_USER || 'admin').trim() || 'admin';
  return { user, password };
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasswordHash(password: string, stored: string): boolean {
  const [salt, hashHex] = stored.split(':');
  if (!salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function createSessionToken(user: string): string {
  const now = Date.now();
  const payload = Buffer.from(JSON.stringify({ user, iat: now, exp: now + SESSION_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): { user: string } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (!safeTokenCompare(expectedSig, sig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { user?: string; exp?: number };
    if (!parsed.user || !parsed.exp || Date.now() > parsed.exp) return null;
    return { user: parsed.user };
  } catch {
    return null;
  }
}

function getRequestAdmin(req: Request): { user: string } | null {
  const auth = req.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  return verifySessionToken(auth.slice(7).trim());
}

function getAuthMeta(req: Request) {
  const envCfg = envAdminConfig();
  const session = getRequestAdmin(req);
  const source: 'env' | 'stored' | 'none' = envCfg ? 'env' : storedAdmin ? 'stored' : 'none';
  const adminUser = envCfg ? envCfg.user : storedAdmin ? storedAdmin.user : (process.env.ADMIN_USER || 'admin').trim() || 'admin';
  return {
    authenticated: Boolean(session),
    needsSetup: source === 'none',
    publicRead: PUBLIC_READ,
    adminUser,
    user: session?.user ?? null,
    source,
  };
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry || now > entry.resetAt) return true;
  return entry.count < 10;
}

function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry || now > entry.resetAt) {
    loginFailures.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}

function clearLoginFailures(ip: string): void {
  loginFailures.delete(ip);
}

function requireAdmin(req: Request, res: Response, next: () => void): void {
  const session = getRequestAdmin(req);
  if (!session) {
    const needsSetup = !envAdminConfig() && !storedAdmin;
    res.status(401).json({
      error: needsSetup ? '请先设置管理员密码' : '请先登录管理员账号',
      needsSetup,
    });
    return;
  }
  next();
}

function isDisallowedHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const [a, b] = host.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  } else if (ipVer === 6) {
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('::ffff:127.')) {
      return true;
    }
    if (host.startsWith('::ffff:10.') || host.startsWith('::ffff:169.254.') || host.startsWith('::ffff:192.168.')) {
      return true;
    }
  }
  return false;
}

function validateTarget(input: unknown, fallback: CarrierTarget): CarrierTarget {
  if (!input || typeof input !== 'object') return fallback;
  const obj = input as Record<string, unknown>;
  const mode: ProbeMode = obj.mode === 'http' ? 'http' : 'tcp';
  const region = typeof obj.region === 'string' ? obj.region.trim().slice(0, 40) : fallback.region;
  const portRaw = Number(obj.port);
  const port = Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535 ? portRaw : fallback.port;

  if (mode === 'http') {
    const rawUrl = typeof obj.url === 'string' ? obj.url.trim() : fallback.url || `https://${fallback.host}`;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`${fallback.label} 的 HTTP 探测地址格式无效`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`${fallback.label} 仅支持 http/https 协议`);
    }
    if (isDisallowedHost(parsed.hostname)) {
      throw new Error(`${fallback.label} 不允许探测内网或回环地址`);
    }
    return {
      ...fallback,
      mode: 'http',
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80,
      url: parsed.toString(),
      region: region || fallback.region,
    };
  }

  const host = typeof obj.host === 'string' ? obj.host.trim() : fallback.host;
  if (!/^[a-zA-Z0-9.:-]+$/.test(host) || host.length > 253 || isDisallowedHost(host)) {
    throw new Error(`${fallback.label} 探测主机无效或属于受限内网地址`);
  }
  return {
    ...fallback,
    mode: 'tcp',
    host,
    port,
    region: region || fallback.region,
    url: fallback.url,
  };
}

let probeConfig: ProbeConfig = structuredClone(DEFAULT_PROBE_CONFIG);
const nodes = new Map<string, NodeInfo>();
const highResHistory = new Map<string, NodeSample[]>();
const archiveHistory = new Map<string, NodeSample[]>();
const probeWindows: Record<CarrierKey, ProbeAttempt[]> = { ct: [], cu: [], cm: [] };
const sseClients = new Set<Response>();

function createLocalNode(): NodeInfo {
  const cpus = os.cpus();
  return {
    id: LOCAL_NODE_ID,
    name: '当前主机',
    region: '本地节点 · 实时采集',
    provider: os.hostname(),
    role: 'local',
    hostname: os.hostname(),
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() || 'Generic CPU',
    cpuCores: cpus.length || 1,
    memTotalBytes: os.totalmem(),
    diskTotalBytes: 0,
    online: true,
    lastSeenAt: Date.now(),
    createdAt: Date.now(),
    latest: null,
    carriers: {
      ct: emptyCarrier(probeConfig.targets.ct),
      cu: emptyCarrier(probeConfig.targets.cu),
      cm: emptyCarrier(probeConfig.targets.cm),
    },
  };
}

function loadPersistedData(): void {
  ensureDataDir();
  nodes.set(LOCAL_NODE_ID, createLocalNode());

  if (fs.existsSync(STATE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as Partial<PersistedState>;
      if (parsed.probeConfig?.targets) {
        const mergedTargets: Record<CarrierKey, CarrierTarget> = {
          ct: validateTarget(parsed.probeConfig.targets.ct, DEFAULT_PROBE_CONFIG.targets.ct),
          cu: validateTarget(parsed.probeConfig.targets.cu, DEFAULT_PROBE_CONFIG.targets.cu),
          cm: validateTarget(parsed.probeConfig.targets.cm, DEFAULT_PROBE_CONFIG.targets.cm),
        };
        const intervalSec = Number(parsed.probeConfig.intervalSec);
        const timeoutMs = Number(parsed.probeConfig.timeoutMs);
        const windowSize = Number(parsed.probeConfig.windowSize);
        probeConfig = {
          intervalSec: Number.isFinite(intervalSec) ? Math.min(60, Math.max(3, Math.round(intervalSec))) : 5,
          timeoutMs: Number.isFinite(timeoutMs) ? Math.min(8000, Math.max(800, Math.round(timeoutMs))) : 2500,
          windowSize: Number.isFinite(windowSize) ? Math.min(120, Math.max(5, Math.round(windowSize))) : 30,
          targets: mergedTargets,
        };
        const local = nodes.get(LOCAL_NODE_ID)!;
        local.carriers = {
          ct: emptyCarrier(probeConfig.targets.ct),
          cu: emptyCarrier(probeConfig.targets.cu),
          cm: emptyCarrier(probeConfig.targets.cm),
        };
      }
      if (parsed.adminAuth?.user && parsed.adminAuth?.passwordHash) {
        storedAdmin = {
          user: String(parsed.adminAuth.user).slice(0, 40),
          passwordHash: String(parsed.adminAuth.passwordHash),
        };
      }
      if (Array.isArray(parsed.remoteNodes)) {
        for (const rn of parsed.remoteNodes) {
          if (!rn?.id || rn.id === LOCAL_NODE_ID) continue;
          nodes.set(rn.id, {
            ...rn,
            role: 'remote',
            online: Date.now() - (rn.lastSeenAt || 0) < NODE_OFFLINE_AFTER_MS,
            latest: null,
            carriers: {
              ct: emptyCarrier(probeConfig.targets.ct),
              cu: emptyCarrier(probeConfig.targets.cu),
              cm: emptyCarrier(probeConfig.targets.cm),
            },
          });
        }
      }
    } catch {
      // ignore
    }
  }

  if (fs.existsSync(HISTORY_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')) as Partial<PersistedHistory>;
      if (parsed.highRes && typeof parsed.highRes === 'object') {
        for (const [id, arr] of Object.entries(parsed.highRes)) {
          if (nodes.has(id) && Array.isArray(arr)) {
            highResHistory.set(id, arr.slice(-MAX_HIGHRES_POINTS));
            const last = arr[arr.length - 1];
            const node = nodes.get(id);
            if (node && last) {
              node.latest = last;
              if (node.role === 'remote') {
                node.lastSeenAt = last.ts;
                node.online = Date.now() - last.ts < NODE_OFFLINE_AFTER_MS;
              }
            }
          }
        }
      }
      if (parsed.archive && typeof parsed.archive === 'object') {
        for (const [id, arr] of Object.entries(parsed.archive)) {
          if (nodes.has(id) && Array.isArray(arr)) {
            archiveHistory.set(id, arr.slice(-MAX_ARCHIVE_POINTS));
          }
        }
      }
    } catch {
      // ignore
    }
  }
}

let stateDirty = false;
let historyDirty = false;

function persistAll(): void {
  ensureDataDir();
  if (stateDirty) {
    const remoteNodes = Array.from(nodes.values())
      .filter((n) => n.role === 'remote' && n.token)
      .map((n) => ({
        id: n.id,
        name: n.name,
        region: n.region,
        provider: n.provider,
        role: 'remote' as const,
        hostname: n.hostname,
        os: n.os,
        arch: n.arch,
        cpuModel: n.cpuModel,
        cpuCores: n.cpuCores,
        memTotalBytes: n.memTotalBytes,
        diskTotalBytes: n.diskTotalBytes,
        lastSeenAt: n.lastSeenAt,
        createdAt: n.createdAt,
        token: n.token!,
      }));
    const payload: PersistedState = {
      probeConfig,
      adminAuth: storedAdmin ?? undefined,
      remoteNodes,
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(payload, null, 2));
    stateDirty = false;
  }

  if (historyDirty) {
    const payload: PersistedHistory = {
      highRes: Object.fromEntries(highResHistory.entries()),
      archive: Object.fromEntries(archiveHistory.entries()),
    };
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(payload));
    historyDirty = false;
  }
}

function appendSample(nodeId: string, sample: NodeSample): void {
  let hr = highResHistory.get(nodeId);
  if (!hr) {
    hr = [];
    highResHistory.set(nodeId, hr);
  }
  hr.push(sample);
  if (hr.length > MAX_HIGHRES_POINTS) hr.splice(0, hr.length - MAX_HIGHRES_POINTS);

  let ar = archiveHistory.get(nodeId);
  if (!ar) {
    ar = [];
    archiveHistory.set(nodeId, ar);
  }
  const lastBucket = ar[ar.length - 1];
  if (!lastBucket || sample.ts - lastBucket.ts >= ARCHIVE_BUCKET_MS) {
    ar.push(sample);
    if (ar.length > MAX_ARCHIVE_POINTS) ar.splice(0, ar.length - MAX_ARCHIVE_POINTS);
  } else {
    ar[ar.length - 1] = {
      ...sample,
      ts: lastBucket.ts,
      cpuPct: Number((lastBucket.cpuPct * 0.7 + sample.cpuPct * 0.3).toFixed(1)),
      memPct: Number((lastBucket.memPct * 0.7 + sample.memPct * 0.3).toFixed(1)),
      netRxBps: Math.round(lastBucket.netRxBps * 0.5 + sample.netRxBps * 0.5),
      netTxBps: Math.round(lastBucket.netTxBps * 0.5 + sample.netTxBps * 0.5),
    };
  }
  historyDirty = true;
}

function getHistoryForRange(nodeId: string, range: TimeRange): NodeSample[] {
  const now = Date.now();
  const hr = highResHistory.get(nodeId) || [];
  const ar = archiveHistory.get(nodeId) || [];
  if (range === '10m') return hr.filter((p) => p.ts >= now - 10 * 60_000);
  const windowMs = range === '1h' ? 60 * 60_000 : range === '6h' ? 6 * 60 * 60_000 : 24 * 60 * 60_000;
  const cutoff = now - windowMs;
  const filteredArchive = ar.filter((p) => p.ts >= cutoff);
  if (filteredArchive.length >= 12) return filteredArchive;
  const combined = [...filteredArchive, ...hr.filter((p) => p.ts >= cutoff)];
  const deduped = new Map<number, NodeSample>();
  for (const s of combined) deduped.set(Math.floor(s.ts / 2000) * 2000, s);
  return Array.from(deduped.values()).sort((a, b) => a.ts - b.ts).slice(-180);
}

function broadcast(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

let prevCpuTotals: { idle: number; total: number } | null = null;
let prevNetTotals: { rx: number; tx: number; ts: number } | null = null;
let cachedDisk = { used: 0, total: 0, pct: 0, lastRead: 0 };

function readCpuPct(): number {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  if (!prevCpuTotals) {
    prevCpuTotals = { idle, total };
    return 0;
  }
  const idleDiff = idle - prevCpuTotals.idle;
  const totalDiff = total - prevCpuTotals.total;
  prevCpuTotals = { idle, total };
  if (totalDiff <= 0) return 0;
  return Number(Math.max(0, Math.min(100, (1 - idleDiff / totalDiff) * 100)).toFixed(1));
}

function readMemoryStats() {
  try {
    const content = fs.readFileSync('/proc/meminfo', 'utf8');
    const map: Record<string, number> = {};
    for (const line of content.split('\n')) {
      const m = /^([A-Za-z0-9_()]+):\s+(\d+)/.exec(line);
      if (m) map[m[1]] = Number(m[2]) * 1024;
    }
    const memTotal = map.MemTotal || os.totalmem();
    const memAvail = map.MemAvailable ?? (map.MemFree || 0) + (map.Buffers || 0) + (map.Cached || 0);
    const memUsed = Math.max(0, memTotal - memAvail);
    const memPct = memTotal > 0 ? Number(((memUsed / memTotal) * 100).toFixed(1)) : 0;
    const swapTotal = map.SwapTotal || 0;
    const swapFree = map.SwapFree || 0;
    const swapUsed = Math.max(0, swapTotal - swapFree);
    const swapPct = swapTotal > 0 ? Number(((swapUsed / swapTotal) * 100).toFixed(1)) : 0;
    return { memTotal, memUsed, memPct, swapTotal, swapUsed, swapPct };
  } catch {
    const memTotal = os.totalmem();
    const memUsed = Math.max(0, memTotal - os.freemem());
    return {
      memTotal,
      memUsed,
      memPct: memTotal > 0 ? Number(((memUsed / memTotal) * 100).toFixed(1)) : 0,
      swapTotal: 0,
      swapUsed: 0,
      swapPct: 0,
    };
  }
}

async function readDiskStats() {
  const now = Date.now();
  if (cachedDisk.total > 0 && now - cachedDisk.lastRead < 30_000) {
    return { used: cachedDisk.used, total: cachedDisk.total, pct: cachedDisk.pct };
  }
  try {
    const { stdout } = await execFileAsync('df', ['-B1', '/'], { timeout: 3000 });
    const lines = stdout.trim().split('\n');
    if (lines.length >= 2) {
      const cols = lines[1].trim().split(/\s+/);
      const total = Number(cols[1]);
      const used = Number(cols[2]);
      if (Number.isFinite(total) && total > 0 && Number.isFinite(used)) {
        const pct = Number(((used / total) * 100).toFixed(1));
        cachedDisk = { used, total, pct, lastRead: now };
        return { used, total, pct };
      }
    }
  } catch {
    // ignore
  }
  return { used: cachedDisk.used, total: cachedDisk.total, pct: cachedDisk.pct };
}

function readNetworkTotals(): { rx: number; tx: number } {
  try {
    const content = fs.readFileSync('/proc/net/dev', 'utf8');
    let rx = 0;
    let tx = 0;
    for (const line of content.split('\n').slice(2)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [ifacePart, statsPart] = trimmed.split(':');
      if (!ifacePart || !statsPart) continue;
      const iface = ifacePart.trim();
      if (iface === 'lo' || iface.startsWith('docker') || iface.startsWith('veth')) continue;
      const fields = statsPart.trim().split(/\s+/).map(Number);
      if (fields.length >= 9 && Number.isFinite(fields[0]) && Number.isFinite(fields[8])) {
        rx += fields[0];
        tx += fields[8];
      }
    }
    return { rx, tx };
  } catch {
    return { rx: 0, tx: 0 };
  }
}

function readNetworkStats() {
  const now = Date.now();
  const totals = readNetworkTotals();
  if (!prevNetTotals) {
    prevNetTotals = { ...totals, ts: now };
    return { rxBps: 0, txBps: 0, rxTotal: totals.rx, txTotal: totals.tx };
  }
  const elapsedSec = Math.max(0.2, (now - prevNetTotals.ts) / 1000);
  const rxDiff = totals.rx >= prevNetTotals.rx ? totals.rx - prevNetTotals.rx : 0;
  const txDiff = totals.tx >= prevNetTotals.tx ? totals.tx - prevNetTotals.tx : 0;
  prevNetTotals = { ...totals, ts: now };
  return {
    rxBps: Math.round(rxDiff / elapsedSec),
    txBps: Math.round(txDiff / elapsedSec),
    rxTotal: totals.rx,
    txTotal: totals.tx,
  };
}

function probeTcp(host: string, port: number, timeoutMs: number): Promise<{ ok: boolean; latencyMs: number | null; error?: string }> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (ok) {
        const ms = Number(process.hrtime.bigint() - start) / 1_000_000;
        resolve({ ok: true, latencyMs: Number(ms.toFixed(1)) });
      } else {
        resolve({ ok: false, latencyMs: null, error });
      }
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, '连接超时'));
    socket.once('error', (err: NodeJS.ErrnoException) => finish(false, err.code === 'ECONNREFUSED' ? '端口拒绝连接' : err.code || '网络不可达'));
    try {
      socket.connect(port, host);
    } catch {
      finish(false, '无法创建连接');
    }
  });
}

async function probeHttp(urlStr: string, timeoutMs: number): Promise<{ ok: boolean; latencyMs: number | null; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = process.hrtime.bigint();
  try {
    const res = await fetch(urlStr, { method: 'HEAD', redirect: 'manual', signal: controller.signal });
    const ms = Number(process.hrtime.bigint() - start) / 1_000_000;
    clearTimeout(timer);
    return res.status > 0 ? { ok: true, latencyMs: Number(ms.toFixed(1)) } : { ok: false, latencyMs: null, error: '无响应' };
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === 'AbortError') return { ok: false, latencyMs: null, error: '请求超时' };
    return { ok: false, latencyMs: null, error: 'HTTP 不可达' };
  }
}

function summarizeCarrier(target: CarrierTarget, attempts: ProbeAttempt[]): CarrierMetrics {
  const sent = attempts.length;
  const lost = attempts.filter((a) => !a.ok).length;
  const lossPct = sent > 0 ? Number(((lost / sent) * 100).toFixed(1)) : 0;
  const okSamples = attempts.filter((a) => a.ok && a.latencyMs !== null).map((a) => a.latencyMs!);
  const latest = attempts[attempts.length - 1];
  const avgMs = okSamples.length > 0 ? Number((okSamples.reduce((s, v) => s + v, 0) / okSamples.length).toFixed(1)) : null;
  const minMs = okSamples.length > 0 ? Number(Math.min(...okSamples).toFixed(1)) : null;
  const maxMs = okSamples.length > 0 ? Number(Math.max(...okSamples).toFixed(1)) : null;
  let jitterMs: number | null = null;
  if (okSamples.length >= 2) {
    let diffSum = 0;
    for (let i = 1; i < okSamples.length; i++) diffSum += Math.abs(okSamples[i] - okSamples[i - 1]);
    jitterMs = Number((diffSum / (okSamples.length - 1)).toFixed(1));
  }
  let status: CarrierMetrics['status'] = 'pending';
  if (sent > 0) {
    if (lossPct >= 50 || (latest && !latest.ok && lossPct >= 25)) status = 'down';
    else if (lossPct > 0 || (latest?.latencyMs ?? 0) > 180) status = 'warn';
    else status = 'ok';
  }
  return {
    key: target.key,
    label: target.label,
    target: target.mode === 'http' && target.url ? target.url : `${target.host}:${target.port}`,
    mode: target.mode,
    latencyMs: latest?.ok ? latest.latencyMs : null,
    lossPct,
    jitterMs,
    avgMs,
    minMs,
    maxMs,
    sent,
    lost,
    status,
    lastCheckedAt: latest?.ts || 0,
    error: latest && !latest.ok ? latest.error : undefined,
  };
}

let probeInFlight = false;
async function runCarrierProbes(): Promise<void> {
  if (probeInFlight) return;
  probeInFlight = true;
  try {
    const local = nodes.get(LOCAL_NODE_ID);
    if (!local) return;
    await Promise.all(
      (['ct', 'cu', 'cm'] as CarrierKey[]).map(async (key) => {
        const target = probeConfig.targets[key];
        const res =
          target.mode === 'http' && target.url
            ? await probeHttp(target.url, probeConfig.timeoutMs)
            : await probeTcp(target.host, target.port, probeConfig.timeoutMs);
        const win = probeWindows[key];
        win.push({ ts: Date.now(), ok: res.ok, latencyMs: res.latencyMs, error: res.error });
        if (win.length > probeConfig.windowSize) win.splice(0, win.length - probeConfig.windowSize);
        local.carriers[key] = summarizeCarrier(target, win);
      })
    );
    broadcast('probe', { nodeId: LOCAL_NODE_ID, carriers: local.carriers });
  } finally {
    probeInFlight = false;
  }
}

async function collectLocalSample(): Promise<void> {
  const local = nodes.get(LOCAL_NODE_ID);
  if (!local) return;
  const ts = Date.now();
  const cpuPct = readCpuPct();
  const mem = readMemoryStats();
  const disk = await readDiskStats();
  const netStats = readNetworkStats();
  const [load1, load5, load15] = os.loadavg();
  const sample: NodeSample = {
    ts,
    cpuPct,
    memPct: mem.memPct,
    memUsedBytes: mem.memUsed,
    memTotalBytes: mem.memTotal,
    swapPct: mem.swapPct,
    swapUsedBytes: mem.swapUsed,
    swapTotalBytes: mem.swapTotal,
    diskPct: disk.pct,
    diskUsedBytes: disk.used,
    diskTotalBytes: disk.total,
    netRxBps: netStats.rxBps,
    netTxBps: netStats.txBps,
    netRxTotal: netStats.rxTotal,
    netTxTotal: netStats.txTotal,
    load1: Number(load1.toFixed(2)),
    load5: Number(load5.toFixed(2)),
    load15: Number(load15.toFixed(2)),
    uptimeSec: Math.round(os.uptime()),
    ctMs: local.carriers.ct.latencyMs,
    ctLoss: local.carriers.ct.lossPct,
    cuMs: local.carriers.cu.latencyMs,
    cuLoss: local.carriers.cu.lossPct,
    cmMs: local.carriers.cm.latencyMs,
    cmLoss: local.carriers.cm.lossPct,
  };
  local.memTotalBytes = mem.memTotal;
  local.diskTotalBytes = disk.total;
  local.lastSeenAt = ts;
  local.online = true;
  local.latest = sample;
  appendSample(LOCAL_NODE_ID, sample);
  for (const node of nodes.values()) {
    if (node.role === 'remote') node.online = ts - node.lastSeenAt < NODE_OFFLINE_AFTER_MS;
  }
  broadcast('sample', { nodeId: LOCAL_NODE_ID, node: sanitizeNodeForClient(local), sample });
}

let probeTimer: NodeJS.Timeout | null = null;
function scheduleProbes(): void {
  if (probeTimer) clearInterval(probeTimer);
  probeTimer = setInterval(() => {
    void runCarrierProbes();
  }, probeConfig.intervalSec * 1000);
}

function buildAgentScript(nodeId: string, token: string, baseUrl: string): string {
  return `#!/usr/bin/env bash
# 星脉监控 Linux 节点上报脚本 (依赖: bash, curl, awk, df)
ENDPOINT="${baseUrl}/api/nodes/${nodeId}/metrics"
TOKEN="${token}"
INTERVAL=60

read_cpu() { awk '/^cpu / {print $2+$3+$4+$5+$6+$7+$8, $5+$6}' /proc/stat; }
read_net() { awk -F'[: ]+' 'NR>2 && $2!="lo" && $2!~/^docker/ && $2!~/^veth/ {rx+=$3; tx+=$11} END {print rx+0, tx+0}' /proc/net/dev; }
tcp_ping() {
  local host="$1" port="$2" start end
  start=$(date +%s%3N)
  if timeout 2 bash -c "exec 3<>/dev/tcp/\${host}/\${port}" 2>/dev/null; then
    exec 3>&- 2>/dev/null || true
    end=$(date +%s%3N)
    echo $((end - start))
  else
    echo "null"
  fi
}

echo "[星脉监控] 已启动节点上报 -> $ENDPOINT"
read -r PREV_TOTAL PREV_IDLE <<< "$(read_cpu)"
read -r PREV_RX PREV_TX <<< "$(read_net)"
PREV_TS=$(date +%s)

while true; do
  sleep "$INTERVAL"
  NOW_TS=$(date +%s)
  DT=$((NOW_TS - PREV_TS)); [ "$DT" -lt 1 ] && DT=1
  read -r CUR_TOTAL CUR_IDLE <<< "$(read_cpu)"
  DIFF_TOTAL=$((CUR_TOTAL - PREV_TOTAL)); DIFF_IDLE=$((CUR_IDLE - PREV_IDLE))
  CPU_PCT=$([ "$DIFF_TOTAL" -gt 0 ] && awk -v t="$DIFF_TOTAL" -v i="$DIFF_IDLE" 'BEGIN {printf "%.1f", (1 - i/t)*100}' || echo "0.0")
  PREV_TOTAL=$CUR_TOTAL; PREV_IDLE=$CUR_IDLE
  read -r CUR_RX CUR_TX <<< "$(read_net)"
  RX_BPS=$(( (CUR_RX >= PREV_RX ? CUR_RX - PREV_RX : 0) / DT ))
  TX_BPS=$(( (CUR_TX >= PREV_TX ? CUR_TX - PREV_TX : 0) / DT ))
  PREV_RX=$CUR_RX; PREV_TX=$CUR_TX; PREV_TS=$NOW_TS
  read -r MEM_T MEM_U SWAP_T SWAP_U <<< "$(awk '/MemTotal:/{t=$2}/MemAvailable:/{a=$2}/SwapTotal:/{st=$2}/SwapFree:/{sf=$2} END{printf "%d %d %d %d", t*1024, (t-a)*1024, st*1024, (st-sf)*1024}' /proc/meminfo)"
  MEM_PCT=$(awk -v u="$MEM_U" -v t="$MEM_T" 'BEGIN {printf "%.1f", (t>0 ? u/t*100 : 0)}')
  SWAP_PCT=$(awk -v u="$SWAP_U" -v t="$SWAP_T" 'BEGIN {printf "%.1f", (t>0 ? u/t*100 : 0)}')
  read -r DISK_T DISK_U <<< "$(df -B1 / | awk 'NR==2{print $2, $3}')"
  DISK_PCT=$(awk -v u="$DISK_U" -v t="$DISK_T" 'BEGIN {printf "%.1f", (t>0 ? u/t*100 : 0)}')
  read -r LOAD1 LOAD5 LOAD15 _ < /proc/loadavg
  UPTIME_SEC=$(awk '{print int($1)}' /proc/uptime)
  HOSTNAME=$(hostname); ARCH=$(uname -m); OS_STR=$(uname -sr); CORES=$(nproc 2>/dev/null || echo 1)
  CT_MS=$(tcp_ping www.189.cn 443); CU_MS=$(tcp_ping www.10010.com 443); CM_MS=$(tcp_ping www.10086.cn 443)
  BODY="{\"hostname\":\"\${HOSTNAME}\",\"os\":\"\${OS_STR}\",\"arch\":\"\${ARCH}\",\"cpuCores\":\${CORES},\"cpuPct\":\${CPU_PCT},\"memPct\":\${MEM_PCT},\"memUsedBytes\":\${MEM_U},\"memTotalBytes\":\${MEM_T},\"swapPct\":\${SWAP_PCT},\"swapUsedBytes\":\${SWAP_U},\"swapTotalBytes\":\${SWAP_T},\"diskPct\":\${DISK_PCT},\"diskUsedBytes\":\${DISK_U},\"diskTotalBytes\":\${DISK_T},\"netRxBps\":\${RX_BPS},\"netTxBps\":\${TX_BPS},\"netRxTotal\":\${CUR_RX},\"netTxTotal\":\${CUR_TX},\"load1\":\${LOAD1},\"load5\":\${LOAD5},\"load15\":\${LOAD15},\"uptimeSec\":\${UPTIME_SEC},\"ctMs\":\${CT_MS},\"cuMs\":\${CU_MS},\"cmMs\":\${CM_MS}}"
  curl -fsS -m 5 -X POST "$ENDPOINT" -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN" -d "$BODY" >/dev/null || echo "[星脉监控] 上报失败，下周期重试"
done
`;
}

async function startServer(): Promise<void> {
  loadPersistedData();
  readCpuPct();
  readNetworkStats();
  await collectLocalSample();
  void runCarrierProbes();

  setInterval(() => {
    void collectLocalSample();
  }, SAMPLE_INTERVAL_MS);
  scheduleProbes();
  setInterval(() => persistAll(), 30_000);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, time: Date.now() });
  });

  // --- Read-Only MCP Endpoint (Streamable HTTP JSON-RPC 2.0) ---
  app.all('/api/mcp', (req: Request, res: Response) => {
    if (req.method === 'DELETE') {
      res.status(204).end();
      return;
    }
    if (req.method === 'GET') {
      res.status(405).json({
        name: 'pulsenode-monitor',
        transport: 'streamable-http',
        endpoint: '/api/mcp',
        message: '请使用 HTTP POST 发送 MCP JSON-RPC 2.0 请求',
      });
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    const mcpToken = (process.env.MCP_TOKEN || '').trim();
    const authHeader = req.get('authorization') || '';
    const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const hasValidMcpToken = Boolean(mcpToken && provided && safeTokenCompare(mcpToken, provided));
    const hasAdminSession = hasValidMcpToken ? false : Boolean(getRequestAdmin(req));

    if (mcpToken) {
      if (!hasValidMcpToken && !hasAdminSession) {
        res.status(401).json({ error: 'MCP 令牌验证失败' });
        return;
      }
    } else if (!PUBLIC_READ && !hasAdminSession) {
      res.status(401).json({ error: '请先配置 MCP_TOKEN 或使用管理员令牌访问' });
      return;
    }

    const result = handleMcpPayload(req.body, {
      listNodes: () => Array.from(nodes.values()).map(sanitizeNodeForClient),
      getHistory: (nodeId, range) => (nodes.has(nodeId) ? getHistoryForRange(nodeId, range) : []),
    });
    if (result.body === null) {
      res.status(result.status).end();
      return;
    }
    res.status(result.status).json(result.body);
  });

  // --- Admin Auth Routes ---
  app.get('/api/auth/status', (req: Request, res: Response) => {
    res.json(getAuthMeta(req));
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip)) {
      res.status(429).json({ error: '尝试次数过多，请稍后再试' });
      return;
    }
    if (envAdminConfig() || storedAdmin) {
      res.status(403).json({ error: '管理员密码已配置，无法重复初始化' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const user = typeof body.user === 'string' && body.user.trim() ? body.user.trim().slice(0, 40) : 'admin';
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: '管理员密码长度需在 6 到 128 个字符之间' });
      return;
    }
    storedAdmin = { user, passwordHash: hashPassword(password) };
    stateDirty = true;
    persistAll();
    clearLoginFailures(ip);
    const token = createSessionToken(user);
    res.status(201).json({
      token,
      status: {
        authenticated: true,
        needsSetup: false,
        publicRead: PUBLIC_READ,
        adminUser: user,
        user,
        source: 'stored',
      },
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (!checkRateLimit(ip)) {
      res.status(429).json({ error: '失败次数过多，请 15 分钟后再试' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const user = typeof body.user === 'string' ? body.user.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const envCfg = envAdminConfig();

    if (envCfg) {
      const okUser = safeTokenCompare(envCfg.user, user);
      const okPass = safeTokenCompare(envCfg.password, password);
      if (!okUser || !okPass) {
        recordLoginFailure(ip);
        res.status(401).json({ error: '用户名或密码错误' });
        return;
      }
      clearLoginFailures(ip);
      const token = createSessionToken(envCfg.user);
      res.json({
        token,
        status: {
          authenticated: true,
          needsSetup: false,
          publicRead: PUBLIC_READ,
          adminUser: envCfg.user,
          user: envCfg.user,
          source: 'env',
        },
      });
      return;
    }

    if (!storedAdmin) {
      res.status(400).json({ error: '尚未初始化管理员密码', needsSetup: true });
      return;
    }

    const okUser = safeTokenCompare(storedAdmin.user, user);
    const okPass = verifyPasswordHash(password, storedAdmin.passwordHash);
    if (!okUser || !okPass) {
      recordLoginFailure(ip);
      res.status(401).json({ error: '用户名或密码错误' });
      return;
    }
    clearLoginFailures(ip);
    const token = createSessionToken(storedAdmin.user);
    res.json({
      token,
      status: {
        authenticated: true,
        needsSetup: false,
        publicRead: PUBLIC_READ,
        adminUser: storedAdmin.user,
        user: storedAdmin.user,
        source: 'stored',
      },
    });
  });

  app.post('/api/auth/password', requireAdmin, (req: Request, res: Response) => {
    if (envAdminConfig()) {
      res.status(400).json({ error: '当前密码由环境变量 ADMIN_PASSWORD 管理，请修改环境变量后重启服务' });
      return;
    }
    if (!storedAdmin) {
      res.status(400).json({ error: '尚未初始化管理员密码' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!verifyPasswordHash(currentPassword, storedAdmin.passwordHash)) {
      res.status(401).json({ error: '当前密码不正确' });
      return;
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      res.status(400).json({ error: '新密码长度需在 6 到 128 个字符之间' });
      return;
    }
    storedAdmin = { ...storedAdmin, passwordHash: hashPassword(newPassword) };
    stateDirty = true;
    persistAll();
    res.json({ ok: true });
  });

  // --- Read Routes (open when PUBLIC_READ=true, protected otherwise) ---
  const requireReadAccess = (req: Request, res: Response, next: () => void) => {
    if (PUBLIC_READ) return next();
    requireAdmin(req, res, next);
  };

  app.get('/api/nodes', requireReadAccess, (_req: Request, res: Response) => {
    res.json({ nodes: Array.from(nodes.values()).map(sanitizeNodeForClient), probeConfig, serverTime: Date.now() });
  });

  app.get('/api/nodes/:id/history', requireReadAccess, (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!nodes.has(id)) {
      res.status(404).json({ error: '节点不存在' });
      return;
    }
    const rawRange = String(req.query.range || '10m');
    const range: TimeRange = rawRange === '1h' || rawRange === '6h' || rawRange === '24h' ? rawRange : '10m';
    res.json({ nodeId: id, range, samples: getHistoryForRange(id, range) });
  });

  // --- Admin-Protected Node Management Routes ---
  app.post('/api/nodes', requireAdmin, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 48) : '';
    const region = typeof body.region === 'string' ? body.region.trim().slice(0, 40) : '未指定地域';
    const provider = typeof body.provider === 'string' ? body.provider.trim().slice(0, 40) : '自定义主机';
    if (!name) {
      res.status(400).json({ error: '请填写节点名称' });
      return;
    }
    const id = `node_${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(24).toString('hex');
    const newNode: NodeInfo = {
      id, name, region, provider, role: 'remote', hostname: '等待上报', os: 'Linux', arch: '-', cpuModel: '待检测',
      cpuCores: 0, memTotalBytes: 0, diskTotalBytes: 0, online: false, lastSeenAt: 0, createdAt: Date.now(),
      latest: null, token,
      carriers: {
        ct: emptyCarrier(probeConfig.targets.ct),
        cu: emptyCarrier(probeConfig.targets.cu),
        cm: emptyCarrier(probeConfig.targets.cm),
      },
    };
    nodes.set(id, newNode);
    stateDirty = true;
    persistAll();
    const safe = sanitizeNodeForClient(newNode);
    broadcast('node_added', { node: safe });
    res.status(201).json({ node: safe, token });
  });

  app.delete('/api/nodes/:id', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (id === LOCAL_NODE_ID) {
      res.status(400).json({ error: '本地实时采集节点不支持删除' });
      return;
    }
    if (!nodes.has(id)) {
      res.status(404).json({ error: '节点不存在' });
      return;
    }
    nodes.delete(id);
    highResHistory.delete(id);
    archiveHistory.delete(id);
    stateDirty = true;
    historyDirty = true;
    persistAll();
    broadcast('node_deleted', { nodeId: id });
    res.json({ ok: true });
  });

  app.get('/api/nodes/:id/agent.sh', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id);
    const node = nodes.get(id);
    if (!node || node.role !== 'remote' || !node.token) {
      res.status(404).type('text/plain').send('Node not found');
      return;
    }
    const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const script = buildAgentScript(node.id, node.token, baseUrl.replace(/\/$/, ''));
    res.setHeader('Content-Disposition', `attachment; filename="pulsenode-${node.id}.sh"`);
    res.type('text/x-shellscript').send(script);
  });

  app.post('/api/nodes/:id/metrics', (req: Request, res: Response) => {
    const id = String(req.params.id);
    const node = nodes.get(id);
    if (!node || node.role !== 'remote' || !node.token) {
      res.status(404).json({ error: '节点不存在' });
      return;
    }
    const authHeader = req.get('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerToken = (req.get('x-node-token') || '').trim();
    const provided = bearer || headerToken;
    if (!provided || !safeTokenCompare(node.token, provided)) {
      res.status(401).json({ error: '令牌验证失败' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const num = (v: unknown, fallback = 0) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : fallback;
    };
    const optNum = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(1)) : null;
    };
    const ts = Date.now();
    if (typeof body.hostname === 'string' && body.hostname.trim()) node.hostname = body.hostname.trim().slice(0, 64);
    if (typeof body.os === 'string' && body.os.trim()) node.os = body.os.trim().slice(0, 64);
    if (typeof body.arch === 'string' && body.arch.trim()) node.arch = body.arch.trim().slice(0, 32);
    if (Number(body.cpuCores) > 0) node.cpuCores = Math.min(512, Math.round(Number(body.cpuCores)));
    const memTotal = num(body.memTotalBytes, node.memTotalBytes);
    const diskTotal = num(body.diskTotalBytes, node.diskTotalBytes);
    node.memTotalBytes = memTotal;
    node.diskTotalBytes = diskTotal;
    node.lastSeenAt = ts;
    node.online = true;
    const ctMs = optNum(body.ctMs);
    const cuMs = optNum(body.cuMs);
    const cmMs = optNum(body.cmMs);
    const sample: NodeSample = {
      ts,
      cpuPct: Math.min(100, Number(num(body.cpuPct).toFixed(1))),
      memPct: Math.min(100, Number(num(body.memPct).toFixed(1))),
      memUsedBytes: num(body.memUsedBytes), memTotalBytes: memTotal,
      swapPct: Math.min(100, Number(num(body.swapPct).toFixed(1))),
      swapUsedBytes: num(body.swapUsedBytes), swapTotalBytes: num(body.swapTotalBytes),
      diskPct: Math.min(100, Number(num(body.diskPct).toFixed(1))),
      diskUsedBytes: num(body.diskUsedBytes), diskTotalBytes: diskTotal,
      netRxBps: Math.round(num(body.netRxBps)), netTxBps: Math.round(num(body.netTxBps)),
      netRxTotal: Math.round(num(body.netRxTotal)), netTxTotal: Math.round(num(body.netTxTotal)),
      load1: Number(num(body.load1).toFixed(2)), load5: Number(num(body.load5).toFixed(2)), load15: Number(num(body.load15).toFixed(2)),
      uptimeSec: Math.round(num(body.uptimeSec)),
      ctMs, ctLoss: Math.min(100, Number(num(body.ctLoss, ctMs === null ? 100 : 0).toFixed(1))),
      cuMs, cuLoss: Math.min(100, Number(num(body.cuLoss, cuMs === null ? 100 : 0).toFixed(1))),
      cmMs, cmLoss: Math.min(100, Number(num(body.cmLoss, cmMs === null ? 100 : 0).toFixed(1))),
    };
    const updateRemoteCarrier = (key: CarrierKey, ms: number | null, loss: number) => {
      const target = probeConfig.targets[key];
      node.carriers[key] = {
        ...node.carriers[key],
        key, label: target.label, target: `${target.host}:${target.port}`, mode: target.mode,
        latencyMs: ms, lossPct: loss, avgMs: ms,
        minMs: node.carriers[key].minMs === null ? ms : ms !== null ? Math.min(node.carriers[key].minMs!, ms) : node.carriers[key].minMs,
        maxMs: node.carriers[key].maxMs === null ? ms : ms !== null ? Math.max(node.carriers[key].maxMs!, ms) : node.carriers[key].maxMs,
        sent: node.carriers[key].sent + 1,
        lost: node.carriers[key].lost + (ms === null ? 1 : 0),
        status: ms === null || loss >= 50 ? 'down' : loss > 0 || ms > 180 ? 'warn' : 'ok',
        lastCheckedAt: ts,
      };
    };
    updateRemoteCarrier('ct', ctMs, sample.ctLoss);
    updateRemoteCarrier('cu', cuMs, sample.cuLoss);
    updateRemoteCarrier('cm', cmMs, sample.cmLoss);
    node.latest = sample;
    stateDirty = true;
    appendSample(node.id, sample);
    broadcast('sample', { nodeId: node.id, node: sanitizeNodeForClient(node), sample });
    res.json({ ok: true });
  });

  app.put('/api/probes/config', requireAdmin, (req: Request, res: Response) => {
    try {
      const body = req.body as Partial<ProbeConfig>;
      const intervalSec = Number(body.intervalSec ?? probeConfig.intervalSec);
      const timeoutMs = Number(body.timeoutMs ?? probeConfig.timeoutMs);
      const windowSize = Number(body.windowSize ?? probeConfig.windowSize);
      const newTargets: Record<CarrierKey, CarrierTarget> = {
        ct: validateTarget(body.targets?.ct, probeConfig.targets.ct),
        cu: validateTarget(body.targets?.cu, probeConfig.targets.cu),
        cm: validateTarget(body.targets?.cm, probeConfig.targets.cm),
      };
      const changedTargets = (['ct', 'cu', 'cm'] as CarrierKey[]).filter((k) => {
        const prev = probeConfig.targets[k];
        const next = newTargets[k];
        return prev.host !== next.host || prev.port !== next.port || prev.mode !== next.mode || prev.url !== next.url;
      });
      probeConfig = {
        intervalSec: Number.isFinite(intervalSec) ? Math.min(60, Math.max(3, Math.round(intervalSec))) : probeConfig.intervalSec,
        timeoutMs: Number.isFinite(timeoutMs) ? Math.min(8000, Math.max(800, Math.round(timeoutMs))) : probeConfig.timeoutMs,
        windowSize: Number.isFinite(windowSize) ? Math.min(120, Math.max(5, Math.round(windowSize))) : probeConfig.windowSize,
        targets: newTargets,
      };
      const local = nodes.get(LOCAL_NODE_ID);
      for (const k of changedTargets) {
        probeWindows[k] = [];
        if (local) local.carriers[k] = emptyCarrier(newTargets[k]);
      }
      stateDirty = true;
      persistAll();
      scheduleProbes();
      void runCarrierProbes();
      broadcast('config_updated', { probeConfig });
      res.json({ probeConfig });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '配置无效' });
    }
  });

  app.post('/api/probes/test', requireAdmin, async (_req: Request, res: Response) => {
    await runCarrierProbes();
    const local = nodes.get(LOCAL_NODE_ID);
    res.json({ carriers: local?.carriers || null });
  });

  app.get('/api/stream', requireReadAccess, (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    sseClients.add(res);
    const histories: Record<string, NodeSample[]> = {};
    for (const id of nodes.keys()) histories[id] = getHistoryForRange(id, '10m');
    res.write(`event: init\ndata: ${JSON.stringify({ nodes: Array.from(nodes.values()).map(sanitizeNodeForClient), probeConfig, histories, serverTime: Date.now() })}\n\n`);
    const keepAlive = setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 15_000);
    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    // Vite 8 still injects /@vite/client in middlewareMode even with hmr/ws disabled,
    // which triggers a failing WebSocket handshake behind reverse proxies.
    // Serve a minimal compatible shim keeping style injection and HMR stubs intact.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const parts = url.split('?');
  return parts[0] + '?' + queryToInject + (parts[1] ? '&' + parts[1] : '');
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[星脉监控] 服务已启动: http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[星脉监控] 启动失败:', err);
  process.exit(1);
});
