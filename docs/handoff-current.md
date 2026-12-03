# EasySim handoff

Local verification: 2026-12-03. Baseline: `master` at `65ccdc1`.
The separate Antigravity checkout and its services were left untouched. Review changes on `codex/easysim-evidence-triage`; the default branch is not modified by this handoff.

## Code map

- `src/App.jsx`, `src/components/BomDfmView.jsx`, `src/reportEvidence.js`: current-run verdict, evidence, local Buck report attachment prioritized troubleshooting and two export formats.
- `server/index.mjs`, `engine/cli.py`: loopback API and Python RPC. Full simulation records the model inputs and fingerprints. Integral numbers are normalized for the model fingerprint so the same archive matches across a browser JSON round trip and CLI ingest.
- `engine/buck_bench.py`, `benchmarks/buck/`: as-built archive and netlist matching, operating condition checks, raw instrument record indexing, and the bench procedure/template.
- `.github/workflows/verify.yml`, `scripts/smoke.mjs`, `scripts/browser-smoke.py`: Windows verification and offline production smoke.

## Reproduce locally

Use the physical checkout at `D:\Moved\work\EasySim`. Vite production build failed from the junction alias `C:\Users\jlc\work\EasySim`; use the physical path.

```powershell
Set-Location -LiteralPath 'D:\Moved\work\EasySim'
python -m venv .venv
$env:Path = "$PWD\.venv\Scripts;$env:Path"
python -m pip install -r requirements.txt
npm ci
npm run setup:ngspice
$env:EASYSIM_OFFLINE = '1'
$env:PYTHONUTF8 = '1'
npm run build
npm test
npm run test:signoff
npm run smoke
$env:EASYSIM_API_PORT = '55188'
npm run preview
```

Installation requires network access; offline verification does not need a gateway key or private CAD files. Set `EASYSIM_QUADVISION_FIXTURE` only when running authorized private-fixture tests. To regenerate the public Buck archive, run `python -m engine.build_buck_fixture`. To run the capture workflow, see `benchmarks/buck/README.md`.

## Acceptance and remaining work

- Clean-cache `npm ci`, production build, eight JS tests and production smoke pass. Smoke imports both public archives, checks full simulations and a browser-style JSON fingerprint round trip, and passes 9/9 non-skipped solver checks. Public Python suite: 100 collected, 81 passed, 19 private-fixture cases skipped. A separate opt-in local run with QuadVision passed all 100 tests.
- Browser production QA: the built-in Buck retains its negative EMI model margin (-6.69 dB) and review state; evidence shows its solver and conditions, and U1 navigation works. Reviewed actual HTML and Markdown downloads. Imported public synthetic Buck, rejected a pending and a mismatched JSON, attached clearly labeled synthetic test data, checked both downloads for separate model and record conditions and the non-signoff notice, and detached it. The verdict did not change.
- The synthetic archive gives approximately 4.9935 V output, 61.36 mV load-step droop and 17.45 degrees C local PCB rise under the report's separate DC/step conditions. All rows remain `awaitingMeasurement` without records. Do not use this archive for fabrication or as a measured dataset.
- The workflow includes the real production browser smoke. Check the review branch PR for the remote run result.
- Actual board comparison is pending: obtain an authorized `.epro2` for the assembled revision and raw DMM output, step waveform/current, and PCB/ambient temperature records from the same unit. No hardware measurements or signatures were produced. Keep source projects and raw records private; attaching a report does not verify its authenticity, alter the automatic verdict, or edit the design.

The overview and exports now show missing baseline values as not comparable. Feedback diagnostics distinguish a named/inferred design target (or undeclared), a converged SPICE working point and a divider calculation. An inferred or solved working point is never used as a feedback ECO target. The bench guide describes generating a blank capture manifest and keeping an independent validation operating point separate from calibration.
