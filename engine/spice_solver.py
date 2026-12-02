#!/usr/bin/env python3
"""
EasySim SPICE Numerical Engine (MNA + Newton-Raphson + Trapezoidal Transient + AC Bode + Sweep + Monte Carlo)
Built on NumPy & SciPy with Shockley/Shichman-Hodges/Ebers-Moll nonlinear device stamps and IC behavioral macros.
"""
from __future__ import annotations

import copy
import math
import re
import shutil
import time
import warnings
from dataclasses import dataclass, field
from typing import Any

import numpy as np
from scipy import linalg

from engine.lcsc_models import get_model_defaults_for_spice

warnings.filterwarnings("ignore", category=linalg.LinAlgWarning)

UNIT_FACTORS = {
    "t": 1e12,
    "g": 1e9,
    "meg": 1e6,
    "k": 1e3,
    "mil": 25.4e-6,
    "m": 1e-3,
    "u": 1e-6,
    "µ": 1e-6,
    "n": 1e-9,
    "p": 1e-12,
    "f": 1e-15,
}

VAL_RE = re.compile(r"^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Zµ]*)\s*$")
GND_NAMES = {"0", "GND", "AGND", "PGND", "DGND", "VSS_GND"}


def parse_eng(raw: str | float | int, default: float = 0.0) -> float:
    if isinstance(raw, (int, float)):
        return float(raw)
    s = str(raw).strip()
    if not s:
        return default
    # Strip trailing unit characters like Ohm, Ω, V, A, Hz, F, H, s
    m = VAL_RE.match(s)
    if not m:
        num_m = re.search(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?", s)
        return float(num_m.group(0)) if num_m else default
    val = float(m.group(1))
    suf = m.group(2).lower()
    if not suf:
        return val
    if suf.startswith("meg"):
        return val * 1e6
    if suf.startswith("mil"):
        return val * 25.4e-6
    for pfx in ("t", "g", "k", "m", "u", "µ", "n", "p", "f"):
        if suf.startswith(pfx):
            # Distinguish standalone 'f' (Farad vs femto): e.g. '10uF' starts with 'u', '10f' is femto
            if pfx == "f" and suf == "f":
                return val * 1e-15
            return val * UNIT_FACTORS[pfx]
    return val


def norm_node(name: str) -> str:
    n = str(name).strip()
    if n.upper() in GND_NAMES:
        return "0"
    return n


@dataclass
class SourceSpec:
    dc: float = 0.0
    ac_mag: float = 0.0
    ac_phase_deg: float = 0.0
    wave_type: str = "DC"  # DC, SIN, PULSE, PWL
    wave_args: list[float] = field(default_factory=list)

    def eval_time(self, t: float) -> float:
        if t <= 0.0 and self.wave_type == "DC":
            return self.dc
        wt = self.wave_type.upper()
        a = self.wave_args
        if wt == "SIN" and len(a) >= 3:
            vo, va, freq = a[0], a[1], a[2]
            td = a[3] if len(a) > 3 else 0.0
            theta = a[4] if len(a) > 4 else 0.0
            phase = a[5] if len(a) > 5 else 0.0
            if t < td:
                return vo + va * math.sin(math.radians(phase))
            dt = t - td
            return vo + va * math.exp(-dt * theta) * math.sin(math.tau * freq * dt + math.radians(phase))
        if wt == "PULSE" and len(a) >= 2:
            v1, v2 = a[0], a[1]
            td = a[2] if len(a) > 2 else 0.0
            tr = max(1e-12, a[3] if len(a) > 3 else 1e-9)
            tf = max(1e-12, a[4] if len(a) > 4 else 1e-9)
            pw = max(0.0, a[5] if len(a) > 5 else 1e-3)
            per = a[6] if len(a) > 6 else (tr + pw + tf + 1e-3)
            if t < td:
                return v1
            rel = (t - td) % per if per > 0 else (t - td)
            if rel < tr:
                return v1 + (v2 - v1) * (rel / tr)
            if rel < tr + pw:
                return v2
            if rel < tr + pw + tf:
                return v2 + (v1 - v2) * ((rel - tr - pw) / tf)
            return v1
        if wt == "PWL" and len(a) >= 4:
            pts = [(a[i], a[i + 1]) for i in range(0, len(a) - 1, 2)]
            if t <= pts[0][0]:
                return pts[0][1]
            if t >= pts[-1][0]:
                return pts[-1][1]
            for idx in range(len(pts) - 1):
                t0, y0 = pts[idx]
                t1, y1 = pts[idx + 1]
                if t0 <= t <= t1:
                    if abs(t1 - t0) < 1e-15:
                        return y1
                    return y0 + (y1 - y0) * ((t - t0) / (t1 - t0))
        return self.dc


def parse_source_spec(rest: str) -> SourceSpec:
    spec = SourceSpec()
    s = rest.strip()
    if not s:
        return spec

    ac_m = re.search(r"\bAC\s+([^\s()]+)(?:\s+([+-]?(?:\d+\.?\d*|\.\d+)))?", s, re.IGNORECASE)
    if ac_m:
        spec.ac_mag = parse_eng(ac_m.group(1), 1.0)
        if ac_m.group(2):
            spec.ac_phase_deg = float(ac_m.group(2))
        s = s[: ac_m.start()] + " " + s[ac_m.end() :]

    dc_m = re.search(r"\bDC\s+([^\s()]+)", s, re.IGNORECASE)
    if dc_m:
        spec.dc = parse_eng(dc_m.group(1), 0.0)
        s = s[: dc_m.start()] + " " + s[dc_m.end() :]

    fn_m = re.search(r"\b(SIN|PULSE|PWL)\s*\(([^)]*)\)", s, re.IGNORECASE)
    if fn_m:
        spec.wave_type = fn_m.group(1).upper()
        raw_args = re.split(r"[\s,]+", fn_m.group(2).strip())
        spec.wave_args = [parse_eng(tok) for tok in raw_args if tok]
        if dc_m is None and spec.wave_args:
            spec.dc = spec.wave_args[0] if spec.wave_type != "PWL" else spec.wave_args[1]
        s = s[: fn_m.start()] + " " + s[fn_m.end() :]

    rem = [tok for tok in s.split() if "=" not in tok]
    if rem and dc_m is None and fn_m is None:
        spec.dc = parse_eng(rem[0], 0.0)
    return spec


def parse_kv_params(tokens: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for tok in tokens:
        if "=" in tok:
            k, v = tok.split("=", 1)
            out[k.strip().upper()] = v.strip()
    return out


@dataclass
class Element:
    name: str
    kind: str  # R, C, L, V, I, D, M, Q, E, G, X_OPAMP, X_NE555, X_BUCK, X_LDO
    nodes: list[str]
    value: float = 0.0
    model: str = ""
    params: dict[str, float] = field(default_factory=dict)
    source: SourceSpec | None = None
    tol: float = 0.0  # Fractional tolerance for Monte Carlo (e.g. 0.01 = 1%)


@dataclass
class SpiceDeck:
    title: str = "EasySim Circuit"
    elements: list[Element] = field(default_factory=list)
    models: dict[str, dict[str, Any]] = field(default_factory=dict)
    directives: dict[str, Any] = field(default_factory=dict)


DEFAULT_MODELS: dict[str, dict[str, Any]] = {
    "D_STD": {"type": "D", "IS": 1e-14, "N": 1.05, "RS": 0.08, "BV": 100.0, "CJ0": 4e-12},
    "1N4148": {"type": "D", "IS": 2.52e-9, "N": 1.752, "RS": 0.568, "BV": 100.0, "CJ0": 4e-12},
    "SS34": {"type": "D", "IS": 1.8e-5, "N": 1.18, "RS": 0.042, "BV": 40.0, "CJ0": 110e-12},
    "LED_RED": {"type": "D", "IS": 1e-18, "N": 1.85, "RS": 2.2, "BV": 5.0, "CJ0": 12e-12},
    "LED_WARM": {"type": "D", "IS": 2e-22, "N": 2.35, "RS": 3.0, "BV": 5.0, "CJ0": 15e-12},
    "TVS_5V": {"type": "D", "IS": 1e-13, "N": 1.1, "RS": 0.15, "BV": 6.2, "CJ0": 0.8e-12},
    "AO3400A": {"type": "NMOS", "VTO": 1.15, "KP": 8.5, "LAMBDA": 0.02, "RD": 0.028},
    "NMOS_STD": {"type": "NMOS", "VTO": 1.4, "KP": 2.0, "LAMBDA": 0.02, "RD": 0.05},
    "PMOS_STD": {"type": "PMOS", "VTO": -1.4, "KP": 1.2, "LAMBDA": 0.02, "RD": 0.08},
    "2N3904": {"type": "NPN", "IS": 1e-14, "BF": 180.0, "BR": 4.0, "VA": 80.0},
    "S8050": {"type": "NPN", "IS": 1.8e-14, "BF": 200.0, "BR": 4.0, "VA": 60.0},
    "2N3906": {"type": "PNP", "IS": 1e-14, "BF": 160.0, "BR": 4.0, "VA": 70.0},
}
DEFAULT_MODELS.update(get_model_defaults_for_spice())


def _safe_eval_param_expr(expr: str, params: dict[str, float]) -> float:
    s = expr.strip()
    if s.upper() in params:
        return params[s.upper()]
    # Replace known param identifiers with numeric literals
    def _rep_id(m: re.Match) -> str:
        key = m.group(0).upper()
        if key in params:
            return repr(params[key])
        return m.group(0)

    substituted = re.sub(r"[A-Za-z_][A-Za-z0-9_]*", _rep_id, s)
    if re.fullmatch(r"[0-9eE+\-*/().\s]+", substituted):
        try:
            return float(eval(substituted, {"__builtins__": {}}, {}))
        except Exception:
            pass
    return parse_eng(s, 0.0)


def _substitute_braced_params(line: str, params: dict[str, float]) -> str:
    if "{" not in line or not params:
        return line
    return re.sub(r"\{([^}]+)\}", lambda m: repr(_safe_eval_param_expr(m.group(1), params)), line)


def _preprocess_subckts_and_params(joined: list[str]) -> list[str]:
    """Collects .PARAM and .SUBCKT/.ENDS definitions and recursively expands matching X instances."""
    global_params: dict[str, float] = {}
    subckts: dict[str, dict[str, Any]] = {}
    top_lines: list[str] = []

    idx = 0
    while idx < len(joined):
        ln = joined[idx]
        toks = ln.split()
        cmd = toks[0].upper() if toks else ""
        if cmd == ".PARAM":
            for t in toks[1:]:
                if "=" in t:
                    k, v = t.split("=", 1)
                    global_params[k.strip().upper()] = _safe_eval_param_expr(v, global_params)
            idx += 1
            continue
        if cmd == ".SUBCKT" and len(toks) >= 3:
            sub_name = toks[1].upper()
            ports: list[str] = []
            sub_defaults: dict[str, float] = {}
            for t in toks[2:]:
                if t.upper() == "PARAMS:":
                    continue
                if "=" in t:
                    k, v = t.split("=", 1)
                    sub_defaults[k.strip().upper()] = _safe_eval_param_expr(v, global_params)
                else:
                    ports.append(t)
            body: list[str] = []
            idx += 1
            while idx < len(joined):
                inner = joined[idx]
                icmd = inner.split()[0].upper() if inner.split() else ""
                if icmd == ".ENDS":
                    idx += 1
                    break
                body.append(inner)
                idx += 1
            subckts[sub_name] = {"ports": ports, "defaults": sub_defaults, "body": body}
            continue
        top_lines.append(ln)
        idx += 1

    if not subckts and not global_params:
        return top_lines

    def _expand_block(lines_in: list[str], local_params: dict[str, float], port_map: dict[str, str] | None, prefix: str, depth: int) -> list[str]:
        out_lines: list[str] = []
        for raw_ln in lines_in:
            s_ln = _substitute_braced_params(raw_ln, local_params)
            toks = s_ln.split()
            if not toks:
                continue
            lead = toks[0][0].upper()
            if toks[0].startswith("."):
                if toks[0].upper() == ".PARAM":
                    for t in toks[1:]:
                        if "=" in t:
                            k, v = t.split("=", 1)
                            local_params[k.strip().upper()] = _safe_eval_param_expr(v, local_params)
                else:
                    out_lines.append(s_ln)
                continue

            # Remap node references inside subcircuit body
            def _map_node(nd: str) -> str:
                if nd == "0" or nd.upper() in GND_NAMES:
                    return "0"
                if port_map is None:
                    return nd
                if nd.upper() in port_map:
                    return port_map[nd.upper()]
                return f"__sub_{prefix}_{nd}"

            if lead == "X" and len(toks) >= 3:
                non_kv = [t for t in toks[1:] if "=" not in t]
                kv_ov = [t for t in toks[1:] if "=" in t]
                if len(non_kv) >= 2 and non_kv[-1].upper() in subckts and depth < 8:
                    sname = non_kv[-1].upper()
                    sdef = subckts[sname]
                    caller_nodes = [_map_node(n) for n in non_kv[:-1]]
                    child_params = {**local_params, **sdef["defaults"]}
                    for kv_t in kv_ov:
                        k, v = kv_t.split("=", 1)
                        child_params[k.strip().upper()] = _safe_eval_param_expr(v, child_params)
                    child_port_map = {
                        p.upper(): caller_nodes[i] if i < len(caller_nodes) else "0"
                        for i, p in enumerate(sdef["ports"])
                    }
                    inst_name = f"{prefix}_{toks[0]}" if prefix else toks[0]
                    out_lines.extend(_expand_block(sdef["body"], child_params, child_port_map, inst_name, depth + 1))
                    continue

            if port_map is not None:
                el_name = f"{lead}_{prefix}_{toks[0]}"
                if lead in ("R", "C", "L", "D") and len(toks) >= 4:
                    toks[0] = el_name
                    toks[1] = _map_node(toks[1])
                    toks[2] = _map_node(toks[2])
                elif lead in ("V", "I") and len(toks) >= 3:
                    toks[0] = el_name
                    toks[1] = _map_node(toks[1])
                    toks[2] = _map_node(toks[2])
                elif lead == "Q" and len(toks) >= 5:
                    toks[0] = el_name
                    for k_i in (1, 2, 3):
                        toks[k_i] = _map_node(toks[k_i])
                elif lead == "M" and len(toks) >= 5:
                    toks[0] = el_name
                    for k_i in (1, 2, 3):
                        toks[k_i] = _map_node(toks[k_i])
                elif lead in ("E", "G") and len(toks) >= 6:
                    toks[0] = el_name
                    for k_i in (1, 2, 3, 4):
                        toks[k_i] = _map_node(toks[k_i])
                elif lead == "B" and len(toks) >= 4:
                    toks[0] = el_name
                    toks[1] = _map_node(toks[1])
                    toks[2] = _map_node(toks[2])
                elif lead == "X" and len(toks) >= 4:
                    toks[0] = el_name
                    non_kv_x = [t for t in toks[1:] if "=" not in t]
                    kv_x = [t for t in toks[1:] if "=" in t]
                    mapped_x = [_map_node(t) for t in non_kv_x[:-1]]
                    toks = [el_name, *mapped_x, non_kv_x[-1], *kv_x]
                s_ln = " ".join(toks)
            out_lines.append(s_ln)
        return out_lines

    return _expand_block(top_lines, dict(global_params), None, "", 0)


def parse_spice_netlist(netlist_text: str) -> SpiceDeck:
    deck = SpiceDeck(models=copy.deepcopy(DEFAULT_MODELS))
    raw_lines = netlist_text.splitlines()
    joined: list[str] = []
    for idx, ln in enumerate(raw_lines):
        s = ln.strip()
        if idx == 0 and s and not s.startswith(("*", ".", "R", "C", "L", "V", "I", "D", "M", "Q", "E", "G", "X", "B")):
            deck.title = s
            continue
        if not s or s.startswith("*"):
            continue
        # Strip inline ';' comment
        if ";" in s:
            s = s.split(";", 1)[0].strip()
        if not s:
            continue
        if s.startswith("+") and joined:
            joined[-1] = joined[-1] + " " + s[1:].strip()
        else:
            joined.append(s)

    expanded_elements: list[Element] = []
    helper_idx = 0
    joined = _preprocess_subckts_and_params(joined)

    for line in joined:
        if line.startswith("."):
            u = line.upper()
            toks = line.split()
            cmd = toks[0].upper()
            if cmd == ".TITLE":
                deck.title = line[6:].strip()
            elif cmd == ".TRAN" and len(toks) >= 2:
                if len(toks) == 2:
                    tstop = parse_eng(toks[1], 1e-3)
                    tstep = tstop / 300.0
                else:
                    tstep = parse_eng(toks[1], 1e-5)
                    tstop = parse_eng(toks[2], 1e-3)
                tstart = parse_eng(toks[3], 0.0) if len(toks) >= 4 else 0.0
                deck.directives["tran"] = {"tstep": tstep, "tstop": tstop, "tstart": tstart}
            elif cmd == ".AC" and len(toks) >= 5:
                sweep = toks[1].upper()
                pts = int(float(toks[2]))
                fstart = parse_eng(toks[3], 10.0)
                fstop = parse_eng(toks[4], 1e6)
                deck.directives["ac"] = {"variation": sweep, "points": pts, "fstart": fstart, "fstop": fstop}
            elif cmd == ".MODEL" and len(toks) >= 3:
                mname = toks[1].upper()
                rest_m = " ".join(toks[2:])
                mt_m = re.match(r"([A-Za-z0-9_]+)\s*(?:\(([^)]*)\))?", rest_m)
                if mt_m:
                    mtype = mt_m.group(1).upper()
                    p_str = mt_m.group(2) or ""
                    kv = parse_kv_params(re.split(r"[\s,]+", p_str.strip()))
                    m_entry: dict[str, Any] = {"type": mtype}
                    for k, v in kv.items():
                        m_entry[k] = parse_eng(v)
                    deck.models[mname] = m_entry
            elif cmd == ".STEP" and len(toks) >= 5:
                # .STEP R1 1k 10k 5
                deck.directives["step"] = {
                    "target": toks[1].upper(),
                    "start": parse_eng(toks[2]),
                    "stop": parse_eng(toks[3]),
                    "points": max(2, int(float(toks[4]))),
                }
            elif cmd == ".MC" and len(toks) >= 2:
                deck.directives["mc"] = {"runs": max(5, min(200, int(float(toks[1]))))}
            continue

        toks = line.split()
        if len(toks) < 3:
            continue
        name = toks[0]
        lead = name[0].upper()
        kv_str = parse_kv_params(toks[1:])
        kv_num = {k: parse_eng(v) for k, v in kv_str.items()}
        tol_default = 0.01 if lead == "R" else (0.10 if lead == "C" else (0.10 if lead == "L" else 0.0))
        tol = kv_num.get("TOL", tol_default)

        if lead in ("R", "C", "L") and len(toks) >= 4:
            n1, n2 = norm_node(toks[1]), norm_node(toks[2])
            val = parse_eng(toks[3], 1e3 if lead == "R" else 1e-6)
            if lead == "C" and kv_num.get("ESR", 0.0) > 1e-6:
                helper_idx += 1
                mid = f"__esr_{name}_{helper_idx}"
                expanded_elements.append(Element(name=f"R_ESR_{name}", kind="R", nodes=[n1, mid], value=kv_num["ESR"]))
                expanded_elements.append(Element(name=name, kind="C", nodes=[mid, n2], value=val, params=kv_num, tol=tol))
            else:
                expanded_elements.append(Element(name=name, kind=lead, nodes=[n1, n2], value=val, params=kv_num, tol=tol))

        elif lead in ("V", "I") and len(toks) >= 3:
            n1, n2 = norm_node(toks[1]), norm_node(toks[2])
            rest_src = " ".join(toks[3:])
            src = parse_source_spec(rest_src)
            rser = kv_num.get("RSER", 0.0)
            if lead == "V" and rser > 1e-6:
                helper_idx += 1
                mid = f"__vser_{name}_{helper_idx}"
                expanded_elements.append(Element(name=name, kind="V", nodes=[mid, n2], value=src.dc, source=src, params=kv_num))
                expanded_elements.append(Element(name=f"R_SER_{name}", kind="R", nodes=[n1, mid], value=rser))
            else:
                expanded_elements.append(Element(name=name, kind=lead, nodes=[n1, n2], value=src.dc, source=src, params=kv_num))

        elif lead == "D" and len(toks) >= 4:
            n1, n2 = norm_node(toks[1]), norm_node(toks[2])
            mname = toks[3].upper()
            if mname not in deck.models:
                mname = "LED_WARM" if "LED" in name.upper() else ("SS34" if "SS" in mname else "1N4148")
            rs = float(deck.models[mname].get("RS", 0.05))
            if rs > 1e-4:
                helper_idx += 1
                mid = f"__drs_{name}_{helper_idx}"
                expanded_elements.append(Element(name=f"R_D_{name}", kind="R", nodes=[n1, mid], value=rs))
                expanded_elements.append(Element(name=name, kind="D", nodes=[mid, n2], model=mname, params=kv_num))
            else:
                expanded_elements.append(Element(name=name, kind="D", nodes=[n1, n2], model=mname, params=kv_num))

        elif lead == "M" and len(toks) >= 5:
            # M1 nd ng ns [nb] model
            nd, ng, ns = norm_node(toks[1]), norm_node(toks[2]), norm_node(toks[3])
            if len(toks) >= 6 and "=" not in toks[4] and toks[4].upper() not in deck.models:
                nb = norm_node(toks[4])
                mname = toks[5].upper()
            else:
                nb = ns
                mname = toks[4].upper()
            if mname not in deck.models:
                mname = "PMOS_STD" if "P" in mname else "AO3400A"
            expanded_elements.append(Element(name=name, kind="M", nodes=[nd, ng, ns, nb], model=mname, params=kv_num))

        elif lead == "Q" and len(toks) >= 5:
            nc, nb, ne = norm_node(toks[1]), norm_node(toks[2]), norm_node(toks[3])
            mname = toks[4].upper()
            if mname not in deck.models:
                mname = "2N3906" if "PNP" in mname or "3906" in mname else "2N3904"
            expanded_elements.append(Element(name=name, kind="Q", nodes=[nc, nb, ne], model=mname, params=kv_num))

        elif lead == "B" and len(toks) >= 4:
            n1, n2 = norm_node(toks[1]), norm_node(toks[2])
            tail_str = " ".join(toks[3:])
            m_b = re.search(r"\b([VI])\s*=\s*(.+)$", tail_str, re.IGNORECASE)
            if m_b:
                b_type = m_b.group(1).upper()
                b_expr = m_b.group(2).strip()
                expanded_elements.append(
                    Element(
                        name=name,
                        kind="BV" if b_type == "V" else "BI",
                        nodes=[n1, n2],
                        params={"EXPR": b_expr},
                    )
                )

        elif lead in ("E", "G") and len(toks) >= 6:
            np_, nn_, ncp, ncn = norm_node(toks[1]), norm_node(toks[2]), norm_node(toks[3]), norm_node(toks[4])
            gain = parse_eng(toks[5], 1.0)
            expanded_elements.append(Element(name=name, kind=lead, nodes=[np_, nn_, ncp, ncn], value=gain, params=kv_num))

        elif lead == "X" and len(toks) >= 4:
            non_kv = [t for t in toks[1:] if "=" not in t]
            if len(non_kv) < 2:
                continue
            sub_name = non_kv[-1].upper()
            sub_nodes = [norm_node(t) for t in non_kv[:-1]]
            if "OPAMP" in sub_name or sub_name in ("INA333", "OPA333", "LM358", "TL072", "OPA2188"):
                # Expected nodes: inp inn vcc vee out (or inp inn out)
                if len(sub_nodes) == 3:
                    inp, inn, out_n = sub_nodes
                    vcc, vee = "__VCC_VIRTUAL", "__VEE_VIRTUAL"
                else:
                    inp, inn, vcc, vee, out_n = sub_nodes[:5]
                helper_idx += 1
                pole_n = f"__op_pole_{name}_{helper_idx}"
                a0 = kv_num.get("GAIN", 1e5)
                gbw = kv_num.get("GBW", 1.2e6)
                rout = max(1.0, kv_num.get("ROUT", 35.0))
                fp = max(1.0, gbw / a0)
                r_pole = 1e3
                c_pole = 1.0 / (math.tau * fp * r_pole)
                # Differential input high-Z
                expanded_elements.append(Element(name=f"R_IN_{name}", kind="R", nodes=[inp, inn], value=1e9))
                # Dominant pole internal node driven by VCCS: I = gm*(V(inp)-V(inn)) with gm*R_pole = A0
                expanded_elements.append(Element(name=f"G_OP_{name}", kind="G", nodes=["0", pole_n, inp, inn], value=a0 / r_pole))
                expanded_elements.append(Element(name=f"R_POLE_{name}", kind="R", nodes=[pole_n, "0"], value=r_pole))
                expanded_elements.append(Element(name=f"C_POLE_{name}", kind="C", nodes=[pole_n, "0"], value=c_pole))
                expanded_elements.append(
                    Element(
                        name=name,
                        kind="X_OPAMP",
                        nodes=[pole_n, vcc, vee, out_n],
                        params={"ROUT": rout, "GAIN": a0, "GBW": gbw, **kv_num},
                    )
                )
            elif "555" in sub_name:
                # Nodes: gnd trig out reset ctrl thres disch vcc
                if len(sub_nodes) >= 8:
                    expanded_elements.append(Element(name=name, kind="X_NE555", nodes=sub_nodes[:8], params=kv_num))
            elif "BUCK" in sub_name or "TPS54" in sub_name or "MP23" in sub_name:
                # Nodes: vin sw gnd fb [en]
                while len(sub_nodes) < 4:
                    sub_nodes.append("0")
                expanded_elements.append(Element(name=name, kind="X_BUCK", nodes=sub_nodes[:5], params=kv_num))
            elif "LDO" in sub_name or "1117" in sub_name or "ME6211" in sub_name or "XC6206" in sub_name:
                # Nodes: vin gnd vout
                if len(sub_nodes) >= 3:
                    expanded_elements.append(Element(name=name, kind="X_LDO", nodes=sub_nodes[:3], params=kv_num))

    deck.elements = expanded_elements
    return deck


def _pnjlim(vnew: float, vold: float, vt: float, vcrit: float) -> float:
    """Standard SPICE3f5 pnjlim junction voltage limiter for unconditionally stable Newton-Raphson."""
    if vnew > vcrit and abs(vnew - vold) > 2.0 * vt:
        if vold > 0.0:
            arg = 1.0 + (vnew - vold) / vt
            if arg > 0.0:
                return vold + vt * math.log(arg)
            return vcrit
        return vt * math.log(vnew / vt)
    return max(-120.0, vnew)


class MnaCircuitSolver:
    """Solves DC (.OP), Transient (.TRAN), AC (.AC), Parameter Sweep, and Monte Carlo on a parsed SpiceDeck."""

    def __init__(self, deck: SpiceDeck, temp_c: float = 25.0):
        self.deck = deck
        self.temp_c = float(temp_c)
        self.temp_k = self.temp_c + 273.15
        self.vt_thermal = 8.617333262e-5 * self.temp_k
        self.si_ron_scale = max(0.65, 1.0 + 0.0055 * (self.temp_c - 25.0))
        self.res_scale = max(0.92, 1.0 + 1.0e-4 * (self.temp_c - 25.0))
        self.node_map: dict[str, int] = {}
        self.idx_to_node: list[str] = []
        self.vbranch_elems: list[Element] = []
        self.has_nonlinear: bool = False
        self.dim: int = 0
        self.n_nodes: int = 0
        self.G_base: np.ndarray = np.zeros((0, 0), dtype=np.float64)
        self.esr_mask: np.ndarray = np.zeros(0, dtype=bool)
        self._elem_nidx: list[tuple[int, ...]] = []
        self._elem_vb_row: list[int] = []
        self._index_circuit()

    def _ni(self, node: str) -> int:
        if node == "__VCC_VIRTUAL":
            return -2
        if node == "__VEE_VIRTUAL":
            return -3
        return self.node_map.get(node, -1)

    def _index_circuit(self):
        nodes_seen: list[str] = []
        seen_set = {"0"}
        for el in self.deck.elements:
            for nd in el.nodes:
                if nd.startswith("__VCC_VIRTUAL") or nd.startswith("__VEE_VIRTUAL"):
                    continue
                if nd not in seen_set:
                    seen_set.add(nd)
                    nodes_seen.append(nd)
        self.idx_to_node = nodes_seen
        self.node_map = {n: i for i, n in enumerate(nodes_seen)}
        self.vbranch_elems = [el for el in self.deck.elements if el.kind in ("V", "L", "E", "BV")]
        self.n_nodes = len(nodes_seen)
        self.dim = self.n_nodes + len(self.vbranch_elems)
        self.esr_mask = np.array([n.startswith("__esr_") for n in nodes_seen], dtype=bool)
        self.has_nonlinear = any(
            el.kind in ("D", "M", "Q", "BV", "BI", "X_OPAMP", "X_NE555", "X_BUCK", "X_LDO")
            for el in self.deck.elements
        )
        self.has_smooth_nonlinear = any(
            el.kind in ("D", "M", "Q", "BV", "BI", "X_OPAMP", "X_LDO")
            for el in self.deck.elements
        )
        self.has_buck = any(el.kind == "X_BUCK" for el in self.deck.elements)
        self._elem_nidx = [tuple(self._ni(n) for n in el.nodes) for el in self.deck.elements]
        vb_cursor = self.n_nodes
        vb_rows: list[int] = []
        for el in self.deck.elements:
            if el.kind in ("V", "L", "E", "BV"):
                vb_rows.append(vb_cursor)
                vb_cursor += 1
            else:
                vb_rows.append(-1)
        self._elem_vb_row = vb_rows
        self._rebuild_base()

    def _rebuild_base(self):
        """Pre-assembles time-invariant linear conductance and incidence stamps into G_base."""
        dim = self.dim
        G = np.zeros((dim, dim), dtype=np.float64)
        for el, nidx, row in zip(self.deck.elements, self._elem_nidx, self._elem_vb_row):
            k = el.kind
            if k == "R":
                r_eff = max(1e-5, el.value * self.res_scale)
                g = 1.0 / r_eff
                i1, i2 = nidx[0], nidx[1]
                if i1 >= 0:
                    G[i1, i1] += g
                if i2 >= 0:
                    G[i2, i2] += g
                if i1 >= 0 and i2 >= 0:
                    G[i1, i2] -= g
                    G[i2, i1] -= g
            elif k == "G":
                self._stamp_vccs_idx(G, nidx[0], nidx[1], nidx[2], nidx[3], el.value)
            elif k in ("V", "L", "BV"):
                i1, i2 = nidx[0], nidx[1]
                if i1 >= 0:
                    G[i1, row] += 1.0
                    G[row, i1] += 1.0
                if i2 >= 0:
                    G[i2, row] -= 1.0
                    G[row, i2] -= 1.0
            elif k == "E":
                op, on, cp, cn = nidx[0], nidx[1], nidx[2], nidx[3]
                if op >= 0:
                    G[op, row] += 1.0
                    G[row, op] += 1.0
                if on >= 0:
                    G[on, row] -= 1.0
                    G[row, on] -= 1.0
                if cp >= 0:
                    G[row, cp] -= el.value
                if cn >= 0:
                    G[row, cn] += el.value
        self.G_base = G
        # Pre-bake default gmin=1e-12 into G_base_default so TRAN/OP avoid per-iteration diagonal fancy indexing
        self.G_base_default = G.copy()
        for idx_n in range(self.n_nodes):
            self.G_base_default[idx_n, idx_n] += 1e-9 if self.esr_mask[idx_n] else 1e-12
        self._diag_idx = np.arange(self.n_nodes)

    @staticmethod
    def _v_idx(x: np.ndarray, idx: int) -> float:
        if idx >= 0:
            return float(x[idx])
        if idx == -2:
            return 15.0
        if idx == -3:
            return -15.0
        return 0.0

    def _v(self, x: np.ndarray, node: str) -> float:
        if node == "0":
            return 0.0
        if node == "__VCC_VIRTUAL":
            return 15.0
        if node == "__VEE_VIRTUAL":
            return -15.0
        idx = self.node_map.get(node, -1)
        return float(x[idx]) if idx >= 0 else 0.0

    @staticmethod
    def _stamp_g_idx(G: np.ndarray, i1: int, i2: int, g: float):
        if i1 >= 0:
            G[i1, i1] += g
        if i2 >= 0:
            G[i2, i2] += g
        if i1 >= 0 and i2 >= 0:
            G[i1, i2] -= g
            G[i2, i1] -= g

    @staticmethod
    def _stamp_i_idx(rhs: np.ndarray, i_from: int, i_to: int, cur: float):
        if i_from >= 0:
            rhs[i_from] -= cur
        if i_to >= 0:
            rhs[i_to] += cur

    @staticmethod
    def _stamp_vccs_idx(G: np.ndarray, op: int, on: int, cp: int, cn: int, gm: float):
        if op >= 0 and cp >= 0:
            G[op, cp] += gm
        if op >= 0 and cn >= 0:
            G[op, cn] -= gm
        if on >= 0 and cp >= 0:
            G[on, cp] -= gm
        if on >= 0 and cn >= 0:
            G[on, cn] += gm

    def _stamp_conductance(self, G: np.ndarray, n1: str, n2: str, g: float):
        self._stamp_g_idx(G, self._ni(n1), self._ni(n2), g)

    def _stamp_current(self, rhs: np.ndarray, n_from: str, n_to: str, cur: float):
        """Current flowing from n_from -> n_to (leaves n_from, enters n_to)."""
        self._stamp_i_idx(rhs, self._ni(n_from), self._ni(n_to), cur)

    def _stamp_vccs(self, G: np.ndarray, n_out_pos: str, n_out_neg: str, n_ctrl_pos: str, n_ctrl_neg: str, gm: float):
        """Current gm*(V(ctrl+) - V(ctrl-)) flows from n_out_pos to n_out_neg."""
        self._stamp_vccs_idx(G, self._ni(n_out_pos), self._ni(n_out_neg), self._ni(n_ctrl_pos), self._ni(n_ctrl_neg), gm)

    def _eval_diode(self, vd_new: float, vd_old: float, m: dict[str, Any]) -> tuple[float, float, float]:
        is_c = float(m.get("IS", 1e-14)) * (2.0 ** ((self.temp_c - 25.0) / 10.0))
        n_id = float(m.get("N", 1.05))
        bv = float(m.get("BV", 100.0))
        vt = max(0.015, self.vt_thermal * n_id)
        vcrit = vt * math.log(max(1.0, vt / (math.sqrt(2.0) * is_c)))
        vd = _pnjlim(vd_new, vd_old, vt, vcrit)
        if vd >= -5.0 * vt:
            ev = math.exp(min(45.0, vd / vt))
            i_d = is_c * (ev - 1.0)
            g_d = (is_c / vt) * ev + 1e-12
        elif vd > -bv:
            i_d = -is_c + 1e-12 * vd
            g_d = 1e-12
        else:
            ev_b = math.exp(min(40.0, -(vd + bv) / vt))
            i_d = -is_c * ev_b
            g_d = (is_c / vt) * ev_b + 1e-9
        i_eq = i_d - g_d * vd
        return i_d, g_d, i_eq

    def _eval_mosfet(self, vgs: float, vds: float, m: dict[str, Any]) -> tuple[float, float, float, float]:
        is_p = str(m.get("type", "NMOS")).upper() == "PMOS"
        kp = float(m.get("KP", 2.0)) * ((self.temp_k / 298.15) ** -1.5)
        vto = abs(float(m.get("VTO", 1.3))) * max(0.75, 1.0 - 0.0018 * (self.temp_c - 25.0))
        lam = float(m.get("LAMBDA", 0.02))

        sg = -1.0 if is_p else 1.0
        vgs_e = sg * vgs
        vds_e = sg * vds

        # Reverse channel symmetry if vds_e < 0
        rev = vds_e < 0.0
        if rev:
            vgs_e = vgs_e - vds_e
            vds_e = -vds_e

        if vgs_e <= vto:
            ids_e = 0.0
            gm_e = 0.0
            gds_e = 1e-11
        else:
            vov = vgs_e - vto
            if vds_e < vov:
                ids_e = kp * (vov * vds_e - 0.5 * vds_e * vds_e) * (1.0 + lam * vds_e)
                gm_e = kp * vds_e * (1.0 + lam * vds_e)
                gds_e = kp * (vov - vds_e) * (1.0 + lam * vds_e) + kp * (vov * vds_e - 0.5 * vds_e * vds_e) * lam + 1e-11
            else:
                ids_e = 0.5 * kp * vov * vov * (1.0 + lam * vds_e)
                gm_e = kp * vov * (1.0 + lam * vds_e)
                gds_e = 0.5 * kp * vov * vov * lam + 1e-11

        if rev:
            ids = -sg * ids_e
            gds = gds_e + gm_e
            gm = -gm_e
        else:
            ids = sg * ids_e
            gm = gm_e
            gds = gds_e

        i_eq = ids - gm * vgs - gds * vds
        return ids, gm, gds, i_eq

    def _eval_b_expr_and_derivs(self, expr: str, x: np.ndarray) -> tuple[float, dict[str, float]]:
        """Safely evaluates behavioral B-source V(...)/if(...)/math expression and numerical node Jacobians."""
        node_refs = sorted(set(m.group(1).strip().upper() for m in re.finditer(r"\bV\(\s*([^)]+)\s*\)", expr, re.IGNORECASE)))
        vals = {n: (0.0 if n in GND_NAMES or n == "0" else self._v(x, n)) for n in node_refs}

        def _eval_with_map(vmap: dict[str, float]) -> float:
            def _sub_v(m: re.Match) -> str:
                key = m.group(1).strip().upper()
                return repr(float(vmap.get(key, 0.0)))

            s_expr = re.sub(r"\bV\(\s*([^)]+)\s*\)", _sub_v, expr, flags=re.IGNORECASE)
            s_expr = re.sub(r"\bif\s*\(", "_sp_if(", s_expr, flags=re.IGNORECASE)
            s_expr = s_expr.replace("^", "**")
            env = {
                "_sp_if": lambda c, a, b: a if c > 0.5 else b,
                "min": min,
                "max": max,
                "abs": abs,
                "tanh": math.tanh,
                "exp": lambda v: math.exp(max(-40.0, min(40.0, float(v)))),
                "sqrt": lambda v: math.sqrt(max(0.0, float(v))),
                "limit": lambda v, lo, hi: max(lo, min(hi, v)),
            }
            try:
                res = float(eval(s_expr, {"__builtins__": {}}, env))
                return res if math.isfinite(res) else 0.0
            except Exception:
                return 0.0

        f0 = _eval_with_map(vals)
        derivs: dict[str, float] = {}
        eps = 1e-4
        for n in node_refs:
            if n in GND_NAMES or n == "0":
                continue
            v_up = dict(vals)
            v_up[n] = vals[n] + eps
            derivs[n] = (_eval_with_map(v_up) - f0) / eps
        return f0, derivs

    def _solve_step(
        self,
        t: float,
        dt: float | None,
        x_init: np.ndarray,
        cap_state: dict[str, tuple[float, float]],
        ind_state: dict[str, tuple[float, float]],
        latch_state: dict[str, Any],
        method: str = "trap",
        dc_scale: float = 1.0,
        gmin: float = 1e-12,
    ) -> tuple[np.ndarray, bool, int]:
        n_nodes = self.n_nodes
        dim = self.dim
        if dim == 0:
            return np.zeros(0), True, 0

        x = x_init.copy()
        converged = False
        max_iter = 1 if not self.has_nonlinear else (75 if dt is None else 35)

        # Update discrete-time latch / PWM states before NR inner iterations for stability
        sw_states: dict[str, tuple[float, float]] = {}
        ne555_out_high: dict[str, bool] = {}

        for el in self.deck.elements:
            if el.kind == "X_NE555":
                gnd_n, trig_n, _, rst_n, ctrl_n, thres_n, _, vcc_n = el.nodes
                v_gnd = self._v(x, gnd_n)
                v_vcc = max(v_gnd + 2.0, self._v(x, vcc_n))
                v_span = v_vcc - v_gnd
                v_ctrl = self._v(x, ctrl_n)
                v_hi = v_ctrl if (v_gnd + 0.4 * v_span < v_ctrl < v_vcc - 0.1) else (v_gnd + (2.0 / 3.0) * v_span)
                v_lo = v_gnd + 0.5 * (v_hi - v_gnd)
                v_trig = self._v(x, trig_n)
                v_thres = self._v(x, thres_n)
                v_rst = self._v(x, rst_n)
                prev_q = bool(latch_state.get(el.name, True))
                if dt is None:
                    q = True
                elif v_rst < v_gnd + 0.5 and rst_n != "0":
                    q = False
                elif v_trig < v_lo:
                    q = True
                elif v_thres > v_hi:
                    q = False
                else:
                    q = prev_q
                ne555_out_high[el.name] = q

            elif el.kind == "X_BUCK":
                vin_n, sw_n, gnd_n, fb_n = el.nodes[:4]
                vref = float(el.params.get("VREF", 0.8))
                freq = float(el.params.get("FREQ", 500e3))
                ron_hs = max(0.01, float(el.params.get("RON_HS", 0.085)) * self.si_ron_scale)
                ron_ls = max(0.01, float(el.params.get("RON_LS", 0.045)) * self.si_ron_scale)
                d_max = min(0.95, float(el.params.get("DUTY_MAX", 0.92)))
                v_vin = max(0.1, self._v(x, vin_n) - self._v(x, gnd_n))
                v_fb = self._v(x, fb_n) - self._v(x, gnd_n)
                # In DC or coarse dt (dt > 0.35/freq), use smooth state-space averaged Buck switch;
                # in fine switching transient (dt <= 0.35/freq), use real cycle-by-cycle PWM!
                per = 1.0 / max(1e3, freq)
                err = vref - v_fb
                duty_nom = float(el.params.get("DUTY", min(d_max, max(0.05, vref / max(vref, v_vin * 0.16)))))
                th_loop = math.tanh(max(-12.0, min(12.0, 22.0 * err)))
                duty_closed = max(0.02, min(d_max, 0.44 + 0.46 * th_loop))
                if dt is not None and dt > 0:
                    ea_map = latch_state.setdefault("ea", {})
                    prev_ea = float(ea_map.get(el.name, duty_nom))
                    f_ea = float(el.params.get("FEA", 28e3))
                    alpha = min(0.92, max(0.12, math.tau * f_ea * dt))
                    duty = max(0.02, min(d_max, prev_ea + alpha * (duty_closed - prev_ea)))
                    ea_map[el.name] = duty
                    t_ss = float(el.params.get("TSS", 1.5e-4))
                    if t < t_ss and t_ss > 0:
                        duty *= max(0.08, t / t_ss)
                else:
                    duty = max(0.02, min(d_max, duty_nom + 2.8 * err))
                if dt is not None and dt <= 0.35 * per:
                    phase = (t % per) / per
                    if phase < duty:
                        sw_states[el.name] = (1.0 / ron_hs, 1e-6)
                    else:
                        sw_states[el.name] = (1e-6, 1.0 / ron_ls)
                else:
                    # Averaged switch equivalent: V_sw = duty * V_vin with effective Ron
                    sw_states[el.name] = (-duty, ron_hs * duty + ron_ls * (1.0 - duty))

        is_default_gmin = gmin == 1e-12
        if not is_default_gmin:
            diag_gmin = np.full(n_nodes, gmin, dtype=np.float64)
            if np.any(self.esr_mask):
                diag_gmin[self.esr_mask] = 1e-9
            diag_idx = self._diag_idx

        # Check if any X_BUCK is in averaged nonlinear mode for this step
        step_nonlinear = self.has_smooth_nonlinear or any(v[0] < 0 for v in sw_states.values())
        if not step_nonlinear:
            max_iter = 1

        for it in range(max_iter):
            if is_default_gmin:
                G = self.G_base_default.copy()
            else:
                G = self.G_base.copy()
                G[diag_idx, diag_idx] += diag_gmin
            rhs = np.zeros(dim, dtype=np.float64)

            for el, nidx, row in zip(self.deck.elements, self._elem_nidx, self._elem_vb_row):
                k = el.kind
                if k in ("R", "G", "E"):
                    continue

                elif k == "I":
                    cur = (el.source.dc * dc_scale) if dt is None else el.source.eval_time(t)
                    self._stamp_i_idx(rhs, nidx[0], nidx[1], cur)

                elif k == "C":
                    if dt is not None and dt > 0:
                        v_prev, i_prev = cap_state.get(el.name, (0.0, 0.0))
                        c_eff = el.value
                        if "VRATED" in el.params:
                            v_rated = max(1.0, float(el.params["VRATED"]))
                            c_eff = el.value / (1.0 + 0.35 * ((abs(v_prev) / v_rated) ** 2))
                        c_val = max(1e-16, c_eff)
                        if method == "be":
                            g_eq = c_val / dt
                            i_eq = -g_eq * v_prev
                        else:
                            g_eq = 2.0 * c_val / dt
                            i_eq = -g_eq * v_prev - i_prev
                        self._stamp_g_idx(G, nidx[0], nidx[1], g_eq)
                        self._stamp_i_idx(rhs, nidx[0], nidx[1], i_eq)

                elif k == "V":
                    v_src = (el.source.dc * dc_scale) if dt is None else el.source.eval_time(t)
                    rhs[row] += v_src

                elif k == "L":
                    r_dcr = max(1e-4, float(el.params.get("DCR", 0.025)))
                    if dt is None:
                        G[row, row] -= r_dcr
                    else:
                        v_prev, i_prev = ind_state.get(el.name, (0.0, 0.0))
                        i_sat = float(el.params.get("ISAT", 6.5 if el.value <= 1e-3 else 100.0))
                        l_eff = el.value / ((1.0 + ((abs(i_prev) / max(0.2, i_sat)) ** 4)) ** 0.35)
                        l_val = max(1e-12, l_eff)
                        if method == "be":
                            r_eq = r_dcr + l_val / dt
                            v_hist = -(l_val / dt) * i_prev
                        else:
                            r_eq = r_dcr + 2.0 * l_val / dt
                            v_hist = -(2.0 * l_val / dt - r_dcr) * i_prev - v_prev
                        G[row, row] -= r_eq
                        rhs[row] += v_hist

                elif k == "BV":
                    f0, derivs = self._eval_b_expr_and_derivs(str(el.params.get("EXPR", "0")), x)
                    f_scaled = f0 * (dc_scale if dt is None else 1.0)
                    lin_sum = 0.0
                    for d_node, dv_d in derivs.items():
                        d_idx = self._ni(d_node)
                        if d_idx >= 0 and abs(dv_d) > 1e-12:
                            G[row, d_idx] -= dv_d
                            lin_sum += dv_d * self._v_idx(x, d_idx)
                    rhs[row] += f_scaled - lin_sum

                elif k == "BI":
                    f0, derivs = self._eval_b_expr_and_derivs(str(el.params.get("EXPR", "0")), x)
                    f_scaled = f0 * (dc_scale if dt is None else 1.0)
                    lin_sum = 0.0
                    for d_node, di_d in derivs.items():
                        d_idx = self._ni(d_node)
                        if d_idx >= 0 and abs(di_d) > 1e-12:
                            self._stamp_vccs_idx(G, nidx[0], nidx[1], d_idx, -1, di_d)
                            lin_sum += di_d * self._v_idx(x, d_idx)
                    self._stamp_i_idx(rhs, nidx[0], nidx[1], f_scaled - lin_sum)

                elif k == "D":
                    i_a, i_k = nidx[0], nidx[1]
                    vd_cur = self._v_idx(x, i_a) - self._v_idx(x, i_k)
                    vd_prev = vd_cur if it > 0 else min(0.65, vd_cur)
                    m = self.deck.models.get(el.model, DEFAULT_MODELS["1N4148"])
                    _, g_d, i_eq = self._eval_diode(vd_cur, vd_prev, m)
                    self._stamp_g_idx(G, i_a, i_k, g_d)
                    self._stamp_i_idx(rhs, i_a, i_k, i_eq)

                elif k == "M":
                    i_d, i_g, i_s = nidx[0], nidx[1], nidx[2]
                    vgs = self._v_idx(x, i_g) - self._v_idx(x, i_s)
                    vds = self._v_idx(x, i_d) - self._v_idx(x, i_s)
                    m = self.deck.models.get(el.model, DEFAULT_MODELS["AO3400A"])
                    _, gm, gds, i_eq = self._eval_mosfet(vgs, vds, m)
                    self._stamp_g_idx(G, i_d, i_s, gds)
                    self._stamp_vccs_idx(G, i_d, i_s, i_g, i_s, gm)
                    self._stamp_i_idx(rhs, i_d, i_s, i_eq)

                elif k == "Q":
                    i_c, i_b, i_e = nidx[0], nidx[1], nidx[2]
                    m = self.deck.models.get(el.model, DEFAULT_MODELS["2N3904"])
                    is_pnp = str(m.get("type", "NPN")).upper() == "PNP"
                    sg = -1.0 if is_pnp else 1.0
                    bf = float(m.get("BF", 180.0))
                    br = float(m.get("BR", 4.0))
                    vbe = sg * (self._v_idx(x, i_b) - self._v_idx(x, i_e))
                    vbc = sg * (self._v_idx(x, i_b) - self._v_idx(x, i_c))
                    i_f, g_f, _ = self._eval_diode(vbe, min(0.7, vbe), m)
                    i_r, g_r, _ = self._eval_diode(vbc, min(0.5, vbc), m)
                    ic = sg * (i_f - i_r - i_r / br)
                    ib = sg * (i_f / bf + i_r / br)
                    g_pi = g_f / bf + 1e-12
                    g_mu = g_r / br + 1e-12
                    gm_f = g_f
                    gm_r = g_r
                    self._stamp_g_idx(G, i_b, i_e, g_pi)
                    self._stamp_g_idx(G, i_b, i_c, g_mu)
                    self._stamp_vccs_idx(G, i_c, i_e, i_b, i_e, gm_f)
                    self._stamp_vccs_idx(G, i_e, i_c, i_b, i_c, gm_r)
                    v_be_raw = self._v_idx(x, i_b) - self._v_idx(x, i_e)
                    v_bc_raw = self._v_idx(x, i_b) - self._v_idx(x, i_c)
                    ib_lin = g_pi * v_be_raw + g_mu * v_bc_raw
                    ic_lin = gm_f * v_be_raw - (gm_r + g_mu) * v_bc_raw
                    self._stamp_i_idx(rhs, -1, i_b, -(ib - ib_lin))
                    self._stamp_i_idx(rhs, -1, i_c, -(ic - ic_lin))
                    self._stamp_i_idx(rhs, -1, i_e, (ib - ib_lin) + (ic - ic_lin))

                elif k == "X_OPAMP":
                    i_pole, i_vcc, i_vee, i_out = nidx[0], nidx[1], nidx[2], nidx[3]
                    vp = self._v_idx(x, i_pole)
                    v_hi = self._v_idx(x, i_vcc) - 0.04
                    v_lo = self._v_idx(x, i_vee) + 0.04
                    if v_hi <= v_lo:
                        v_hi, v_lo = 5.0, 0.0
                    v_mid = 0.5 * (v_hi + v_lo)
                    half = max(0.1, 0.5 * (v_hi - v_lo))
                    rout = max(1.0, float(el.params.get("ROUT", 35.0)))
                    g_out = 1.0 / rout
                    u_arg = max(-15.0, min(15.0, (vp - v_mid) / half))
                    th = math.tanh(u_arg)
                    v_targ = v_mid + half * th
                    dv_dvp = max(1e-5, 1.0 - th * th)
                    self._stamp_g_idx(G, i_out, -1, g_out)
                    self._stamp_vccs_idx(G, -1, i_out, i_pole, -1, g_out * dv_dvp)
                    self._stamp_i_idx(rhs, -1, i_out, g_out * (v_targ - dv_dvp * vp))

                elif k == "X_NE555":
                    i_gnd, _, i_out, _, i_ctrl, _, i_disch, i_vcc = nidx[:8]
                    q_hi = ne555_out_high.get(el.name, True)
                    self._stamp_g_idx(G, i_vcc, i_ctrl, 1.0 / 5000.0)
                    self._stamp_g_idx(G, i_ctrl, i_gnd, 1.0 / 10000.0)
                    self._stamp_g_idx(G, i_vcc, i_gnd, 1.0 / 1800.0)
                    g_out = 1.0 / 28.0
                    if q_hi:
                        self._stamp_g_idx(G, i_vcc, i_out, g_out)
                        self._stamp_g_idx(G, i_disch, i_gnd, 1e-7)
                    else:
                        self._stamp_g_idx(G, i_out, i_gnd, g_out)
                        self._stamp_g_idx(G, i_disch, i_gnd, 1.0 / 14.0)

                elif k == "X_BUCK":
                    i_vin, i_sw, i_gnd, i_fb = nidx[:4]
                    iq = float(el.params.get("IQ", 2.5e-3))
                    self._stamp_i_idx(rhs, i_vin, i_gnd, iq * dc_scale)
                    g_hs, g_ls = sw_states.get(el.name, (-0.42, 0.08))
                    if g_hs < 0:
                        vref = float(el.params.get("VREF", 0.8)) * dc_scale
                        d_max = min(0.95, float(el.params.get("DUTY_MAX", 0.92)))
                        ron_hs = max(0.01, float(el.params.get("RON_HS", 0.085)) * self.si_ron_scale)
                        ron_ls = max(0.01, float(el.params.get("RON_LS", 0.045)) * self.si_ron_scale)
                        v_vin = max(0.5, self._v_idx(x, i_vin) - self._v_idx(x, i_gnd))
                        v_fb = self._v_idx(x, i_fb) - self._v_idx(x, i_gnd)
                        if dt is not None and dt > 0:
                            ea_d = float(latch_state.get("ea", {}).get(el.name, abs(g_hs)))
                            th_b = math.tanh(max(-12.0, min(12.0, 22.0 * (vref - v_fb))))
                            duty_inst = max(0.02, min(d_max, 0.44 + 0.46 * th_b))
                            w_ea = 0.20 if dt <= 5e-6 else 0.05
                            duty = max(0.02, min(d_max, w_ea * ea_d + (1.0 - w_ea) * duty_inst))
                            dd_dvfb = -(1.0 - w_ea) * 0.46 * 22.0 * max(1e-4, 1.0 - th_b * th_b)
                        else:
                            th_b = math.tanh(max(-12.0, min(12.0, 22.0 * (vref - v_fb))))
                            duty = max(0.02, min(d_max, 0.44 + 0.46 * th_b))
                            dd_dvfb = -0.46 * 22.0 * max(1e-4, 1.0 - th_b * th_b)
                        r_eff = ron_hs * duty + ron_ls * (1.0 - duty)
                        g_eff = 1.0 / max(0.01, r_eff)
                        self._stamp_g_idx(G, i_sw, i_gnd, g_eff)
                        self._stamp_vccs_idx(G, i_gnd, i_sw, i_vin, i_gnd, g_eff * duty)
                        if dd_dvfb != 0.0:
                            gm_fb = g_eff * v_vin * dd_dvfb
                            self._stamp_vccs_idx(G, i_gnd, i_sw, i_fb, i_gnd, gm_fb)
                            self._stamp_i_idx(rhs, i_gnd, i_sw, -gm_fb * v_fb)
                    else:
                        self._stamp_g_idx(G, i_vin, i_sw, g_hs)
                        self._stamp_g_idx(G, i_sw, i_gnd, g_ls)

                elif k == "X_LDO":
                    i_vin, i_gnd, i_vout = nidx[:3]
                    vreg = float(el.params.get("VREG", 3.3)) * dc_scale
                    vdo = float(el.params.get("VDO", 1.1))
                    iq = float(el.params.get("IQ", 4.5e-3)) * dc_scale
                    rout = max(0.015, float(el.params.get("ROUT", 0.045)) * self.si_ron_scale)
                    tsd_c = float(el.params.get("TSD", 155.0))
                    tsd_en = float(el.params.get("TSD_EN", 1.0))
                    tsd_fold = 1.0
                    if tsd_en > 0.5 and self.temp_c > tsd_c - 10.0:
                        tsd_fold = max(0.06, 1.0 / (1.0 + math.exp(min(20.0, (self.temp_c - tsd_c) / 4.5))))
                    v_in = self._v_idx(x, i_vin) - self._v_idx(x, i_gnd)
                    v_avail = max(0.0, v_in - vdo)
                    k_sm = 18.0
                    if abs(v_avail - vreg) > 1.2:
                        v_t = min(vreg, v_avail)
                        dv_dvin = 1.0 if v_avail < vreg and v_in > vdo else 0.0
                    else:
                        ea = math.exp(-k_sm * (v_avail - min(vreg, v_avail)))
                        er = math.exp(-k_sm * (vreg - min(vreg, v_avail)))
                        v_t = min(vreg, max(0.0, min(vreg, v_avail) - math.log(ea + er) / k_sm))
                        dv_dvin = ea / (ea + er) if v_in > vdo else 0.0
                    v_t *= tsd_fold
                    dv_dvin *= tsd_fold
                    v_out = self._v_idx(x, i_vout) - self._v_idx(x, i_gnd)
                    g_p = tsd_fold / rout
                    i_pass = max(0.0, g_p * (v_t - v_out))
                    if v_t >= v_out - 0.05:
                        self._stamp_g_idx(G, i_vout, i_gnd, g_p)
                        self._stamp_vccs_idx(G, i_gnd, i_vout, i_vin, i_gnd, g_p * dv_dvin)
                        self._stamp_i_idx(rhs, i_gnd, i_vout, g_p * (v_t - dv_dvin * v_in))
                        self._stamp_i_idx(rhs, i_vin, i_gnd, i_pass + iq)
                    else:
                        self._stamp_i_idx(rhs, i_vin, i_gnd, iq)

            try:
                x_new = np.linalg.solve(G, rhs)
            except np.linalg.LinAlgError:
                x_new, _, _, _ = linalg.lstsq(G, rhs)

            if not step_nonlinear:
                x = x_new
                converged = True
                break

            delta = x_new - x
            diff = float(np.max(np.abs(delta))) if dim > 0 else 0.0
            rel_tol = 1e-6 * max(1.0, float(np.max(np.abs(x_new)))) + 1e-9
            # Dampen large initial jumps outside narrow PWM/MOSFET active band to avoid NR ping-pong
            alpha = 1.0 if (diff < 0.15 or it >= 28) else (0.32 if dt is None else 0.65)
            x = x + alpha * delta
            if diff < rel_tol and (it >= 2 or dt is not None):
                converged = True
                break

        # Commit discrete latch states
        for k_l, v_l in ne555_out_high.items():
            latch_state[k_l] = v_l

        return x, converged, it + 1

    def solve_dc(self) -> dict[str, Any]:
        dim = len(self.idx_to_node) + len(self.vbranch_elems)
        x0 = np.zeros(dim, dtype=np.float64)
        latch: dict[str, Any] = {}
        x, conv, iters = self._solve_step(0.0, None, x0, {}, {}, latch, dc_scale=1.0, gmin=1e-12)
        if not conv:
            # Source stepping fallback (0.2 -> 0.5 -> 0.8 -> 1.0) with elevated Gmin
            x_cur = np.zeros(dim, dtype=np.float64)
            for sc, gm in ((0.25, 1e-7), (0.6, 1e-9), (1.0, 1e-11), (1.0, 1e-12)):
                x_cur, conv, it_s = self._solve_step(0.0, None, x_cur, {}, {}, latch, dc_scale=sc, gmin=gm)
                iters += it_s
            x = x_cur

        node_voltages = {"0": 0.0}
        for i, n in enumerate(self.idx_to_node):
            if not n.startswith("__"):
                node_voltages[n] = round(float(x[i]), 6)

        n_nodes = len(self.idx_to_node)
        branch_currents: dict[str, float] = {}
        for idx_vb, el in enumerate(self.vbranch_elems):
            branch_currents[el.name] = round(float(x[n_nodes + idx_vb]), 6)

        # Compute per-component power dissipation (W) & currents for thermal coupling!
        comp_power: dict[str, float] = {}
        comp_currents: dict[str, float] = {}
        for el in self.deck.elements:
            if el.name.startswith(("R_ESR_", "R_SER_", "R_D_", "R_IN_", "G_OP_", "R_POLE_", "C_POLE_")):
                continue
            if el.kind == "R":
                vd = self._v(x, el.nodes[0]) - self._v(x, el.nodes[1])
                ir = vd / max(1e-5, el.value)
                comp_currents[el.name] = round(ir, 6)
                comp_power[el.name] = round(vd * ir, 6)
            elif el.kind == "L":
                il = branch_currents.get(el.name, 0.0)
                r_dcr = max(1e-4, float(el.params.get("DCR", 0.025)))
                comp_currents[el.name] = round(il, 6)
                comp_power[el.name] = round(il * il * r_dcr, 6)
            elif el.kind == "V":
                iv = branch_currents.get(el.name, 0.0)
                comp_currents[el.name] = round(iv, 6)
                # Supply sources deliver energy rather than dissipating package heat on PCB
                comp_power[el.name] = 0.0
            elif el.kind == "D":
                vd = self._v(x, el.nodes[0]) - self._v(x, el.nodes[1])
                m = self.deck.models.get(el.model, DEFAULT_MODELS["1N4148"])
                id_v, _, _ = self._eval_diode(vd, vd, m)
                rs = float(m.get("RS", 0.05))
                comp_currents[el.name] = round(id_v, 6)
                comp_power[el.name] = round(max(0.0, vd * id_v + id_v * id_v * rs), 6)
            elif el.kind == "M":
                vgs = self._v(x, el.nodes[1]) - self._v(x, el.nodes[2])
                vds = self._v(x, el.nodes[0]) - self._v(x, el.nodes[2])
                m = self.deck.models.get(el.model, DEFAULT_MODELS["AO3400A"])
                ids, _, _, _ = self._eval_mosfet(vgs, vds, m)
                comp_currents[el.name] = round(ids, 6)
                comp_power[el.name] = round(max(0.0, vds * ids), 6)
            elif el.kind == "X_LDO":
                vin_n, gnd_n, vout_n = el.nodes[:3]
                vin = self._v(x, vin_n) - self._v(x, gnd_n)
                vout = self._v(x, vout_n) - self._v(x, gnd_n)
                vreg = float(el.params.get("VREG", 3.3))
                vdo = float(el.params.get("VDO", 1.1))
                rout = max(0.015, float(el.params.get("ROUT", 0.045)))
                iq = float(el.params.get("IQ", 4.5e-3))
                vt = min(vreg, max(0.0, vin - vdo))
                i_load = max(0.0, (vt - vout) / rout)
                comp_currents[el.name] = round(i_load + iq, 6)
                comp_power[el.name] = round(max(0.0, (vin - vout) * i_load + vin * iq), 6)
            elif el.kind == "X_BUCK":
                vin_n, sw_n, gnd_n, _ = el.nodes[:4]
                vin = max(0.0, self._v(x, vin_n) - self._v(x, gnd_n))
                # Estimate IC switching + conduction dissipation from output inductor current
                i_l_max = max([abs(branch_currents.get(e.name, 0.0)) for e in self.deck.elements if e.kind == "L"] + [0.25])
                ron_eff = 0.075
                p_sw = 0.5 * vin * i_l_max * 12e-9 * float(el.params.get("FREQ", 500e3))
                p_cond = (i_l_max**2) * ron_eff
                comp_currents[el.name] = round(i_l_max, 6)
                comp_power[el.name] = round(p_cond + p_sw + vin * 0.0025, 6)
            elif el.kind == "X_NE555":
                vcc = max(0.0, self._v(x, el.nodes[7]) - self._v(x, el.nodes[0]))
                i_sup = vcc / 1500.0 + 0.003
                comp_currents[el.name] = round(i_sup, 6)
                comp_power[el.name] = round(vcc * i_sup, 6)
            elif el.kind == "X_OPAMP":
                v_span = abs(self._v(x, el.nodes[1]) - self._v(x, el.nodes[2]))
                iq = float(el.params.get("IQ", 0.8e-3))
                comp_currents[el.name] = round(iq, 6)
                comp_power[el.name] = round(v_span * iq, 6)

        tsd_tripped = bool(
            any(el.kind == "X_LDO" and float(el.params.get("TSD_EN", 1.0)) > 0.5 and self.temp_c >= float(el.params.get("TSD", 155.0)) for el in self.deck.elements)
        )
        return {
            "x_vec": x,
            "converged": conv,
            "iterations": iters,
            "tsdTripped": tsd_tripped,
            "nodes": node_voltages,
            "branchCurrents": branch_currents,
            "componentPowerW": comp_power,
            "componentCurrentA": comp_currents,
            "totalPowerW": round(sum(v for v in comp_power.values() if v > 0), 6),
        }

    def solve_transient(self, tstep: float | None = None, tstop: float | None = None, max_points: int = 450) -> dict[str, Any]:
        tr_cfg = self.deck.directives.get("tran", {})
        t_end = float(tstop if tstop is not None else tr_cfg.get("tstop", 2e-3))
        dt_req = float(tstep if tstep is not None else tr_cfg.get("tstep", t_end / 350.0))
        n_steps = max(80, min(1600, int(round(t_end / max(1e-11, dt_req)))))
        dt = t_end / n_steps

        # Initial condition at t=0
        dim = len(self.idx_to_node) + len(self.vbranch_elems)
        has_ic_zero = any(el.kind in ("X_NE555", "X_BUCK") or (el.source and el.source.wave_type in ("PULSE", "PWL")) for el in self.deck.elements)
        if has_ic_zero:
            # Solve t=0 operating point with initial pulse values and zeroed/IC capacitors
            x = np.zeros(dim, dtype=np.float64)
            cap_state: dict[str, tuple[float, float]] = {}
            ind_state: dict[str, tuple[float, float]] = {}
            for el in self.deck.elements:
                if el.kind == "C":
                    ic_v = float(el.params.get("IC", 0.0))
                    cap_state[el.name] = (ic_v, 0.0)
                elif el.kind == "L":
                    ind_state[el.name] = (0.0, 0.0)
            latch_state: dict[str, Any] = {}
            x, _, _ = self._solve_step(0.0, dt * 0.05, x, cap_state, ind_state, latch_state, method="be")
        else:
            op = self.solve_dc()
            x = op["x_vec"]
            cap_state = {}
            ind_state = {}
            n_nodes = len(self.idx_to_node)
            for el in self.deck.elements:
                if el.kind == "C":
                    vc = self._v(x, el.nodes[0]) - self._v(x, el.nodes[1])
                    cap_state[el.name] = (vc, 0.0)
            for idx_vb, el in enumerate(self.vbranch_elems):
                if el.kind == "L":
                    il = float(x[n_nodes + idx_vb])
                    ind_state[el.name] = (0.0, il)
            latch_state = {}

        visible_nodes = [n for n in self.idx_to_node if not n.startswith("__")]
        if len(visible_nodes) > 24:
            # Prioritize named power/signal nodes over auto-generated N0xx nodes on large boards
            named = [n for n in visible_nodes if not re.match(r"^N\d+$", n)]
            rest = [n for n in visible_nodes if n not in named]
            visible_nodes = (named + rest)[:24]
        n_nodes = self.n_nodes
        stride = max(1, n_steps // max_points)

        times: list[float] = [0.0]
        traces: dict[str, list[float]] = {f"V({n})": [round(self._v(x, n), 6)] for n in visible_nodes}
        for idx_vb, el in enumerate(self.vbranch_elems):
            if not el.name.startswith("R_"):
                traces[f"I({el.name})"] = [round(float(x[n_nodes + idx_vb]), 6)]

        for step_i in range(1, n_steps + 1):
            t_cur = step_i * dt
            method = "be" if (step_i <= 2 or dt > 5e-6) else "trap"
            x_next, _, _ = self._solve_step(t_cur, dt, x, cap_state, ind_state, latch_state, method=method)

            # Update capacitor & inductor history states
            for el in self.deck.elements:
                if el.kind == "C":
                    v_old, i_old = cap_state.get(el.name, (0.0, 0.0))
                    v_new = self._v(x_next, el.nodes[0]) - self._v(x_next, el.nodes[1])
                    if method == "be":
                        i_new = (el.value / dt) * (v_new - v_old)
                    else:
                        i_new = (2.0 * el.value / dt) * (v_new - v_old) - i_old
                    cap_state[el.name] = (v_new, i_new)

            for idx_vb, el in enumerate(self.vbranch_elems):
                if el.kind == "L":
                    v_new = self._v(x_next, el.nodes[0]) - self._v(x_next, el.nodes[1])
                    i_new = float(x_next[n_nodes + idx_vb])
                    ind_state[el.name] = (v_new, i_new)

            x = x_next
            if step_i % stride == 0 or step_i == n_steps:
                times.append(round(t_cur, 9))
                for n in visible_nodes:
                    traces[f"V({n})"].append(round(self._v(x, n), 6))
                for idx_vb, el in enumerate(self.vbranch_elems):
                    if not el.name.startswith("R_"):
                        traces[f"I({el.name})"].append(round(float(x[n_nodes + idx_vb]), 6))

        metrics, fft_data = self._compute_transient_metrics(times, traces)
        return {
            "timeS": times,
            "traces": traces,
            "dtS": dt,
            "steps": n_steps,
            "metrics": metrics,
            "fft": fft_data,
        }

    def _compute_transient_metrics(self, times: list[float], traces: dict[str, list[float]]) -> tuple[dict[str, dict[str, float]], dict[str, Any]]:
        out: dict[str, dict[str, float]] = {}
        fft_mag: dict[str, list[float]] = {}
        fft_peak: dict[str, float] = {}
        fft_freqs: list[float] = []
        if len(times) < 4:
            return out, {"freqHz": [], "magDbv": {}, "peakFreqHz": {}}
        t_arr = np.array(times, dtype=np.float64)
        dt_avg = float(np.mean(np.diff(t_arr)))
        steady_idx = max(1, int(len(times) * 0.45))

        for sig, vals in traces.items():
            y = np.array(vals, dtype=np.float64)
            y_ss = y[steady_idx:]
            v_max = float(np.max(y))
            v_min = float(np.min(y))
            v_pp_ss = float(np.max(y_ss) - np.min(y_ss))
            v_avg_ss = float(np.mean(y_ss))
            v_rms_ss = float(np.sqrt(np.mean(y_ss**2)))
            overshoot_pct = 0.0
            if abs(v_avg_ss) > 0.05 and v_max > v_avg_ss:
                overshoot_pct = max(0.0, (v_max - v_avg_ss) / abs(v_avg_ss) * 100.0)

            rise_s = 0.0
            span = v_avg_ss - float(y[0])
            if span > 0.05:
                v10 = float(y[0]) + 0.1 * span
                v90 = float(y[0]) + 0.9 * span
                i10 = np.argmax(y >= v10)
                i90 = np.argmax(y >= v90)
                if i90 > i10 > 0:
                    rise_s = float(t_arr[i90] - t_arr[i10])

            dom_freq_hz = 0.0
            if len(y_ss) >= 16 and dt_avg > 0:
                win = np.hanning(len(y_ss))
                win_norm = max(1.0, float(np.sum(win)) * 0.5)
                y_ac = (y_ss - v_avg_ss) * win
                spec = np.abs(np.fft.rfft(y_ac)) / win_norm
                freqs = np.fft.rfftfreq(len(y_ac), d=dt_avg)
                max_bins = min(120, len(freqs))
                if not fft_freqs and max_bins > 2:
                    fft_freqs = [round(float(f), 2) for f in freqs[1:max_bins]]
                if max_bins > 2:
                    db_vals = [round(20.0 * math.log10(max(1e-7, float(s))), 2) for s in spec[1:max_bins]]
                    fft_mag[sig] = db_vals
                    pk_idx = int(np.argmax(spec[1:max_bins])) + 1
                    if v_pp_ss > 1e-4 and spec[pk_idx] > 0:
                        dom_freq_hz = float(freqs[pk_idx])
                    fft_peak[sig] = round(dom_freq_hz, 2)

            out[sig] = {
                "max": round(v_max, 5),
                "min": round(v_min, 5),
                "avgSteady": round(v_avg_ss, 5),
                "rmsSteady": round(v_rms_ss, 5),
                "vppRipple": round(v_pp_ss, 6),
                "overshootPct": round(overshoot_pct, 2),
                "riseTimeS": round(rise_s, 8),
                "freqHz": round(dom_freq_hz, 2),
            }
        return out, {"freqHz": fft_freqs, "magDbv": fft_mag, "peakFreqHz": fft_peak}

    def solve_ac(self, fstart: float | None = None, fstop: float | None = None, points_per_dec: int | None = None) -> dict[str, Any]:
        ac_cfg = self.deck.directives.get("ac", {})
        f0 = max(0.1, float(fstart if fstart is not None else ac_cfg.get("fstart", 10.0)))
        f1 = max(f0 * 10.0, float(fstop if fstop is not None else ac_cfg.get("fstop", 10e6)))
        ppd = int(points_per_dec if points_per_dec is not None else ac_cfg.get("points", 30))
        decades = max(1.0, math.log10(f1 / f0))
        n_pts = max(40, min(320, int(round(decades * ppd))))
        freqs = np.logspace(math.log10(f0), math.log10(f1), n_pts)

        # Linearize around DC operating point
        op = self.solve_dc()
        x_op = op["x_vec"]
        n_nodes = len(self.idx_to_node)
        n_vb = len(self.vbranch_elems)
        dim = n_nodes + n_vb
        visible_nodes = [n for n in self.idx_to_node if not n.startswith("__")]
        if len(visible_nodes) > 24:
            named = [n for n in visible_nodes if not re.match(r"^N\d+$", n)]
            rest = [n for n in visible_nodes if n not in named]
            visible_nodes = (named + rest)[:24]

        # Ensure at least one AC source exists; if none explicitly tagged AC, excite first input V source with AC=1V
        ac_v_sources = [el for el in self.deck.elements if el.kind in ("V", "I") and el.source and el.source.ac_mag > 0]
        auto_ac_name = ""
        if not ac_v_sources:
            for el in self.deck.elements:
                if el.kind == "V":
                    auto_ac_name = el.name
                    break

        mag_db: dict[str, list[float]] = {f"V({n})": [] for n in visible_nodes}
        phase_deg: dict[str, list[float]] = {f"V({n})": [] for n in visible_nodes}

        for f in freqs:
            w = math.tau * float(f)
            Y = np.zeros((dim, dim), dtype=np.complex128)
            rhs = np.zeros(dim, dtype=np.complex128)
            for idx_n in range(n_nodes):
                Y[idx_n, idx_n] += 1e-12

            vb_cursor = n_nodes
            for el in self.deck.elements:
                k = el.kind
                if k == "R":
                    self._stamp_conductance(Y, el.nodes[0], el.nodes[1], 1.0 / max(1e-5, el.value))
                elif k == "C":
                    self._stamp_conductance(Y, el.nodes[0], el.nodes[1], 1j * w * el.value)
                elif k == "G":
                    self._stamp_vccs(Y, el.nodes[0], el.nodes[1], el.nodes[2], el.nodes[3], el.value)
                elif k == "I":
                    if el.source and el.source.ac_mag > 0:
                        ph = math.radians(el.source.ac_phase_deg)
                        self._stamp_current(rhs, el.nodes[0], el.nodes[1], el.source.ac_mag * complex(math.cos(ph), math.sin(ph)))
                elif k == "V":
                    row = vb_cursor
                    vb_cursor += 1
                    i1, i2 = self._ni(el.nodes[0]), self._ni(el.nodes[1])
                    if i1 >= 0:
                        Y[i1, row] += 1.0
                        Y[row, i1] += 1.0
                    if i2 >= 0:
                        Y[i2, row] -= 1.0
                        Y[row, i2] -= 1.0
                    if el.source and el.source.ac_mag > 0:
                        ph = math.radians(el.source.ac_phase_deg)
                        rhs[row] += el.source.ac_mag * complex(math.cos(ph), math.sin(ph))
                    elif el.name == auto_ac_name:
                        rhs[row] += 1.0 + 0j
                elif k == "E":
                    row = vb_cursor
                    vb_cursor += 1
                    op_i, on_i, cp_i, cn_i = (self._ni(n) for n in el.nodes[:4])
                    if op_i >= 0:
                        Y[op_i, row] += 1.0
                        Y[row, op_i] += 1.0
                    if on_i >= 0:
                        Y[on_i, row] -= 1.0
                        Y[row, on_i] -= 1.0
                    if cp_i >= 0:
                        Y[row, cp_i] -= el.value
                    if cn_i >= 0:
                        Y[row, cn_i] += el.value
                elif k == "L":
                    row = vb_cursor
                    vb_cursor += 1
                    i1, i2 = self._ni(el.nodes[0]), self._ni(el.nodes[1])
                    if i1 >= 0:
                        Y[i1, row] += 1.0
                        Y[row, i1] += 1.0
                    if i2 >= 0:
                        Y[i2, row] -= 1.0
                        Y[row, i2] -= 1.0
                    r_dcr = max(1e-4, float(el.params.get("DCR", 0.025)))
                    Y[row, row] -= r_dcr + 1j * w * el.value
                elif k == "D":
                    na, nk = el.nodes[0], el.nodes[1]
                    vd = self._v(x_op, na) - self._v(x_op, nk)
                    m = self.deck.models.get(el.model, DEFAULT_MODELS["1N4148"])
                    _, g_d, _ = self._eval_diode(vd, vd, m)
                    cj = float(m.get("CJ0", 4e-12))
                    self._stamp_conductance(Y, na, nk, g_d + 1j * w * cj)
                elif k == "M":
                    nd, ng, ns = el.nodes[:3]
                    vgs = self._v(x_op, ng) - self._v(x_op, ns)
                    vds = self._v(x_op, nd) - self._v(x_op, ns)
                    m = self.deck.models.get(el.model, DEFAULT_MODELS["AO3400A"])
                    _, gm, gds, _ = self._eval_mosfet(vgs, vds, m)
                    self._stamp_conductance(Y, nd, ns, gds)
                    self._stamp_vccs(Y, nd, ns, ng, ns, gm)
                elif k == "X_OPAMP":
                    pole_n, _, _, out_n = el.nodes[:4]
                    rout = max(1.0, float(el.params.get("ROUT", 35.0)))
                    g_out = 1.0 / rout
                    self._stamp_conductance(Y, out_n, "0", g_out)
                    self._stamp_vccs(Y, "0", out_n, pole_n, "0", g_out)
                elif k == "X_BUCK":
                    vin_n, sw_n, gnd_n, _ = el.nodes[:4]
                    vref = float(el.params.get("VREF", 0.8))
                    v_vin = max(1.0, self._v(x_op, vin_n) - self._v(x_op, gnd_n))
                    duty = min(0.92, max(0.05, float(el.params.get("DUTY", vref / max(vref, v_vin * 0.16)))))
                    g_eff = 1.0 / 0.08
                    self._stamp_conductance(Y, sw_n, gnd_n, g_eff)
                    self._stamp_vccs(Y, gnd_n, sw_n, vin_n, gnd_n, g_eff * duty)
                elif k == "X_LDO":
                    vin_n, gnd_n, vout_n = el.nodes[:3]
                    rout = max(0.015, float(el.params.get("ROUT", 0.045)))
                    psrr_lin = 10.0 ** (-float(el.params.get("PSRR_DB", 62.0)) / 20.0)
                    # PSRR degrades above 10kHz pole
                    attn = psrr_lin * abs(1.0 + 1j * float(f) / 12e3)
                    attn = min(0.5, attn)
                    g_p = 1.0 / rout
                    self._stamp_conductance(Y, vout_n, gnd_n, g_p)
                    self._stamp_vccs(Y, gnd_n, vout_n, vin_n, gnd_n, g_p * attn)

            try:
                x_ac = np.linalg.solve(Y, rhs)
            except np.linalg.LinAlgError:
                x_ac, _, _, _ = linalg.lstsq(Y, rhs)

            for n in visible_nodes:
                idx_n = self.node_map[n]
                vc = complex(x_ac[idx_n])
                mag = max(1e-12, abs(vc))
                mag_db[f"V({n})"].append(round(20.0 * math.log10(mag), 3))
                phase_deg[f"V({n})"].append(round(math.degrees(cmath_phase(vc)), 2))

        # Extract unwrap phase & -3dB bandwidth / resonant peak per node
        ac_metrics: dict[str, dict[str, float]] = {}
        f_list = [round(float(v), 3) for v in freqs]
        for sig in mag_db:
            m_arr = np.array(mag_db[sig], dtype=np.float64)
            p_arr = np.rad2deg(np.unwrap(np.deg2rad(np.array(phase_deg[sig], dtype=np.float64))))
            phase_deg[sig] = [round(float(v), 2) for v in p_arr]
            dc_gain = float(m_arr[0])
            pk_gain = float(np.max(m_arr))
            pk_freq = float(freqs[int(np.argmax(m_arr))])
            target_3db = dc_gain - 3.0103
            bw_3db = 0.0
            below = np.where(m_arr <= target_3db)[0]
            if len(below) > 0 and below[0] > 0:
                k_b = int(below[0])
                # Linear interpolation in log-f
                m0, m1 = float(m_arr[k_b - 1]), float(m_arr[k_b])
                frac = (target_3db - m0) / (m1 - m0) if abs(m1 - m0) > 1e-9 else 0.0
                bw_3db = float(10.0 ** (math.log10(freqs[k_b - 1]) + frac * (math.log10(freqs[k_b]) - math.log10(freqs[k_b - 1]))))
            # Unity-gain crossover & phase margin if curve crosses 0 dB
            ugf = 0.0
            pm_deg = 0.0
            cross = np.where((m_arr[:-1] >= 0.0) & (m_arr[1:] < 0.0))[0]
            if len(cross) > 0:
                kc = int(cross[0])
                ugf = float(freqs[kc])
                pm_deg = 180.0 + float(p_arr[kc])

            ac_metrics[sig] = {
                "dcGainDb": round(dc_gain, 2),
                "peakGainDb": round(pk_gain, 2),
                "peakFreqHz": round(pk_freq, 2),
                "bw3dbHz": round(bw_3db, 2),
                "unityGainHz": round(ugf, 2),
                "phaseMarginDeg": round(pm_deg, 1),
            }

        return {
            "freqHz": f_list,
            "magDb": mag_db,
            "phaseDeg": phase_deg,
            "excitedSource": ac_v_sources[0].name if ac_v_sources else auto_ac_name,
            "metrics": ac_metrics,
        }


def cmath_phase(z: complex) -> float:
    return math.atan2(z.imag, z.real)


def _merge_vendor_lib(netlist_text: str, vendor_lib: str | None) -> str:
    if not vendor_lib or not vendor_lib.strip():
        return netlist_text
    # Keep only directive/model/subckt/continuation lines from external library cleanly prepended
    raw_lines = netlist_text.splitlines()
    title = raw_lines[0] if raw_lines else "* EasySim Circuit"
    body = "\n".join(raw_lines[1:]) if len(raw_lines) > 1 else ""
    lib_clean = "\n".join(
        ln for ln in vendor_lib.splitlines()
        if ln.strip() and ln.strip().split()[0].upper() not in (".END", ".TRAN", ".AC", ".OP")
    )
    return f"{title}\n* --- Vendor SPICE Library ---\n{lib_clean}\n{body}\n"


def run_spice_bundle(
    netlist_text: str,
    analyses: list[str] | None = None,
    probe_signal: str | None = None,
    step_cfg: dict[str, Any] | None = None,
    mc_runs: int = 0,
    backend: str = "auto",
    temp_c: float = 25.0,
    vendor_lib: str | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    merged_net = _merge_vendor_lib(netlist_text, vendor_lib)
    if backend == "ngspice":
        from engine.ngspice_bridge import run_ngspice_batch

        ng_res = run_ngspice_batch(merged_net, analyses=analyses)
        if ng_res is not None:
            ng_res["elapsedMs"] = round((time.perf_counter() - t0) * 1000.0, 2)
            return ng_res

    deck = parse_spice_netlist(merged_net)
    solver = MnaCircuitSolver(deck, temp_c=temp_c)
    req = {a.upper() for a in (analyses or ["OP", "TRAN", "AC"])}

    out: dict[str, Any] = {
        "title": deck.title,
        "elementCount": len(deck.elements),
        "nodeCount": len([n for n in solver.idx_to_node if not n.startswith("__")]),
        "tempC": round(float(temp_c), 2),
        "solverBackend": "easysim-mna",
    }

    if "OP" in req:
        op_res = solver.solve_dc()
        op_res.pop("x_vec", None)
        out["op"] = op_res

    if "TRAN" in req:
        out["tran"] = solver.solve_transient()

    if "AC" in req:
        out["ac"] = solver.solve_ac()

    # Parameter Sweep (.STEP or explicit step_cfg)
    s_cfg = step_cfg or deck.directives.get("step")
    if ("STEP" in req or step_cfg) and s_cfg:
        target_name = str(s_cfg.get("target", "")).upper()
        v_start = parse_eng(s_cfg.get("start", 1e3))
        v_stop = parse_eng(s_cfg.get("stop", 10e3))
        n_s = max(2, min(12, int(s_cfg.get("points", 5))))
        vals = np.linspace(v_start, v_stop, n_s)
        mode_s = str(s_cfg.get("domain", "TRAN")).upper()
        curves = []
        sig_key = probe_signal or ""
        for sv in vals:
            d_copy = copy.deepcopy(deck)
            matched = False
            for el in d_copy.elements:
                if el.name.upper() == target_name:
                    el.value = float(sv)
                    if el.source and el.kind in ("V", "I"):
                        el.source.dc = float(sv)
                    matched = True
            if not matched:
                break
            sub_solver = MnaCircuitSolver(d_copy)
            if mode_s == "AC":
                ac_r = sub_solver.solve_ac(points_per_dec=18)
                if not sig_key:
                    sig_key = next(iter(ac_r["magDb"].keys()), "")
                curves.append(
                    {
                        "paramValue": round(float(sv), 6),
                        "x": ac_r["freqHz"],
                        "y": ac_r["magDb"].get(sig_key, []),
                        "metric": ac_r["metrics"].get(sig_key, {}),
                    }
                )
            else:
                tr_r = sub_solver.solve_transient(max_points=220)
                if not sig_key:
                    sig_key = next(iter(tr_r["traces"].keys()), "")
                curves.append(
                    {
                        "paramValue": round(float(sv), 6),
                        "x": tr_r["timeS"],
                        "y": tr_r["traces"].get(sig_key, []),
                        "metric": tr_r["metrics"].get(sig_key, {}),
                    }
                )
        out["sweep"] = {
            "target": target_name,
            "domain": mode_s,
            "signal": sig_key,
            "curves": curves,
        }

    # Monte Carlo Tolerance Analysis
    n_mc = mc_runs or int(deck.directives.get("mc", {}).get("runs", 0))
    if ("MC" in req or mc_runs > 0) and n_mc >= 5:
        n_mc = min(80, max(10, n_mc))
        rng = np.random.default_rng(20261202)
        mc_domain = "AC" if ("AC" in req and "FILT" in deck.title.upper() or "AFE" in deck.title.upper()) else "TRAN"
        if "AC" in req and "TRAN" not in req:
            mc_domain = "AC"
        sig_key = probe_signal or ""
        all_y: list[list[float]] = []
        x_axis: list[float] = []
        kpi_samples: list[float] = []
        kpi_name = "bw3dbHz" if mc_domain == "AC" else "avgSteady"

        tol_elems = [(el, el.value) for el in deck.elements if el.tol > 0 and el.kind in ("R", "C", "L")]
        tr_cfg = deck.directives.get("tran", {})
        mc_dt = max(float(tr_cfg.get("tstep", 1e-5)), float(tr_cfg.get("tstop", 2e-3)) / 80.0)
        try:
            for _ in range(n_mc):
                for el, base_v in tol_elems:
                    sigma = el.tol / 3.0
                    factor = max(0.2, float(rng.normal(1.0, sigma)))
                    el.value = base_v * factor
                solver._rebuild_base()
                if mc_domain == "AC":
                    r_m = solver.solve_ac(points_per_dec=14)
                    if not sig_key:
                        sig_key = next(iter(r_m["magDb"].keys()), "")
                    x_axis = r_m["freqHz"]
                    y_v = r_m["magDb"].get(sig_key, [])
                    if y_v:
                        all_y.append(y_v)
                        kpi_samples.append(float(r_m["metrics"].get(sig_key, {}).get("bw3dbHz", 0.0)))
                else:
                    r_m = solver.solve_transient(tstep=mc_dt, max_points=110)
                    if not sig_key:
                        sig_key = next(iter(r_m["traces"].keys()), "")
                    x_axis = r_m["timeS"]
                    y_v = r_m["traces"].get(sig_key, [])
                    if y_v:
                        all_y.append(y_v)
                        kpi_samples.append(float(r_m["metrics"].get(sig_key, {}).get("avgSteady", 0.0)))
        finally:
            for el, base_v in tol_elems:
                el.value = base_v
            solver._rebuild_base()

        if all_y:
            min_len = min(len(row) for row in all_y)
            mat = np.array([row[:min_len] for row in all_y], dtype=np.float64)
            k_arr = np.array(kpi_samples, dtype=np.float64)
            counts, edges = np.histogram(k_arr, bins=min(12, max(6, n_mc // 4)))
            out["monteCarlo"] = {
                "runs": n_mc,
                "domain": mc_domain,
                "signal": sig_key,
                "x": x_axis[:min_len],
                "mean": [round(float(v), 5) for v in np.mean(mat, axis=0)],
                "minEnv": [round(float(v), 5) for v in np.min(mat, axis=0)],
                "maxEnv": [round(float(v), 5) for v in np.max(mat, axis=0)],
                "sampleCurves": [[round(float(v), 5) for v in row] for row in mat[: min(12, len(mat))]],
                "kpiName": kpi_name,
                "kpiMean": round(float(np.mean(k_arr)), 5),
                "kpiStd": round(float(np.std(k_arr)), 5),
                "kpiMin": round(float(np.min(k_arr)), 5),
                "kpiMax": round(float(np.max(k_arr)), 5),
                "kpiSamples": [round(float(v), 5) for v in k_arr],
                "histogram": [
                    {"binStart": round(float(edges[i]), 5), "binEnd": round(float(edges[i + 1]), 5), "count": int(counts[i])}
                    for i in range(len(counts))
                ],
            }

    out["elapsedMs"] = round((time.perf_counter() - t0) * 1000.0, 2)
    return out
