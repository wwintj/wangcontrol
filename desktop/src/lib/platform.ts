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

export function isTabletViewport(width = typeof window !== 'undefined' ? window.innerWidth : 1280): boolean {
  return isCoarsePointerDevice() && width > 768;
}
