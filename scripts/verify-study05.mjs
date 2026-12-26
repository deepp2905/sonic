import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TARGET_URL = 'http://localhost:5173/';
const DEBUG_PORT = 9224;
const VIEWPORT_WIDTH = 1440;
const VIEWPORT_HEIGHT = 900;
const WINDOW_MS = 500;

const MUSIC_DURATION_MS = 180_000; // 3 minutes per variant
const SILENCE_DURATION_MS = 60_000; // 1 minute per variant
const MUSIC_SHOTS_SEC = [20, 90, 160];
const SILENCE_SHOTS_SEC = [35];

const SCREENSHOT_DIR =
  process.env.STUDY05_SHOT_DIR ||
  'C:\\Users\\deeph\\.gemini\\antigravity\\brain\\6738bde0-2c63-423d-8b2b-bf757104b144\\study05_verify';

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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-s05-chrome-'));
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
      // Chrome may briefly hold lock
    }
  };

  try {
    const versionInfo = await waitForCdpReady(DEBUG_PORT);
    return { proc, versionInfo, cleanup, getStderr: () => stderrBuf };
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

async function saveScreenshot(cdp, fileName) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const outPath = path.join(SCREENSHOT_DIR, fileName);
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  return outPath;
}

async function probeWebGL(cdp) {
  return await cdp.evaluate(`(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { ok: false };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const info = {
      ok: true,
      contextType: gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl',
      vendor: gl.getParameter(gl.VENDOR),
      renderer: gl.getParameter(gl.RENDERER),
      unmaskedRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
      glError: gl.getError(),
    };
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return info;
  })()`);
}

async function waitForStudy05(cdp, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await cdp.evaluate(`(() => ({
      title: document.querySelector('.hud-study-title')?.textContent?.trim() || '',
      hasLoader: Boolean(document.querySelector('.stage-loader')),
      hasCanvas: Boolean(document.querySelector('canvas')),
      hasTelemetry: Boolean(window.__SONIC_STUDY05__),
      hasEngine: Boolean(window.__sonicEngine),
    }))()`);
    if (
      s.title === '05 / CORRIDOR' &&
      !s.hasLoader &&
      s.hasCanvas &&
      s.hasTelemetry &&
      s.hasEngine
    ) {
      return s;
    }
    await sleep(120);
  }
  throw new Error('Timed out waiting for Study 05 to initialize.');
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
  await sleep(180);
}

async function closePopover(cdp) {
  await dispatchKey(cdp, 'Escape', 'Escape', 27);
  await sleep(120);
  const open = await cdp.evaluate(
    `Boolean(document.getElementById('sonic-tuning-popover')?.classList.contains('is-open'))`
  );
  if (open) {
    await cdp.evaluate(`document.querySelector('button.dock-tuning-btn')?.click()`);
    await sleep(100);
  }
}

async function selectVariant(cdp, variant) {
  const label = variant === 'cube' ? 'CUBE' : 'CYLINDER';
  await openPopover(cdp);
  const res = await cdp.evaluate(`(() => {
    const popover = document.getElementById('sonic-tuning-popover');
    const buttons = Array.from(popover?.querySelectorAll('.variant-grid button') || []);
    const target = buttons.find((b) => b.textContent.trim().toUpperCase() === ${JSON.stringify(label)});
    if (!target) return { ok: false, avail: buttons.map((b) => b.textContent.trim()) };
    target.click();
    return { ok: true };
  })()`);
  if (!res?.ok) throw new Error(`Failed to select ${variant}: ${JSON.stringify(res)}`);
  await closePopover(cdp);

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const shape = await cdp.evaluate(`window.__SONIC_STUDY05__?.shape`);
    if (shape === variant) return;
    await sleep(80);
  }
  throw new Error(`Study 05 did not switch to shape=${variant}`);
}

