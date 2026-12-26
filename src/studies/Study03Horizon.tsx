import { useEffect, useRef } from 'react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import { getPaletteTokens, type ColorMode, type PaletteId } from '../theme/palettes';

export interface Study03HorizonProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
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
uniform float u_kick;
uniform float u_mid;
uniform float u_air;
uniform float u_onset;
uniform float u_energy;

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

const float HORIZON_Y = 0.54;
const float NUM_SPIRES = 40.0;
const float SPAN_W = 1040.0 / 1440.0;
const float MAX_UP_H = 0.34;
const float MAX_DOWN_H = 0.24;

vec3 samplePalette5(float t) {
  float x = clamp(t, 0.0, 1.0) * 4.0;
  if (x < 1.0) return mix(u_stops[0], u_stops[1], x);
  if (x < 2.0) return mix(u_stops[1], u_stops[2], x - 1.0);
  if (x < 3.0) return mix(u_stops[2], u_stops[3], x - 2.0);
  return mix(u_stops[3], u_stops[4], x - 3.0);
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

  // Band coupling: kick/onset drive center cathedral, mid drives flanks, air/build drive outer wings
  float bandDrive =
    centralCathedral * (u_kick * 0.46 + u_onset * 0.22 + u_sub * 0.16) +
    flankButtress * 1.45 * (u_mid * 0.56 + u_energy * 0.18) +
    outerWing * 2.65 * (u_air * 0.68 + u_mid * 0.14 + u_buildMix * 0.26 + u_tension * 0.12);

  // Softly compress base body (0.06..0.60) and preserve stepped organ-pipe crown with zero plateau
  float rawBody = env * (0.30 + spec * 0.40 + bandDrive * 0.46);
  float body = 0.06 + 0.54 * (rawBody / (0.50 + rawBody));

  // Gentle alive silhouette breathing in silence driven by u_calmIdle and continuous u_time
  float idleBreath = 1.0 + sin(u_time * 0.6 + idx * 0.35) * (0.032 + u_calmIdle * 0.055);
  float structScale = 1.0 - u_breakMix * 0.34 + u_buildMix * 0.08 + u_dropMix * 0.22;
  float crownLive = centerCrown * (0.80 + u_kick * 0.22);

  // Static architectural silhouette when reducedMotion is active
  float calmAmp = (0.06 + 0.50 * env / (0.45 + env)) * organCadence + centerCrown * 1.05;
  float liveAmp = (body * organCadence + crownLive) * structScale * idleBreath;
  return clamp(mix(calmAmp, liveAmp, u_motion), 0.04, 0.96);
}

