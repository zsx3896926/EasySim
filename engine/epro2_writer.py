#!/usr/bin/env python3
"""
EasySim Lossless .epro2 ECO Write-Back Exporter.
Preserves all untouched entries & binary BLOBs in the source .epro2 ZIP (both v3 .esch2/.epcb2 and v4 .epru),
patches component Value / Supplier Part / MPN attributes matching edited SPICE parameters or regulator swaps,
and writes EASYSIM_ECO_MANIFEST.json summarizing verified simulation & JLC stackup/copper constraints.
"""
from __future__ import annotations

import base64
import io
import json
import re
import zipfile
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent


def _parse_netlist_overrides(netlist_text: str) -> dict[str, dict[str, Any]]:
    """Extracts editable component values, pin nets, and LDO->Buck swaps keyed by uppercase designator."""
    overrides: dict[str, dict[str, Any]] = {}
    for raw in str(netlist_text or "").splitlines():
        ln = raw.strip()
        if not ln or ln.startswith(("*", ".")):
            continue
        toks = ln.split()
        if len(toks) < 4:
            continue
        name = toks[0].upper()
        lead = name[0]
        if lead in ("R", "C", "L") and not name.startswith(("R_ESR_", "R_SER_", "R_D_", "R_IN_", "R_POLE_", "C_POLE_", "R_BLEED_", "R_SUB_")):
            overrides[name] = {"value": toks[3], "nodes": [toks[1], toks[2]]}
        elif lead == "X":
            des = name[2:] if name.startswith("X_") else name[1:]
            up_ln = ln.upper()
            non_kv = [t for t in toks[1:] if "=" not in t]
            pins = non_kv[:-1] if len(non_kv) >= 2 else []
            if "BUCK_CTRL" in up_ln:
                if "FREQ=1.4MEG" in up_ln:
                    overrides[des] = {"value": "MP2359DJ-LF-Z", "mpn": "MP2359DJ-LF-Z", "lcsc": "C354534", "nodes": pins}
                elif "RON_HS=0.14" in up_ln:
                    overrides[des] = {"value": "RY9121", "mpn": "RY9121", "lcsc": "C5122557", "nodes": pins}
                else:
                    overrides[des] = {"value": "TPS54302DDCR", "mpn": "TPS54302DDCR", "lcsc": "C209803", "nodes": pins}
    return overrides


