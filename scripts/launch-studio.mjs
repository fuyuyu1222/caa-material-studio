// @ts-check
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findAdbPath, listDevices } from './pico-link.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = Number(process.env.PORT) || 5173;
const START_HASH = '/#phase=2';

/**
 * Direct loopback HTTP GET (bypasses any HTTP_PROXY / Clash proxy settings).
 * @param {number} port
 * @returns {Promise<{ ok: boolean; bridgeAvailable?: boolean }>}
 */
function probeBridge(port) {
  return new Promise(resolveProbe => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: '/api/pico/status', timeout: 1200 },
      res => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { raw += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) return resolveProbe({ ok: false });
          try {
            const data = JSON.parse(raw);
            resolveProbe({ ok: true, bridgeAvailable: data?.bridgeAvailable === true });
          } catch {
            resolveProbe({ ok: false });
          }
        });
      },
    );
    req.on('error', () => resolveProbe({ ok: false }));
    req.on('timeout', () => {
      req.destroy();
      resolveProbe({ ok: false });
    });
  });
}

/** @param {string} url */
function openBrowser(url) {
  if (process.env.NO_OPEN === '1') return;
  let child;
  if (process.platform === 'darwin') {
    child = spawn('open', [url], { detached: true, stdio: 'ignore' });
  } else if (process.platform === 'win32') {
    child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
  } else {
    child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  }
  child.on('error', () => {
    console.log(`请手动在浏览器打开：${url}`);
  });
  child.unref();
}

function hasNativeDeps() {
  const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(viteBin)) return false;
  const esbuildPlatform = join(ROOT, 'node_modules', '@esbuild', `${process.platform}-${process.arch}`);
  return existsSync(esbuildPlatform);
}

function runNpmInstallOnce(registry) {
  return new Promise((resolveInstall, rejectInstall) => {
    const isWin = process.platform === 'win32';
    const args = ['install', '--no-audit', '--no-fund', ...(registry ? [`--registry=${registry}`] : [])];
    const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const child = isWin && existsSync(npmCli)
      ? spawn(process.execPath, [npmCli, ...args], { cwd: ROOT, stdio: 'inherit' })
      : spawn(isWin ? 'npm.cmd' : 'npm', args, { cwd: ROOT, stdio: 'inherit', shell: isWin });
    child.on('error', rejectInstall);
    child.on('exit', code => {
      if (code === 0) resolveInstall(undefined);
      else rejectInstall(new Error(`npm install 退出码为 ${code}`));
    });
  });
}

async function runNpmInstall() {
  try {
    await runNpmInstallOnce('https://registry.npmmirror.com');
  } catch {
    console.log('国内镜像安装未完成，正在切换官方源重试…');
    await runNpmInstallOnce();
  }
}

async function checkAdb() {
  const adb = findAdbPath();
  if (!adb) {
    console.log('【ADB 提示】暂未检测到 ADB（不影响电脑打开工作台）。');
    if (process.platform === 'win32') {
      console.log('  如需 USB 直连 PICO：请双击「一键配置环境_Windows.bat」自动下载 platform-tools，');
      console.log(`  或手动解压放入：${join(ROOT, 'tools', 'platform-tools')}`);
    } else if (process.platform === 'darwin') {
      console.log('  如需 USB 直连 PICO：请双击「一键配置环境_macOS.command」自动下载 platform-tools，');
      console.log(`  或手动放入 ${join(ROOT, 'tools', 'platform-tools')}`);
    } else {
      console.log('  如需 USB 直连 PICO：请安装 Android platform-tools（例如 brew install android-platform-tools）');
      console.log(`  或放入 ${join(ROOT, 'tools', 'platform-tools')}`);
    }
    return;
  }
  console.log(`【ADB 已就绪】${adb}`);
  const devices = await listDevices(adb).catch(() => []);
  const picos = devices.filter(d => d.isPico);
  if (picos.length > 0) {
    for (const d of picos) {
      const tip = d.state === 'device' ? '已授权，可直接推送' : `状态：${d.state}（请在头显内点「允许 USB 调试」）`;
      console.log(`【PICO 已连接】${d.serial} (${d.model || 'PICO'}) · ${tip}`);
    }
  } else {
    console.log('【PICO 状态】暂未检测到 USB 连接的 PICO（插上数据线并允许 USB 调试后自动识别）。');
  }
}

async function waitAndOpen(getPort, viteAlive) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && viteAlive()) {
    const port = getPort();
    const probe = await probeBridge(port);
    if (probe.ok && probe.bridgeAvailable) {
      const url = `http://localhost:${port}${START_HASH}`;
      console.log('');
      console.log('============================================================');
      console.log(`  工作台已启动：${url}`);
      console.log('  正在自动打开浏览器……');
      console.log('  * 使用 PICO 直连期间请保持本窗口开启（按 Ctrl+C 可停止）*');
      console.log('============================================================');
      console.log('');
      openBrowser(url);
      return;
    }
    await new Promise(r => setTimeout(r, 400));
  }
}

async function main() {
  console.log('============================================================');
  console.log('  材料探索 / MATERIAL STUDIO · 本地工作台与 PICO 直连启动器');
  console.log('============================================================');
  console.log(`项目目录：${ROOT}`);
  console.log(`Node 版本：${process.version}`);
  console.log('');

  await checkAdb();
  console.log('');

  // 1. Reuse existing Material Studio instance if already running
  const existing = await probeBridge(DEFAULT_PORT);
  if (existing.ok && existing.bridgeAvailable) {
    const url = `http://localhost:${DEFAULT_PORT}${START_HASH}`;
    console.log(`检测到本地工作台已在运行：${url}`);
    console.log('正在为你打开浏览器（无需重复启动）……');
    openBrowser(url);
    return;
  }

  // 2. Auto-install dependencies on first run or when copied from another OS
  const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!hasNativeDeps()) {
    console.log('正在自动安装/补齐本机项目依赖（npm install），请稍候 1～2 分钟……');
    await runNpmInstall();
    console.log('依赖安装完成。\n');
  }

  // 3. Launch Vite dev server directly via current Node executable
  console.log('正在启动本地工作台服务……');
  let activePort = DEFAULT_PORT;
  let running = true;

  const vite = spawn(process.execPath, [viteBin, '--host', '0.0.0.0', '--port', String(DEFAULT_PORT)], {
    cwd: ROOT,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  vite.stdout.on('data', chunk => {
    process.stdout.write(chunk);
    const text = chunk.toString('utf8').replace(/\x1b\[[0-9;]*m/g, '');
    const match = text.match(/http:\/\/localhost:(\d+)/);
    if (match) activePort = Number(match[1]);
  });
  vite.stderr.on('data', chunk => {
    process.stderr.write(chunk);
  });

  const stop = () => {
    if (!running) return;
    vite.kill('SIGTERM');
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  void waitAndOpen(() => activePort, () => running);

  await new Promise((resolveExit, rejectExit) => {
    vite.on('error', err => {
      running = false;
      rejectExit(err);
    });
    vite.on('exit', code => {
      running = false;
      if (code === 0 || code === null || code === 130) resolveExit(undefined);
      else rejectExit(new Error(`工作台服务异常退出（退出码 ${code}）。`));
    });
  });
}

main().catch(err => {
  console.error('\n启动失败：', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
