import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TARGET_URL = 'http://localhost:5173/';
const DEBUG_PORT = 9225;
const VIEWPORT_WIDTH = 1440;
const VIEWPORT_HEIGHT = 900;

const phase = (process.argv[2] || 'after').toLowerCase();
const BASE_DIR =
  process.env.CLEANUP_SHOT_DIR ||
  'C:\\Users\\deeph\\.gemini\\antigravity\\brain\\6738bde0-2c63-423d-8b2b-bf757104b144\\cleanup_screenshots';
const OUT_DIR = path.join(BASE_DIR, phase);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCdpReady(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`CDP did not become ready on port ${port} within ${timeoutMs}ms`);
}

async function getOrCreatePageTarget(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`Failed to fetch /json/list: ${res.status}`);
  const targets = await res.json();
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (page) return page;
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
  if (!created.ok) throw new Error(`Failed to create page target: ${created.status}`);
  return await created.json();
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onError);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onError);
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
        return;
      }
      if (msg.method) {
        const fns = this.listeners.get(msg.method);
        if (fns) {
          for (const fn of fns) fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { awaitPromise = true, returnByValue = true } = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
    });
    if (result.exceptionDetails) {
      const desc =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        'Unknown evaluation error';
      throw new Error(`Page eval exception: ${desc}`);
    }
    return result.result?.value;
  }

  close() {
    if (this.ws && this.ws.readyState <= 1) {
      this.ws.close();
    }
  }
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-capture-chrome-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--autoplay-policy=no-user-gesture-required',
    `--window-size=${VIEWPORT_WIDTH},${VIEWPORT_HEIGHT}`,
    `--remote-debugging-port=${DEBUG_PORT}`,
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ];

  const proc = spawn(CHROME_PATH, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });

  const cleanup = async () => {
    if (proc.exitCode === null && !proc.killed) {
      proc.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (proc.exitCode === null) {
            try {
              proc.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
          resolve();
        }, 2500);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };

  try {
    const versionInfo = await waitForCdpReady(DEBUG_PORT);
    return { proc, versionInfo, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

async function dispatchKey(cdp, key, code, keyCode) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    text: key.length === 1 ? key : undefined,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

async function wakeHud(cdp) {
  // Move pointer near center so the top HUD bar is awake & visible without hovering the dock
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: 720,
    y: 450,
  });
}

async function openPopover(cdp) {
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: VIEWPORT_WIDTH / 2,
    y: VIEWPORT_HEIGHT - 40,
  });
  await sleep(100);
  await cdp.evaluate(`(() => {
    const popover = document.getElementById('sonic-tuning-popover');
    if (popover?.classList.contains('is-open')) return;
    document.querySelector('button.dock-tuning-btn')?.click();
  })()`);
  await sleep(200);
}

async function closePopover(cdp) {
  await dispatchKey(cdp, 'Escape', 'Escape', 27);
  await sleep(120);
  const open = await cdp.evaluate(
    `Boolean(document.getElementById('sonic-tuning-popover')?.classList.contains('is-open'))`
  );
  if (open) {
    await cdp.evaluate(`document.querySelector('button.dock-tuning-btn')?.click()`);
    await sleep(120);
  }
}

