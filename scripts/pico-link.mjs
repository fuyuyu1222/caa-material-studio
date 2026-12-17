// @ts-check
import { execFile } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

/** @typedef {import('../src/xr/liveBridgeTypes').PicoUsbDevice} PicoUsbDevice */
/** @typedef {import('../src/xr/liveBridgeTypes').PicoLaunchResult} PicoLaunchResult */

const run = promisify(execFile);
export const noDeviceMessage = '未检测到通过 USB 连接的 PICO 头显，请检查数据线并在头显内允许 USB 调试。';

/** @type {string | undefined} */
let cachedAdb;

/** @param {string} path */
function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// Shared with the Vite plugin. Only successful lookups are cached.
export function findAdbPath() {
  if (cachedAdb && executable(cachedAdb)) return cachedAdb;

  const candidates = [
    process.env.ADB_PATH,
    ...(process.env.PATH || '').split(delimiter).filter(Boolean).map(dir => join(dir, 'adb')),
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
    join(homedir(), 'Library/Android/sdk/platform-tools/adb'),
  ];
  for (const path of candidates) {
    if (path && executable(path)) return cachedAdb = resolve(path);
  }

  const unity = join(homedir(), 'unity');
  try {
    const versions = readdirSync(unity).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    for (const version of versions) {
      const path = join(unity, version, 'PlaybackEngines/AndroidPlayer/SDK/platform-tools/adb');
      if (executable(path)) return cachedAdb = path;
    }
  } catch {
    // Unity is optional.
  }
  return undefined;
}

/**
 * @param {string} adb
 * @returns {Promise<PicoUsbDevice[]>}
 */
export async function listDevices(adb) {
  const { stdout } = await run(adb, ['devices', '-l'], { timeout: 2500 });
  const devices = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [serial, state, ...fields] = line.trim().split(/\s+/);
    if (!state || serial === '*' || line.startsWith('List of devices')) continue;
    const model = fields.find(field => field.startsWith('model:'))?.slice(6);
    const product = fields.find(field => field.startsWith('product:'))?.slice(8);
    const device = fields.find(field => field.startsWith('device:'))?.slice(7);
    const isPico = /^PA/i.test(serial) || /pico|A[89]/i.test([model, product, device].join(' '));
    devices.push({ serial, state, model, product, isPico });
  }
  return devices;
}

/**
 * @param {PicoUsbDevice[]} devices
 * @param {string} [serial]
 */
export function selectDevice(devices, serial) {
  const ready = devices.filter(device => device.state === 'device');
  if (serial) return ready.find(device => device.serial === serial);
  return ready.find(device => device.isPico) ?? ready[0];
}

/**
 * @param {string} adb
 * @param {string} serial
 * @param {string[]} args
 */
export async function deviceCommand(adb, serial, args) {
  const { stdout, stderr } = await run(adb, ['-s', serial, ...args], { timeout: 5000 });
  // Some Android versions report failed activity starts with exit code 0.
  const output = [stdout, stderr].join('\n').trim();
  if (/^\s*(?:error\b|failure\b|exception\b|securityexception\b|no activities found)/im.test(output)) {
    throw new Error(output);
  }
  return output;
}

/**
 * @param {string} adb
 * @param {string} serial
 * @param {number} port
 * @param {string} room
 * @param {string} [customUrl]
 * @returns {Promise<PicoLaunchResult>}
 */
export async function launchBrowser(adb, serial, port, room, customUrl) {
  const url = customUrl || `http://localhost:${port}/#phase=2&mode=pico&sync=live&role=headset&room=${encodeURIComponent(room)}`;
  const result = { ok: false, serial, url, reversed: false, permissionsGranted: false, launched: false };
  try {
    if (!['http:', 'https:'].includes(new URL(url).protocol) || /[\r\n\0]/.test(url)) {
      throw new Error('启动地址须为 HTTP 或 HTTPS 网址。');
    }
    const socket = `tcp:${port}`;
    await deviceCommand(adb, serial, ['reverse', socket, socket]);
    result.reversed = true;

    const permissions = ['com.picovr.permission.SPATIAL_DATA', 'android.permission.CAMERA'];
    const grants = await Promise.allSettled(permissions.map(permission =>
      deviceCommand(adb, serial, ['shell', 'pm', 'grant', 'com.pico.browser', permission]),
    ));
    result.permissionsGranted = grants.every(grant => grant.status === 'fulfilled');

    // adb joins shell arguments on Android. Quote there too, including URL fragments with '&'.
    const quotedUrl = '"' + url.replace(/["\\$`]/g, '\\$&') + '"';
    const view = ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', quotedUrl];
    const detail = await deviceCommand(adb, serial, [
      ...view, '-n', 'com.pico.browser/com.google.android.apps.chrome.Main',
    ]).catch(() => deviceCommand(adb, serial, view));
    return { ...result, ok: true, launched: true, detail };
  } catch (error) {
    return { ...result, error: error instanceof Error ? error.message : String(error) };
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '5173' },
      room: { type: 'string', default: 'studio' },
      serial: { type: 'string' },
    },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口须为 1 到 65535 之间的整数。');
  const adb = findAdbPath();
  if (!adb) throw new Error('未找到 adb。请安装 Android SDK Platform-Tools 或设置 ADB_PATH。');
  console.log(`使用 ADB：${adb}`);
  const devices = await listDevices(adb);
  console.log(`检测到 ${devices.length} 台设备`);
  for (const device of devices) {
    console.log(`  ${device.serial}  ${device.state}  ${device.model || device.product || ''}${device.isPico ? '  [PICO]' : ''}`);
  }
  const target = selectDevice(devices, values.serial);
  if (!target) throw new Error(values.serial ? `设备 ${values.serial} 未连接或未授权。` : noDeviceMessage);

  console.log(`正在连接 ${target.serial} 并设置 USB 端口转发…`);
  const result = await launchBrowser(adb, target.serial, port, values.room || 'studio');
  if (result.reversed) {
    console.log(`USB 端口转发已启用，头显 localhost:${port} 指向本机端口 ${port}。`);
    if (result.permissionsGranted) console.log('已授予空间数据和相机权限。');
    else console.warn('部分权限未能自动授予，请按头显内的提示确认。');
  }
  if (!result.ok) throw new Error(result.error);
  console.log(`已发送浏览器启动指令，请确保本机服务正在运行。\n${result.url}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('连接失败：', error.message);
    process.exitCode = 1;
  });
}
