import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Home,
  KeyRound,
  Lock,
  Network,
  RefreshCw,
} from 'lucide-react';
import { DeviceInfo } from '../lib/protocol';
import { isElectronApp } from '../lib/platform';
import { ElectronWebviewElement } from '../types';

export interface EmbeddedWebSession {
  ruleId: string;
  label: string;
  target: string;
  localUrl: string;
}

export interface QuickWebTargetItem {
  id: string;
  shortLabel: string;
  title: string;
  running: boolean;
}

interface EmbeddedWebViewProps {
  active: boolean;
  workspaceVisible?: boolean;
  connected: boolean;
  device: DeviceInfo;
  isUnraid: boolean;
  webSession: EmbeddedWebSession | null;
  quickTargets: QuickWebTargetItem[];
  starting: boolean;
  error?: string;
  onSelectQuickTarget: (ruleId: string) => void;
  onRetryStart: () => void;
  onOpenExternal: () => void;
  onGoTunnelSettings: () => void;
}

export const EmbeddedWebView: React.FC<EmbeddedWebViewProps> = ({
  active,
  workspaceVisible = true,
  connected,
  device,
  isUnraid,
  webSession,
  quickTargets,
  starting,
  error,
  onSelectQuickTarget,
  onRetryStart,
  onOpenExternal,
  onGoTunnelSettings,
}) => {
  const wvRef = useRef<ElectronWebviewElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const useElectronWebview = isElectronApp();
  const useAndroidNativeWebview = !useElectronWebview && Boolean(window.wangcontrol?.embeddedWebSync);
  const [loading, setLoading] = useState(false);
  const [pageTitle, setPageTitle] = useState('');
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [hasBlockingOverlay, setHasBlockingOverlay] = useState(false);

  // Electron <webview> event listeners
  useEffect(() => {
    if (!useElectronWebview) return;
    const wv = wvRef.current;
    if (!wv) return;
    const onStart = () => setLoading(true);
    const onStop = () => {
      setLoading(false);
      try {
        setCanBack(Boolean(wv.canGoBack?.()));
        setCanForward(Boolean(wv.canGoForward?.()));
      } catch {
        // ignore before dom-ready
      }
    };
    const onTitle = (ev: Event) => {
      const t = (ev as Event & { title?: string }).title;
      if (t) setPageTitle(t);
    };
    wv.addEventListener('did-start-loading', onStart);
    wv.addEventListener('did-stop-loading', onStop);
    wv.addEventListener('did-fail-load', onStop);
    wv.addEventListener('page-title-updated', onTitle);
    return () => {
      wv.removeEventListener('did-start-loading', onStart);
      wv.removeEventListener('did-stop-loading', onStop);
      wv.removeEventListener('did-fail-load', onStop);
      wv.removeEventListener('page-title-updated', onTitle);
    };
  }, [useElectronWebview, webSession?.localUrl]);

  // Android native top-level WebView state events (loading / back / forward / title)
  useEffect(() => {
    if (!useAndroidNativeWebview || !window.wangcontrol?.onEmbeddedWebState) return;
    return window.wangcontrol.onEmbeddedWebState((ev) => {
      if (ev.key !== device.id) return;
      if (typeof ev.loading === 'boolean') setLoading(ev.loading);
      if (typeof ev.canGoBack === 'boolean') setCanBack(ev.canGoBack);
      if (typeof ev.canGoForward === 'boolean') setCanForward(ev.canGoForward);
      if (ev.title) setPageTitle(ev.title);
    });
  }, [useAndroidNativeWebview, device.id]);

  // Android native WebView sits above Capacitor's WebView in Z-order: detect any mounted modal /
  // context menu / popover so React dialogs (like WebuiAuthModal or Settings) ALWAYS paint on top.
  useEffect(() => {
    if (!useAndroidNativeWebview) return;
    const checkOverlay = () => {
      const blocked = Boolean(document.querySelector('.modal-backdrop, .ctx-menu, .zoom-popover'));
      setHasBlockingOverlay((prev) => (prev === blocked ? prev : blocked));
    };
    checkOverlay();
    const mo = new MutationObserver(checkOverlay);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [useAndroidNativeWebview]);

  // Synchronize Android native top-level WebView URL, visibility, and pixel-accurate bounds.
  useEffect(() => {
    if (!useAndroidNativeWebview || !window.wangcontrol?.embeddedWebSync) return;
    const syncNow = () => {
      const el = stageRef.current;
      const rect = el ? el.getBoundingClientRect() : null;
      const shouldShow = Boolean(
        active &&
          workspaceVisible &&
          webSession &&
          !hasBlockingOverlay &&
          rect &&
          rect.width > 10 &&
          rect.height > 10
      );
      void window.wangcontrol?.embeddedWebSync?.({
        key: device.id,
        url: webSession?.localUrl || '',
        visible: shouldShow,
        left: rect ? rect.left : 0,
        top: rect ? rect.top : 0,
        width: rect ? rect.width : 0,
        height: rect ? rect.height : 0,
        viewportWidth: window.innerWidth || document.documentElement.clientWidth || 1,
        viewportHeight: window.innerHeight || document.documentElement.clientHeight || 1,
      });
    };

    syncNow();
    const raf1 = window.requestAnimationFrame(syncNow);
    const timer = window.setTimeout(syncNow, 140);

    let ro: ResizeObserver | null = null;
    if (stageRef.current && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncNow);
      ro.observe(stageRef.current);
    }
    window.addEventListener('resize', syncNow);
    window.addEventListener('orientationchange', syncNow);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncNow);
    vv?.addEventListener('scroll', syncNow);

    return () => {
      window.cancelAnimationFrame(raf1);
      window.clearTimeout(timer);
      ro?.disconnect();
      window.removeEventListener('resize', syncNow);
      window.removeEventListener('orientationchange', syncNow);
      vv?.removeEventListener('resize', syncNow);
      vv?.removeEventListener('scroll', syncNow);
    };
  }, [
    useAndroidNativeWebview,
    device.id,
    active,
    workspaceVisible,
    hasBlockingOverlay,
    webSession?.localUrl,
    quickTargets.length,
  ]);

  // Destroy Android native WebView when host tab closes / unmounts.
  useEffect(() => {
    if (!useAndroidNativeWebview) return;
    return () => {
      void window.wangcontrol?.embeddedWebAction?.({ key: device.id, action: 'destroy' });
    };
  }, [useAndroidNativeWebview, device.id]);

  useEffect(() => {
    if (!webSession) {
      setPageTitle('');
      setLoading(false);
      setCanBack(false);
      setCanForward(false);
      if (useAndroidNativeWebview) {
        void window.wangcontrol?.embeddedWebAction?.({ key: device.id, action: 'hide' });
      }
    } else {
      setPageTitle('');
    }
  }, [webSession, useAndroidNativeWebview, device.id]);

  return (
    <div className="embedded-web-shell" style={{ display: active ? 'flex' : 'none' }}>
      <div className="embedded-web-bar">
        <div className="embedded-web-nav">
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!webSession || !canBack}
            onClick={() => {
              if (useElectronWebview) {
                wvRef.current?.goBack?.();
              } else if (useAndroidNativeWebview) {
                void window.wangcontrol?.embeddedWebAction?.({ key: device.id, action: 'back' });
              }
            }}
            title="后退"
          >
            <ArrowLeft size={13} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!webSession || !canForward}
            onClick={() => {
              if (useElectronWebview) {
                wvRef.current?.goForward?.();
              } else if (useAndroidNativeWebview) {
                void window.wangcontrol?.embeddedWebAction?.({ key: device.id, action: 'forward' });
              }
            }}
            title="前进"
          >
            <ArrowRight size={13} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!webSession}
            onClick={() => {
              if (useElectronWebview) {
                wvRef.current?.reload?.();
              } else if (useAndroidNativeWebview) {
                void window.wangcontrol?.embeddedWebAction?.({ key: device.id, action: 'reload' });
              } else if (iframeRef.current && webSession) {
                iframeRef.current.src = webSession.localUrl;
              }
            }}
            title="刷新当前网页"
          >
            <RefreshCw size={12} className={loading ? 'spin' : ''} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!webSession}
            onClick={() => {
              if (useElectronWebview && wvRef.current && webSession) {
                wvRef.current.src = webSession.localUrl;
              } else if (useAndroidNativeWebview && webSession) {
                void window.wangcontrol?.embeddedWebAction?.({
                  key: device.id,
                  action: 'home',
                  url: webSession.localUrl,
                });
              } else if (iframeRef.current && webSession) {
                iframeRef.current.src = webSession.localUrl;
              }
            }}
            title="回到后台首页"
          >
            <Home size={12} />
          </button>
        </div>

        <div className="embedded-web-addr">
          <Lock size={11} color="#34d399" style={{ flexShrink: 0 }} />
          <span className="embedded-web-addr-title">
            {webSession ? webSession.label : isUnraid ? `${device.name} · UNRAID 管理网页` : `${device.name} · 内网网页`}
          </span>
          {webSession && (
            <span className="embedded-web-addr-target">
              {webSession.target}
              {pageTitle ? ` · ${pageTitle}` : ''}
            </span>
          )}
        </div>

        {quickTargets.length > 0 && (
          <div className="embedded-web-quick">
            {quickTargets.slice(0, 6).map((qt) => {
              const isCur = webSession?.ruleId === qt.id;
              return (
                <button
                  key={qt.id}
                  type="button"
                  className={`embedded-web-quick-pill ${isCur ? 'active' : ''}`}
                  title={qt.title}
                  disabled={!connected}
                  onClick={() => onSelectQuickTarget(qt.id)}
                >
                  {qt.running && <span className="embedded-web-quick-dot" />}
                  <span>{qt.shortLabel}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="embedded-web-actions">
          {webSession && window.wangcontrol?.clearWebuiAuth && (
            <button
              type="button"
              className="btn btn-sm btn-icon"
              onClick={async () => {
                await window.wangcontrol?.clearWebuiAuth?.({
                  deviceId: device.id,
                  ruleId: `${device.id}::${webSession.ruleId}`,
                  target: webSession.target,
                });
                if (useElectronWebview) {
                  wvRef.current?.reload?.();
                } else if (useAndroidNativeWebview) {
                  void window.wangcontrol?.embeddedWebAction?.({
                    key: device.id,
                    action: 'home',
                    url: webSession.localUrl,
                  });
                } else if (iframeRef.current) {
                  iframeRef.current.src = webSession.localUrl;
                }
              }}
              title="清除此内网网页已记住的账号密码并重新认证"
              aria-label="清除已保存的网页凭据"
            >
              <KeyRound size={12} />
            </button>
          )}
          {webSession && (
            <button
              type="button"
              className="btn btn-sm embedded-web-action-btn"
              onClick={onOpenExternal}
              title={`在系统默认浏览器中打开 ${webSession.localUrl}`}
            >
              <ExternalLink size={12} />
              <span className="embedded-web-action-label">浏览器打开</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm embedded-web-action-btn"
            onClick={onGoTunnelSettings}
            title="查看或新增更多内网端口转发（路由器 / 光猫 / Docker）"
          >
            <Network size={12} />
            <span className="embedded-web-action-label">穿透管理</span>
          </button>
        </div>
      </div>

      <div ref={stageRef} className="embedded-web-stage">
        {webSession ? (
          useElectronWebview ? (
            <webview
              key={webSession.localUrl}
              ref={wvRef as unknown as React.RefObject<HTMLWebViewElement>}
              src={webSession.localUrl}
              partition={`persist:webui-${device.id}`}
              allowpopups={'true' as unknown as boolean}
              className="embedded-webview"
            />
          ) : useAndroidNativeWebview ? (
            <div className="embedded-web-native-backdrop">
              <Globe size={28} color={isUnraid ? '#fb923c' : '#60a5fa'} style={{ opacity: 0.45 }} />
              <div className="embedded-web-native-backdrop-text">
                {loading ? '正在通过端到端加密隧道加载内网网页...' : `${webSession.label} (${webSession.target})`}
              </div>
            </div>
          ) : (
            <iframe
              key={webSession.localUrl}
              ref={iframeRef}
              src={webSession.localUrl}
              title={webSession.label}
              className="embedded-webview"
              style={{ border: 'none', background: '#0b1120' }}
            />
          )
        ) : (
          <div className="embedded-web-placeholder">
            <Globe size={34} color={isUnraid ? '#fb923c' : '#60a5fa'} />
            <div className="embedded-web-placeholder-title">
              {starting
                ? '正在通过端到端加密隧道连接管理网页...'
                : error
                ? '无法打开内网管理网页'
                : isUnraid
                ? `准备打开「${device.name}」的 UNRAID 管理网页`
                : '尚未选择要内置浏览的内网网页'}
            </div>
            <div className="embedded-web-placeholder-sub">
              {error
                ? error
                : '网页流量全程经由 WANG Control 加密隧道直达对方局域网，自动记住每台主机登录态，且不受系统代理影响。'}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!connected || starting}
                onClick={onRetryStart}
              >
                <RefreshCw size={12} className={starting ? 'spin' : ''} />
                <span>{starting ? '正在连接...' : isUnraid ? '立即打开 UNRAID 后台' : '打开默认内网网页'}</span>
              </button>
              <button type="button" className="btn btn-sm" onClick={onGoTunnelSettings}>
                <Network size={12} />
                <span>选择其他内网服务</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
