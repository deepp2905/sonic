# SONIC // Audio Visualizer Lab — Master Plan

> A tasteful, experimental techno/rave/house music visualizer lab exploring **Pure CSS**, **Motion (`motion/react`)**, **GLSL Fragment Shaders**, **Three.js**, and a **Hybrid Synthesis** — built on Emil Kowalski's design-engineering philosophy and the 8-category `improve-animations` (`AUDIT.md`) craft bar.

---

## 1. Core Design Philosophy (Restraint Over Winamp Noise)

In music visuals, **restraint is what makes drops hit**. If everything moves at 100% all the time, nothing feels heavy. We target 80% negative space, deliberate physics, and unseen timing details that feel *locked to the groove* instead of jittering to raw FFT bins.

### Non-Negotiable Motion & Craft Rules (`/emil-design-eng` + `/improve-animations`)
1. **Purpose & frequency** — Zero animation on keyboard-initiated actions (`1`–`5`, `Space`, `H`, `D`, `P`). Minimal hover motion, never decorative loops on high-frequency controls.
2. **Easing & duration** — Centralized tokens only. No `ease-in` on UI. UI transitions stay under `300ms`:
   - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` (entrances, exits, button press)
   - `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)` (on-screen movement / morphing)
   - `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` (drawers, sheets)
   - Button press: `100–160ms` | Popovers/tooltips: `125–200ms` | Study pointer crossfade: `200ms`
3. **Physicality & origin** — Never animate from `scale(0)` (start from `scale(0.95); opacity: 0`). Popovers set `transform-origin` toward their trigger corner. Pressable buttons respond with `transform: scale(0.97)` on `:active`.
4. **Interruptibility** — Use CSS transitions or Motion springs (`{ type: "spring", duration: 0.45, bounce: 0.18 }`) for dynamic UI; never `@keyframes` on rapidly toggled controls. Apply **asymmetric attack/release** timing to audio signals (fast `~15ms` attack so kicks land on the grid, organic `~220ms` exponential decay so visuals breathe).
5. **Performance** — Never `transition: all`. Animate only `transform`, `opacity`, and `clip-path`. Never update CSS variables on a parent container per audio frame — mutate target DOM refs directly inside `requestAnimationFrame`. Keep any transition `filter: blur()` ≤ `20px` (`2px` for crossfades).
6. **Accessibility** — `@media (prefers-reduced-motion: reduce)` keeps luminance, color, and subtle opacity breathing while removing camera displacement and strobe motion. Gate every `:hover` animation inside `@media (hover: hover) and (pointer: fine)`.
7. **Cohesion & legibility** — `Geist` + `Geist Mono`, `font-variant-numeric: tabular-nums` on every live audio/BPM readout, zero boxy chrome obstructing the center canvas.

---

## 2. Visual Reference Synthesis

| Pin | Reference | Visual Essence | Lab Role |
| --- | --- | --- | --- |
| 1 | `pin.it/7w4USn9CT` (Martin Naumann — *Happy Sunrise*) | Horizontal fluted-glass louvers refracting a violet/lavender/coral/amber spectral orb over olive-charcoal slats | **Study 01 — Shutter** (Pure CSS `clip-path`, optical louvers, direct-ref transform) |
| 2 | `pin.it/7hlRhURDA` (Sound Equalizer Vocabulary) | Segmented EQ bars, dot-matrix LED grids, halftone dots, floating peak-hold ticks, twisting wireframe sine ribbons | **Study 02 — Membrane** (Motion spring physics, peak-hold inertia, hardware matrix) |
| 3 | `pin.it/1iPGdHfBy` (Bi-Polar Fire & Ice Horizon) | Jagged additive waveform spires rising from a crisp horizon line, mirrored over a rippled liquid reflection | **Study 03 — Horizon** (GLSL fragment shader, spectral dispersion, reflection) |
| 4 | `pin.it/5PbXWhV3H` (Kaito Asai — *Particles Logo*) | Pure jet-black monochrome curl-noise 3D stipple/particle-cloud sphere billowing into folded cloth-like rim-lit shells | **Study 04 — Sculpture** (Three.js GPU particles, curl displacement, fog) |
| 5 | `pin.it/1920OYZu6` (NULL SIGNAL / Over Sight) | Infinite hairline wireframe corridor with frameless glowing OKLCH gradient panels & minimal 4-corner Swiss HUD | **Study 05 — Corridor** (Hybrid Synthesis) + **Lab Shell HUD** |

---

## 3. Unified Palette & Mode System (8 Palettes × Dark & Light)

Every palette supports both **Dark** and **Light** modes using native CSS `oklch()` (with sRGB fallbacks).

### Family A — Brutalist Monochrome
| ID | Label | Dark Mode | Light Mode |
| --- | --- | --- | --- |
| `mono-raw` | Raw Void | Void `#000000`, Ink `#FFFFFF`, Hairline `rgba(255,255,255,0.14)` | Paper `#FFFFFF`, Ink `#000000`, Hairline `rgba(0,0,0,0.12)` |
| `mono-mineral` | Mineral Slate | Graphite `#111214`, Silver `#C8CACD`, Accent `#E2E4E8` | Chalk `#EAEAE6`, Charcoal `#1A1B1E`, Accent `#2A2C30` |
| `mono-infrared` | Infrared | Obsidian `#070708`, Bone `#EDEDEB`, Accent `#FF2A00` (`oklch(0.62 0.25 27)`) | Gallery `#F8F8F6`, Ink `#0A0A0A`, Accent `#E62400` |
| `mono-acid` | Phosphor Acid | CRT `#080A08`, Chalk `#E8ECE6`, Accent `#C8FF00` (`oklch(0.91 0.24 128)`) | Drafting `#F3F4F0`, Carbon `#0D0F0D`, Accent `#5A7A00` |

