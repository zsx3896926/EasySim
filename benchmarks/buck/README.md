# Buck bench comparison

Status: awaiting real hardware. No assembled board or instrument capture has been supplied. `samples/EasySim-Synthetic-Buck.epro2` is generated from the built-in demo for import and simulation testing only. It is not an as-built board or a fabrication package. Its default DC and step tests use different load conditions; do not use one as the reference for the other.

## 1. Model the assembled board

1. Put the authorized, as-built `.epro2` archive in a private directory (for example `benchmarks/buck/local/`). Record the PCB assembly revision and serial/unit label. Do not copy unrelated private project files into this repository.
2. Inspect the imported schematic and PCB, confirm the regulator designator, input/output/ground nets, measured BOM values and available test points. Use a reviewed `.cir` deck for the same design if the auto-generated deck uses generic sources, incompatible device models or a guessed load. The CLI expects a named DC load element (default `RLOAD`) so it can report the modeled load current rather than guessing it from a label.
3. Generate an unmeasured report. It records the archive, netlist and geometry hashes, U1 location (or the chosen regulator), separate model conditions, solver methods and three expected quantities. Use the reported conditions to configure the bench, not the printed simulated results as instrument readings.

```powershell
$env:EASYSIM_OFFLINE = '1'
python -m engine.buck_bench --board .\benchmarks\buck\local\board.epro2 --netlist .\benchmarks\buck\local\board.cir --regulator U1 --load-element RLOAD --out .\benchmarks\buck\local\before.json --capture-template .\benchmarks\buck\local\measurement.json
```

Omit `--netlist` if the archive already provides the verified deck. If needed, set `--ambient-c`, `--convection-h` and `--copper-oz` to match the workbench thermal settings. To reproduce just the import and modeling procedure, use `--board samples/EasySim-Synthetic-Buck.epro2` with no `--measurements` and no netlist override.

## 2. Capture the three independent readings

- **DC output (`voutV`)**: Measure VOUT to local GND using a DMM at the documented test point, after settling under the reported input voltage and steady load. Measure the actual board input voltage and load current.
- **Load-step droop (`droopMv`)**: Use an electronic load and oscilloscope, record the actual low/high currents, rising-edge duration and hold time, and export VOUT as `time_us,vout_v` CSV with t=0 at the start of the measured rising edge. Keep the original VOUT and current captures. The normalized input has increasing time, at most 2 us between samples, and covers -60 through +345 us. Droop is the mean VOUT from -60..-2 us minus the minimum from 0..345 us (floored at zero), in mV. Specify the same probe point and note the scope bandwidth and fixture parasitics. The solver uses an averaged loop; do not compare this quantity to a switching spike or power-up response.
- **Local board rise (`pcbRiseC`)**: Use a calibrated temperature probe or documented IR method on exposed PCB near the simulated regulator footprint location. Report local PCB temperature minus measured ambient after thermal equilibrium, with the same load, orientation and airflow as the model. Document the precise measurement point and mounting/airflow. **Do not substitute case temperature or junction temperature.**

Store the raw instrument exports privately alongside the manifest created with `--capture-template` (or fill a fresh copy of `measurement.template.json`). The generator copies only the identity, never simulated values or conditions into measurement fields, and refuses to overwrite a capture manifest. The template's null readings are deliberate. For a partial session, omit the unmeasured quantity object altogether; its result will remain `awaitingMeasurement`. Record instrument/serial/settings and physical probe location; artifact paths are relative to the manifest and must remain in that directory tree. Hashes identify the files; they do not prove measurement authenticity. Default illustrative comparison tolerances are 0.10 V, 25 mV and 8 degrees C (absolute errors), not hardware product requirements. The report also rejects quantitative comparisons under mismatched electrical/temperature conditions.

## 3. Run and share the comparison

Repeat the modeling command with `--measurements .\benchmarks\buck\local\measurement.json --out .\benchmarks\buck\local\report.json`. It writes the report even if readings are missing, incomparable or outside tolerance (exit 1); invalid provenance or malformed data is an error (exit 2). Review the raw records and any model assumptions before drawing conclusions. Passing all three comparisons does not imply DFM, EMC, production or hardware approval.

In EasySim, import the same `.epro2`, use the same deck in the netlist editor if overridden, and run full simulation. In Overview, open evidence and attach the generated `report.json`. The workbench compares the archive, geometry, effective netlist, thermal inputs and vendor model fingerprints to the current result. The JSON is read only in the browser; it is not sent to the AI service. The attached comparison appears separately in HTML and Markdown exports and never changes the automatic verdict. Exporting an ECO creates a separate candidate; review/approve changes before applying them to the original design.

## 4. Validate a separate operating point after any calibration

Before tuning anything, choose a second safe input/load combination and its acceptance tolerances from the product requirements. Set up separate private `calibration/` and `validation/` folders; keep both original captures and the uncalibrated model. Use the same physical board and an independently captured dataset in the validation folder. Generate a fresh before-report for each case using the corresponding reviewed deck and the same fixture configuration; confirm each row actually reports the intended conditions before measuring. If the averaged load-step model proposes the same step for both cases or cannot represent the held-out conditions, leave that row unvalidated—do not relabel a recording. Do not tune on the validation captures. Compare and retain both reports with the model revision, raw instrument captures, and any rejected or incomparable rows. This is model validation within the tested conditions, not hardware approval.
