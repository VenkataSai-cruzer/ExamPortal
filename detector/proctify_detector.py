#!/usr/bin/env python3
"""Proctify native CCTV detector — no Docker.

Reads saved lab cameras (RTSP) or a phone IP-webcam (MJPEG over HTTP),
runs YOLOX-Tiny (Apache-2.0, COCO) through OpenCV DNN on CPU, tracks
people with simple centroid/IoU IDs, applies zone/count/movement rules,
and posts teacher-review alerts to Proctify's existing CCTV webhook.

Honest limits: YOLOX-Tiny is a small CPU model (COCO mAP ~32.8). Person
detection in a clear lab view is usable; a small phone at distance, under
a desk, or in poor light will often be missed, and occlusion merges
tracks. Alerts are evidence for a teacher to review, never proof and
never automatic punishment.

Config comes from --config-stdin (JSON written by the Proctify backend,
so camera passwords never sit in a file or process argument), a
--config file, or environment variables for standalone testing.
"""
import argparse
import base64
import hashlib
import json
import math
import os
import sys
import threading
import time
import urllib.request
import urllib.error

MODEL_URL = ("https://github.com/Megvii-BaseDetection/YOLOX/releases/"
             "download/0.1.1rc0/yolox_tiny.onnx")
MODEL_NAME = "yolox_tiny.onnx"
INPUT_SIZE = 416
# COCO class ids used by YOLOX.
CLASS_PERSON = 0
CLASS_CELL_PHONE = 67
LABELS = {CLASS_PERSON: "person", CLASS_CELL_PHONE: "cell phone"}

