# TELEMETRY // 44

Formula 1 pit-wall telemetry workbench and lap engineering console built with vanilla ES6 modules, High-DPI HTML5 Canvas, GSAP ScrollTrigger, Lenis, and Matter.js.

Designed around a warm technical print palette (`#F5F0E6` Technical Cream, `#141413` Charcoal Ink, `#E85D04` Racing Amber, `#2B2D42` Slate) with high-density pit-wall instrumentation, streaming real historical session data from public motorsport APIs with zero build step.

---

## Pit-Wall Telemetry Capabilities

1. **Top Command Deck & Clickable Session Timing Tower:**
   - Sticky selector bar for Season (`2023–present`), Grand Prix, Session (`Qualifying`, `Race`, `Sprint`, `Practice 1–3`), **Driver A + Individual Lap Picker**, and **Driver B + Individual Lap Picker**.
   - Live session classification leaderboard (`P1–P20`) with one-click comparator loading and interactive 3D circuit blueprint.
2. **5-Channel Distance-Synchronized Oscilloscope Workbench:**
   - **CH.01 — Cumulative Time Delta `Δt(d)` (`s`):** Amber/Slate advantage fill over normalized distance.
   - **CH.02 — Velocity (`km/h`), DRS/Active Aero Zones & Auto-Detected Corner Apexes (`C1..Cn`):** Dual speed traces with automatic corner minimum velocity (`Vmin`) pins.
   - **CH.03 — Throttle & Hydraulic Brake (`0–100%`):** Pedal application and braking point overlays.
   - **CH.04 — Transmission Gear (`1–8`) & Engine RPM:** Stepped gear shifts paired with normalized RPM curve.
   - **CH.05 — Longitudinal G-Force (`G`):** Braking deceleration peaks and traction acceleration curve.
   - **Sector & Drag-to-Zoom Brush:** Instant `FULL LAP`, `S1`, `S2`, `S3` buttons plus horizontal click-and-drag zooming directly on any telemetry trace (double-click to reset).
   - **60fps Live Lap Replay Transport:** Play/pause (`0.5x`, `1.0x`, `2.0x`) animating both cars simultaneously around the GPS circuit map and across all 5 channels.
3. **Synchronized `/location` Circuit Map & Corner Apex Audit:**
   - **Dominance**, **Velocity Heatmap**, and **Braking Zones** modes with bidirectional crosshair scrubbing and a clickable Corner Apex `Vmin` delta table.
4. **Race Pace, Technical Ledger, Stint Matrix & Matter.js Spec Sandbox:**
   - Multi-stint race pace chart with click-to-inspect lap loading, automated race engineering debrief, 4-card technical ledger (sectors/theoretical optimal, aero traps, SVG wind vector, Jolpica championship standings), horizontal stint degradation strip (`s/lap` linear regression), and 2D Matter.js session token sandbox.

---

## Telemetry Math & API Layer

- **Distance Integration (`js/math.js`):** Integrates `car_data` velocity (`km/h` -> `m/s`) via the trapezoidal rule (`d_i = d_{i-1} + 0.5 * (v_i + v_{i-1}) * dt`), resampled onto `500` uniform distance nodes (`0%–100%`) to compute `Δt(d) = t_A(d) - t_B(d)` and detect corner `Vmin` troughs.
- **Public APIs (`js/api.js`):**
  - **OpenF1 API (`https://api.openf1.org/v1/`):** `/sessions`, `/drivers`, `/laps`, `/car_data`, `/location`, `/stints`, `/pit`, `/weather`.
  - **Jolpica F1 API (`https://api.jolpi.ca/ergast/f1/`):** `/{year}/driverStandings.json` and `/{year}/constructorStandings.json`.
- **Rate Limiting & Cache:** Sequential FIFO request queue (`395ms` minimum spacing, `< 3 req/sec`) with HTTP `429` exponential backoff and `localStorage` (`t44_v1:*`) LRU pruning.

---

## Local Run

```bash
python -m http.server 8080
```

Open `http://127.0.0.1:8080` in your browser.

---

## Live Deployment

- **Cloudflare Pages:** Connect the GitHub repository (`jaskirat025/telemetry-44`), set **Framework preset** to `None`, leave **Build command** empty, and set **Build output directory** to `/`.
- **GitHub Pages:** In **Settings -> Pages**, choose **Deploy from a branch**, select `main` and `/ (root)`, and save.
