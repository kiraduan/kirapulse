import { KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { AuthStatus } from '../types/monitor';

interface AuthModalProps {
  open: boolean;
  inline?: boolean;
  status: AuthStatus;
  hint?: string | null;
  onClose?: () => void;
  onLogin: (user: string, password: string) => Promise<AuthStatus>;
  onSetup: (user: string, password: string) => Promise<AuthStatus>;
  onSuccess?: () => void;
}

export function AuthModal({
  open,
  inline = false,
  status,
  hint,
  onClose,
  onLogin,
  onSetup,
  onSuccess,
}: AuthModalProps) {
  const isSetup = status.needsSetup;
  const [user, setUser] = useState(status.adminUser || 'admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUser(status.adminUser || 'admin');
    setError(null);
    setPassword('');
    setConfirmPassword('');
  }, [open, isSetup, status.adminUser]);

  if (!open && !inline) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedUser = user.trim() || 'admin';
    if (!password) {
      setError('请输入管理员密码');
      return;
    }
    if (isSetup) {
      if (password.length < 6) {
        setError('密码长度至少需要 6 个字符');
        return;
      }
      if (password !== confirmPassword) {
        setError('两次输入的密码不一致');
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      if (isSetup) {
        await onSetup(trimmedUser, password);
      } else {
        await onLogin(trimmedUser, password);
      }
      setPassword('');
      setConfirmPassword('');
      onSuccess?.();
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const card = (
    <div
      className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#111827]"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400">
            {isSetup ? <ShieldCheck className="h-5 w-5" /> : <Lock className="h-5 w-5" />}
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isSetup ? '初始化管理员账号' : '管理员登录'}
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              {hint
                ? hint
                : isSetup
                ? '首次部署请设置管理员账号与密码，用于保护节点添加、删除、脚本下载和探测配置。'
                : inline
                ? '当前面板已开启私有访问模式，请先登录管理员账号查看监控数据。'
                : '登录后可执行添加节点、删除节点、下载上报脚本和修改探测目标等操作。'}
            </p>
          </div>
        </div>
        {!inline && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 min-h-[36px] min-w-[36px] flex items-center justify-center"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            管理员用户名
          </label>
          <input
            type="text"
            value={user}
            onChange={(e) => setUser(e.target.value)}
            autoComplete="username"
            maxLength={40}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            {isSetup ? '设置密码（至少 6 位）' : '管理员密码'}
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={isSetup ? 'new-password' : 'current-password'}
            placeholder={isSetup ? '输入不少于 6 位的强密码' : '输入管理员密码'}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            autoFocus
          />
        </div>

        {isSetup && (
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              确认密码
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="再次输入密码"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        )}

        {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

        <div className="flex items-center justify-end gap-2.5 pt-1">
          {!inline && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 min-h-[40px]"
            >
              取消
            </button>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-60 transition-colors min-h-[40px] flex-1 sm:flex-initial"
          >
            <KeyRound className="h-4 w-4" />
            {submitting
              ? isSetup
                ? '保存中...'
                : '登录中...'
              : isSetup
              ? '设置并登录'
              : '登录'}
          </button>
        </div>

        <p className="text-[11px] text-slate-400 dark:text-slate-500 leading-relaxed">
          登录状态仅保留在当前页面内存中，刷新或关闭标签页后需重新登录。也可在部署环境变量中设置
          ADMIN_USER / ADMIN_PASSWORD 托管账号。
        </p>
      </form>
    </div>
  );

  if (inline) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center px-4 py-10">{card}</div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
    >
      {card}
    </div>
  );
}
