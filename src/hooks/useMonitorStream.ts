import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CarrierKey,
  CarrierMetrics,
  NodeInfo,
  NodeSample,
  ProbeConfig,
  StreamInitPayload,
  StreamSamplePayload,
  TimeRange,
} from '../types/monitor';

const MAX_CLIENT_HIGHRES = 360;
const CACHE_KEY = 'pulse_monitor_cache_v1';

interface CachedSnapshot {
  nodes: NodeInfo[];
  probeConfig: ProbeConfig | null;
  histories: Record<string, NodeSample[]>;
  savedAt: number;
}

function loadCache(): CachedSnapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedSnapshot;
    if (Array.isArray(parsed.nodes)) return parsed;
  } catch {
    // ignore corrupted cache
  }
  return null;
}

function saveCache(snapshot: CachedSnapshot): void {
  try {
    const trimmedHistories: Record<string, NodeSample[]> = {};
    for (const [id, arr] of Object.entries(snapshot.histories)) {
      trimmedHistories[id] = arr.slice(-90);
    }
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        nodes: snapshot.nodes,
        probeConfig: snapshot.probeConfig,
        histories: trimmedHistories,
        savedAt: Date.now(),
      })
    );
  } catch {
    // ignore quota errors
  }
}

export interface UseMonitorStreamOptions {
  enabled?: boolean;
  publicRead?: boolean;
  token?: string | null;
}

