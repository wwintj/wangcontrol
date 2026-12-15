import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  CornerDownLeft,
  Delete,
  Hand,
  Keyboard,
  Minimize2,
  MousePointer2,
  MousePointerClick,
  RotateCcw,
  RotateCw,
  Send,
  SlidersHorizontal,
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
  onKeyboardOpenChange?: (open: boolean) => void;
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
  onKeyboardOpenChange,
}) => {
  const [dockState, setDockState] = useState<'orb' | 'mini' | 'expanded'>('mini');
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [inputMode, setInputMode] = useState<'live' | 'draft'>('live');
  const [inputValue, setInputValue] = useState('');
  const [lastSentHint, setLastSentHint] = useState('');
  const [stickyCtrl, setStickyCtrl] = useState(false);
  const [stickyAlt, setStickyAlt] = useState(false);
  const [stickyShift, setStickyShift] = useState(false);
  const [stickyMeta, setStickyMeta] = useState(false);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const lastCompCommitRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const sentHintTimerRef = useRef<number | null>(null);
  const bsRepeatDelayRef = useRef<number | null>(null);
  const bsRepeatIntervalRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (sentHintTimerRef.current) window.clearTimeout(sentHintTimerRef.current);
      if (bsRepeatDelayRef.current) window.clearTimeout(bsRepeatDelayRef.current);
      if (bsRepeatIntervalRef.current) window.clearInterval(bsRepeatIntervalRef.current);
    };
  }, []);

  const flashSentHint = (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const clipped = clean.length > 14 ? `${clean.slice(0, 14)}…` : clean;
    setLastSentHint(`已发: ${clipped}`);
    if (sentHintTimerRef.current) window.clearTimeout(sentHintTimerRef.current);
    sentHintTimerRef.current = window.setTimeout(() => {
      setLastSentHint('');
      sentHintTimerRef.current = null;
    }, 2400);
  };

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

  const setKeyboardState = (open: boolean) => {
    setKeyboardOpen((prev) => {
      if (prev !== open) onKeyboardOpenChange?.(open);
      return open;
    });
  };

  const openSoftKeyboard = () => {
    // Never expand the tall 4-row dock on top of the Android soft keyboard:
    // show only the ultra-slim 38px single-row keyboard bar and focus synchronously inside the click gesture.
    if (dockState === 'expanded') setDockState('mini');
    setKeyboardState(true);
    mobileInputRef.current?.focus({ preventScroll: true });
    window.setTimeout(() => {
      mobileInputRef.current?.focus({ preventScroll: true });
    }, 30);
  };

  const closeSoftKeyboard = () => {
    stopBackspaceRepeat();
    composingRef.current = false;
    mobileInputRef.current?.blur();
    setKeyboardState(false);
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
    flashSentHint(text);
  };

  const flushDraftText = (alsoEnter = false) => {
    const val = inputValue;
    if (val) {
      commitMobileText(val);
      setInputValue('');
      if (mobileInputRef.current) mobileInputRef.current.value = '';
      if (alsoEnter) {
        window.setTimeout(() => tapKey('Enter', 'Enter'), 20);
      }
    } else if (alsoEnter) {
      tapKey('Enter', 'Enter');
    }
  };

  const stopBackspaceRepeat = () => {
    if (bsRepeatDelayRef.current) {
      window.clearTimeout(bsRepeatDelayRef.current);
      bsRepeatDelayRef.current = null;
    }
    if (bsRepeatIntervalRef.current) {
      window.clearInterval(bsRepeatIntervalRef.current);
      bsRepeatIntervalRef.current = null;
    }
  };

  const startBackspaceRepeat = () => {
    stopBackspaceRepeat();
    if (inputMode === 'draft' && inputValue.length > 0) {
      setInputValue((prev) => prev.slice(0, -1));
      return;
    }
    tapKey('Backspace', 'Backspace');
    bsRepeatDelayRef.current = window.setTimeout(() => {
      bsRepeatIntervalRef.current = window.setInterval(() => {
        tapKey('Backspace', 'Backspace');
      }, 75);
    }, 360);
  };

  const handleMobileKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing) return;

    if (inputMode === 'draft') {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        flushDraftText(false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        tapKey('Escape', 'Escape');
      } else if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        tapKey('Tab', 'Tab');
      } else if (e.key === 'Backspace' && inputValue.length === 0) {
        e.preventDefault();
        e.stopPropagation();
        tapKey('Backspace', 'Backspace');
      }
      return;
    }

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

  const keepInputFocus = (e: React.MouseEvent | React.PointerEvent) => {
    e.preventDefault();
  };

  return (
    <div
      className={`touch-dock ${keyboardOpen ? 'kbd-active' : dockState}`}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Ultra-slim 38px single-row keyboard bar: always mounted (hidden when closed) so focus() is synchronous inside click */}
      <div className={`touch-kbd-bar ${keyboardOpen ? 'open' : 'closed'}`}>
        <button
          type="button"
          className={`touch-kbd-mode ${inputMode === 'draft' ? 'draft' : ''}`}
          onMouseDown={keepInputFocus}
          onClick={() => {
            const next = inputMode === 'live' ? 'draft' : 'live';
            if (next === 'live' && inputValue) {
              commitMobileText(inputValue);
              setInputValue('');
            }
            setInputMode(next);
            mobileInputRef.current?.focus({ preventScroll: true });
          }}
          title={inputMode === 'live' ? '当前：实时直发（点此切为整句草稿模式）' : '当前：整句草稿模式（打完点发送，点此切回实时直发）'}
        >
          {inputMode === 'live' ? '直发' : '草稿'}
        </button>

        <input
          ref={mobileInputRef}
          type="text"
          className="touch-kbd-input"
          aria-label="移动端远程键盘输入"
          enterKeyHint={inputMode === 'draft' ? 'send' : 'enter'}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          value={inputValue}
          placeholder={
            inputMode === 'draft'
              ? '输入整句后点发送…'
              : lastSentHint || '打字实时发往远程…'
          }
          onFocus={() => setKeyboardState(true)}
          onBlur={() => {
            stopBackspaceRepeat();
            composingRef.current = false;
            setKeyboardState(false);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const txt = e.data || e.currentTarget.value;
            if (inputMode === 'live') {
              setInputValue('');
              e.currentTarget.value = '';
              if (txt) {
                lastCompCommitRef.current = { text: txt, at: performance.now() };
                commitMobileText(txt);
              }
            } else {
              setInputValue(e.currentTarget.value);
            }
          }}
          onChange={(e) => {
            const val = e.currentTarget.value;
            if (inputMode === 'draft' || composingRef.current) {
              setInputValue(val);
              return;
            }
            setInputValue('');
            e.currentTarget.value = '';
            if (
              val &&
              !(val === lastCompCommitRef.current.text && performance.now() - lastCompCommitRef.current.at < 80)
            ) {
              commitMobileText(val);
            }
          }}
          onKeyDown={handleMobileKeyDown}
        />

        {inputMode === 'draft' && inputValue.length > 0 ? (
          <button
            type="button"
            className="touch-kbd-btn send"
            onMouseDown={keepInputFocus}
            onClick={() => flushDraftText(false)}
            title="发送整句到远程光标处"
          >
            <Send size={13} />
            <span>发送</span>
          </button>
        ) : (
          <button
            type="button"
            className="touch-kbd-btn icon"
            onMouseDown={(e) => {
              e.preventDefault();
              startBackspaceRepeat();
            }}
            onMouseUp={stopBackspaceRepeat}
            onMouseLeave={stopBackspaceRepeat}
            onTouchStart={(e) => {
              e.stopPropagation();
              e.preventDefault();
              startBackspaceRepeat();
            }}
            onTouchEnd={(e) => {
              e.stopPropagation();
              stopBackspaceRepeat();
            }}
            onTouchCancel={stopBackspaceRepeat}
            title="退格删除（长按连删）"
            aria-label="退格"
          >
            <Delete size={14} />
          </button>
        )}

        <button
          type="button"
          className="touch-kbd-btn icon"
          onMouseDown={keepInputFocus}
          onClick={() => (inputMode === 'draft' && inputValue ? flushDraftText(true) : tapKey('Enter', 'Enter'))}
          title="发送回车键"
          aria-label="回车"
        >
          <CornerDownLeft size={14} />
        </button>

        <button
          type="button"
          className="touch-kbd-btn mono"
          onMouseDown={keepInputFocus}
          onClick={() => tapKey('Escape', 'Escape')}
          title="Esc"
        >
          Esc
        </button>

        <button
          type="button"
          className="touch-kbd-btn mono"
          onMouseDown={keepInputFocus}
          onClick={() => tapKey('Tab', 'Tab')}
          title="Tab"
        >
          Tab
        </button>

        <button
          type="button"
          className={`touch-kbd-btn mono ${stickyCtrl ? 'active' : ''}`}
          onMouseDown={keepInputFocus}
          onClick={() => setStickyCtrl((v) => !v)}
          title="粘滞 Ctrl 修饰键"
        >
          Ctrl
        </button>

        <button
          type="button"
          className="touch-kbd-btn icon dismiss"
          onMouseDown={keepInputFocus}
          onClick={closeSoftKeyboard}
          title="收起键盘并恢复完整视野"
          aria-label="收起键盘"
        >
          <ChevronDown size={15} />
        </button>
      </div>

      {!keyboardOpen && (dockState === 'orb' ? (
        <button
          type="button"
          className={`touch-dock-orb ${touchZoom > 1.04 || isLandscape ? 'accented' : ''}`}
          onClick={() => setDockState('mini')}
          title="展开触控操作栏"
          aria-label="展开触控操作栏"
        >
          <SlidersHorizontal size={16} />
          {touchZoom > 1.04 && <span className="touch-orb-zoom">{Math.round(touchZoom * 100)}%</span>}
        </button>
      ) : dockState === 'mini' ? (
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
            title="单击切换缩放档位（完整 / 撑满 / 特写），也支持双指捏合自由缩放"
          >
            <ZoomIn size={13} />
            <span>{Math.round(touchZoom * 100)}%</span>
          </button>
          <button
            type="button"
            className="touch-pill-btn"
            onClick={onToggleTouchMode}
            title={
              touchMode === 'trackpad'
                ? '当前：触控板（放大后光标贴边自动跟随），点击切为直触'
                : '当前：直触（放大后单指拖动画布，轻点点击），点击切为触控板'
            }
          >
            {touchMode === 'trackpad' ? <MousePointer2 size={13} /> : <Hand size={13} />}
            <span>{touchMode === 'trackpad' ? '触控板' : '直触'}</span>
          </button>
          <button
            type="button"
            className="touch-pill-btn icon-only"
            onClick={openSoftKeyboard}
            title="呼出极简键盘输入条"
          >
            <Keyboard size={14} />
          </button>
          <button
            type="button"
            className="touch-pill-btn primary"
            onClick={() => setDockState('expanded')}
            title="展开快捷键操控栏"
          >
            <ChevronUp size={14} />
            <span>操控</span>
          </button>
          <button
            type="button"
            className="touch-pill-btn icon-only subtle"
            onClick={() => setDockState('orb')}
            title="贴边收起为小圆球（完全不遮挡画面）"
            aria-label="收起为悬浮圆球"
          >
            <Minimize2 size={13} />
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
              className="touch-key-btn"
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
              className="touch-key-btn icon-only"
              onClick={() => {
                mobileInputRef.current?.blur();
                setDockState('mini');
              }}
              title="收起快捷键栏"
            >
              <ChevronDown size={14} />
            </button>
            <button
              type="button"
              className="touch-key-btn icon-only"
              onClick={() => {
                mobileInputRef.current?.blur();
                setDockState('orb');
              }}
              title="收起为悬浮小圆球"
            >
              <Minimize2 size={13} />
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
      ))}
    </div>
  );
};
