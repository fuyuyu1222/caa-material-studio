import type {
  PicoBridgeStatus, PicoLaunchResult, XRLivePresence, XRLiveRole, XRLiveRoomModelState, XRLiveTelemetry,
} from './liveBridgeTypes';
import { exportAssemblyFile } from '../exporters/xrExport';
import type { XRAssemblyAsset } from './types';

export type ImportedModel = { asset: XRAssemblyAsset; files?: File[] };

type ImportedAsset = NonNullable<XRLiveRoomModelState['importedAsset']>;
type StateResponse = { ok: boolean; state: XRLiveRoomModelState | null };
type CastResult = { ok: boolean; detail?: string; error?: string };

export function generateClientId(role: XRLiveRole): string {
  // randomUUID is unavailable on some headsets and non-secure LAN origins.
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${role}-${id}`;
}

function liveUrl(path: string, room: string, params?: Record<string, string>) {
  return `/api/xr-live/${path}?${new URLSearchParams({ room, ...params })}`;
}

async function requestJson<T>(url: string, payload?: unknown): Promise<T | null> {
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      ...(payload === undefined ? {} : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    // Static deployments may also return the SPA HTML fallback with a 200.
    return null;
  }
}

export async function fetchPicoBridgeStatus(room: string): Promise<PicoBridgeStatus | null> {
  const status = await requestJson<PicoBridgeStatus>(`/api/pico/status?${new URLSearchParams({ room })}`);
  return typeof status?.bridgeAvailable === 'boolean' ? status : null;
}

export async function launchPicoUsbSession(room: string, serial?: string): Promise<PicoLaunchResult> {
  return await requestJson<PicoLaunchResult>('/api/pico/launch', { room, serial })
    ?? { ok: false, error: '无法连接本地 PICO 桥接服务。' };
}

export async function triggerPicoCast(serial?: string): Promise<CastResult> {
  return await requestJson<CastResult>('/api/pico/cast', { serial })
    ?? { ok: false, error: '无法启动 PICO 投屏，请检查本地桥接服务和头显连接。' };
}

export async function pushLiveRoomState(
  room: string,
  payload: Omit<XRLiveRoomModelState, 'room' | 'rev' | 'updatedAt'>,
): Promise<XRLiveRoomModelState | null> {
  const result = await requestJson<StateResponse>(liveUrl('state', room), payload);
  return result?.ok ? result.state : null;
}

export async function fetchLiveRoomState(room: string): Promise<XRLiveRoomModelState | null> {
  const result = await requestJson<StateResponse>(liveUrl('state', room));
  return result?.ok ? result.state : null;
}

export async function pushLiveTelemetry(room: string, payload: XRLiveTelemetry): Promise<boolean> {
  const result = await requestJson<{ ok: boolean }>(liveUrl('telemetry', room), payload);
  return result?.ok === true;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result as string;
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new Error('文件读取已取消。'));
    reader.readAsDataURL(file);
  });
}

export async function uploadLiveImportedAsset(
  room: string,
  { asset, files }: ImportedModel,
): Promise<XRLiveRoomModelState['importedAsset'] | null> {
  if (!files) return null;
  try {
    const glbFile = asset.modelImport || files.some(f => /\.bin$/i.test(f.name))
      ? await exportAssemblyFile(asset) : files.find(f => /\.(glb|gltf)$/i.test(f.name));
    const jsonFile = files.find(f => /\.json$/i.test(f.name));
    if (!glbFile && !jsonFile) return null;
    if ((glbFile?.size ?? 0) + (jsonFile?.size ?? 0) >= 45 * 1024 * 1024) return null;
    const result = await requestJson<{ ok: boolean; importedAsset: ImportedAsset }>(liveUrl('asset', room), {
      glbName: glbFile?.name,
      glbBase64: glbFile && await readBase64(glbFile),
      jsonName: jsonFile?.name,
      jsonBase64: jsonFile && await readBase64(jsonFile),
    });
    return result?.ok ? result.importedAsset : null;
  } catch {
    return null;
  }
}

export async function downloadLiveImportedAssetFiles(room: string, meta: ImportedAsset): Promise<File[]> {
  async function download(kind: 'glb' | 'json', name: string) {
    const response = await fetch(liveUrl('asset', room, { kind }), { cache: 'no-store' });
    if (!response.ok) throw new Error(`下载 ${name} 失败（HTTP ${response.status}）。`);
    // A new upload may have replaced one of the files while the pair was in transit.
    const assetId = response.headers.get('X-Asset-Id');
    if (assetId && assetId !== meta.assetId) throw new Error('房间模型已更新，请重新同步。');
    const blob = await response.blob();
    if (blob.type.startsWith('text/html')) throw new Error('本地模型下载服务不可用。');
    return new File([blob], name, { type: blob.type, lastModified: meta.updatedAt });
  }

  const files: Promise<File>[] = [];
  if (meta.hasGlb) files.push(download('glb', meta.glbName || 'model.glb'));
  if (meta.hasJson) files.push(download('json', meta.jsonName || 'assembly.json'));
  return Promise.all(files);
}

export function connectLiveRoomStream(opts: {
  room: string;
  role: XRLiveRole;
  clientId: string;
  onState?: (state: XRLiveRoomModelState) => void;
  onTelemetry?: (telemetry: XRLiveTelemetry) => void;
  onPresence?: (presence: XRLivePresence) => void;
  onConnectionChange?: (connected: boolean) => void;
}): () => void {
  const { room, role, clientId, onConnectionChange } = opts;
  if (typeof EventSource === 'undefined') {
    onConnectionChange?.(false);
    return () => {};
  }

  const source = new EventSource(liveUrl('stream', room, { role, clientId }));
  const controller = new AbortController();
  function listen<T>(name: string, callback?: (value: T) => void) {
    if (!callback) return;
    source.addEventListener(name, (event: MessageEvent<string>) => {
      let data: T;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      callback(data);
    }, { signal: controller.signal });
  }
  listen('state', opts.onState);
  listen('telemetry', opts.onTelemetry);
  listen('presence', opts.onPresence);
  source.onopen = () => onConnectionChange?.(true);
  // Let EventSource reconnect on transient network errors and replay the latest snapshot.
  source.onerror = () => onConnectionChange?.(false);

  return () => {
    if (controller.signal.aborted) return;
    controller.abort();
    source.onopen = source.onerror = null;
    source.close();
    onConnectionChange?.(false);
  };
}
