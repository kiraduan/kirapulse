import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Download,
  LayoutGrid,
  List,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  CARRIER_META,
  formatBps,
  formatBytes,
  formatRelativeTime,
  formatUptime,
  usageTone,
} from '../lib/format';
import type { CarrierKey, NodeInfo, NodeSample } from '../types/monitor';

interface NodesViewProps {
  nodes: NodeInfo[];
  histories: Record<string, NodeSample[]>;
  selectedNodeId: string;
  onSelectNode: (id: string) => void;
  onOpenAddNode: () => void;
  onDeleteNode: (id: string) => Promise<void>;
  onDownloadScript: (id: string) => Promise<void>;
}

type StatusFilter = 'all' | 'online' | 'offline';
type ViewMode = 'grid' | 'table';

function MiniSparkline({ samples, color }: { samples: NodeSample[]; color: string }) {
  const recent = samples.slice(-28);
  if (recent.length < 2) {
    return (
      <div className="flex h-8 items-center justify-end text-[11px] text-slate-400 dark:text-slate-500">
        采集曲线中
      </div>
    );
  }
  const w = 120;
  const h = 32;
  const pad = 2;
  const maxVal = Math.max(25, ...recent.map((s) => s.cpuPct));
  const points = recent
    .map((s, idx) => {
      const x = (idx / (recent.length - 1)) * w;
      const y = h - pad - (Math.min(100, Math.max(0, s.cpuPct)) / maxVal) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const areaPoints = `0,${h} ${points} ${w},${h}`;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-8 w-full overflow-visible"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polygon points={areaPoints} fill={color} fillOpacity={0.12} />
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NodesView({
  nodes,
  histories,
  selectedNodeId,
  onSelectNode,
  onOpenAddNode,
  onDeleteNode,
  onDownloadScript,
}: NodesViewProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return nodes.filter((n) => {
      if (statusFilter === 'online' && !n.online) return false;
      if (statusFilter === 'offline' && n.online) return false;
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) ||
        n.region.toLowerCase().includes(q) ||
        n.provider.toLowerCase().includes(q) ||
        n.hostname.toLowerCase().includes(q)
      );
    });
  }, [nodes, query, statusFilter]);

  const totals = useMemo(() => {
    const onlineCount = nodes.filter((n) => n.online).length;
    const rxBps = nodes.reduce((sum, n) => sum + (n.latest?.netRxBps ?? 0), 0);
    const txBps = nodes.reduce((sum, n) => sum + (n.latest?.netTxBps ?? 0), 0);
    return {
      total: nodes.length,
      online: onlineCount,
      offline: nodes.length - onlineCount,
      rxBps,
      txBps,
    };
  }, [nodes]);

  const handleConfirmDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      await onDeleteNode(id);
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const renderDeleteButton = (node: NodeInfo, compact = false) => {
    if (node.role !== 'remote') return null;
    if (confirmDeleteId === node.id) {
      return (
        <div
          className="inline-flex items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={deletingId === node.id}
            onClick={() => void handleConfirmDelete(node.id)}
            className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
          >
            {deletingId === node.id ? '删除中' : '确认删除'}
          </button>
          <button
            type="button"
            onClick={() => setConfirmDeleteId(null)}
            className="rounded-md px-1.5 py-1 text-[11px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 whitespace-nowrap"
          >
            取消
          </button>
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setConfirmDeleteId(node.id);
        }}
        className={
          compact
            ? 'inline-flex items-center justify-center rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400'
            : 'p-1.5 text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400'
        }
        title="删除节点"
        aria-label={`删除 ${node.name}`}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    );
  };

  return (
    <div className="space-y-5">
      {/* Fleet Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-slate-200/80 pb-3.5 text-xs dark:border-slate-800/80">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300 font-mono-num">
          <span>
            全部节点 <strong className="text-slate-900 dark:text-slate-50">{totals.total}</strong>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span className="text-emerald-600 dark:text-emerald-400">
            在线 <strong>{totals.online}</strong>
          </span>
          {totals.offline > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="text-rose-600 dark:text-rose-400">
                离线 <strong>{totals.offline}</strong>
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-4 text-slate-500 dark:text-slate-400 font-mono-num">
          <span className="inline-flex items-center gap-1">
            <ArrowDown className="h-3.5 w-3.5 text-sky-500" />
            总下行 {formatBps(totals.rxBps)}
          </span>
          <span className="inline-flex items-center gap-1">
            <ArrowUp className="h-3.5 w-3.5 text-violet-500" />
            总上行 {formatBps(totals.txBps)}
          </span>
        </div>
      </div>

      {/* Filter & View Switcher Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索名称、地域或服务商..."
              className="w-full rounded-lg border border-slate-200/90 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-800/90 dark:bg-[#111827] dark:text-slate-100 min-h-[38px]"
            />
          </div>

          <div className="inline-flex items-center rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800/90">
            {(
              [
                { key: 'all', label: '全部' },
                { key: 'online', label: '在线' },
                { key: 'offline', label: '离线' },
              ] as Array<{ key: StatusFilter; label: string }>
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setStatusFilter(opt.key)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap min-h-[32px] ${
                  statusFilter === opt.key
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2.5">
          {/* Desktop Card / Table Switcher */}
          <div className="hidden md:inline-flex items-center rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800/90">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap min-h-[32px] ${
                viewMode === 'grid'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              卡片
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap min-h-[32px] ${
                viewMode === 'table'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              列表
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenAddNode}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 transition-colors whitespace-nowrap min-h-[38px]"
          >
            <Plus className="h-3.5 w-3.5" />
            添加远端节点
          </button>
        </div>
      </div>

      {/* 3-Column Card Grid View (always on mobile, default on desktop) */}
      <div className={viewMode === 'grid' ? 'block' : 'md:hidden'}>
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-slate-200/90 bg-white p-10 text-center dark:border-slate-800/90 dark:bg-[#111827]">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              {nodes.length === 0 ? '尚未接入任何服务器节点' : '没有匹配的节点'}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {nodes.length === 0
                ? '点击下方按钮创建第一台 VPS 节点，复制脚本到服务器运行即可实时上报。'
                : '尝试清空搜索条件，或添加新的远端 VPS 节点。'}
            </p>
            {nodes.length === 0 && (
              <button
                type="button"
                onClick={onOpenAddNode}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 transition-colors min-h-[38px]"
              >
                <Plus className="h-3.5 w-3.5" />
                接入第一台 VPS
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-stretch">
            {filtered.map((node) => {
              const s = node.latest;
              const active = node.id === selectedNodeId;
              const cpuTone = usageTone(s?.cpuPct ?? 0);
              const memTone = usageTone(s?.memPct ?? 0);
              const diskTone = usageTone(s?.diskPct ?? 0);
              const nodeHistory = histories[node.id] || [];

              return (
                <article
                  key={node.id}
                  onClick={() => onSelectNode(node.id)}
                  className={`group flex flex-col justify-between cursor-pointer rounded-xl border bg-white p-5 transition-colors dark:bg-[#111827] ${
                    active
                      ? 'border-blue-500/60 dark:border-blue-500/50'
                      : 'border-slate-200/90 hover:border-slate-300 dark:border-slate-800/90 dark:hover:border-slate-700'
                  }`}
                >
                  <div>
                    {/* Header: Name + Region + Online Status */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-[15px] font-semibold text-slate-900 group-hover:text-blue-600 dark:text-slate-50 dark:group-hover:text-blue-400 truncate transition-colors">
                          {node.name}
                        </h3>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                          {node.region} · {node.provider}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <span
                          className={`text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                            node.online
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {node.online && (
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          )}
                          {node.online ? '在线' : '离线'}
                        </span>
                        <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500 font-mono-num">
                          {s ? formatUptime(s.uptimeSec) : formatRelativeTime(node.lastSeenAt)}
                        </p>
                      </div>
                    </div>

                    {/* Mini CPU Sparkline */}
                    <div className="mt-4">
                      <div className="flex items-baseline justify-between text-[11px] mb-1">
                        <span className="text-slate-500 dark:text-slate-400">
                          CPU 趋势 {node.cpuCores > 0 ? `· ${node.cpuCores} 核` : ''}
                        </span>
                        <span className={`font-mono-num font-semibold ${cpuTone.textClass}`}>
                          {s ? `${s.cpuPct.toFixed(1)}%` : '--'}
                        </span>
                      </div>
                      <MiniSparkline samples={nodeHistory} color={cpuTone.stroke} />
                    </div>

                    {/* Core Resource Progress Bars */}
                    <div className="mt-3.5 space-y-2.5 text-xs">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-slate-500 dark:text-slate-400">内存</span>
                          <span className="font-mono-num text-slate-800 dark:text-slate-200">
                            {s
                              ? `${s.memPct.toFixed(1)}% · ${formatBytes(s.memUsedBytes)} / ${formatBytes(s.memTotalBytes)}`
                              : '等待上报'}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <div
                            className={`h-full rounded-full ${memTone.barClass === 'bg-blue-500' ? 'bg-emerald-500' : memTone.barClass}`}
                            style={{ width: `${Math.min(100, s?.memPct ?? 0)}%` }}
                          />
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-slate-500 dark:text-slate-400">硬盘</span>
                          <span className="font-mono-num text-slate-800 dark:text-slate-200">
                            {s && s.diskTotalBytes > 0
                              ? `${s.diskPct.toFixed(1)}% · ${formatBytes(s.diskUsedBytes)} / ${formatBytes(s.diskTotalBytes)}`
                              : '等待上报'}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <div
                            className={`h-full rounded-full ${diskTone.barClass === 'bg-blue-500' ? 'bg-indigo-500' : diskTone.barClass}`}
                            style={{ width: `${Math.min(100, s?.diskPct ?? 0)}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Bandwidth Row */}
                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-2 gap-3 text-xs font-mono-num">
                      <div>
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                          <ArrowDown className="h-3 w-3 text-sky-500" />
                          下行速率
                        </span>
                        <p className="mt-0.5 font-semibold text-slate-900 dark:text-slate-100">
                          {s ? formatBps(s.netRxBps) : '--'}
                        </p>
                      </div>
                      <div>
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                          <ArrowUp className="h-3 w-3 text-violet-500" />
                          上行速率
                        </span>
                        <p className="mt-0.5 font-semibold text-slate-900 dark:text-slate-100">
                          {s ? formatBps(s.netTxBps) : '--'}
                        </p>
                      </div>
                    </div>

                    {/* Three-Carrier Latency & Loss (clean unboxed columns) */}
                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-3 gap-2 text-xs font-mono-num">
                      {(['ct', 'cu', 'cm'] as CarrierKey[]).map((key) => {
                        const meta = CARRIER_META[key];
                        const c = node.carriers[key];
                        return (
                          <div key={key} className="min-w-0">
                            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                              <span
                                className="h-1.5 w-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: meta.color }}
                              />
                              {meta.short}
                            </span>
                            <p
                              className={`mt-0.5 font-semibold truncate ${
                                c.latencyMs !== null
                                  ? 'text-slate-900 dark:text-slate-100'
                                  : c.status === 'pending'
                                  ? 'text-slate-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {c.latencyMs !== null
                                ? `${c.latencyMs.toFixed(0)} ms`
                                : c.status === 'pending'
                                ? '--'
                                : '超时'}
                            </p>
                            <p
                              className={`text-[10px] ${
                                c.lossPct > 20
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : c.lossPct > 0
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-slate-400 dark:text-slate-500'
                              }`}
                            >
                              丢包 {c.lossPct.toFixed(0)}%
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Card Footer */}
                  <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      {node.role === 'remote' && (
                        <button
                          type="button"
                          onClick={() => void onDownloadScript(node.id)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200 whitespace-nowrap"
                          title="下载上报脚本"
                        >
                          <Download className="h-3 w-3" />
                          脚本
                        </button>
                      )}
                      {renderDeleteButton(node, true)}
                    </div>
                    <span className="inline-flex items-center gap-0.5 text-xs font-medium text-blue-600 group-hover:translate-x-0.5 transition-transform dark:text-blue-400 whitespace-nowrap">
                      详情曲线
                      <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </article>
              );
            })}

            {/* Add VPS slot cards so the 3-column multi-VPS layout invites expansion */}
            {statusFilter === 'all' && !query.trim() && (
              <button
                type="button"
                onClick={onOpenAddNode}
                className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-transparent p-6 text-center transition-colors hover:border-blue-500/60 hover:bg-blue-500/5 dark:border-slate-700/80 dark:hover:border-blue-500/50"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  <Plus className="h-5 w-5" />
                </span>
                <span className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-100">
                  接入新的 VPS 节点
                </span>
                <span className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-[200px]">
                  生成一键 Bash 上报命令，多台机器在此三列并排实时监控
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Desktop Table View (optional toggle) */}
      {viewMode === 'table' && (
        <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200/90 bg-white dark:border-slate-800/90 dark:bg-[#111827]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200/80 text-slate-500 dark:border-slate-800/80 dark:text-slate-400">
                <th className="px-4 py-3 font-medium">节点与地域</th>
                <th className="px-4 py-3 font-medium">状态</th>
                <th className="px-4 py-3 font-medium text-right">CPU</th>
                <th className="px-4 py-3 font-medium text-right">内存</th>
                <th className="px-4 py-3 font-medium text-right">硬盘</th>
                <th className="px-4 py-3 font-medium text-right">实时流量</th>
                <th className="px-4 py-3 font-medium text-right">三网延迟 (ms)</th>
                <th className="px-4 py-3 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                    没有匹配的节点
                  </td>
                </tr>
              ) : (
                filtered.map((node) => {
                  const s = node.latest;
                  const active = node.id === selectedNodeId;
                  return (
                    <tr
                      key={node.id}
                      onClick={() => onSelectNode(node.id)}
                      className={`cursor-pointer transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40 ${
                        active ? 'bg-blue-50/50 dark:bg-blue-500/5' : ''
                      }`}
                    >
                      <td className="px-4 py-3.5">
                        <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                          {node.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {node.region} · {node.provider}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="flex flex-col">
                          <span
                            className={`font-medium ${
                              node.online
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {node.online ? '在线' : '离线'}
                          </span>
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono-num">
                            {formatRelativeTime(node.lastSeenAt)}
                          </span>
                        </div>
                      </td>
                      <td className={`px-4 py-3.5 text-right font-mono-num font-medium ${s ? usageTone(s.cpuPct).textClass : 'text-slate-400'}`}>
                        {s ? `${s.cpuPct.toFixed(1)}%` : '--'}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-num text-slate-800 dark:text-slate-200">
                        {s ? `${s.memPct.toFixed(1)}%` : '--'}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-num text-slate-800 dark:text-slate-200">
                        {s ? `${s.diskPct.toFixed(1)}%` : '--'}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-num whitespace-nowrap">
                        {s ? (
                          <div className="text-[11px]">
                            <div className="text-sky-600 dark:text-sky-400">↓ {formatBps(s.netRxBps)}</div>
                            <div className="text-violet-600 dark:text-violet-400">↑ {formatBps(s.netTxBps)}</div>
                          </div>
                        ) : (
                          <span className="text-slate-400">--</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-num whitespace-nowrap">
                        <div className="inline-flex items-center gap-2.5 text-[11px]">
                          {(['ct', 'cu', 'cm'] as CarrierKey[]).map((k) => {
                            const c = node.carriers[k];
                            return (
                              <span key={k} className="inline-flex items-center gap-1" title={`${CARRIER_META[k].name} 丢包 ${c.lossPct}%`}>
                                <span className="text-slate-400">{CARRIER_META[k].short}</span>
                                <span className={c.latencyMs !== null ? 'text-slate-800 dark:text-slate-200' : 'text-rose-500'}>
                                  {c.latencyMs !== null ? `${c.latencyMs.toFixed(0)}` : c.status === 'pending' ? '-' : '超时'}
                                </span>
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectNode(node.id)}
                            className="text-xs font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400 px-2 py-1"
                          >
                            查看
                          </button>
                          {node.role === 'remote' && (
                            <button
                              type="button"
                              onClick={() => void onDownloadScript(node.id)}
                              className="p-1.5 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                              title="下载上报脚本"
                              aria-label={`下载 ${node.name} 上报脚本`}
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {renderDeleteButton(node)}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

