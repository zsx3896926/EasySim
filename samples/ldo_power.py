"""Print the DC power budget from the EasySim demo. Run python -m samples.ldo_power."""

from engine.presets import get_builtin_projects
from engine.spice_solver import run_spice_bundle


def main() -> None:
    project = next(p for p in get_builtin_projects() if p["id"] == "jlc-ldo-3v3-mcu")
    op = run_spice_bundle(project["spiceNetlist"], analyses=["OP"])["op"]
    if not op["converged"]:
        raise SystemExit("The DC operating point did not converge.")

    voltage = op["nodes"]
    power = op["componentPowerW"]
    supplied = -voltage["VIN"] * op["branchCurrents"]["V_IN"]
    print(f"Input       {voltage['VIN']:.2f} V   {supplied:.3f} W")
    print(f"Diode D1              {power['D1']:.3f} W")
    print(f"LDO U1                {power['X_U1']:.3f} W")
    print(f"Load         {voltage['VDD_3V3']:.2f} V   {power['R_U2']:.3f} W")
    print(f"LDO loss / load power = {power['X_U1'] / power['R_U2']:.2f}x")


if __name__ == "__main__":
    main()
