#!/usr/bin/env python3
"""
EasySim Persistent Local Model Vault (.easysim-cache/model_vault.json).
Persists user-imported vendor SPICE .SUBCKT/.MODEL decks, IBIS .ibs models,
Touchstone S-parameter metadata, and LCSC part bindings across workbench sessions.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
VAULT_FILE = REPO_ROOT / ".easysim-cache" / "model_vault.json"

SEED_VAULT_MODELS = [
    {
        "id": "seed-c209803",
        "lcsc": "C209803",
        "mpn": "TPS54302DDCR",
        "kind": "SPICE_MACRO",
        "filename": "tps54302_jlc_verified.lib",
        "summary": "12V/28V 3A Synchronous Buck DC-DC (400kHz, Ron=85m/45m, RthetaJA=58C/W)",
        "spiceText": "* Verified LCSC C209803 TPS54302DDCR Parameters",
        "createdAt": 1733000000,
    },
    {
        "id": "seed-c20917",
        "lcsc": "C20917",
        "mpn": "AO3400A",
        "kind": "SPICE_MODEL",
        "filename": "ao3400a_nmos.mod",
        "summary": "30V 5.7A N-Ch MOSFET (SOT-23, Vth=1.15V, Rdson=28mOhm)",
        "spiceText": ".MODEL AO3400A NMOS(LEVEL=1 VTO=1.15 KP=8.5 LAMBDA=0.02 RD=0.028)",
        "createdAt": 1733000001,
    },
]


def _read_vault() -> list[dict[str, Any]]:
    VAULT_FILE.parent.mkdir(parents=True, exist_ok=True)
    if not VAULT_FILE.is_file():
        VAULT_FILE.write_text(json.dumps(SEED_VAULT_MODELS, ensure_ascii=False, indent=2), encoding="utf-8")
        return list(SEED_VAULT_MODELS)
    try:
        data = json.loads(VAULT_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else list(SEED_VAULT_MODELS)
    except Exception:
        return list(SEED_VAULT_MODELS)


def _write_vault(items: list[dict[str, Any]]) -> None:
    VAULT_FILE.parent.mkdir(parents=True, exist_ok=True)
    VAULT_FILE.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def list_vault_models() -> list[dict[str, Any]]:
    return _read_vault()


def save_vault_model(entry: dict[str, Any]) -> dict[str, Any]:
    items = _read_vault()
    mid = str(entry.get("id") or f"mdl-{int(time.time() * 1000)}")
    rec = {
        "id": mid,
        "lcsc": str(entry.get("lcsc") or "").strip(),
        "mpn": str(entry.get("mpn") or entry.get("filename") or "CustomModel").strip(),
        "kind": str(entry.get("kind") or "SPICE_MODEL").strip(),
        "filename": str(entry.get("filename") or "custom.lib").strip(),
        "summary": str(entry.get("summary") or "用户导入模型").strip(),
        "spiceText": str(entry.get("spiceText") or ""),
        "createdAt": int(time.time()),
    }
    items = [it for it in items if it.get("id") != mid and not (rec["filename"] and it.get("filename") == rec["filename"] and it.get("kind") == rec["kind"])]
    items.insert(0, rec)
    _write_vault(items[:40])
    return rec


def delete_vault_model(model_id: str) -> list[dict[str, Any]]:
    items = [it for it in _read_vault() if it.get("id") != model_id]
    _write_vault(items)
    return items


def get_merged_vendor_spice_lib() -> str:
    blocks = [it.get("spiceText", "").strip() for it in _read_vault() if it.get("spiceText", "").strip() and not str(it.get("id", "")).startswith("seed-")]
    return "\n".join(blocks)
