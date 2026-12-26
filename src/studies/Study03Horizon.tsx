import { useEffect, useRef } from 'react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import { getPaletteTokens, type ColorMode, type PaletteId } from '../theme/palettes';
import { DEFAULT_STUDY_TWEAKS, type HorizonTweaks } from './studyTweaks';

export interface Study03HorizonProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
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
uniform float u_isLight;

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
uniform float u_spireHeight;
uniform float u_colorRichness;
uniform float u_colorFlow;
uniform float u_coreGlow;
uniform float u_isMonoPalette;

uniform float u_breakMix;
uniform float u_buildMix;
uniform float u_dropMix;
uniform float u_tension;
uniform float u_lumBoost;
uniform float u_calmIdle;

uniform vec3 u_bg;
uniform vec3 u_ink;
uniform vec3 u_stops[5];
uniform sampler2D u_spectrum;

const float HORIZON_Y = 0.72;
const float NUM_SPIRES = 40.0;
const float SPAN_W = 1040.0 / 1440.0;
const float MAX_UP_H = 0.56;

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

vec3 sampleVivid5(float t) {
  float x = clamp(t, 0.0, 1.0) * 4.0;
  vec3 c0 = vec3(0.165, 0.208, 1.0);
  vec3 c1 = vec3(0.0, 0.898, 1.0);
  vec3 c2 = vec3(1.0, 0.353, 0.212);
  vec3 c3 = vec3(1.0, 0.784, 0.239);
  vec3 c4 = vec3(0.851, 0.118, 0.522);
  if (x < 1.0) return mix(c0, c1, x);
  if (x < 2.0) return mix(c1, c2, x - 1.0);
  if (x < 3.0) return mix(c2, c3, x - 2.0);
  return mix(c3, c4, x - 3.0);
}

vec3 sampleHorizonColor(float t) {
  float w = pingPong01(t);
  vec3 palCol = samplePalette5(w);
  vec3 vividCol = sampleVivid5(w);
  float monoToVivid = u_isMonoPalette * smoothstep(0.25, 1.1, u_colorRichness);
  return mix(palCol, vividCol, monoToVivid);
}

