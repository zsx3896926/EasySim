"""Offline Buck bench comparison. No measurement is invented by this runner."""
from __future__ import annotations

import argparse
import csv
from datetime import datetime
import hashlib
import json
import math
from pathlib import Path
from statistics import mean
from typing import Any

from engine.cli import dispatch_rpc
from engine.jlceda_parser import ingest_jlceda_path
from engine.presets import get_builtin_projects


def finite(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def scope_droop(path: Path) -> float:
    """Input times are relative to the rising edge; windows mirror the simulator."""
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if not {"time_us", "vout_v"}.issubset(reader.fieldnames or []):
            raise ValueError("Scope CSV requires time_us,vout_v columns")
        points = [(float(row["time_us"]), float(row["vout_v"])) for row in reader]
    if len(points) < 2 or any(not (finite(t) and finite(v)) for t, v in points):
        raise ValueError("Scope CSV is missing finite samples")
    if any(b[0] <= a[0] for a, b in zip(points, points[1:])):
        raise ValueError("Scope CSV time must strictly increase")
    window = [(t, v) for t, v in points if -61 <= t <= 346]
    if (not window or window[0][0] > -59 or window[-1][0] < 344
            or any(b[0] - a[0] > 2.01 for a, b in zip(window, window[1:]))):
        raise ValueError("Scope CSV must cover -60..345 us at intervals no greater than 2 us")
    pre = [v for t, v in points if -60 <= t <= -2]
    step = [v for t, v in points if 0 <= t <= 345]
    if not pre or not step:
        raise ValueError("Scope CSV does not cover both comparison windows")
    return round(1000 * max(0.0, mean(pre) - min(step)), 3)


def comparison(simulated, measured, tolerance, mismatches, evidence=None):
    if measured is None:
        return {"measured": None, "status": "awaitingMeasurement", "error": None, "mismatches": []}
    result = {"measured": measured, "error": None, "mismatches": mismatches, "evidence": evidence}
    if mismatches or not finite(simulated):
        return {**result, "status": "notComparable"}
    error = abs(simulated - measured)
    return {**result, "error": round(error, 6), "status": "withinTolerance" if error <= tolerance else "outsideTolerance"}


def build_report(project, *, netlist, regulator, load_element, ambient, board_sha=None, measurement_path=None,
                 convection_h=12.5, copper_oz=1.0):
    if not finite(ambient):
        raise ValueError("Ambient temperature must be finite")
    if not all(finite(value) and value > 0 for value in (convection_h, copper_oz)):
        raise ValueError("Convection and copper weight must be positive finite numbers")
    result = dispatch_rpc({"action": "full_run", "project": project, "netlist": netlist, "ambientC": ambient,
                           "convectionH": convection_h, "copperOz": copper_oz})
    edges = result["powerTree"].get("edges", [])
    edge = next((e for e in edges if e["des"].upper() == regulator.upper()), None)
    if not edge or edge["topology"] != "BUCK":
        raise ValueError(f"{regulator} was not identified as a Buck regulator; verify connectivity and model")
    sub = dispatch_rpc({"action": "extract_regulator_subcircuit", "project": project, "netlist": netlist,
                        "regulatorDes": regulator, "includeLoadStep": True})
    op = result["spice"]["op"]
    nodes = {k.upper(): v for k, v in op.get("nodes", {}).items()} if op.get("converged") else {}
    currents = {k.upper(): v for k, v in op.get("componentCurrentA", {}).items()} if op.get("converged") else {}
    vin, vout = nodes.get(edge["fromRail"].upper()), nodes.get(edge["toRail"].upper())
    load = currents.get(load_element.upper())
    load = abs(load) if finite(load) else None
    hot = next((h for h in result["pcbPhysics"]["thermal"].get("hotspots", [])
                if h["des"].upper() == regulator.upper()), {})
    board_temp = hot.get("tBoardC") if op.get("converged") else None
    step = sub.get("loadStep") or {}
    conditions = {
        "voutV": {"vinV": vin, "loadA": load, "ambientC": result["spice"].get("tempC")},
        "droopMv": {"vinV": step.get("vinV"), "lowA": step.get("iLowA"), "highA": step.get("iHighA"),
                    "riseUs": step.get("riseUs"), "holdUs": step.get("holdUs"), "ambientC": 25.0},
        "pcbRiseC": {"vinV": vin, "loadA": load, "ambientC": ambient},
    }
    values = {"voutV": vout, "droopMv": step.get("droopMv"),
              "pcbRiseC": round(board_temp - ambient, 2) if finite(board_temp) else None}
    bases = {"voutV": "Converged full-board SPICE DC operating point at the named rail",
             "droopMv": "Averaged regulator loop with extracted passives; not a switching-transient signoff",
             "pcbRiseC": "PCB grid at the regulator footprint; compare to local PCB rise, never to package or junction temperature"}
    backends = {"voutV": result["spice"].get("solverBackend"), "droopMv": step.get("solverBackend"),
                "pcbRiseC": hot.get("powerSource")}
    units = {"voutV": "V", "droopMv": "mV", "pcbRiseC": "degC"}
    tolerances = {"voutV": 0.10, "droopMv": 25.0, "pcbRiseC": 8.0}
    condition_tolerances = {"vinV": 0.1, "loadA": 0.05, "ambientC": 2.0, "lowA": 0.03,
                            "highA": 0.05, "riseUs": 0.5, "holdUs": 10.0}
    spec = {}
    if measurement_path:
        spec = json.loads(measurement_path.read_text(encoding="utf-8-sig"))
        if spec.get("schemaVersion") != 1 or not isinstance(spec.get("measurements"), dict):
            raise ValueError("Unsupported Buck measurement record")
        if (not board_sha or spec.get("boardSha256") != board_sha
                or spec.get("netlistSha256") != digest(netlist.encode("utf-8"))
                or str(spec.get("regulator", "")).upper() != regulator.upper()):
            raise ValueError("Measurement board SHA-256, netlist SHA-256 and regulator must match this run")
        if any(not isinstance(spec.get(k), str) or not spec[k].strip() for k in ("boardUnit", "recordedAt")):
            raise ValueError("Provide boardUnit and recordedAt for measurement traceability")
        try:
            captured = datetime.fromisoformat(spec["recordedAt"])
        except ValueError as exc:
            raise ValueError("recordedAt must be an ISO 8601 timestamp with timezone") from exc
        if captured.tzinfo is None:
            raise ValueError("recordedAt must be an ISO 8601 timestamp with timezone")
        if set(spec["measurements"]) - values.keys():
            raise ValueError("Unknown Buck measurement quantity")
    rows = []
    for key, simulated in values.items():
        sample = spec.get("measurements", {}).get(key)
        measured = None
        mismatches = []
        evidence = None
        if sample is not None:
            if not isinstance(sample, dict) or not isinstance(sample.get("conditions"), dict):
                raise ValueError(f"{key}: provide a measurement object with conditions")
            if any(not isinstance(sample.get(k), str) or not sample[k].strip() for k in ("instrument", "location", "artifact")):
                raise ValueError(f"{key}: provide instrument, location and artifact")
            artifact = (measurement_path.parent / sample["artifact"]).resolve()
            if not artifact.is_file() or not artifact.is_relative_to(measurement_path.parent.resolve()):
                raise ValueError(f"{key}: artifact must be a file under the measurement directory")
            actual = sample["conditions"]
            for name, expected in conditions[key].items():
                observed = actual.get(name)
                if not (finite(expected) and finite(observed)) or abs(observed - expected) > condition_tolerances[name]:
                    mismatches.append(name)
            measured = scope_droop(artifact) if key == "droopMv" else sample.get("value")
            if not finite(measured) or (key == "voutV" and measured < 0):
                raise ValueError(f"{key}: measurement value must be a finite number")
            evidence = {"instrument": sample["instrument"], "location": sample["location"],
                        "artifact": sample["artifact"], "artifactSha256": digest(artifact.read_bytes()), "conditions": actual}
        rows.append({"quantity": key, "unit": units[key], "simulated": simulated,
                     "tolerance": tolerances[key], "conditions": conditions[key], "basis": bases[key],
                     "backend": backends[key], **comparison(simulated, measured, tolerances[key], mismatches, evidence)})
    return {
        "schemaVersion": 1, "kind": "easysim-buck-bench", "boardName": project["name"], "boardSha256": board_sha,
        "netlistSha256": digest(netlist.encode("utf-8")), "regulator": edge["des"], "rail": edge["toRail"],
        "boardUnit": spec.get("boardUnit"), "recordedAt": spec.get("recordedAt"), "loadElement": load_element,
        "modelInputs": result.get("evidenceInputs"),
        "location": {"sheetIndex": edge.get("sheetIndex"), "pcbXmm": hot.get("xMm"), "pcbYmm": hot.get("yMm")},
        "rows": rows, "hardwareSignoff": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--board", type=Path, help="Archive matching the assembled .epro2 board revision")
    source.add_argument("--demo", action="store_true", help="Run the built-in simulation only")
    parser.add_argument("--netlist", type=Path, help="Optional reviewed SPICE deck for the same schematic and load")
    parser.add_argument("--measurements", type=Path, help="Measurement manifest with raw artifact references")
    parser.add_argument("--out", type=Path, help="Write the report to a UTF-8 JSON file")
    parser.add_argument("--capture-template", type=Path, help="Create a blank measurement manifest with this board and netlist identity (no overwrite)")
    parser.add_argument("--regulator", default="U1")
    parser.add_argument("--load-element", default="RLOAD")
    parser.add_argument("--ambient-c", type=float, default=25.0)
    parser.add_argument("--convection-h", type=float, default=12.5, help="Convection in W/(m^2 K)")
    parser.add_argument("--copper-oz", type=float, default=1.0, help="Copper weight in oz")
    args = parser.parse_args()
    if args.demo and args.measurements:
        parser.error("The built-in simulation preset cannot be used as a physical board reference")
    if args.capture_template and (not args.board or args.measurements):
        parser.error("--capture-template requires --board without --measurements")
    if args.capture_template and args.out and args.capture_template.resolve() == args.out.resolve():
        parser.error("The report and capture template must be different files")
    if args.board and args.board.suffix.lower() != ".epro2":
        parser.error("--board must be an .epro2 archive")
    try:
        project = ingest_jlceda_path(args.board) if args.board else next(p for p in get_builtin_projects() if p["id"] == "jlc-buck-5v3a")
        if args.measurements and "Simulation-only test fixture" in project.get("subtitle", ""):
            raise ValueError("The synthetic import fixture cannot be used as a physical board reference")
        netlist = args.netlist.read_text(encoding="utf-8-sig") if args.netlist else project["spiceNetlist"]
        report = build_report(project, netlist=netlist, regulator=args.regulator, load_element=args.load_element,
                              ambient=args.ambient_c, board_sha=digest(args.board.read_bytes()) if args.board else None,
                              measurement_path=args.measurements, convection_h=args.convection_h, copper_oz=args.copper_oz)
        if args.capture_template:
            template_file = Path(__file__).resolve().parents[1] / "benchmarks" / "buck" / "measurement.template.json"
            template = json.loads(template_file.read_text(encoding="utf-8"))
            template.update({key: report[key] for key in ("boardSha256", "netlistSha256", "regulator")})
            with args.capture_template.open("x", encoding="utf-8") as stream:
                json.dump(template, stream, ensure_ascii=True, indent=2)
                stream.write("\n")
    except (OSError, ValueError) as exc:
        parser.exit(2, f"{exc}\n")
    text = json.dumps(report, ensure_ascii=True, allow_nan=False, indent=2)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
    else:
        print(text)
    if args.measurements and any(row['status'] != 'withinTolerance' for row in report['rows']):
        parser.exit(1, 'The bench comparison is incomplete, unmatched, or outside tolerance.\n')


if __name__ == "__main__":
    main()