async function startPhaseMonitor(cdp) {
  await cdp.evaluate(`(() => {
    if (window.__s05Monitor?.rafId) cancelAnimationFrame(window.__s05Monitor.rafId);
    const mon = {
      active: true,
      rafId: 0,
      startTs: 0,
      lastTs: 0,
      frames: 0,
      maxDtMs: 0,
      sumDtMs: 0,
      minWindowFps: Infinity,
      windowBuf: [],
      // Excluding screenshot capture windows
      shotRanges: [],
      minWindowFpsNoShot: Infinity,
      maxDtMsNoShot: 0,
      // Telemetry invariants
      prevScroll: null,
      scrollDecreases: 0,
      startScroll: null,
      endScroll: null,
      startBayRec: null,
      endBayRec: null,
      startCellLit: null,
      endCellLit: null,
      startCellRec: null,
      endCellRec: null,
      maxActiveCellRatio: 0,
      maxCellAlphaDelta: 0,
      minVanishX: Infinity,
      maxVanishX: -Infinity,
      minVanishY: Infinity,
      maxVanishY: -Infinity,
      minBayMinD: Infinity,
      maxBayMaxD: -Infinity,
      minCurvScale: Infinity,
      maxCurvScale: -Infinity,
      maxAbsBank: 0,
      prevBank: null,
      maxBankJump: 0,
      hasEndWallSeen: false,
      hasPanelsSeen: false,
      hasFloorSpillSeen: false,
      hasDashedRailsSeen: false,
      hasReticleSeen: false,
      hasVoidGlowSeen: false,
      maxStageSvgCount: 0,
      phraseBendStart: null,
      phraseBendEnd: null,
      dropBendStart: null,
      dropBendEnd: null,
      maxCalmIdle: 0,
      minCalmIdle: Infinity,
      samples: [],
      lastSampleTs: 0,
      nanCount: 0,
      step: null,
    };

    const tick = (now) => {
      if (!mon.active) return;
      if (mon.startTs === 0) {
        mon.startTs = now;
        mon.lastTs = now;
      } else {
        const dt = now - mon.lastTs;
        mon.lastTs = now;
        mon.frames++;
        mon.sumDtMs += dt;
        if (dt > mon.maxDtMs) mon.maxDtMs = dt;

        // Check if inside a screenshot pause range (+/- 600ms margin)
        let nearShot = false;
        for (let i = 0; i < mon.shotRanges.length; i++) {
          const r = mon.shotRanges[i];
          if (now >= r[0] - 600 && now <= r[1] + 600) {
            nearShot = true;
            break;
          }
        }
        if (!nearShot && dt > mon.maxDtMsNoShot) mon.maxDtMsNoShot = dt;

        mon.windowBuf.push([now, nearShot]);
        while (mon.windowBuf.length > 1 && now - mon.windowBuf[0][0] > ${WINDOW_MS}) {
          mon.windowBuf.shift();
        }
        if (mon.windowBuf.length >= 2) {
          const span = now - mon.windowBuf[0][0];
          if (span >= ${WINDOW_MS} * 0.9) {
            const fps = ((mon.windowBuf.length - 1) / span) * 1000;
            if (fps < mon.minWindowFps) mon.minWindowFps = fps;
            let anyShot = false;
            for (let i = 0; i < mon.windowBuf.length; i++) {
              if (mon.windowBuf[i][1]) { anyShot = true; break; }
            }
            if (!anyShot && fps < mon.minWindowFpsNoShot) mon.minWindowFpsNoShot = fps;
          }
        }
      }

      const t = window.__SONIC_STUDY05__;
      if (t) {
        const vals = [t.scrollDistance, t.speed, t.curvScale, t.bankRad, t.vanishX, t.vanishY, t.activeCellCount, t.totalCellsCount];
        for (const v of vals) if (!Number.isFinite(v)) mon.nanCount++;

        if (mon.startScroll === null) {
          mon.startScroll = t.scrollDistance;
          mon.startBayRec = t.bayRecycleCount;
          mon.startCellLit = t.cellLitEvents;
          mon.startCellRec = t.cellRecycleCount;
          mon.phraseBendStart = t.phraseBendCount;
          mon.dropBendStart = t.dropBendCount;
        }
        if (mon.prevScroll !== null && t.scrollDistance + 1e-4 < mon.prevScroll) {
          mon.scrollDecreases++;
        }
        mon.prevScroll = t.scrollDistance;
        mon.endScroll = t.scrollDistance;
        mon.endBayRec = t.bayRecycleCount;
        mon.endCellLit = t.cellLitEvents;
        mon.endCellRec = t.cellRecycleCount;
        mon.phraseBendEnd = t.phraseBendCount;
        mon.dropBendEnd = t.dropBendCount;

        if (t.totalCellsCount > 0) {
          const ratio = t.activeCellCount / t.totalCellsCount;
          if (ratio > mon.maxActiveCellRatio) mon.maxActiveCellRatio = ratio;
        }
        if (Number.isFinite(t.maxCellAlphaDelta) && t.maxCellAlphaDelta > mon.maxCellAlphaDelta) {
          mon.maxCellAlphaDelta = t.maxCellAlphaDelta;
        }

        if (t.vanishX < mon.minVanishX) mon.minVanishX = t.vanishX;
        if (t.vanishX > mon.maxVanishX) mon.maxVanishX = t.vanishX;
        if (t.vanishY < mon.minVanishY) mon.minVanishY = t.vanishY;
        if (t.vanishY > mon.maxVanishY) mon.maxVanishY = t.vanishY;
        if (t.bayMinD < mon.minBayMinD) mon.minBayMinD = t.bayMinD;
        if (t.bayMaxD > mon.maxBayMaxD) mon.maxBayMaxD = t.bayMaxD;
        if (t.curvScale < mon.minCurvScale) mon.minCurvScale = t.curvScale;
        if (t.curvScale > mon.maxCurvScale) mon.maxCurvScale = t.curvScale;
        const absB = Math.abs(t.bankRad);
        if (absB > mon.maxAbsBank) mon.maxAbsBank = absB;
        if (mon.prevBank !== null) {
          const j = Math.abs(t.bankRad - mon.prevBank);
          if (j > mon.maxBankJump) mon.maxBankJump = j;
        }
        mon.prevBank = t.bankRad;
        if (t.hasEndWall !== false) mon.hasEndWallSeen = true;
        if (t.hasPanels !== false) mon.hasPanelsSeen = true;
        if (t.hasFloorSpill !== false) mon.hasFloorSpillSeen = true;
        if (t.hasDashedRails !== false) mon.hasDashedRailsSeen = true;
        if (t.hasReticle !== false) mon.hasReticleSeen = true;
        if (t.hasVoidGlow !== false) mon.hasVoidGlowSeen = true;
        if (t.calmIdle > mon.maxCalmIdle) mon.maxCalmIdle = t.calmIdle;
        if (t.calmIdle < mon.minCalmIdle) mon.minCalmIdle = t.calmIdle;

        const svgCount = document.querySelectorAll('.sonic-stage svg').length;
        if (svgCount > mon.maxStageSvgCount) mon.maxStageSvgCount = svgCount;

        if (now - mon.lastSampleTs >= 1000) {
          mon.lastSampleTs = now;
          const es = window.__sonicEngine?.getState();
          mon.samples.push({
            sec: +((now - mon.startTs) / 1000).toFixed(1),
            s: +t.scrollDistance.toFixed(1),
            spd: +t.speed.toFixed(2),
            curv: +t.curvScale.toFixed(2),
            bank: +t.bankRad.toFixed(4),
            vx: +t.vanishX.toFixed(2),
            vy: +t.vanishY.toFixed(2),
            br: t.bayRecycleCount,
            ac: t.activeCellCount,
            idle: +t.calmIdle.toFixed(2),
            struct: es?.musicalState || '?',
          });
        }
      }

      mon.rafId = requestAnimationFrame(tick);
    };
    mon.step = tick;
    window.__s05Monitor = mon;
    mon.rafId = requestAnimationFrame(tick);
  })()`);
}

