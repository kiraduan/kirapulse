import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthStatus } from '../types/monitor';

const DEFAULT_STATUS: AuthStatus = {
  authenticated: false,
  needsSetup: false,
  publicRead: true,
  adminUser: 'admin',
  user: null,
  source: 'none',
};

export function useAuth() {
  // Keep custom session tokens strictly in JS memory (never localStorage/sessionStorage).
  const [token, setToken] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;

  const [status, setStatus] = useState<AuthStatus>(DEFAULT_STATUS);
  const [loading, setLoading] = useState(true);

  const fetchStatus = useCallback(async (overrideToken?: string | null) => {
    const activeToken = overrideToken !== undefined ? overrideToken : tokenRef.current;
    try {
      const headers: Record<string, string> = {};
      if (activeToken) {
        headers.Authorization = `Bearer ${activeToken}`;
      }
      const res = await fetch('/api/auth/status', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as AuthStatus;
      setStatus(data);
      if (activeToken && !data.authenticated) {
        setToken(null);
        tokenRef.current = null;
      }
    } catch {
      // keep previous status when offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus(null);
  }, [fetchStatus]);

  const authFetch = useCallback(
    async (input: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers);
      const current = tokenRef.current;
      if (current && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${current}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401 && current) {
        // Session expired or invalidated
        setToken(null);
        tokenRef.current = null;
        setStatus((prev) => ({ ...prev, authenticated: false, user: null }));
      }
      return res;
    },
    []
  );

  const setup = useCallback(async (user: string, password: string) => {
    const res = await fetch('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, password }),
    });
    const data = (await res.json()) as { token?: string; status?: AuthStatus; error?: string };
    if (!res.ok || !data.token || !data.status) {
      throw new Error(data.error || '初始化失败，请检查输入');
    }
    setToken(data.token);
    tokenRef.current = data.token;
    setStatus(data.status);
    return data.status;
  }, []);

  const login = useCallback(async (user: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, password }),
    });
    const data = (await res.json()) as {
      token?: string;
      status?: AuthStatus;
      error?: string;
      needsSetup?: boolean;
    };
    if (data.needsSetup) {
      setStatus((prev) => ({ ...prev, needsSetup: true, authenticated: false, user: null }));
    }
    if (!res.ok || !data.token || !data.status) {
      throw new Error(data.error || '登录失败，请检查用户名和密码');
    }
    setToken(data.token);
    tokenRef.current = data.token;
    setStatus(data.status);
    return data.status;
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    tokenRef.current = null;
    setStatus((prev) => ({ ...prev, authenticated: false, user: null }));
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      const res = await authFetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '修改密码失败');
      }
    },
    [authFetch]
  );

  const downloadAgentScript = useCallback(
    async (nodeId: string): Promise<boolean> => {
      const res = await authFetch(`/api/nodes/${encodeURIComponent(nodeId)}/agent.sh`);
      if (res.status === 401) {
        return false;
      }
      if (!res.ok) {
        throw new Error('脚本下载失败');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pulsenode-${nodeId}.sh`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    },
    [authFetch]
  );

  return {
    status,
    token,
    loading,
    setup,
    login,
    logout,
    changePassword,
    authFetch,
    downloadAgentScript,
    refreshStatus: fetchStatus,
  };
}
