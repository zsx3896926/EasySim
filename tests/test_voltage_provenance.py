import unittest
from unittest.mock import patch

from engine.consistency_checker import run_consistency_checks
from engine.power_network import solve_power_network


class VoltageProvenanceTests(unittest.TestCase):
    def test_spice_working_point_is_not_a_design_target(self):
        edge = {"des": "U1", "mpn": "TPS54302", "topology": "BUCK", "fromRail": "VIN", "fromV": 12,
                "toRail": "VOUT", "toV": 4.994, "toVSource": "op"}
        divider = {"topDes": "R1", "botDes": "R2", "topOhm": 100000, "botOhm": 19100}
        with patch("engine.power_network.find_feedback_divider", return_value=divider):
            for rail, target in (("VOUT", None), ("VOUT_5V0", 5.0)):
                with self.subTest(rail=rail):
                    pt = {"edges": [{**edge, "toRail": rail}], "rails": []}
                    network = solve_power_network({}, pt)
                    self.assertEqual(network["regulators"][0]["vDesignTarget"], target)
                    op = {"nodes": {rail: 4.9935}, "converged": True}
                    full = {"powerNetwork": network, "powerTree": pt, "spice": {"op": op}}
                    rows = run_consistency_checks(full)["findings"]
                    feedback = next(row for row in rows if row["id"] == "CONSIST-FB-SETPOINT")
                    self.assertIn("SPICE 工作点：4.994 V", feedback["evidence"])
                    self.assertIn("反馈分压计算：3.716 V", feedback["evidence"])
                    self.assertIn("设计目标：未声明" if target is None else "设计目标：5.000 V", feedback["evidence"])
                    op["converged"] = False
                    has_feedback = any(row["id"] == "CONSIST-FB-SETPOINT" for row in run_consistency_checks(full)["findings"])
                    self.assertEqual(has_feedback, target is not None)
