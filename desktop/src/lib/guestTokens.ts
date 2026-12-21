import { RelayEntry } from '../types';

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