void main() {
  // Top-down normalized coords: y = 0.0 top, y = 1.0 bottom
  vec2 uv = vec2(gl_FragCoord.x / max(1.0, u_res.x), 1.0 - gl_FragCoord.y / max(1.0, u_res.y));
  float aspect = u_res.x / max(1.0, u_res.y);
  float px = 1.0 / max(1.0, u_res.x);
  float py = 1.0 / max(1.0, u_res.y);

  // 1. Base canvas
  vec3 col = u_bg;

  // 2. Horizon-bounded volumetric GodRays cathedral bloom (uv.y < HORIZON_Y ONLY)
  if (uv.y < HORIZON_Y) {
    float aboveFrac = uv.y / HORIZON_Y; // 0 top, 1 horizon
    float skyFade = smoothstep(0.0, 0.52, aboveFrac);
    // Breakdown widens soft rays; build narrows & converges shafts toward center
    float sideSpread = 0.56 + u_breakMix * 0.20 - u_buildMix * 0.10 - u_tension * 0.04;
    float sideFade = exp(-pow(max(0.0001, abs(uv.x - 0.5) / max(0.28, sideSpread)), 1.55));

    float convergeX = 0.56 - u_buildMix * 0.12 - u_tension * 0.06 + u_breakMix * 0.10;
    vec2 rayVec = vec2((uv.x - 0.5) * aspect * max(0.28, convergeX), max(0.0001, HORIZON_Y - uv.y));
    float rayDist = length(rayVec);
    float ang = atan(rayVec.x, rayVec.y);

    float raySharp = max(0.45, 1.0 - u_breakMix * 0.36 + u_buildMix * 0.42 + u_tension * 0.22);
    float t = u_time;
    float r1 = pow(max(0.0001, 0.5 + 0.5 * cos(ang * 9.0 + sin(t * 0.14) * 0.42)), 2.2 * raySharp);
    float r2 = pow(max(0.0001, 0.5 + 0.5 * cos(ang * 17.0 - t * 0.09 + 1.15)), 2.8 * raySharp);
    float r3 = pow(max(0.0001, 0.5 + 0.5 * cos(ang * 29.0 + t * 0.12 + 2.65)), 3.4 * raySharp);
    float r4 = pow(max(0.0001, 0.5 + 0.5 * cos(ang * 5.0 - t * 0.05)), 1.6 * raySharp);
    float rayShafts = r1 * 0.40 + r2 * 0.28 + r3 * 0.16 + r4 * 0.36;

    float fanCore = exp(-rayDist * (2.15 - u_breakMix * 0.45 + u_buildMix * 0.35));
    float distFade = smoothstep(0.96, 0.04, rayDist);
    float rayAudio = 0.72 + u_energy * 0.26 + u_kick * 0.18 + u_onset * 0.10 + u_lumBoost * 0.36;
    float rayMask = clamp((rayShafts * 0.76 + fanCore * 0.52) * skyFade * sideFade * distFade * rayAudio, 0.0, 1.0);

    // Warm cathedral center bloom blending into outer spectral rays
    float centerWarm = exp(-pow(max(0.0001, abs(uv.x - 0.5) / 0.22), 2.0)) * 0.52;
    vec3 rayCol = mix(samplePalette5(clamp(uv.x, 0.0, 1.0)), u_stops[2], centerWarm);

    vec3 darkRays = col + rayCol * rayMask * (0.38 + u_lumBoost * 0.08);
    vec3 lightRays = mix(col, rayCol, rayMask * (0.21 + u_lumBoost * 0.05));
    col = mix(darkRays, lightRays, u_isLight);
  }

  // 3. Soft elliptical horizon haze wash (centered at 0.5, HORIZON_Y)
  {
    float ryScale = uv.y < HORIZON_Y ? 0.112 : 0.068;
    vec2 hD = vec2((uv.x - 0.5) / 0.38, (uv.y - HORIZON_Y) / ryScale);
    float haze = exp(-dot(hD, hD) * 1.48);
    // Keep slightly stronger atmospheric weight above the horizon line
    float hazeBias = uv.y < HORIZON_Y ? 1.0 : 0.52;
    float hazePulse = 0.76 + u_sub * 0.24 + u_energy * 0.20 + u_lumBoost * 0.30;
    vec3 hazeCol = mix(samplePalette5(clamp(uv.x, 0.0, 1.0)), u_stops[2], 0.38);
    vec3 darkHaze = col + hazeCol * haze * hazeBias * 0.25 * hazePulse;
    vec3 lightHaze = mix(col, hazeCol, haze * hazeBias * 0.14 * hazePulse);
    col = mix(darkHaze, lightHaze, u_isLight);
  }

  // Geometry constants for 40 Bi-Polar Cathedral Spires
  float startX = 0.5 - SPAN_W * 0.5;
  float stepX = SPAN_W / NUM_SPIRES;
  float baseHalfW = stepX * 0.42;
  float tipHalfW = stepX * 0.055;
  float fIdx = (uv.x - startX) / stepX - 0.5;
  float nearestIdx = floor(fIdx + 0.5);
  vec3 coreTint = mix(u_ink, vec3(1.0), 1.0 - u_isLight);

  // 4. Upper 40 Bi-Polar Cathedral Waveform Spires + Axial Cores + Peak Crest Dots
  if (uv.y <= HORIZON_Y + py * 2.0 && uv.y >= HORIZON_Y - MAX_UP_H - 0.04) {
    float dy = HORIZON_Y - uv.y;
    vec3 spireAccum = col;

    for (int o = -1; o <= 1; o++) {
      float idx = nearestIdx + float(o);
      if (idx < 0.0 || idx >= NUM_SPIRES) continue;

      float u = (idx + 0.5) / NUM_SPIRES;
      float cx = startX + (idx + 0.5) * stepX;
      float amp = spireAmplitude(idx);
      float h = amp * MAX_UP_H;
      vec3 sCol = samplePalette5(u);

      // Crisp anti-aliased tapered trapezoid
      float tH = clamp(dy / max(0.0005, h), 0.0, 1.0);
      float halfW = mix(baseHalfW, tipHalfW, tH);
      float maskX = 1.0 - smoothstep(halfW - px * 0.85, halfW + px * 0.85, abs(uv.x - cx));
      float maskY = smoothstep(-py * 0.75, py * 0.75, dy) * (1.0 - smoothstep(h - py * 0.85, h + py * 0.85, dy));
      float sMask = maskX * maskY;

      if (sMask > 0.001) {
        // Subtle base-to-tip tonal depth
        float baseGlow = (1.0 - tH) * (0.14 + u_kick * 0.06 + u_onset * 0.05 + u_lumBoost * 0.14);
        vec3 fillCol = mix(sCol, mix(coreTint, sCol, 0.45), baseGlow * (1.0 - u_isLight * 0.55));

        // Luminous thin axial core needle along center of tall spires
        float coreHalfW = max(px * 0.55, tipHalfW * 0.36);
        float coreX = 1.0 - smoothstep(coreHalfW * 0.32, coreHalfW * 1.48, abs(uv.x - cx));
        float tallWeight = smoothstep(0.18, 0.56, amp);
        float coreAlpha = coreX * tallWeight * (0.36 + 0.42 * (1.0 - tH * 0.52)) * mix(0.95, 0.48, u_isLight);
        fillCol = mix(fillCol, coreTint, coreAlpha);

        // Governed internal luminance lift via u_lumBoost without harsh strobing
        float lumLift = 0.90 + u_energy * 0.10 + u_lumBoost * 0.24;
        fillCol = clamp(mix(fillCol * lumLift, fillCol, u_isLight * 0.75), 0.0, 1.0);

        spireAccum = mix(spireAccum, fillCol, sMask);
      }

      // Floating circular peak crest dot above tips where amp > 0.40
      float dotShow = smoothstep(0.40, 0.48, amp);
      if (dotShow > 0.001) {
        float dotY = HORIZON_Y - h - (0.0115 + 0.0045 * smoothstep(0.40, 1.0, amp));
        vec2 dDot = vec2((uv.x - cx) * aspect, uv.y - dotY);
        float dotDist = length(dDot);
        float dotR = max(py * 1.75, 0.0028);
        float dotMask = (1.0 - smoothstep(dotR - py * 0.75, dotR + py * 0.75, dotDist)) * dotShow;
        vec3 dotCol = mix(sCol, coreTint, mix(0.52, 0.24, u_isLight));

        if (dotMask > 0.001) {
          spireAccum = mix(spireAccum, dotCol, dotMask);
        }

        // Delicate micro-halo around crest dots in dark mode
        if (u_isLight < 0.99) {
          float dotHalo = exp(-dotDist / (dotR * 2.5)) * (0.28 + u_lumBoost * 0.18) * dotShow * (1.0 - u_isLight);
          spireAccum += sCol * dotHalo;
        }
      }
    }

    col = spireAccum;
  }

  // 5. Mirrored Water Reflection (uv.y > HORIZON_Y)
  if (uv.y > HORIZON_Y && uv.y <= HORIZON_Y + MAX_DOWN_H + 0.03) {
    float ry = uv.y - HORIZON_Y;
    float depthNorm = clamp(ry / MAX_DOWN_H, 0.0, 1.0);

    // Tapered horizontal water-ripple cut troughs filled with u_bg (widening with depth)
    // Glassier calmer water ripples during breakdown
    float rippleCalm = 1.0 - u_breakMix * 0.62;
    float logDepth = pow(max(0.0001, depthNorm), 0.72);
    float ripplePhase = logDepth * 15.5 + u_time * (0.45 + u_air * 0.18 * u_motion);
    float bandFrac = fract(ripplePhase);
    float troughWidth = mix(0.08, 0.58, smoothstep(0.06, 0.96, depthNorm)) * mix(0.55, 1.0, rippleCalm);
    float shimmer = 0.012 * sin(uv.x * 38.0 + u_time * 1.15 + logDepth * 10.0) * u_motion * rippleCalm;
    float troughDist = abs(bandFrac - 0.5) - shimmer;
    float waterSlice = smoothstep(troughWidth * 0.5 - 0.035, troughWidth * 0.5 + 0.035, troughDist);

    // Smooth entry just beneath the horizon datum line so zero hard seam appears
    float underLineGap = smoothstep(py * 1.0, py * 3.8, ry);
    vec3 reflCol = col;

    for (int o = -1; o <= 1; o++) {
      float idx = nearestIdx + float(o);
      if (idx < 0.0 || idx >= NUM_SPIRES) continue;

      float u = (idx + 0.5) / NUM_SPIRES;
      float shear = sin(idx * 0.9 + u_time * 1.9 + u_sub * 4.0 * u_motion) * 0.0045 * (1.0 + u_air * u_motion) * rippleCalm;
      float liquidWave = sin(ry * 58.0 + idx * 0.65 - u_time * 2.1) * 0.0018 * depthNorm * u_motion * rippleCalm;
      float cx = startX + (idx + 0.5) * stepX + shear * (0.35 + 0.75 * depthNorm) + liquidWave;

      float amp = spireAmplitude(idx);
      float rh = amp * MAX_DOWN_H;
      float tH = clamp(ry / max(0.0005, rh), 0.0, 1.0);
      float halfW = mix(baseHalfW, tipHalfW * 0.95, tH);

      float maskX = 1.0 - smoothstep(halfW - px * 0.95, halfW + px * 0.95, abs(uv.x - cx));
      float maskY = (1.0 - smoothstep(rh - py * 1.2, rh + py * 1.2, ry));
      float rMask = maskX * maskY;

      if (rMask > 0.001) {
        vec3 sCol = samplePalette5(u);
        // Subtle mirrored axial highlight
        float coreHalfW = max(px * 0.6, tipHalfW * 0.35);
        float coreX = 1.0 - smoothstep(coreHalfW * 0.35, coreHalfW * 1.5, abs(uv.x - cx));
        sCol = mix(sCol, coreTint, coreX * smoothstep(0.24, 0.6, amp) * 0.22 * (1.0 - u_isLight * 0.4));

        // Depth attenuation with ~0.44 peak reflection opacity
        float depthFade = 1.0 - smoothstep(0.08, 1.0, tH);
        float opacity = 0.44 * mix(0.32, 1.0, depthFade) * rMask * underLineGap;
        reflCol = mix(reflCol, sCol, opacity);
      }
    }

    // Carve smooth horizontal water-ripple cut troughs cleanly back to u_bg (softer in breakdown)
    float troughStrength = smoothstep(py * 1.2, py * 6.5, ry) * (1.0 - u_breakMix * 0.58);
    col = mix(reflCol, u_bg, (1.0 - waterSlice) * troughStrength);
  }

  // 6. Glowing 1.5px Horizon Datum Line (fading to transparent at x = 0.06 & 0.94)
  {
    float edgeFade = smoothstep(0.06, 0.24, uv.x) * (1.0 - smoothstep(0.76, 0.94, uv.x));
    float distY = abs(uv.y - HORIZON_Y);
    float lineHalf = max(py * 0.75, 0.0005); // ~1.5px total line thickness
    float coreLine = 1.0 - smoothstep(lineHalf * 0.35, lineHalf * 1.15, distY);
    float glowLine = exp(-distY / (lineHalf * 5.2)) * mix(1.0, 0.24, u_isLight);

    vec3 datumCenter = mix(vec3(1.0), u_ink, u_isLight);
    float centerBoost = exp(-pow(max(0.0001, abs(uv.x - 0.5) / 0.21), 2.0));
    vec3 edgeStop = uv.x < 0.5
      ? mix(u_stops[0], u_stops[1], smoothstep(0.06, 0.42, uv.x))
      : mix(u_stops[3], u_stops[4], smoothstep(0.58, 0.94, uv.x));
    vec3 datumCol = mix(edgeStop, datumCenter, centerBoost);

    float bright = 0.84 + u_kick * 0.22 + u_onset * 0.16 + u_energy * 0.12 + u_buildMix * 0.32 + u_tension * 0.24 + u_lumBoost * 0.28;
    vec3 darkDatum = col + datumCol * (coreLine * 0.95 + glowLine * 0.42) * edgeFade * bright;
    vec3 lightDatum = mix(
      col,
      datumCol,
      clamp((coreLine * 0.78 + glowLine * 0.16) * edgeFade * (0.68 + u_kick * 0.12 + u_buildMix * 0.18 + u_tension * 0.12 + u_lumBoost * 0.14), 0.0, 1.0)
    );
    col = mix(darkDatum, lightDatum, u_isLight);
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
}: Study03HorizonProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<PaletteId>(paletteId);
  const modeRef = useRef<ColorMode>(mode);
  const reducedMotionRef = useRef<boolean>(reducedMotion);

  // Keep latest props in refs so uniform updates never recreate WebGL context
  paletteRef.current = paletteId;
  modeRef.current = mode;
  reducedMotionRef.current = reducedMotion;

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
    const uKick = gl.getUniformLocation(program, 'u_kick');
    const uMid = gl.getUniformLocation(program, 'u_mid');
    const uAir = gl.getUniformLocation(program, 'u_air');
    const uOnset = gl.getUniformLocation(program, 'u_onset');
    const uEnergy = gl.getUniformLocation(program, 'u_energy');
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

      if (uRes) gl.uniform2f(uRes, width, height);
      if (uTime) gl.uniform1f(uTime, shaderTime);
      if (uMotion) gl.uniform1f(uMotion, isReduced ? 0.0 : 1.0);
      if (uSub) gl.uniform1f(uSub, frame.subWeight);
      if (uKick) gl.uniform1f(uKick, frame.kickPulse);
      if (uMid) gl.uniform1f(uMid, frame.midBody);
      if (uAir) gl.uniform1f(uAir, frame.airShimmer);
      if (uOnset) gl.uniform1f(uOnset, frame.beatPulse * 0.65);
      if (uEnergy) gl.uniform1f(uEnergy, frame.energy);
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
