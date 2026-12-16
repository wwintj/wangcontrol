import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  Calendar,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  Cpu,
  HardDrive,
  Info,
  MemoryStick,
  Network,
  RefreshCw,
  Server,
  Settings,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { SysStats, TrafficConfigUpdate } from '../lib/protocol';
import { TransportKind } from '../lib/connection';
import {
  billingModeLabel,
  formatBytesShort,
  formatCycleRangeShort,
  formatDayShort,
  meterTone,
} from '../lib/trafficFormat';
import { TrafficSettingsModal } from './TrafficSettingsModal';
import {
  extractKiwiDcBadge,
  fetchKiwiLiveInfo,
  formatKiwiResetDate,
  getActiveVpsBinding,
  getCachedKiwiLiveInfo,
  KiwiLiveInfo,
  VPS_PROVIDERS_CHANGED_EVENT,
} from '../lib/vpsProvider';

interface ServerMonitorProps {
  visible: boolean;
  connected: boolean;
  deviceId: string;
  deviceName: string;
  agentVersion?: string;
  transport?: TransportKind;
  activeRelayName?: string;
  latency: number | null;
  latencyHistory: number[];
  fetchSysStats: () => Promise<{ ok: boolean; stats?: SysStats; error?: string; unsupported?: boolean }>;
  onUpdateTrafficConfig?: (
    cfg: TrafficConfigUpdate
  ) => Promise<{ ok: boolean; stats?: SysStats; error?: string }>;
  onOpenTraffic?: () => void;
  onOpenTerminal: () => void;
  onRequestUpgrade?: () => void;
  onOpenVpsPanel?: () => void;
}

interface NetPoint {
  tx: number; // bytes/s
  rx: number; // bytes/s
}

const MAX_HISTORY = 45;

