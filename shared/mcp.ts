import type { CarrierKey, NodeInfo, NodeSample, TimeRange } from '../src/types/monitor.ts';

export interface McpDataSource {
  listNodes(): NodeInfo[];
  getHistory(nodeId: string, range: TimeRange): NodeSample[];
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpHandleResult {
  status: number;
  body: JsonRpcResponse | JsonRpcResponse[] | null;
}

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

export const MCP_TOOLS = [
  {
    name: 'list_nodes',
    description:
      '列出星脉监控中的所有服务器节点及其在线状态、地域、CPU/内存/硬盘使用率、实时流量与电信/联通/移动三网延迟摘要（只读，不包含敏感令牌）。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'online', 'offline'],
          description: '按在线状态筛选节点，默认 all',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_node_metrics',
    description: '获取指定服务器的最新实时资源指标与三网（电信/联通/移动）延迟、抖动、丢包详情。',
    inputSchema: {
      type: 'object',
      properties: {
        node_id: {
          type: 'string',
          description: '节点 ID（可先通过 list_nodes 获取）',
        },
      },
      required: ['node_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_node_history',
    description: '获取指定服务器在指定时间窗口内的历史统计摘要（均值/峰值）与下采样曲线点。',
    inputSchema: {
      type: 'object',
      properties: {
        node_id: {
          type: 'string',
          description: '节点 ID',
        },
        range: {
          type: 'string',
          enum: ['10m', '1h', '6h', '24h'],
          description: '历史时间范围，默认 1h',
        },
        max_points: {
          type: 'integer',
          minimum: 1,
          maximum: 120,
          description: '最多返回的采样点数，默认 30，最大 120',
        },
      },
      required: ['node_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_alerts_summary',
    description: '诊断当前是否存在离线节点、高 CPU/内存/硬盘占用，或电信/联通/移动三网高延迟、丢包异常。',
    inputSchema: {
      type: 'object',
      properties: {
        cpu_threshold: {
          type: 'number',
          description: 'CPU 告警阈值百分比，默认 85',
        },
        mem_threshold: {
          type: 'number',
          description: '内存告警阈值百分比，默认 90',
        },
        disk_threshold: {
          type: 'number',
          description: '硬盘告警阈值百分比，默认 90',
        },
        loss_threshold: {
          type: 'number',
          description: '丢包率告警阈值百分比，默认 5',
        },
        latency_threshold_ms: {
          type: 'number',
          description: '延迟告警阈值（毫秒），默认 200',
        },
      },
      additionalProperties: false,
    },
  },
] as const;

function stripNodeToken(node: NodeInfo): Omit<NodeInfo, 'token'> {
  const { token: _token, ...safe } = node;
  return safe;
}

function summarizeNodeBrief(node: NodeInfo) {
  const s = node.latest;
  return {
    id: node.id,
    name: node.name,
    region: node.region,
    provider: node.provider,
    online: node.online,
    lastSeenAt: node.lastSeenAt,
    cpuCores: node.cpuCores,
    cpuPct: s?.cpuPct ?? null,
    memPct: s?.memPct ?? null,
    diskPct: s?.diskPct ?? null,
    netRxBps: s?.netRxBps ?? null,
    netTxBps: s?.netTxBps ?? null,
    load1: s?.load1 ?? null,
    uptimeSec: s?.uptimeSec ?? null,
    carriers: {
      ct: { latencyMs: node.carriers.ct.latencyMs, lossPct: node.carriers.ct.lossPct, status: node.carriers.ct.status },
      cu: { latencyMs: node.carriers.cu.latencyMs, lossPct: node.carriers.cu.lossPct, status: node.carriers.cu.status },
      cm: { latencyMs: node.carriers.cm.latencyMs, lossPct: node.carriers.cm.lossPct, status: node.carriers.cm.status },
    },
  };
}

function numArg(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function avg(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1));
}

function max(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return Number(Math.max(...nums).toFixed(1));
}

function downsample<T>(items: T[], maxPoints: number): T[] {
  if (items.length <= maxPoints) return items;
  if (maxPoints <= 1) return [items[items.length - 1]];
  const out: T[] = [];
  const step = (items.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

function callTool(name: string, args: Record<string, unknown>, source: McpDataSource) {
  const allNodes = source.listNodes();

  if (name === 'list_nodes') {
    const status = args.status === 'online' || args.status === 'offline' ? args.status : 'all';
    const filtered = allNodes.filter((n) => {
      if (status === 'online') return n.online;
      if (status === 'offline') return !n.online;
      return true;
    });
    return {
      ok: true,
      payload: {
        serverTime: Date.now(),
        total: allNodes.length,
        online: allNodes.filter((n) => n.online).length,
        offline: allNodes.filter((n) => !n.online).length,
        nodes: filtered.map(summarizeNodeBrief),
      },
    };
  }

  if (name === 'get_node_metrics') {
    const nodeId = typeof args.node_id === 'string' ? args.node_id.trim() : '';
    if (!nodeId) {
      return { ok: false, error: '缺少必填参数 node_id' };
    }
    const node = allNodes.find((n) => n.id === nodeId);
    if (!node) {
      return { ok: false, error: `未找到节点：${nodeId}` };
    }
    return {
      ok: true,
      payload: {
        serverTime: Date.now(),
        node: stripNodeToken(node),
      },
    };
  }

  if (name === 'get_node_history') {
    const nodeId = typeof args.node_id === 'string' ? args.node_id.trim() : '';
    if (!nodeId) {
      return { ok: false, error: '缺少必填参数 node_id' };
    }
    const node = allNodes.find((n) => n.id === nodeId);
    if (!node) {
      return { ok: false, error: `未找到节点：${nodeId}` };
    }
    const rawRange = typeof args.range === 'string' ? args.range : '1h';
    const range: TimeRange =
      rawRange === '10m' || rawRange === '1h' || rawRange === '6h' || rawRange === '24h'
        ? rawRange
        : '1h';
    const maxPoints = Math.round(numArg(args.max_points, 30, 1, 120));
    const samples = source.getHistory(nodeId, range);

    const cpuVals = samples.map((s) => s.cpuPct);
    const memVals = samples.map((s) => s.memPct);
    const diskVals = samples.map((s) => s.diskPct);
    const rxVals = samples.map((s) => s.netRxBps);
    const txVals = samples.map((s) => s.netTxBps);
    const ctVals = samples.map((s) => s.ctMs).filter((v): v is number => v !== null);
    const cuVals = samples.map((s) => s.cuMs).filter((v): v is number => v !== null);
    const cmVals = samples.map((s) => s.cmMs).filter((v): v is number => v !== null);

    return {
      ok: true,
      payload: {
        nodeId,
        nodeName: node.name,
        range,
        totalSamples: samples.length,
        summary: {
          cpuAvgPct: avg(cpuVals),
          cpuMaxPct: max(cpuVals),
          memAvgPct: avg(memVals),
          memMaxPct: max(memVals),
          diskMaxPct: max(diskVals),
          rxAvgBps: avg(rxVals),
          rxMaxBps: max(rxVals),
          txAvgBps: avg(txVals),
          txMaxBps: max(txVals),
          ctAvgMs: avg(ctVals),
          cuAvgMs: avg(cuVals),
          cmAvgMs: avg(cmVals),
        },
        samples: downsample(samples, maxPoints).map((s) => ({
          ts: s.ts,
          cpuPct: s.cpuPct,
          memPct: s.memPct,
          diskPct: s.diskPct,
          netRxBps: s.netRxBps,
          netTxBps: s.netTxBps,
          ctMs: s.ctMs,
          ctLoss: s.ctLoss,
          cuMs: s.cuMs,
          cuLoss: s.cuLoss,
          cmMs: s.cmMs,
          cmLoss: s.cmLoss,
        })),
      },
    };
  }

  if (name === 'get_alerts_summary') {
    const cpuThreshold = numArg(args.cpu_threshold, 85, 1, 100);
    const memThreshold = numArg(args.mem_threshold, 90, 1, 100);
    const diskThreshold = numArg(args.disk_threshold, 90, 1, 100);
    const lossThreshold = numArg(args.loss_threshold, 5, 0, 100);
    const latencyThresholdMs = numArg(args.latency_threshold_ms, 200, 10, 10_000);

    const issues: Array<{
      nodeId: string;
      nodeName: string;
      level: 'critical' | 'warning';
      type: string;
      message: string;
    }> = [];

    const carrierNames: Record<CarrierKey, string> = {
      ct: '电信',
      cu: '联通',
      cm: '移动',
    };

    for (const node of allNodes) {
      if (!node.online) {
        issues.push({
          nodeId: node.id,
          nodeName: node.name,
          level: 'critical',
          type: 'offline',
          message: '节点当前离线',
        });
        continue;
      }
      const s = node.latest;
      if (s) {
        if (s.cpuPct >= cpuThreshold) {
          issues.push({
            nodeId: node.id,
            nodeName: node.name,
            level: s.cpuPct >= 95 ? 'critical' : 'warning',
            type: 'high_cpu',
            message: `CPU 使用率 ${s.cpuPct.toFixed(1)}%（阈值 ${cpuThreshold}%）`,
          });
        }
        if (s.memPct >= memThreshold) {
          issues.push({
            nodeId: node.id,
            nodeName: node.name,
            level: s.memPct >= 95 ? 'critical' : 'warning',
            type: 'high_mem',
            message: `内存占用 ${s.memPct.toFixed(1)}%（阈值 ${memThreshold}%）`,
          });
        }
        if (s.diskPct >= diskThreshold) {
          issues.push({
            nodeId: node.id,
            nodeName: node.name,
            level: s.diskPct >= 95 ? 'critical' : 'warning',
            type: 'high_disk',
            message: `硬盘占用 ${s.diskPct.toFixed(1)}%（阈值 ${diskThreshold}%）`,
          });
        }
      }
      for (const key of ['ct', 'cu', 'cm'] as CarrierKey[]) {
        const c = node.carriers[key];
        if (c.status === 'pending') continue;
        if (c.lossPct >= lossThreshold) {
          issues.push({
            nodeId: node.id,
            nodeName: node.name,
            level: c.lossPct >= 50 ? 'critical' : 'warning',
            type: `loss_${key}`,
            message: `${carrierNames[key]}丢包率 ${c.lossPct.toFixed(1)}%（阈值 ${lossThreshold}%）`,
          });
        }
        if (c.latencyMs !== null && c.latencyMs >= latencyThresholdMs) {
          issues.push({
            nodeId: node.id,
            nodeName: node.name,
            level: 'warning',
            type: `latency_${key}`,
            message: `${carrierNames[key]}延迟 ${c.latencyMs.toFixed(1)} ms（阈值 ${latencyThresholdMs} ms）`,
          });
        }
      }
    }

    return {
      ok: true,
      payload: {
        serverTime: Date.now(),
        healthy: issues.length === 0,
        checkedNodes: allNodes.length,
        issueCount: issues.length,
        thresholds: {
          cpu_threshold: cpuThreshold,
          mem_threshold: memThreshold,
          disk_threshold: diskThreshold,
          loss_threshold: lossThreshold,
          latency_threshold_ms: latencyThresholdMs,
        },
        issues,
      },
    };
  }

  return { ok: false, error: `未知工具：${name}` };
}

function handleSingleMessage(msg: unknown, source: McpDataSource): JsonRpcResponse | null {
  if (!msg || typeof msg !== 'object') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }
  const req = msg as JsonRpcRequest;
  const hasId = Object.prototype.hasOwnProperty.call(req, 'id') && req.id !== undefined;
  const id = req.id ?? null;

  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  // Notifications have no id and expect no JSON-RPC response body.
  if (!hasId) {
    return null;
  }

  const params = req.params && typeof req.params === 'object' ? req.params : {};

  if (req.method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'pulsenode-monitor',
          version: '1.0.0',
        },
      },
    };
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (req.method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const toolArgs =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    const outcome = callTool(toolName, toolArgs, source);
    if (!outcome.ok) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: outcome.error }],
          isError: true,
        },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(outcome.payload, null, 2) }],
        isError: false,
      },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

export function handleMcpPayload(payload: unknown, source: McpDataSource): McpHandleResult {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return {
        status: 400,
        body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      };
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of payload) {
      const resp = handleSingleMessage(item, source);
      if (resp !== null) responses.push(resp);
    }
    if (responses.length === 0) {
      return { status: 202, body: null };
    }
    return { status: 200, body: responses };
  }

  const resp = handleSingleMessage(payload, source);
  if (resp === null) {
    return { status: 202, body: null };
  }
  return { status: 200, body: resp };
}