# Normalized zone polygons (x, y in 0..1), matching the Frigate presets.
ZONES = {
    "rows": [(0.05, 0.35), (0.95, 0.35), (0.95, 0.98), (0.05, 0.98)],
    "door": [(0.80, 0.05), (0.98, 0.05), (0.98, 0.45), (0.80, 0.45)],
    "teacher_desk": [(0.02, 0.05), (0.30, 0.05), (0.30, 0.35), (0.02, 0.35)],
    "full_room": [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
}


def log(*args):
    print("[detector]", *args, flush=True)


# ---------------------------------------------------------------- geometry
def point_in_polygon(point, polygon):
    x, y = point
    inside = False
    n = len(polygon)
    for i in range(n):
        x1, y1 = polygon[i]
        x2, y2 = polygon[(i + 1) % n]
        if (y1 > y) != (y2 > y):
            x_at_y = x1 + (y - y1) * (x2 - x1) / (y2 - y1)
            if x < x_at_y:
                inside = not inside
    return inside


def zones_for_box(box, frame_w, frame_h):
    """Zones containing the person's feet (bottom-centre of the box)."""
    x1, y1, x2, y2 = box
    feet = ((x1 + x2) / 2.0 / max(frame_w, 1), y2 / max(frame_h, 1))
    return [name for name, poly in ZONES.items()
            if name != "full_room" and point_in_polygon(feet, poly)]


def iou(a, b):
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def nms(detections, iou_threshold=0.45):
    """detections: list of dicts with box/score/label. Pure python."""
    kept = []
    for det in sorted(detections, key=lambda d: d["score"], reverse=True):
        if any(k["label"] == det["label"] and iou(k["box"], det["box"]) > iou_threshold
               for k in kept):
            continue
        kept.append(det)
    return kept


# ---------------------------------------------------------------- tracking
class Tracker:
    """Centroid + IoU tracker. IDs are per camera and only meaningful
    while the person stays visible; occlusion can merge/swap IDs."""

    def __init__(self, max_missed=15):
        self.tracks = {}
        self.next_id = 1
        self.max_missed = max_missed

    def update(self, detections, frame_w, frame_h, now=None):
        now = time.time() if now is None else now
        persons = [d for d in detections if d["label"] == "person"]
        unmatched = set(range(len(persons)))
        # Greedy match by IoU, then centroid distance.
        pairs = []
        for tid, track in self.tracks.items():
            for idx, det in enumerate(persons):
                score = iou(track["box"], det["box"])
                cx = (det["box"][0] + det["box"][2]) / 2
                cy = (det["box"][1] + det["box"][3]) / 2
                dist = math.hypot(cx - track["centroid"][0], cy - track["centroid"][1])
                pairs.append((score, -dist, tid, idx))
        pairs.sort(reverse=True)
        used_tracks = set()
        for score, neg_dist, tid, idx in pairs:
            if tid in used_tracks or idx not in unmatched:
                continue
            if score < 0.05 and -neg_dist > 0.25 * max(frame_w, frame_h):
                continue
            det = persons[idx]
            track = self.tracks[tid]
            cx = (det["box"][0] + det["box"][2]) / 2
            cy = (det["box"][1] + det["box"][3]) / 2
            step = math.hypot(cx - track["centroid"][0], cy - track["centroid"][1])
            track["path"] += step / max(frame_w, 1)
            track["box"] = det["box"]
            track["centroid"] = (cx, cy)
            track["score"] = det["score"]
            track["missed"] = 0
            track["last_seen"] = now
            det["track_id"] = tid
            used_tracks.add(tid)
            unmatched.discard(idx)
        for idx in unmatched:
            det = persons[idx]
            tid = self.next_id
            self.next_id += 1
            cx = (det["box"][0] + det["box"][2]) / 2
            cy = (det["box"][1] + det["box"][3]) / 2
            self.tracks[tid] = {
                "box": det["box"], "centroid": (cx, cy), "score": det["score"],
                "missed": 0, "first_seen": now, "last_seen": now, "path": 0.0,
                "zones_seen": set(), "alerted": {},
            }
            det["track_id"] = tid
        for tid in list(self.tracks):
            if tid not in used_tracks and all(
                    d.get("track_id") != tid for d in persons):
                self.tracks[tid]["missed"] += 1
                if self.tracks[tid]["missed"] > self.max_missed:
                    del self.tracks[tid]
        return persons


# ---------------------------------------------------------------- YOLOX
def decode_yolox(output, frame_w, frame_h, ratio, conf_threshold=0.35):
    """Decode raw YOLOX output (numpy array [N, 85] or [1, N, 85]).

    Only person + cell phone are returned. Coordinates are mapped back
    from the letterboxed 416x416 input to original frame pixels.
    """
    import numpy as np
    preds = np.asarray(output, dtype=np.float32)
    if preds.ndim == 3:
        preds = preds[0]
    grids = []
    strides = []
    for stride in (8, 16, 32):
        size = INPUT_SIZE // stride
        for gy in range(size):
            for gx in range(size):
                grids.append((gx, gy))
                strides.append(stride)
    grids = np.array(grids, dtype=np.float32)
    strides = np.array(strides, dtype=np.float32)
    if preds.shape[0] != grids.shape[0]:
        raise ValueError(
            f"Unexpected YOLOX output rows {preds.shape[0]}, expected {grids.shape[0]}")
    boxes_xy = (preds[:, :2] + grids) * strides[:, None]
    boxes_wh = np.exp(preds[:, 2:4]) * strides[:, None]
    objectness = preds[:, 4]
    detections = []
    for class_id, label in LABELS.items():
        scores = objectness * preds[:, 5 + class_id]
        for idx in np.where(scores >= conf_threshold)[0]:
            cx, cy = boxes_xy[idx]
            w, h = boxes_wh[idx]
            x1 = max(0.0, (cx - w / 2) / ratio)
            y1 = max(0.0, (cy - h / 2) / ratio)
            x2 = min(float(frame_w), (cx + w / 2) / ratio)
            y2 = min(float(frame_h), (cy + h / 2) / ratio)
            if x2 - x1 < 4 or y2 - y1 < 4:
                continue
            detections.append({
                "label": label, "score": float(scores[idx]),
                "box": (float(x1), float(y1), float(x2), float(y2)),
            })
    return nms(detections)


def letterbox(frame, size=INPUT_SIZE):
    import cv2
    import numpy as np
    h, w = frame.shape[:2]
    ratio = min(size / w, size / h)
    new_w, new_h = int(round(w * ratio)), int(round(h * ratio))
    resized = cv2.resize(frame, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    canvas = np.full((size, size, 3), 114, dtype=np.uint8)
    canvas[:new_h, :new_w] = resized
    return canvas, ratio


class YoloxDetector:
    def __init__(self, model_path, conf_threshold=0.35):
        import cv2
        if not os.path.exists(model_path):
            raise FileNotFoundError(
                f"Model not found: {model_path}. Run with --download-model first.")
        self.net = cv2.dnn.readNetFromONNX(model_path)
        self.net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
        self.net.setPreferableTarget(cv2.dnn.DNN_TARGET_CPU)
        self.conf = conf_threshold

    def detect(self, frame):
        import cv2
        import numpy as np
        h, w = frame.shape[:2]
        canvas, ratio = letterbox(frame)
        blob = cv2.dnn.blobFromImage(canvas, 1.0, (INPUT_SIZE, INPUT_SIZE),
                                     swapRB=False, crop=False)
        self.net.setInput(blob)
        output = self.net.forward()
        return decode_yolox(np.asarray(output), w, h, ratio, self.conf)


# ---------------------------------------------------------------- events
class EventPoster:
    def __init__(self, api_base, secret):
        self.api_base = (api_base or "http://127.0.0.1:3000").rstrip("/")
        self.secret = secret or ""

    def post(self, event):
        url = f"{self.api_base}/api/cctv/events/webhook"
        data = json.dumps(event).encode("utf-8")
        req = urllib.request.Request(
            url, data=data, method="POST",
            headers={"Content-Type": "application/json",
                     "x-cctv-secret": self.secret})
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return json.loads(resp.read().decode("utf-8") or "{}")
        except Exception as err:  # keep detecting; backend may restart
            log("event post failed:", err)
            return None

    def fetch_config(self):
        url = f"{self.api_base}/api/cctv/native/config"
        req = urllib.request.Request(url, headers={"x-cctv-secret": self.secret})
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return json.loads(resp.read().decode("utf-8") or "{}")
        except Exception:
            return {}


def snapshot_b64(frame):
    try:
        import cv2
        h, w = frame.shape[:2]
        if w > 640:
            frame = cv2.resize(frame, (640, int(h * 640 / w)))
        ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 70])
        if not ok:
            return None
        return base64.b64encode(buf.tobytes()).decode("ascii")
    except Exception:
        return None


