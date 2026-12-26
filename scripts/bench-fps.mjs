import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TARGET_URL = 'http://localhost:5173/';
const DEBUG_PORT = 9222;
const VIEWPORT_WIDTH = 1440;
const VIEWPORT_HEIGHT = 900;
const DEVICE_SCALE_FACTOR = 1;
const WARMUP_MS = 1200;
const MEASURE_MS = 4000;
const WINDOW_MS = 500;

const STUDIES = [
  {
    name: 'Study 01 Shutter',
    key: '1',
    expectedTitle: '01 / SHUTTER',
    expectedMedium: 'FLUTED GLASS REFRACTION',
    requiresCanvas: false,
  },
  {
    name: 'Study 02 Membrane (dot-matrix)',
    key: '2',
    expectedTitle: '02 / MEMBRANE',
    variantLabel: 'DOT MATRIX',
    expectedMedium: 'DOT-MATRIX LED SPECTRUM',
    requiresCanvas: false,
  },
  {
    name: 'Study 02 Membrane (sine-ribbon)',
    key: '2',
    expectedTitle: '02 / MEMBRANE',
    variantLabel: 'SINE RIBBON',
    expectedMedium: 'PHASE-TWISTED SINE RIBBON',
    requiresCanvas: false,
  },
  {
    name: 'Study 03 Horizon',
    key: '3',
    expectedTitle: '03 / HORIZON',
    expectedMedium: 'BI-POLAR CATHEDRAL SPIRES',
    requiresCanvas: true,
  },
  {
    name: 'Study 04 Sculpture',
    key: '4',
    expectedTitle: '04 / SCULPTURE',
    expectedMedium: 'CURL-NOISE STIPPLE CLOUD',
    requiresCanvas: true,
  },
  {
    name: 'Study 05 Corridor (cube)',
    key: '5',
    expectedTitle: '05 / CORRIDOR',
    variantLabel: 'CUBE',
    expectedMedium: 'NULL SIGNAL WIREFRAME PORTAL',
    requiresCanvas: true,
  },
  {
    name: 'Study 05 Corridor (cylinder)',
    key: '5',
    expectedTitle: '05 / CORRIDOR',
    variantLabel: 'CYLINDER',
    expectedMedium: 'CYLINDRICAL WIREFRAME PORTAL',
    requiresCanvas: true,
  },
];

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

  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
    method: 'PUT',
  });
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

async function launchChrome(modeLabel, extraArgs = []) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-bench-chrome-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu-sandbox',
    `--window-size=${VIEWPORT_WIDTH},${VIEWPORT_HEIGHT}`,
    `--remote-debugging-port=${DEBUG_PORT}`,
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    ...extraArgs,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ];

  const proc = spawn(CHROME_PATH, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });

  let stderrBuf = '';
  proc.stderr.on('data', (chunk) => {
    if (stderrBuf.length < 16384) stderrBuf += chunk.toString('utf8');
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
      // Chrome on Windows may briefly hold a lock on temp profile
    }
  };

  try {
    const versionInfo = await waitForCdpReady(DEBUG_PORT);
    return { proc, versionInfo, cleanup, getStderr: () => stderrBuf, modeLabel };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

async function dispatchDigitKey(cdp, digit) {
  const keyCode = digit.charCodeAt(0);
  const code = `Digit${digit}`;
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: digit,
    code,
    text: digit,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: digit,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

async function dispatchEscapeKey(cdp) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
}

async function probeWebGL(cdp) {
  return await cdp.evaluate(`(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { ok: false, reason: 'getContext returned null' };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const info = {
      ok: true,
      contextType: gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl',
      vendor: gl.getParameter(gl.VENDOR),
      renderer: gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
      unmaskedVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null,
      unmaskedRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
      glError: gl.getError(),
    };
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return info;
  })()`);
}

async function waitForStudyReady(cdp, study, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const state = await cdp.evaluate(`(() => {
      const title = document.querySelector('.hud-study-title')?.textContent?.trim() || '';
      const loader = document.querySelector('.stage-loader');
      const canvas = document.querySelector('canvas');
      return {
        title,
        hasLoader: Boolean(loader),
        hasCanvas: Boolean(canvas),
      };
    })()`);
    if (
      state.title === study.expectedTitle &&
      !state.hasLoader &&
      (!study.requiresCanvas || state.hasCanvas)
    ) {
      return state;
    }
    await sleep(100);
  }
  const finalState = await cdp.evaluate(`(() => ({
    title: document.querySelector('.hud-study-title')?.textContent?.trim() || '',
    hasLoader: Boolean(document.querySelector('.stage-loader')),
    hasCanvas: Boolean(document.querySelector('canvas')),
  }))()`);
  throw new Error(
    `Timed out waiting for ${study.name}. Last state: ${JSON.stringify(finalState)}`
  );
}

