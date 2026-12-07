export interface WebXRCapability {
  checked: boolean;
  supported: boolean;
  isSecureContext: boolean;
  isPicoBrowser: boolean;
  reasonZh: string;
}

export interface WebXRSessionBundle {
  session: XRSession;
  hasDomOverlay: boolean;
  hasHitTest: boolean;
}

export async function probeWebXRArSupport(): Promise<WebXRCapability> {
  if (typeof window === 'undefined') {
    return { checked: true, supported: false, isSecureContext: false, isPicoBrowser: false, reasonZh: '非浏览器环境' };
  }

  const ua = navigator.userAgent || '';
  const isPicoBrowser = /Pico|PICO/i.test(ua);
  const isSecureContext = window.isSecureContext;

  if (!isSecureContext) {
    return {
      checked: true,
      supported: false,
      isSecureContext: false,
      isPicoBrowser,
      reasonZh:
        'PICO 4 Ultra 的 WebXR 彩色透视（immersive-ar）要求 HTTPS 安全域名（如 Cloudflare Pages / Vercel 线上地址，或 ADB 端口转发的 localhost）。当前为非 HTTPS 局域网地址，请先部署到 HTTPS 后用 PICO 浏览器打开，或使用「Rokid Max 2」/「桌面 MR 模拟」。',
    };
  }

  const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
  if (!xr) {
    return {
      checked: true,
      supported: false,
      isSecureContext: true,
      isPicoBrowser,
      reasonZh:
        '当前浏览器未暴露 WebXR 接口（例如桌面浏览器、iOS Safari 或直连的 Rokid 屏幕镜像）。请在 PICO 4 Ultra 的「PICO 浏览器」中打开本页启用 6DoF 彩色透视；若佩戴 Rokid Max 2 (RA301)，请直接切换右侧「Rokid Max 2」光学透视模式。',
    };
  }

  try {
    const ok = await xr.isSessionSupported('immersive-ar');
    if (ok) {
      return {
        checked: true,
        supported: true,
        isSecureContext: true,
        isPicoBrowser,
        reasonZh: isPicoBrowser
          ? '已检测到 PICO 4 Ultra WebXR 彩色透视（immersive-ar），支持 1:1 实景叠影、手柄摇杆校准与 3D 空间指引面板。'
          : '已检测到 WebXR 透视 AR（immersive-ar），可直接进入 1:1 实景空间叠影。',
      };
    }
    return {
      checked: true,
      supported: false,
      isSecureContext: true,
      isPicoBrowser,
      reasonZh:
        '当前设备不支持 immersive-ar 透视会话。请在 PICO 4 Ultra「PICO 浏览器」中打开本页；若佩戴 Rokid Max 2 (RA301)，请切换至「Rokid Max 2」纯黑底光学透视/3D SBS 模式。',
    };
  } catch {
    return {
      checked: true,
      supported: false,
      isSecureContext: true,
      isPicoBrowser,
      reasonZh: '检测 WebXR 能力时受限，请改用「Rokid Max 2」光学透视、「摄像头 AR」或「桌面 MR 模拟」。',
    };
  }
}

/**
 * PICO 4 Ultra safe immersive-ar session bootstrap:
 * Keeps hit-test / dom-overlay / plane-detection / hand-tracking strictly inside optionalFeatures
 * so PICO OS 5 PICO Browser never throws NotSupportedError.
 */
export async function requestImmersiveArSession(domOverlayRoot?: HTMLElement | null): Promise<WebXRSessionBundle> {
  const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
  if (!xr) {
    throw new Error('当前浏览器不支持 WebXR。');
  }

  const optionalFeatures: string[] = [
    'local-floor',
    'bounded-floor',
    'hit-test',
    'plane-detection',
    'anchors',
    'hand-tracking',
  ];
  const init: XRSessionInit = {
    optionalFeatures,
  };

  if (domOverlayRoot) {
    optionalFeatures.push('dom-overlay');
    (init as XRSessionInit & { domOverlay?: { root: HTMLElement } }).domOverlay = {
      root: domOverlayRoot,
    };
  }

  let session: XRSession;
  try {
    session = await xr.requestSession('immersive-ar', init);
  } catch {
    // Graceful fallback if PICO Browser rejects dom-overlay or extended features
    session = await xr.requestSession('immersive-ar', {
      optionalFeatures: ['local-floor', 'hit-test', 'hand-tracking'],
    });
  }

  const enabled = (session as XRSession & { enabledFeatures?: string[] }).enabledFeatures;
  const hasDomOverlay = Boolean((session as XRSession & { domOverlayState?: unknown }).domOverlayState);
  const hasHitTest =
    typeof session.requestHitTestSource === 'function' && (!enabled || enabled.includes('hit-test'));

  return { session, hasDomOverlay, hasHitTest };
}