class CameraWorker(threading.Thread):
    def __init__(self, camera, detector, poster, fps, expected_people,
                 count_enabled, stop_event):
        super().__init__(daemon=True, name=f"camera-{camera.get('slot')}")
        self.camera = camera
        self.detector = detector
        self.poster = poster
        self.fps = max(1, min(15, int(fps or 5)))
        self.expected_people = expected_people
        self.count_enabled = count_enabled
        self.stop_event = stop_event
        self.tracker = Tracker()
        self.last_alert = {}
        self.count_streak = 0
        self.last_count = None

    def _cooldown_ok(self, key, seconds):
        now = time.time()
        if now - self.last_alert.get(key, 0) < seconds:
            return False
        self.last_alert[key] = now
        return True

    def _send(self, frame, label, alert_type, score, zones, detail,
              person_count=None):
        event = {
            "source": "native",
            "id": f"native-{self.camera.get('slot')}-{alert_type}-{int(time.time() * 1000)}",
            "camera": self.camera.get("name") or f"Camera {self.camera.get('slot')}",
            "label": label,
            "alert_type": alert_type,
            "score": round(float(score), 3) if score is not None else None,
            "zones": zones,
            "detail": detail,
            "person_count": person_count,
        }
        snap = snapshot_b64(frame) if frame is not None else None
        if snap:
            event["snapshot_base64"] = snap
        log("alert", event["camera"], alert_type, detail)
        self.poster.post(event)

    def process_detections(self, frame, detections, frame_w, frame_h):
        """Rule engine, separated from capture so tests can drive it."""
        persons = self.tracker.update(detections, frame_w, frame_h)
        for det in detections:
            if det["label"] == "cell phone" and self._cooldown_ok("phone", 60):
                zones = zones_for_box(det["box"], frame_w, frame_h)
                self._send(frame, "cell phone", "phone", det["score"], zones,
                           "Phone detected by native detector — please review")
        for det in persons:
            tid = det.get("track_id")
            track = self.tracker.tracks.get(tid, {})
            zones = zones_for_box(det["box"], frame_w, frame_h)
            new_zones = [z for z in zones if z not in track.get("zones_seen", set())]
            if track:
                track.setdefault("zones_seen", set()).update(zones)
            if "door" in new_zones and self._cooldown_ok(f"door-{tid}", 60):
                self._send(frame, "person", "standing_leaving", det["score"],
                           zones, f"Person #{tid} entered door/exit zone — please review")
            if "teacher_desk" in new_zones and self._cooldown_ok(f"desk-{tid}", 60):
                self._send(frame, "person", "teacher_desk", det["score"],
                           zones, f"Person #{tid} at teacher-desk zone — please review")
            crossed = len(track.get("zones_seen", set()))
            if (crossed >= 3 or track.get("path", 0) >= 1.5) and \
                    self._cooldown_ok(f"wander-{tid}", 120):
                self._send(frame, "person", "wandering", det["score"],
                           sorted(track.get("zones_seen", set())),
                           f"Person #{tid} moving across zones — wandering proxy, please review")
        # Person-count mismatch: only when this camera is expected to see
        # everyone (single camera / full-room), and the count is stable.
        if self.count_enabled and self.expected_people:
            count = len(persons)
            self.count_streak = self.count_streak + 1 if count == self.last_count else 1
            self.last_count = count
            if (self.count_streak >= 3 and count != self.expected_people
                    and self._cooldown_ok("count", 60)):
                self._send(frame, "person_count_mismatch",
                           "person_count_mismatch", None, [],
                           f"Native detector saw {count} people, expected "
                           f"{self.expected_people} — please review",
                           person_count=count)
        return persons

    def run(self):
        import cv2
        url = self.camera["url"]
        interval = 1.0 / self.fps
        while not self.stop_event.is_set():
            cap = cv2.VideoCapture(url)
            # Keep latency low on MJPEG/RTSP; ignore if unsupported.
            try:
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            except Exception:
                pass
            if not cap.isOpened():
                log(self.camera.get("name"), "cannot open stream, retrying in 5s")
                cap.release()
                self.stop_event.wait(5)
                continue
            log(self.camera.get("name"), f"stream open, detecting at {self.fps} fps")
            last_process = 0.0
            while not self.stop_event.is_set():
                ok, frame = cap.read()
                if not ok or frame is None:
                    log(self.camera.get("name"), "stream lost, reconnecting")
                    break
                now = time.time()
                if now - last_process < interval:
                    continue
                last_process = now
                try:
                    detections = self.detector.detect(frame)
                    h, w = frame.shape[:2]
                    self.process_detections(frame, detections, w, h)
                except Exception as err:
                    log(self.camera.get("name"), "detection error:", err)
                    self.stop_event.wait(1)
            cap.release()


