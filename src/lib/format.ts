import type { CarrierKey, CarrierMetrics } from '../types/monitor';

export const CARRIER_META: Record<
  CarrierKey,
  { name: string; short: string; color: string; softBg: string; textClass: string }
> = {
  ct: {
    name: '中国电信',
    short: '电信',
    color: '#3B82F6',
    softBg: 'bg-blue-500/10',
    textClass: 'text-blue-600 dark:text-blue-400',
  },
  cu: {
    name: '中国联通',
    short: '联通',
    color: '#F43F5E',
    softBg: 'bg-rose-500/10',
    textClass: 'text-rose-600 dark:text-rose-400',
  },
  cm: {
    name: '中国移动',
    short: '移动',
    color: '#10B981',
    softBg: 'bg-emerald-500/10',
    textClass: 'text-emerald-600 dark:text-emerald-400',
  },
};

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function formatBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  const kb = bps / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB/s`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB/s`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB/s`;
}

export function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0 分钟';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${Math.max(1, mins)} 分钟`;
}

export function formatTimeTick(ts: number, range: string): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  if (range === '10m') return `${hh}:${mm}:${ss}`;
  return `${hh}:${mm}`;
}

export function formatRelativeTime(ts: number): string {
  if (!ts) return '从未上报';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 5) return '刚刚';
  if (diff < 60) return `${diff} 秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

export function carrierStatusLabel(status: CarrierMetrics['status']): {
  text: string;
  colorClass: string;
  dotClass: string;
} {
  switch (status) {
    case 'ok':
      return {
        text: '正常',
        colorClass: 'text-emerald-600 dark:text-emerald-400',
        dotClass: 'bg-emerald-500',
      };
    case 'warn':
      return {
        text: '波动',
        colorClass: 'text-amber-600 dark:text-amber-400',
        dotClass: 'bg-amber-500',
      };
    case 'down':
      return {
        text: '不可达',
        colorClass: 'text-rose-600 dark:text-rose-400',
        dotClass: 'bg-rose-500',
      };
    default:
      return {
        text: '探测中',
        colorClass: 'text-slate-500 dark:text-slate-400',
        dotClass: 'bg-slate-400',
      };
  }
}

export function usageTone(pct: number): {
  barClass: string;
  textClass: string;
  stroke: string;
} {
  if (pct >= 85) {
    return {
      barClass: 'bg-rose-500',
      textClass: 'text-rose-600 dark:text-rose-400',
      stroke: '#F43F5E',
    };
  }
  if (pct >= 65) {
    return {
      barClass: 'bg-amber-500',
      textClass: 'text-amber-600 dark:text-amber-400',
      stroke: '#F59E0B',
    };
  }
  return {
    barClass: 'bg-blue-500',
    textClass: 'text-blue-600 dark:text-blue-400',
    stroke: '#3B82F6',
  };
}
