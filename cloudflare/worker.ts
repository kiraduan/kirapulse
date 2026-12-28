import type {
  CarrierKey,
  CarrierMetrics,
  CarrierTarget,
  NodeInfo,
  NodeSample,
  ProbeConfig,
  ProbeMode,
  TimeRange,
} from '../src/types/monitor.ts';
import { handleMcpPayload } from '../shared/mcp.ts';

// Minimal ambient typings so this file type-checks cleanly without installing @cloudflare/workers-types.
interface SqlCursor<T = Record<string, unknown>> {
  toArray(): T[];
  one(): T;
}
interface SqlStorage {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlCursor<T>;
}
interface DOStorage {
  sql: SqlStorage;
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}
interface DOState {
  storage: DOStorage;
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
}
interface DOStub {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}
interface DONamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DOStub;
}
interface Fetcher {
  fetch(request: Request): Promise<Response>;
}
interface Env {
  ASSETS: Fetcher;
  MONITOR: DONamespace;
  ADMIN_USER?: string;
  ADMIN_PASSWORD?: string;
  PUBLIC_READ?: string;
  SESSION_SECRET?: string;
  MCP_TOKEN?: string;
  APP_URL?: string;
}

const HIGHRES_RETENTION_MS = 15 * 60_000;
const ARCHIVE_RETENTION_MS = 25 * 60 * 60_000;
const ARCHIVE_BUCKET_MS = 60_000;
const NODE_OFFLINE_AFTER_MS = 35_000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100_000;

interface StoredNode extends Omit<NodeInfo, 'online' | 'latest' | 'carriers'> {
  token: string;
  carriers: Record<CarrierKey, CarrierMetrics>;
  latest: NodeSample | null;
}

interface StoredAdmin {
  user: string;
  passwordHash: string;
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
      mode: 'http',
      url: 'https://www.189.cn',
    },
    cu: {
      key: 'cu',
      label: '中国联通',
      shortLabel: '联通',
      region: '北京/全国骨干',
      host: 'www.10010.com',
      port: 443,
      mode: 'http',
      url: 'https://www.10010.com',
    },
    cm: {
      key: 'cm',
      label: '中国移动',
      shortLabel: '移动',
      region: '广州/全国骨干',
      host: 'www.10086.cn',
      port: 443,
      mode: 'http',
      url: 'https://www.10086.cn',
    },
  },
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `pbkdf2:${PBKDF2_ITERATIONS}:${toHex(salt)}:${toHex(new Uint8Array(derived))}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 500_000) return false;
  const salt = fromHex(parts[2]);
  const expectedHex = parts[3];
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return safeEqual(toHex(new Uint8Array(derived)), expectedHex);
}

async function signHmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return base64UrlEncode(new Uint8Array(sig));
}

async function createSessionToken(secret: string, user: string): Promise<string> {
  const now = Date.now();
  const payload = base64UrlEncode(JSON.stringify({ user, iat: now, exp: now + SESSION_TTL_MS }));
  const sig = await signHmac(secret, payload);
  return `${payload}.${sig}`;
}

async function verifySessionToken(secret: string, token: string): Promise<{ user: string } | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = await signHmac(secret, payload);
  if (!safeEqual(expected, sig)) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as {
      user?: string;
      exp?: number;
    };
    if (!parsed.user || !parsed.exp || Date.now() > parsed.exp) return null;
    return { user: parsed.user };
  } catch {
    return null;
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
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  if (
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('::ffff:127.') ||
    host.startsWith('::ffff:10.') ||
    host.startsWith('::ffff:169.254.') ||
    host.startsWith('::ffff:192.168.')
  ) {
    return true;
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

function buildAgentScript(nodeId: string, token: string, baseUrl: string): string {
  return `#!/usr/bin/env bash
