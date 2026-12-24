import { DirectHostProbeResult, RelayEntry } from '../types';

export interface RelayGuestToken {
  id: string;
  token: string;
  label?: string;
  created_at: number;
  expires_at: number; // 0 = never expires (manual revoke)
  bound_device_id?: string;
  bound_device_name?: string;
  last_used_at?: number;
  online?: boolean;
}

export function relayToHttpBase(rawUrl: string): string {
  let u = rawUrl.trim().replace(/\/+$/, '');
  if (u.startsWith('wss://')) u = 'https://' + u.slice(6);
  else if (u.startsWith('ws://')) u = 'http://' + u.slice(5);
  else if (!u.startsWith('http://') && !u.startsWith('https://')) u = 'https://' + u;
  return u;
}

/** Returns true if a relay URL uses a raw IPv4/IPv6 host (avoids exposing personal domain names to guests). */
export function isIpOnlyRelayUrl(rawUrl: string): boolean {
  try {
    const httpUrl = relayToHttpBase(rawUrl);
    const host = new URL(httpUrl).hostname.replace(/^\[|\]$/g, '');
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
    if (host.includes(':')) return true;
    return false;
  } catch {
    return false;
  }
}

export async function listRelayGuestTokens(
  relay: Pick<RelayEntry, 'url' | 'secret'>
): Promise<{ ok: boolean; unsupported?: boolean; tokens: RelayGuestToken[]; error?: string }> {
  const base = relayToHttpBase(relay.url);
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`${base}/api/guest-tokens`, {
      method: 'GET',
      headers: {
        'X-Relay-Secret': relay.secret || '',
      },
      signal: ctrl.signal,
    });
    if (resp.status === 404 || resp.status === 405) {
      return {
        ok: false,
        unsupported: true,
        tokens: [],
        error: '该中转 VPS 尚未升级到支持访客隔离密钥的版本，请先在「设置 → 更新」一键升级该中转节点',
      };
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return {
        ok: false,
        tokens: [],
        error: txt.trim() || `HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as { ok?: boolean; guest_tokens?: RelayGuestToken[] };
    return {
      ok: true,
      tokens: Array.isArray(data.guest_tokens) ? data.guest_tokens : [],
    };
  } catch (err) {
    return {
      ok: false,
      tokens: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function createRelayGuestToken(
  relay: Pick<RelayEntry, 'url' | 'secret'>,
  opts: { label?: string; ttlHours: number }
): Promise<{ ok: boolean; unsupported?: boolean; token?: RelayGuestToken; error?: string }> {
  const base = relayToHttpBase(relay.url);
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`${base}/api/guest-tokens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Relay-Secret': relay.secret || '',
      },
      body: JSON.stringify({
        label: (opts.label || '').trim(),
        ttl_hours: opts.ttlHours,
      }),
      signal: ctrl.signal,
    });
    if (resp.status === 404 || resp.status === 405) {
      return {
        ok: false,
        unsupported: true,
        error: '该中转 VPS 尚未升级到支持访客隔离密钥的版本，请先在「设置 → 更新」一键升级该中转节点',
      };
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return {
        ok: false,
        error: txt.trim() || `HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as { ok?: boolean; guest_token?: RelayGuestToken };
    if (!data.ok || !data.guest_token) {
      return { ok: false, error: '中转返回数据无效' };
    }
    return { ok: true, token: data.guest_token };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function revokeRelayGuestToken(
  relay: Pick<RelayEntry, 'url' | 'secret'>,
  id: string
): Promise<{ ok: boolean; error?: string }> {
  const base = relayToHttpBase(relay.url);
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`${base}/api/guest-tokens?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: {
        'X-Relay-Secret': relay.secret || '',
      },
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return { ok: false, error: txt.trim() || `HTTP ${resp.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export function buildGuestShareInstructions(relayUrl: string, guestToken: string): string {
  return [
    '请在已安装的 WANG Control 被控端（安装向导）中填入以下 2 项并点击「安装 / 启动服务」：',
    `1. 中转 VPS 地址：${relayUrl.trim()}`,
    `2. 中转 VPS 密钥：${guestToken.trim()}`,
    '3. 连接密码：保持你电脑上自己生成的密码（或自定义一个），然后把该连接密码发给我即可。',
  ].join('\n');
}

export function formatNetProfileLabel(profile?: string): string {
  switch ((profile || '').trim().toLowerCase()) {
    case 'public_v4':
      return '公网 IPv4（可直连）';
    case 'public_v6':
      return '公网 IPv6（可直连）';
    case 'cgnat':
      return '运营级 NAT / 校园网（需中转）';
    case 'nat':
      return '内网 NAT（需中转或端口映射）';
    case 'lan_only':
      return '仅局域网';
    default:
      return '';
  }
}

/**
 * Parses pasted direct host text such as:
 * - "112.1.2.3:17890"
 * - "[2001:da8::1]:17890"
 * - "2001:da8::1"
 * - "http://ddns.example.com:17890/health"
 */
export function parseHostPortInput(raw: string, fallbackPort = 17890): { host: string; port: number; portParsed: boolean } {
  let s = (raw || '').trim();
  if (!s) return { host: '', port: fallbackPort, portParsed: false };
  s = s.replace(/^(https?|wss?):\/\//i, '').replace(/\/.*$/, '').trim();
  // Bracketed IPv6: [2001:db8::1]:17890 or [2001:db8::1]
  const v6Match = s.match(/^\[([^\]]+)\](?::(\d{1,5}))?$/);
  if (v6Match) {
    const p = v6Match[2] ? Number(v6Match[2]) : NaN;
    const validPort = Number.isInteger(p) && p > 0 && p <= 65535;
    return {
      host: v6Match[1].trim(),
      port: validPort ? p : fallbackPort,
      portParsed: validPort,
    };
  }
  // Bare IPv6 (multiple colons, no brackets)
  const colonCount = (s.match(/:/g) || []).length;
  if (colonCount > 1) {
    return { host: s, port: fallbackPort, portParsed: false };
  }
  // IPv4 or hostname with optional :port
  const hpMatch = s.match(/^([^:]+):(\d{1,5})$/);
  if (hpMatch) {
    const p = Number(hpMatch[2]);
    const validPort = Number.isInteger(p) && p > 0 && p <= 65535;
    return {
      host: hpMatch[1].trim(),
      port: validPort ? p : fallbackPort,
      portParsed: validPort,
    };
  }
  return { host: s, port: fallbackPort, portParsed: false };
}

export async function probeDirectHostHealth(
  rawHost: string,
  port = 17890,
  timeoutMs = 2600
): Promise<DirectHostProbeResult> {
  const parsed = parseHostPortInput(rawHost, port);
  const host = parsed.host.trim();
  const usePort = parsed.portParsed ? parsed.port : port || 17890;
  if (!host) {
    return { reachable: false, rttMs: null, error: '请输入 IP 或域名' };
  }
  if (window.wangcontrol?.probeDirectHost) {
    try {
      return await window.wangcontrol.probeDirectHost(host, usePort, timeoutMs);
    } catch (err) {
      return {
        reachable: false,
        rttMs: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  // Browser / Android fallback using fetch
  const urlHost = host.includes(':') ? `[${host}]` : host;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  const started = performance.now();
  try {
    const resp = await fetch(`http://${urlHost}:${usePort}/health`, {
      method: 'GET',
      signal: ctrl.signal,
    });
    const rttMs = Math.max(1, Math.round(performance.now() - started));
    if (!resp.ok) {
      return { reachable: false, rttMs, error: `HTTP ${resp.status}` };
    }
    const data = (await resp.json().catch(() => ({}))) as {
      name?: string;
      os?: string;
      arch?: string;
      version?: string;
      net_profile?: string;
      lan_port?: number;
    };
    return {
      reachable: true,
      rttMs,
      deviceName: typeof data.name === 'string' ? data.name : undefined,
      os: typeof data.os === 'string' ? data.os : undefined,
      arch: typeof data.arch === 'string' ? data.arch : undefined,
      version: typeof data.version === 'string' ? data.version : undefined,
      netProfile: typeof data.net_profile === 'string' ? data.net_profile : undefined,
      lanPort: typeof data.lan_port === 'number' ? data.lan_port : usePort,
    };
  } catch (err) {
    return {
      reachable: false,
      rttMs: null,
      error: err instanceof DOMException && err.name === 'AbortError' ? '连接超时' : err instanceof Error ? err.message : String(err),
    };
  } finally {
    window.clearTimeout(timer);
  }
}
