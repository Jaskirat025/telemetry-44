<p align="center">
  <img src="./assets/banner.png" alt="TELEMETRY // 44 — Formula 1 Pit-Wall Telemetry Workbench" width="100%" />
</p>

<p align="center">
  <a href="https://jaskirat025.github.io/telemetry-44/"><img src="https://img.shields.io/badge/Live_Demo-GitHub_Pages-E85D04?style=for-the-badge" alt="Live Demo" /></a>
  <img src="https://img.shields.io/badge/ES6-Vanilla_Modules-141413?style=for-the-badge" alt="Vanilla ES6 Modules" />
  <img src="https://img.shields.io/badge/Data-OpenF1_%2B_Jolpica-141413?style=for-the-badge" alt="OpenF1 and Jolpica APIs" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2B2D42?style=for-the-badge" alt="MIT License" /></a>
</p>

# TELEMETRY // 44

Open-source Formula 1 pit-wall telemetry workbench and lap engineering console built with vanilla ES6 modules, High-DPI HTML5 Canvas, GSAP ScrollTrigger, Lenis, and Matter.js.

Streams real historical F1 telemetry (`2023–2026`) directly in the browser from free public motorsport APIs with zero backend, zero paywall, and zero build step.

---

## Live Preview

<p align="center">
  <img src="./assets/preview.gif" alt="TELEMETRY // 44 Animated Preview" width="820" />
</p>

---

## Telemetry Workbench Capabilities

| Module | Engineering Function |
| :--- | :--- |
| **Top Pit-Wall Deck** | Sticky selector bar (`Year`, `Grand Prix`, `Session`, `Driver A + Lap`, `Driver B + Lap`), live transponder KPIs, 3D circuit blueprint, and clickable `P1–P20` session classification tower. |
| **CH.01 — Delta `Δt(d)`** | Cumulative elapsed time difference (`t_A(d) - t_B(d)`) anchored to official transponder lap duration with Amber (`#44`) vs Slate (`B`) advantage fill. |
| **CH.02 — Velocity & Apexes** | Dual speed traces (`km/h`), DRS / 2026 Straight-Line Active Aero shading, and automatic corner minimum speed (`C1..Cn`) pin detection. |
| **CH.03 — Throttle & Brake** | Pedal travel (`0–100%`) overlaid with hydraulic braking zones to compare braking points and traction pickup. |
| **CH.04 — Gear & RPM** | Stepped transmission gear trace (`G1–G8`) paired with normalized engine RPM envelope. |
| **CH.05 — Longitudinal G** | Braking deceleration peaks (`-5.5G`) and exit traction acceleration (`+2.0G`). |
| **GPS Circuit Projection** | Bidirectional `/location` XY map with **Dominance**, **Velocity Heatmap**, and **Braking Zones** modes plus clickable Corner Apex `Vmin` zoom table. |
| **60fps Lap Replay & Zoom** | Live replay transport (`0.5x / 1.0x / 2.0x`), instant `FULL LAP / S1 / S2 / S3` sector zoom, and click-and-drag brush zoom on any trace. |
| **Technical Ledger & Stints** | Sector `S1/S2/S3` & Theoretical Optimal lap, speed traps (`I1/I2/ST`), SVG wind vector compass, Jolpica championship standings, least-squares tyre degradation (`s/lap`), and Matter.js spec sandbox. |

---

## Signal Processing & Public APIs

- **Distance-Domain Integration (`js/math.js`):** Converts `car_data` velocity (`km/h` to `m/s`) and integrates over timestamp intervals `dt` using the trapezoidal rule (`d_i = d_{i-1} + 0.5 * (v_i + v_{i-1}) * dt`), resampled onto `500` uniform normalized distance nodes (`0%–100%`).
- **OpenF1 API v1 (`https://api.openf1.org/v1/`):** `/sessions`, `/drivers`, `/laps`, `/car_data`, `/location`, `/stints`, `/pit`, `/weather`.
- **Jolpica F1 API (`https://api.jolpi.ca/ergast/f1/`):** `/{year}/driverStandings.json` and `/{year}/constructorStandings.json`.
- **Rate-Limit Queue & Cache (`js/api.js`):** Sequential FIFO queue enforcing a `430ms` post-response gap with HTTP `429` exponential backoff and versioned `localStorage` (`t44_v1:*`) LRU pruning so revisited laps render in `0ms`.

---

## Quick Start

Clone the repository and serve the root folder with any static HTTP server (required for native ES6 modules):

```bash
git clone https://github.com/Jaskirat025/telemetry-44.git
cd telemetry-44

# Option 1: Python 3
python -m http.server 8080

# Option 2: Node.js
npx serve -l 8080 .
```

Open `http://127.0.0.1:8080` in your browser. No `npm install` or bundler is required.

---

## Self-Hosting & Deployment

- **GitHub Pages (Automated):** This repository includes `.github/workflows/pages.yml`. In **Settings -> Pages**, set **Source** to `GitHub Actions` to deploy automatically on every push to `main`.
- **Cloudflare Pages:** Connect your fork of `telemetry-44`, set **Framework preset** to `None`, leave **Build command** empty, and set **Build output directory** to `/`.

---

## Contributing & License

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md) for local guidelines and architecture principles.

Released under the [MIT License](./LICENSE).
