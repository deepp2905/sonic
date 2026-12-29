# SONIC

> A restrained, experimental audio visualizer lab for deep minimal house, techno, and rave music — exploring **Pure CSS**, **Motion springs**, **GLSL shaders**, **Three.js**, and **architectural wireframes** as five focused studies.

Built with a design-engineering bias toward **negative space, physical timing, and tactile UI**: asymmetric audio envelopes instead of raw FFT jitter, one motion engine per layer, no animation when the keyboard drives the controls, and a borderless frosted floating dock that disappears when idle.

---

## Studies

Each study stays pure in its primary medium — no forced mashups of competing engines. We build and tune **one visualizer at a time**.

| # | Study | Medium | Visual Direction | Status |
| --- | --- | --- | --- | --- |
| `1` | **Corridor** | Three.js | One-point hairline perspective corridor with frameless glowing slabs | Stage preview |
| `2` | **Ribbon** | Motion SVG | Phase-twisted sine ribbon | Stage preview |
| `3` | **Sculpture** | Three.js | Monochrome curl-noise stipple/particle-cloud folded sphere | Stage preview |
| `4` | **Shutter** | Pure CSS (`transform`, `opacity`) | Horizontal fluted-glass louvers refracting a soft spectral orb | Stage preview |
| `5` | **Membrane** | Motion (`useMotionValue`, `useSpring`) | Segmented LED matrix with damped spring inertia | Stage preview |
| `6` | **Cylinder** | Three.js | The corridor as a round tunnel | Stage preview |
| `7` | **Horizon** | GLSL Fragment Shader | Bi-polar cathedral waveform spires over a short, fading reflection | Stage preview |

See [PLAN.md](./PLAN.md) for the full design system, motion rules, reference synthesis, and roadmap.

---

## Audio Engine

`src/audio/AudioEngine.ts` runs a decoupled `requestAnimationFrame` loop with **zero per-frame React re-renders**. Components subscribe directly and mutate DOM refs or `<canvas>` buffers in place.

### Sources
- **`DEMO` (default, active on load)** — Silent pulse at the genre's tempo, so the full-screen canvas breathes immediately. Each page load picks a genre at random, never the same one twice in a row. Press `Space` to hear the genre's track, and the visuals follow the recording (`src/audio/DemoPlayer.ts`). Pausing keeps its place. A track downloads the first time you play it.
- **`DEVICE`** — Captures live audio from **Spotify, YouTube, or any app on the same machine** via `getDisplayMedia({ video: true, audio: { ... }, systemAudio: 'include' })`. Pick a browser tab or **Entire Screen + check "Share system audio"**. The unused video track stays disabled (so Chromium keeps the audio stream alive), and audio routes strictly to `AnalyserNode` (no feedback echo). Not shown in the menu for now; the engine still supports it through `engine.setSource('device')`.
- **`MIC`** — Raw `getUserMedia` microphone input with `echoCancellation`, `noiseSuppression`, and `autoGainControl` disabled so browser DSP never crushes sub-bass or kick transients.