export function useMonitorStream(
  selectedNodeId: string,
  range: TimeRange,
  options: UseMonitorStreamOptions = {}
) {
  const { enabled = true, publicRead = true, token = null } = options;

  const cached = useRef<CachedSnapshot | null>(null);
  if (cached.current === null) {
    cached.current = publicRead ? loadCache() : null;
  }

  const [nodes, setNodes] = useState<NodeInfo[]>(cached.current?.nodes || []);
  const [probeConfig, setProbeConfig] = useState<ProbeConfig | null>(cached.current?.probeConfig || null);
  const [histories, setHistories] = useState<Record<string, NodeSample[]>>(cached.current?.histories || {});
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(!cached.current?.nodes?.length);
  const [error, setError] = useState<string | null>(null);

  const rangeRef = useRef<TimeRange>(range);
  rangeRef.current = range;
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  // Keep a lightweight localStorage snapshot for offline PWA cold boot (only when public read is enabled)
  useEffect(() => {
    if (!publicRead || nodes.length === 0) return;
    const timer = window.setTimeout(() => {
      saveCache({ nodes, probeConfig, histories, savedAt: Date.now() });
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [publicRead, nodes, probeConfig, histories]);

  // Helper to attach Bearer token when present
  const buildAuthHeaders = useCallback((): HeadersInit => {
    return tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {};
  }, []);

  // Fetch snapshot via REST polling (used when private-read mode is active or SSE is unavailable on edge runtimes)
  const fetchSnapshot = useCallback(async () => {
    const res = await fetch('/api/nodes', { headers: buildAuthHeaders() });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      nodes: NodeInfo[];
      probeConfig: ProbeConfig;
      histories?: Record<string, NodeSample[]>;
    };
    setNodes(data.nodes);
    setProbeConfig(data.probeConfig);
    if (data.histories) {
      setHistories((prev) => ({ ...prev, ...data.histories }));
    }
    setConnected(true);
    setLoading(false);
    setError(null);
  }, [buildAuthHeaders]);

  // Fetch specific history when range or selected node changes
  const fetchHistory = useCallback(
    async (nodeId: string, targetRange: TimeRange) => {
      try {
        const res = await fetch(
          `/api/nodes/${encodeURIComponent(nodeId)}/history?range=${targetRange}`,
          { headers: buildAuthHeaders() }
        );
        if (!res.ok) return;
        const data = (await res.json()) as { nodeId: string; samples: NodeSample[] };
        setHistories((prev) => ({ ...prev, [data.nodeId]: data.samples }));
      } catch {
        // ignore transient network errors when offline
      }
    },
    [buildAuthHeaders]
  );

  // Real-time SSE connection (public read on Node/Docker) with automatic fallback to polling
  // (also uses polling immediately when PUBLIC_READ=false since EventSource cannot send Bearer headers)
  useEffect(() => {
    if (!enabled) {
      setConnected(false);
      return;
    }

    let disposed = false;
    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;
    let sseFailedCount = 0;

    const startPolling = () => {
      if (disposed || pollTimer !== null) return;
      const runPoll = async () => {
        if (disposed) return;
        try {
          await fetchSnapshot();
        } catch {
          if (!disposed) {
            setConnected(false);
            setError('连接中断，正在重试...');
          }
        }
      };
      void runPoll();
      pollTimer = window.setInterval(() => {
        void runPoll();
      }, 2500);
    };

    const connectSSE = () => {
      if (disposed) return;
      try {
        es = new EventSource('/api/stream');
      } catch {
        startPolling();
        return;
      }

      es.onopen = () => {
        if (disposed) return;
        sseFailedCount = 0;
        setConnected(true);
        setError(null);
      };

      es.addEventListener('init', (ev) => {
        if (disposed) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as StreamInitPayload;
          setNodes(data.nodes);
          setProbeConfig(data.probeConfig);
          setHistories((prev) => ({ ...prev, ...data.histories }));
          setLoading(false);
          setConnected(true);
          setError(null);
        } catch {
          // ignore malformed event
        }
      });

      es.addEventListener('sample', (ev) => {
        if (disposed) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as StreamSamplePayload;
          setNodes((prev) => {
            const idx = prev.findIndex((n) => n.id === data.nodeId);
            if (idx === -1) return [...prev, data.node];
            const next = prev.slice();
            next[idx] = data.node;
            return next;
          });
          if (rangeRef.current === '10m') {
            setHistories((prev) => {
              const list = prev[data.nodeId] || [];
              if (list.length > 0 && list[list.length - 1].ts === data.sample.ts) {
                return prev;
              }
              const nextList = [...list, data.sample].slice(-MAX_CLIENT_HIGHRES);
              return { ...prev, [data.nodeId]: nextList };
            });
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('probe', (ev) => {
        if (disposed) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as {
            nodeId: string;
            carriers: Record<CarrierKey, CarrierMetrics>;
          };
          setNodes((prev) =>
            prev.map((n) => (n.id === data.nodeId ? { ...n, carriers: data.carriers } : n))
          );
        } catch {
          // ignore
        }
      });

      es.addEventListener('node_added', (ev) => {
        if (disposed) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { node: NodeInfo };
          setNodes((prev) => (prev.some((n) => n.id === data.node.id) ? prev : [...prev, data.node]));
        } catch {
          // ignore
        }
      });

      es.addEventListener('node_deleted', (ev) => {
        if (disposed) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { nodeId: string };
          setNodes((prev) => prev.filter((n) => n.id !== data.nodeId));
          setHistories((prev) => {
            const copy = { ...prev };
            delete copy[data.nodeId];
            return copy;
          });
        } catch {
          // ignore
        }
      });

      es.addEventListener('config_updated', (ev) => {
        if (disposed) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { probeConfig: ProbeConfig };
          setProbeConfig(data.probeConfig);
        } catch {
          // ignore
        }
      });

      es.onerror = () => {
        if (disposed) return;
        setConnected(false);
        es?.close();
        es = null;
        sseFailedCount += 1;
        // Edge runtimes like Cloudflare Workers do not hold long-lived SSE sockets:
        // switch cleanly to authenticated/public REST polling after a quick failure.
        if (sseFailedCount >= 2) {
          startPolling();
          return;
        }
        setError('实时连接中断，正在尝试重连...');
        reconnectTimer = window.setTimeout(connectSSE, 2000);
      };
    };

    if (!publicRead) {
      startPolling();
    } else {
      connectSSE();
    }

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      es?.close();
    };
  }, [enabled, publicRead, token, fetchSnapshot]);

  useEffect(() => {
    if (!enabled || !selectedNodeId) return;
    void fetchHistory(selectedNodeId, range);
    const intervalMs = range !== '10m' ? 30_000 : !publicRead ? 4_000 : null;
    if (intervalMs) {
      const timer = window.setInterval(() => {
        void fetchHistory(selectedNodeId, range);
      }, intervalMs);
      return () => window.clearInterval(timer);
    }
  }, [enabled, publicRead, selectedNodeId, range, token, fetchHistory]);

  return {
    nodes,
    probeConfig,
    histories,
    connected,
    loading,
    error,
    setProbeConfig,
    refreshSnapshot: fetchSnapshot,
    refreshHistory: fetchHistory,
  };
}