# ---------------------------------------------------------------- model
def default_model_path():
    env = os.environ.get("PROCTIFY_DETECTOR_MODEL")
    if env:
        return env
    return os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "models", MODEL_NAME)


def download_model(path=None):
    path = path or default_model_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if os.path.exists(path) and os.path.getsize(path) > 10 * 1024 * 1024:
        log("model already present:", path)
        return path
    log("downloading YOLOX-Tiny (Apache-2.0, ~20 MB) from", MODEL_URL)
    tmp = path + ".part"
    urllib.request.urlretrieve(MODEL_URL, tmp)
    size = os.path.getsize(tmp)
    if size < 10 * 1024 * 1024:
        os.unlink(tmp)
        raise RuntimeError(f"Downloaded model too small ({size} bytes); try again.")
    os.replace(tmp, path)
    digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
    log(f"model saved: {path} ({size} bytes, sha256 {digest})")
    return path


def check_environment(model_path=None):
    result = {"python": sys.version.split()[0], "model": model_path or default_model_path()}
    result["model_exists"] = os.path.exists(result["model"])
    try:
        import numpy
        result["numpy"] = numpy.__version__
    except Exception as err:
        result["numpy"] = None
        result["numpy_error"] = str(err)
    try:
        import cv2
        result["opencv"] = cv2.__version__
    except Exception as err:
        result["opencv"] = None
        result["opencv_error"] = str(err)
    result["ready"] = bool(result["model_exists"] and result["opencv"] and result["numpy"])
    return result


