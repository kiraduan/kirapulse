import { Check, Copy, Download, Terminal, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { NodeInfo } from '../types/monitor';

interface AddNodeModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (node: NodeInfo) => void;
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  downloadAgentScript: (nodeId: string) => Promise<boolean>;
  onRequireAuth: (hint?: string) => void;
}

function buildOneLineInstallCmd(origin: string, nodeId: string, token: string): string {
  const endpoint = `${origin.replace(/\/$/, '')}/api/nodes/${nodeId}/metrics`;
  return `cat <<'EOF' > /tmp/pulsenode-${nodeId}.sh && bash /tmp/pulsenode-${nodeId}.sh
#!/usr/bin/env bash
ENDPOINT="${endpoint}"
TOKEN="${token}"
INTERVAL=60
read_cpu() { awk '/^cpu / {print $2+$3+$4+$5+$6+$7+$8, $5+$6}' /proc/stat; }
read_net() { awk -F'[: ]+' 'NR>2 && $2!="lo" && $2!~/^docker/ && $2!~/^veth/ {rx+=$3; tx+=$11} END {print rx+0, tx+0}' /proc/net/dev; }
tcp_ping() {
  local s e; s=$(date +%s%3N)
  if timeout 2 bash -c "exec 3<>/dev/tcp/\${1}/\${2}" 2>/dev/null; then
    exec 3>&- 2>/dev/null || true; e=$(date +%s%3N); echo $((e - s))
  else echo "null"; fi
}
echo "[星脉监控] 已启动节点上报 -> $ENDPOINT"
read -r PT PI <<< "$(read_cpu)"; read -r PR PX <<< "$(read_net)"; PTS=$(date +%s)
while true; do
  sleep "$INTERVAL"; NTS=$(date +%s); DT=$((NTS - PTS)); [ "$DT" -lt 1 ] && DT=1
  read -r CT CI <<< "$(read_cpu)"; DTT=$((CT - PT)); DII=$((CI - PI))
  CPU=$([ "$DTT" -gt 0 ] && awk -v t="$DTT" -v i="$DII" 'BEGIN {printf "%.1f",(1-i/t)*100}' || echo "0.0")
  PT=$CT; PI=$CI
  read -r CR CX <<< "$(read_net)"
  RXB=$(( (CR >= PR ? CR - PR : 0) / DT )); TXB=$(( (CX >= PX ? CX - PX : 0) / DT ))
  PR=$CR; PX=$CX; PTS=$NTS
  read -r MT MU ST SU <<< "$(awk '/MemTotal:/{t=$2}/MemAvailable:/{a=$2}/SwapTotal:/{st=$2}/SwapFree:/{sf=$2} END{printf "%d %d %d %d",t*1024,(t-a)*1024,st*1024,(st-sf)*1024}' /proc/meminfo)"
  MP=$(awk -v u="$MU" -v t="$MT" 'BEGIN {printf "%.1f",(t>0?u/t*100:0)}')
  SP=$(awk -v u="$SU" -v t="$ST" 'BEGIN {printf "%.1f",(t>0?u/t*100:0)}')
  read -r DKT DKU <<< "$(df -B1 / | awk 'NR==2{print $2,$3}')"
  DKP=$(awk -v u="$DKU" -v t="$DKT" 'BEGIN {printf "%.1f",(t>0?u/t*100:0)}')
  read -r L1 L5 L15 _ < /proc/loadavg
  UP=$(awk '{print int($1)}' /proc/uptime); HN=$(hostname); AR=$(uname -m); OS=$(uname -sr); CO=$(nproc 2>/dev/null || echo 1)
  CTM=$(tcp_ping www.189.cn 443); CUM=$(tcp_ping www.10010.com 443); CMM=$(tcp_ping www.10086.cn 443)
  BODY="{\\"hostname\\":\\"\${HN}\\",\\"os\\":\\"\${OS}\\",\\"arch\\":\\"\${AR}\\",\\"cpuCores\\":\${CO},\\"cpuPct\\":\${CPU},\\"memPct\\":\${MP},\\"memUsedBytes\\":\${MU},\\"memTotalBytes\\":\${MT},\\"swapPct\\":\${SP},\\"swapUsedBytes\\":\${SU},\\"swapTotalBytes\\":\${ST},\\"diskPct\\":\${DKP},\\"diskUsedBytes\\":\${DKU},\\"diskTotalBytes\\":\${DKT},\\"netRxBps\\":\${RXB},\\"netTxBps\\":\${TXB},\\"netRxTotal\\":\${CR},\\"netTxTotal\\":\${CX},\\"load1\\":\${L1},\\"load5\\":\${L5},\\"load15\\":\${L15},\\"uptimeSec\\":\${UP},\\"ctMs\\":\${CTM},\\"cuMs\\":\${CUM},\\"cmMs\\":\${CMM}}"
  curl -fsS -m 5 -X POST "$ENDPOINT" -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN" -d "$BODY" >/dev/null || echo "[星脉监控] 上报失败，下周期重试"
done
EOF`;
}