# 星脉监控 Linux 节点上报脚本 (依赖: bash, curl, awk, df)
ENDPOINT="${baseUrl}/api/nodes/${nodeId}/metrics"
TOKEN="${token}"
INTERVAL=3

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
  BODY="{\\"hostname\\":\\"\${HOSTNAME}\\",\\"os\\":\\"\${OS_STR}\\",\\"arch\\":\\"\${ARCH}\\",\\"cpuCores\\":\${CORES},\\"cpuPct\\":\${CPU_PCT},\\"memPct\\":\${MEM_PCT},\\"memUsedBytes\\":\${MEM_U},\\"memTotalBytes\\":\${MEM_T},\\"swapPct\\":\${SWAP_PCT},\\"swapUsedBytes\\":\${SWAP_U},\\"swapTotalBytes\\":\${SWAP_T},\\"diskPct\\":\${DISK_PCT},\\"diskUsedBytes\\":\${DISK_U},\\"diskTotalBytes\\":\${DISK_T},\\"netRxBps\\":\${RX_BPS},\\"netTxBps\\":\${TX_BPS},\\"netRxTotal\\":\${CUR_RX},\\"netTxTotal\\":\${CUR_TX},\\"load1\\":\${LOAD1},\\"load5\\":\${LOAD5},\\"load15\\":\${LOAD15},\\"uptimeSec\\":\${UPTIME_SEC},\\"ctMs\\":\${CT_MS},\\"cuMs\\":\${CU_MS},\\"cmMs\\":\${CM_MS}}"
  curl -fsS -m 5 -X POST "$ENDPOINT" -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN" -d "$BODY" >/dev/null || echo "[星脉监控] 上报失败，下周期重试"
