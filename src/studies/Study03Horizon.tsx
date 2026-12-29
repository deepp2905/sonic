import { useEffect, useRef, useState } from 'react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import type { StageColors } from '../theme/usePaletteColors';
import { observeStageSize } from './stageSize';
import { DEFAULT_STUDY_TWEAKS, type HorizonTweaks } from './studyTweaks';

export interface Study03HorizonProps {
  engine: AudioEngine;
  colors: StageColors;
  reducedMotion: boolean;
  tweaks?: HorizonTweaks;
}

const SPECTRUM_SIZE = 64;

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_res;
uniform float u_time;
uniform float u_motion;

uniform float u_sub;
uniform float u_bass;
uniform float u_kick;
uniform float u_mid;
uniform float u_air;
uniform float u_onset;
uniform float u_energy;
uniform float u_micSilence;

uniform float u_reactivity;
uniform float u_bassPunch;
uniform float u_barWidth;      // share of its slot each bar fills at the base
uniform float u_barDistance;   // slots from one bar to the next
uniform float u_minHeight;     // share of the screen every bar keeps
uniform float u_maxHeight;     // share of the screen a full-level bar reaches
uniform float u_reflectWidth;  // relative to the bar above
uniform float u_reflectHeight; // share of the screen, 0 turns the reflection off
uniform float u_colorFlow;

uniform float u_breakMix;
uniform float u_buildMix;
uniform float u_dropMix;
uniform float u_tension;
uniform float u_lumBoost;
uniform float u_calmIdle;
uniform vec3 u_genre; // house, techno, rave blend
uniform float u_beatSwing;

uniform vec3 u_bg;
uniform vec3 u_ink;
uniform vec3 u_stops[5];
uniform sampler2D u_spectrum;

const float HORIZON_Y = 0.72;
const float NUM_SPIRES = 40.0;
const float SPAN_W = 1040.0 / 1440.0;
const float REFLECT_ALPHA = 0.26;

float pingPong01(float x) {
  return 1.0 - abs(fract(x * 0.5) * 2.0 - 1.0);
}

vec3 samplePalette5(float t) {
  float x = clamp(t, 0.0, 1.0) * 4.0;
  if (x < 1.0) return mix(u_stops[0], u_stops[1], x);
  if (x < 2.0) return mix(u_stops[1], u_stops[2], x - 1.0);
  if (x < 3.0) return mix(u_stops[2], u_stops[3], x - 2.0);
  return mix(u_stops[3], u_stops[4], x - 3.0);
}

vec3 sampleHorizonColor(float t) {
  return samplePalette5(pingPong01(t));
}

