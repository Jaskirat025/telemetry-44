# Contributing to TELEMETRY // 44

Contributions, bug reports, and telemetry feature ideas are welcome.

## Architecture Principles

- **Zero bundler / zero build step:** All application code uses native browser ES6 modules (`js/*.js`) and standard CSS custom properties (`css/style.css`).
- **Real data only:** Never hardcode mock telemetry numbers. All session timing, car data, track coordinates, stints, and standings must stream from public endpoints (OpenF1 / Jolpica).
- **Rate-limit hygiene:** Keep OpenF1 requests routed through the sequential queue in `js/api.js` so users stay within the free tier limits.
- **Visual consistency:** Maintain the 60-30-10 Warm Technical Cream (`#F5F0E6`), Charcoal (`#141413`), and Racing Amber (`#E85D04`) palette with `tabular-nums` on all numeric telemetry readouts.

## Local Workflow

1. Fork the repository and clone your fork:
   ```bash
   git clone https://github.com/<your-username>/telemetry-44.git
   cd telemetry-44
   ```
2. Start any static HTTP server from the root directory:
   ```bash
   python -m http.server 8080
   ```
3. Open `http://127.0.0.1:8080` and verify zero browser console errors across desktop and mobile viewports.
4. Create a feature branch, commit your changes with a clear conventional commit message, and open a Pull Request against `main`.