async function stopAndReadMonitor(cdp) {
  return await cdp.evaluate(`(() => {
    const mon = window.__s05Monitor;
    if (!mon) return null;
    mon.active = false;
    if (mon.rafId) cancelAnimationFrame(mon.rafId);
    const elapsedMs = mon.lastTs - mon.startTs;
    const avgFps = elapsedMs > 0 ? (mon.frames / elapsedMs) * 1000 : 0;
    return {
      elapsedSec: +(elapsedMs / 1000).toFixed(1),
      frames: mon.frames,
      avgFps: +avgFps.toFixed(1),
      minWindowFps: Number.isFinite(mon.minWindowFps) ? +mon.minWindowFps.toFixed(1) : 0,
      minWindowFpsNoShot: Number.isFinite(mon.minWindowFpsNoShot) ? +mon.minWindowFpsNoShot.toFixed(1) : 0,
      maxDtMs: +mon.maxDtMs.toFixed(2),
      maxDtMsNoShot: +mon.maxDtMsNoShot.toFixed(2),
      scrollDelta: mon.endScroll !== null && mon.startScroll !== null ? +(mon.endScroll - mon.startScroll).toFixed(2) : 0,
      scrollDecreases: mon.scrollDecreases,
      bayRecycles: (mon.endBayRec ?? 0) - (mon.startBayRec ?? 0),
      cellLitEvents: (mon.endCellLit ?? 0) - (mon.startCellLit ?? 0),
      cellRecycles: (mon.endCellRec ?? 0) - (mon.startCellRec ?? 0),
      maxActiveCellRatio: +mon.maxActiveCellRatio.toFixed(3),
      maxCellAlphaDelta: +mon.maxCellAlphaDelta.toFixed(4),
      vanishXRange: [+(mon.minVanishX).toFixed(2), +(mon.maxVanishX).toFixed(2)],
      vanishYRange: [+(mon.minVanishY).toFixed(2), +(mon.maxVanishY).toFixed(2)],
      bayMinD: +mon.minBayMinD.toFixed(2),
      bayMaxD: +mon.maxBayMaxD.toFixed(2),
      curvScaleRange: [+mon.minCurvScale.toFixed(2), +mon.maxCurvScale.toFixed(2)],
      maxAbsBankRad: +mon.maxAbsBank.toFixed(4),
      maxBankJumpRad: +mon.maxBankJump.toFixed(5),
      hasEndWallSeen: mon.hasEndWallSeen,
      hasPanelsSeen: mon.hasPanelsSeen,
      hasFloorSpillSeen: mon.hasFloorSpillSeen,
      hasDashedRailsSeen: mon.hasDashedRailsSeen,
      hasReticleSeen: mon.hasReticleSeen,
      hasVoidGlowSeen: mon.hasVoidGlowSeen,
      stageSvgCount: mon.maxStageSvgCount,
      phraseBends: mon.phraseBendEnd - mon.phraseBendStart,
      dropBends: mon.dropBendEnd - mon.dropBendStart,
      minCalmIdle: +mon.minCalmIdle.toFixed(3),
      maxCalmIdle: +mon.maxCalmIdle.toFixed(3),
      nanCount: mon.nanCount,
      sampleCount: mon.samples.length,
    };
  })()`);
}

