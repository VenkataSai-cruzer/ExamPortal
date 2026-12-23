#!/usr/bin/env python3
"""Synthetic tests: python3 -m unittest detector/test_detector.py
No camera, model download, or OpenCV needed (numpy only for decode)."""
import os
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import proctify_detector as det


class FakePoster:
    def __init__(self):
        self.events = []

    def post(self, event):
        self.events.append(event)
        return {"ok": True}


class ZonesAndTrackerTest(unittest.TestCase):
    def test_zones_for_feet(self):
        # Feet bottom-centre in door polygon (top-right).
        self.assertIn("door", det.zones_for_box((560, 60, 620, 180), 640, 480))
        # Feet in rows (lower half).
        self.assertIn("rows", det.zones_for_box((100, 250, 180, 460), 640, 480))

    def test_tracker_keeps_id_and_path(self):
        tracker = det.Tracker()
        first = tracker.update(
            [{"label": "person", "score": 0.9, "box": (100, 100, 160, 300)}], 640, 480)
        second = tracker.update(
            [{"label": "person", "score": 0.9, "box": (130, 100, 190, 300)}], 640, 480)
        self.assertEqual(first[0]["track_id"], second[0]["track_id"])
        self.assertGreater(tracker.tracks[first[0]["track_id"]]["path"], 0)

    def test_nms_removes_duplicate_person(self):
        kept = det.nms([
            {"label": "person", "score": 0.9, "box": (0, 0, 100, 200)},
            {"label": "person", "score": 0.8, "box": (5, 5, 105, 205)},
            {"label": "cell phone", "score": 0.7, "box": (10, 10, 40, 60)},
        ])
        self.assertEqual(len(kept), 2)


class RuleEngineTest(unittest.TestCase):
    def test_mock_walk_posts_phone_door_wandering(self):
        poster = FakePoster()
        det.run_mock(poster, seconds=0)
        types = [e["alert_type"] for e in poster.events]
        self.assertIn("phone", types)
        self.assertIn("standing_leaving", types)
        self.assertTrue(all(e["source"] == "native" for e in poster.events))

    def test_count_mismatch_needs_stable_count(self):
        poster = FakePoster()
        worker = det.CameraWorker(
            {"slot": 1, "name": "Camera 1"}, detector=None, poster=poster,
            fps=5, expected_people=2, count_enabled=True,
            stop_event=threading.Event())
        person = [{"label": "person", "score": 0.9, "box": (100, 250, 180, 460)}]
        for _ in range(3):
            worker.process_detections(None, [dict(person[0])], 640, 480)
        types = [e["alert_type"] for e in poster.events]
        self.assertIn("person_count_mismatch", types)


class DecodeTest(unittest.TestCase):
    def test_decode_synthetic_yolox_output(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("numpy not installed")
        rows = 52 * 52 + 26 * 26 + 13 * 13
        output = np.zeros((1, rows, 85), dtype=np.float32)
        # One strong person at grid (10, 20), stride 8 -> centre (84, 164).
        idx = 20 * 52 + 10
        output[0, idx, 0:4] = [0.5, 0.5, 2.0, 3.0]  # w=exp(2)*8, h=exp(3)*8
        output[0, idx, 4] = 0.95
        output[0, idx, 5 + det.CLASS_PERSON] = 0.95
        # One strong phone elsewhere.
        idx2 = 30 * 52 + 30
        output[0, idx2, 0:4] = [0.5, 0.5, 0.5, 1.0]
        output[0, idx2, 4] = 0.9
        output[0, idx2, 5 + det.CLASS_CELL_PHONE] = 0.9
        found = det.decode_yolox(output, 640, 480, ratio=416 / 640)
        labels = sorted(d["label"] for d in found)
        self.assertEqual(labels, ["cell phone", "person"])
        person = [d for d in found if d["label"] == "person"][0]
        self.assertGreater(person["score"], 0.85)
        self.assertLess(person["box"][0], person["box"][2])


if __name__ == "__main__":
    unittest.main()