done
`;
}

function sanitizeNode(node: StoredNode, now: number): NodeInfo {
  const { token: _token, ...safe } = node;
  return {
    ...safe,
    online: node.lastSeenAt > 0 && now - node.lastSeenAt < NODE_OFFLINE_AFTER_MS,
  };
}

export class MonitorHub {
  private ctx: DOState;
  private env: Env;
  private loginFailures = new Map<string, { count: number; resetAt: number }>();
  private mcpHistoryCache = new Map<string, { expiresAt: number; samples: NodeSample[] }>();

  constructor(ctx: DOState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    void this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS nodes (
          id TEXT PRIMARY KEY,
          data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS samples (
          node_id TEXT NOT NULL,
          tier TEXT NOT NULL,
          ts INTEGER NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (node_id, tier, ts)
        );
        CREATE INDEX IF NOT EXISTS idx_samples_lookup ON samples (node_id, tier, ts DESC);
      `);
    });
  }

  private get publicRead(): boolean {
    return (this.env.PUBLIC_READ ?? 'true').toLowerCase() !== 'false';
  }

  private envAdmin(): { user: string; password: string } | null {
    const password = (this.env.ADMIN_PASSWORD || '').trim();
    if (!password) return null;
    const user = (this.env.ADMIN_USER || 'admin').trim() || 'admin';
    return { user, password };
  }

  private async getSessionSecret(): Promise<string> {
    if (this.env.SESSION_SECRET && this.env.SESSION_SECRET.trim()) {
      return this.env.SESSION_SECRET.trim();
    }
    const existing = await this.ctx.storage.get<string>('session_secret');
    if (existing) return existing;
    const generated = randomHex(32);
    await this.ctx.storage.put('session_secret', generated);
    return generated;
  }

  private async getProbeConfig(): Promise<ProbeConfig> {
    const saved = await this.ctx.storage.get<ProbeConfig>('probe_config');
    return saved || structuredClone(DEFAULT_PROBE_CONFIG);
  }

  private async getStoredAdmin(): Promise<StoredAdmin | null> {
    const saved = await this.ctx.storage.get<StoredAdmin>('admin_auth');
    return saved || null;
  }

  private listNodes(): StoredNode[] {
    const rows = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM nodes').toArray();
    return rows.map((r) => JSON.parse(r.data) as StoredNode);
  }

  private getNode(id: string): StoredNode | null {
    const rows = this.ctx.storage.sql
      .exec<{ data: string }>('SELECT data FROM nodes WHERE id = ?', id)
      .toArray();
    if (rows.length === 0) return null;
    return JSON.parse(rows[0].data) as StoredNode;
  }

  private saveNode(node: StoredNode): void {
    this.ctx.storage.sql.exec(
      'INSERT INTO nodes (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
      node.id,
      JSON.stringify(node)
    );
  }

  private appendSample(nodeId: string, sample: NodeSample): void {
    const sql = this.ctx.storage.sql;
    sql.exec(
      'INSERT OR REPLACE INTO samples (node_id, tier, ts, data) VALUES (?, ?, ?, ?)',
      nodeId,
      'hr',
      sample.ts,
      JSON.stringify(sample)
    );
    // Must use indexed time-cutoff DELETE instead of `NOT IN (SELECT ... LIMIT n)`,
    // which scans hundreds of rows per write and exhausts the free-tier daily rows_read quota.
    sql.exec(
      'DELETE FROM samples WHERE node_id = ? AND tier = ? AND ts < ?',
      nodeId,
      'hr',
      sample.ts - HIGHRES_RETENTION_MS
    );

    const lastAr = sql
      .exec<{ ts: number; data: string }>(
        "SELECT ts, data FROM samples WHERE node_id = ? AND tier = 'ar' ORDER BY ts DESC LIMIT 1",
        nodeId
      )
      .toArray();
    if (lastAr.length === 0 || sample.ts - lastAr[0].ts >= ARCHIVE_BUCKET_MS) {
      sql.exec(
        'INSERT OR REPLACE INTO samples (node_id, tier, ts, data) VALUES (?, ?, ?, ?)',
        nodeId,
        'ar',
        sample.ts,
        JSON.stringify(sample)
      );
      sql.exec(
        'DELETE FROM samples WHERE node_id = ? AND tier = ? AND ts < ?',
        nodeId,
        'ar',
        sample.ts - ARCHIVE_RETENTION_MS
      );
    } else {
      const prev = JSON.parse(lastAr[0].data) as NodeSample;
      const merged: NodeSample = {
        ...sample,
        ts: prev.ts,
        cpuPct: Number((prev.cpuPct * 0.7 + sample.cpuPct * 0.3).toFixed(1)),
        memPct: Number((prev.memPct * 0.7 + sample.memPct * 0.3).toFixed(1)),
        netRxBps: Math.round(prev.netRxBps * 0.5 + sample.netRxBps * 0.5),
        netTxBps: Math.round(prev.netTxBps * 0.5 + sample.netTxBps * 0.5),
      };
      sql.exec(
        "UPDATE samples SET data = ? WHERE node_id = ? AND tier = 'ar' AND ts = ?",
        JSON.stringify(merged),
        nodeId,
        prev.ts
      );
    }
  }

  private getHistory(nodeId: string, range: TimeRange): NodeSample[] {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    if (range === '10m') {
      const cutoff = now - 10 * 60_000;
      return sql
        .exec<{ data: string }>(
          "SELECT data FROM samples WHERE node_id = ? AND tier = 'hr' AND ts >= ? ORDER BY ts ASC",
          nodeId,
          cutoff
        )
        .toArray()
        .map((r) => JSON.parse(r.data) as NodeSample);
    }
    const windowMs =
      range === '1h' ? 60 * 60_000 : range === '6h' ? 6 * 60 * 60_000 : 24 * 60 * 60_000;
    const cutoff = now - windowMs;
    const ar = sql
      .exec<{ data: string }>(
        "SELECT data FROM samples WHERE node_id = ? AND tier = 'ar' AND ts >= ? ORDER BY ts ASC",
        nodeId,
        cutoff
      )
      .toArray()
      .map((r) => JSON.parse(r.data) as NodeSample);
    if (ar.length >= 12) return ar;
    const hr = sql
      .exec<{ data: string }>(
        "SELECT data FROM samples WHERE node_id = ? AND tier = 'hr' AND ts >= ? ORDER BY ts ASC",
        nodeId,
        cutoff
      )
      .toArray()
      .map((r) => JSON.parse(r.data) as NodeSample);
    const deduped = new Map<number, NodeSample>();
    for (const s of [...ar, ...hr]) deduped.set(Math.floor(s.ts / 2000) * 2000, s);
    return Array.from(deduped.values())
      .sort((a, b) => a.ts - b.ts)
      .slice(-180);
  }

  private getHistoryForMcp(nodeId: string, range: TimeRange): NodeSample[] {
    const key = `${nodeId}:${range}`;
    const now = Date.now();
    const cached = this.mcpHistoryCache.get(key);
    if (cached && now < cached.expiresAt) {
      return cached.samples;
    }

    const sql = this.ctx.storage.sql;
    const isShort = range === '10m';
    const tier = isShort ? 'hr' : 'ar';
    const windowMs = isShort
      ? 10 * 60_000
      : range === '1h'
      ? 60 * 60_000
      : range === '6h'
      ? 6 * 60 * 60_000
      : 24 * 60 * 60_000;
    const rowLimit = isShort ? 200 : range === '1h' ? 60 : range === '6h' ? 360 : 720;
    const ttlMs = isShort ? 15_000 : range === '1h' ? 60_000 : 120_000;

    // Indexed DESC + LIMIT bounds rows_read per MCP call even on busy polling.
    const rows = sql
      .exec<{ data: string }>(
        'SELECT data FROM samples WHERE node_id = ? AND tier = ? AND ts >= ? ORDER BY ts DESC LIMIT ?',
        nodeId,
        tier,
        now - windowMs,
        rowLimit
      )
      .toArray();
    const samples = rows.reverse().map((r) => JSON.parse(r.data) as NodeSample);

    if (this.mcpHistoryCache.size >= 64) {
      const oldestKey = this.mcpHistoryCache.keys().next().value;
      if (oldestKey !== undefined) this.mcpHistoryCache.delete(oldestKey);
    }
    this.mcpHistoryCache.set(key, { expiresAt: now + ttlMs, samples });
    return samples;
  }

  private checkRateLimit(ip: string): boolean {
    const now = Date.now();
    const entry = this.loginFailures.get(ip);
    if (!entry || now > entry.resetAt) return true;
    return entry.count < 10;
  }

  private recordFailure(ip: string): void {
    const now = Date.now();
    const entry = this.loginFailures.get(ip);
    if (!entry || now > entry.resetAt) {
      this.loginFailures.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    } else {
      entry.count += 1;
    }
  }

  private async getAuthSession(req: Request): Promise<{ user: string } | null> {
    const auth = req.headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ')) return null;
    const secret = await this.getSessionSecret();
    return verifySessionToken(secret, auth.slice(7).trim());
  }

  private async getAuthMeta(req: Request) {
    const envCfg = this.envAdmin();
    const stored = await this.getStoredAdmin();
    const session = await this.getAuthSession(req);
    const source: 'env' | 'stored' | 'none' = envCfg ? 'env' : stored ? 'stored' : 'none';
    const adminUser = envCfg
      ? envCfg.user
      : stored
      ? stored.user
      : (this.env.ADMIN_USER || 'admin').trim() || 'admin';
    return {
      authenticated: Boolean(session),
      needsSetup: source === 'none',
      publicRead: this.publicRead,
      adminUser,
      user: session?.user ?? null,
      source,
    };
  }

  private async requireAdmin(req: Request): Promise<Response | null> {
    const session = await this.getAuthSession(req);
    if (session) return null;
    const needsSetup = !this.envAdmin() && !(await this.getStoredAdmin());
    return json(
      { error: needsSetup ? '请先设置管理员密码' : '请先登录管理员账号', needsSetup },
      401
    );
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';

    if (pathname === '/api/health' && method === 'GET') {
      return json({ ok: true, runtime: 'cloudflare-workers', time: Date.now() });
    }

    if (pathname === '/api/stream' && method === 'GET') {
      return json({ error: 'polling_only' }, 501);
    }

    // --- Read-Only MCP Endpoint (Streamable HTTP JSON-RPC 2.0) ---
    if (pathname === '/api/mcp') {
      if (method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (method === 'GET') {
        return json(
          {
            name: 'pulsenode-monitor',
            transport: 'streamable-http',
            endpoint: '/api/mcp',
            message: '请使用 HTTP POST 发送 MCP JSON-RPC 2.0 请求',
          },
          405
        );
      }
      if (method === 'POST') {
        const mcpToken = (this.env.MCP_TOKEN || '').trim();
        const authHeader = req.headers.get('authorization') || '';
        const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const hasValidMcpToken = Boolean(mcpToken && provided && safeEqual(mcpToken, provided));
        const hasAdminSession = hasValidMcpToken ? false : Boolean(await this.getAuthSession(req));

        if (mcpToken) {
          if (!hasValidMcpToken && !hasAdminSession) {
            return json({ error: 'MCP 令牌验证失败' }, 401);
          }
        } else if (!this.publicRead && !hasAdminSession) {
          return json({ error: '请先配置 MCP_TOKEN 或使用管理员令牌访问' }, 401);
        }

        let payload: unknown;
        try {
          payload = await req.json();
        } catch {
          return json(
            { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
            400
          );
        }
        const now = Date.now();
        const result = handleMcpPayload(payload, {
          listNodes: () => this.listNodes().map((n) => sanitizeNode(n, now)),
          getHistory: (nodeId, range) => this.getHistoryForMcp(nodeId, range),
        });
        if (result.body === null) {
          return new Response(null, { status: result.status });
        }
        return json(result.body, result.status);
      }
      return json({ error: 'Method not allowed' }, 405);
    }

    // --- Auth Routes ---
    if (pathname === '/api/auth/status' && method === 'GET') {
      return json(await this.getAuthMeta(req));
    }

    if (pathname === '/api/auth/setup' && method === 'POST') {
      if (!this.checkRateLimit(ip)) return json({ error: '尝试次数过多，请稍后再试' }, 429);
      if (this.envAdmin() || (await this.getStoredAdmin())) {
        return json({ error: '管理员密码已配置，无法重复初始化' }, 403);
      }
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const user =
        typeof body.user === 'string' && body.user.trim() ? body.user.trim().slice(0, 40) : 'admin';
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 6 || password.length > 128) {
        return json({ error: '管理员密码长度需在 6 到 128 个字符之间' }, 400);
      }
      await this.ctx.storage.put('admin_auth', {
        user,
        passwordHash: await hashPassword(password),
      } satisfies StoredAdmin);
      this.loginFailures.delete(ip);
      const token = await createSessionToken(await this.getSessionSecret(), user);
      return json(
        {
          token,
          status: {
            authenticated: true,
            needsSetup: false,
            publicRead: this.publicRead,
            adminUser: user,
            user,
            source: 'stored',
          },
        },
        201
      );
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!this.checkRateLimit(ip)) return json({ error: '失败次数过多，请 15 分钟后再试' }, 429);
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const user = typeof body.user === 'string' ? body.user.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const envCfg = this.envAdmin();

      if (envCfg) {
        if (!safeEqual(envCfg.user, user) || !safeEqual(envCfg.password, password)) {
          this.recordFailure(ip);
          return json({ error: '用户名或密码错误' }, 401);
        }
        this.loginFailures.delete(ip);
        const token = await createSessionToken(await this.getSessionSecret(), envCfg.user);
        return json({
          token,
          status: {
            authenticated: true,
            needsSetup: false,
            publicRead: this.publicRead,
            adminUser: envCfg.user,
            user: envCfg.user,
            source: 'env',
          },
        });
      }

      const stored = await this.getStoredAdmin();
      if (!stored) {
        return json({ error: '尚未初始化管理员密码', needsSetup: true }, 400);
      }
      const okUser = safeEqual(stored.user, user);
      const okPass = await verifyPassword(password, stored.passwordHash);
      if (!okUser || !okPass) {
        this.recordFailure(ip);
        return json({ error: '用户名或密码错误' }, 401);
      }
      this.loginFailures.delete(ip);
      const token = await createSessionToken(await this.getSessionSecret(), stored.user);
      return json({
        token,
        status: {
          authenticated: true,
          needsSetup: false,
          publicRead: this.publicRead,
          adminUser: stored.user,
          user: stored.user,
          source: 'stored',
        },
      });
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      const denied = await this.requireAdmin(req);
      if (denied) return denied;
      if (this.envAdmin()) {
        return json({ error: '当前密码由环境变量 ADMIN_PASSWORD 管理，请修改后重新部署' }, 400);
      }
      const stored = await this.getStoredAdmin();
      if (!stored) return json({ error: '尚未初始化管理员密码' }, 400);
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (!(await verifyPassword(currentPassword, stored.passwordHash))) {
        return json({ error: '当前密码不正确' }, 401);
      }
      if (newPassword.length < 6 || newPassword.length > 128) {
        return json({ error: '新密码长度需在 6 到 128 个字符之间' }, 400);
      }
      await this.ctx.storage.put('admin_auth', {
        user: stored.user,
        passwordHash: await hashPassword(newPassword),
      } satisfies StoredAdmin);
      return json({ ok: true });
    }

    // --- Read Routes ---
    if (pathname === '/api/nodes' && method === 'GET') {
      if (!this.publicRead) {
        const denied = await this.requireAdmin(req);
        if (denied) return denied;
      }
      const now = Date.now();
      const storedNodes = this.listNodes();
      const probeConfig = await this.getProbeConfig();
      const histories: Record<string, NodeSample[]> = {};
      for (const n of storedNodes) {
        histories[n.id] = this.getHistory(n.id, '10m');
      }
      return json({
        nodes: storedNodes.map((n) => sanitizeNode(n, now)),
        probeConfig,
        histories,
        serverTime: now,
      });
    }

    const historyMatch = /^\/api\/nodes\/([^/]+)\/history$/.exec(pathname);
    if (historyMatch && method === 'GET') {
      if (!this.publicRead) {
        const denied = await this.requireAdmin(req);
        if (denied) return denied;
      }
      const id = decodeURIComponent(historyMatch[1]);
      if (!this.getNode(id)) return json({ error: '节点不存在' }, 404);
      const rawRange = url.searchParams.get('range') || '10m';
      const range: TimeRange =
        rawRange === '1h' || rawRange === '6h' || rawRange === '24h' ? rawRange : '10m';
      return json({ nodeId: id, range, samples: this.getHistory(id, range) });
    }

    // --- Node Management Routes ---
    if (pathname === '/api/nodes' && method === 'POST') {
      const denied = await this.requireAdmin(req);
      if (denied) return denied;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 48) : '';
      const region = typeof body.region === 'string' ? body.region.trim().slice(0, 40) : '未指定地域';
      const provider = typeof body.provider === 'string' ? body.provider.trim().slice(0, 40) : '自定义主机';
      if (!name) return json({ error: '请填写节点名称' }, 400);

      const probeConfig = await this.getProbeConfig();
      const id = `node_${randomHex(6)}`;
      const token = randomHex(24);
      const now = Date.now();
      const newNode: StoredNode = {
        id,
        name,
        region,
        provider,
        role: 'remote',
        hostname: '等待上报',
        os: 'Linux',
        arch: '-',
        cpuModel: '待检测',
        cpuCores: 0,
        memTotalBytes: 0,
        diskTotalBytes: 0,
        lastSeenAt: 0,
        createdAt: now,
        latest: null,
        token,
        carriers: {
          ct: emptyCarrier(probeConfig.targets.ct),
          cu: emptyCarrier(probeConfig.targets.cu),
          cm: emptyCarrier(probeConfig.targets.cm),
        },
      };
      this.saveNode(newNode);
      return json({ node: sanitizeNode(newNode, now), token }, 201);
    }

    const deleteMatch = /^\/api\/nodes\/([^/]+)$/.exec(pathname);
    if (deleteMatch && method === 'DELETE') {
      const denied = await this.requireAdmin(req);
      if (denied) return denied;
      const id = decodeURIComponent(deleteMatch[1]);
      if (!this.getNode(id)) return json({ error: '节点不存在' }, 404);
      this.ctx.storage.sql.exec('DELETE FROM nodes WHERE id = ?', id);
      this.ctx.storage.sql.exec('DELETE FROM samples WHERE node_id = ?', id);
      return json({ ok: true });
    }

    const scriptMatch = /^\/api\/nodes\/([^/]+)\/agent\.sh$/.exec(pathname);
    if (scriptMatch && method === 'GET') {
      const denied = await this.requireAdmin(req);
      if (denied) return denied;
      const id = decodeURIComponent(scriptMatch[1]);
      const node = this.getNode(id);
      if (!node || !node.token) return new Response('Node not found', { status: 404 });
      const baseUrl = (this.env.APP_URL || url.origin).replace(/\/$/, '');
      const script = buildAgentScript(node.id, node.token, baseUrl);
      return new Response(script, {
        status: 200,
        headers: {
          'Content-Type': 'text/x-shellscript; charset=utf-8',
          'Content-Disposition': `attachment; filename="pulsenode-${node.id}.sh"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    // --- Remote VPS Metrics Ingestion ---
    const metricsMatch = /^\/api\/nodes\/([^/]+)\/metrics$/.exec(pathname);
    if (metricsMatch && method === 'POST') {
      const id = decodeURIComponent(metricsMatch[1]);
      const node = this.getNode(id);
      if (!node || !node.token) return json({ error: '节点不存在' }, 404);
      const authHeader = req.headers.get('authorization') || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const headerToken = (req.headers.get('x-node-token') || '').trim();
      const provided = bearer || headerToken;
      if (!provided || !safeEqual(node.token, provided)) {
        return json({ error: '令牌验证失败' }, 401);
      }
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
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
      if (typeof body.hostname === 'string' && body.hostname.trim()) {
        node.hostname = body.hostname.trim().slice(0, 64);
      }
      if (typeof body.os === 'string' && body.os.trim()) node.os = body.os.trim().slice(0, 64);
      if (typeof body.arch === 'string' && body.arch.trim()) node.arch = body.arch.trim().slice(0, 32);
      if (Number(body.cpuCores) > 0) node.cpuCores = Math.min(512, Math.round(Number(body.cpuCores)));
      const memTotal = num(body.memTotalBytes, node.memTotalBytes);
      const diskTotal = num(body.diskTotalBytes, node.diskTotalBytes);
      node.memTotalBytes = memTotal;
      node.diskTotalBytes = diskTotal;
      node.lastSeenAt = ts;

      const ctMs = optNum(body.ctMs);
      const cuMs = optNum(body.cuMs);
      const cmMs = optNum(body.cmMs);
      const sample: NodeSample = {
        ts,
        cpuPct: Math.min(100, Number(num(body.cpuPct).toFixed(1))),
        memPct: Math.min(100, Number(num(body.memPct).toFixed(1))),
        memUsedBytes: num(body.memUsedBytes),
        memTotalBytes: memTotal,
        swapPct: Math.min(100, Number(num(body.swapPct).toFixed(1))),
        swapUsedBytes: num(body.swapUsedBytes),
        swapTotalBytes: num(body.swapTotalBytes),
        diskPct: Math.min(100, Number(num(body.diskPct).toFixed(1))),
        diskUsedBytes: num(body.diskUsedBytes),
        diskTotalBytes: diskTotal,
        netRxBps: Math.round(num(body.netRxBps)),
        netTxBps: Math.round(num(body.netTxBps)),
        netRxTotal: Math.round(num(body.netRxTotal)),
        netTxTotal: Math.round(num(body.netTxTotal)),
        load1: Number(num(body.load1).toFixed(2)),
        load5: Number(num(body.load5).toFixed(2)),
        load15: Number(num(body.load15).toFixed(2)),
        uptimeSec: Math.round(num(body.uptimeSec)),
        ctMs,
        ctLoss: Math.min(100, Number(num(body.ctLoss, ctMs === null ? 100 : 0).toFixed(1))),
        cuMs,
        cuLoss: Math.min(100, Number(num(body.cuLoss, cuMs === null ? 100 : 0).toFixed(1))),
        cmMs,
        cmLoss: Math.min(100, Number(num(body.cmLoss, cmMs === null ? 100 : 0).toFixed(1))),
      };

      const probeConfig = await this.getProbeConfig();
      const updateCarrier = (key: CarrierKey, ms: number | null, loss: number) => {
        const target = probeConfig.targets[key];
        const prev = node.carriers[key] || emptyCarrier(target);
        node.carriers[key] = {
          ...prev,
          key,
          label: target.label,
          target: target.mode === 'http' && target.url ? target.url : `${target.host}:${target.port}`,
          mode: target.mode,
          latencyMs: ms,
          lossPct: loss,
          avgMs: ms,
          minMs: prev.minMs === null ? ms : ms !== null ? Math.min(prev.minMs, ms) : prev.minMs,
          maxMs: prev.maxMs === null ? ms : ms !== null ? Math.max(prev.maxMs, ms) : prev.maxMs,
          sent: prev.sent + 1,
          lost: prev.lost + (ms === null ? 1 : 0),
          status: ms === null || loss >= 50 ? 'down' : loss > 0 || ms > 180 ? 'warn' : 'ok',
          lastCheckedAt: ts,
        };
      };
      updateCarrier('ct', ctMs, sample.ctLoss);
      updateCarrier('cu', cuMs, sample.cuLoss);
      updateCarrier('cm', cmMs, sample.cmLoss);

      node.latest = sample;
      this.saveNode(node);
      this.appendSample(node.id, sample);
      return json({ ok: true });
    }

    // --- Probe Config ---
    if (pathname === '/api/probes/config' && method === 'PUT') {
      const denied = await this.requireAdmin(req);
      if (denied) return denied;
      try {
        const current = await this.getProbeConfig();
        const body = (await req.json().catch(() => ({}))) as Partial<ProbeConfig>;
        const intervalSec = Number(body.intervalSec ?? current.intervalSec);
        const timeoutMs = Number(body.timeoutMs ?? current.timeoutMs);
        const windowSize = Number(body.windowSize ?? current.windowSize);
        const updated: ProbeConfig = {
          intervalSec: Number.isFinite(intervalSec)
            ? Math.min(60, Math.max(3, Math.round(intervalSec)))
            : current.intervalSec,
          timeoutMs: Number.isFinite(timeoutMs)
            ? Math.min(8000, Math.max(800, Math.round(timeoutMs)))
            : current.timeoutMs,
          windowSize: Number.isFinite(windowSize)
            ? Math.min(120, Math.max(5, Math.round(windowSize)))
            : current.windowSize,
          targets: {
            ct: validateTarget(body.targets?.ct, current.targets.ct),
            cu: validateTarget(body.targets?.cu, current.targets.cu),
            cm: validateTarget(body.targets?.cm, current.targets.cm),
          },
        };
        await this.ctx.storage.put('probe_config', updated);
        return json({ probeConfig: updated });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : '配置无效' }, 400);
      }
    }

    if (pathname === '/api/probes/test' && method === 'POST') {
      const denied = await this.requireAdmin(req);
      if (denied) return denied;
      return json({
        ok: true,
        message: 'Cloudflare 边缘部署模式下，三网延迟由各 VPS 上报脚本直接探测回传。',
      });
    }

    return json({ error: 'Not found' }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const id = env.MONITOR.idFromName('global');
      const stub = env.MONITOR.get(id);
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