async function runTimedPhase(cdp, label, durationMs, shotTimesSec, shotPrefix) {
  await startPhaseMonitor(cdp);
  const tStart = Date.now();
  const pendingShots = [...shotTimesSec].sort((a, b) => a - b);
  const savedShots = [];

  while (true) {
    const elapsedMs = Date.now() - tStart;
    if (pendingShots.length > 0 && elapsedMs >= pendingShots[0] * 1000) {
      const sec = pendingShots.shift();
      const s0 = await cdp.evaluate(`performance.now()`);
      const file = `${shotPrefix}_${sec}s.png`;
      await saveScreenshot(cdp, file);
      const s1 = await cdp.evaluate(`performance.now()`);
      await cdp.evaluate(`window.__s05Monitor?.shotRanges.push([${s0}, ${s1}])`);
      savedShots.push(file);
      console.log(`    [shot] ${file}`);
    }
    if (elapsedMs >= durationMs) break;
    await sleep(Math.min(1000, durationMs - elapsedMs));
  }

  const stats = await stopAndReadMonitor(cdp);
  console.log(`  [${label}] ${JSON.stringify(stats)}`);
  return { stats, savedShots };
}

async function main() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  console.log(`=== STUDY 05 ENDLESS CORRIDOR BROWSER VERIFICATION (1440x900) ===`);
  console.log(`Music: ${MUSIC_DURATION_MS / 1000}s | Silence: ${SILENCE_DURATION_MS / 1000}s | Shots -> ${SCREENSHOT_DIR}`);

  const chrome = await launchChrome();
  const consoleErrors = [];
  const pageErrors = [];
  let cdp = null;

  try {
    console.log(`Chrome: ${chrome.versionInfo.Browser}`);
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
    await sleep(1200);

    const glInfo = await probeWebGL(cdp);
    console.log(`WebGL: ${glInfo.contextType} | ${glInfo.unmaskedRenderer || glInfo.renderer} | glError=${glInfo.glError}`);

    // Switch to Study 05
    await dispatchKey(cdp, '5', 'Digit5', 53);
    await waitForStudy05(cdp);
    await sleep(800);

    const results = {};

    for (const variant of ['cube', 'cylinder']) {
      console.log(`\n--- VARIANT: ${variant.toUpperCase()} ---`);
      await selectVariant(cdp, variant);
      await sleep(800);

      // Start audible live procedural House synth music (Space toggle)
      await cdp.evaluate(`(() => {
        const eng = window.__sonicEngine;
        eng.setPlaying(true);
        if (!eng.getState().demoAudible) {
          return eng.togglePlayOrMute();
        }
      })()`);
      await sleep(2500); // let audio & BeatClock warm up
      const engMusicState = await cdp.evaluate(`window.__sonicEngine.getState()`);
      console.log(`  Audio check (music): source=${engMusicState.source}, playing=${engMusicState.playing}, demoAudible=${engMusicState.demoAudible}, bpm=${Math.round(engMusicState.detectedBpm)}`);

      const music = await runTimedPhase(
        cdp,
        `${variant} music 3min`,
        MUSIC_DURATION_MS,
        MUSIC_SHOTS_SEC,
        `${variant}_music`
      );

      // Switch to true silence (pause analysis / stop synth)
      await cdp.evaluate(`window.__sonicEngine.setPlaying(false)`);
      await sleep(2200); // let calmIdle spring settle cleanly toward 1.0
      const engSilState = await cdp.evaluate(`window.__sonicEngine.getState()`);
      console.log(`  Audio check (silence): playing=${engSilState.playing}, demoAudible=${engSilState.demoAudible}`);

      const silence = await runTimedPhase(
        cdp,
        `${variant} silence 1min`,
        SILENCE_DURATION_MS,
        SILENCE_SHOTS_SEC,
        `${variant}_silence`
      );

      // Resume music before next variant
      await cdp.evaluate(`window.__sonicEngine.setPlaying(true)`);
      results[variant] = { music: music.stats, silence: silence.stats };
    }

    // Light mode + reduced motion checks on both variants
    console.log('\n--- LIGHT MODE & REDUCED MOTION CHECKS ---');
    await dispatchKey(cdp, 'd', 'KeyD', 68); // dark -> light
    await sleep(600);
    for (const variant of ['cube', 'cylinder']) {
      await selectVariant(cdp, variant);
      await sleep(900);
      await saveScreenshot(cdp, `${variant}_light.png`);
      console.log(`  [shot] ${variant}_light.png`);
    }
    await dispatchKey(cdp, 'd', 'KeyD', 68); // light -> dark

    // Toggle reduced motion ON via popover button
    await openPopover(cdp);
    const rmToggled = await cdp.evaluate(`(() => {
      const popover = document.getElementById('sonic-tuning-popover');
      const btns = Array.from(popover?.querySelectorAll('button') || []);
      const rmBtn = btns.find((b) => /REDUCED/i.test(b.textContent || ''));
      if (!rmBtn) return false;
      rmBtn.click();
      return true;
    })()`);
    await closePopover(cdp);
    await sleep(3000);
    const rmTelemetry = await cdp.evaluate(`window.__SONIC_STUDY05__`);
    console.log(`  [reducedMotion toggled=${rmToggled}] speed=${rmTelemetry?.speed?.toFixed(2)}, curvScale=${rmTelemetry?.curvScale?.toFixed(3)}, bankRad=${rmTelemetry?.bankRad?.toFixed(5)}, rm=${rmTelemetry?.reducedMotion}`);

    console.log('\n=== SUMMARY ===');
    console.log(`Console errors: ${consoleErrors.length}`, consoleErrors);
    console.log(`Page errors: ${pageErrors.length}`, pageErrors);
    for (const v of ['cube', 'cylinder']) {
      const m = results[v].music;
      const s = results[v].silence;
      console.log(
        `  ${v.toUpperCase()} MUSIC:   avg=${m.avgFps} fps | lowest(no-shot)=${m.minWindowFpsNoShot} fps | lowest(all)=${m.minWindowFps} fps | bays=${m.bayRecycles} cells(lit/rec)=${m.cellLitEvents}/${m.cellRecycles} maxOcc=${(m.maxActiveCellRatio * 100).toFixed(1)}% maxDa=${m.maxCellAlphaDelta} | vanishX=[${m.vanishXRange}] vanishY=[${m.vanishYRange}] | maxBankJump=${m.maxBankJumpRad} | phraseBends=${m.phraseBends} dropBends=${m.dropBends} | svg=${m.stageSvgCount} flags=${m.hasEndWallSeen || m.hasPanelsSeen || m.hasFloorSpillSeen || m.hasDashedRailsSeen || m.hasReticleSeen || m.hasVoidGlowSeen} | NaN=${m.nanCount}`
      );
      console.log(
        `  ${v.toUpperCase()} SILENCE: avg=${s.avgFps} fps | lowest(no-shot)=${s.minWindowFpsNoShot} fps | lowest(all)=${s.minWindowFps} fps | scrollDelta=${s.scrollDelta} bays=${s.bayRecycles} cells(lit/rec)=${s.cellLitEvents}/${s.cellRecycles} maxOcc=${(s.maxActiveCellRatio * 100).toFixed(1)}% maxDa=${s.maxCellAlphaDelta} | vanishX=[${s.vanishXRange}] vanishY=[${s.vanishYRange}] | calmIdle=[${s.minCalmIdle},${s.maxCalmIdle}] | svg=${s.stageSvgCount} | NaN=${s.nanCount}`
      );
    }
  } finally {
    if (cdp) cdp.close();
    await chrome.cleanup();
  }
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
