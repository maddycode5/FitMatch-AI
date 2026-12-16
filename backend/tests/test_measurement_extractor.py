import sys
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.measurement_extractor import extract_measurements, parse_spoken_number


class TestMeasurementExtractor(unittest.TestCase):
    def test_parse_spoken_number_with_point_decimal(self):
        self.assertEqual(parse_spoken_number("ninety eight point five"), 98.5)
        self.assertEqual(parse_spoken_number("thirty two point two five"), 32.25)
        self.assertEqual(parse_spoken_number("one hundred seventy eight"), 178.0)

    def test_decimal_and_comma_clauses_do_not_split_numbers(self):
        result = extract_measurements("My chest is 98.5 cm, and my waist is 82.5 cm.")
        self.assertTrue(result["success"])
        self.assertEqual(len(result["measurements"]), 2)
        chest, waist = result["measurements"]
        self.assertEqual(chest["dimensionKey"], "chest_cm")
        self.assertEqual(chest["value_cm"], 98.5)
        self.assertEqual(waist["dimensionKey"], "waist_cm")
        self.assertEqual(waist["value_cm"], 82.5)

    def test_smart_inch_auto_detection_and_spoken_intent(self):
        inch_res = extract_measurements("waist is 32", default_dimension="waist_cm")
        self.assertTrue(inch_res["success"])
        self.assertEqual(inch_res["primaryMeasurement"]["unitSpoken"], "inches")
        self.assertEqual(inch_res["primaryMeasurement"]["value_cm"], 81.3)

        spoken_with_confirm_word = extract_measurements("yes chest is ninety eight")
        self.assertEqual(spoken_with_confirm_word["intent"], "measurement")
        self.assertEqual(spoken_with_confirm_word["primaryMeasurement"]["value_cm"], 98.0)

    def test_confirm_and_reject_intents(self):
        self.assertEqual(extract_measurements("Yes, confirm")["intent"], "confirm")
        self.assertEqual(extract_measurements("No, redo")["intent"], "reject")


if __name__ == "__main__":
    unittest.main()