function formatRateShort(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(bps < 10 * 1024 ? 1 : 0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatCpuFreq(mhz?: number): string {
  if (!mhz || !Number.isFinite(mhz) || mhz <= 0) return '';
  if (mhz >= 1000) return `${(mhz / 1000).toFixed(2)} GHz`;
  return `${Math.round(mhz)} MHz`;
}

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '--';
  const days = Math.floor(sec / 86400);
  const hrs = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days} 天 ${hrs} 小时`;
  if (hrs > 0) return `${hrs} 小时 ${mins} 分`;
  return `${Math.max(1, mins)} 分钟`;
}

export const ServerMonitor: React.FC<ServerMonitorProps> = ({
  visible,
  connected,
  deviceId,
  deviceName,
  agentVersion,
  transport,
  activeRelayName,
  latency,
  latencyHistory,
  fetchSysStats,
  onUpdateTrafficConfig,
  onOpenTraffic,
  onOpenTerminal,
  onRequestUpgrade,
  onOpenVpsPanel,
}) => {
  const [kiwiInfo, setKiwiInfo] = useState<KiwiLiveInfo | null>(() => {
    const b = getActiveVpsBinding(deviceId);
    return b ? getCachedKiwiLiveInfo(b.veid) : null;
  });
  const [hasKiwiBinding, setHasKiwiBinding] = useState<boolean>(() => Boolean(getActiveVpsBinding(deviceId)));
  const [stats, setStats] = useState<SysStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [unsupported, setUnsupported] = useState(false);
  const [selectedNic, setSelectedNic] = useState<string>('');
  const [showVirtualNics, setShowVirtualNics] = useState(false);
  const [showVirtualDisks, setShowVirtualDisks] = useState(false);
  const [procSort, setProcSort] = useState<'cpu' | 'mem'>('cpu');
  const [copiedIP, setCopiedIP] = useState(false);
  const [netHistoryByNic, setNetHistoryByNic] = useState<Record<string, NetPoint[]>>({});
  const [showTrafficModal, setShowTrafficModal] = useState(false);
  const [mini7HoverIdx, setMini7HoverIdx] = useState<number | null>(null);
  const [specTip, setSpecTip] = useState<{ kind: 'cpu' | 'mem'; seq: number } | null>(null);
  const inFlightRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const specTipTimerRef = useRef<number | null>(null);
  const specGridWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (specTipTimerRef.current) window.clearTimeout(specTipTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!visible) {
      setSpecTip(null);
      if (specTipTimerRef.current) {
        window.clearTimeout(specTipTimerRef.current);
        specTipTimerRef.current = null;
      }
    }
  }, [visible, deviceId]);

  useEffect(() => {
    if (!specTip) return;
    const onPointerDown = (e: PointerEvent) => {
      if (specGridWrapRef.current && specGridWrapRef.current.contains(e.target as Node)) {
        return;
      }
      setSpecTip(null);
      if (specTipTimerRef.current) {
        window.clearTimeout(specTipTimerRef.current);
        specTipTimerRef.current = null;
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [specTip]);

  const closeSpecTip = () => {
    setSpecTip(null);
    if (specTipTimerRef.current) {
      window.clearTimeout(specTipTimerRef.current);
      specTipTimerRef.current = null;
    }
  };

  const toggleSpecTip = (kind: 'cpu' | 'mem', e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!stats) return;
    if (specTip && specTip.kind === kind) {
      closeSpecTip();
      return;
    }
    if (specTipTimerRef.current) window.clearTimeout(specTipTimerRef.current);
    setSpecTip((prev) => ({ kind, seq: (prev?.seq || 0) + 1 }));
    specTipTimerRef.current = window.setTimeout(() => {
      setSpecTip(null);
      specTipTimerRef.current = null;
    }, 4000);
  };

  // Poll live telemetry every 2s ONLY when this monitor view is visible and connected
  useEffect(() => {
    if (!visible || !connected) return;
    let cancelled = false;

    const pollOnce = async () => {
      if (inFlightRef.current || cancelled) return;
      inFlightRef.current = true;
      setLoading((prev) => (stats ? prev : true));
      try {
        const res = await fetchSysStats();
        if (cancelled) return;
        if (res.ok && res.stats) {
          const s = res.stats;
          setStats(s);
          setUnsupported(false);
          setErrorMsg('');
          if (s.net_interfaces && s.net_interfaces.length > 0) {
            setSelectedNic((cur) => {
              if (cur && s.net_interfaces!.some((n) => n.name === cur)) return cur;
              const preferred = s.net_interfaces!.find((n) => !n.virtual);
              return preferred ? preferred.name : s.net_interfaces![0].name;
            });
            setNetHistoryByNic((prev) => {
              const next: Record<string, NetPoint[]> = { ...prev };
              for (const iface of s.net_interfaces!) {
                const arr = [...(next[iface.name] || []), { tx: iface.tx_bytes_rate || 0, rx: iface.rx_bytes_rate || 0 }];
                next[iface.name] = arr.length > MAX_HISTORY ? arr.slice(-MAX_HISTORY) : arr;
              }
              return next;
            });
          }
        } else if (res.unsupported) {
          setUnsupported(true);
          setErrorMsg(res.error || '');
        } else if (res.error) {
          setErrorMsg(res.error);
        }
      } finally {
        inFlightRef.current = false;
        if (!cancelled) setLoading(false);
      }
    };

    void pollOnce();
    const timer = window.setInterval(() => {
      if (!unsupported) void pollOnce();
    }, 2000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [visible, connected, fetchSysStats, unsupported]);

  // Sync optional BandwagonHost KiwiVM official billing & status (cached 2m TTL)
  useEffect(() => {
    let active = true;
    const syncKiwi = () => {
      const b = getActiveVpsBinding(deviceId);
      setHasKiwiBinding(Boolean(b));
      if (!b) {
        setKiwiInfo(null);
        return;
      }
      const cached = getCachedKiwiLiveInfo(b.veid);
      if (cached) setKiwiInfo(cached);
      if (!visible) return;
      void fetchKiwiLiveInfo(b, { force: false }).then((res) => {
        if (active && res.ok && res.info) setKiwiInfo(res.info);
      });
    };
    syncKiwi();
    window.addEventListener(VPS_PROVIDERS_CHANGED_EVENT, syncKiwi);
    const timer = visible ? window.setInterval(syncKiwi, 120_000) : null;
    return () => {
      active = false;
      window.removeEventListener(VPS_PROVIDERS_CHANGED_EVENT, syncKiwi);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [deviceId, visible]);

  const { realNics, virtualNicCount, visibleNics, selectNicOptions } = useMemo(() => {
    const all = stats?.net_interfaces || [];
    const real = all.filter((n) => !n.virtual);
    const vCount = all.length - real.length;
    const vis = showVirtualNics || real.length === 0 ? all : real;
    const sel =
      selectedNic && !vis.some((n) => n.name === selectedNic)
        ? [...vis, ...all.filter((n) => n.name === selectedNic)]
        : vis;
    return { realNics: real, virtualNicCount: vCount, visibleNics: vis, selectNicOptions: sel };
  }, [stats, showVirtualNics, selectedNic]);

  const activeNic = useMemo(() => {
    const list = stats?.net_interfaces || [];
    if (list.length === 0) return null;
    return list.find((n) => n.name === selectedNic) || realNics[0] || list[0];
  }, [stats, selectedNic, realNics]);

  const { virtualDiskCount, visibleDisks } = useMemo(() => {
    const all = stats?.disks || [];
    const real = all.filter((d) => !d.virtual);
    const vCount = all.length - real.length;
    const vis = showVirtualDisks || real.length === 0 ? all : real;
    return { virtualDiskCount: vCount, visibleDisks: vis };
  }, [stats, showVirtualDisks]);

  const memAvail = stats
    ? stats.mem_avail > 0
      ? stats.mem_avail
      : Math.max(0, stats.mem_total - stats.mem_used)
    : 0;
  const swapAvail =
    stats && stats.swap_total > 0 ? Math.max(0, stats.swap_total - stats.swap_used) : 0;

  const activeNetSeries = useMemo(() => {
    if (!activeNic) return [];
    return netHistoryByNic[activeNic.name] || [];
  }, [activeNic, netHistoryByNic]);

  const netPeak = useMemo(() => {
    let peak = 1024; // minimum 1 KB/s scale
    for (const p of activeNetSeries) {
      if (p.tx > peak) peak = p.tx;
      if (p.rx > peak) peak = p.rx;
    }
    return peak;
  }, [activeNetSeries]);

  const latencyStats = useMemo(() => {
    if (latencyHistory.length === 0) {
      return { min: latency ?? 0, avg: latency ?? 0, max: Math.max(latency ?? 0, 50) };
    }
    let min = latencyHistory[0];
    let max = latencyHistory[0];
    let sum = 0;
    for (const v of latencyHistory) {
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
    return {
      min,
      avg: Math.round(sum / latencyHistory.length),
      max: Math.max(max, 20),
    };
  }, [latencyHistory, latency]);

  const sortedProcesses = useMemo(() => {
    const list = [...(stats?.processes || [])];
    list.sort((a, b) => {
      if (procSort === 'mem') {
        if (b.mem_bytes !== a.mem_bytes) return b.mem_bytes - a.mem_bytes;
        return b.cpu_pct - a.cpu_pct;
      }
      if (b.cpu_pct !== a.cpu_pct) return b.cpu_pct - a.cpu_pct;
      return b.mem_bytes - a.mem_bytes;
    });
    return list.slice(0, 10);
  }, [stats, procSort]);

  const displayIP = stats?.public_ip || stats?.primary_ips?.[0] || activeNic?.ips?.[0] || '';
  const traffic = stats?.traffic;

  const recentDays7 = useMemo(() => {
    const arr = traffic?.recent_days || [];
    return arr.slice(-7);
  }, [traffic]);

  const recent7Peak = useMemo(() => {
    let peak = 1024;
    for (const d of recentDays7) {
      if (d.tx_bytes > peak) peak = d.tx_bytes;
      if (d.rx_bytes > peak) peak = d.rx_bytes;
    }
    return peak;
  }, [recentDays7]);

  const trafficBootNic = useMemo(() => {
    const list = stats?.net_interfaces || [];
    if (list.length === 0) return null;
    if (traffic?.interface) {
      const matched = list.find((n) => n.name === traffic.interface);
      if (matched) return matched;
    }
    return realNics[0] || activeNic || list[0];
  }, [stats, traffic, realNics, activeNic]);

  const handleCopyIP = async () => {
    if (!displayIP) return;
    try {
      if (window.wangcontrol?.writeClipboard) {
        await window.wangcontrol.writeClipboard(displayIP);
      } else {
        await navigator.clipboard.writeText(displayIP);
      }
      setCopiedIP(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedIP(false), 1800);
    } catch {
      // ignore
    }
  };

  const routeLabel =
    transport === 'LAN'
      ? '局域网直连'
      : transport === 'Direct'
      ? '公网直连'
      : transport === 'IPv6'
      ? 'IPv6 直连'
      : transport === 'P2P'
      ? 'P2P 直连'
      : activeRelayName
      ? `中转 ${activeRelayName}`
      : '中转 VPS';

  if (unsupported) {
    return (
      <div className="srv-monitor-root">
        <div className="srv-upgrade-card">
          <div className="srv-upgrade-icon">
            <Activity size={24} color="#60a5fa" />
          </div>
          <div className="srv-upgrade-title">升级被控端即可开启实时服务器监控</div>
          <div className="srv-upgrade-desc">
            主机「{deviceName}」当前运行被控端 {agentVersion ? `v${agentVersion}` : '较旧版本'}，暂不支持实时采集硬件与系统监控。
            一键远程升级到最新版后，即可实时查看 CPU 型号、操作系统、内存/交换、流量波形、延迟与 Top 进程。
          </div>
          <div className="srv-upgrade-actions">
            {onRequestUpgrade && (
              <button type="button" className="btn btn-primary" onClick={onRequestUpgrade}>
                <ArrowUpCircle size={14} />
                立即一键远程升级
              </button>
            )}
            <button type="button" className="btn" onClick={onOpenTerminal}>
              <TerminalIcon size={14} />
              先进入 Root 终端
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="srv-monitor-root">
      <div className="srv-monitor-inner">
        {/* Top System Hardware & OS Spec Card */}
        <section className="srv-spec-card">
          <div className={`srv-spec-top ${displayIP ? 'has-ip' : 'no-ip'}`}>
            <div className="srv-spec-primary">
              <span className="srv-host-icon">
                <Server size={16} color="#60a5fa" />
              </span>
              <span className="srv-hostname">{stats?.hostname || deviceName}</span>
              {stats?.os_pretty && (
                <span className="badge badge-blue srv-os-badge" title={stats.os_pretty}>
                  {stats.os_pretty}
                </span>
              )}
            </div>

            <div className="srv-spec-meta">
              {stats?.kernel && (
                <span className="badge badge-muted srv-mono-badge srv-kernel-badge" title={`Linux 内核 ${stats.kernel}`}>
                  Kernel {stats.kernel}
                </span>
              )}
              {stats?.arch && <span className="badge badge-muted srv-arch-badge">{stats.arch}</span>}
            </div>

            {displayIP && (
              <button
                type="button"
                className={`btn btn-sm srv-ip-btn ${copiedIP ? 'copied' : ''}`}
                onClick={() => void handleCopyIP()}
                title="点击复制服务器 IP 地址"
              >
                <span className="srv-ip-text">{displayIP}</span>
                {copiedIP ? <Check size={12} color="#34d399" /> : <Copy size={12} />}
              </button>
            )}

            <button type="button" className="btn btn-sm btn-primary srv-term-btn" onClick={onOpenTerminal}>
              <TerminalIcon size={12} />
              <span>打开终端</span>
            </button>
          </div>

          <div className="srv-spec-grid-wrap" ref={specGridWrapRef}>
            {specTip && stats && (
              <div
                key={`${specTip.kind}-${specTip.seq}`}
                className={`srv-spec-tip ${specTip.kind === 'mem' ? 'is-mem' : 'is-cpu'}`}
                role="status"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="srv-spec-tip-head">
                  <span className="srv-spec-tip-title">
                    {specTip.kind === 'cpu' ? 'CPU 完整规格' : '内存与交换完整规格'}
                  </span>
                  <span className="srv-spec-tip-ttl srv-num">4s 自动关闭</span>
                </div>
                {specTip.kind === 'cpu' ? (
                  <div className="srv-spec-tip-body srv-num">
                    <div className="srv-spec-tip-main">{stats.cpu_model || '--'}</div>
                    <div className="srv-spec-tip-sub">
                      {[
                        `核心：${stats.cpu_cores || 1} vCPU`,
                        stats.cpu_mhz ? `主频：${formatCpuFreq(stats.cpu_mhz)}` : '',
                        stats.cpu_cache ? `缓存：${stats.cpu_cache}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                ) : (
                  <div className="srv-spec-tip-body srv-num">
                    <div className="srv-spec-tip-line">
                      物理内存：总计 <strong>{formatBytesShort(stats.mem_total)}</strong> · 已用{' '}
                      {formatBytesShort(stats.mem_used)} · 剩余{' '}
                      <strong className="srv-spec-tip-good">{formatBytesShort(memAvail)}</strong>
                    </div>
                    <div className="srv-spec-tip-sub">
                      {stats.swap_total > 0 ? (
                        <>
                          Swap 交换：总计 <strong>{formatBytesShort(stats.swap_total)}</strong> · 已用{' '}
                          {formatBytesShort(stats.swap_used)} · 剩余 {formatBytesShort(swapAvail)}
                        </>
                      ) : (
                        'Swap 交换：未启用'
                      )}
                    </div>
                  </div>
                )}
                <div className="srv-spec-tip-bar">
                  <div className="srv-spec-tip-bar-fill" />
                </div>
              </div>
            )}

            <div className="srv-spec-grid" onClick={() => { if (specTip) closeSpecTip(); }}>
              <div
                className={`srv-spec-cell is-interactive ${specTip?.kind === 'cpu' ? 'is-tip-open' : ''}`}
                onClick={(e) => toggleSpecTip('cpu', e)}
              >
                <span className="srv-spec-label">
                  <Cpu size={12} />
                  <span>CPU 型号</span>
                  {stats && (
                    <button
                      type="button"
                      className={`srv-info-btn ${specTip?.kind === 'cpu' ? 'active' : ''}`}
                      onClick={(e) => toggleSpecTip('cpu', e)}
                      aria-label="查看完整 CPU 规格"
                      title="点击查看完整 CPU 规格"
                    >
                      <Info size={10} />
                    </button>
                  )}
                </span>
                <span
                  className="srv-spec-val"
                  title={
                    stats
                      ? [
                          stats.cpu_model || '--',
                          `${stats.cpu_cores || 1} vCPU`,
                          stats.cpu_mhz ? `${stats.cpu_mhz.toFixed(1)} MHz` : '',
                          stats.cpu_cache ? `缓存 ${stats.cpu_cache}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : ''
                  }
                >
                  {stats ? stats.cpu_model || '--' : '读取中...'}
                </span>
                {stats && (
                  <span className="srv-spec-sub srv-num">
                    {[
                      `${stats.cpu_cores || 1} vCPU`,
                      formatCpuFreq(stats.cpu_mhz),
                      stats.cpu_cache ? `缓存 ${stats.cpu_cache}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </div>
              <div
                className={`srv-spec-cell is-interactive ${specTip?.kind === 'mem' ? 'is-tip-open' : ''}`}
                onClick={(e) => toggleSpecTip('mem', e)}
              >
                <span className="srv-spec-label">
                  <MemoryStick size={12} />
                  <span>内存 / 交换规格</span>
                  {stats && (
                    <button
                      type="button"
                      className={`srv-info-btn ${specTip?.kind === 'mem' ? 'active' : ''}`}
                      onClick={(e) => toggleSpecTip('mem', e)}
                      aria-label="查看完整内存与交换规格"
                      title="点击查看完整内存与交换规格"
                    >
                      <Info size={10} />
                    </button>
                  )}
                </span>
                <span className="srv-spec-val srv-num">
                  {stats
                    ? `${formatBytesShort(stats.mem_total)}${
                        stats.swap_total > 0 ? ` · Swap ${formatBytesShort(stats.swap_total)}` : ' · 未启 Swap'
                      }`
                    : '读取中...'}
                </span>
                {stats && (
                  <span className="srv-spec-sub srv-num">
                    内存剩 {formatBytesShort(memAvail)}
                    {stats.swap_total > 0 ? ` · Swap 剩 ${formatBytesShort(swapAvail)}` : ''}
                  </span>
                )}
              </div>
              <div className="srv-spec-cell">
                <span className="srv-spec-label">
                  <Activity size={12} />
                  持续运行
                </span>
                <span className="srv-spec-val srv-num">
                  {stats ? formatUptime(stats.uptime_sec) : '--'}
                </span>
              </div>
              <div className="srv-spec-cell">
                <span className="srv-spec-label">
                  <RefreshCw size={11} className={loading ? 'spin' : ''} />
                  平均负载 (1 / 5 / 15m)
                </span>
                <span className="srv-spec-val srv-num">
                  {stats
                    ? `${stats.load1.toFixed(2)}  ·  ${stats.load5.toFixed(2)}  ·  ${stats.load15.toFixed(2)}`
                    : '--'}
                </span>
              </div>
            </div>
          </div>
        </section>

        {errorMsg && !stats && (
          <div className="modal-feedback err" style={{ marginTop: 0 }}>
            获取系统监控失败：{errorMsg}
          </div>
        )}

        {/* Main 2-Column Telemetry Grid */}
        <div className="srv-grid">
          {/* Left Column: Meters + Network Chart + Latency Chart */}
          <div className="srv-col">
            {/* CPU / Memory / Swap Live Bars */}
            <section className="srv-card">
              <div className="srv-card-head">
                <span className="srv-card-title">实时资源占用</span>
                <span className="srv-card-sub">每 2 秒刷新</span>
              </div>
              <div className="srv-meters">
                <div className="srv-meter-block">
                  <div className="srv-meter-row">
                    <span className="srv-meter-label">CPU</span>
                    <div className="srv-meter-track">
                      <div
                        className={`srv-meter-fill ${meterTone(stats?.cpu_pct || 0)}`}
                        style={{ width: `${Math.min(100, Math.max(0, stats?.cpu_pct || 0))}%` }}
                      />
                    </div>
                    <span className="srv-meter-pct srv-num">
                      {stats ? `${stats.cpu_pct.toFixed(1)}%` : '--%'}
                    </span>
                  </div>
                  {stats?.cpu_breakdown && (() => {
                    const bd = stats.cpu_breakdown;
                    const ioTone = bd.iowait >= 25 ? 'crit' : bd.iowait >= 10 ? 'warn' : '';
                    const stTone = bd.steal >= 15 ? 'crit' : bd.steal >= 5 ? 'warn' : '';
                    return (
                      <div className="srv-cpu-breakdown srv-num">
                        <div className="srv-cpu-bd-item" title="用户态 CPU 占比 (user)">
                          <span className="k">用户</span>
                          <span className="v">{bd.user.toFixed(1)}%</span>
                        </div>
                        <div className="srv-cpu-bd-item" title="内核系统态 CPU 占比 (system)">
                          <span className="k">系统</span>
                          <span className="v">{bd.system.toFixed(1)}%</span>
                        </div>
                        <div className={`srv-cpu-bd-item ${ioTone}`} title="磁盘 / IO 等待占比 (iowait)，偏高说明磁盘 IO 瓶颈">
                          <span className="k">IO 等待</span>
                          <span className="v">{bd.iowait.toFixed(1)}%</span>
                        </div>
                        <div className={`srv-cpu-bd-item ${stTone}`} title="宿主机虚拟化抢占占比 (steal)，偏高说明母鸡超售">
                          <span className="k">抢占</span>
                          <span className="v">{bd.steal.toFixed(1)}%</span>
                        </div>
                        <div className="srv-cpu-bd-item idle" title="空闲 CPU 占比 (idle)">
                          <span className="k">空闲</span>
                          <span className="v">{bd.idle.toFixed(1)}%</span>
                        </div>
                        <div className="srv-cpu-bd-item" title="低优先级进程占比 (nice)">
                          <span className="k">Nice</span>
                          <span className="v">{bd.nice.toFixed(1)}%</span>
                        </div>
                        <div className="srv-cpu-bd-item" title="硬件中断占比 (irq)">
                          <span className="k">硬中断</span>
                          <span className="v">{bd.irq.toFixed(1)}%</span>
                        </div>
                        <div className="srv-cpu-bd-item" title="软件中断占比 (softirq)">
                          <span className="k">软中断</span>
                          <span className="v">{bd.softirq.toFixed(1)}%</span>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div className="srv-meter-block">
                  <div className="srv-meter-row">
                    <span className="srv-meter-label">内存</span>
                    <div className="srv-meter-track">
                      <div
                        className={`srv-meter-fill ${meterTone(stats?.mem_pct || 0)}`}
                        style={{ width: `${Math.min(100, Math.max(0, stats?.mem_pct || 0))}%` }}
                      />
                    </div>
                    <span className="srv-meter-pct srv-num">
                      {stats ? `${stats.mem_pct.toFixed(1)}%` : '--%'}
                    </span>
                  </div>
                  {stats && (
                    <div className="srv-meter-detail srv-num">
                      <span>
                        已用 {formatBytesShort(stats.mem_used)} / 共 {formatBytesShort(stats.mem_total)}
                      </span>
                      <span className="srv-meter-free">剩余 {formatBytesShort(memAvail)}</span>
                    </div>
                  )}
                </div>

                <div className="srv-meter-block">
                  <div className="srv-meter-row">
                    <span className="srv-meter-label">交换</span>
                    <div className="srv-meter-track">
                      <div
                        className={`srv-meter-fill ${meterTone(stats?.swap_pct || 0)}`}
                        style={{ width: `${Math.min(100, Math.max(0, stats?.swap_pct || 0))}%` }}
                      />
                    </div>
                    <span className="srv-meter-pct srv-num">
                      {stats ? (stats.swap_total > 0 ? `${stats.swap_pct.toFixed(1)}%` : '未启用') : '--%'}
                    </span>
                  </div>
                  {stats && stats.swap_total > 0 && (
                    <div className="srv-meter-detail srv-num">
                      <span>
                        已用 {formatBytesShort(stats.swap_used)} / 共 {formatBytesShort(stats.swap_total)}
                      </span>
                      <span className="srv-meter-free">剩余 {formatBytesShort(swapAvail)}</span>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Real-time Network Traffic Chart */}
            <section className="srv-card">
              <div className="srv-card-head">
                <div className="srv-net-rates srv-num">
                  <span className="srv-rate-tx" title="实时上传速率">
                    <ArrowUp size={12} />
                    {formatRateShort(activeNic?.tx_bytes_rate || 0)}
                  </span>
                  <span className="srv-rate-rx" title="实时下载速率">
                    <ArrowDown size={12} />
                    {formatRateShort(activeNic?.rx_bytes_rate || 0)}
                  </span>
                </div>
                {selectNicOptions.length > 0 && (
                  <select
                    className="select-sm srv-nic-select"
                    value={activeNic?.name || ''}
                    onChange={(e) => setSelectedNic(e.target.value)}
                    title="切换监控网卡"
                  >
                    {selectNicOptions.map((n) => (
                      <option key={n.name} value={n.name}>
                        {n.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="srv-chart-box">
                <div className="srv-chart-yaxis srv-num">
                  <span>{formatRateShort(netPeak)}</span>
                  <span>{formatRateShort(netPeak / 2)}</span>
                  <span>0</span>
                </div>
                <svg className="srv-chart-svg" viewBox="0 0 270 76" preserveAspectRatio="none">
                  <line x1="0" y1="19" x2="270" y2="19" className="srv-grid-line" />
                  <line x1="0" y1="38" x2="270" y2="38" className="srv-grid-line" />
                  <line x1="0" y1="57" x2="270" y2="57" className="srv-grid-line" />
                  {activeNetSeries.map((pt, i) => {
                    const slotW = 270 / MAX_HISTORY;
                    const x = (MAX_HISTORY - activeNetSeries.length + i) * slotW;
                    const txH = Math.max(pt.tx > 0 ? 1.5 : 0, (pt.tx / netPeak) * 72);
                    const rxH = Math.max(pt.rx > 0 ? 1.5 : 0, (pt.rx / netPeak) * 72);
                    return (
                      <g key={i}>
                        {rxH > 0 && (
                          <rect
                            x={x + 0.5}
                            y={75 - rxH}
                            width={Math.max(1.5, slotW - 1.2)}
                            height={rxH}
                            className="srv-bar-rx"
                            rx="1"
                          />
                        )}
                        {txH > 0 && (
                          <rect
                            x={x + 0.5}
                            y={75 - txH}
                            width={Math.max(1.5, slotW - 1.2)}
                            height={txH}
                            className="srv-bar-tx"
                            rx="1"
                          />
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>

              {activeNic && (
                <div className="srv-card-foot srv-num">
                  <span>
                    <Network size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
                    累计 ↑ {formatBytesShort(activeNic.tx_bytes)} · ↓ {formatBytesShort(activeNic.rx_bytes)}
                  </span>
                  {activeNic.ips && activeNic.ips[0] && <span>{activeNic.ips[0]}</span>}
                </div>
              )}

              {stats?.tcp && (
                <div className="srv-tcp-strip srv-num">
                  <div className="srv-tcp-cell ok" title="ESTABLISHED 当前已建立的活跃 TCP 连接">
                    <span className="k">TCP 活跃</span>
                    <span className="v">{stats.tcp.established}</span>
                  </div>
                  <div
                    className={`srv-tcp-cell ${
                      stats.tcp.time_wait >= 2000 ? 'crit' : stats.tcp.time_wait >= 500 ? 'warn' : ''
                    }`}
                    title="TIME_WAIT 等待回收的 TCP 连接"
                  >
                    <span className="k">TIME_WAIT</span>
                    <span className="v">{stats.tcp.time_wait}</span>
                  </div>
                  <div className="srv-tcp-cell" title="LISTEN 正在监听的 TCP 端口">
                    <span className="k">监听</span>
                    <span className="v">{stats.tcp.listen}</span>
                  </div>
                  <div
                    className="srv-tcp-cell"
                    title={`TCP 总连接数（含其他状态 ${stats.tcp.other}）`}
                  >
                    <span className="k">总连接</span>
                    <span className="v">{stats.tcp.total}</span>
                  </div>
                </div>
              )}

              {visibleNics.length > 0 && (
                <div className="srv-sub-section">
                  <div className="srv-sub-head">
                    <span className="srv-sub-title srv-num">
                      全部网络接口（{visibleNics.length}）
                    </span>
                    {virtualNicCount > 0 && (
                      <button
                        type="button"
                        className={`srv-mini-toggle ${showVirtualNics ? 'active' : ''}`}
                        onClick={() => setShowVirtualNics((v) => !v)}
                        title="按需展开或隐藏回环 (lo) 与容器虚拟网卡 (veth / br-*)"
                      >
                        {showVirtualNics ? '隐藏虚拟/回环' : `虚拟/回环 (+${virtualNicCount})`}
                      </button>
                    )}
                  </div>
                  <div className="srv-table-wrap">
                    <table className="srv-table srv-nic-table">
                      <thead>
                        <tr>
                          <th>接口</th>
                          <th style={{ width: 74, textAlign: 'right' }}>发送</th>
                          <th style={{ width: 74, textAlign: 'right' }}>接收</th>
                          <th style={{ width: 68, textAlign: 'right' }}>累计 ↑</th>
                          <th style={{ width: 68, textAlign: 'right' }}>累计 ↓</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleNics.map((n) => {
                          const isSelected = activeNic?.name === n.name;
                          return (
                            <tr
                              key={n.name}
                              className={`srv-nic-row ${isSelected ? 'active' : ''}`}
                              onClick={() => setSelectedNic(n.name)}
                              title={`点击切换实时波形 · ${n.name}${n.ips?.[0] ? ` (${n.ips.join(', ')})` : ''}${n.link_mbps ? ` · ${n.link_mbps} Mbps` : ''}`}
                            >
                              <td className="srv-nic-name-cell">
                                <div className="srv-nic-name-line">
                                  <span className="srv-nic-name">{n.name}</span>
                                  {n.virtual && <span className="srv-tiny-tag">虚拟</span>}
                                </div>
                                {n.ips && n.ips[0] && (
                                  <div className="srv-nic-ip srv-num">{n.ips[0]}</div>
                                )}
                              </td>
                              <td className="srv-num srv-nic-tx" style={{ textAlign: 'right' }}>
                                {formatRateShort(n.tx_bytes_rate)}
                              </td>
                              <td className="srv-num srv-nic-rx" style={{ textAlign: 'right' }}>
                                {formatRateShort(n.rx_bytes_rate)}
                              </td>
                              <td className="srv-num" style={{ textAlign: 'right' }}>
                                {formatBytesShort(n.tx_bytes)}
                              </td>
                              <td className="srv-num" style={{ textAlign: 'right' }}>
                                {formatBytesShort(n.rx_bytes)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>

            {/* Real-time Ping Latency Chart */}
            <section className="srv-card">
              <div className="srv-card-head">
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                  <span className="srv-ping-now srv-num">
                    {latency !== null ? `${latency} ms` : '-- ms'}
                  </span>
                  <span className="srv-card-sub">{routeLabel}</span>
                </div>
                <span className="srv-card-sub srv-num">
                  低 {latencyStats.min} · 均 {latencyStats.avg} · 高 {latencyStats.max} ms
                </span>
              </div>

              <div className="srv-chart-box">
                <div className="srv-chart-yaxis srv-num">
                  <span>{latencyStats.max}ms</span>
                  <span>{Math.round(latencyStats.max / 2)}ms</span>
                  <span>0</span>
                </div>
                <svg className="srv-chart-svg" viewBox="0 0 270 76" preserveAspectRatio="none">
                  <line x1="0" y1="19" x2="270" y2="19" className="srv-grid-line" />
                  <line x1="0" y1="38" x2="270" y2="38" className="srv-grid-line" />
                  <line x1="0" y1="57" x2="270" y2="57" className="srv-grid-line" />
                  {latencyHistory.slice(-MAX_HISTORY).map((ms, i, arr) => {
                    const slotW = 270 / MAX_HISTORY;
                    const x = (MAX_HISTORY - arr.length + i) * slotW;
                    const h = Math.max(2, (ms / latencyStats.max) * 72);
                    return (
                      <rect
                        key={i}
                        x={x + 0.5}
                        y={75 - h}
                        width={Math.max(1.5, slotW - 1.2)}
                        height={h}
                        className="srv-bar-ping"
                        rx="1"
                      />
                    );
                  })}
                </svg>
              </div>
            </section>

            {/* Monthly Billing-Cycle Traffic Accounting Card */}
            <section className="srv-card srv-traffic-card">
              <div className="srv-card-head">
                <div className="srv-traffic-head-left">
                  <span className="srv-card-title">
                    <Calendar size={12} style={{ verticalAlign: -1, marginRight: 5 }} />
                    流量统计
                  </span>
                  {traffic && (
                    <span
                      className="badge badge-muted srv-num srv-traffic-range"
                      title={`账单重置日：每月 ${traffic.config.reset_day || 1} 号${
                        (traffic.config.reset_day || 1) === 1 ? '（自然月）' : ''
                      } · 下次重置：${traffic.cycle_end}`}
                    >
                      {formatCycleRangeShort(traffic.cycle_start, traffic.cycle_end)} · 剩 {traffic.days_left} 天
                    </span>
                  )}
                </div>
                <div className="srv-traffic-head-right">
                  {traffic?.interface && (
                    <span className="srv-card-sub srv-mono-nic" title={`统计网卡：${traffic.interface}`}>
                      {traffic.interface}
                    </span>
                  )}
                  {traffic && onUpdateTrafficConfig && (
                    <button
                      type="button"
                      className="btn btn-sm srv-traffic-cfg-btn"
                      onClick={() => setShowTrafficModal(true)}
                      title="配置流量重置日、月流量限额、搬瓦工 KiwiVM API 与初始校准"
                    >
                      <Settings size={11} />
                      <span>设置</span>
                    </button>
                  )}
                  {hasKiwiBinding && onOpenVpsPanel && (
                    <button
                      type="button"
                      className="btn btn-sm srv-kiwi-panel-btn"
                      onClick={onOpenVpsPanel}
                      title="打开搬瓦工 KiwiVM 控制面板（实时状态、电源救援、快照与切换机房）"
                    >
                      <Cloud size={11} />
                      <span>KiwiVM</span>
                    </button>
                  )}
                </div>
              </div>

              {kiwiInfo && (() => {
                const reset = formatKiwiResetDate(kiwiInfo.nextResetTs);
                return (
                  <div className="srv-kiwi-strip srv-num">
                    <div className="srv-kiwi-strip-head">
                      <div className="srv-kiwi-strip-tags">
                        <span className="badge badge-blue">搬瓦工官方计费</span>
                        {kiwiInfo.nodeDatacenter && (
                          <span className="badge badge-muted" title={kiwiInfo.nodeDatacenter}>
                            {extractKiwiDcBadge(kiwiInfo.nodeDatacenter, kiwiInfo.nodeLocation)}
                          </span>
                        )}
                        {kiwiInfo.monthlyMultiplier !== 1 && (
                          <span className="badge badge-amber">{kiwiInfo.monthlyMultiplier}x 倍率</span>
                        )}
                        {kiwiInfo.suspended && <span className="badge badge-red">已暂停</span>}
                        {kiwiInfo.isCpuThrottled && <span className="badge badge-amber">CPU 限速</span>}
                      </div>
                      <span className="srv-kiwi-strip-reset">
                        重置 {reset.dateStr} · 剩 {reset.daysLeft} 天
                      </span>
                    </div>
                    <div className="srv-meter-track" style={{ height: 6, margin: '6px 0 5px' }}>
                      <div
                        className={`srv-meter-fill ${meterTone(kiwiInfo.usedPct)}`}
                        style={{ width: `${Math.min(100, Math.max(0, kiwiInfo.usedPct))}%` }}
                      />
                    </div>
                    <div className="srv-traffic-quota-meta">
                      <span>
                        官方已用 <strong>{formatBytesShort(kiwiInfo.usedBytes)}</strong> /{' '}
                        {formatBytesShort(kiwiInfo.quotaBytes)}
                      </span>
                      <span className={`srv-traffic-pct ${meterTone(kiwiInfo.usedPct)}`}>
                        {kiwiInfo.usedPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                );
              })()}

              {traffic ? (
                <>
                  <div className="srv-traffic-grid srv-num">
                    <div className="srv-traffic-metric">
                      <span className="srv-traffic-label tx">
                        <ArrowUp size={11} />
                        本周期出站
                      </span>
                      <span className="srv-traffic-val tx">{formatBytesShort(traffic.cycle.tx_bytes)}</span>
                    </div>
                    <div className="srv-traffic-metric">
                      <span className="srv-traffic-label rx">
                        <ArrowDown size={11} />
                        本周期入站
                      </span>
                      <span className="srv-traffic-val rx">{formatBytesShort(traffic.cycle.rx_bytes)}</span>
                    </div>
                    <div className="srv-traffic-metric">
                      <span className="srv-traffic-label total">
                        {billingModeLabel(traffic.config.billing_mode)}
                      </span>
                      <span className="srv-traffic-val total">{formatBytesShort(traffic.billed_bytes)}</span>
                    </div>
                  </div>

                  {traffic.config.quota_bytes && traffic.config.quota_bytes > 0 ? (
                    <div className="srv-traffic-quota">
                      <div className="srv-meter-track">
                        <div
                          className={`srv-meter-fill ${meterTone(traffic.used_pct)}`}
                          style={{ width: `${Math.min(100, Math.max(0, traffic.used_pct))}%` }}
                        />
                      </div>
                      <div className="srv-traffic-quota-meta srv-num">
                        <span>
                          已用 {formatBytesShort(traffic.billed_bytes)} / {formatBytesShort(traffic.config.quota_bytes)}
                        </span>
                        <span className={`srv-traffic-pct ${meterTone(traffic.used_pct)}`}>
                          {traffic.used_pct.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  ) : null}

                  {(() => {
                    const daysElapsed =
                      traffic.days_elapsed && traffic.days_elapsed > 0 ? traffic.days_elapsed : 1;
                    const cycleTotalDays =
                      traffic.cycle_total_days && traffic.cycle_total_days > 0
                        ? traffic.cycle_total_days
                        : Math.max(daysElapsed + traffic.days_left, 30);
                    const dailyAvg =
                      traffic.daily_avg_bytes !== undefined
                        ? traffic.daily_avg_bytes
                        : Math.round(traffic.billed_bytes / daysElapsed);
                    const projected =
                      traffic.projected_bytes !== undefined
                        ? traffic.projected_bytes
                        : Math.round(dailyAvg * cycleTotalDays);
                    const quotaBytes = traffic.config.quota_bytes || 0;
                    const overProjected = quotaBytes > 0 && projected > quotaBytes;
                    return (
                      <div className="srv-traffic-forecast srv-num">
                        <span>
                          日均 <strong>{formatBytesShort(dailyAvg)}</strong>/天
                          <span className="srv-traffic-forecast-muted">
                            （已过 {daysElapsed}/{cycleTotalDays} 天）
                          </span>
                        </span>
                        <span className={overProjected ? 'srv-forecast-warn' : ''}>
                          预计本周期 <strong>{formatBytesShort(projected)}</strong>
                          {overProjected && <span className="srv-forecast-pill">预计超额</span>}
                        </span>
                      </div>
                    );
                  })()}

                  {recentDays7.length > 0 && (
                    <div
                      className="srv-traffic-mini7"
                      onMouseLeave={() => setMini7HoverIdx(null)}
                    >
                      <div className="srv-traffic-mini7-head srv-num">
                        {mini7HoverIdx !== null && recentDays7[mini7HoverIdx] ? (
                          <>
                            <span className="srv-mini7-date">
                              {formatDayShort(recentDays7[mini7HoverIdx].date)} · 合计{' '}
                              <strong>
                                {formatBytesShort(
                                  recentDays7[mini7HoverIdx].tx_bytes + recentDays7[mini7HoverIdx].rx_bytes
                                )}
                              </strong>
                            </span>
                            <span className="srv-mini7-vals">
                              <span className="tx">↑ {formatBytesShort(recentDays7[mini7HoverIdx].tx_bytes)}</span>
                              <span className="sep">·</span>
                              <span className="rx">↓ {formatBytesShort(recentDays7[mini7HoverIdx].rx_bytes)}</span>
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="srv-mini7-label">近 7 天趋势</span>
                            <span className="srv-mini7-legend">
                              <i className="dot tx" />
                              出站
                              <i className="dot rx" />
                              入站
                            </span>
                          </>
                        )}
                      </div>
                      <div className="srv-traffic-mini7-bars">
                        {recentDays7.map((d, idx) => {
                          const txPct =
                            d.tx_bytes > 0 ? Math.max(8, Math.round((d.tx_bytes / recent7Peak) * 100)) : 0;
                          const rxPct =
                            d.rx_bytes > 0 ? Math.max(8, Math.round((d.rx_bytes / recent7Peak) * 100)) : 0;
                          const active = mini7HoverIdx === idx;
                          return (
                            <button
                              key={d.date}
                              type="button"
                              className={`srv-mini7-col ${active ? 'active' : ''}`}
                              onMouseEnter={() => setMini7HoverIdx(idx)}
                              onClick={() => onOpenTraffic?.()}
                              title={`${d.date} · ↑ ${formatBytesShort(d.tx_bytes)} · ↓ ${formatBytesShort(d.rx_bytes)}（点击查看完整流量报表）`}
                            >
                              <div className="srv-mini7-pair">
                                <span
                                  className="srv-mini7-bar tx"
                                  style={{ height: `${txPct}%` }}
                                />
                                <span
                                  className="srv-mini7-bar rx"
                                  style={{ height: `${rxPct}%` }}
                                />
                              </div>
                              <span className="srv-mini7-tick srv-num">{formatDayShort(d.date)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="srv-card-foot srv-num srv-traffic-foot">
                    <span>
                      今日 ↑ {formatBytesShort(traffic.today.tx_bytes)} · ↓ {formatBytesShort(traffic.today.rx_bytes)}
                    </span>
                    <span>
                      {traffic.prev_cycle.rx_bytes + traffic.prev_cycle.tx_bytes > 0
                        ? `上周期 ↑ ${formatBytesShort(traffic.prev_cycle.tx_bytes)} · ↓ ${formatBytesShort(traffic.prev_cycle.rx_bytes)}`
                        : `重置日：每月 ${traffic.config.reset_day || 1} 号${(traffic.config.reset_day || 1) === 1 ? '（自然月）' : ''}`}
                    </span>
                  </div>

                  {traffic.year && (
                    <button
                      type="button"
                      className={`srv-traffic-annual srv-num ${onOpenTraffic ? 'clickable' : ''}`}
                      onClick={() => onOpenTraffic?.()}
                      title={
                        traffic.prev_year && traffic.prev_year.rx_bytes + traffic.prev_year.tx_bytes > 0
                          ? `去年累计：↑ ${formatBytesShort(traffic.prev_year.tx_bytes)} · ↓ ${formatBytesShort(traffic.prev_year.rx_bytes)} · 点击查看 24小时/30天/全年 完整报表`
                          : `${traffic.year_label || new Date().getFullYear()} 全年累计（重启/升级不丢，按「${billingModeLabel(traffic.config.billing_mode)}」计算合计）· 点击查看完整报表`
                      }
                    >
                      <span className="srv-traffic-annual-tag">
                        {traffic.year_label || new Date().getFullYear()} 年度
                      </span>
                      <div className="srv-traffic-annual-vals">
                        <span className="tx">↑ {formatBytesShort(traffic.year.tx_bytes)}</span>
                        <span className="sep">·</span>
                        <span className="rx">↓ {formatBytesShort(traffic.year.rx_bytes)}</span>
                        <span className="sep">·</span>
                        <span className="total">
                          合计 {formatBytesShort(traffic.year_billed_bytes ?? traffic.year.rx_bytes + traffic.year.tx_bytes)}
                        </span>
                      </div>
                      {onOpenTraffic && (
                        <span className="srv-traffic-annual-more">
                          完整报表
                          <ChevronRight size={12} />
                        </span>
                      )}
                    </button>
                  )}
                </>
              ) : (
                <div className="srv-traffic-upgrade-hint">
                  <span>升级被控端后即可开启抗重启月度流量统计、自定义重置日与限额预警。</span>
                  {onRequestUpgrade && (
                    <button type="button" className="btn btn-sm btn-primary" onClick={onRequestUpgrade}>
                      <ArrowUpCircle size={12} />
                      升级被控端
                    </button>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Top Processes + Disk Partitions */}
          <div className="srv-col">
            {/* Top Processes Table */}
            <section className="srv-card">
              <div className="srv-card-head">
                <span className="srv-card-title">实时进程 TOP 10</span>
                <div className="srv-sort-seg">
                  <button
                    type="button"
                    className={`srv-sort-btn ${procSort === 'cpu' ? 'active' : ''}`}
                    onClick={() => setProcSort('cpu')}
                  >
                    按 CPU
                  </button>
                  <button
                    type="button"
                    className={`srv-sort-btn ${procSort === 'mem' ? 'active' : ''}`}
                    onClick={() => setProcSort('mem')}
                  >
                    按内存
                  </button>
                </div>
              </div>

              <div className="srv-table-wrap">
                <table className="srv-table srv-proc-table">
                  <thead>
                    <tr>
                      <th style={{ width: 74 }}>内存</th>
                      <th style={{ width: 58 }}>CPU</th>
                      <th>命令</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedProcesses.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="srv-table-empty">
                          {loading ? '正在读取进程列表...' : '暂无活跃进程数据'}
                        </td>
                      </tr>
                    ) : (
                      sortedProcesses.map((p) => (
                        <tr key={p.pid} title={`PID ${p.pid} · ${p.cmd}`}>
                          <td className="srv-num srv-cell-mem">
                            <span
                              className="srv-cell-heat mem"
                              style={{ width: `${Math.min(100, p.mem_pct * 2)}%` }}
                            />
                            <span className="srv-cell-txt">{formatBytesShort(p.mem_bytes)}</span>
                          </td>
                          <td className="srv-num srv-cell-cpu">
                            <span
                              className="srv-cell-heat cpu"
                              style={{ width: `${Math.min(100, p.cpu_pct)}%` }}
                            />
                            <span className="srv-cell-txt">{p.cpu_pct.toFixed(1)}%</span>
                          </td>
                          <td className="srv-cell-cmd">
                            <span className="srv-proc-name">{p.name}</span>
                            {p.cmd && p.cmd !== p.name && (
                              <span className="srv-proc-args"> {p.cmd}</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Disk Mounts Table & Real-time Disk IO */}
            <section className="srv-card">
              <div className="srv-card-head srv-disk-head">
                <div className="srv-disk-head-left">
                  <span className="srv-card-title">
                    <HardDrive size={12} style={{ verticalAlign: -1, marginRight: 5 }} />
                    磁盘存储挂载
                  </span>
                  {stats?.disk_io && (
                    <div className="srv-disk-io-pills srv-num">
                      <span
                        className="srv-dio-read"
                        title={`整机磁盘实时读取 · 累计读 ${formatBytesShort(stats.disk_io.read_bytes || 0)}`}
                      >
                        读 {formatRateShort(stats.disk_io.read_bytes_rate)}
                      </span>
                      <span
                        className="srv-dio-write"
                        title={`整机磁盘实时写入 · 累计写 ${formatBytesShort(stats.disk_io.write_bytes || 0)}`}
                      >
                        写 {formatRateShort(stats.disk_io.write_bytes_rate)}
                      </span>
                    </div>
                  )}
                </div>
                <div className="srv-disk-head-right">
                  <span className="srv-card-sub srv-num">{visibleDisks.length} 个分区</span>
                  {virtualDiskCount > 0 && (
                    <button
                      type="button"
                      className={`srv-mini-toggle ${showVirtualDisks ? 'active' : ''}`}
                      onClick={() => setShowVirtualDisks((v) => !v)}
                      title="按需展开或隐藏 tmpfs / devtmpfs / Docker overlay 虚拟挂载"
                    >
                      {showVirtualDisks ? '隐藏虚拟' : `虚拟挂载 (+${virtualDiskCount})`}
                    </button>
                  )}
                </div>
              </div>

              <div className="srv-table-wrap">
                <table className="srv-table srv-disk-table">
                  <thead>
                    <tr>
                      <th>挂载点 / 设备</th>
                      <th style={{ width: 68, textAlign: 'right' }}>已用</th>
                      <th style={{ width: 68, textAlign: 'right' }}>可用</th>
                      <th style={{ width: 68, textAlign: 'right' }}>大小</th>
                      <th style={{ width: 84, textAlign: 'right' }}>占比</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDisks.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="srv-table-empty">
                          {loading ? '正在读取挂载分区...' : '暂无分区数据'}
                        </td>
                      </tr>
                    ) : (
                      visibleDisks.map((d) => {
                        const devMeta = [d.device, d.fs_type].filter(Boolean).join(' · ');
                        return (
                          <tr
                            key={`${d.mount}|${d.device || ''}`}
                            title={`${d.device || '--'} (${d.fs_type || '--'}) → ${d.mount}`}
                          >
                            <td className="srv-disk-path-cell">
                              <div className="srv-disk-mount-line">
                                <span className="srv-disk-mount">{d.mount}</span>
                                {d.virtual && <span className="srv-tiny-tag">虚拟</span>}
                              </div>
                              {devMeta && <div className="srv-disk-dev">{devMeta}</div>}
                            </td>
                            <td className="srv-num" style={{ textAlign: 'right' }}>
                              {formatBytesShort(d.used_bytes)}
                            </td>
                            <td className="srv-num srv-disk-avail" style={{ textAlign: 'right' }}>
                              {formatBytesShort(d.avail_bytes)}
                            </td>
                            <td className="srv-num" style={{ textAlign: 'right' }}>
                              {formatBytesShort(d.total_bytes)}
                            </td>
                            <td>
                              <div className="srv-disk-usage">
                                <div className="srv-disk-bar">
                                  <div
                                    className={`srv-meter-fill ${meterTone(d.used_pct)}`}
                                    style={{ width: `${Math.min(100, d.used_pct)}%` }}
                                  />
                                </div>
                                <span className="srv-disk-pct srv-num">{d.used_pct.toFixed(0)}%</span>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      </div>

      {onUpdateTrafficConfig && (
        <TrafficSettingsModal
          open={showTrafficModal}
          deviceId={deviceId}
          hostLabel={stats?.hostname || deviceName}
          traffic={traffic}
          interfaces={(realNics.length > 0 ? realNics : stats?.net_interfaces || []).map((n) => n.name)}
          bootNic={trafficBootNic}
          onClose={() => setShowTrafficModal(false)}
          onSave={onUpdateTrafficConfig}
          onSaved={(updatedStats) => {
            if (updatedStats) setStats(updatedStats);
          }}
          onOpenVpsPanel={onOpenVpsPanel}
        />
      )}
    </div>
  );
};