### Demo Tracks
All three are [CC0](https://creativecommons.org/publicdomain/zero/1.0/) (public domain): free to use and share, no credit required. Each is cut to a seamless loop and levelled to the same loudness.

| Genre | Track | Artist | Tempo |
| --- | --- | --- | --- |
| `HOUSE` | [Funky House](https://opengameart.org/content/funky-house) | Of Far Different Nature | `128 BPM` |
| `TECHNO` | [Robotic City V2](https://opengameart.org/content/robotic-city-v2) | section31 | `130 BPM` |
| `RAVE` | [Sky Trance](https://opengameart.org/content/sky-trance) | MintoDog | `140 BPM` |

### How Motion Follows Sound
Hits follow the live loudness of the bass, mids and highs (`src/audio/LiveLevels.ts`), so they land with the sound and their size follows how loud it is. A detected drum only adds a small accent. The tempo tracker sets the slow things: travel speed, the BPM readout, genre and song structure.

### Genre Feel (`AUTO` / `HOUSE` / `TECHNO` / `RAVE`)
Each genre moves every study differently. House rolls in long, rounded waves; techno locks into blocks and rings that trade sides on the beat; rave is faster, spikier and mirrored.

**`AUTO`** *(default)* listens on `DEVICE` and `MIC` and picks the genre from tempo, how busy the mids are, and brightness (`src/audio/GenreDetector.ts`). It decides after about 8 seconds, needs clear evidence to change, and blends over about 2 seconds. In `DEMO` it keeps the genre the demo is playing. Pressing a genre pins it.

Each genre also sets its own response:

| Preset | Tempo | Attack | Release | Gain | Character |
| --- | --- | --- | --- | --- | --- |
| **`HOUSE`** | `128 BPM` | `20 ms` | `260 ms` | `0.95×` | Liquid, warm, restrained |
| **`TECHNO`** | `130 BPM` | `10 ms` | `140 ms` | `1.15×` | Sharp, stark, architectural snap |
| **`RAVE`** | `140 BPM` | `12 ms` | `210 ms` | `1.35×` | Dynamic headroom & drop contrast |

### Curated Signals
Instead of exposing 256 noisy FFT bars, every study reads smooth, musically weighted signals:
- `sub` (`20–85 Hz`) — slow weight, spatial breathing
- `kick` (`45–190 Hz` + onset gate) — louver punch, transient snap
- `mid` (`190 Hz–2.6 kHz`) — harmonic tension, morphing
- `air` (`2.6–15.5 kHz`) — shimmer, ripple, micro-ticks
- `energy` — slow rolling envelope so breakdowns stay sparse and drops hit
- `beatPhase` — `0..1` phase locked to BPM, plus 64-bin `spectrum` and 128-sample `waveform`

---

## Palette & Mode System

8 dark palettes (`src/theme/palettes.ts` + `src/styles/tokens.css`), using native CSS `oklch()` with sRGB fallbacks. Every study draws with the same five palette colours (`getVisualStops`); press the dock's color pill or `P` for the next one. `Auto`, after the last palette, shuffles through all of them, holding each for 2 seconds and easing into the next over 2.

- **Brutalist Monochrome:** `Void`, `Slate`, `Infrared`, `Acid`
- **OKLCH Spectral Gradients:** `Sunrise`, `Thermal`, `Afterglow`, `Cobalt`

Opens full-screen on `Corridor`, already playing, with `Auto` on: it starts at **OKLCH Sunrise** and flows on from there.

---

## UI & Motion Craft

- **Borderless frosted floating dock** (`backdrop-filter: blur(20px) saturate(140%)`, zero border) centered at the bottom edge.
- **Auto-hides after 2.5s of mouse idle** (stays open while hovered or when a dock menu or the Tuning Popover is open). The projection canvas itself is hands-off — mouse movement only wakes the dock.
- **Zero animation on keyboard shortcuts** (`data-instant`), except switching studies, which matches the menu.
- **Compositor-only transitions** (`transform`, `opacity`, `clip-path`), custom easing (`cubic-bezier(0.23, 1, 0.32, 1)`), origin-aware popover scaling from `scale(0.95)`, `scale(0.97)` button press feedback, and `prefers-reduced-motion` support.
- **Tabular numbers** (`font-variant-numeric: tabular-nums`) on all live audio and BPM readouts.

### Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `1` – `7` | Switch between Corridor, Ribbon, Sculpture, Shutter, Membrane, Cylinder and Horizon, with the same transition as the menu |
| `Space` | Play / pause the demo track, or mute / unmute live input |
| `P` | Next palette, then `Auto` *(instant)* |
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
    DemoPlayer.ts       # Loops the CC0 house, techno and rave tracks in public/audio
  sound/
    engine.ts           # Click sounds: synthesized, speakers only, silent while the mic listens
    sounds.ts           # The sound set, shared with the portfolio
  theme/
    palettes.ts         # 8 dark palettes: metadata & gradient helpers
  styles/
    tokens.css          # Motion curves, durations, OKLCH tokens, reduced-motion rules
    lab.css             # Borderless frosted floating dock, tuning popover, study styles
  components/
    LabShell.tsx        # Full-screen stage, floating dock, fullscreen, idle auto-hide, hotkeys
    DockMenu.tsx        # Dock pill that opens the study menu above it
    SwapLabel.tsx       # Study and palette names that change in place
    TuningPopover.tsx   # Study sliders, genre feel, audio response, beat sync
    StatusBanner.tsx    # Toasts at the top of the stage
    Tooltips.tsx        # One tip for every control with data-tip
    TelemetryMeters.tsx # Tabular-nums SUB/KCK/MID/AIR bars mutated via direct DOM refs
  studies/
    studies.ts          # Study metadata & definitions, in dock order
    studyIcons.ts       # Study menu icons, drawn to match Hugeicons
    StudyStage.tsx      # Live audio-reactive stage previews
  App.tsx
  main.tsx
```

---

## Stack

- **React 19** + **TypeScript** + **Vite 6**
- **Web Audio API** (`AnalyserNode`, `getDisplayMedia`, `getUserMedia`, looped `AudioBufferSourceNode`)
- **Three.js** + **Motion (`motion/react`)** + **Hugeicons** (Stroke Rounded)
- **Geist** & **Geist Mono** typography

---

## License

[MIT](./LICENSE) © 2026 dmpatel7
