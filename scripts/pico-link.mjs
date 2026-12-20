// @ts-check
import { execFile } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

/** @typedef {import('../src/xr/liveBridgeTypes').PicoUsbDevice} PicoUsbDevice */
/** @typedef {import('../src/xr/liveBridgeTypes').PicoLaunchResult} PicoLaunchResult */

const run = promisify(execFile);
const bundledTools = fileURLToPath(new URL('../tools/platform-tools/', import.meta.url));
export const noDeviceMessage = '未检测到通过 USB 连接的 PICO 头显，请检查数据线并在头显内允许 USB 调试。';

/** @type {string | undefined} */
let cachedAdb;

/**
 * @param {string} path
 * @param {boolean} windows
 */
function executable(path, windows) {
  try {
    accessSync(path, windows ? constants.F_OK : constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** @param {string} [value] */
function unquote(value = '') {
  return value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

/** @param {boolean} windows */
function* adbCandidates(windows) {
  const adbName = windows ? 'adb.exe' : 'adb';
  const env = process.env;
  const configured = unquote(env.ADB_PATH);
  if (configured) {
    yield configured;
    yield join(configured, adbName);
  }
  for (const root of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT].map(unquote)) {
    if (root) yield join(root, 'platform-tools', adbName);
  }
  yield join(bundledTools, adbName);

  const delimiter = windows ? win32.delimiter : posix.delimiter;
  for (const dir of (env.PATH || '').split(delimiter).map(unquote)) {
    if (dir) yield join(dir, adbName);
  }

  const home = homedir();
  if (windows) {
    const local = unquote(env.LOCALAPPDATA);
    if (local) yield join(local, 'Android/Sdk/platform-tools', adbName);
    yield join(home, 'AppData/Local/Android/Sdk/platform-tools', adbName);
    yield join(unquote(env.USERPROFILE) || home, 'scoop/shims', adbName);
    yield join('C:/ProgramData/chocolatey/bin', adbName);
    yield join('C:/Android/platform-tools', adbName);
    yield join('C:/platform-tools', adbName);
    yield join('C:/adb', adbName);
  } else {
    yield '/opt/homebrew/bin/adb';
    yield '/usr/local/bin/adb';
    yield join(home, 'Library/Android/sdk/platform-tools/adb');
    yield join(home, 'Android/Sdk/platform-tools/adb');
  }

  const editors = windows
    ? ['C:/Program Files/Unity/Hub/Editor', 'D:/Program Files/Unity/Hub/Editor']
    : [join(home, 'unity')];
  const unityAdb = join(windows ? 'Editor/Data' : '', 'PlaybackEngines/AndroidPlayer/SDK/platform-tools', adbName);
  for (const root of editors) {
    let versions;
    try {
      versions = readdirSync(root).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    } catch {
      continue; // Unity and each drive are optional.
    }
    for (const version of versions) {
      yield join(root, version, unityAdb);
    }
  }
  if (windows) yield join('C:/Program Files/Unity', unityAdb);
}

/**
 * Cache successful host lookups for Vite polling. Explicit platform probes are independent.
 * @param {NodeJS.Platform} [platform]
 */
export function findAdbPath(platform) {
  const windows = (platform ?? process.platform) === 'win32';
  if (!platform && cachedAdb && executable(cachedAdb, windows)) return cachedAdb;

  for (const path of adbCandidates(windows)) {
    if (!executable(path, windows)) continue;
    const absolute = resolve(path);
    if (!platform) cachedAdb = absolute;
    return absolute;
  }
  return undefined;
}

/**
 * @param {string} adb
 * @returns {Promise<PicoUsbDevice[]>}
 */
export async function listDevices(adb) {
  const { stdout } = await run(adb, ['devices', '-l'], { timeout: 2500, windowsHide: true });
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
  const { stdout, stderr } = await run(adb, ['-s', serial, ...args], { timeout: 5000, windowsHide: true });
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

    // adb joins arguments for Android's shell. Keep the entire URL in one literal argument.
    const quotedUrl = "'" + url.replace(/'/g, "'\\''") + "'";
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
  if (!adb) {
    throw new Error('未找到 adb。请设置 ADB_PATH 指向可执行文件或其所在目录，或将 platform-tools 中的 adb（Windows 为 adb.exe）及配套文件放入 material-studio/tools/platform-tools/。');
  }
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
