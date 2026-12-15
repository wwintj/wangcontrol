import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import {
  Camera,
  Check,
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

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [manualText, setManualText] = useState('');
  const [importing, setImporting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const handledScanRef = useRef(false);

  const enabledRelayCount = getEnabledRelays(settings).length;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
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

  // Render QR code whenever options change
  useEffect(() => {
    if (mode !== 'show') return;
    let alive = true;
    const uri = buildMobilePairingUri({
      settings,
      vaultPassphrase: vaultPass,
      includePassphrase: includePassphrase && Boolean(vaultPass),
      includeDefaultSecret: includeDefaultSecret && Boolean(settings.defaultAccessSecret.trim()),
    });
    setPairUri(uri);
    void QRCode.toDataURL(uri, {
      width: 248,
      margin: 2,
      errorCorrectionLevel: 'M',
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
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const applyPairingText = useCallback(
    async (raw: string) => {
      if (!onImportPairing || importing) return;
      const parsed = parseMobilePairingUri(raw);
      if (!parsed.ok || !parsed.payload) {
        setFeedback({ kind: 'err', text: parsed.error || '配对码无效' });
        handledScanRef.current = false;
        return;
      }
      stopCamera();
      setImporting(true);
      setFeedback(null);
      try {
        const res = await onImportPairing(parsed.payload);
        if (res.ok) {
          setFeedback({
            kind: 'ok',
            text: res.message || `已同步 ${parsed.payload.r.length} 台中转节点`,
          });
        } else {
          setFeedback({ kind: 'err', text: res.error || '导入配对信息失败' });
          handledScanRef.current = false;
        }
      } finally {
        setImporting(false);
      }
    },
    [onImportPairing, importing, stopCamera]
  );

  const startCamera = useCallback(async () => {
    stopCamera();
    handledScanRef.current = false;
    setCameraError('');
    setFeedback(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('当前设备不支持调用摄像头，可直接在下方粘贴配对码导入。');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 960 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      window.setTimeout(() => {
        const video = videoRef.current;
        if (!video || !streamRef.current) return;
        video.srcObject = streamRef.current;
        void video.play().catch(() => {});
      }, 40);

      scanTimerRef.current = window.setInterval(() => {
        if (handledScanRef.current) return;
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
          return;
        }
        const w = Math.min(640, video.videoWidth);
        const h = Math.round((video.videoHeight * w) / video.videoWidth);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, w, h);
        const img = ctx.getImageData(0, 0, w, h);
        const code = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
        if (code && code.data) {
          handledScanRef.current = true;
          void applyPairingText(code.data);
        }
      }, 140);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCameraError(
        /denied|permission|NotAllowed/i.test(msg)
          ? '未授予相机权限：请在系统设置允许相机权限后重试，或直接粘贴桌面端复制的配对码。'
          : `无法启动摄像头（${msg}），可直接粘贴配对码导入。`
      );
    }
  }, [stopCamera, applyPairingText]);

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

  return (
    <div className="modal-backdrop">
      <div className="modal qr-pairing-modal">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {mode === 'show' ? <QrCode size={17} color="#60a5fa" /> : <Smartphone size={17} color="#34d399" />}
            <h3>{mode === 'show' ? '手机 / 平板扫码配对' : '扫码快速同步配置'}</h3>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} title="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {mode === 'show' ? (
            <>
              <div className="qr-pair-desc">
                在安卓手机或平板打开 <strong>WANG Control</strong>，点击「扫码快速同步」对准下方二维码，即可自动导入全部中转节点并拉取端到端加密配置库，无需手动输入密钥。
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
                      已打包 {enabledRelayCount} 个已启用中转节点
                      {includePassphrase && vaultPass ? ' + 同步主密码' : ''}。仅在私密屏幕展示，配对后请关闭此窗口。
                    </span>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className="qr-pair-desc">
                对准电脑端 <strong>「偏好设置 → 同步与备份 → 生成手机配对二维码」</strong> 即可秒级同步全部中转节点与加密主机列表。
              </div>

              <div className="qr-scanner-stage">
                {cameraActive ? (
                  <>
                    <video ref={videoRef} className="qr-scanner-video" playsInline muted autoPlay />
                    <div className="qr-scanner-reticle" />
                  </>
                ) : (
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

              <div className="qr-manual-import">
                <label className="form-label" style={{ marginBottom: 4 }}>
                  或直接粘贴电脑端复制的配对码：
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="form-input"
                    placeholder="wangcontrol-pair://v1#..."
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                  />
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
