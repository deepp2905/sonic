# SONIC

> A restrained, experimental audio visualizer lab for deep minimal house, techno, and rave music — exploring **Pure CSS**, **Motion springs**, **GLSL shaders**, **Three.js**, and **architectural wireframes** as five focused studies.

Built with a design-engineering bias toward **negative space, physical timing, and tactile UI**: asymmetric audio envelopes instead of raw FFT jitter, one motion engine per layer, zero animation on keyboard shortcuts, and a borderless frosted floating dock that disappears when idle.

---

## Studies

Each study stays pure in its primary medium — no forced mashups of competing engines. We build and tune **one visualizer at a time**.

| # | Study | Medium | Visual Direction | Status |
| --- | --- | --- | --- | --- |
| `01` | **Shutter** | Pure CSS (`transform`, `opacity`) | Horizontal fluted-glass louvers refracting a soft spectral orb | Stage preview |
| `02` | **Membrane** | Motion (`useMotionValue`, `useSpring`) | Segmented LED matrix & peak-hold ticks with damped spring inertia | Stage preview |
| `03` | **Horizon** | GLSL Fragment Shader | Bi-polar cathedral waveform spires mirrored over rippled reflections | Stage preview |
| `04` | **Sculpture** | Three.js | Monochrome curl-noise stipple/particle-cloud folded sphere | Stage preview |
| `05` | **Corridor** | Architectural Wireframe | One-point hairline perspective corridor with frameless glowing slabs | Stage preview |

See [PLAN.md](./PLAN.md) for the full design system, motion rules, reference synthesis, and roadmap.

---

## Audio Engine

`src/audio/AudioEngine.ts` runs a decoupled `requestAnimationFrame` loop with **zero per-frame React re-renders**. Components subscribe directly and mutate DOM refs or `<canvas>` buffers in place.

### Sources
- **`DEMO` (default, active on load)** — Silent-safe deterministic `125 BPM` Deep Minimal House pulse so the full-screen canvas breathes immediately. Press `Space` to unmute the procedural Web Audio synth (`src/audio/TechnoSynth.ts`: warm round sub, tight kick, swung offbeat hi-hat, filtered minor-9th dub chord stabs).
- **`DEVICE`** — Captures live audio from **Spotify, YouTube, or any app on the same machine** via `getDisplayMedia({ video: true, audio: { ... }, systemAudio: 'include' })`. Pick a browser tab or **Entire Screen + check "Share system audio"**. The unused video track stays disabled (so Chromium keeps the audio stream alive), and audio routes strictly to `AnalyserNode` (no feedback echo).
- **`MIC`** — Raw `getUserMedia` microphone input with `echoCancellation`, `noiseSuppression`, and `autoGainControl` disabled so browser DSP never crushes sub-bass or kick transients.

### Genre Feel (`AUTO` / `HOUSE` / `TECHNO` / `RAVE`)
Each genre moves every study differently. House rolls in long, rounded waves; techno locks into blocks and rings that trade sides on the beat; rave is faster, spikier and mirrored.

**`AUTO`** *(default)* listens on `DEVICE` and `MIC` and picks the genre from tempo, how busy the mids are, and brightness (`src/audio/GenreDetector.ts`). It decides after about 8 seconds, needs clear evidence to change, and blends over about 2 seconds. In `DEMO` it keeps the genre the demo is playing. Pressing a genre pins it.

Each genre also sets its own response:

| Preset | Tempo | Attack | Release | Gain | Character |
| --- | --- | --- | --- | --- | --- |
| **`HOUSE`** *(default)* | `125 BPM` | `20 ms` | `260 ms` | `0.95×` | Liquid, warm, restrained |
| **`TECHNO`** | `134 BPM` | `10 ms` | `140 ms` | `1.15×` | Sharp, stark, architectural snap |
| **`RAVE`** | `142 BPM` | `12 ms` | `210 ms` | `1.35×` | Dynamic headroom & drop contrast |

### Curated Signals
Instead of exposing 256 noisy FFT bars, every study reads smooth, musically weighted signals:
- `sub` (`20–85 Hz`) — slow weight, spatial breathing
- `kick` (`45–190 Hz` + onset gate) — louver punch, transient snap
- `mid` (`190 Hz–2.6 kHz`) — harmonic tension, morphing
- `air` (`2.6–15.5 kHz`) — shimmer, ripple, micro-ticks
- `energy` — slow rolling envelope so breakdowns stay sparse and drops hit
- `beatPhase` — `0..1` phase locked to BPM, plus 64-bin `spectrum` and 128-sample `waveform`

### What Drives What
Each property has one lead signal, and one movement per study (in bold) belongs to the kick. Builds, drops and the genre feel shape everything on top.

