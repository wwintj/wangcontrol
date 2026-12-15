import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Hand,
  Keyboard,
  MousePointer2,
  MousePointerClick,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { InputEvent } from '../lib/protocol';

export type TouchControlMode = 'trackpad' | 'direct';

interface TouchControlBarProps {
  touchMode: TouchControlMode;
  onToggleTouchMode: () => void;
  touchZoom: number;
  onCycleZoom: () => void;
  onStepZoom: (delta: number) => void;
  onResetZoom: () => void;
  canRotate?: boolean;
  isLandscape?: boolean;
  onToggleLandscape?: () => void;
  isMacHost: boolean;
  onSendInput: (ev: InputEvent) => void;
  onRightClick: () => void;
  onPasteSync: () => void;
}

export const TouchControlBar: React.FC<TouchControlBarProps> = ({
  touchMode,
  onToggleTouchMode,
  touchZoom,
  onCycleZoom,
  onStepZoom,
  onResetZoom,
  canRotate = false,
  isLandscape = false,
  onToggleLandscape,
  isMacHost,
  onSendInput,
  onRightClick,
  onPasteSync,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [stickyCtrl, setStickyCtrl] = useState(false);
  const [stickyAlt, setStickyAlt] = useState(false);
  const [stickyShift, setStickyShift] = useState(false);
  const [stickyMeta, setStickyMeta] = useState(false);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);

  const consumeModifiers = () => {
    const mods = {
      ctrl: stickyCtrl,
      alt: stickyAlt,
      shift: stickyShift,
      meta: stickyMeta,
    };
    if (stickyCtrl) setStickyCtrl(false);
    if (stickyAlt) setStickyAlt(false);
    if (stickyShift) setStickyShift(false);
    if (stickyMeta) setStickyMeta(false);
    return mods;
  };

  const tapKey = (code: string, key: string, forceMods?: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean }) => {
    const mods = forceMods
      ? {
          ctrl: Boolean(forceMods.ctrl),
          alt: Boolean(forceMods.alt),
          shift: Boolean(forceMods.shift),
          meta: Boolean(forceMods.meta),
        }
      : consumeModifiers();

    const modKeys: Array<{ active: boolean; code: string; key: string }> = [
      { active: mods.ctrl, code: 'ControlLeft', key: 'Control' },
      { active: mods.alt, code: 'AltLeft', key: 'Alt' },
      { active: mods.shift, code: 'ShiftLeft', key: 'Shift' },
      { active: mods.meta, code: 'MetaLeft', key: 'Meta' },
    ];
    for (const m of modKeys) {
      if (m.active) onSendInput({ kind: 'key_down', code: m.code, key: m.key, modifiers: mods });
    }
    onSendInput({ kind: 'key_down', code, key, modifiers: mods });
    onSendInput({ kind: 'key_up', code, key, modifiers: mods });
    for (let i = modKeys.length - 1; i >= 0; i--) {
      const m = modKeys[i];
      if (m.active) {
        onSendInput({
          kind: 'key_up',
          code: m.code,
          key: m.key,
          modifiers: { ctrl: false, alt: false, shift: false, meta: false },
        });
      }
    }
  };

  const openSoftKeyboard = () => {
    setExpanded(true);
    setKeyboardOpen(true);
    window.setTimeout(() => {
      mobileInputRef.current?.focus({ preventScroll: true });
    }, 20);
  };

  const hasStickyMods = stickyCtrl || stickyAlt || stickyShift || stickyMeta;

  const commitMobileText = (text: string) => {
    if (!text) return;
    if (hasStickyMods && text.length === 1) {
      const ch = text.toUpperCase();
      if (/^[A-Z]$/.test(ch)) {
        tapKey(`Key${ch}`, text);
        return;
      }
      if (/^[0-9]$/.test(ch)) {
        tapKey(`Digit${ch}`, text);
        return;
      }
    }
    onSendInput({ kind: 'text_commit', text });
  };

  const handleMobileKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing) return;
    const specialMap: Record<string, [string, string]> = {
      Backspace: ['Backspace', 'Backspace'],
      Enter: ['Enter', 'Enter'],
      Escape: ['Escape', 'Escape'],
      Tab: ['Tab', 'Tab'],
      ArrowUp: ['ArrowUp', 'ArrowUp'],
      ArrowDown: ['ArrowDown', 'ArrowDown'],
      ArrowLeft: ['ArrowLeft', 'ArrowLeft'],
      ArrowRight: ['ArrowRight', 'ArrowRight'],
      Delete: ['Delete', 'Delete'],
    };
    const mapped = specialMap[e.key];
    if (mapped) {
      e.preventDefault();
      e.stopPropagation();
      tapKey(mapped[0], mapped[1]);
    }
  };

  return (
    <div
      className={`touch-dock ${expanded ? 'expanded' : 'collapsed'}`}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Hidden soft-keyboard IME input bridge for Android Chinese / English typing */}
      <input
        ref={mobileInputRef}
        type="text"
        className="touch-ime-hidden-input"
        aria-label="移动端远程键盘输入"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        onFocus={() => setKeyboardOpen(true)}
        onBlur={() => {
          composingRef.current = false;
          setKeyboardOpen(false);
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          const txt = e.data || e.currentTarget.value;
          e.currentTarget.value = '';
          if (txt) commitMobileText(txt);
        }}
        onChange={(e) => {
          if (composingRef.current) return;
          const txt = e.currentTarget.value;
          e.currentTarget.value = '';
          if (txt) commitMobileText(txt);
        }}
        onKeyDown={handleMobileKeyDown}
      />

      {!expanded ? (
        <div className="touch-dock-mini-row">
          {canRotate && onToggleLandscape && (
            <button
              type="button"
              className={`touch-pill-btn ${isLandscape ? 'primary' : ''}`}
              onClick={onToggleLandscape}
              title={isLandscape ? '切换回竖屏模式' : '一键横屏全屏观看'}
            >
              {isLandscape ? <RotateCcw size={13} /> : <RotateCw size={13} />}
              <span>{isLandscape ? '竖屏' : '横屏'}</span>
            </button>
          )}
          <button
            type="button"
            className={`touch-pill-btn ${touchZoom > 1.04 ? 'primary' : ''}`}
            onClick={onCycleZoom}
            title="点击切换画面缩放（100% / 150% / 220%），也支持双指捏合自由缩放"
          >
            <ZoomIn size={13} />
            <span>{Math.round(touchZoom * 100)}%</span>
          </button>
          <button
            type="button"
            className="touch-pill-btn"
            onClick={onToggleTouchMode}
            title={touchMode === 'trackpad' ? '当前：触控板指针模式，点击切换为直触' : '当前：直触模式，点击切换为触控板'}
          >
            {touchMode === 'trackpad' ? <MousePointer2 size={13} /> : <Hand size={13} />}
            <span>{touchMode === 'trackpad' ? '触控板' : '直触'}</span>
          </button>
          <button
            type="button"
            className="touch-pill-btn"
            onClick={openSoftKeyboard}
            title="呼出手机键盘输入"
          >
            <Keyboard size={14} />
          </button>
          <button
            type="button"
            className="touch-pill-btn primary"
            onClick={() => setExpanded(true)}
            title="展开快捷键操控栏"
          >
            <ChevronUp size={14} />
            <span>操控</span>
          </button>
        </div>
      ) : (
        <div className="touch-dock-panel">
          <div className="touch-dock-row">
            {canRotate && onToggleLandscape && (
              <button
                type="button"
                className={`touch-key-btn ${isLandscape ? 'active' : ''}`}
                onClick={onToggleLandscape}
              >
                {isLandscape ? <RotateCcw size={13} /> : <RotateCw size={13} />}
                <span>{isLandscape ? '竖屏' : '横屏'}</span>
              </button>
            )}
            <button
              type="button"
              className="touch-key-btn icon-only"
              onClick={() => onStepZoom(-0.35)}
              disabled={touchZoom <= 1.01}
              title="缩小画面"
            >
              <ZoomOut size={13} />
            </button>
            <button
              type="button"
              className={`touch-key-btn mono ${touchZoom > 1.04 ? 'active' : ''}`}
              onClick={touchZoom > 1.04 ? onResetZoom : onCycleZoom}
              title="点击重置或切换缩放"
            >
              {Math.round(touchZoom * 100)}%
            </button>
            <button
              type="button"
              className="touch-key-btn icon-only"
              onClick={() => onStepZoom(0.45)}
              disabled={touchZoom >= 3.95}
              title="放大画面"
            >
              <ZoomIn size={13} />
            </button>
            <button
              type="button"
              className={`touch-key-btn ${keyboardOpen ? 'active' : ''}`}
              onClick={openSoftKeyboard}
            >
              <Keyboard size={13} />
              <span>键盘</span>
            </button>
            <button
              type="button"
              className="touch-key-btn"
              onClick={onToggleTouchMode}
            >
              {touchMode === 'trackpad' ? <MousePointer2 size={13} /> : <Hand size={13} />}
              <span>{touchMode === 'trackpad' ? '触控板' : '直触'}</span>
            </button>
            <button
              type="button"
              className="touch-key-btn"
              onClick={onRightClick}
            >
              <MousePointerClick size={13} />
              <span>右键</span>
            </button>
            <button
              type="button"
              className="touch-key-btn"
              onClick={() => tapKey('KeyC', 'c', isMacHost ? { meta: true } : { ctrl: true })}
            >
              <Copy size={12} />
              <span>复制</span>
            </button>
            <button
              type="button"
              className="touch-key-btn"
              onClick={onPasteSync}
            >
              <ClipboardPaste size={12} />
              <span>粘贴</span>
            </button>
            <button
              type="button"
              className="touch-key-btn"
              onClick={() => {
                mobileInputRef.current?.blur();
                setExpanded(false);
              }}
              title="收起操控栏"
            >
              <ChevronDown size={14} />
            </button>
          </div>

          <div className="touch-dock-row">
            <button type="button" className="touch-key-btn mono" onClick={() => tapKey('Escape', 'Escape')}>
              Esc
            </button>
            <button type="button" className="touch-key-btn mono" onClick={() => tapKey('Tab', 'Tab')}>
              Tab
            </button>
            <button
              type="button"
              className={`touch-key-btn mono ${stickyCtrl ? 'active' : ''}`}
              onClick={() => setStickyCtrl((v) => !v)}
            >
              Ctrl
            </button>
            <button
              type="button"
              className={`touch-key-btn mono ${stickyAlt ? 'active' : ''}`}
              onClick={() => setStickyAlt((v) => !v)}
            >
              Alt
            </button>
            <button
              type="button"
              className={`touch-key-btn mono ${stickyShift ? 'active' : ''}`}
              onClick={() => setStickyShift((v) => !v)}
            >
              Shift
            </button>
            <button
              type="button"
              className={`touch-key-btn mono ${stickyMeta ? 'active' : ''}`}
              onClick={() => setStickyMeta((v) => !v)}
            >
              {isMacHost ? '⌘' : 'Win'}
            </button>
            <button type="button" className="touch-key-btn icon-only" onClick={() => tapKey('ArrowUp', 'ArrowUp')}>
              <ArrowUp size={13} />
            </button>
            <button type="button" className="touch-key-btn icon-only" onClick={() => tapKey('ArrowDown', 'ArrowDown')}>
              <ArrowDown size={13} />
            </button>
            <button type="button" className="touch-key-btn icon-only" onClick={() => tapKey('ArrowLeft', 'ArrowLeft')}>
              <ArrowLeft size={13} />
            </button>
            <button type="button" className="touch-key-btn icon-only" onClick={() => tapKey('ArrowRight', 'ArrowRight')}>
              <ArrowRight size={13} />
            </button>
            <button
              type="button"
              className="touch-key-btn mono"
              onClick={() => onSendInput({ kind: 'action', action: 'ctrl_alt_del' })}
            >
              CAD
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
