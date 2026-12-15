import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import {
  Camera,
  Check,
  ClipboardPaste,
  Copy,
  KeyRound,
  QrCode,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { AppSettings } from '../types';
import {
  buildMobilePairingUri,
  MobilePairingPayload,
  parseMobilePairingUri,
} from '../lib/pairing';
import { getEnabledRelays } from '../lib/relayClient';

interface QrPairingModalProps {
  mode: 'show' | 'scan';
  settings: AppSettings;
  vaultUnlocked: boolean;
  onClose: () => void;
  onImportPairing?: (payload: MobilePairingPayload) => Promise<{ ok: boolean; message?: string; error?: string }>;
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

type NativeBarcodeDetectorCtor = new (opts?: { formats?: string[] }) => NativeBarcodeDetector;

export const QrPairingModal: React.FC<QrPairingModalProps> = ({
  mode,
  settings,
  vaultUnlocked,
  onClose,
  onImportPairing,
}) => {
  const [includePassphrase, setIncludePassphrase] = useState(true);
  const [includeDefaultSecret, setIncludeDefaultSecret] = useState(false);
  const [vaultPass, setVaultPass] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [pairUri, setPairUri] = useState('');
  const [copied, setCopied] = useState(false);

  const [cameraStatus, setCameraStatus] = useState<'starting' | 'active' | 'importing' | 'done' | 'error'>('starting');
  const [cameraError, setCameraError] = useState('');
  const [manualText, setManualText] = useState('');
  const [importing, setImporting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const autoCloseTimerRef = useRef<number | null>(null);
  const handledScanRef = useRef(false);
  const importingRef = useRef(false);
  const cameraGenRef = useRef(0);
  const scanTickRef = useRef(0);
  const detectBusyRef = useRef(false);
  const onImportPairingRef = useRef(onImportPairing);
  onImportPairingRef.current = onImportPairing;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const enabledRelayCount = getEnabledRelays(settings).length;
  const qrHasVaultBootstrap = includePassphrase && Boolean(vaultPass);
  const qrPackedRelayCount =
    qrHasVaultBootstrap && enabledRelayCount > 2 ? 2 : enabledRelayCount;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (autoCloseTimerRef.current) window.clearTimeout(autoCloseTimerRef.current);
    };
  }, []);

  // Load saved vault passphrase when showing QR on a synced desktop
  useEffect(() => {
    if (mode !== 'show') return;
    let alive = true;
    void (async () => {
      try {
        const saved = (await window.wangcontrol?.vaultSecretGet?.('sync_passphrase')) || '';
        if (alive && saved) setVaultPass(saved);
      } catch {
        // ignore
      }
    })();
    return () => {
      alive = false;
    };
  }, [mode, vaultUnlocked]);

  // Render sparse, fast-scanning QR code whenever options change
  useEffect(() => {
    if (mode !== 'show') return;
    let alive = true;
    const includePass = includePassphrase && Boolean(vaultPass);
    const includeDef = includeDefaultSecret && Boolean(settings.defaultAccessSecret.trim());
    // Full text URI carries all enabled relays for clipboard copy/paste
    const fullUri = buildMobilePairingUri({
      settings,
      vaultPassphrase: vaultPass,
      includePassphrase: includePass,
      includeDefaultSecret: includeDef,
      compactForQr: false,
    });
    // QR image uses compact bootstrap form (max 2 relays when Vault Sync is included)
    // so modules stay large, crisp, and scan instantaneously off any desktop screen!
    const qrUri = buildMobilePairingUri({
      settings,
      vaultPassphrase: vaultPass,
      includePassphrase: includePass,
      includeDefaultSecret: includeDef,
      compactForQr: true,
    });
    setPairUri(fullUri);
    void QRCode.toDataURL(qrUri, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'L',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (alive) setQrDataUrl(url);
      })
      .catch(() => {
        if (alive) setQrDataUrl('');
      });
    return () => {
      alive = false;
    };
  }, [mode, settings, vaultPass, includePassphrase, includeDefaultSecret]);

  const stopCamera = useCallback(() => {
    cameraGenRef.current += 1;
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    detectBusyRef.current = false;
  }, []);

  const applyPairingText = useCallback(
    async (raw: string) => {
      const importFn = onImportPairingRef.current;
      if (!importFn || importingRef.current) return;
      const parsed = parseMobilePairingUri(raw);
      if (!parsed.ok || !parsed.payload) {
        setFeedback({ kind: 'err', text: parsed.error || '配对码无效' });
        handledScanRef.current = false;
        return;
      }
      setCameraStatus('importing');
      stopCamera();
      importingRef.current = true;
      setImporting(true);
      setFeedback(null);
      try {
        const res = await importFn(parsed.payload);
        if (res.ok) {
          setCameraStatus('done');
          setFeedback({
            kind: 'ok',
            text: res.message || `已同步 ${parsed.payload.r.length} 台中转节点`,
          });
          if (autoCloseTimerRef.current) window.clearTimeout(autoCloseTimerRef.current);
          autoCloseTimerRef.current = window.setTimeout(() => {
            onCloseRef.current();
          }, 1250);
        } else {
          setCameraStatus('error');
          setCameraError(res.error || '导入配对信息失败');
          setFeedback({ kind: 'err', text: res.error || '导入配对信息失败' });
          handledScanRef.current = false;
        }
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : '导入配对信息失败';
        setCameraStatus('error');
        setCameraError(errMsg);
        setFeedback({ kind: 'err', text: errMsg });
        handledScanRef.current = false;
      } finally {
        importingRef.current = false;
        setImporting(false);
      }
    },
    [stopCamera]
  );

  const startCamera = useCallback(async () => {
    stopCamera();
    const gen = cameraGenRef.current;
    handledScanRef.current = false;
    scanTickRef.current = 0;
    setCameraError('');
    setCameraStatus('starting');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraStatus('error');
      setCameraError('当前设备不支持调用摄像头，可直接在下方粘贴配对码导入。');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      if (gen !== cameraGenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      // Best-effort continuous autofocus for crisp close-up monitor QR scanning on Android
      try {
        const vTrack = stream.getVideoTracks()[0];
        if (vTrack && typeof vTrack.applyConstraints === 'function') {
          await vTrack.applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          });
        }
      } catch {
        // ignore unsupported constraint
      }
      streamRef.current = stream;
      setCameraStatus('active');

      // Attach video stream reliably once <video> is mounted
      const attachVideo = () => {
        if (gen !== cameraGenRef.current) return;
        const video = videoRef.current;
        if (!video || !streamRef.current) return;
        if (video.srcObject !== streamRef.current) {
          video.srcObject = streamRef.current;
        }
        void video.play().catch(() => {});
      };
      attachVideo();
      window.setTimeout(attachVideo, 60);

      // Prefer Chromium native hardware BarcodeDetector when available, with high-res ROI jsQR fallback
      let nativeDetector: NativeBarcodeDetector | null = null;
      try {
        const Ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }).BarcodeDetector;
        if (typeof Ctor === 'function') {
          nativeDetector = new Ctor({ formats: ['qr_code'] });
        }
      } catch {
        nativeDetector = null;
      }

      scanTimerRef.current = window.setInterval(() => {
        if (gen !== cameraGenRef.current || handledScanRef.current || detectBusyRef.current) return;
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
          return;
        }

        detectBusyRef.current = true;
        void (async () => {
          try {
            // 1) Native hardware BarcodeDetector (instant even on dense monitor QR codes with moiré)
            if (nativeDetector) {
              try {
                const hits = await nativeDetector.detect(video);
                if (hits && hits.length > 0 && hits[0].rawValue) {
                  const rawVal = hits[0].rawValue.trim();
                  if (rawVal && !handledScanRef.current) {
                    handledScanRef.current = true;
                    void applyPairingText(rawVal);
                    return;
                  }
                }
              } catch {
                // fall through to jsQR
              }
            }

            // 2) High-res jsQR fallback: alternate between center reticle crop (3x sharper per dot!)
            //    and full-frame scan so both close-up and slightly off-center QR codes decode reliably.
            const vw = video.videoWidth;
            const vh = video.videoHeight;
            const tick = scanTickRef.current++;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return;

            let dw: number;
            let dh: number;
            if (tick % 2 === 0) {
              // Center reticle square crop at native resolution (capped at 960x960)
              const cropSide = Math.round(Math.min(vw, vh) * 0.72);
              const sx = Math.round((vw - cropSide) / 2);
              const sy = Math.round((vh - cropSide) / 2);
              const outSide = Math.min(960, cropSide);
              dw = outSide;
              dh = outSide;
              if (canvas.width !== dw || canvas.height !== dh) {
                canvas.width = dw;
                canvas.height = dh;
              }
              ctx.drawImage(video, sx, sy, cropSide, cropSide, 0, 0, dw, dh);
            } else {
              // Full frame up to 1024px wide
              dw = Math.min(1024, vw);
              dh = Math.round((vh * dw) / vw);
              if (canvas.width !== dw || canvas.height !== dh) {
                canvas.width = dw;
                canvas.height = dh;
              }
              ctx.drawImage(video, 0, 0, dw, dh);
            }

            const img = ctx.getImageData(0, 0, dw, dh);
            const code = jsQR(img.data, dw, dh, { inversionAttempts: 'attemptBoth' });
            if (code && code.data && !handledScanRef.current) {
              handledScanRef.current = true;
              void applyPairingText(code.data);
            }
          } finally {
            detectBusyRef.current = false;
          }
        })();
      }, 180);
    } catch (err) {
      if (gen !== cameraGenRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setCameraStatus('error');
      setCameraError(
        /denied|permission|NotAllowed/i.test(msg)
          ? '未授予相机权限：请在系统设置允许相机权限后重试，或直接粘贴桌面端复制的配对码。'
          : `无法启动摄像头（${msg}），可直接粘贴配对码导入。`
      );
    }
  }, [stopCamera, applyPairingText]);

  // Open camera ONCE when entering scan mode — NEVER restart on background telemetry re-renders!
  useEffect(() => {
    if (mode === 'scan') {
      void startCamera();
    }
    return () => {
      stopCamera();
    };
  }, [mode, startCamera, stopCamera]);

  const handleCopyUri = async () => {
    if (!pairUri) return;
    try {
      if (window.wangcontrol?.writeClipboard) {
        await window.wangcontrol.writeClipboard(pairUri);
      } else {
        await navigator.clipboard.writeText(pairUri);
      }
      setCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      let text = '';
      if (window.wangcontrol?.readClipboard) {
        text = (await window.wangcontrol.readClipboard()) || '';
      } else if (navigator.clipboard?.readText) {
        text = (await navigator.clipboard.readText()) || '';
      }
      if (!text.trim()) {
        setFeedback({ kind: 'err', text: '剪贴板为空，请先在电脑端点击「复制配对码文本」' });
        return;
      }
      setManualText(text.trim());
      void applyPairingText(text.trim());
    } catch {
      setFeedback({ kind: 'err', text: '无法读取剪贴板，请长按输入框手动粘贴' });
    }
  };

  return (
    <div className="modal-backdrop qr-backdrop">
      <div className="modal-card qr-pairing-modal">
        <div className="modal-title">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {mode === 'show' ? <QrCode size={17} color="#60a5fa" /> : <Smartphone size={17} color="#34d399" />}
            <span>{mode === 'show' ? '手机 / 平板扫码配对' : '扫码快速同步配置'}</span>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} title="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="qr-modal-body">
          {mode === 'show' ? (
            <>
              <div className="qr-pair-desc">
                在安卓手机或平板打开 <strong>WANG Control</strong>，点击「扫码快速同步」对准下方二维码，即可自动导入中转节点并拉取端到端加密配置库，无需手动输入密钥。
              </div>

              {enabledRelayCount === 0 && !vaultPass ? (
                <div className="modal-feedback err" style={{ margin: 0 }}>
                  当前尚未配置任何已启用的中转 VPS，请先在「中转 VPS」页添加节点后再生成配对二维码。
                </div>
              ) : (
                <>
                  <div className="qr-stage-box">
                    {qrDataUrl ? (
                      <img src={qrDataUrl} alt="WANG Control 配对二维码" className="qr-code-img" />
                    ) : (
                      <div className="qr-code-placeholder">正在生成二维码...</div>
                    )}
                  </div>

                  <div className="qr-pair-options">
                    <label className="qr-opt-row">
                      <input
                        type="checkbox"
                        checked={includePassphrase && Boolean(vaultPass)}
                        disabled={!vaultPass}
                        onChange={(e) => setIncludePassphrase(e.target.checked)}
                      />
                      <span>
                        <KeyRound size={12} style={{ verticalAlign: -1, marginRight: 4 }} />
                        一并包含 E2EE 同步主密码（扫码直接解锁并拉取全部主机、分组与设备密码）
                        {!vaultPass && <span className="qr-opt-muted"> · 尚未解锁云同步</span>}
                      </span>
                    </label>
                    {settings.defaultAccessSecret.trim() && (
                      <label className="qr-opt-row">
                        <input
                          type="checkbox"
                          checked={includeDefaultSecret}
                          onChange={(e) => setIncludeDefaultSecret(e.target.checked)}
                        />
                        <span>同时携带默认访问密钥（适用于未开启云同步时）</span>
                      </label>
                    )}
                  </div>

                  <div className="qr-pair-meta">
                    <ShieldCheck size={13} color="#34d399" style={{ flexShrink: 0 }} />
                    <span>
                      {qrHasVaultBootstrap && enabledRelayCount > qrPackedRelayCount
                        ? `二维码已精简打包 ${qrPackedRelayCount} 个引导中转 + 同步主密码（其余 ${enabledRelayCount - qrPackedRelayCount} 个中转与全部主机将由加密同步库自动拉取），码图更稀疏、手机一扫即中。`
                        : `已打包 ${qrPackedRelayCount} 个已启用中转节点${qrHasVaultBootstrap ? ' + 同步主密码' : ''}。仅在私密屏幕展示，配对后请关闭此窗口。`}
                    </span>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className="qr-pair-desc">
                对准电脑端 <strong>「偏好设置 → 同步与备份 → 生成配对二维码」</strong> 即可秒级同步全部中转节点与加密主机列表。
              </div>

              <div className="qr-scanner-stage">
                {cameraStatus === 'active' && (
                  <>
                    <video
                      ref={videoRef}
                      className="qr-scanner-video"
                      playsInline
                      muted
                      autoPlay
                    />
                    <div className="qr-scanner-reticle" />
                    <div className="qr-scanner-status">将二维码置于框内自动识别</div>
                  </>
                )}
                {cameraStatus === 'starting' && (
                  <div className="qr-scanner-fallback">
                    <Camera size={24} color="#60a5fa" />
                    <span>正在开启后置摄像头...</span>
                  </div>
                )}
                {cameraStatus === 'importing' && (
                  <div className="qr-scanner-fallback">
                    <ShieldCheck size={28} color="#60a5fa" />
                    <span style={{ color: '#e2e8f0', fontWeight: 600 }}>已识别二维码，正在同步配置库...</span>
                  </div>
                )}
                {cameraStatus === 'done' && (
                  <div className="qr-scanner-success">
                    <div className="qr-success-badge">
                      <Check size={28} color="#34d399" />
                    </div>
                    <div className="qr-success-title">配对同步完成</div>
                    <div className="qr-success-sub">
                      {feedback?.text || '已导入中转节点并自动拉取主机列表'}
                    </div>
                    <div className="qr-success-hint">即将自动返回...</div>
                  </div>
                )}
                {cameraStatus === 'error' && (
                  <div className="qr-scanner-fallback">
                    <Camera size={24} color="#64748b" />
                    <span>{cameraError || '摄像头未开启'}</span>
                    <button type="button" className="btn btn-sm" onClick={() => void startCamera()}>
                      重新启动摄像头
                    </button>
                  </div>
                )}
                <canvas ref={canvasRef} style={{ display: 'none' }} />
              </div>

              <div className="qr-manual-import field" style={{ marginBottom: 0 }}>
                <label style={{ marginBottom: 4 }}>
                  或直接粘贴电脑端复制的配对码：
                </label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="glass-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder="wangcontrol-pair://v1#..."
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ flexShrink: 0 }}
                    disabled={importing}
                    onClick={() => void handlePasteFromClipboard()}
                    title="从剪贴板粘贴并立即导入"
                  >
                    <ClipboardPaste size={13} />
                    粘贴
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flexShrink: 0 }}
                    disabled={importing || !manualText.trim()}
                    onClick={() => void applyPairingText(manualText)}
                  >
                    {importing ? '同步中...' : '导入'}
                  </button>
                </div>
              </div>

              {feedback && (
                <div
                  className={`modal-feedback ${feedback.kind === 'err' ? 'err' : 'ok'}`}
                  style={{ margin: 0 }}
                >
                  {feedback.text}
                </div>
              )}
            </>
          )}
        </div>

        <div className="modal-footer">
          {mode === 'show' && pairUri && (
            <button type="button" className="btn" onClick={() => void handleCopyUri()}>
              {copied ? <Check size={13} color="#34d399" /> : <Copy size={13} />}
              {copied ? '已复制配对码' : '复制配对码文本'}
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {feedback?.kind === 'ok' ? '完成' : '关闭'}
          </button>
        </div>
      </div>
    </div>
  );
};
