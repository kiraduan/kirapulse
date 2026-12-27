import {
  Activity,
  ArrowLeft,
  LayoutDashboard,
  Lock,
  Moon,
  Plus,
  Server,
  Settings,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddNodeModal } from './components/AddNodeModal';
import { AuthModal } from './components/AuthModal';
import { NodesView } from './components/NodesView';
import { OverviewView } from './components/OverviewView';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { SettingsView } from './components/SettingsView';
import { useAuth } from './hooks/useAuth';
import { useMonitorStream } from './hooks/useMonitorStream';
import type { NavTab, NodeInfo, TimeRange } from './types/monitor';

const NAV_ITEMS: Array<{ key: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'nodes', label: '节点', icon: Server },
  { key: 'overview', label: '详情', icon: LayoutDashboard },
  { key: 'settings', label: '设置', icon: Settings },
];

const TIME_RANGES: Array<{ key: TimeRange; label: string }> = [
  { key: '10m', label: '10分钟' },
  { key: '1h', label: '1小时' },
  { key: '6h', label: '6小时' },
  { key: '24h', label: '24小时' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('nodes');
  const [selectedNodeId, setSelectedNodeId] = useState<string>('local');
  const [range, setRange] = useState<TimeRange>('10m');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authHint, setAuthHint] = useState<string | null>(null);
  const pendingActionRef = useRef<(() => void | Promise<void>) | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('pulse_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore
    }
    return 'dark';
  });

  const isDark = theme === 'dark';

  const applyTheme = useCallback((next: 'light' | 'dark') => {
    setTheme(next);
    const root = document.documentElement;
    if (next === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('pulse_theme', next);
    } catch {
      // ignore
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', next === 'dark' ? '#0B0F17' : '#F4F6F9');
    }
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const auth = useAuth();
  const canRead = !auth.loading && (auth.status.publicRead || auth.status.authenticated);

  const { nodes, probeConfig, histories, connected, error, setProbeConfig } = useMonitorStream(
    selectedNodeId,
    range,
    {
      enabled: canRead,
      publicRead: auth.status.publicRead,
      token: auth.token,
    }
  );

  // Fallback to first available node if selected node was removed or doesn't exist (e.g. CF Workers has no local node)
  useEffect(() => {
    if (nodes.length > 0 && !nodes.some((n) => n.id === selectedNodeId)) {
      setSelectedNodeId(nodes[0].id);
    }
  }, [nodes, selectedNodeId]);

  const currentNode: NodeInfo | null = useMemo(() => {
    if (!nodes.length) return null;
    return nodes.find((n) => n.id === selectedNodeId) || nodes[0];
  }, [nodes, selectedNodeId]);

  const currentHistory = useMemo(() => {
    if (!currentNode) return [];
    return histories[currentNode.id] || [];
  }, [histories, currentNode]);

  const openAuthModal = useCallback((hint?: string, afterAuth?: () => void | Promise<void>) => {
    setAuthHint(hint ?? null);
    pendingActionRef.current = afterAuth ?? null;
    setAuthModalOpen(true);
  }, []);

  const ensureAdmin = useCallback(
    (action: () => void | Promise<void>, hint?: string) => {
      if (auth.status.authenticated) {
        void action();
        return;
      }
      openAuthModal(
        auth.status.needsSetup
          ? '首次使用请先初始化管理员密码，完成后将自动继续操作。'
          : hint || '此操作需要管理员权限，请先登录。',
        action
      );
    },
    [auth.status.authenticated, auth.status.needsSetup, openAuthModal]
  );

  const handleAuthSuccess = useCallback(() => {
    const fn = pendingActionRef.current;
    pendingActionRef.current = null;
    setAuthHint(null);
    if (fn) {
      window.setTimeout(() => void fn(), 0);
    }
  }, []);

  const handleOpenAddNode = useCallback(() => {
    ensureAdmin(() => setAddModalOpen(true), '登录管理员账号后即可添加远端节点');
  }, [ensureAdmin]);

  const handleDeleteNode = useCallback(
    async (id: string) => {
      const doDelete = async () => {
        const res = await auth.authFetch(`/api/nodes/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (res.status === 401) {
          openAuthModal('登录状态已失效，请重新登录后删除节点');
          return;
        }
        if (selectedNodeId === id) {
          setSelectedNodeId(nodes.find((n) => n.id !== id)?.id || 'local');
        }
      };
      ensureAdmin(doDelete, '登录管理员账号后即可删除节点');
    },
    [auth, ensureAdmin, nodes, openAuthModal, selectedNodeId]
  );

  const handleDownloadScript = useCallback(
    async (nodeId: string) => {
      const doDownload = async () => {
        const ok = await auth.downloadAgentScript(nodeId);
        if (!ok) {
          openAuthModal('请重新登录管理员账号后下载脚本');
        }
      };
      ensureAdmin(doDownload, '登录管理员账号后即可下载节点上报脚本');
    },
    [auth, ensureAdmin, openAuthModal]
  );

  const handleTriggerProbeTest = useCallback(async () => {
    const doProbe = async () => {
      const res = await auth.authFetch('/api/probes/test', { method: 'POST' });
      if (res.status === 401) {
        openAuthModal('登录管理员账号后即可触发即时探测');
      }
    };
    if (!auth.status.authenticated) {
      openAuthModal('登录管理员账号后即可触发即时探测', doProbe);
      return;
    }
    await doProbe();
  }, [auth, openAuthModal]);

  const isPrivateLocked = !auth.loading && !auth.status.publicRead && !auth.status.authenticated;

  return (
    <div className="min-h-screen bg-[#F4F6F9] text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
      {/* Sticky Single-Row Header */}
      <header className="sticky top-0 z-30 h-12 md:h-14 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#0B0F17]/85 pt-safe">
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-4 md:gap-8 px-4 sm:px-6">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('nodes')}
            className="inline-flex items-center gap-2 text-base md:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0"
          >
            <Activity className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" strokeWidth={2.2} />
            星脉监控
          </button>

          {/* Zone 2: Desktop Navigation Links */}
          {!isPrivateLocked && (
            <nav className="hidden md:flex items-center gap-7 text-sm font-medium" aria-label="主导航">
              {NAV_ITEMS.map((item) => {
                const active = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setActiveTab(item.key)}
                    className={`relative py-4 transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'text-slate-900 dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    {item.label}
                    {active && (
                      <span className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-blue-600 dark:bg-blue-400" />
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Zone 3: Auth Status + Theme Toggle + Primary Action */}
          <div className="flex items-center gap-2 shrink-0">
            {!auth.loading && !isPrivateLocked && (
              <button
                type="button"
                onClick={() =>
                  auth.status.authenticated ? setActiveTab('settings') : openAuthModal()
                }
                className={`inline-flex h-9 w-9 sm:w-auto sm:px-2.5 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                  auth.status.authenticated
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
                title={
                  auth.status.authenticated
                    ? `已登录：${auth.status.user}`
                    : auth.status.needsSetup
                    ? '初始化管理员密码'
                    : '管理员登录'
                }
                aria-label={auth.status.authenticated ? '已登录管理员' : '管理员登录'}
              >
                {auth.status.authenticated ? (
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                ) : (
                  <Lock className="h-4 w-4 shrink-0" />
                )}
                <span className="hidden sm:inline">
                  {auth.status.authenticated
                    ? '已登录'
                    : auth.status.needsSetup
                    ? '初始化'
                    : '登录'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => applyTheme(isDark ? 'light' : 'dark')}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label={isDark ? '切换为浅色模式' : '切换为深色模式'}
              title={isDark ? '切换浅色模式' : '切换深色模式'}
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            {!isPrivateLocked && (
              <button
                type="button"
                onClick={handleOpenAddNode}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 whitespace-nowrap shrink-0 min-h-[36px]"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">添加节点</span>
                <span className="sm:hidden">节点</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Canvas */}
      {isPrivateLocked ? (
        <main className="mx-auto max-w-7xl px-4 sm:px-6">
          <AuthModal
            open
            inline
            status={auth.status}
            onLogin={auth.login}
            onSetup={auth.setup}
          />
        </main>
      ) : (
        <main className="mx-auto max-w-7xl px-4 sm:px-6 pt-5 pb-24 md:pb-12">
          {/* Contextual Workspace Toolbar */}
          <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
              {activeTab === 'nodes' ? (
                <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                  全部服务器节点
                </h1>
              ) : activeTab === 'settings' ? (
                <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                  系统与探测设置
                </h1>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setActiveTab('nodes')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-800/90 dark:bg-[#111827] dark:text-slate-300 dark:hover:bg-slate-800 min-h-[36px]"
                    title="返回全部节点卡片页"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">全部节点</span>
                  </button>
                  {nodes.length > 1 ? (
                    <select
                      value={selectedNodeId}
                      onChange={(e) => setSelectedNodeId(e.target.value)}
                      aria-label="选择监控节点"
                      className="rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-800/90 dark:bg-[#111827] dark:text-slate-100 min-h-[36px]"
                    >
                      {nodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name} ({n.online ? '在线' : '离线'})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50 truncate">
                      {currentNode ? currentNode.name : '服务器总览'}
                    </h1>
                  )}
                </>
              )}

              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                {currentNode && activeTab !== 'nodes' && activeTab !== 'settings' && (
                  <>
                    <span className="truncate max-w-[160px] sm:max-w-none">{currentNode.region}</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span
                  className={
                    connected
                      ? 'text-emerald-600 dark:text-emerald-400 font-medium inline-flex items-center gap-1.5 whitespace-nowrap'
                      : 'text-amber-600 dark:text-amber-400 font-medium whitespace-nowrap'
                  }
                >
                  {connected && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />}
                  {connected ? '实时同步' : '正在重连'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5">
              {activeTab === 'overview' && (
                <div className="inline-flex items-center rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800/90">
                  {TIME_RANGES.map((tr) => (
                    <button
                      key={tr.key}
                      type="button"
                      onClick={() => setRange(tr.key)}
                      className={`rounded-md px-2.5 sm:px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap min-h-[32px] ${
                        range === tr.key
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      {tr.label}
                    </button>
                  ))}
                </div>
              )}
              <PWAInstallButton compact />
            </div>
          </div>

          {error && !connected && (
            <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-300">
              {error}
            </div>
          )}

          {/* Active View */}
          {activeTab === 'overview' && (
            <OverviewView
              node={currentNode}
              history={currentHistory}
              range={range}
              isDark={isDark}
              onTriggerTest={handleTriggerProbeTest}
              onOpenSettings={() => setActiveTab('settings')}
              onOpenAddNode={handleOpenAddNode}
              onDownloadScript={handleDownloadScript}
            />
          )}

          {activeTab === 'nodes' && (
            <NodesView
              nodes={nodes}
              histories={histories}
              selectedNodeId={selectedNodeId}
              onSelectNode={(id) => {
                setSelectedNodeId(id);
                setActiveTab('overview');
              }}
              onOpenAddNode={handleOpenAddNode}
              onDeleteNode={handleDeleteNode}
              onDownloadScript={handleDownloadScript}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              probeConfig={probeConfig}
              isDark={isDark}
              onToggleTheme={applyTheme}
              onConfigSaved={setProbeConfig}
              onTriggerTest={handleTriggerProbeTest}
              authStatus={auth.status}
              authFetch={auth.authFetch}
              onOpenAuth={(hint) => openAuthModal(hint)}
              onLogout={auth.logout}
              onChangePassword={auth.changePassword}
            />
          )}
        </main>
      )}

      {/* Mobile Fixed Bottom Thumb-Zone Navigation */}
      {!isPrivateLocked && (
        <nav
          className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200/80 bg-white/92 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#0B0F17]/92 md:hidden pb-safe"
          aria-label="底部导航"
        >
          <div className="grid grid-cols-3 h-14 items-center">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveTab(item.key)}
                  className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
                    active
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <Icon className="h-[19px] w-[19px]" strokeWidth={active ? 2.2 : 1.8} />
                  <span className="text-[10px] font-medium whitespace-nowrap">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      <AddNodeModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onCreated={(node) => setSelectedNodeId(node.id)}
        authFetch={auth.authFetch}
        downloadAgentScript={auth.downloadAgentScript}
        onRequireAuth={(hint) => {
          setAddModalOpen(false);
          openAuthModal(hint, () => setAddModalOpen(true));
        }}
      />

      <AuthModal
        open={authModalOpen}
        status={auth.status}
        hint={authHint}
        onClose={() => {
          setAuthModalOpen(false);
          setAuthHint(null);
          pendingActionRef.current = null;
        }}
        onLogin={auth.login}
        onSetup={auth.setup}
        onSuccess={handleAuthSuccess}
      />

      <OfflineIndicator />
    </div>
  );
}
