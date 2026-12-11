/**
 * @file platform.ts
 * @description Lightweight OS & input-platform detection for ergonomic tweaks
 * (keyboard shortcut labels, iOS/Android/macOS/Windows behavior) without changing visual design.
 */

export type ClientOS = 'ios' | 'android' | 'mac' | 'windows' | 'other';

export interface PlatformInfo {
  os: ClientOS;
  isIOS: boolean;
  isAndroid: boolean;
  isMac: boolean;
  isWindows: boolean;
  isApple: boolean;
  isMobileOS: boolean;
  modKeyLabel: '⌘' | 'Ctrl';
  shortcuts: {
    undo: string;
    redo: string;
    copy: string;
    paste: string;
    find: string;
  };
}

let cachedPlatform: PlatformInfo | null = null;

export function detectClientOS(): ClientOS {
  if (typeof navigator === 'undefined') return 'other';

  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string; mobile?: boolean };
  };
  const ua = nav.userAgent || '';
  const platform = nav.userAgentData?.platform || nav.platform || '';

  // iPadOS 13+ often reports Macintosh in UA while supporting multi-touch
  const isIPadOS =
    /Mac/i.test(platform) && typeof nav.maxTouchPoints === 'number' && nav.maxTouchPoints > 1;

  if (/iPhone|iPad|iPod/i.test(ua) || /iPhone|iPad|iPod/i.test(platform) || isIPadOS) {
    return 'ios';
  }
  if (/Android/i.test(ua) || /Android/i.test(platform)) {
    return 'android';
  }
  if (/Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua)) {
    return 'mac';
  }
  if (/Win/i.test(platform) || /Windows/i.test(ua)) {
    return 'windows';
  }
  return 'other';
}

export function getPlatformInfo(): PlatformInfo {
  if (cachedPlatform) return cachedPlatform;

  const os = detectClientOS();
  const isIOS = os === 'ios';
  const isAndroid = os === 'android';
  const isMac = os === 'mac';
  const isWindows = os === 'windows';
  const isApple = isMac || isIOS;
  const isMobileOS = isIOS || isAndroid;

  const modKeyLabel: '⌘' | 'Ctrl' = isApple ? '⌘' : 'Ctrl';
  const shortcuts = isApple
    ? {
        undo: '⌘Z',
        redo: '⌘⇧Z',
        copy: '⌘C',
        paste: '⌘V',
        find: '⌘F',
      }
    : {
        undo: 'Ctrl+Z',
        redo: 'Ctrl+Y',
        copy: 'Ctrl+C',
        paste: 'Ctrl+V',
        find: 'Ctrl+F',
      };

  const info: PlatformInfo = {
    os,
    isIOS,
    isAndroid,
    isMac,
    isWindows,
    isApple,
    isMobileOS,
    modKeyLabel,
    shortcuts,
  };

  if (typeof navigator !== 'undefined') {
    cachedPlatform = info;
  }
  return info;
}

export const PLATFORM_SHORTCUTS = getPlatformInfo().shortcuts;