### Family B — OKLCH Colorful Gradients
| ID | Label | Dark / Light Ground | Gradient Stops |
| --- | --- | --- | --- |
| `oklch-sunrise` | Sunrise (Pin 1) | `#141714` / `#F4F3EF` | `#9D2EE6` → `#8B88F8` → `#FF8652` → `#FFC857` |
| `oklch-thermal` | Thermal (Pin 3) | `#030305` / `#F6F7FA` | `#C41645` → `#FF6B2B` → `#FFE066` ↔ `#3EE8FF` → `#2563EB` |
| `oklch-afterglow` | Afterglow (Pin 5) | `#050506` / `#F9F8F6` | `#F5B731` → `#FF5E3A` → `#D91E63` → `#5B21B6` |
| `oklch-cobalt` | Glacial Cobalt | `#06070B` / `#F5F6FA` | `#2244FF` → `#22D3EE` → `#E879F9` → `#E0F7FF` |

---

## 4. Locked Taste Decisions

- **Opening Hero:** Opens directly **full-screen, already playing** in **Study 01 (`01 / Shutter`)**, **Dark mode**, **OKLCH Sunrise (`oklch-sunrise`)**.
- **HUD Chrome:** Minimal borderless **floating horizontal dock** with soft frosted blur (`backdrop-filter: blur(20px) saturate(140%)`, zero border) centered at the bottom edge (Study `01–05`, Audio `DEMO` / `DEVICE` / `MIC`, Play/Mute, Dark/Light, Tuning/Palette popover, **Fullscreen toggle `F`**). Auto-hides on mouse idle (~2.5s) and stays visible when hovered or while Tuning Popover is open. Zero animation on keyboard shortcuts.
- **Hands-Off Projection:** No pointer bending or drag distortion on the visualizer stage itself — mouse movement only wakes the floating dock.
- **Audio Sources (Zero File-Drop Clutter):**
  - `DEMO` (default): Silent-safe deterministic **125 BPM Deep Minimal House** pulse on load + optional audible procedural synth (warm round sub, tight kick, swung offbeat hat, filtered minor-9th dub chord stabs).
  - `DEVICE`: System / Tab audio capture (Spotify Web, YouTube, Spotify Desktop, etc.) via `getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include' })` with the video track disabled (kept alive for Chromium audio) and routed only to `AnalyserNode` (never to speakers).
  - `MIC`: Raw `getUserMedia` audio with `echoCancellation`, `noiseSuppression`, and `autoGainControl` disabled so browser DSP never crushes sub-bass or kick transients.
- **Genre Motion Envelope Presets (`HOUSE` / `TECHNO` / `RAVE`):**
  - `HOUSE` (default — Deep Minimal House): `125 BPM`, `attackMs: 20`, `releaseMs: 260`, `sensitivity: 0.95` (liquid, warm, restrained).
  - `TECHNO` (Warehouse): `134 BPM`, `attackMs: 10`, `releaseMs: 140`, `sensitivity: 1.15` (sharp, architectural snap).
  - `RAVE` (Peak Energy): `142 BPM`, `attackMs: 12`, `releaseMs: 210`, `sensitivity: 1.35` (bold dynamic headroom & drop contrast).
- **Single Motion Engine Per Layer (No Mixing):** Never combine CSS transitions and Framer Motion on the same element or property. The floating dock, popover, and Study 01 use pure GPU-composited CSS transitions; Study 02 (`Membrane`) uses pure Motion springs (`useMotionValue` + `useSpring` with tight physically damped configs like `{ stiffness: 280, damping: 24, mass: 0.9 }` or `{ type: "spring", duration: 0.42, bounce: 0.14 }`).
- **No Forced Hybrids:** Keep each study pure in its primary medium instead of smashing two competing visualizers together. Study 05 stays clean (Pin 5 Wireframe Corridor + OKLCH Slabs) unless a single lightweight layer genuinely elevates it after canvas review.
- **One Visualizer at a Time:** Build, tune, and polish one study to completion before moving to the next during Phases 3 & 4.

---

## 5. Architecture