float spireAmplitude(float idx) {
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
    outerWing * 1.95 * (u_air * 0.68 + u_mid * 0.16 + u_buildMix * 0.22 + u_tension * 0.10)
  ) * u_reactivity;

  // Continuous living wave drift with strong organ-pipe differentiation
  float waveDrift = sin(u_time * 1.45 + idx * 0.68) * 0.075 * (0.45 + 0.55 * organCadence);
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
  float startX = 0.5 - SPAN_W * 0.5;
  float stepX = SPAN_W / NUM_SPIRES;
  float baseHalfW = stepX * 0.42;
  float tipHalfW = stepX * 0.055;
  float fIdx = (uv.x - startX) / stepX - 0.5;
  float nearestIdx = floor(fIdx + 0.5);
  vec3 coreTint = mix(u_ink, vec3(1.0), 1.0 - u_isLight);

  // 40 Cathedral Waveform Spires + Axial Cores
  if (uv.y <= HORIZON_Y + py * 2.0 && uv.y >= 0.04) {
    float dy = HORIZON_Y - uv.y;
    float heightScale = clamp(u_spireHeight, 0.4, 1.5);
    float flowPhase = u_time * u_colorFlow * 0.22 + u_bass * 0.25;
    vec3 spireAccum = col;

    for (int o = -1; o <= 1; o++) {
      float idx = nearestIdx + float(o);
      if (idx < 0.0 || idx >= NUM_SPIRES) continue;

      float u = (idx + 0.5) / NUM_SPIRES;
      float cx = startX + (idx + 0.5) * stepX;
      float amp = spireAmplitude(idx);
      float rawH = amp * MAX_UP_H * heightScale;
      float maxH = HORIZON_Y - 0.06;
      // Smooth hyperbolic asymptote preserves sharp cathedral peaks without flat-top clipping
      float h = maxH * (rawH / (maxH + rawH * 0.55));

      // Crisp anti-aliased tapered trapezoid
      float tH = clamp(dy / max(0.0005, h), 0.0, 1.0);
      float halfW = mix(baseHalfW, tipHalfW, tH);
      float maskX = 1.0 - smoothstep(halfW - px * 0.85, halfW + px * 0.85, abs(uv.x - cx));
      float maskY = smoothstep(-py * 0.75, py * 0.75, dy) * (1.0 - smoothstep(h - py * 0.85, h + py * 0.85, dy));
      float sMask = maskX * maskY;

      if (sMask > 0.001) {
        // Rich base-to-tip chromatic flow across u, tH, time, and bass
        float basePhase = u * 1.15 + flowPhase;
        vec3 baseCol = sampleHorizonColor(basePhase) * mix(0.68, 0.86, u_isLight);
        vec3 midCol = sampleHorizonColor(basePhase + 0.20 + tH * 0.34);
        vec3 tipCol = sampleHorizonColor(basePhase + 0.44 + tH * 0.56);

        vec3 baseToMid = mix(baseCol, midCol, smoothstep(0.0, 0.52, tH));
        vec3 fillCol = mix(baseToMid, tipCol, smoothstep(0.45, 1.0, tH));

        // Luminous contrasting tip lift with bass & energy
        float tipLift = smoothstep(0.50, 1.0, tH) * (0.12 + u_bass * u_bassPunch * 0.24 + u_energy * 0.14);
        vec3 tipBright = mix(tipCol + vec3(0.18), vec3(1.0), 0.42);
        fillCol = mix(fillCol, tipBright, clamp(tipLift * mix(1.0, 0.38, u_isLight), 0.0, 0.72));

        // Luma-preserving saturation boost driven by u_colorRichness
        float luma = dot(fillCol, vec3(0.2126, 0.7152, 0.0722));
        fillCol = clamp(mix(vec3(luma), fillCol, 0.35 + u_colorRichness * 0.85), 0.0, 1.0);

        // Subtle base tonal depth
        float baseGlow = (1.0 - tH) * (0.10 + u_kick * 0.05 + u_onset * 0.04 + u_lumBoost * 0.10);
        fillCol = mix(fillCol, mix(coreTint, fillCol, 0.55), baseGlow * (1.0 - u_isLight * 0.65));

        // Luminous thin axial core needle along center of tall spires (dark mode only)
        float coreHalfW = max(px * 0.55, tipHalfW * 0.36);
        float coreX = 1.0 - smoothstep(coreHalfW * 0.32, coreHalfW * 1.48, abs(uv.x - cx));
        float tallWeight = smoothstep(0.18, 0.56, amp);
        float coreAlpha = coreX * tallWeight * (0.36 + 0.42 * (1.0 - tH * 0.52)) * mix(0.95, 0.0, u_isLight) * u_coreGlow * (1.0 - u_micSilence * 0.85);
        fillCol = mix(fillCol, coreTint, clamp(coreAlpha, 0.0, 1.0));

        // Governed internal luminance lift via u_lumBoost without harsh strobing
        float lumLift = 0.90 + u_energy * 0.10 + u_lumBoost * 0.24;
        fillCol = clamp(mix(fillCol * lumLift, fillCol, u_isLight * 0.75), 0.0, 1.0);

        spireAccum = mix(spireAccum, fillCol, sMask);
      }
    }

    col = spireAccum;
  }

  // Thin, quiet horizon line
  {
    float edgeFade = smoothstep(0.08, 0.20, uv.x) * (1.0 - smoothstep(0.80, 0.92, uv.x));
    float distY = abs(uv.y - HORIZON_Y);
    float lineHalf = max(py * 0.5, 0.0004);
    float coreLine = 1.0 - smoothstep(lineHalf * 0.3, lineHalf * 1.15, distY);
    float lineAlpha = coreLine * edgeFade * mix(0.26, 0.22, u_isLight);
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
  paletteId,
  mode,
  reducedMotion,
  tweaks = DEFAULT_STUDY_TWEAKS.horizon,
}: Study03HorizonProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<PaletteId>(paletteId);
  const modeRef = useRef<ColorMode>(mode);
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const tweaksRef = useRef<HorizonTweaks>(tweaks);

  // Keep latest props in refs so uniform updates never recreate WebGL context
  paletteRef.current = paletteId;
  modeRef.current = mode;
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
    const uIsLight = gl.getUniformLocation(program, 'u_isLight');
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
    const uSpireHeight = gl.getUniformLocation(program, 'u_spireHeight');
    const uColorRichness = gl.getUniformLocation(program, 'u_colorRichness');
    const uColorFlow = gl.getUniformLocation(program, 'u_colorFlow');
    const uCoreGlow = gl.getUniformLocation(program, 'u_coreGlow');
    const uIsMonoPalette = gl.getUniformLocation(program, 'u_isMonoPalette');
    const uBreakMix = gl.getUniformLocation(program, 'u_breakMix');
    const uBuildMix = gl.getUniformLocation(program, 'u_buildMix');
    const uDropMix = gl.getUniformLocation(program, 'u_dropMix');
    const uTension = gl.getUniformLocation(program, 'u_tension');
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
    let cachedPaletteKey = '';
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
      const pId = paletteRef.current;
      const m = modeRef.current;
      const key = `${pId}:${m}`;
      if (key === cachedPaletteKey) return;
      cachedPaletteKey = key;

      const tokens = getPaletteTokens(pId, m);
      const bg = hexToRgb01(tokens.bg);
      const ink = hexToRgb01(tokens.ink);

      // 5-stop bi-polar symmetry: polarStop on thermal, symmetric [0,1,2,1,0] on mono/other palettes
      // (avoids pale background-tinted stop[3] washing out the right wing in light mode)
      const fiveStops = tokens.polarStop
        ? [
            tokens.stops[0],
            tokens.stops[1],
            tokens.stops[2],
            tokens.stops[3],
            tokens.polarStop,
          ]
        : [
            tokens.stops[0],
            tokens.stops[1],
            tokens.stops[2],
            tokens.stops[1],
            tokens.stops[0],
          ];

      for (let i = 0; i < 5; i++) {
        const rgb = hexToRgb01(fiveStops[i]);
        stopBuffer[i * 3] = rgb[0];
        stopBuffer[i * 3 + 1] = rgb[1];
        stopBuffer[i * 3 + 2] = rgb[2];
      }

      if (uBg) gl.uniform3f(uBg, bg[0], bg[1], bg[2]);
      if (uInk) gl.uniform3f(uInk, ink[0], ink[1], ink[2]);
      if (uStops) gl.uniform3fv(uStops, stopBuffer);
      if (uIsLight) gl.uniform1f(uIsLight, m === 'light' ? 1.0 : 0.0);
      if (uIsMonoPalette) {
        gl.uniform1f(uIsMonoPalette, pId === 'mono-raw' || pId === 'mono-mineral' ? 1.0 : 0.0);
      }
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
      if (uSpireHeight) gl.uniform1f(uSpireHeight, t.spireHeight);
      if (uColorRichness) gl.uniform1f(uColorRichness, t.colorRichness);
      if (uColorFlow) gl.uniform1f(uColorFlow, t.colorFlow);
      if (uCoreGlow) gl.uniform1f(uCoreGlow, t.coreGlow);
      if (uBreakMix) gl.uniform1f(uBreakMix, frame.breakdownMix);
      if (uBuildMix) gl.uniform1f(uBuildMix, frame.buildMix);
      if (uDropMix) gl.uniform1f(uDropMix, frame.dropMix);
      if (uTension) gl.uniform1f(uTension, frame.sceneTension);
      if (uLumBoost) gl.uniform1f(uLumBoost, frame.luminanceBoost);
      if (uCalmIdle) gl.uniform1f(uCalmIdle, frame.calmIdle);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
    };

    const handleContextRestored = () => {
      contextLost = false;
      cachedPaletteKey = '';
    };

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    resize();
    renderFrame(engine.getMotionFrame());

    const observer = new ResizeObserver(() => {
      resize();
      renderFrame(engine.getMotionFrame());
    });
    if (canvas.parentElement) {
      observer.observe(canvas.parentElement);
    } else {
      observer.observe(canvas);
    }

    const unsubscribe = engine.subscribeMotion(renderFrame);

    return () => {
      unsubscribe();
      observer.disconnect();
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
  }, [engine]);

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
