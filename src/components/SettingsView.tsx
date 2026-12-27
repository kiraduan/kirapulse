import { Check, Lock, LogOut, Moon, RefreshCw, Save, ShieldCheck, Sun } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { CARRIER_META } from '../lib/format';
import type { AuthStatus, CarrierKey, ProbeConfig, ProbeMode } from '../types/monitor';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsViewProps {
  probeConfig: ProbeConfig | null;
  isDark: boolean;
  onToggleTheme: (next: 'light' | 'dark') => void;
  onConfigSaved: (cfg: ProbeConfig) => void;
  onTriggerTest: () => Promise<void>;
  authStatus: AuthStatus;
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onOpenAuth: (hint?: string) => void;
  onLogout: () => void;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}

const PRESETS: Array<{ label: string; desc: string; targets: Record<CarrierKey, { host: string; port: number; mode: ProbeMode; url: string }> }> = [
  {
    label: '官网 TCP 443',
    desc: '兼容大多数云服务器出口防火墙',
    targets: {
      ct: { host: 'www.189.cn', port: 443, mode: 'tcp', url: 'https://www.189.cn' },
      cu: { host: 'www.10010.com', port: 443, mode: 'tcp', url: 'https://www.10010.com' },
      cm: { host: 'www.10086.cn', port: 443, mode: 'tcp', url: 'https://www.10086.cn' },
    },
  },
  {
    label: '运营商 DNS 53',
    desc: '电信上海 / 联通上海 / 移动公共 DNS',
    targets: {
      ct: { host: '202.96.209.5', port: 53, mode: 'tcp', url: 'https://www.189.cn' },
      cu: { host: '210.22.70.3', port: 53, mode: 'tcp', url: 'https://www.10010.com' },
      cm: { host: '211.136.112.50', port: 53, mode: 'tcp', url: 'https://www.10086.cn' },
    },
  },
  {
    label: 'HTTPS 探针',
    desc: '使用 HTTP HEAD 测量应用层响应时间',
    targets: {
      ct: { host: 'www.189.cn', port: 443, mode: 'http', url: 'https://www.189.cn' },
      cu: { host: 'www.10010.com', port: 443, mode: 'http', url: 'https://www.10010.com' },
      cm: { host: 'www.10086.cn', port: 443, mode: 'http', url: 'https://www.10086.cn' },
    },
  },
];