async function selectVariantViaPopover(cdp, variantLabel, expectedMedium) {
  // Wake the dock with a subtle pointer move, then open the tuning popover
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: VIEWPORT_WIDTH / 2,
    y: VIEWPORT_HEIGHT - 40,
  });
  await sleep(100);

  const opened = await cdp.evaluate(`(() => {
    const popover = document.getElementById('sonic-tuning-popover');
    if (popover?.classList.contains('is-open')) return true;
    const trigger = document.querySelector('button.dock-tuning-btn');
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`);
  if (!opened) throw new Error('Could not find tuning popover trigger button');

  // Wait for popover open class and click the target variant button
  const clicked = await cdp.evaluate(`(async () => {
    const deadline = performance.now() + 2000;
    while (performance.now() < deadline) {
      const popover = document.getElementById('sonic-tuning-popover');
      if (popover?.classList.contains('is-open')) {
        const buttons = Array.from(popover.querySelectorAll('.variant-grid button'));
        const target = buttons.find((b) => b.textContent.trim().toUpperCase() === ${JSON.stringify(variantLabel.toUpperCase())});
        if (target) {
          target.click();
          return { ok: true, available: buttons.map((b) => b.textContent.trim()) };
        }
        return { ok: false, reason: 'Variant button not found', available: buttons.map((b) => b.textContent.trim()) };
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return { ok: false, reason: 'Popover did not open in time' };
  })()`);
  if (!clicked?.ok) {
    throw new Error(`Failed to select variant "${variantLabel}": ${JSON.stringify(clicked)}`);
  }

  // Wait for clicked variant button to become active (and Study 05 telemetry shape if applicable)
  const confirmed = await cdp.evaluate(`(async () => {
    const deadline = performance.now() + 2500;
    const labelUpper = ${JSON.stringify(variantLabel.toUpperCase())};
    while (performance.now() < deadline) {
      const popover = document.getElementById('sonic-tuning-popover');
      const buttons = Array.from(popover?.querySelectorAll('.variant-grid button') || []);
      const target = buttons.find((b) => b.textContent.trim().toUpperCase() === labelUpper);
      const isBtnActive = Boolean(target?.classList.contains('is-active'));
      if (isBtnActive) {
        if (labelUpper === 'CUBE' || labelUpper === 'CYLINDER') {
          const shape = window.__SONIC_STUDY05__?.shape;
          if (shape && shape.toUpperCase() === labelUpper) {
            return { ok: true, variant: labelUpper, shape };
          }
        } else {
          return { ok: true, variant: labelUpper };
        }
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return { ok: false, variant: labelUpper, shape: window.__SONIC_STUDY05__?.shape || null };
  })()`);
  if (!confirmed?.ok) {
    throw new Error(
      `Variant "${variantLabel}" did not activate. Got: ${JSON.stringify(confirmed)}`
    );
  }

  // Close popover via Escape
  await dispatchEscapeKey(cdp);
  await sleep(150);
  const stillOpen = await cdp.evaluate(
    `Boolean(document.getElementById('sonic-tuning-popover')?.classList.contains('is-open'))`
  );
  if (stillOpen) {
    await cdp.evaluate(`document.querySelector('button.dock-tuning-btn')?.click()`);
    await sleep(100);
  }
}