float spireAmplitude(float spire) {
  // Techno: spires rise as solid blocks of four
  float idx = mix(spire, (floor(spire / 4.0) + 0.5) * 4.0 - 0.5, u_genre.y);
  float u = (idx + 0.5) / NUM_SPIRES;
  float sym = abs(u - 0.5) * 2.0;

  float centralCathedral = exp(-pow(max(0.0001, sym / 0.34), 1.8));
  float flankButtress = exp(-pow(max(0.0001, (sym - 0.44) / 0.16), 2.0)) * 0.52;
  // Build lifts outer air wings gracefully as tension rises
  float outerWing = exp(-pow(max(0.0001, (sym - 0.76) / 0.14), 2.0)) * (0.24 + u_buildMix * 0.14 + u_tension * 0.06);
  float env = centralCathedral + flankButtress + outerWing;

  // Deterministic architectural organ-pipe variation so adjacent spires step cleanly to the crown
  float organCadence = 0.50 + 0.50 * (0.5 + 0.5 * sin(idx * 2.39 + 0.45) * cos(idx * 1.13));
  float centerCrown = exp(-pow(max(0.0001, sym / 0.065), 2.0)) * (0.20 + 0.14 * organCadence);

  // Mirror-balanced spectrum sample with subtle left/right musical asymmetry
  float specSym = texture2D(u_spectrum, vec2(clamp(sym * 0.88 + 0.04, 0.02, 0.98), 0.5)).r;
  float specRaw = texture2D(u_spectrum, vec2(clamp(u * 0.92 + 0.04, 0.02, 0.98), 0.5)).r;
  float spec = mix(specSym, specRaw, 0.20);

  // High-contrast dynamic response: 3x overall reactivity + 5x bass surge
  // Scaled smoothly so outer wings stay delicate and central spires crown organically
  float specLift = spec * 0.62 * u_reactivity * (0.28 + 0.72 * env);
  float bassSurge = (centralCathedral * 0.92 + flankButtress * 0.42) * u_bass * u_bassPunch * 0.56;
  float bassWave = 0.11 * sin(sym * 10.5 - u_time * 4.5) * u_bass * u_bassPunch * (0.35 + 0.65 * (1.0 - sym));

  float bandDrive = (
    centralCathedral * (u_kick * 0.72 + u_onset * 0.20 + u_sub * 0.12) +
    flankButtress * 1.10 * (u_mid * 0.55 + u_energy * 0.20) +
    outerWing * (1.95 + u_genre.z * 1.7) * (u_air * 0.68 + u_mid * 0.16 + u_buildMix * 0.22 + u_tension * 0.10)
  ) * u_reactivity;

  // Continuous living wave drift with strong organ-pipe differentiation
  float waveDrift = sin(u_time * 1.45 + idx * 0.68) * 0.075 * (0.45 + 0.55 * organCadence) * (1.0 - u_genre.y);
  // House: a slow swell rolls across. Techno: blocks trade height on the beat. Rave: the edges shake.
  float edgeEase = 1.0 - 0.75 * sym; // short outer spires move less, so they never flatten
  waveDrift += u_genre.x * 0.13 * edgeEase * sin(u_time * 1.1 - idx * 0.24);
  waveDrift += u_genre.y * 0.10 * edgeEase * u_beatSwing * (mod(floor(spire / 4.0), 2.0) * 2.0 - 1.0);
  waveDrift += u_genre.z * 0.11 * sin(u_time * 3.1 + spire * 1.9) * (0.3 + 0.7 * sym);
  float idleBreath = 1.0 + sin(u_time * 0.6 + idx * 0.35) * (0.03 + u_calmIdle * 0.05);
  float structScale = 1.0 - u_breakMix * 0.26 + u_buildMix * 0.10 + u_dropMix * 0.20;
  float crownLive = centerCrown * (0.35 + u_kick * 0.42 * u_reactivity + u_bass * u_bassPunch * 0.38);

  // Quiet troughs stay low while bass hits launch spires through a smooth soft-knee (never flat-topped)
  float baseFloor = 0.055 + 0.075 * env * organCadence;
  float rawLiveAmp = (
    baseFloor +
    (specLift + bandDrive) * (0.58 + 0.42 * organCadence) +
    bassSurge * (0.62 + 0.38 * organCadence) +
    bassWave +
    waveDrift +
    crownLive
  ) * structScale * idleBreath;
  float liveAmp = max(0.04, rawLiveAmp) / (0.62 + max(0.0, rawLiveAmp) * 0.82);
  // Subtle cathedral peak differentiation so neighboring spires never tie at the ceiling
  liveAmp *= 0.84 + 0.24 * organCadence + centerCrown * 0.30;

  // Static architectural silhouette when reducedMotion is active
  float calmAmp = (0.06 + 0.50 * env / (0.45 + env)) * organCadence + centerCrown * 1.05;
  float rawFinalAmp = mix(calmAmp, liveAmp, u_motion);

  // Mic-silence resting default: all 40 bars settle evenly at uniform height 0.18
  return clamp(mix(rawFinalAmp, 0.18, u_micSilence), 0.04, 1.0);
}

