import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import {
  deviceCommand, findAdbPath, launchBrowser, listDevices, noDeviceMessage, selectDevice,
} from '../scripts/pico-link.mjs';
import type {
  PicoBridgeStatus, XRLivePresence, XRLiveRole, XRLiveRoomModelState, XRLiveTelemetry,
} from '../src/xr/liveBridgeTypes';

interface AssetFile {
  name: string;
  buffer: Buffer;
}

interface Room {
  state: XRLiveRoomModelState | null;
  telemetry: XRLiveTelemetry | null;
  asset: { assetId: string; glb?: AssetFile; json?: AssetFile; updatedAt: number } | null;
  clients: Set<{ res: ServerResponse; role: XRLiveRole; clientId: string; connectedAt: number }>;
  lastHeadsetSeenAt: number | null;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody<T>(req: IncomingMessage, limit = 8 * 1024 * 1024): Promise<T> {
  const tooLarge = new HttpError(413, `请求体超过 ${limit / 1024 / 1024} MB。`);
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw tooLarge;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  // Keep the socket open to send a 413 even for chunked uploads.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) {
      req.resume();
      throw tooLarge;
    }
    chunks.push(chunk);
  }
  try {
    const value = bytes ? JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) : {};
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Return the same error for malformed JSON and invalid top-level values.
  }
  throw new HttpError(400, '请求体须为有效的 JSON 对象。');
}

function roomName(name?: string | null) {
  if (name != null && typeof name !== 'string') throw new HttpError(400, '房间名无效。');
  return name?.trim() || 'studio';
}

function presence(room: Room): XRLivePresence {
  const clients = [...room.clients];
  return {
    hostConnected: clients.some(client => client.role === 'host'),
    headsetConnected: clients.some(client => client.role === 'headset'),
    lastHeadsetSeenAt: room.lastHeadsetSeenAt,
  };
}

