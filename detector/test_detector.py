#!/usr/bin/env python3
"""Synthetic tests: python3 -m unittest detector/test_detector.py
No camera, model download, or OpenCV needed (numpy only for decode)."""
import hashlib
import http.server
import os
import sys
import tempfile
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
        # ~2s of stable count at 5 fps before alerting (no flicker alerts).
        for _ in range(9):
            worker.process_detections(None, [dict(person[0])], 640, 480)
        self.assertNotIn("person_count_mismatch",
                         [e["alert_type"] for e in poster.events])
        worker.process_detections(None, [dict(person[0])], 640, 480)
        types = [e["alert_type"] for e in poster.events]
        self.assertIn("person_count_mismatch", types)

    def test_count_mismatch_expected_zero_is_real(self):
        poster = FakePoster()
        worker = det.CameraWorker(
            {"slot": 1, "name": "Camera 1"}, detector=None, poster=poster,
            fps=2, expected_people=0, count_enabled=True,
            stop_event=threading.Event())
        person = {"label": "person", "score": 0.9, "box": (100, 250, 180, 460)}
        for _ in range(4):
            worker.process_detections(None, [dict(person)], 640, 480)
        self.assertIn("person_count_mismatch",
                      [e["alert_type"] for e in poster.events])

    def test_heartbeat_reports_frames_persons_detection(self):
        poster = FakePoster()
        worker = det.CameraWorker(
            {"slot": 2, "name": "Camera 2"}, detector=None, poster=poster,
            fps=5, expected_people=None, count_enabled=False,
            stop_event=threading.Event())
        worker.state = "open"
        worker.process_detections(
            None, [{"label": "person", "score": 0.9,
                    "box": (100, 250, 180, 460)}], 640, 480)
        hb = worker.heartbeat()
        self.assertEqual(hb["slot"], 2)
        self.assertEqual(hb["frames_processed"], 1)
        self.assertEqual(hb["person_count"], 1)
        self.assertIsNotNone(hb["last_frame_at"])
        self.assertIsNotNone(hb["last_detection_at"])

    def test_failed_post_is_queued_and_retried_not_lost(self):
        class FlakyPoster:
            def __init__(self):
                self.events = []
                self.fail = True

            def post(self, event):
                if self.fail:
                    return None
                self.events.append(event)
                return {"ok": True}

        poster = FlakyPoster()
        worker = det.CameraWorker(
            {"slot": 1, "name": "Camera 1"}, detector=None, poster=poster,
            fps=5, expected_people=None, count_enabled=False,
            stop_event=threading.Event())
        phone = [{"label": "cell phone", "score": 0.9,
                  "box": (100, 250, 140, 320)}]
        worker.process_detections(None, [dict(phone[0])], 640, 480)
        self.assertEqual(poster.events, [])
        self.assertEqual(worker.heartbeat()["pending_events"], 1)
        poster.fail = False
        worker._last_flush_attempt = 0  # bypass the 10s retry throttle
        # Next frame flushes the queued alert even with nothing in view.
        worker.process_detections(None, [], 640, 480)
        self.assertEqual([e["alert_type"] for e in poster.events], ["phone"])
        self.assertEqual(worker.heartbeat()["pending_events"], 0)


class UrlTest(unittest.TestCase):
    def test_phone_root_and_snapshot_become_video(self):
        self.assertEqual(det.normalize_camera_url("http://192.168.1.50:8080"),
                         "http://192.168.1.50:8080/video")
        self.assertEqual(det.normalize_camera_url("http://192.168.1.50:8080/"),
                         "http://192.168.1.50:8080/video")
        self.assertEqual(
            det.normalize_camera_url("http://192.168.1.50:8080/shot.jpg"),
            "http://192.168.1.50:8080/video")
        self.assertEqual(
            det.normalize_camera_url("http://192.168.1.50:8080/video"),
            "http://192.168.1.50:8080/video")
        self.assertEqual(
            det.normalize_camera_url(
                "rtsp://admin:pw@192.168.1.64:554/Streaming/Channels/102"),
            "rtsp://admin:pw@192.168.1.64:554/Streaming/Channels/102")

    def test_mask_url_strips_credentials(self):
        masked = det.mask_url("rtsp://admin:secretpw@192.168.1.64:554/x")
        self.assertNotIn("secretpw", masked)
        self.assertIn("192.168.1.64:554", masked)


class ModelDownloadTest(unittest.TestCase):
    PAYLOAD = b"fake-onnx-model-" * 1000

    def _serve(self, payload):
        ranges = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                range_header = self.headers.get("Range")
                ranges.append(range_header)
                if range_header:
                    start = int(range_header.split("=")[1].split("-")[0])
                    body = payload[start:]
                    self.send_response(206)
                else:
                    body = payload
                    self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_address[1]}/m.onnx", ranges

    def test_download_resumes_partial_and_verifies(self):
        url, ranges = self._serve(self.PAYLOAD)
        digest = hashlib.sha256(self.PAYLOAD).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "models", "yolox_tiny.onnx")
            os.makedirs(os.path.dirname(path))
            with open(path + ".part", "wb") as fh:
                fh.write(self.PAYLOAD[:5000])
            det.download_model(path, url=url,
                               expected_size=len(self.PAYLOAD),
                               expected_sha256=digest)
            with open(path, "rb") as fh:
                self.assertEqual(fh.read(), self.PAYLOAD)
            self.assertEqual(ranges, ["bytes=5000-"])

    def test_download_rejects_checksum_mismatch(self):
        url, _ = self._serve(self.PAYLOAD)
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "yolox_tiny.onnx")
            with self.assertRaises(RuntimeError):
                det.download_model(path, url=url,
                                   expected_size=len(self.PAYLOAD),
                                   expected_sha256="0" * 64, attempts=1)
            self.assertFalse(os.path.exists(path))

    def test_check_environment_rejects_truncated_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "yolox_tiny.onnx")
            with open(path, "wb") as fh:
                fh.write(b"x" * 1024)
            env = det.check_environment(path)
            self.assertTrue(env["model_exists"])
            self.assertFalse(env["model_ok"])
            self.assertFalse(env["ready"])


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