```text
src/
  audio/
    AudioEngine.ts      # Decoupled RAF-friendly engine: DEMO / SYNTH / DEVICE / MIC + genre envelopes
    TechnoSynth.ts      # Procedural 125 BPM Deep Minimal House synth (kick, warm sub, swung hat, dub chord)
  theme/
    palettes.ts         # 8 palettes × dark/light OKLCH tokens + helpers
  styles/
    tokens.css          # Motion curves, durations, typography, base reset, reduced-motion, hover gating
    lab.css             # Floating horizontal dock, idle auto-hide, origin-aware tuning popover
  components/
    LabShell.tsx        # Full-screen stage, floating horizontal dock, fullscreen (`F`), idle hide, keyboard (`0ms`)
    TuningPopover.tsx   # Origin-aware controls: mode, family, 8 palettes, genre presets, source, BPM, attack/release
    TelemetryMeters.tsx # Tabular-nums band readouts mutated via direct DOM refs
  studies/
    StudyStage.tsx      # Hands-off calibration preview stages for Studies 01–05 (Parts 3–4 replace previews)
  App.tsx
  main.tsx
```

### Audio Signals
- `sub` (`20–60 Hz`): slow weight, camera drift, spatial warp
- `kick` (`60–120 Hz` + onset gate): punch, louver refraction, spring impulse
- `mid` (`250 Hz–2 kHz`): acid resonance, structural tension, morphing
- `air` (`6–14 kHz`): crisp shimmer, film grain, micro-ticks
- `energy`: slow 4-bar rolling envelope so breakdowns stay sparse and drops hit
- `beatPhase`: `0..1` sawtooth phase locked to BPM

---

## 6. Paper Canvas Component & Prop Matrix (`sonic` file)

Every Paper component exposes typed props (`@label`, `@min`, `@max`, `@step`, `@unit`, `@control`, `@option`) so controls can be manipulated directly in the Paper Props panel:

1. **`SonicHud`** — `hudStyle` (`floating-dock` / `corner-minimal`), `hudVisible`, `audioSource` (`demo` / `device` / `mic`), `isFullscreen`, `genrePreset` (`house` / `techno` / `rave`), `mode`, `palette`, `studyIndex`, `studyName`, `medium`, `bpm` (default `125`), `playing`, `sub`, `kick`, `mid`, `air`, `hudOpacity`, `showTelemetry`, `useAccentOverride`, `accentOverride`
2. **`Study01Shutter`** — shared audio/theme/genre props + `slatCount`, `slatGap`, `refractionShift`, `orbScale`, `orbBlur`, `grain`, `swirl`, `shaderSpeed`, `frameMs`
3. **`Study02Membrane`** — shared audio/theme/genre props + `variant` (`dot-matrix` / `segmented-bars` / `halftone-grid` / `sine-ribbon`), `columns`, `rows`, `peakHold`, `inactiveOpacity`, `springTension`, `cellGap`, `cellRadius`, `dotGridBg`, `beatPhase`
4. **`Study03Horizon`** — shared audio/theme/genre props + `horizonPosition`, `spireCount`, `spireSharpness`, `reflectionOpacity`, `reflectionRipple`, `bloomIntensity`, `hazeOpacity`, `shaderSpeed`, `frameMs`
5. **`Study04Sculpture`** — shared audio/theme/genre props + `foldDepth`, `stippleDensity`, `rimLight`, `sculptureScale`, `ditherSize`, `rotationDeg`, `shaderSpeed`, `frameMs`
6. **`Study05Corridor`** — shared audio/theme/genre props + `tunnelDepth`, `curveOffset`, `wireOpacity`, `panelGlow`, `shutterMix`, `showReticle`, `fogDensity`, `shaderSpeed`, `frameMs`

---

## 7. Build Roadmap

- [x] **Design & Reference Alignment** — 5 Pinterest references inspected + Paper typography verified (`Geist`, `Geist Mono`).
- [x] **Phase 1 — Scaffold, AudioEngine & Theme System** — Vite + React + TS, procedural 125 BPM Deep Minimal House synth, silent-safe demo pulse, `DEVICE` (system/tab) & raw `MIC` input, 8 palettes × dark/light.
- [x] **Phase 2 — Floating Horizontal Dock & Calibration Previews** — Full-screen opening hero, auto-hiding dock with fullscreen (`F`), zero-animation keyboard shortcuts, origin-aware tuning popover, telemetry meters, live previews for Studies 01–05.
- [x] **Paper Explorations (01–05)** — 6 reusable Paper JSX components with full exposed props, 44 design tokens, and 10 showcase artboards (Dark + Light & Mono + OKLCH).
- [ ] **Phase 3 — Full Builds: Studies 01–04** (After taste calibration) — Production CSS Shutter, Motion Membrane (tuned springs only), GLSL Horizon shader, Three.js Curl-Noise Particle Sculpture.
- [ ] **Phase 4 — Study 05 Corridor Polish** (After Phase 3) — Pure Pin 5 Wireframe Corridor + OKLCH Slabs build (no forced engine mashup unless warranted after canvas review).
