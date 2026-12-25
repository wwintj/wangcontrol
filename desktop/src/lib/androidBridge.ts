import { Capacitor, PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { DeviceInfo } from './protocol';
import { base64ToBytes, bytesToBase64 } from './protocol';
import {
  DirectHostProbeResult,
  LanHostProbeResult,
  LocalLanMediumInfo,
  MainEmbeddedWebState,
  MainTunnelEvent,
  MainWebuiAuthRequest,
  UpdateCheckResult,
} from '../types';

interface WangControlNativePlugin {
  getVersion(): Promise<{ version: string }>;
  getHostname(): Promise<{ hostname: string }>;
  discoverLAN(opts: {
    knownTargets?: Array<{ ip: string; port?: number }>;
  }): Promise<{ devices: DeviceInfo[]; subnets: string[] }>;
  probeLanHost(opts: {
    ip: string;
    port: number;
    timeoutMs: number;
  }): Promise<LanHostProbeResult>;
  probeDirectHost?(opts: {
    host: string;
    port: number;
    timeoutMs: number;
  }): Promise<DirectHostProbeResult>;
  getLanMedium(opts: { targetIp?: string }): Promise<LocalLanMediumInfo>;
  readClipboard(): Promise<{ text: string; image_base64?: string; image_mime?: string }>;
  writeClipboard(opts: { text?: string; image_base64?: string }): Promise<void>;
  dlOpen(opts: { fileName: string; subDir?: string }): Promise<{ ok: boolean; id?: number; path?: string; error?: string }>;
  dlWrite(opts: { id: number; dataBase64: string }): Promise<{ ok: boolean; error?: string }>;
  dlClose(opts: { id: number; abort?: boolean }): Promise<{ ok: boolean }>;
  dlMkdir(opts: { dirPath: string }): Promise<{ ok: boolean; error?: string }>;
  dlReveal(opts: { targetPath: string }): Promise<void>;
  tunnelListen(opts: {
    ruleId: string;
    target: string;
    preferredLocalPort?: number;
    proto?: 'http' | 'https' | 'tcp';
    rewriteHost?: boolean;
  }): Promise<{ ok: boolean; localPort?: number; error?: string }>;
  tunnelReady(opts: { streamId: number; ok: boolean }): Promise<void>;
  tunnelWrite(opts: { streamId: number; dataBase64: string }): Promise<void>;
  tunnelCloseStream(opts: { streamId: number }): Promise<void>;
  tunnelStop(opts: { ruleId: string }): Promise<{ ok: boolean }>;
  respondWebuiAuth(opts: {
    reqId: string;
    canceled?: boolean;
    username?: string;
    password?: string;
    remember?: boolean;
  }): Promise<{ ok: boolean }>;
  clearWebuiAuth(opts: { deviceId?: string; ruleId?: string; target?: string }): Promise<{ ok: boolean }>;
  embeddedWebSync(opts: {
    key: string;
    url: string;
    visible: boolean;
    left: number;
    top: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
  }): Promise<{ ok: boolean; error?: string }>;
  embeddedWebAction(opts: {
    key: string;
    action: 'back' | 'forward' | 'reload' | 'home' | 'hide' | 'destroy';
    url?: string;
  }): Promise<{ ok: boolean }>;
  openUrl(opts: { url: string }): Promise<{ ok: boolean; error?: string }>;
  vaultSecretSet(opts: { key: string; value: string }): Promise<{ ok: boolean; encrypted?: boolean; error?: string }>;
  vaultSecretGet(opts: { key: string }): Promise<{ value: string }>;
  vaultSecretDel(opts: { key: string }): Promise<{ ok: boolean; error?: string }>;
  kiwivmCall(opts: {
    veid: string;
    apiKey: string;
    endpoint: string;
    params?: Record<string, string>;
  }): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>;
  checkUpdate(opts: { repo?: string; token?: string }): Promise<UpdateCheckResult>;
  installUpdate(opts: {
    assetUrl: string;
    browserUrl: string;
    assetName: string;
    token?: string;
  }): Promise<{ ok: boolean; message: string }>;
  toggleFullscreen(): Promise<{ fullscreen: boolean }>;
  isFullscreen(): Promise<{ fullscreen: boolean }>;
  setOrientation(opts: { orientation: 'landscape' | 'portrait' | 'auto'; immersive?: boolean }): Promise<{ ok: boolean }>;
  addListener(
    eventName: 'networkChanged',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'fullscreenChanged',
    listenerFunc: (ev: { fullscreen: boolean }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'tunnelEvent',
    listenerFunc: (ev: {
      type: 'open' | 'data' | 'close';
      ruleId: string;
      streamId: number;
      target?: string;
      dataBase64?: string;
    }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'webuiAuthRequest',
    listenerFunc: (ev: MainWebuiAuthRequest) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'embeddedWebState',
    listenerFunc: (ev: MainEmbeddedWebState) => void
  ): Promise<PluginListenerHandle>;
}

const Native = registerPlugin<WangControlNativePlugin>('WangControlNative');

let initialized = false;

/**
 * Installs a drop-in `window.wangcontrol` bridge backed by our native Capacitor plugin
 * on BOTH Android (Java) and iOS (Swift). On Electron (macOS/Windows), `window.wangcontrol`
 * is already exposed by preload.ts and this function is a complete no-op.
 */
export function initMobileBridge(): void {
  if (initialized) return;
  if (window.wangcontrol) return;
  let nativePlatform: 'android' | 'ios' | '' = '';
  try {
    if (Capacitor.isNativePlatform()) {
      const p = Capacitor.getPlatform();
      if (p === 'android' || p === 'ios') {
        nativePlatform = p;
      }
    }
  } catch {
    return;
  }
  if (!nativePlatform) return;
  initialized = true;
  const isIOS = nativePlatform === 'ios';

  // Tag <html> synchronously before first React paint so iOS root viewport pinning CSS applies immediately
  try {
    document.documentElement.classList.add('platform-mobile', isIOS ? 'platform-ios' : 'platform-android');
    if (isIOS) {
      const snapRootToOrigin = () => {
        if (window.scrollX !== 0 || window.scrollY !== 0) {
          window.scrollTo(0, 0);
        }
        if (document.documentElement.scrollTop !== 0) document.documentElement.scrollTop = 0;
        if (document.body && document.body.scrollTop !== 0) document.body.scrollTop = 0;
      };
      window.addEventListener('scroll', snapRootToOrigin, { passive: true });
      window.addEventListener('focusout', () => {
        window.setTimeout(snapRootToOrigin, 60);
      });
    }
  } catch {
    // ignore
  }

  const networkListeners = new Set<() => void>();
  const fullscreenListeners = new Set<(isFs: boolean) => void>();
  const tunnelListeners = new Set<(ev: MainTunnelEvent) => void>();
  const webuiAuthListeners = new Set<(req: MainWebuiAuthRequest) => void>();
  const embeddedWebStateListeners = new Set<(ev: MainEmbeddedWebState) => void>();

  void Native.addListener('networkChanged', () => {
    networkListeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore
      }
    });
  });

  void Native.addListener('fullscreenChanged', (ev) => {
    const fs = Boolean(ev?.fullscreen);
    fullscreenListeners.forEach((fn) => {
      try {
        fn(fs);
      } catch {
        // ignore
      }
    });
  });

  void Native.addListener('tunnelEvent', (ev) => {
    const mapped: MainTunnelEvent = {
      type: ev.type,
      ruleId: ev.ruleId,
      streamId: ev.streamId,
      target: ev.target,
      binary: ev.dataBase64 ? base64ToBytes(ev.dataBase64) : undefined,
    };
    tunnelListeners.forEach((fn) => {
      try {
        fn(mapped);
      } catch {
        // ignore
      }
    });
  });

  void Native.addListener('webuiAuthRequest', (req) => {
    webuiAuthListeners.forEach((fn) => {
      try {
        fn(req);
      } catch {
        // ignore
      }
    });
  });

  void Native.addListener('embeddedWebState', (ev) => {
    embeddedWebStateListeners.forEach((fn) => {
      try {
        fn(ev);
      } catch {
        // ignore
      }
    });
  });

  // Note: `wsOpen` is intentionally omitted on Android & iOS so connection.ts uses the native
  // WebView WebSocket directly (avoiding JS<->Native base64 bridge overhead during 60fps video).
  window.wangcontrol = {
    platform: nativePlatform,
    getVersion: async () => {
      try {
        const res = await Native.getVersion();
        return res.version || '1.6.45';
      } catch {
        return '1.6.45';
      }
    },
    getHostname: async () => {
      try {
        const res = await Native.getHostname();
        return res.hostname || (isIOS ? 'iPhone' : 'Android');
      } catch {
        return isIOS ? 'iPhone' : 'Android';
      }
    },
    discoverLAN: async (knownTargets) => {
      try {
        return await Native.discoverLAN({ knownTargets: knownTargets || [] });
      } catch {
        return { devices: [], subnets: [] };
      }
    },
    probeLanHost: async (ip, port = 17890, timeoutMs = 1800) => {
      try {
        return await Native.probeLanHost({ ip, port, timeoutMs });
      } catch {
        return {
          reachable: false,
          rttMs: null,
          exactMs: null,
          localMedium: 'unknown',
          localIface: '',
          localPortName: '',
        };
      }
    },
    ...(isIOS
      ? {
          probeDirectHost: async (host: string, port = 17890, timeoutMs = 2500) => {
            try {
              if (Native.probeDirectHost) {
                return await Native.probeDirectHost({ host, port, timeoutMs });
              }
            } catch {
              // ignore
            }
            return { reachable: false, rttMs: null, error: '探测失败' };
          },
        }
      : {}),
    getLanMedium: async (targetIp) => {
      try {
        return await Native.getLanMedium({ targetIp });
      } catch {
        return { medium: 'unknown', iface: '', portName: '' };
      }
    },
    openRDP: async () => ({
      ok: false,
      error: isIOS ? 'iOS 端请直接使用内置端到端加密桌面控制' : 'Android 端请直接使用内置端到端加密桌面控制',
    }),
    readClipboard: async () => {
      try {
        const res = await Native.readClipboard();
        return res.text || '';
      } catch {
        return '';
      }
    },
    writeClipboard: async (text: string) => {
      try {
        await Native.writeClipboard({ text });
      } catch {
        // ignore
      }
    },
    readClipboardPayload: async () => {
      try {
        const res = await Native.readClipboard();
        const out: { text?: string; image_base64?: string; image_mime?: string } = {};
        if (res.text) out.text = res.text;
        if (res.image_base64) {
          out.image_base64 = res.image_base64;
          out.image_mime = res.image_mime || 'image/png';
        }
        return out;
      } catch {
        return {};
      }
    },
    writeClipboardPayload: async (payload) => {
      if (payload?.text || (isIOS && payload?.image_base64)) {
        try {
          await Native.writeClipboard({
            text: payload.text,
            image_base64: isIOS ? payload.image_base64 : undefined,
          });
        } catch {
          // ignore
        }
      }
    },
    // Streaming downloads saved directly to Android Downloads/WangControl/
    dlPickDir: async () => ({ ok: true, dirPath: 'WangControl' }),
    dlPickSave: async (defaultName: string) => ({ ok: true, filePath: defaultName }),
    dlCheckConflicts: async () => [],
    dlMkdir: async (dirPath: string) => {
      try {
        return await Native.dlMkdir({ dirPath });
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    dlOpen: async (filePath: string) => {
      try {
        const clean = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
        const lastSlash = clean.lastIndexOf('/');
        const fileName = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
        const subDir = lastSlash >= 0 ? clean.slice(0, lastSlash) : '';
        return await Native.dlOpen({ fileName, subDir });
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    dlWrite: async (id: number, chunk: Uint8Array) => {
      try {
        return await Native.dlWrite({ id, dataBase64: bytesToBase64(chunk) });
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    dlClose: async (id: number, abort = false) => {
      try {
        return await Native.dlClose({ id, abort });
      } catch {
        return { ok: false };
      }
    },
    dlReveal: async (targetPath: string) => {
      try {
        await Native.dlReveal({ targetPath });
      } catch {
        // ignore
      }
    },
    checkUpdate: async (opts) => Native.checkUpdate({ repo: opts?.repo, token: opts?.token }),
    installUpdate: async (opts) =>
      Native.installUpdate({
        assetUrl: opts.assetUrl,
        browserUrl: opts.browserUrl,
        assetName: opts.assetName,
        token: opts.token,
      }),
    toggleFullscreen: async () => {
      try {
        const res = await Native.toggleFullscreen();
        return Boolean(res.fullscreen);
      } catch {
        return false;
      }
    },
    isFullscreen: async () => {
      try {
        const res = await Native.isFullscreen();
        return Boolean(res.fullscreen);
      } catch {
        return false;
      }
    },
    setOrientation: async (orientation, immersive) => {
      try {
        return await Native.setOrientation({ orientation, immersive });
      } catch {
        return { ok: false };
      }
    },
    onFullscreenChanged: (listener) => {
      fullscreenListeners.add(listener);
      return () => {
        fullscreenListeners.delete(listener);
      };
    },
    onNetworkChanged: (listener) => {
      networkListeners.add(listener);
      return () => {
        networkListeners.delete(listener);
      };
    },
    tunnelListen: async (opts) => Native.tunnelListen(opts),
    tunnelReady: (streamId, ok) => {
      void Native.tunnelReady({ streamId, ok });
    },
    tunnelWrite: (streamId, data) => {
      void Native.tunnelWrite({ streamId, dataBase64: bytesToBase64(data) });
    },
    tunnelCloseStream: (streamId) => {
      void Native.tunnelCloseStream({ streamId });
    },
    tunnelStop: async (ruleId) => Native.tunnelStop({ ruleId }),
    onTunnelEvent: (listener) => {
      tunnelListeners.add(listener);
      return () => {
        tunnelListeners.delete(listener);
      };
    },
    onWebuiAuthRequest: (listener) => {
      webuiAuthListeners.add(listener);
      return () => {
        webuiAuthListeners.delete(listener);
      };
    },
    respondWebuiAuth: async (resp) => Native.respondWebuiAuth(resp),
    clearWebuiAuth: async (opts) => Native.clearWebuiAuth(opts),
    embeddedWebSync: async (opts) => Native.embeddedWebSync(opts),
    embeddedWebAction: async (opts) => Native.embeddedWebAction(opts),
    onEmbeddedWebState: (listener) => {
      embeddedWebStateListeners.add(listener);
      return () => {
        embeddedWebStateListeners.delete(listener);
      };
    },
    openLocalUrl: async (url) => Native.openUrl({ url }),
    openExternalUrl: async (url) => Native.openUrl({ url }),
    vaultSecretSet: async (key, value) => Native.vaultSecretSet({ key, value }),
    vaultSecretGet: async (key) => {
      try {
        const res = await Native.vaultSecretGet({ key });
        return res.value || '';
      } catch {
        return '';
      }
    },
    vaultSecretDel: async (key) => Native.vaultSecretDel({ key }),
    kiwivmCall: async (opts) => Native.kiwivmCall(opts),
  };
}

/** Backwards-compatible alias kept for existing imports. */
export const initAndroidBridge = initMobileBridge;