function computeStats(timestamps, windowMs = WINDOW_MS) {
  if (!Array.isArray(timestamps) || timestamps.length < 2) {
    return {
      frames: 0,
      elapsedMs: 0,
      avgFps: 0,
      lowestWindowFps: 0,
      p95FrameMs: 0,
      worstFrameMs: 0,
      medianFrameMs: 0,
    };
  }

  const deltas = [];
  for (let i = 1; i < timestamps.length; i++) {
    deltas.push(timestamps[i] - timestamps[i - 1]);
  }
  const elapsedMs = timestamps[timestamps.length - 1] - timestamps[0];
  const avgFps = elapsedMs > 0 ? (deltas.length / elapsedMs) * 1000 : 0;

  let lowestWindowFps = Infinity;
  let j = 1;
  for (let i = 0; i < timestamps.length - 1; i++) {
    if (j <= i) j = i + 1;
    while (j < timestamps.length && timestamps[j] - timestamps[i] < windowMs) {
      j++;
    }
    if (j >= timestamps.length) break;
    const spanMs = timestamps[j] - timestamps[i];
    const windowFrames = j - i;
    const windowFps = (windowFrames / spanMs) * 1000;
    if (windowFps < lowestWindowFps) {
      lowestWindowFps = windowFps;
    }
  }
  if (!Number.isFinite(lowestWindowFps)) {
    lowestWindowFps = avgFps;
  }

  const sorted = [...deltas].sort((a, b) => a - b);
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  const medIdx = Math.floor(sorted.length / 2);

  return {
    frames: deltas.length,
    elapsedMs,
    avgFps,
    lowestWindowFps,
    p95FrameMs: sorted[p95Idx],
    worstFrameMs: sorted[sorted.length - 1],
    medianFrameMs: sorted[medIdx],
  };
}

async function measureRaf(cdp, durationMs) {
  return await cdp.evaluate(`new Promise((resolve) => {
    const timestamps = [];
    let firstTs = null;
    const safetyTimer = setTimeout(() => resolve(timestamps), ${durationMs + 5000});
    function tick(ts) {
      if (firstTs === null) firstTs = ts;
      timestamps.push(ts);
      if (ts - firstTs >= ${durationMs}) {
        clearTimeout(safetyTimer);
        resolve(timestamps);
        return;
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  })`);
}

async function runSession(modeLabel, extraArgs) {
  const chrome = await launchChrome(modeLabel, extraArgs);
  const cdpErrors = [];
  let cdp = null;

  try {
    const target = await getOrCreatePageTarget(DEBUG_PORT);
    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error' || params.type === 'warning') {
        const text = (params.args || [])
          .map((a) => a.value ?? a.description ?? JSON.stringify(a))
          .join(' ');
        const isWebGL = /webgl|gl_|shader|three/i.test(text);
        if (params.type === 'error' || isWebGL) {
          cdpErrors.push(`[console.${params.type}] ${text}`);
        }
      }
    });

    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        'Uncaught exception';
      cdpErrors.push(`[pageerror] ${desc}`);
    });

    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry;
      if (!entry) return;
      const isWebGL = /webgl|gl_|shader|gpu|angle/i.test(entry.text || '');
      if (entry.level === 'error' || (entry.level === 'warning' && isWebGL)) {
        cdpErrors.push(`[log.${entry.level}:${entry.source}] ${entry.text}`);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
      deviceScaleFactor: DEVICE_SCALE_FACTOR,
      mobile: false,
    });

    // Navigate and wait for load event
    const loadDone = new Promise((resolve) => {
      const handler = () => resolve();
      cdp.on('Page.loadEventFired', handler);
    });
    await cdp.send('Page.navigate', { url: TARGET_URL });
    await Promise.race([loadDone, sleep(15000)]);
    await sleep(600);

    const viewport = await cdp.evaluate(`({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      title: document.title,
    })`);

    const webgl = await probeWebGL(cdp);
    if (!webgl.ok) {
      return { ok: false, reason: 'WebGL failed to initialize', webgl, modeLabel, viewport, errors: cdpErrors };
    }

    const results = [];
    for (const study of STUDIES) {
      await dispatchDigitKey(cdp, study.key);
      await waitForStudyReady(cdp, study);
      if (study.variantLabel) {
        await selectVariantViaPopover(cdp, study.variantLabel, study.expectedMedium);
      }
      const activeState = await cdp.evaluate(`({
        title: document.querySelector('.hud-study-title')?.textContent?.trim() || '',
        popoverOpen: Boolean(document.getElementById('sonic-tuning-popover')?.classList.contains('is-open')),
        canvasCount: document.querySelectorAll('canvas').length,
        shape: window.__SONIC_STUDY05__?.shape || null,
      })`);

      await sleep(WARMUP_MS);
      const timestamps = await measureRaf(cdp, MEASURE_MS);
      const stats = computeStats(timestamps, WINDOW_MS);
      results.push({
        name: study.name,
        activeState,
        ...stats,
      });
    }

    return {
      ok: true,
      modeLabel,
      browserVersion: chrome.versionInfo.Browser,
      viewport,
      webgl,
      results,
      errors: cdpErrors,
    };
  } finally {
    if (cdp) cdp.close();
    await chrome.cleanup();
  }
}