async function waitForStudyTitle(cdp, expectedPrefix, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await cdp.evaluate(`(() => ({
      title: document.querySelector('.hud-study-title')?.textContent?.trim() || '',
      hasLoader: Boolean(document.querySelector('.stage-loader')),
    }))()`);
    if (s.title.startsWith(expectedPrefix) && !s.hasLoader) {
      return s;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for study starting with "${expectedPrefix}"`);
}

async function selectPopoverVariant(cdp, label) {
  await openPopover(cdp);
  const res = await cdp.evaluate(`(() => {
    const popover = document.getElementById('sonic-tuning-popover');
    const buttons = Array.from(popover?.querySelectorAll('[aria-label="Variant"] button') || []);
    const target = buttons.find((b) => b.textContent.trim().toUpperCase() === ${JSON.stringify(label.toUpperCase())});
    if (!target) return { ok: false, avail: buttons.map((b) => b.textContent.trim()) };
    target.click();
    return { ok: true };
  })()`);
  if (!res?.ok) throw new Error(`Failed to select variant "${label}": ${JSON.stringify(res)}`);
  await closePopover(cdp);
}

async function setColorMode(cdp, targetMode) {
  const current = await cdp.evaluate(`document.documentElement.getAttribute('data-mode') || 'dark'`);
  if (current !== targetMode) {
    await dispatchKey(cdp, 'd', 'KeyD', 68);
    await sleep(200);
  }
}

async function saveScreenshot(cdp, fileName) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const outPath = path.join(OUT_DIR, fileName);
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  return outPath;
}

const CAPTURES = [
  { name: '01_shutter', key: '1', code: 'Digit1', keyCode: 49, title: '01 / SHUTTER', waitMs: 850 },
  { name: '02_dot-matrix', key: '2', code: 'Digit2', keyCode: 50, title: '02 / MEMBRANE', variant: 'Dot', waitMs: 850 },
  { name: '02_segmented-bars', key: '2', code: 'Digit2', keyCode: 50, title: '02 / MEMBRANE', variant: 'Bars', waitMs: 850 },
  { name: '02_halftone-grid', key: '2', code: 'Digit2', keyCode: 50, title: '02 / MEMBRANE', variant: 'Halftone', waitMs: 850 },
  { name: '03_horizon', key: '3', code: 'Digit3', keyCode: 51, title: '03 / HORIZON', waitMs: 950 },
  { name: '04_sculpture', key: '4', code: 'Digit4', keyCode: 52, title: '04 / SCULPTURE', waitMs: 1000 },
  { name: '05_corridor', key: '5', code: 'Digit5', keyCode: 53, title: '05 / CORRIDOR', waitMs: 1600 },
  { name: '06_ribbon', key: '6', code: 'Digit6', keyCode: 54, title: '06 / RIBBON', waitMs: 900 },
  { name: '07_cylinder', key: '7', code: 'Digit7', keyCode: 55, title: '07 / CYLINDER', waitMs: 1600 },
];

const PANEL_CAPTURES = [
  { name: 'panel_02_membrane_light', key: '2', code: 'Digit2', keyCode: 50, title: '02 / MEMBRANE', mode: 'light', waitMs: 700 },
  { name: 'panel_03_horizon_dark', key: '3', code: 'Digit3', keyCode: 51, title: '03 / HORIZON', mode: 'dark', waitMs: 750 },
  { name: 'panel_03_horizon_light', key: '3', code: 'Digit3', keyCode: 51, title: '03 / HORIZON', mode: 'light', waitMs: 750 },
  { name: 'panel_05_corridor_dark', key: '5', code: 'Digit5', keyCode: 53, title: '05 / CORRIDOR', mode: 'dark', waitMs: 1200 },
];

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`=== CAPTURING [${phase.toUpperCase()}] SCREENSHOTS (1440x900) -> ${OUT_DIR} ===`);

  const chrome = await launchChrome();
  const consoleErrors = [];
  const pageErrors = [];
  let cdp = null;

  try {
    const page = await getOrCreatePageTarget(DEBUG_PORT);
    cdp = new CdpClient(page.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });

    cdp.on('Runtime.exceptionThrown', (p) => {
      pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception');
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });

    await cdp.send('Page.navigate', { url: TARGET_URL });

    // Wait for engine & first study
    const engineDeadline = Date.now() + 15000;
    while (Date.now() < engineDeadline) {
      const ready = await cdp.evaluate(`Boolean(window.__sonicEngine)`);
      if (ready) break;
      await sleep(100);
    }

    await cdp.evaluate(`(() => {
      const eng = window.__sonicEngine;
      eng.setPlaying(true);
      if (!eng.getState().demoAudible) {
        return eng.togglePlayOrMute();
      }
    })()`);
    await sleep(1800);

    for (const item of CAPTURES) {
      await dispatchKey(cdp, item.key, item.code, item.keyCode);
      await waitForStudyTitle(cdp, item.title);
      if (item.variant) {
        await selectPopoverVariant(cdp, item.variant);
      } else {
        await closePopover(cdp);
      }

      for (const colorMode of ['dark', 'light']) {
        await setColorMode(cdp, colorMode);
        await wakeHud(cdp);
        await sleep(item.waitMs);
        await wakeHud(cdp);
        const fileName = `${item.name}_${colorMode}.png`;
        await saveScreenshot(cdp, fileName);
        const stat = fs.statSync(path.join(OUT_DIR, fileName));
        console.log(`  [saved] ${fileName} (${Math.round(stat.size / 1024)} KB)`);
      }
    }

    for (const p of PANEL_CAPTURES) {
      await dispatchKey(cdp, p.key, p.code, p.keyCode);
      await waitForStudyTitle(cdp, p.title);
      await setColorMode(cdp, p.mode);
      await openPopover(cdp);
      await sleep(p.waitMs);
      const fileName = `${p.name}.png`;
      await saveScreenshot(cdp, fileName);
      const stat = fs.statSync(path.join(OUT_DIR, fileName));
      console.log(`  [saved] ${fileName} (${Math.round(stat.size / 1024)} KB)`);
      await closePopover(cdp);
    }

    console.log(`Console errors: ${consoleErrors.length}`, consoleErrors);
    console.log(`Page errors: ${pageErrors.length}`, pageErrors);
    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (cdp) cdp.close();
    await chrome.cleanup();
  }
}

main().catch((err) => {
  console.error('CAPTURE FAILED:', err);
  process.exit(1);
});
