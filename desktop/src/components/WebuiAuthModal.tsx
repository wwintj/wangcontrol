import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldAlert, X } from 'lucide-react';
import { MainWebuiAuthRequest } from '../types';

export const WebuiAuthModal: React.FC = () => {
  const [queue, setQueue] = useState<MainWebuiAuthRequest[]>([]);
  const current = queue.length > 0 ? queue[0] : null;

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const unsub = window.wangcontrol?.onWebuiAuthRequest?.((req) => {
      if (!req || !req.reqId) return;
      setQueue((prev) => {
        if (prev.some((x) => x.reqId === req.reqId)) return prev;
        return [...prev, req];
      });
    });
    return () => {
      unsub?.();
    };
  }, []);

  useEffect(() => {
    if (!current) return;
    setUsername(current.savedUsername || '');
    setPassword('');
    setRemember(true);
    setShowPass(false);
    setSubmitting(false);
  }, [current?.reqId]);

  if (!current) return null;

  const handleCancel = async () => {
    if (submitting) return;
    setSubmitting(true);
    const reqId = current.reqId;
    try {
      await window.wangcontrol?.respondWebuiAuth?.({ reqId, canceled: true });
    } finally {
      setSubmitting(false);
      setQueue((prev) => prev.filter((item) => item.reqId !== reqId));
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    const reqId = current.reqId;
    try {
      await window.wangcontrol?.respondWebuiAuth?.({
        reqId,
        canceled: false,
        username,
        password,
        remember,
      });
    } finally {
      setSubmitting(false);
      setQueue((prev) => prev.filter((item) => item.reqId !== reqId));
    }
  };

  const schemeLabel = (current.scheme || 'basic').toUpperCase();

  return (
    <div className="modal-backdrop">
      <div className="modal-card webui-auth-modal">
        <div className="modal-title">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <KeyRound size={16} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              内网网页身份验证
            </span>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => void handleCancel()}
            disabled={submitting}
            title="关闭"
            aria-label="关闭"
          >
            <X size={14} />
          </button>
        </div>

        <div className="webui-auth-target-box">
          <div className="webui-auth-target-row">
            <Lock size={12} color="#34d399" style={{ flexShrink: 0 }} />
            <span className="webui-auth-target-addr" title={current.target}>
              {current.target}
            </span>
            <span className="webui-auth-scheme-pill">{schemeLabel}</span>
          </div>
          {current.realm && (
            <div className="webui-auth-realm" title={current.realm}>
              认证域：{current.realm}
            </div>
          )}
        </div>

        {current.isRetry && (
          <div className="modal-feedback err" style={{ marginTop: 0, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            <ShieldAlert size={13} style={{ flexShrink: 0 }} />
            <span>
              {current.hadSavedCred
                ? '此前保存的账号或密码已失效，请重新输入'
                : '用户名或密码不正确，请核对后重试'}
            </span>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="field">
            <label>用户名</label>
            <input
              type="text"
              autoFocus
              autoComplete="username"
              disabled={submitting}
              placeholder="请输入用户名（如 admin / root）"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div className="field">
            <label>密码</label>
            <div className="secret-input-row">
              <input
                style={{ flex: 1 }}
                type={showPass ? 'text' : 'password'}
                autoComplete="current-password"
                disabled={submitting}
                placeholder="请输入登录密码"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowPass((v) => !v)}
                disabled={submitting}
                title={showPass ? '隐藏密码' : '显示密码'}
              >
                {showPass ? <EyeOff size={13} /> : <Eye size={13} />}
                <span>{showPass ? '隐藏' : '显示'}</span>
              </button>
            </div>
          </div>

          <label className="webui-auth-remember">
            <input
              type="checkbox"
              checked={remember}
              disabled={submitting}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>记住此内网设备的账号密码（本机硬件加密保管，下次自动登录）</span>
          </label>

          <div className="modal-actions" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="btn"
              onClick={() => void handleCancel()}
              disabled={submitting}
            >
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? '正在验证...' : '登录'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