function isSoftwareRenderer(webgl) {
  const str = `${webgl?.unmaskedRenderer || ''} ${webgl?.renderer || ''}`.toLowerCase();
  return /swiftshader|llvmpipe|software|mesa offscreen|basic render driver/.test(str);
}

function printReport(report) {
  console.log('=== SONIC 1440x900 FPS BENCHMARK ===');
  console.log(`Launch attempt: ${report.modeLabel}`);
  console.log(`Browser: ${report.browserVersion}`);
  console.log(
    `Viewport: ${report.viewport.innerWidth}x${report.viewport.innerHeight} @ DPR ${report.viewport.devicePixelRatio}`
  );
  console.log(`WebGL API: ${report.webgl.contextType} | gl.getError(): ${report.webgl.glError}`);
  console.log(`WebGL RENDERER: ${report.webgl.renderer}`);
  console.log(`WebGL UNMASKED_RENDERER_WEBGL: ${report.webgl.unmaskedRenderer ?? '(unavailable)'}`);
  console.log(`WebGL UNMASKED_VENDOR_WEBGL: ${report.webgl.unmaskedVendor ?? '(unavailable)'}`);
  console.log(
    `Renderer class: ${isSoftwareRenderer(report.webgl) ? 'SOFTWARE (SwiftShader / CPU)' : 'HARDWARE GPU'}`
  );
  console.log(`Warm-up: ${WARMUP_MS}ms | Measure window: ${MEASURE_MS}ms | Lowest-FPS rolling window: ${WINDOW_MS}ms`);
  console.log('');

  const rows = report.results.map((r) => ({
    Study: r.name,
    'Avg FPS': r.avgFps.toFixed(1),
    'Lowest FPS (500ms)': r.lowestWindowFps.toFixed(1),
    'p95 (ms)': r.p95FrameMs.toFixed(2),
    'Worst (ms)': r.worstFrameMs.toFixed(2),
    Frames: r.frames,
    'Elapsed (ms)': Math.round(r.elapsedMs),
  }));
  console.table(rows);

  console.log('Active state verification:');
  for (const r of report.results) {
    console.log(
      `  - ${r.name}: title="${r.activeState.title}", medium="${r.activeState.medium}", popoverOpen=${r.activeState.popoverOpen}, canvases=${r.activeState.canvasCount}`
    );
  }

  console.log('');
  console.log(`Console / Page / WebGL errors (${report.errors.length}):`);
  if (report.errors.length === 0) {
    console.log('  (none)');
  } else {
    for (const err of report.errors) {
      console.log(`  - ${err}`);
    }
  }
}

async function main() {
  console.log('Attempt 1: ANGLE default (probing for hardware GPU)...');
  let report = await runSession('angle-default (no swiftshader flag)', []);

  if (!report.ok) {
    console.log(`Attempt 1 WebGL failed (${report.reason}). Retrying with --use-angle=swiftshader-webgl...`);
    report = await runSession('angle-swiftshader-webgl (fallback)', ['--use-angle=swiftshader-webgl']);
    if (!report.ok) {
      console.error('Attempt 2 also failed to initialize WebGL:', JSON.stringify(report, null, 2));
      process.exitCode = 1;
      return;
    }
  }

  printReport(report);
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exitCode = 1;
});