export function SettingsView({
  probeConfig,
  isDark,
  onToggleTheme,
  onConfigSaved,
  onTriggerTest,
  authStatus,
  authFetch,
  onOpenAuth,
  onLogout,
  onChangePassword,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<ProbeConfig | null>(probeConfig);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const { isInstalled, isInstallable, isIOS } = usePWAInstall();
  const isOnline = useOnlineStatus();

  useEffect(() => {
    if (probeConfig) setDraft(probeConfig);
  }, [probeConfig]);

  const updateTarget = (key: CarrierKey, field: 'host' | 'port' | 'mode' | 'url', value: string | number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        targets: {
          ...prev.targets,
          [key]: {
            ...prev.targets[key],
            [field]: value,
          },
        },
      };
    });
  };

  const applyPreset = (presetIdx: number) => {
    const preset = PRESETS[presetIdx];
    setDraft((prev) => {
      if (!prev || !preset) return prev;
      return {
        ...prev,
        targets: {
          ct: { ...prev.targets.ct, ...preset.targets.ct },
          cu: { ...prev.targets.cu, ...preset.targets.cu },
          cm: { ...prev.targets.cm, ...preset.targets.cm },
        },
      };
    });
    setFeedback(null);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/probes/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      if (res.status === 401) {
        onOpenAuth('请先登录管理员账号再保存探测配置');
        setFeedback({ type: 'err', text: '需要管理员权限才能保存配置' });
        return;
      }
      const data = (await res.json()) as { probeConfig?: ProbeConfig; error?: string };
      if (!res.ok || !data.probeConfig) {
        setFeedback({ type: 'err', text: data.error || '保存失败，请检查输入' });
        return;
      }
      onConfigSaved(data.probeConfig);
      setFeedback({ type: 'ok', text: '探测配置已保存并立即生效' });
    } catch {
      setFeedback({ type: 'err', text: '网络错误，无法保存配置' });
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPwdFeedback(null);
    if (newPwd.length < 6) {
      setPwdFeedback({ type: 'err', text: '新密码至少需要 6 个字符' });
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdFeedback({ type: 'err', text: '两次输入的新密码不一致' });
      return;
    }
    setPwdSaving(true);
    try {
      await onChangePassword(curPwd, newPwd);
      setCurPwd('');
      setNewPwd('');
      setConfirmPwd('');
      setPwdFeedback({ type: 'ok', text: '管理员密码已更新' });
    } catch (err) {
      setPwdFeedback({ type: 'err', text: err instanceof Error ? err.message : '修改密码失败' });
    } finally {
      setPwdSaving(false);
    }
  };

  const handleTestNow = async () => {
    setTesting(true);
    try {
      await onTriggerTest();
      setFeedback({ type: 'ok', text: '已完成一次三网即时探测' });
    } catch {
      setFeedback({ type: 'err', text: '探测执行失败' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-5 max-w-4xl">
      {/* Appearance */}
      <section className="rounded-xl border border-slate-200/90 bg-white p-5 dark:border-slate-800/90 dark:bg-[#111827]">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">外观与显示</h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          支持浅色与深色双主题，偏好会自动保存在本地浏览器。
        </p>

        <div className="mt-4 inline-flex items-center rounded-lg bg-slate-100 p-1 dark:bg-slate-800/90">
          <button
            type="button"
            onClick={() => onToggleTheme('light')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium transition-colors min-h-[36px] ${
              !isDark
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sun className="h-3.5 w-3.5" />
            浅色模式
          </button>
          <button
            type="button"
            onClick={() => onToggleTheme('dark')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium transition-colors min-h-[36px] ${
              isDark
                ? 'bg-slate-900 text-slate-100 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Moon className="h-3.5 w-3.5" />
            深色模式
          </button>
        </div>
      </section>

      {/* Probe Target Configuration */}
      {draft && (
        <form
          onSubmit={handleSave}
          className="rounded-xl border border-slate-200/90 bg-white p-5 dark:border-slate-800/90 dark:bg-[#111827]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">三网探测目标配置</h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                支持自定义中国电信、中国联通、中国移动的 TCP 或 HTTP 探测目标与采样参数。
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p, idx) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(idx)}
                  title={p.desc}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                探测间隔 (秒)
              </label>
              <input
                type="number"
                min={3}
                max={60}
                value={draft.intervalSec}
                onChange={(e) => setDraft({ ...draft, intervalSec: Number(e.target.value) })}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono-num text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                超时阈值 (毫秒)
              </label>
              <input
                type="number"
                min={800}
                max={8000}
                step={100}
                value={draft.timeoutMs}
                onChange={(e) => setDraft({ ...draft, timeoutMs: Number(e.target.value) })}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono-num text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                丢包窗口样本数
              </label>
              <input
                type="number"
                min={5}
                max={120}
                value={draft.windowSize}
                onChange={(e) => setDraft({ ...draft, windowSize: Number(e.target.value) })}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono-num text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="mt-5 divide-y divide-slate-100 dark:divide-slate-800/80">
            {(['ct', 'cu', 'cm'] as CarrierKey[]).map((key) => {
              const meta = CARRIER_META[key];
              const target = draft.targets[key];
              return (
                <div key={key} className="py-4 first:pt-2 last:pb-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: meta.color }} />
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100">{meta.name}</span>
                    </div>
                    <div className="inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800/90">
                      {(['tcp', 'http'] as ProbeMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => updateTarget(key, 'mode', mode)}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium uppercase transition-colors ${
                            target.mode === mode
                              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  </div>

                  {target.mode === 'tcp' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_120px] gap-3">
                      <input
                        type="text"
                        value={target.host}
                        onChange={(e) => updateTarget(key, 'host', e.target.value)}
                        placeholder="域名或公网 IP"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono-num text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={target.port}
                        onChange={(e) => updateTarget(key, 'port', Number(e.target.value))}
                        placeholder="端口"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono-num text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                    </div>
                  ) : (
                    <input
                      type="url"
                      value={target.url || ''}
                      onChange={(e) => updateTarget(key, 'url', e.target.value)}
                      placeholder="https://example.com"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono-num text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100 dark:border-slate-800/80">
            <div className="text-xs">
              {feedback ? (
                <span
                  className={
                    feedback.type === 'ok'
                      ? 'inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }
                >
                  {feedback.type === 'ok' && <Check className="h-3.5 w-3.5" />}
                  {feedback.text}
                </span>
              ) : (
                <span className="text-slate-400 dark:text-slate-500">更改目标后会重置对应运营商滑动窗口统计</span>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleTestNow()}
                disabled={testing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 min-h-[40px]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />
                立即测试
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-60 min-h-[40px]"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? '保存中...' : '保存配置'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Admin Account & Access Control */}
      <section className="rounded-xl border border-slate-200/90 bg-white p-5 dark:border-slate-800/90 dark:bg-[#111827]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
              {authStatus.authenticated ? (
                <ShieldCheck className="h-4 w-4 text-emerald-500" />
              ) : (
                <Lock className="h-4 w-4 text-slate-400" />
              )}
              管理员账号与访问控制
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              账号：<span className="font-mono-num text-slate-700 dark:text-slate-200">{authStatus.adminUser}</span>
              {' · '}
              密码来源：
              <span className="text-slate-700 dark:text-slate-200">
                {authStatus.source === 'env'
                  ? '环境变量托管'
                  : authStatus.source === 'stored'
                  ? '已加密保存'
                  : '尚未初始化'}
              </span>
              {' · '}
              访问模式：
              <span className="text-slate-700 dark:text-slate-200">
                {authStatus.publicRead ? '公开只读 + 管理需登录' : '全站需登录'}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {authStatus.authenticated ? (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 min-h-[38px]"
              >
                <LogOut className="h-3.5 w-3.5" />
                退出登录
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuth()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 min-h-[38px]"
              >
                <Lock className="h-3.5 w-3.5" />
                {authStatus.needsSetup ? '初始化密码' : '管理员登录'}
              </button>
            )}
          </div>
        </div>

        {authStatus.authenticated && authStatus.source === 'stored' && (
          <form onSubmit={handlePasswordSubmit} className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800/80 space-y-3">
            <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">修改管理员密码</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="password"
                value={curPwd}
                onChange={(e) => setCurPwd(e.target.value)}
                placeholder="当前密码"
                autoComplete="current-password"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <input
                type="password"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                placeholder="新密码（至少 6 位）"
                autoComplete="new-password"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <input
                type="password"
                value={confirmPwd}
                onChange={(e) => setConfirmPwd(e.target.value)}
                placeholder="确认新密码"
                autoComplete="new-password"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs">
                {pwdFeedback && (
                  <span
                    className={
                      pwdFeedback.type === 'ok'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }
                  >
                    {pwdFeedback.text}
                  </span>
                )}
              </div>
              <button
                type="submit"
                disabled={pwdSaving}
                className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500 min-h-[34px]"
              >
                {pwdSaving ? '更新中...' : '更新密码'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* PWA Status & Installation */}
      <section className="rounded-xl border border-slate-200/90 bg-white p-5 dark:border-slate-800/90 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">PWA 桌面与手机安装</h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {isInstalled
                ? '当前已以独立应用模式运行，支持离线查看最近缓存指标。'
                : isInstallable
                ? '当前浏览器支持一键安装到桌面或主屏幕，体验近似原生应用。'
                : isIOS
                ? '在 iOS Safari 中点击「分享」并选择「添加到主屏幕」即可安装。'
                : '使用 Chrome、Edge 或 Safari 访问时，可将星脉监控添加到桌面或主屏幕。'}
            </p>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              网络状态：{isOnline ? '在线' : '离线（已启用缓存）'}
            </p>
          </div>
          <PWAInstallButton />
        </div>
      </section>
    </div>
  );
}