def compute_eco_diff(
    project: dict[str, Any],
    netlist_text: str,
    pcb_env: dict[str, Any] | None = None,
    si_cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Computes topological diff (modified, added, removed parts + PCB rules) between project BOM and verified netlist."""
    pcb_env = pcb_env or {}
    si_cfg = si_cfg or {}
    overrides = _parse_netlist_overrides(netlist_text)
    bom = project.get("bom") or []
    bom_map = {str(b.get("des", "")).strip().upper(): b for b in bom if b.get("des")}

    modified_parts: list[dict[str, str]] = []
    added_parts: list[dict[str, str]] = []
    removed_parts: list[dict[str, str]] = []

    for des, ov in overrides.items():
        if des.startswith(("R_U", "RLOAD")):
            continue
        if des in bom_map:
            b = bom_map[des]
            old_v = str(b.get("val", "")).strip()
            new_v = str(ov.get("value", "")).strip()
            if old_v and new_v and old_v.lower() != new_v.lower():
                modified_parts.append({"des": des, "attr": "Value", "before": old_v, "after": new_v})
            elif "lcsc" in ov and str(b.get("lcsc", "")).upper() != str(ov["lcsc"]).upper():
                modified_parts.append({"des": des, "attr": "Supplier Part", "before": str(b.get("lcsc", "")), "after": ov["lcsc"]})
        else:
            added_parts.append({
                "des": des,
                "value": str(ov.get("value", "")),
                "mpn": str(ov.get("mpn") or ov.get("value", "")),
                "lcsc": str(ov.get("lcsc", "")),
                "nodes": list(ov.get("nodes") or []),
            })

    for des, b in bom_map.items():
        if des[0] in ("R", "C", "L", "D") and overrides and des not in overrides:
            removed_parts.append({"des": des, "value": str(b.get("val", "")), "mpn": str(b.get("mpn", ""))})

    pcb_rule_changes: list[str] = []
    cu_oz = float(pcb_env.get("copperOz", 1.0))
    if abs(cu_oz - 1.0) > 0.15:
        pcb_rule_changes.append(f"PCB 铜厚调整为 {cu_oz:g} oz")
    base_si = project.get("siConfig") or {}
    if si_cfg.get("stackupId") and base_si.get("stackupId") and si_cfg["stackupId"] != base_si["stackupId"]:
        pcb_rule_changes.append(f"叠层切换: {base_si['stackupId']} -> {si_cfg['stackupId']}")
    if si_cfg.get("traceWidthMm") and base_si.get("traceWidthMm") and abs(float(si_cfg["traceWidthMm"]) - float(base_si["traceWidthMm"])) >= 0.015:
        pcb_rule_changes.append(f"线宽调整: {base_si['traceWidthMm']}mm -> {si_cfg['traceWidthMm']}mm")

    return {
        "modifiedParts": modified_parts,
        "addedParts": added_parts,
        "removedParts": removed_parts,
        "pcbRuleChanges": pcb_rule_changes,
        "totalChanges": len(modified_parts) + len(added_parts) + len(removed_parts) + len(pcb_rule_changes),
    }


def _build_added_ndjson_records(added_parts: list[dict[str, Any]], use_pipe: bool = True) -> tuple[bytes, int, int]:
    """Generates JLCEDA Pro COMPONENT + ATTR + WIRE + NETFLAG records for newly added ECO components."""
    chunks: list[str] = []
    t_counter = 9000
    wires_cnt = 0
    netflags_cnt = 0
    for idx, part in enumerate(added_parts):
        des = part["des"]
        cid = f"easysim_eco_c_{idx + 1}"
        x = 920 + idx * 160
        y = -200 - (idx % 3) * 90
        attrs = [("Designator", des), ("Value", part["value"])]
        if part.get("mpn"):
            attrs.append(("Manufacturer Part", part["mpn"]))
        if part.get("lcsc"):
            attrs.append(("Supplier Part", part["lcsc"]))

        recs: list[tuple[dict[str, Any], dict[str, Any]]] = [
            ({"type": "COMPONENT", "ticket": t_counter, "id": cid}, {"x": x, "y": y, "rotation": 0, "ecoAdded": True})
        ]
        t_counter += 1
        for k_i, (ak, av) in enumerate(attrs):
            recs.append(({"type": "ATTR", "ticket": t_counter, "id": f"easysim_eco_a_{idx + 1}_{k_i + 1}"}, {"parentId": cid, "key": ak, "value": av}))
            t_counter += 1

        # Emit schematic WIRE stubs and NETFLAG labels for up to 2 primary pins
        for p_i, raw_net in enumerate((part.get("nodes") or [])[:2]):
            net_lbl = "GND" if str(raw_net).strip() in ("0", "GND") else str(raw_net).strip()
            if not net_lbl:
                continue
            pin_x = x - 20 if p_i == 0 else x + 20
            stub_x = pin_x - 30 if p_i == 0 else pin_x + 30
            wid = f"easysim_eco_w_{idx + 1}_{p_i + 1}"
            nf_id = f"easysim_eco_nf_{idx + 1}_{p_i + 1}"
            recs.append(({"type": "WIRE", "ticket": t_counter, "id": wid}, {"line": [pin_x, y, stub_x, y], "net": net_lbl}))
            t_counter += 1
            wires_cnt += 1
            recs.append(({"type": "NETFLAG", "ticket": t_counter, "id": nf_id}, {"x": stub_x, "y": y, "net": net_lbl, "mark": "N"}))
            t_counter += 1
            netflags_cnt += 1

        for h, b in recs:
            if use_pipe:
                chunks.append(
                    f"{json.dumps(h, ensure_ascii=False, separators=(',', ':'))}||{json.dumps(b, ensure_ascii=False, separators=(',', ':'))}|"
                )
            else:
                chunks.append(json.dumps([h, b], ensure_ascii=False, separators=(",", ":")))
    return (("\n".join(chunks) + "\n").encode("utf-8") if chunks else b""), wires_cnt, netflags_cnt


def _patch_ndjson_stream(
    raw_bytes: bytes,
    overrides: dict[str, dict[str, Any]],
    patched_items: list[dict[str, str]],
    added_parts: list[dict[str, Any]] | None = None,
    inject_added: bool = False,
) -> tuple[bytes, int, int, int]:
    """Patches component attributes inside JLCEDA NDJSON (both header||body| and [header,body] formats) preserving BLOB lines byte-for-byte."""
    lines = raw_bytes.splitlines(keepends=True)
    # Pass 1: find component ID -> Designator mapping
    parent_to_des: dict[str, str] = {}
    records_parsed: list[tuple[int, str, bool, dict[str, Any] | None, dict[str, Any] | None]] = []

    for i, raw_line in enumerate(lines):
        stripped = raw_line.strip()
        if not stripped or b'"type":"BLOB"' in stripped or b'"type": "BLOB"' in stripped:
            records_parsed.append((i, "raw", False, None, None))
            continue

        fmt = "raw"
        has_pipe_tail = False
        h = b = None
        if b"||" in stripped and not stripped.endswith(b"|||"):
            try:
                h_raw, b_raw = stripped.split(b"||", 1)
                has_pipe_tail = b_raw.endswith(b"|")
                b_clean = b_raw.rstrip(b"|").strip()
                if b_clean:
                    h_obj = json.loads(h_raw.decode("utf-8", errors="replace"))
                    b_obj = json.loads(b_clean.decode("utf-8", errors="replace"))
                    if isinstance(h_obj, dict) and isinstance(b_obj, dict):
                        h, b = h_obj, b_obj
                        fmt = "pipe"
            except Exception:
                h = b = None
        elif stripped.startswith(b"["):
            try:
                arr = json.loads(stripped.decode("utf-8", errors="replace"))
                if isinstance(arr, list) and len(arr) >= 2 and isinstance(arr[0], dict) and isinstance(arr[1], dict):
                    h, b = arr[0], arr[1]
                    fmt = "array"
            except Exception:
                h = b = None

        records_parsed.append((i, fmt, has_pipe_tail, h, b))
        if h is not None and b is not None:
            if h.get("type") == "ATTR" and b.get("key") == "Designator" and b.get("parentId"):
                parent_to_des[str(b["parentId"])] = str(b.get("value", "")).strip().upper()
            elif h.get("type") == "COMPONENT" and isinstance(b.get("attrs"), dict) and b["attrs"].get("Designator"):
                parent_to_des[str(h.get("id", ""))] = str(b["attrs"]["Designator"]).strip().upper()

    # Pass 2: patch matching ATTR / COMPONENT lines
    out_chunks: list[bytes] = []
    for i, fmt, has_pipe_tail, h, b in records_parsed:
        raw_line = lines[i]
        if h is None or b is None:
            out_chunks.append(raw_line)
            continue
        tp = h.get("type")
        modified = False
        if tp == "ATTR" and b.get("parentId"):
            des = parent_to_des.get(str(b["parentId"]), "")
            if des in overrides:
                ov = overrides[des]
                key = str(b.get("key", ""))
                old_v = str(b.get("value", ""))
                if key == "Value" and "value" in ov and old_v != ov["value"]:
                    b["value"] = ov["value"]
                    modified = True
                    patched_items.append({"des": des, "attr": "Value", "before": old_v, "after": ov["value"]})
                elif key == "Manufacturer Part" and "mpn" in ov and old_v != ov["mpn"]:
                    b["value"] = ov["mpn"]
                    modified = True
                    patched_items.append({"des": des, "attr": "Manufacturer Part", "before": old_v, "after": ov["mpn"]})
                elif key == "Supplier Part" and "lcsc" in ov and old_v != ov["lcsc"]:
                    b["value"] = ov["lcsc"]
                    modified = True
                    patched_items.append({"des": des, "attr": "Supplier Part", "before": old_v, "after": ov["lcsc"]})
        elif tp == "COMPONENT" and isinstance(b.get("attrs"), dict):
            des = str(b["attrs"].get("Designator", "")).strip().upper()
            if des in overrides:
                ov = overrides[des]
                for a_k, ov_k in (("Value", "value"), ("Manufacturer Part", "mpn"), ("Supplier Part", "lcsc")):
                    if ov_k in ov and a_k in b["attrs"] and b["attrs"][a_k] != ov[ov_k]:
                        old_v = str(b["attrs"][a_k])
                        b["attrs"][a_k] = ov[ov_k]
                        modified = True
                        patched_items.append({"des": des, "attr": a_k, "before": old_v, "after": ov[ov_k]})
        if modified:
            ending = b"\r\n" if raw_line.endswith(b"\r\n") else (b"\n" if raw_line.endswith(b"\n") else b"")
            if fmt == "pipe":
                h_s = json.dumps(h, ensure_ascii=False, separators=(",", ":"))
                b_s = json.dumps(b, ensure_ascii=False, separators=(",", ":"))
                line_s = f"{h_s}||{b_s}{'|' if has_pipe_tail else ''}".encode("utf-8") + ending
                out_chunks.append(line_s)
            else:
                out_chunks.append(json.dumps([h, b], ensure_ascii=False, separators=(",", ":")).encode("utf-8") + ending)
        else:
            out_chunks.append(raw_line)

    injected_cnt = 0
    wires_cnt = 0
    netflags_cnt = 0
    if inject_added and added_parts:
        existing_des = set(parent_to_des.values())
        to_inject = [p for p in added_parts if p["des"] not in existing_des]
        if to_inject:
            use_pipe = any(fmt == "pipe" for _, fmt, _, _, _ in records_parsed)
            added_bytes, wires_cnt, netflags_cnt = _build_added_ndjson_records(to_inject, use_pipe=use_pipe)
            if out_chunks and not out_chunks[-1].endswith((b"\n", b"\r")):
                out_chunks.append(b"\n")
            out_chunks.append(added_bytes)
            injected_cnt = len(to_inject)
            for p in to_inject:
                patched_items.append({"des": p["des"], "attr": "ECO_ADD_COMPONENT", "before": "(none)", "after": p["value"]})

    return b"".join(out_chunks), injected_cnt, wires_cnt, netflags_cnt


def export_patched_epro2(
    project: dict[str, Any],
    netlist_text: str,
    pcb_env: dict[str, Any] | None = None,
    si_cfg: dict[str, Any] | None = None,
    output_path: Path | None = None,
) -> dict[str, Any]:
    pcb_env = pcb_env or {}
    si_cfg = si_cfg or {}
    overrides = _parse_netlist_overrides(netlist_text)

    src_candidate = Path(str(project.get("sourcePath") or ""))
    if not (src_candidate.is_file() and src_candidate.suffix.lower() in (".epro2", ".zip")):
        # Try matching bundled sample by name or default sample
        samples_dir = REPO_ROOT / "samples"
        src_candidate = samples_dir / "JLC-BUCK-5V3A-Sample.epro2"
        if not src_candidate.exists():
            # Create minimal valid .epro2 sample on demand
            from engine.presets import ensure_sample_epro2_bundle

            src_candidate = ensure_sample_epro2_bundle(samples_dir)

    eco_diff = compute_eco_diff(project, netlist_text, pcb_env, si_cfg)
    patched_items: list[dict[str, str]] = []
    injected_total = 0
    injected_wires = 0
    injected_netflags = 0
    did_inject_sch = False
    out_buf = io.BytesIO()
    with zipfile.ZipFile(src_candidate, "r") as zin, zipfile.ZipFile(out_buf, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            if info.filename == "EASYSIM_ECO_MANIFEST.json":
                continue
            raw_data = zin.read(info.filename)
            low_name = info.filename.lower()
            is_sch_file = low_name.endswith((".esch2", ".esch", ".epru"))
            if (overrides or eco_diff["addedParts"]) and low_name.endswith((".esch2", ".esch", ".epcb2", ".epcb", ".epru")):
                should_inject = is_sch_file and not did_inject_sch and bool(eco_diff["addedParts"])
                raw_data, inj_c, inj_w, inj_nf = _patch_ndjson_stream(
                    raw_data,
                    overrides,
                    patched_items,
                    added_parts=eco_diff["addedParts"],
                    inject_added=should_inject,
                )
                if inj_c > 0:
                    did_inject_sch = True
                    injected_total += inj_c
                    injected_wires += inj_w
                    injected_netflags += inj_nf
            zout.writestr(info, raw_data)

        manifest = {
            "generator": "EasySim Multi-Physics ECO Write-Back",
            "projectId": project.get("id"),
            "projectName": project.get("name"),
            "sourceArchive": src_candidate.name,
            "pcbEnv": {
                "ambientC": pcb_env.get("ambientC", 25),
                "convectionH": pcb_env.get("convectionH", 12.5),
                "copperOz": pcb_env.get("copperOz", 1.0),
            },
            "jlcStackup": si_cfg,
            "parameterOverrides": overrides,
            "ecoDiff": eco_diff,
            "injectedComponentsCount": injected_total,
            "injectedWiresCount": injected_wires,
            "injectedNetflagsCount": injected_netflags,
            "patchedRecordsCount": len(patched_items),
            "patchedRecords": patched_items[:80],
            "verifiedSpiceNetlist": netlist_text,
        }
        zout.writestr("EASYSIM_ECO_MANIFEST.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))

    zip_bytes = out_buf.getvalue()
    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(zip_bytes)

    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "_", str(project.get("id") or "easysim"))
    return {
        "ok": True,
        "filename": f"{safe_id}_easysim_eco.epro2",
        "outputPath": str(output_path) if output_path else "",
        "patchedCount": len(patched_items),
        "injectedCount": injected_total,
        "injectedWiresCount": injected_wires,
        "injectedNetflagsCount": injected_netflags,
        "ecoDiff": eco_diff,
        "patchedItems": patched_items[:30],
        "sizeBytes": len(zip_bytes),
        "base64Zip": base64.b64encode(zip_bytes).decode("ascii") if output_path is None else "",
    }
