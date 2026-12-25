# EasySim

**Open-source circuit and PCB simulation for EasyEDA Pro** &nbsp; | &nbsp; English / [简体中文](README.zh-CN.md) &nbsp; | &nbsp; [MIT License](LICENSE)

Run SPICE on a schematic, find hotspots on the PCB, and simulate an AI-suggested change before applying it. **Try the demo locally without an API key.**

[Quick start](#quick-start) &nbsp; / &nbsp; [Reproduce the demo](#reproduce-the-demo) &nbsp; / &nbsp; [Import a project](#import-a-project) &nbsp; / &nbsp; [AI assistant](#ai-assistant)

![EasySim workbench showing a 3.3 V regulator, its PCB hotspot, a local buck converter proposal and the simulated startup waveform after the change](docs/images/ldo-demo.gif)

**The 3.3 V rail reads 3.29 V. Why is U1 so hot?** In this 12 V example, the AMS1117 dissipates **2.46 W** while the load uses **0.94 W**. The demo previews a buck converter and 2 oz copper, then reruns the model. Each heatmap has its own temperature scale.

## Quick start

Install **Python 3.10+** and **Node.js 20+** with npm. The workbench currently uses Simplified Chinese. The walkthrough below includes the exact button labels.

```sh
git clone https://github.com/zsx3896926/EasySim.git
cd EasySim
```

Create a virtual environment in the repository. Use the commands for your shell.

| Shell | Create | Activate |
| --- | --- | --- |
| Windows PowerShell | `py -3 -m venv .venv` | `.\.venv\Scripts\Activate.ps1` |
| macOS / Linux | `python3 -m venv .venv` | `source .venv/bin/activate` |

```sh
python -m pip install -r requirements.txt
npm ci
npm run dev
```

Open [127.0.0.1:5186](http://127.0.0.1:5186) and keep the terminal running. The local API listens on port 8786. If the UI port is busy, use the address printed by Vite.

## Reproduce the demo

1. Click the project name at the top left and select **JLC-LDO-3V3-MCU**. The simulation starts automatically.
2. Open **原理图与波形** (schematic and waveforms). Check the output voltage and the loss above U1. Open **PCB 热场与电源** (PCB thermals and power) to locate the hotspot.
3. Choose **AI 助手** → **预演** (local preview). Inspect the proposed circuit and copper weight. Click **应用变更并重算** (apply and rerun) on the buck converter card.
4. Return to **原理图与波形** to inspect the new startup transient. Press **F5** to rerun or **Ctrl+K** to find components and commands.

Prefer the terminal? After installing the Python dependencies, run the [DC power example](samples/ldo_power.py) from the repository root. It uses the same preset without starting a server.

```sh
python -m samples.ldo_power
```

| Input power | Diode loss | Regulator loss | Load power |
| ---: | ---: | ---: | ---: |
| 3.486 W | 0.086 W | 2.459 W | 0.940 W |

These are rounded SPICE operating-point estimates. The thermal model adds assumptions about cooling, copper and component placement. Preview and full simulation use different temperature feedback paths. Some input voltage or copper changes can produce implausible temperatures in the full run. Check convergence and validate critical limits on hardware.

## Explore the workbench

| Buck converter startup | USB differential pair |
| --- | --- |
| [![Schematic with startup voltage and inductor current traces](docs/images/buck.png)](docs/images/buck.png) | [![Time-domain reflectometry and the simulated USB eye diagram](docs/images/usb-eye.png)](docs/images/usb-eye.png) |
| **JLC-BUCK-5V3A** — inspect the switching node, output voltage and inductor current. | **JLC-USB-HS-DIFF** — inspect a 480 Mb/s channel with TDR and a PRBS-7 eye diagram. |

The [example projects](engine/presets.py) also include a PT100 analog front end for AC response and Monte Carlo analysis. The 555 timer example returns a transient trace, but its DC operating point can fail to converge. Treat that trace as exploratory.

Use the [built-in solver](engine/spice_solver.py) for parameter sweeps or [ngspice](engine/ngspice_bridge.py) to cross-check supported circuits. The [PCB solver](engine/pcb_physics.py) estimates temperature and DC voltage drop.

## Import a project

Try the [RC low-pass example](samples/JLC-RC-LowPass-Demo.epro2) with **导入 .epro2 工程** or inspect it from the terminal.

```sh
python engine/cli.py ingest samples/JLC-RC-LowPass-Demo.epro2
```

- **EasyEDA Pro** — open an `.epro2` or project ZIP archive. For an `.eprj3` project, keep its companion files together and import the local project path.
- **Individual files** — use `.esch2`, `.epcb2` or a SPICE `.cir` netlist. A standalone schematic or netlist gets a generated layout. A standalone PCB gets a generic test circuit. Check both before interpreting results.
- **Export** — start with an imported archive for engineering changes. Review the exported copy and its `EASYSIM_ECO_MANIFEST.json` in addition to checking the design in EasyEDA Pro. Presets can use a sample archive as the export base.

## AI assistant

The local **预演** action works without a model. For chat, configure **AI 网关** or set `JLC_API_KEY` and `JLC_API_URL` in the server environment before launch. The URL should point to an OpenAI-compatible chat completions endpoint. The default is the JLC gateway.

Try this prompt on the LDO example.

> Keep the 12 V supply and the 11.5 ohm load. Compare the current regulator with a buck converter. Show the predicted output voltage, power loss and startup waveform before I apply any changes.

Chat sends messages and project context, including the SPICE netlist and simulation summary, to the configured provider. Check the endpoint before using private designs. Review suggested changes and the simulation results before applying them.

## Development

| Command | Purpose |
| --- | --- |
| `npm run doctor` | Inspect Python, numerical libraries, ngspice discovery and gateway configuration. |
| `python engine/cli.py simulate --project jlc-ldo-3v3-mcu` | Print the full simulation summary as JSON. |
| `npm run build` | Build the web interface. |
| `npm test` | Run the Python test suite, including native ngspice integration. |
| `npm run bench` | Run the [solver benchmarks](engine/benchmark.py). |

Native ngspice is optional for the demo. For the full test suite, install `ngspice` on your PATH or use `npm run setup:ngspice` on 64-bit Windows. Tests that need the external QuadVision board skip when that fixture is absent.

[Report an issue](https://github.com/zsx3896926/EasySim/issues/new) with your OS, Python and Node versions, the preset or a minimal shareable netlist, and the expected and observed results. Remove credentials and private project data first.
