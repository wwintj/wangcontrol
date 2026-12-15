import { AppSettings, RelayEntry } from '../types';
import { getEnabledRelays, normalizeRelayKey } from './relayClient';

export const PAIRING_URI_PREFIX = 'wangcontrol-pair://v1#';

export interface MobilePairingPayload {
  v: 1;
  /** Enabled relays: [url, secret, name?] */
  r: Array<[string, string, string?]>;
  /** Optional E2EE Vault sync passphrase */
  p?: string;
  /** Optional default device access secret */
  d?: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const clean = b64u.trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function buildMobilePairingUri(opts: {
  settings: AppSettings;
  vaultPassphrase?: string;
  includePassphrase?: boolean;
  includeDefaultSecret?: boolean;
  /** When true and vaultPassphrase is included, pack at most 2 bootstrap relays so QR stays sparse and scans instantly (E2EE Vault pulls the rest automatically). */
  compactForQr?: boolean;
}): string {
  const enabled = getEnabledRelays(opts.settings);
  const hasVaultPass = Boolean(
    opts.includePassphrase && opts.vaultPassphrase && opts.vaultPassphrase.trim().length >= 4
  );
  const selected = opts.compactForQr && hasVaultPass && enabled.length > 2 ? enabled.slice(0, 2) : enabled;
  const r: Array<[string, string, string?]> = selected.map((ep) =>
    !opts.compactForQr && ep.name && ep.name.trim()
      ? [ep.url.trim(), ep.secret.trim(), ep.name.trim()]
      : [ep.url.trim(), ep.secret.trim()]
  );
  const payload: MobilePairingPayload = { v: 1, r };
  if (hasVaultPass && opts.vaultPassphrase) {
    payload.p = opts.vaultPassphrase.trim();
  }
  if (opts.includeDefaultSecret && opts.settings.defaultAccessSecret.trim()) {
    payload.d = opts.settings.defaultAccessSecret.trim();
  }
  const encoded = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${PAIRING_URI_PREFIX}${encoded}`;
}

export function parseMobilePairingUri(raw: string): {
  ok: boolean;
  payload?: MobilePairingPayload;
  error?: string;
} {
  const text = (raw || '').trim();
  if (!text) {
    return { ok: false, error: '配对码内容为空' };
  }
  let encoded = text;
  if (text.startsWith(PAIRING_URI_PREFIX)) {
    encoded = text.slice(PAIRING_URI_PREFIX.length);
  } else if (text.startsWith('wangcontrol-pair://')) {
    const hashIdx = text.indexOf('#');
    if (hashIdx < 0) return { ok: false, error: '配对码格式不受支持' };
    encoded = text.slice(hashIdx + 1);
  }
  try {
    const jsonStr = new TextDecoder().decode(base64UrlToBytes(encoded));
    const parsed = JSON.parse(jsonStr) as Partial<MobilePairingPayload>;
    if (parsed.v !== 1 || !Array.isArray(parsed.r)) {
      return { ok: false, error: '配对码版本或结构无效' };
    }
    const validRelays: Array<[string, string, string?]> = [];
    for (const item of parsed.r) {
      if (!Array.isArray(item) || typeof item[0] !== 'string' || !item[0].trim()) continue;
      const url = item[0].trim();
      const secret = typeof item[1] === 'string' ? item[1].trim() : '';
      const name = typeof item[2] === 'string' && item[2].trim() ? item[2].trim() : undefined;
      validRelays.push(name ? [url, secret, name] : [url, secret]);
    }
    if (validRelays.length === 0 && !parsed.p && !parsed.d) {
      return { ok: false, error: '配对码中未包含任何中转节点或同步信息' };
    }
    return {
      ok: true,
      payload: {
        v: 1,
        r: validRelays,
        p: typeof parsed.p === 'string' && parsed.p.trim() ? parsed.p.trim() : undefined,
        d: typeof parsed.d === 'string' && parsed.d.trim() ? parsed.d.trim() : undefined,
      },
    };
  } catch {
    return { ok: false, error: '无法解析配对二维码，请确认扫描的是 WANG Control 配对码' };
  }
}

export function mergePairingIntoSettings(prev: AppSettings, payload: MobilePairingPayload): AppSettings {
  const existingRelays: RelayEntry[] = Array.isArray(prev.relays) ? [...prev.relays] : [];
  const byKey = new Map<string, number>();
  existingRelays.forEach((r, idx) => {
    const k = normalizeRelayKey(r.url);
    if (k) byKey.set(k, idx);
  });

  for (const [url, secret, name] of payload.r) {
    const key = normalizeRelayKey(url);
    if (!key) continue;
    const existIdx = byKey.get(key);
    if (existIdx !== undefined) {
      existingRelays[existIdx] = {
        ...existingRelays[existIdx],
        url,
        secret: secret || existingRelays[existIdx].secret,
        name: name || existingRelays[existIdx].name,
        enabled: true,
      };
    } else {
      byKey.set(key, existingRelays.length);
      existingRelays.push({
        id: `relay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: name || url.replace(/^https?:\/\//i, '').replace(/^wss?:\/\//i, '').split(':')[0] || '中转 VPS',
        url,
        secret,
        enabled: true,
      });
    }
  }

  const primary = existingRelays.find((r) => r.enabled) || existingRelays[0];
  return {
    ...prev,
    relays: existingRelays,
    relayUrl: primary ? primary.url : prev.relayUrl,
    relaySecret: primary ? primary.secret : prev.relaySecret,
    defaultAccessSecret:
      payload.d && !prev.defaultAccessSecret.trim() ? payload.d : prev.defaultAccessSecret,
  };
}