void main() {
  // Top-down normalized coords: y = 0.0 top, y = 1.0 bottom
  vec2 uv = vec2(gl_FragCoord.x / max(1.0, u_res.x), 1.0 - gl_FragCoord.y / max(1.0, u_res.y));
  float px = 1.0 / max(1.0, u_res.x);
  float py = 1.0 / max(1.0, u_res.y);

  // 1. Base canvas
  vec3 col = u_bg;

  // Geometry constants for 40 Cathedral Spires
  float slotX = SPAN_W / NUM_SPIRES;
  float stepX = slotX * max(u_barDistance, u_barWidth);
  float halfRow = stepX * NUM_SPIRES * 0.5; // the row grows from the center; bars past the edges are cut off
  float startX = 0.5 - halfRow;
  float baseHalfW = slotX * 0.5 * u_barWidth;
  float tipHalfW = min(slotX * 0.055, baseHalfW * 0.5);
  float fIdx = (uv.x - startX) / stepX - 0.5;
  float nearestIdx = floor(fIdx + 0.5);

  // 40 Cathedral Waveform Spires
  if (uv.y <= HORIZON_Y + u_reflectHeight && uv.y >= 0.04) {
    float depth = clamp((uv.y - HORIZON_Y) / max(0.001, u_reflectHeight), 0.0, 1.0); // 0 at the horizon and above it
    float below = step(HORIZON_Y, uv.y);
    float squash = max(0.001, u_reflectHeight) / u_maxHeight; // the reflection peaks at its own height
    baseHalfW *= mix(1.0, u_reflectWidth, below);
    float dy = mix(HORIZON_Y - uv.y, (uv.y - HORIZON_Y) / squash, below);
    float softX = px * (0.85 + depth * 5.0); // the reflection blurs as it sinks
    float softY = py * mix(0.85, 0.85 / squash, below);
    float capR = max(1.0, tipHalfW * u_res.x * 0.55);
    float flowPhase = u_time * u_colorFlow * 0.22 + u_bass * 0.25;
    vec3 spireAccum = col;

    for (int o = -1; o <= 1; o++) {
      float idx = nearestIdx + float(o);
      if (idx < 0.0 || idx >= NUM_SPIRES) continue;

      float u = (idx + 0.5) / NUM_SPIRES;
      float cx = startX + (idx + 0.5) * stepX;
      float amp = spireAmplitude(idx);
      // Soft knee: reaches the chosen height at full level without flattening the peaks before it
      float level = amp * 1.467 / (1.0 + amp * 0.467);
      // Levels move between the two heights, so quiet bars still move instead of sitting flat
      float h = mix(min(u_minHeight, u_maxHeight), u_maxHeight, level);

      // Straight taper that ends in a fine round cap, measured in pixels so the cap stays circular
      float tH = clamp(dy / max(0.0005, h), 0.0, 1.0);
      float yPx = dy * u_res.y;
      float capY = max(1.0, h * u_res.y - capR);
      float inCap = clamp((yPx - capY) / capR, 0.0, 1.0);
      float halfWPx = yPx < capY
        ? mix(baseHalfW * u_res.x, capR, max(0.0, yPx) / capY)
        : capR * sqrt(1.0 - inCap * inCap);
      float halfW = halfWPx * px;
      float maskX = 1.0 - smoothstep(halfW - softX, halfW + softX, abs(uv.x - cx));
      float maskY = smoothstep(-softY, softY, dy) * (1.0 - smoothstep(h - softY, h + softY, dy));
      float sMask = maskX * maskY;

      if (sMask > 0.001) {
        // Rich base-to-tip chromatic flow across u, tH, time, and bass
        float basePhase = u * 1.15 + flowPhase;
        vec3 baseCol = sampleHorizonColor(basePhase);
        vec3 midCol = sampleHorizonColor(basePhase + 0.20 + tH * 0.34);
        vec3 tipCol = sampleHorizonColor(basePhase + 0.44 + tH * 0.56);

        vec3 baseToMid = mix(baseCol, midCol, smoothstep(0.0, 0.52, tH));
        vec3 fillCol = mix(baseToMid, tipCol, smoothstep(0.45, 1.0, tH));

        // Governed internal luminance lift via u_lumBoost without harsh strobing
        fillCol *= 0.94 + u_lumBoost * 0.06;

        spireAccum = mix(spireAccum, fillCol, sMask);
      }
    }

    float fade = (1.0 - depth) * (1.0 - depth);
    col = mix(col, spireAccum, mix(1.0, REFLECT_ALPHA * fade, below));
  }

  // Thin, quiet horizon line, reaching just past the outer bars
  {
    float edgeFade = 1.0 - smoothstep(halfRow - 0.06, halfRow + 0.06, abs(uv.x - 0.5));
    float distY = abs(uv.y - HORIZON_Y);
    float lineHalf = max(py * 0.5, 0.0004);
    float coreLine = 1.0 - smoothstep(lineHalf * 0.3, lineHalf * 1.15, distY);
    float lineAlpha = coreLine * edgeFade * 0.26;
    col = mix(col, u_ink, lineAlpha);
  }

  // Subtle 8-bit anti-banding dither
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  col = clamp(col + dither, 0.0, 1.0);

  gl_FragColor = vec4(col, 1.0);
}
`;

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.trim().replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  return [0, 0, 0];
}

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const kind = type === gl.VERTEX_SHADER ? 'vertex' : 'fragment';
    console.error(`[Study03Horizon] ${kind} shader compile error:`, gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function Study03Horizon({
  engine,
  colors,
  reducedMotion,
  tweaks = DEFAULT_STUDY_TWEAKS.horizon,
}: Study03HorizonProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Counts graphics resets; each one reruns the setup below, because a reset destroys every GL object
  const [contextEpoch, setContextEpoch] = useState(0);
  const colorsRef = useRef<StageColors>(colors);
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const tweaksRef = useRef<HorizonTweaks>(tweaks);

  // Keep latest props in refs so uniform updates never recreate WebGL context
  colorsRef.current = colors;
  reducedMotionRef.current = reducedMotion;
  tweaksRef.current = tweaks;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });

    if (!gl) {
      console.error('[Study03Horizon] WebGL context unavailable.');
      return;
    }

    const vertShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fragShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vertShader || !fragShader) {
      if (vertShader) gl.deleteShader(vertShader);
      if (fragShader) gl.deleteShader(fragShader);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertShader);
      gl.deleteShader(fragShader);
      return;
    }

    gl.attachShader(program, vertShader);
    gl.attachShader(program, fragShader);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('[Study03Horizon] program link error:', gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      gl.deleteShader(vertShader);
      gl.deleteShader(fragShader);
      return;
    }

    // Fullscreen triangle covering clip space with zero diagonal seam
    const quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW
    );

    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    // 64x1 LUMINANCE UNSIGNED_BYTE spectrum texture
    const spectrumBytes = new Uint8Array(SPECTRUM_SIZE);
    const spectrumTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, spectrumTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.LUMINANCE,
      SPECTRUM_SIZE,
      1,
      0,
      gl.LUMINANCE,
      gl.UNSIGNED_BYTE,
      spectrumBytes
    );

    // Look up uniform locations once
    const uRes = gl.getUniformLocation(program, 'u_res');
    const uTime = gl.getUniformLocation(program, 'u_time');
    const uMotion = gl.getUniformLocation(program, 'u_motion');
    const uSub = gl.getUniformLocation(program, 'u_sub');
    const uBass = gl.getUniformLocation(program, 'u_bass');
    const uKick = gl.getUniformLocation(program, 'u_kick');
    const uMid = gl.getUniformLocation(program, 'u_mid');
    const uAir = gl.getUniformLocation(program, 'u_air');
    const uOnset = gl.getUniformLocation(program, 'u_onset');
    const uEnergy = gl.getUniformLocation(program, 'u_energy');
    const uMicSilence = gl.getUniformLocation(program, 'u_micSilence');
    const uReactivity = gl.getUniformLocation(program, 'u_reactivity');
    const uBassPunch = gl.getUniformLocation(program, 'u_bassPunch');
    const uBarWidth = gl.getUniformLocation(program, 'u_barWidth');
    const uBarDistance = gl.getUniformLocation(program, 'u_barDistance');
    const uMinHeight = gl.getUniformLocation(program, 'u_minHeight');
    const uMaxHeight = gl.getUniformLocation(program, 'u_maxHeight');
    const uReflectWidth = gl.getUniformLocation(program, 'u_reflectWidth');
    const uReflectHeight = gl.getUniformLocation(program, 'u_reflectHeight');
    const uColorFlow = gl.getUniformLocation(program, 'u_colorFlow');
    const uBreakMix = gl.getUniformLocation(program, 'u_breakMix');
    const uBuildMix = gl.getUniformLocation(program, 'u_buildMix');
    const uDropMix = gl.getUniformLocation(program, 'u_dropMix');
    const uTension = gl.getUniformLocation(program, 'u_tension');
    const uGenre = gl.getUniformLocation(program, 'u_genre');
    const uBeatSwing = gl.getUniformLocation(program, 'u_beatSwing');
    const uLumBoost = gl.getUniformLocation(program, 'u_lumBoost');
    const uCalmIdle = gl.getUniformLocation(program, 'u_calmIdle');
    const uBg = gl.getUniformLocation(program, 'u_bg');
    const uInk = gl.getUniformLocation(program, 'u_ink');
    const uStops =
      gl.getUniformLocation(program, 'u_stops[0]') ??
      gl.getUniformLocation(program, 'u_stops');
    const uSpectrum = gl.getUniformLocation(program, 'u_spectrum');

    gl.useProgram(program);
    if (uSpectrum) gl.uniform1i(uSpectrum, 0);

    // Pre-allocated scratch buffers (zero GC per frame)
    const stopBuffer = new Float32Array(15);
    let syncedColors: StageColors | null = null;
    let contextLost = false;
    let width = 1;
    let height = 1;
    let lastDriftTime = -1;
    let shaderTime = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      const cssW = parent ? parent.clientWidth : window.innerWidth;
      const cssH = parent ? parent.clientHeight : window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextW = Math.max(1, Math.round(cssW * dpr));
      const nextH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
      width = nextW;
      height = nextH;
      gl.viewport(0, 0, width, height);
    };

    const syncPaletteUniforms = () => {
      const next = colorsRef.current;
      if (next === syncedColors) return;
      syncedColors = next;

      const bg = hexToRgb01(next.bg);
      const ink = hexToRgb01(next.ink);

      for (let i = 0; i < 5; i++) {
        const rgb = hexToRgb01(next.stops[i]);
        stopBuffer[i * 3] = rgb[0];
        stopBuffer[i * 3 + 1] = rgb[1];
        stopBuffer[i * 3 + 2] = rgb[2];
      }

      if (uBg) gl.uniform3f(uBg, bg[0], bg[1], bg[2]);
      if (uInk) gl.uniform3f(uInk, ink[0], ink[1], ink[2]);
      if (uStops) gl.uniform3fv(uStops, stopBuffer);
    };

    const renderFrame = (frame: Readonly<MotionFrame>) => {
      if (contextLost) return;

      const isReduced = reducedMotionRef.current;
      // Continuously drive u_time from MotionFrame.driftTime (even during silence); freeze under reducedMotion
      if (lastDriftTime < 0) {
        lastDriftTime = frame.driftTime;
        if (!isReduced) {
          shaderTime = frame.driftTime;
        }
      } else {
        const driftDt = Math.max(0, Math.min(0.05, frame.driftTime - lastDriftTime));
        lastDriftTime = frame.driftTime;
        if (!isReduced) {
          shaderTime += driftDt;
        }
      }

      // Upload 64-bin spectrum texture
      const spec = frame.spectrum;
      const len = Math.min(SPECTRUM_SIZE, spec.length);
      for (let i = 0; i < len; i++) {
        const v = Math.max(0, Math.min(1, spec[i]));
        spectrumBytes[i] = Math.round(v * 255);
      }
      for (let i = len; i < SPECTRUM_SIZE; i++) {
        spectrumBytes[i] = 0;
      }

      gl.useProgram(program);
      syncPaletteUniforms();

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, spectrumTex);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        SPECTRUM_SIZE,
        1,
        gl.LUMINANCE,
        gl.UNSIGNED_BYTE,
        spectrumBytes
      );

      const t = tweaksRef.current;

      if (uRes) gl.uniform2f(uRes, width, height);
      if (uTime) gl.uniform1f(uTime, shaderTime);
      if (uMotion) gl.uniform1f(uMotion, isReduced ? 0.0 : 1.0);
      if (uSub) gl.uniform1f(uSub, frame.subWeight);
      if (uBass) gl.uniform1f(uBass, frame.bassPunch);
      if (uKick) gl.uniform1f(uKick, frame.kickPulse);
      // Kick owns the centre spires, snare the flanks, hats the outer wings
      if (uMid) gl.uniform1f(uMid, Math.max(frame.midBody, frame.snarePulse * 0.8));
      if (uAir) gl.uniform1f(uAir, Math.max(frame.airShimmer, frame.hatPulse * 0.85));
      if (uOnset) gl.uniform1f(uOnset, frame.beatPulse * 0.65);
      if (uEnergy) gl.uniform1f(uEnergy, frame.energy);
      if (uMicSilence) gl.uniform1f(uMicSilence, frame.micSilenceMix);
      if (uReactivity) gl.uniform1f(uReactivity, t.reactivity);
      if (uBassPunch) gl.uniform1f(uBassPunch, t.bassPunch);
      if (uBarWidth) gl.uniform1f(uBarWidth, t.barWidth / 100);
      if (uBarDistance) gl.uniform1f(uBarDistance, t.barDistance / 100);
      if (uMinHeight) gl.uniform1f(uMinHeight, t.minHeight / 100);
      if (uMaxHeight) gl.uniform1f(uMaxHeight, t.maxHeight / 100);
      if (uReflectWidth) gl.uniform1f(uReflectWidth, t.reflectionWidth / 100);
      if (uReflectHeight) gl.uniform1f(uReflectHeight, t.reflectionHeight / 100);
      if (uColorFlow) gl.uniform1f(uColorFlow, t.colorFlow);
      if (uBreakMix) gl.uniform1f(uBreakMix, frame.breakdownMix);
      if (uBuildMix) gl.uniform1f(uBuildMix, frame.buildMix);
      if (uDropMix) gl.uniform1f(uDropMix, frame.dropMix);
      if (uTension) gl.uniform1f(uTension, frame.sceneTension);
      if (uGenre) gl.uniform3f(uGenre, frame.houseMix, frame.technoMix, frame.raveMix);
      if (uBeatSwing) gl.uniform1f(uBeatSwing, frame.beatSwing);
      if (uLumBoost) gl.uniform1f(uLumBoost, frame.luminanceBoost);
      if (uCalmIdle) gl.uniform1f(uCalmIdle, frame.calmIdle);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
    };

    const handleContextRestored = () => {
      setContextEpoch((n) => n + 1);
    };

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    resize();
    renderFrame(engine.getMotionFrame());

    const unobserveSize = observeStageSize(canvas.parentElement ?? canvas, () => {
      resize();
      renderFrame(engine.getMotionFrame());
    });

    const unsubscribe = engine.subscribeMotion(renderFrame);

    return () => {
      unsubscribe();
      unobserveSize();
      canvas.removeEventListener('webglcontextlost', handleContextLost, false);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);

      if (!gl.isContextLost()) {
        gl.deleteTexture(spectrumTex);
        gl.deleteBuffer(quadBuffer);
        gl.deleteProgram(program);
        gl.deleteShader(vertShader);
        gl.deleteShader(fragShader);
      }
    };
  }, [engine, contextEpoch]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        display: 'block',
        pointerEvents: 'none',
      }}
    />
  );
}

export default Study03Horizon;
