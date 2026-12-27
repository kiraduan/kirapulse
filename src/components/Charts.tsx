import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CARRIER_META, formatBps, formatTimeTick } from '../lib/format';
import type { CarrierKey, NodeSample, TimeRange } from '../types/monitor';

interface BaseChartProps {
  data: NodeSample[];
  range: TimeRange;
  isDark: boolean;
}

function chartPalette(isDark: boolean) {
  return {
    grid: isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 116, 139, 0.16)',
    axis: isDark ? '#94A3B8' : '#64748B',
    tooltipBg: isDark ? '#111827' : '#FFFFFF',
    tooltipBorder: isDark ? '#1E293B' : '#E2E8F0',
    tooltipText: isDark ? '#F1F5F9' : '#0F172A',
    mutedText: isDark ? '#94A3B8' : '#64748B',
  };
}

function ChartEmpty({ label }: { label: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center text-xs text-slate-500 dark:text-slate-400">
      {label}
    </div>
  );
}

export function SystemUsageChart({ data, range, isDark }: BaseChartProps) {
  const pal = chartPalette(isDark);
  const formatted = useMemo(
    () =>
      data.map((d) => ({
        ts: d.ts,
        label: formatTimeTick(d.ts, range),
        cpuPct: d.cpuPct,
        memPct: d.memPct,
      })),
    [data, range]
  );

  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">CPU 与内存趋势</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">实时使用率百分比变化</p>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-blue-500" />
            CPU
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            内存
          </span>
        </div>
      </div>

      <div className="h-[220px] sm:h-[240px] w-full">
        {formatted.length < 2 ? (
          <ChartEmpty label="正在采集首个曲线数据点..." />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={formatted} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="cpuAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#3B82F6" stopOpacity={isDark ? 0.28 : 0.2} />
                  <stop offset="100%" stopColor="#3B82F6" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="memAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#10B981" stopOpacity={isDark ? 0.22 : 0.16} />
                  <stop offset="100%" stopColor="#10B981" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={pal.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke={pal.axis}
                tick={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                tickLine={false}
                axisLine={false}
                minTickGap={34}
              />
              <YAxis
                domain={[0, 100]}
                stroke={pal.axis}
                tick={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => `${v}%`}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: pal.tooltipBg,
                  border: `1px solid ${pal.tooltipBorder}`,
                  borderRadius: '10px',
                  fontSize: '12px',
                  color: pal.tooltipText,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                }}
                labelStyle={{ color: pal.mutedText, fontFamily: 'var(--font-mono)', marginBottom: 4 }}
                formatter={(value, name) => [`${Number(value).toFixed(1)}%`, name === 'cpuPct' ? 'CPU' : '内存']}
              />
              <Area
                type="monotone"
                dataKey="cpuPct"
                stroke="#3B82F6"
                strokeWidth={2}
                fill="url(#cpuAreaGrad)"
                isAnimationActive={false}
                dot={false}
                activeDot={{ r: 3.5 }}
              />
              <Area
                type="monotone"
                dataKey="memPct"
                stroke="#10B981"
                strokeWidth={2}
                fill="url(#memAreaGrad)"
                isAnimationActive={false}
                dot={false}
                activeDot={{ r: 3.5 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

export function TrafficChart({ data, range, isDark }: BaseChartProps) {
  const pal = chartPalette(isDark);
  const formatted = useMemo(
    () =>
      data.map((d) => ({
        ts: d.ts,
        label: formatTimeTick(d.ts, range),
        rx: d.netRxBps,
        tx: d.netTxBps,
      })),
    [data, range]
  );

  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">网络流量速率</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">实时下行接收与上行发送带宽</p>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-sky-500" />
            下行 (Rx)
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-violet-500" />
            上行 (Tx)
          </span>
        </div>
      </div>

      <div className="h-[220px] sm:h-[240px] w-full">
        {formatted.length < 2 ? (
          <ChartEmpty label="正在采集流量数据..." />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={formatted} margin={{ top: 6, right: 6, left: -4, bottom: 0 }}>
              <defs>
                <linearGradient id="rxAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0EA5E9" stopOpacity={isDark ? 0.25 : 0.18} />
                  <stop offset="100%" stopColor="#0EA5E9" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="txAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#8B5CF6" stopOpacity={isDark ? 0.22 : 0.16} />
                  <stop offset="100%" stopColor="#8B5CF6" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={pal.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke={pal.axis}
                tick={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                tickLine={false}
                axisLine={false}
                minTickGap={34}
              />
              <YAxis
                stroke={pal.axis}
                tick={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                tickLine={false}
                axisLine={false}
                width={58}
                tickFormatter={(v) => formatBps(Number(v)).replace('/s', '')}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: pal.tooltipBg,
                  border: `1px solid ${pal.tooltipBorder}`,
                  borderRadius: '10px',
                  fontSize: '12px',
                  color: pal.tooltipText,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                }}
                labelStyle={{ color: pal.mutedText, fontFamily: 'var(--font-mono)', marginBottom: 4 }}
                formatter={(value, name) => [formatBps(Number(value)), name === 'rx' ? '下行 Rx' : '上行 Tx']}
              />
              <Area
                type="monotone"
                dataKey="rx"
                stroke="#0EA5E9"
                strokeWidth={2}
                fill="url(#rxAreaGrad)"
                isAnimationActive={false}
                dot={false}
                activeDot={{ r: 3.5 }}
              />
              <Area
                type="monotone"
                dataKey="tx"
                stroke="#8B5CF6"
                strokeWidth={2}
                fill="url(#txAreaGrad)"
                isAnimationActive={false}
                dot={false}
                activeDot={{ r: 3.5 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

interface CarrierChartProps extends BaseChartProps {
  defaultMetric?: 'latency' | 'loss';
  hideToggle?: boolean;
  title?: string;
  subtitle?: string;
}

export function CarrierHistoryChart({
  data,
  range,
  isDark,
  defaultMetric = 'latency',
  hideToggle = false,
  title,
  subtitle,
}: CarrierChartProps) {
  const pal = chartPalette(isDark);
  const [metric, setMetric] = useState<'latency' | 'loss'>(defaultMetric);
  const [visible, setVisible] = useState<Record<CarrierKey, boolean>>({
    ct: true,
    cu: true,
    cm: true,
  });

  const activeMetric = hideToggle ? defaultMetric : metric;

  const toggleCarrier = (key: CarrierKey) => {
    setVisible((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.ct && !next.cu && !next.cm) return prev;
      return next;
    });
  };

  const formatted = useMemo(
    () =>
      data.map((d) => ({
        ts: d.ts,
        label: formatTimeTick(d.ts, range),
        ct: activeMetric === 'latency' ? d.ctMs : d.ctLoss,
        cu: activeMetric === 'latency' ? d.cuMs : d.cuLoss,
        cm: activeMetric === 'latency' ? d.cmMs : d.cmLoss,
      })),
    [data, range, activeMetric]
  );

  const hasAnyLatency = useMemo(
    () =>
      activeMetric === 'loss'
        ? formatted.length >= 2
        : formatted.some((p) => p.ct !== null || p.cu !== null || p.cm !== null),
    [formatted, activeMetric]
  );

  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 dark:border-slate-800/90 dark:bg-[#111827]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {title || (activeMetric === 'latency' ? '三网延迟历史曲线' : '三网丢包率历史曲线')}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {subtitle ||
              (activeMetric === 'latency'
                ? '中国电信 / 中国联通 / 中国移动往返延迟 (ms)，断点表示探测超时'
                : '滑动窗口丢包率 (%) 变化趋势')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            {(['ct', 'cu', 'cm'] as CarrierKey[]).map((key) => {
              const meta = CARRIER_META[key];
              const active = visible[key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => toggleCarrier(key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap min-h-[32px] ${
                    active
                      ? 'border-slate-300 bg-slate-50 text-slate-900 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100'
                      : 'border-transparent bg-transparent text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300'
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full transition-opacity"
                    style={{ backgroundColor: meta.color, opacity: active ? 1 : 0.3 }}
                  />
                  {meta.short}
                </button>
              );
            })}
          </div>

          {!hideToggle && (
            <div className="flex items-center rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800/90">
              <button
                type="button"
                onClick={() => setMetric('latency')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  metric === 'latency'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                延迟
              </button>
              <button
                type="button"
                onClick={() => setMetric('loss')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  metric === 'loss'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                丢包
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="h-[240px] sm:h-[268px] w-full">
        {formatted.length < 2 ? (
          <ChartEmpty label="正在积累三网探测历史曲线..." />
        ) : !hasAnyLatency ? (
          <ChartEmpty label="当前目标节点暂无成功响应延迟，可在「设置」切换 HTTP/TCP 探测地址" />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={formatted} margin={{ top: 6, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid stroke={pal.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke={pal.axis}
                tick={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                tickLine={false}
                axisLine={false}
                minTickGap={34}
              />
              <YAxis
                domain={activeMetric === 'loss' ? [0, 100] : ['auto', 'auto']}
                stroke={pal.axis}
                tick={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => (activeMetric === 'loss' ? `${v}%` : `${v}ms`)}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: pal.tooltipBg,
                  border: `1px solid ${pal.tooltipBorder}`,
                  borderRadius: '10px',
                  fontSize: '12px',
                  color: pal.tooltipText,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                }}
                labelStyle={{ color: pal.mutedText, fontFamily: 'var(--font-mono)', marginBottom: 4 }}
                formatter={(value, name) => {
                  const key = name as CarrierKey;
                  const label = CARRIER_META[key]?.name || String(name);
                  if (value === null || value === undefined) return ['超时 / 丢包', label];
                  return [
                    activeMetric === 'loss' ? `${Number(value).toFixed(1)}%` : `${Number(value).toFixed(1)} ms`,
                    label,
                  ];
                }}
              />
              {visible.ct && (
                <Line
                  type="monotone"
                  dataKey="ct"
                  stroke={CARRIER_META.ct.color}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                  activeDot={{ r: 3.5 }}
                />
              )}
              {visible.cu && (
                <Line
                  type="monotone"
                  dataKey="cu"
                  stroke={CARRIER_META.cu.color}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                  activeDot={{ r: 3.5 }}
                />
              )}
              {visible.cm && (
                <Line
                  type="monotone"
                  dataKey="cm"
                  stroke={CARRIER_META.cm.color}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                  activeDot={{ r: 3.5 }}
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