| Study | Kick | Sub | Mids | Highs | Tempo |
| --- | --- | --- | --- | --- | --- |
| 01 Shutter | **Slat slide** | Orb size | Glow, wave bend | Slat jitter | — |
| 02 Membrane | **Low columns**, dot size | — | Middle columns | High columns | — |
| 03 Horizon | **Centre spires** | Slow ripple | Side spires | Outer spires, tips | — |
| 04 Sculpture | **Size** | Camera | Folds and swirl | Sparkle | Spin |
| 05 Corridor | **Tiles** | Curve, camera | Height | — | Speed |
| 06 Ribbon | **Wave height** | Wave width | Twist | Fine ripple | Flow speed |
| 07 Cylinder | **Tiles** | Curve, camera | Radius | — | Speed |

Corridor and Cylinder also shorten slightly through a build and open out on the drop.

---

## Palette & Mode System

8 palettes × **Dark** and **Light** mode (`src/theme/palettes.ts` + `src/styles/tokens.css`), using native CSS `oklch()` with sRGB fallbacks.

- **Brutalist Monochrome:** `Raw Void`, `Mineral Slate`, `Infrared`, `Phosphor Acid`
- **OKLCH Spectral Gradients:** `Sunrise`, `Thermal`, `Afterglow`, `Glacial Cobalt`

Opens full-screen in **Dark · OKLCH Sunrise** (`01 / Shutter`), already playing.

---

## UI & Motion Craft

- **Borderless frosted floating dock** (`backdrop-filter: blur(20px) saturate(140%)`, zero border) centered at the bottom edge.
- **Auto-hides after 2.5s of mouse idle** (stays open while hovered or when the Tuning Popover is open). The projection canvas itself is hands-off — mouse movement only wakes the dock.
- **Zero animation on keyboard shortcuts** (`data-instant`).
- **Compositor-only transitions** (`transform`, `opacity`, `clip-path`), custom easing (`cubic-bezier(0.23, 1, 0.32, 1)`), origin-aware popover scaling from `scale(0.95)`, `scale(0.97)` button press feedback, and `prefers-reduced-motion` support.
- **Tabular numbers** (`font-variant-numeric: tabular-nums`) on all live audio and BPM readouts.

### Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `1` – `5` | Switch between Studies `01`–`05` *(instant)* |
| `Space` | Mute / unmute demo synth, or pause / resume live input |
| `D` | Toggle Dark / Light mode *(instant)* |
| `P` | Cycle through all 8 palettes *(instant)* |
| `F` | Toggle Fullscreen |
| `H` | Hide / show the floating dock *(instant)* |
| `Esc` | Close the Tuning Popover |

---

## Getting Started

```bash
npm install
npm run dev
```

Open http://localhost:5173/ in a Chromium-based browser (Chrome, Edge, Arc, Brave) for full `DEVICE` system/tab audio capture support.

### Scripts

```bash
npm run dev        # Start local Vite dev server
npm run typecheck  # Run TypeScript checks (tsc --noEmit)
npm run build      # Typecheck + production build to dist/
npm run preview    # Preview the production build locally
```

---

## Project Structure

```text
src/
  audio/
    AudioEngine.ts      # Decoupled RAF signal loop (DEMO / DEVICE / MIC + genre envelopes)
    TechnoSynth.ts      # Procedural Web Audio synth (Deep Minimal House / Techno / Rave)
  theme/
    palettes.ts         # 8 palettes × dark/light metadata & gradient helpers
  styles/
    tokens.css          # Motion curves, durations, OKLCH tokens, reduced-motion rules
    lab.css             # Borderless frosted floating dock, tuning popover, study styles
  components/
    LabShell.tsx        # Full-screen stage, floating dock, fullscreen, idle auto-hide, hotkeys
    TuningPopover.tsx   # Feel presets, mode/palette picker, envelope sliders, reduced-motion
    TelemetryMeters.tsx # Tabular-nums SUB/KCK/MID/AIR bars mutated via direct DOM refs
  studies/
    studies.ts          # Study metadata & definitions (01–05)
    StudyStage.tsx      # Live audio-reactive stage previews for Studies 01–05
  App.tsx
  main.tsx
```

---

## Stack

- **React 19** + **TypeScript** + **Vite 6**
- **Web Audio API** (`AnalyserNode`, `getDisplayMedia`, `getUserMedia`, procedural synthesis)
- **Three.js** + **Motion (`motion/react`)** + **Lucide Icons**
- **Geist** & **Geist Mono** typography

---

## License

[MIT](./LICENSE) © 2026 dmpatel7