def run_mock(poster, seconds=0):
    """Synthetic person crossing zones + phone; proves the pipeline
    without a camera or model. Events are labelled native/mock detail."""
    worker = CameraWorker(
        {"slot": 1, "name": "Camera 1 (native mock)"}, detector=None,
        poster=poster, fps=5, expected_people=1, count_enabled=True,
        stop_event=threading.Event())
    started = time.time()
    step = 0
    # Gradual walk rows -> teacher desk -> door -> rows so one track ID
    # accumulates zones (wandering proxy); phone appears at teacher desk.
    waypoints = [(100, 300), (60, 20), (560, 40), (300, 300)]
    positions = []
    for i in range(len(waypoints)):
        x1, y1 = waypoints[i]
        x2, y2 = waypoints[(i + 1) % len(waypoints)]
        for t in range(6):
            positions.append((x1 + (x2 - x1) * t / 6, y1 + (y2 - y1) * t / 6))
    while True:
        x, y = positions[step % len(positions)]
        detections = [{"label": "person", "score": 0.9,
                       "box": (x, y, x + 60, y + 140)}]
        if step % len(positions) == 6:
            detections.append({"label": "cell phone", "score": 0.8,
                               "box": (x + 20, y + 60, x + 45, y + 95)})
        worker.process_detections(None, detections, 640, 480)
        step += 1
        if seconds and time.time() - started >= seconds:
            break
        if not seconds and step >= len(positions):
            break
        time.sleep(0.2)
    log("mock run complete")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Proctify native CCTV detector (no Docker)")
    parser.add_argument("--config", help="JSON config file")
    parser.add_argument("--config-stdin", action="store_true",
                        help="read JSON config from stdin (backend spawn)")
    parser.add_argument("--download-model", action="store_true")
    parser.add_argument("--check", action="store_true", help="print environment JSON and exit")
    parser.add_argument("--mock", action="store_true", help="synthetic detections, no camera/model")
    parser.add_argument("--mock-seconds", type=int, default=0)
    parser.add_argument("--model", default=None)
    parser.add_argument("--fps", type=int, default=None)
    parser.add_argument("--api", default=None)
    parser.add_argument("--secret", default=None)
    args = parser.parse_args(argv)

    config = {}
    if args.config_stdin:
        raw = sys.stdin.readline()
        config = json.loads(raw) if raw.strip() else {}
    elif args.config:
        with open(args.config, "r", encoding="utf-8") as fh:
            config = json.load(fh)

    model_path = args.model or config.get("model") or default_model_path()
    if args.download_model:
        download_model(model_path)
        return 0
    if args.check:
        print(json.dumps(check_environment(model_path)))
        return 0

    api = args.api or config.get("api") or os.environ.get(
        "PROCTIFY_API", "http://127.0.0.1:3000")
    secret = args.secret or config.get("secret") or os.environ.get(
        "PROCTIFY_CCTV_SECRET", "")
    poster = EventPoster(api, secret)
    if args.mock:
        run_mock(poster, args.mock_seconds)
        return 0

    cameras = config.get("cameras") or []
    if not cameras and os.environ.get("CAMERA1_URL"):
        cameras = [{"slot": 1, "name": "Camera 1", "url": os.environ["CAMERA1_URL"],
                    "zone_preset": "full_room"}]
    if not cameras:
        log("no cameras configured; save Camera 1/2 in Proctify CCTV first")
        return 2
    fps = args.fps or config.get("fps") or 5
    expected = config.get("expected_people")
    detector = YoloxDetector(model_path,
                             float(config.get("conf_threshold") or 0.35))
    stop_event = threading.Event()
    single = len(cameras) == 1
    workers = []
    for cam in cameras:
        count_enabled = single or cam.get("zone_preset") == "full_room"
        worker = CameraWorker(cam, detector, poster, fps, expected,
                              count_enabled, stop_event)
        worker.start()
        workers.append(worker)
    log(f"native detection running: {len(workers)} camera(s), {fps} fps, no Docker")
    try:
        while True:
            time.sleep(10)
            remote = poster.fetch_config()
            if remote:
                for worker in workers:
                    if remote.get("expected_people") is not None:
                        worker.expected_people = remote["expected_people"]
                    if remote.get("fps"):
                        worker.fps = max(1, min(15, int(remote["fps"])))
    except KeyboardInterrupt:
        stop_event.set()
    return 0


if __name__ == "__main__":
    sys.exit(main())