function event(name: string, data: unknown) {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

function broadcast(room: Room, eventName: string, data: unknown, excludeClientId?: string) {
  const message = event(eventName, data);
  for (const { clientId, res } of room.clients) {
    if (clientId === excludeClientId || res.destroyed) continue;
    if (eventName === 'telemetry' && res.writableNeedDrain) continue;
    res.write(message);
  }
}

function stream(req: IncomingMessage, res: ServerResponse, room: Room, params: URLSearchParams) {
  const role = params.get('role') || 'host';
  if (role !== 'host' && role !== 'headset') throw new HttpError(400, '无效的客户端角色。');
  const clientId = params.get('clientId') || randomUUID();
  const connectedAt = Date.now();
  const client = { res, role, clientId, connectedAt } as const;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  room.clients.add(client);
  if (role === 'headset') room.lastHeadsetSeenAt = connectedAt;
  const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
  const close = () => {
    clearInterval(ping);
    if (room.clients.delete(client)) broadcast(room, 'presence', presence(room));
  };
  req.once('close', close);
  res.once('close', close);

  broadcast(room, 'presence', presence(room));
  if (room.state) res.write(event('state', room.state));
  if (room.telemetry && connectedAt - room.telemetry.timestamp < 10_000) {
    res.write(event('telemetry', room.telemetry));
  }
}

function assetFile(data: unknown, name: unknown, fallback: string): AssetFile | undefined {
  if (data == null) return undefined;
  if (typeof data !== 'string' || !data || data.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(data.replace(/={1,2}$/, ''))) {
    throw new HttpError(400, '文件的 Base64 编码无效。');
  }
  const filename = typeof name === 'string' && name ? name.split(/[\\/]/).pop() || fallback : fallback;
  return { name: filename, buffer: Buffer.from(data, 'base64') };
}

async function uploadAsset(req: IncomingMessage, res: ServerResponse, room: Room) {
  const body = await readBody<{
    glbName?: string; glbBase64?: string; jsonName?: string; jsonBase64?: string;
  }>(req, 60 * 1024 * 1024);
  const glb = assetFile(body.glbBase64, body.glbName, 'model.glb');
  const manifest = assetFile(body.jsonBase64, body.jsonName, 'assembly.json');
  if (!glb && !manifest) throw new HttpError(400, '请上传 GLB 或 JSON 文件。');

  const assetId = randomUUID();
  const updatedAt = Date.now();
  room.asset = { assetId, glb, json: manifest, updatedAt };
  const importedAsset: XRLiveRoomModelState['importedAsset'] = {
    assetId, updatedAt, hasGlb: !!glb, hasJson: !!manifest, glbName: glb?.name, jsonName: manifest?.name,
  };
  json(res, { ok: true, importedAsset });
}

function downloadAsset(res: ServerResponse, room: Room, params: URLSearchParams) {
  const kind = params.get('kind');
  if (kind !== 'glb' && kind !== 'json') throw new HttpError(400, '文件类型须为 glb 或 json。');
  const file = room.asset?.[kind];
  if (!file || !room.asset) throw new HttpError(404, '未找到对应的模型文件。');
  const name = encodeURIComponent(file.name).replace(/['()*]/g, ch => '%' + ch.charCodeAt(0).toString(16));
  res.writeHead(200, {
    'Content-Type': kind === 'glb' ? 'model/gltf-binary' : 'application/json',
    'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''${name}`,
    'X-Asset-Id': room.asset.assetId,
  });
  res.end(file.buffer);
}

async function liveRequest(req: IncomingMessage, res: ServerResponse, url: URL, room: Room) {
  const roomId = roomName(url.searchParams.get('room'));
  switch (url.pathname) {
    case '/api/xr-live/stream':
      if (req.method === 'GET') return stream(req, res, room, url.searchParams);
      break;

    case '/api/xr-live/state': {
      if (req.method === 'GET') return json(res, { ok: true, state: room.state });
      if (req.method !== 'POST') break;
      const body = await readBody<Omit<XRLiveRoomModelState, 'room' | 'rev' | 'updatedAt'>>(req);
      if (!body.clientId || typeof body.clientId !== 'string' || typeof body.title !== 'string'
        || (body.source !== 'host' && body.source !== 'headset')) {
        throw new HttpError(400, '模型状态须包含 clientId、title 和有效的 source。');
      }
      const state = { ...body, room: roomId, rev: (room.state?.rev ?? 0) + 1, updatedAt: Date.now() };
      room.state = state;
      broadcast(room, 'state', state, state.clientId);
      return json(res, { ok: true, state });
    }

    case '/api/xr-live/telemetry': {
      if (req.method !== 'POST') break;
      const body = await readBody<XRLiveTelemetry>(req);
      if (!body.clientId || typeof body.clientId !== 'string' || !Number.isFinite(body.timestamp)
        || typeof body.immersive !== 'boolean'
        || !Array.isArray(body.headPosition) || body.headPosition.length !== 3 || !body.headPosition.every(Number.isFinite)
        || !Array.isArray(body.headQuaternion) || body.headQuaternion.length !== 4 || !body.headQuaternion.every(Number.isFinite)) {
        throw new HttpError(400, '头显遥测数据无效。');
      }
      room.telemetry = { ...body, room: roomId };
      room.lastHeadsetSeenAt = Date.now();
      broadcast(room, 'telemetry', room.telemetry, body.clientId);
      return json(res, { ok: true });
    }

    case '/api/xr-live/asset':
      if (req.method === 'GET') return downloadAsset(res, room, url.searchParams);
      if (req.method === 'POST') return uploadAsset(req, res, room);
      break;

    default:
      throw new HttpError(404, '未找到实时同步接口。');
  }
  throw new HttpError(405, '不支持该请求方法。');
}

function lanUrls(port: number) {
  const urls = new Set<string>();
  for (const addresses of Object.values(networkInterfaces())) {
    for (const { address, family, internal } of addresses ?? []) {
      if (family === 'IPv4' && !internal) urls.add(`http://${address}:${port}`);
    }
  }
  return [...urls];
}

// Start the TTL after settlement so a slow adb process never races another probe.
function cachedProbe<T>(load: (key: string) => Promise<T>, ttlMs: number) {
  const pending = new Map<string, Promise<T>>();
  return (key: string) => {
    let task = pending.get(key);
    if (!task) {
      task = load(key).finally(() => {
        setTimeout(() => pending.delete(key), ttlMs).unref();
      });
      pending.set(key, task);
    }
    return task;
  };
}

const run = promisify(execFile);
const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function createPicoHandler() {
  const devices = cachedProbe(listDevices, 3500);
  const capture = cachedProbe(async serial => {
    const adb = findAdbPath();
    if (!adb) throw new Error(noDeviceMessage);
    const { stdout } = await run(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], {
      encoding: 'buffer', timeout: 4000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    });
    if (!stdout.subarray(0, 4).equals(pngHeader)) throw new Error('头显未返回有效的 PNG 图像。');
    return stdout;
  }, 350);

  return async (req: IncomingMessage, res: ServerResponse, url: URL, room: Room, port: number) => {
    const adb = findAdbPath();
    const { pathname, searchParams } = url;
    if (pathname === '/api/pico/status') {
      if (req.method !== 'GET') throw new HttpError(405, '仅支持 GET 请求。');
      const status: PicoBridgeStatus = {
        bridgeAvailable: true,
        adbFound: !!adb,
        adbPath: adb,
        port,
        lanUrls: lanUrls(port),
        devices: adb ? await devices(adb).catch(() => []) : [],
        activeRoom: roomName(searchParams.get('room')),
        ...presence(room),
        lastStateRev: room.state?.rev ?? 0,
      };
      return json(res, status);
    }

    if (pathname === '/api/pico/screen') {
      if (req.method !== 'GET') throw new HttpError(405, '仅支持 GET 请求。');
      try {
        if (!adb) throw new Error(noDeviceMessage);
        const target = selectDevice(await devices(adb), searchParams.get('serial') || undefined);
        if (!target) throw new Error(noDeviceMessage);
        const png = await capture(target.serial);
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(png);
        return;
      } catch (error) {
        throw new HttpError(503, error instanceof Error ? error.message : '头显截屏失败。');
      }
    }

    if (pathname !== '/api/pico/launch' && pathname !== '/api/pico/cast') {
      throw new HttpError(404, '未找到 PICO 接口。');
    }
    if (req.method !== 'POST') throw new HttpError(405, '仅支持 POST 请求。');
    const body = await readBody<{ room?: string; serial?: string; url?: string }>(req);
    if ((body.serial != null && typeof body.serial !== 'string') || (body.url != null && typeof body.url !== 'string')) {
      throw new HttpError(400, '设备序列号和网址须为字符串。');
    }
    const target = adb && selectDevice(await devices(adb).catch(() => []), body.serial);
    if (!adb || !target) return json(res, { ok: false, error: noDeviceMessage });
    if (pathname === '/api/pico/launch') {
      return json(res, await launchBrowser(adb, target.serial, port, roomName(body.room), body.url));
    }

    const detail = await deviceCommand(adb, target.serial, [
      'shell', 'am', 'start', '-n', 'com.pvr.picocast/.MainActivity',
    ]).catch(() => deviceCommand(adb, target.serial, [
      'shell', 'monkey', '-p', 'com.pvr.picocast', '-c', 'android.intent.category.LAUNCHER', '1',
    ]));
    json(res, { ok: true, detail });
  };
}

function configure(server: ViteDevServer | PreviewServer) {
  const rooms = new Map<string, Room>();
  const picoRequest = createPicoHandler();

  server.middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith('/api/pico/') && !req.url?.startsWith('/api/xr-live/')) return next();
    res.setHeader('Cache-Control', 'no-store');
    try {
      // These handlers run before Vite's CORS middleware and control a local USB device.
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) {
        throw new HttpError(403, '仅允许同源请求。');
      }
      const url = new URL(req.url, 'http://localhost');
      const key = roomName(url.searchParams.get('room'));
      let room = rooms.get(key);
      if (!room) {
        room = { state: null, telemetry: null, asset: null, clients: new Set(), lastHeadsetSeenAt: null };
        rooms.set(key, room);
      }
      if (url.pathname.startsWith('/api/pico/')) {
        const address = server.httpServer?.address();
        const port = address && typeof address !== 'string' ? address.port : 5173;
        await picoRequest(req, res, url, room, port);
      } else {
        await liveRequest(req, res, url, room);
      }
    } catch (error) {
      if (res.headersSent) return res.end();
      const message = error instanceof Error ? error.message : '本地桥接服务异常。';
      json(res, { ok: false, error: message }, error instanceof HttpError ? error.status : 500);
    }
  });
}

export function picoBridgePlugin(): Plugin {
  return {
    name: 'pico-live-bridge',
    configureServer: configure,
    configurePreviewServer: configure,
  };
}
