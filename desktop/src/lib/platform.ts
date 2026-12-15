import { Capacitor } from '@capacitor/core';

export function isAndroidNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function isIOSNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

export function isCapacitorNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isElectronApp(): boolean {
  return Boolean(window.wangcontrol && window.wangcontrol.platform !== 'android' && window.wangcontrol.platform !== 'ios' && window.wangcontrol.platform !== 'web');
}

export function isCoarsePointerDevice(): boolean {
  if (isCapacitorNative()) return true;
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia('(pointer: coarse)').matches) return true;
  } catch {
    // ignore
  }
  return 'ontouchstart' in window && navigator.maxTouchPoints > 0;
}

export function isNarrowViewport(width = typeof window !== 'undefined' ? window.innerWidth : 1280): boolean {
  return width <= 768;
}

/**
 * True for phone-sized viewports in BOTH portrait AND landscape (short edge < 600px on Android/touch),
 * plus narrow desktop windows (width <= 768px). Prevents landscape rotation on a phone from
 * suddenly switching into the desktop side-by-side layout!
 */
export function isPhoneShellViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth <= 768) return true;
  if (isCapacitorNative() && Math.min(window.innerWidth, window.innerHeight) < 600) {
    return true;
  }
  return false;
}

export function isTabletViewport(width = typeof window !== 'undefined' ? window.innerWidth : 1280): boolean {
  return isCoarsePointerDevice() && !isPhoneShellViewport() && width > 768;
}
