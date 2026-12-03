"""Regenerate the redistributable, simulation-only Buck import fixture."""
from __future__ import annotations

import json
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

from engine.presets import get_builtin_projects

ROOT = Path(__file__).resolve().parents[1]


def records():
    lines = []

    def add(kind, body, id=None):
        ticket = len(lines) + 1
        header = {"type": kind, "ticket": ticket, "id": id or f"r{ticket}"}
        lines.append(json.dumps(header) + "||" + json.dumps(body) + "|")

    return lines, add


def main():
    source = next(p for p in get_builtin_projects() if p["id"] == "jlc-buck-5v3a")
    sheet = source["sheets"][0]
    sch, add = records()
    for part in sheet["parts"]:
        des = part["des"]
        add("DOCHEAD", {"docType": "SYMBOL", "uuid": des})
        add("META", {"title": part["val"], "docType": 2})
        for pin in part["pins"]:
            add("PIN", {"num": pin["num"], "name": pin["name"], "x": pin["x"] - part["x"],
                        "y": part["y"] - pin["y"], "rotation": 0, "length": 0})
    add("DOCHEAD", {"docType": "SCH_PAGE", "uuid": "layout-fixture-sch"})
    add("META", {"title": "Synthetic Buck"})
    for part in sheet["parts"]:
        des = part["des"]
        add("COMPONENT", {"x": part["x"], "y": -part["y"]}, f"comp-{des}")
        attrs = {"Symbol": des, "Designator": des, "Value": part["val"], "Manufacturer Part": part["mpn"],
                 "Supplier Part": part["lcsc"], "Supplier Footprint": part["pkg"]}
        for key, value in attrs.items():
            add("ATTR", {"parentId": f"comp-{des}", "key": key, "value": value})
        for pin in part["pins"]:
            add("NETLABEL", {"x": pin["x"], "y": -pin["y"], "net": pin["net"]})
    for wire in sheet["wires"]:
        add("WIRE", {"line": [[wire["x1"], -wire["y1"]], [wire["x2"], -wire["y2"]]]})
    pcb, add = records()
    geom = source["pcb"]
    mil = lambda mm: round(mm / 0.0254, 4)
    add("DOCHEAD", {"docType": "PCB", "uuid": "layout-fixture-pcb"})
    for layer_id, name in enumerate(("Top Layer", "Bottom Layer", "Inner Layer 1", "Inner Layer 2"), 1):
        add("LAYER", {"layerId": layer_id, "layerName": name, "use": True})
    add("POLY", {"layerId": 11, "path": ["R", 0, mil(geom["hMm"]), mil(geom["wMm"]), mil(geom["hMm"])]})
    for footprint in geom["footprints"]:
        if not isinstance(footprint, dict):
            continue
        cid = f"pcb-{footprint['des']}"
        add("COMPONENT", {"x": mil(footprint["x"]), "y": mil(geom["hMm"] - footprint["y"]), "layerId": 1}, cid)
        add("ATTR", {"parentId": cid, "key": "Designator", "value": footprint["des"]})
    for track in geom["tracks"]:
        pts = track["pts"]
        for x0, y0, x1, y1 in zip(pts[::2], pts[1::2], pts[2::2], pts[3::2]):
            add("LINE", {"layerId": track["lyr"], "net": track["net"], "width": mil(track["w"]),
                         "startX": mil(x0), "startY": mil(geom["hMm"] - y0),
                         "endX": mil(x1), "endY": mil(geom["hMm"] - y1)})
    fixture = ROOT / "samples" / "EasySim-Synthetic-Buck.epro2"
    files = {"Synthetic-Buck.eprj3": json.dumps({"name": "EasySim Synthetic Buck Fixture", "content": "Simulation-only test fixture. Not fabrication data."}),
             "sch/P1.esch2": "\n".join(sch), "pcb/PCB1.epcb2": "\n".join(pcb),
             "simulation.cir": source["spiceNetlist"]}
    with ZipFile(fixture, "w", compression=ZIP_STORED) as archive:
        for name, text in files.items():
            archive.writestr(ZipInfo(name, date_time=(2026, 12, 3, 0, 0, 0)), text)


if __name__ == "__main__":
    main()