export function AddNodeModal({
  open,
  onClose,
  onCreated,
  authFetch,
  downloadAgentScript,
  onRequireAuth,
}: AddNodeModalProps) {
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [provider, setProvider] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ node: NodeInfo; token: string } | null>(null);
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const resetAndClose = () => {
    setName('');
    setRegion('');
    setProvider('');
    setError(null);
    setCreated(null);
    setCopied(false);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写节点名称');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await authFetch('/api/nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          region: region.trim() || '自定义地域',
          provider: provider.trim() || 'Linux VPS',
        }),
      });
      if (res.status === 401) {
        onRequireAuth('登录管理员账号后即可添加远端节点');
        return;
      }
      const data = (await res.json()) as { node?: NodeInfo; token?: string; error?: string };
      if (!res.ok || !data.node || !data.token) {
        setError(data.error || '创建失败，请重试');
        return;
      }
      setCreated({ node: data.node, token: data.token });
      onCreated(data.node);
    } catch {
      setError('网络请求失败，请检查连接');
    } finally {
      setSubmitting(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const cmd = created ? buildOneLineInstallCmd(origin, created.node.id, created.token) : '';

  const handleDownload = async () => {
    if (!created || downloading) return;
    setDownloading(true);
    try {
      const ok = await downloadAgentScript(created.node.id);
      if (!ok) onRequireAuth('请重新登录管理员账号后下载脚本');
    } catch {
      setError('下载脚本失败，请重试');
    } finally {
      setDownloading(false);
    }
  };

  const copyCommand = async () => {
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
      onClick={resetAndClose}
    >
      <div
        className="w-full max-w-lg rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-[#111827] max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-700 sm:hidden" />
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {created ? '节点已创建，部署上报脚本' : '添加远端服务器节点'}
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {created
                ? '在目标 Linux 服务器粘贴以下命令，或下载脚本上传运行，即可实时上报系统负载与三网延迟。'
                : '创建后会生成专属令牌与一键上报脚本，无需安装复杂代理。'}
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 min-h-[36px] min-w-[36px] flex items-center justify-center"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!created ? (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                节点名称 *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：香港 CN2 GIA"
                maxLength={48}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                autoFocus
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  所在地域
                </label>
                <input
                  type="text"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  placeholder="例如：中国香港 / 东京"
                  maxLength={40}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  服务商 / 备注
                </label>
                <input
                  type="text"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                  placeholder="例如：阿里云 / Vultr"
                  maxLength={40}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            {error && (
              <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={resetAndClose}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 min-h-[40px]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-60 transition-colors min-h-[40px]"
              >
                {submitting ? '创建中...' : '创建并生成脚本'}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-5 space-y-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/70">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1">
                <span>节点 ID</span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100">{created.node.id}</span>
              </div>
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span>上报令牌</span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100 truncate max-w-[220px]">
                  {created.token}
                </span>
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                <Terminal className="h-3.5 w-3.5" />
                一键启动命令 (Linux Bash)
              </div>
              <div className="relative rounded-lg border border-slate-200 bg-slate-950 p-3 pr-12 text-xs text-slate-100 font-mono-num break-all dark:border-slate-800">
                {cmd}
                <button
                  type="button"
                  onClick={() => void copyCommand()}
                  className="absolute right-2 top-2 rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                  aria-label="复制命令"
                >
                  {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                disabled={downloading}
                onClick={() => void handleDownload()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 min-h-[40px]"
              >
                <Download className="h-3.5 w-3.5" />
                {downloading ? '下载中...' : '下载脚本文件'}
              </button>
              <button
                type="button"
                onClick={resetAndClose}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 min-h-[40px]"
              >
                完成
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
