import { ArrowDown, ArrowUp, RefreshCw, Settings2 } from 'lucide-react';
import { useState } from 'react';
import {
  CARRIER_META,
  carrierStatusLabel,
  formatBps,
  formatBytes,
  formatRelativeTime,
  formatUptime,
  usageTone,
} from '../lib/format';
import type { CarrierKey, NodeInfo, NodeSample, TimeRange } from '../types/monitor';
import { CarrierHistoryChart, SystemUsageChart, TrafficChart } from './Charts';
import { MetricRing } from './MetricRing';

interface OverviewViewProps {
  node: NodeInfo | null;
  history: NodeSample[];
  range: TimeRange;
  isDark: boolean;
  onTriggerTest: () => Promise<void>;
  onOpenSettings: () => void;
  onOpenAddNode: () => void;
  onDownloadScript: (nodeId: string) => Promise<void>;
}

export function OverviewView({
  node,
  history,
  range,
  isDark,
  onTriggerTest,
  onOpenSettings,
  onOpenAddNode,
  onDownloadScript,
}: OverviewViewProps) {
  const [testing, setTesting] = useState(false);

  const handleProbe = async () => {
    if (testing) return;
    setTesting(true);
    try {
      await onTriggerTest();
    } finally {
      setTesting(false);
    }
  };
  if (!node) {
    return (
      <div className="rounded-xl border border-slate-200/90 bg-white p-10 text-center dark:border-slate-800/90 dark:bg-[#111827]">
        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">正在加载节点数据...</p>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">正在建立实时监控流连接</p>
      </div>
    );
  }

  const s = node.latest;
  const cpuPct = s?.cpuPct ?? 0;
  const memPct = s?.memPct ?? 0;
  const diskPct = s?.diskPct ?? 0;

  const cpuTone = usageTone(cpuPct);
  const memTone = usageTone(memPct);
  const diskTone = usageTone(diskPct);

  if (!s && node.role === 'remote') {
    return (
      <div className="rounded-xl border border-slate-200/90 bg-white p-8 sm:p-10 text-center dark:border-slate-800/90 dark:bg-[#111827]">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          {node.name} 尚未上报监控数据
        </h2>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
          请在目标 Linux 服务器运行上报脚本，数据回传后将自动在此处显示实时指标与历史曲线。
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => void onDownloadScript(node.id)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 transition-colors min-h-[40px] inline-flex items-center"
          >
            下载上报脚本
          </button>
          <button
            type="button"
            onClick={onOpenAddNode}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 min-h-[40px]"
          >
            添加新节点
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* 4-column Live Hardware KPIs */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4" aria-label="核心资源指标">
        {/* CPU */}
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">CPU 使用率</p>
              <p className="mt-1.5 text-2xl sm:text-[26px] font-semibold tracking-tight text-slate-900 dark:text-slate-50 font-mono-num">
                {cpuPct.toFixed(1)}
                <span className="ml-0.5 text-sm font-normal text-slate-500 dark:text-slate-400">%</span>
              </p>
            </div>
            <MetricRing value={cpuPct} color={cpuTone.stroke} />
          </div>
          <div className="mt-3.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono-num">
            <span>{node.cpuCores} 核</span>
            <span>负载 {s ? `${s.load1.toFixed(2)} / ${s.load5.toFixed(2)} / ${s.load15.toFixed(2)}` : '-'}</span>
          </div>
        </div>

        {/* Memory */}
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">内存占用</p>
              <p className="mt-1.5 text-2xl sm:text-[26px] font-semibold tracking-tight text-slate-900 dark:text-slate-50 font-mono-num">
                {memPct.toFixed(1)}
                <span className="ml-0.5 text-sm font-normal text-slate-500 dark:text-slate-400">%</span>
              </p>
            </div>
            <MetricRing value={memPct} color={memTone.stroke === '#3B82F6' ? '#10B981' : memTone.stroke} />
          </div>
          <div className="mt-3.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono-num">
            <span className="truncate">
              {s ? `${formatBytes(s.memUsedBytes)} / ${formatBytes(s.memTotalBytes)}` : '-'}
            </span>
            <span className="shrink-0 ml-2">Swap {s ? `${s.swapPct.toFixed(0)}%` : '0%'}</span>
          </div>
        </div>

        {/* Disk */}
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">硬盘空间</p>
              <p className="mt-1.5 text-2xl sm:text-[26px] font-semibold tracking-tight text-slate-900 dark:text-slate-50 font-mono-num">
                {diskPct.toFixed(1)}
                <span className="ml-0.5 text-sm font-normal text-slate-500 dark:text-slate-400">%</span>
              </p>
            </div>
            <MetricRing value={diskPct} color={diskTone.stroke === '#3B82F6' ? '#6366F1' : diskTone.stroke} />
          </div>
          <div className="mt-3.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono-num">
            <span className="truncate">
              {s && s.diskTotalBytes > 0 ? `${formatBytes(s.diskUsedBytes)} / ${formatBytes(s.diskTotalBytes)}` : '待检测'}
            </span>
            <span className="shrink-0 ml-2">/</span>
          </div>
        </div>

        {/* Live Network Throughput */}
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">实时网络流量</p>
          <div className="mt-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-xs text-sky-600 dark:text-sky-400 font-medium">
                <ArrowDown className="h-3.5 w-3.5" />
                下行
              </span>
              <span className="text-base font-semibold text-slate-900 dark:text-slate-50 font-mono-num">
                {formatBps(s?.netRxBps ?? 0)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-xs text-violet-600 dark:text-violet-400 font-medium">
                <ArrowUp className="h-3.5 w-3.5" />
                上行
              </span>
              <span className="text-base font-semibold text-slate-900 dark:text-slate-50 font-mono-num">
                {formatBps(s?.netTxBps ?? 0)}
              </span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
            <span>↓ {formatBytes(s?.netRxTotal ?? 0)}</span>
            <span>↑ {formatBytes(s?.netTxTotal ?? 0)}</span>
          </div>
        </div>
      </section>

      {/* 3-Carrier Network Quality Summary Row */}
      <section aria-label="三网延迟与丢包">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            电信 · 联通 · 移动三网质量
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap min-h-[30px]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              目标设置
            </button>
            {node.role === 'local' && (
              <button
                type="button"
                onClick={() => void handleProbe()}
                disabled={testing}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-blue-600 hover:bg-blue-500/15 disabled:opacity-60 dark:border-blue-400/30 dark:text-blue-400 whitespace-nowrap min-h-[30px]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />
                {testing ? '探测中' : '立即探测'}
              </button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 sm:gap-4">
          {(['ct', 'cu', 'cm'] as CarrierKey[]).map((key) => {
            const meta = CARRIER_META[key];
            const c = node.carriers[key];
            const st = carrierStatusLabel(c.status);
            return (
              <div
                key={key}
                className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: meta.color }} />
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {meta.name}
                    </span>
                    <span className="text-xs text-slate-400 dark:text-slate-500 truncate font-mono-num">
                      {c.target.replace(/^https?:\/\//, '')}
                    </span>
                  </div>
                  <span className={`text-xs font-medium whitespace-nowrap shrink-0 ${st.colorClass}`}>
                    {st.text}
                  </span>
                </div>

                <div className="mt-3.5 flex items-baseline justify-between gap-3">
                  <div>
                    <span className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50 font-mono-num">
                      {c.latencyMs !== null ? c.latencyMs.toFixed(1) : c.status === 'pending' ? '--' : '超时'}
                    </span>
                    {c.latencyMs !== null && (
                      <span className="ml-1 text-xs text-slate-500 dark:text-slate-400">ms</span>
                    )}
                  </div>

                  <div className="text-right font-mono-num">
                    <p
                      className={`text-xs font-semibold ${
                        c.lossPct > 20
                          ? 'text-rose-600 dark:text-rose-400'
                          : c.lossPct > 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      丢包 {c.lossPct.toFixed(1)}%
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      抖动 {c.jitterMs !== null ? `${c.jitterMs.toFixed(1)} ms` : '--'}
                    </p>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                  <span>
                    均 {c.avgMs !== null ? `${c.avgMs.toFixed(0)}` : '--'} / 低 {c.minMs !== null ? `${c.minMs.toFixed(0)}` : '--'} / 高 {c.maxMs !== null ? `${c.maxMs.toFixed(0)}` : '--'} ms
                  </span>
                  <span>
                    {c.error ? c.error : `${c.sent - c.lost}/${c.sent} 成功`}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Primary Historical Charts */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-4" aria-label="系统与流量历史曲线">
        <SystemUsageChart data={history} range={range} isDark={isDark} />
        <TrafficChart data={history} range={range} isDark={isDark} />
      </section>

      {/* Three-Carrier Latency & Packet Loss Historical Curves */}
      <section className="space-y-4" aria-label="三网延迟与丢包历史曲线">
        <CarrierHistoryChart
          data={history}
          range={range}
          isDark={isDark}
          defaultMetric="latency"
          hideToggle
          title="三网往返延迟历史曲线 (ms)"
          subtitle="中国电信 / 中国联通 / 中国移动往返延迟，断点表示探测超时"
        />
        <CarrierHistoryChart
          data={history}
          range={range}
          isDark={isDark}
          defaultMetric="loss"
          hideToggle
          title="三网丢包率历史曲线 (%)"
          subtitle="基于最近滑动采样窗口计算的丢包百分比趋势"
        />
      </section>

      {/* Host Summary Details (clean hairline rows, zero nested cards) */}
      <section className="rounded-xl border border-slate-200/90 bg-white px-4 py-3 sm:px-5 sm:py-4 dark:border-slate-800/90 dark:bg-[#111827]">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-2.5 text-xs">
          <div className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800/70">
            <span className="text-slate-500 dark:text-slate-400">主机名</span>
            <span className="font-mono-num text-slate-900 dark:text-slate-100 truncate max-w-[190px]">{node.hostname}</span>
          </div>
          <div className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800/70">
            <span className="text-slate-500 dark:text-slate-400">系统 / 架构</span>
            <span className="font-mono-num text-slate-900 dark:text-slate-100 truncate max-w-[190px]">
              {node.os} · {node.arch}
            </span>
          </div>
          <div className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800/70">
            <span className="text-slate-500 dark:text-slate-400">运行时长</span>
            <span className="font-mono-num text-slate-900 dark:text-slate-100">{s ? formatUptime(s.uptimeSec) : '-'}</span>
          </div>
          <div className="flex items-center justify-between py-1.5 border-b border-slate-100 sm:border-b-0 dark:border-slate-800/70">
            <span className="text-slate-500 dark:text-slate-400">处理器型号</span>
            <span className="font-mono-num text-slate-900 dark:text-slate-100 truncate max-w-[200px]" title={node.cpuModel}>
              {node.cpuModel}
            </span>
          </div>
          <div className="flex items-center justify-between py-1.5 border-b border-slate-100 sm:border-b-0 dark:border-slate-800/70">
            <span className="text-slate-500 dark:text-slate-400">节点状态</span>
            <span className={node.online ? 'font-medium text-emerald-600 dark:text-emerald-400' : 'font-medium text-rose-600 dark:text-rose-400'}>
              {node.online ? '在线' : '离线'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1.5">
            <span className="text-slate-500 dark:text-slate-400">最后心跳</span>
            <span className="font-mono-num text-slate-900 dark:text-slate-100">{formatRelativeTime(node.lastSeenAt)}</span>
          </div>
        </div>
      </section>
    </div>
  );
}
