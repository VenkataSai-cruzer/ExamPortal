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
import collections
import hashlib
import json
import math
import os
import re
import signal
import ssl
import sys
import threading
import time
import urllib.parse
import urllib.request
import urllib.error

# Must be set before cv2 is imported (it is imported lazily below):
# RTSP over TCP (UDP drops/reorders on busy lab Wi-Fi and many cameras
# block it) and a 5s socket timeout so a wrong/changed camera IP fails
# fast and reconnects instead of hanging the worker thread forever.
os.environ.setdefault(
    "OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp|timeout;5000000")
# Windows consoles/pipes default to cp1252; a camera name or detail with
# a character outside it must never crash the detector while logging.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

MODEL_URL = ("https://github.com/Megvii-BaseDetection/YOLOX/releases/"
             "download/0.1.1rc0/yolox_tiny.onnx")
MODEL_NAME = "yolox_tiny.onnx"
# Exact upstream 0.1.1rc0 asset, verified 2026-12-24. A truncated or
# substituted download must be rejected, not crash-loop the detector.
MODEL_SIZE = 20219662
MODEL_SHA256 = ("427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb"
                "942bc1cc70b0f7")
# OpenCV/numpy wheels are published for these; 3.14+ may have no wheel
# yet and 3.9 is EOL, so setup/backend steer to 3.10-3.13 (prefer 3.12).
SUPPORTED_PYTHON = ((3, 10), (3, 13))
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


def mask_url(url):
    """URL safe for logs: credentials stripped."""
    try:
        parts = urllib.parse.urlsplit(str(url or ""))
        if parts.username or parts.password:
            host = parts.hostname or ""
            if parts.port:
                host = f"{host}:{parts.port}"
            parts = parts._replace(netloc=host)
        return urllib.parse.urlunsplit(parts)
    except Exception:
        return re.sub(r"://[^/@\s]+@", "://", str(url or ""))


def normalize_camera_url(url):
    """Phone IP-webcam root/snapshot URL -> MJPEG stream URL.

    IP Webcam serves its control page (HTML) at / and MJPEG at /video;
    OpenCV cannot decode the HTML page, which used to look like a dead
    camera. The backend already normalizes saved cameras; this covers
    standalone/env use and any path that slips through. RTSP and real
    stream paths are left untouched.
    """
    raw = str(url or "").strip()
    try:
        parts = urllib.parse.urlsplit(raw)
    except Exception:
        return raw
    if parts.scheme not in ("http", "https"):
        return raw
    path = parts.path or ""
    if path in ("", "/") or re.search(r"shot\.jpg|snapshot", path, re.I):
        return urllib.parse.urlunsplit(parts._replace(path="/video"))
    return raw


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
    # Clip before exp(): a corrupt/foreign model must not overflow to
    # inf/nan boxes that then poison tracking.
    boxes_wh = np.exp(np.clip(preds[:, 2:4], -10, 10)) * strides[:, None]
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
        # One Net shared by Camera 1+2 threads: cv2.dnn forward() is not
        # safe to call concurrently on the same Net.
        self._lock = threading.Lock()

    def detect(self, frame):
        import cv2
        import numpy as np
        h, w = frame.shape[:2]
        canvas, ratio = letterbox(frame)
        blob = cv2.dnn.blobFromImage(canvas, 1.0, (INPUT_SIZE, INPUT_SIZE),
                                     swapRB=False, crop=False)
        with self._lock:
            self.net.setInput(blob)
            output = self.net.forward()
        return decode_yolox(np.asarray(output), w, h, ratio, self.conf)


# ---------------------------------------------------------------- events
class EventPoster:
    def __init__(self, api_base, secret):
        self.api_base = (api_base or "http://127.0.0.1:3000").rstrip("/")
        self.secret = secret or ""
        # Proctify may serve HTTPS with a LAN self-signed cert. The
        # detector only ever talks to the backend that spawned it on
        # loopback, so skip verification for loopback HTTPS only —
        # never for a remote api base.
        self._ssl_context = None
        parts = urllib.parse.urlsplit(self.api_base)
        if parts.scheme == "https" and parts.hostname in (
                "127.0.0.1", "localhost", "::1"):
            self._ssl_context = ssl._create_unverified_context()
        self._config_failures = 0

    def _open(self, req):
        return urllib.request.urlopen(
            req, timeout=5, context=self._ssl_context)

    def post(self, event):
        url = f"{self.api_base}/api/cctv/events/webhook"
        data = json.dumps(event).encode("utf-8")
        req = urllib.request.Request(
            url, data=data, method="POST",
            headers={"Content-Type": "application/json",
                     "x-cctv-secret": self.secret})
        try:
            with self._open(req) as resp:
                return json.loads(resp.read().decode("utf-8") or "{}")
        except Exception as err:  # keep detecting; caller queues a retry
            log("event post failed (will retry):", err)
            return None

    def fetch_config(self):
        url = f"{self.api_base}/api/cctv/native/config"
        req = urllib.request.Request(url, headers={"x-cctv-secret": self.secret})
        try:
            with self._open(req) as resp:
                self._config_failures = 0
                return json.loads(resp.read().decode("utf-8") or "{}")
        except Exception as err:
            self._config_failures += 1
            if self._config_failures in (1, 6, 30):
                log("config poll failed (backend restarting?):", err)
            return {}


def snapshot_b64(frame, detections=None):
    try:
        import cv2
        frame = frame.copy()
        # Draw boxes so the teacher sees what triggered the alert.
        for det in detections or []:
            x1, y1, x2, y2 = (int(v) for v in det["box"])
            colour = (0, 0, 255) if det["label"] == "cell phone" else (0, 200, 0)
            cv2.rectangle(frame, (x1, y1), (x2, y2), colour, 2)
            cv2.putText(frame, f"{det['label']} {det['score']:.2f}",
                        (x1, max(14, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX,
                        0.5, colour, 1, cv2.LINE_AA)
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
        # Health, surfaced to the CCTV page via heartbeat lines so
        # "process running" is never mistaken for "frames flowing".
        self.state = "starting"  # starting|connecting|open|reconnecting|error
        self.frames_processed = 0
        self.last_frame_at = None
        self.last_detection_at = None
        self.person_count = 0
        self.phone_count = 0
        self.reconnects = 0
        self.last_error = None
        self._frame_times = collections.deque(maxlen=50)
        self._pending = []  # events whose POST failed; retried, capped
        self._last_flush_attempt = 0.0

    def heartbeat(self):
        now = time.time()
        recent = [t for t in self._frame_times if now - t <= 5]
        if len(recent) >= 2 and recent[-1] > recent[0]:
            fps_actual = round((len(recent) - 1) / (recent[-1] - recent[0]), 1)
        else:
            fps_actual = 0
        return {
            "slot": self.camera.get("slot"),
            "name": self.camera.get("name"),
            "state": self.state,
            "frames_processed": self.frames_processed,
            "fps_actual": fps_actual,
            "fps_target": self.fps,
            "person_count": self.person_count,
            "phone_count": self.phone_count,
            "last_frame_at": self.last_frame_at,
            "last_detection_at": self.last_detection_at,
            "reconnects": self.reconnects,
            "pending_events": len(self._pending),
            "last_error": self.last_error,
            "at": now,
        }

    def _cooldown_ready(self, key, seconds):
        return time.time() - self.last_alert.get(key, 0) >= seconds

    def _cooldown_mark(self, key):
        self.last_alert[key] = time.time()

    # Back-compat name: checks AND marks (used only where the caller
    # sends immediately after).
    def _cooldown_ok(self, key, seconds):
        if not self._cooldown_ready(key, seconds):
            return False
        self._cooldown_mark(key)
        return True

    def _flush_pending(self):
        # Throttled: a dead backend must not stall frame processing
        # with a 5s POST timeout on every frame.
        if not self._pending or time.time() - self._last_flush_attempt < 10:
            return
        self._last_flush_attempt = time.time()
        while self._pending:
            event = self._pending[0]
            if self.poster.post(event) is None:
                return
            self._pending.pop(0)
            log("alert delivered after retry", event["camera"],
                event["alert_type"])

    def _send(self, frame, label, alert_type, score, zones, detail,
              person_count=None, detections=None):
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
        snap = snapshot_b64(frame, detections) if frame is not None else None
        if snap:
            event["snapshot_base64"] = snap
        log("alert", event["camera"], alert_type, detail)
        if self.poster.post(event) is None:
            # Backend may be restarting: queue (bounded) instead of
            # losing the alert and suppressing it via cooldown.
            if len(self._pending) < 20:
                self._pending.append(event)
            else:
                log("alert queue full, dropping", alert_type)
            return False
        return True

    def process_detections(self, frame, detections, frame_w, frame_h):
        """Rule engine, separated from capture so tests can drive it."""
        self._flush_pending()
        now = time.time()
        self.frames_processed += 1
        self.last_frame_at = now
        self._frame_times.append(now)
        persons = self.tracker.update(detections, frame_w, frame_h)
        self.person_count = len(persons)
        self.phone_count = sum(1 for d in detections
                                if d["label"] == "cell phone")
        if persons or self.phone_count:
            self.last_detection_at = now
        for det in detections:
            if det["label"] == "cell phone" and self._cooldown_ready("phone", 60):
                self._cooldown_mark("phone")
                zones = zones_for_box(det["box"], frame_w, frame_h)
                self._send(frame, "cell phone", "phone", det["score"], zones,
                           "Phone detected by native detector — please review",
                           detections=detections)
        for det in persons:
            tid = det.get("track_id")
            track = self.tracker.tracks.get(tid, {})
            zones = zones_for_box(det["box"], frame_w, frame_h)
            new_zones = [z for z in zones if z not in track.get("zones_seen", set())]
            if track:
                track.setdefault("zones_seen", set()).update(zones)
            if "door" in new_zones and self._cooldown_ready(f"door-{tid}", 60):
                self._cooldown_mark(f"door-{tid}")
                self._send(frame, "person", "standing_leaving", det["score"],
                           zones, f"Person #{tid} entered door/exit zone — please review",
                           detections=detections)
            if "teacher_desk" in new_zones and self._cooldown_ready(f"desk-{tid}", 60):
                self._cooldown_mark(f"desk-{tid}")
                self._send(frame, "person", "teacher_desk", det["score"],
                           zones, f"Person #{tid} at teacher-desk zone — please review",
                           detections=detections)
            crossed = len(track.get("zones_seen", set()))
            if (crossed >= 3 or track.get("path", 0) >= 1.5) and \
                    self._cooldown_ready(f"wander-{tid}", 120):
                self._cooldown_mark(f"wander-{tid}")
                self._send(frame, "person", "wandering", det["score"],
                           sorted(track.get("zones_seen", set())),
                           f"Person #{tid} moving across zones — wandering proxy, please review",
                           detections=detections)
        # Person-count mismatch: only when this camera is expected to see
        # everyone (single camera / full-room), and the count is stable
        # for ~2 seconds (a single flickered frame must not alert).
        # expected_people == 0 is a real expectation, not "disabled".
        if self.count_enabled and self.expected_people is not None:
            count = len(persons)
            self.count_streak = self.count_streak + 1 if count == self.last_count else 1
            self.last_count = count
            stable_frames = max(3, self.fps * 2)
            if (self.count_streak >= stable_frames
                    and count != self.expected_people
                    and self._cooldown_ready("count", 60)):
                self._cooldown_mark("count")
                self._send(frame, "person_count_mismatch",
                           "person_count_mismatch", None, [],
                           f"Native detector saw {count} people, expected "
                           f"{self.expected_people} — please review",
                           person_count=count, detections=detections)
        return persons

    def run(self):
        import cv2
        url = normalize_camera_url(self.camera["url"])
        name = self.camera.get("name")
        backoff = 1.0
        while not self.stop_event.is_set():
            self.state = "connecting"
            cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
            # Keep latency low and fail fast on a wrong/changed IP;
            # ignore props a backend does not support.
            for prop, value in (
                    (getattr(cv2, "CAP_PROP_BUFFERSIZE", None), 1),
                    (getattr(cv2, "CAP_PROP_OPEN_TIMEOUT_MSEC", None), 5000),
                    (getattr(cv2, "CAP_PROP_READ_TIMEOUT_MSEC", None), 5000)):
                if prop is not None:
                    try:
                        cap.set(prop, value)
                    except Exception:
                        pass
            if not cap.isOpened():
                self.state = "reconnecting"
                self.reconnects += 1
                self.last_error = (
                    f"cannot open {mask_url(url)} — check the camera/phone "
                    "is streaming, same Wi-Fi/LAN, IP has not changed "
                    "(hotspot IPs change), and Windows Firewall allows "
                    "python.exe on Private networks")
                log(name, self.last_error, f"(retry in {backoff:.0f}s)")
                cap.release()
                self.stop_event.wait(backoff)
                backoff = min(backoff * 2, 15)
                continue
            log(name, f"stream open ({mask_url(url)}), detecting at {self.fps} fps")
            self.state = "open"
            self.last_error = None
            frames_this_open = 0
            last_process = 0.0
            consecutive_errors = 0
            while not self.stop_event.is_set():
                # grab() pulls the next frame without full decode where
                # the backend supports it; retrieve() decodes only the
                # frames we actually run detection on, instead of
                # decoding a 30 fps MJPEG stream to use 5 fps of it.
                if not cap.grab():
                    break
                now = time.time()
                if now - last_process < 1.0 / self.fps:
                    continue
                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    break
                last_process = now
                try:
                    detections = self.detector.detect(frame)
                    h, w = frame.shape[:2]
                    self.process_detections(frame, detections, w, h)
                    frames_this_open += 1
                    consecutive_errors = 0
                    if frames_this_open >= 10:
                        backoff = 1.0
                except Exception as err:
                    consecutive_errors += 1
                    self.state = "error"
                    self.last_error = f"detection error: {err}"
                    if consecutive_errors in (1, 5, 25):
                        log(name, self.last_error)
                    self.stop_event.wait(1)
            cap.release()
            if self.stop_event.is_set():
                break
            self.state = "reconnecting"
            self.reconnects += 1
            self.last_error = "stream lost — reconnecting"
            log(name, f"stream lost, reconnecting in {backoff:.0f}s")
            self.stop_event.wait(backoff)
            backoff = min(backoff * 2, 15)
        self.state = "stopped"


# ---------------------------------------------------------------- model
def default_model_path():
    env = os.environ.get("PROCTIFY_DETECTOR_MODEL")
    if env:
        return env
    return os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "models", MODEL_NAME)


def _sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_model_file(path, expected_size=MODEL_SIZE,
                      expected_sha256=MODEL_SHA256):
    """True only for the exact pinned model file."""
    try:
        if os.path.getsize(path) != expected_size:
            return False
    except OSError:
        return False
    return _sha256_file(path) == expected_sha256


def download_model(path=None, url=MODEL_URL, expected_size=MODEL_SIZE,
                   expected_sha256=MODEL_SHA256, attempts=3):
    path = path or default_model_path()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    if os.path.exists(path):
        if verify_model_file(path, expected_size, expected_sha256):
            log("model already present and verified:", path)
            return path
        log("existing model file is corrupt/incomplete; re-downloading:", path)
    tmp = path + ".part"
    last_error = None
    for attempt in range(1, attempts + 1):
        try:
            have = os.path.getsize(tmp) if os.path.exists(tmp) else 0
            if have > expected_size:
                os.unlink(tmp)
                have = 0
            if have < expected_size:
                headers = {"User-Agent": "Proctify-detector-setup"}
                if have:
                    headers["Range"] = f"bytes={have}-"
                    log(f"resuming model download at {have}/{expected_size} bytes")
                else:
                    log("downloading YOLOX-Tiny (Apache-2.0, ~20 MB) from", url)
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=30) as resp:
                    # 206 = range honoured; 200 = server ignored it and
                    # is sending the whole file, so start over.
                    append = have > 0 and getattr(resp, "status", 200) == 206
                    mode = "ab" if append else "wb"
                    written = have if append else 0
                    next_log = written + 5 * 1024 * 1024
                    with open(tmp, mode) as fh:
                        while True:
                            chunk = resp.read(256 * 1024)
                            if not chunk:
                                break
                            fh.write(chunk)
                            written += len(chunk)
                            if written >= next_log:
                                log(f"model download {written}/{expected_size} bytes")
                                next_log += 5 * 1024 * 1024
            size = os.path.getsize(tmp)
            if size != expected_size:
                raise RuntimeError(
                    f"model download incomplete ({size}/{expected_size} bytes)")
            digest = _sha256_file(tmp)
            if digest != expected_sha256:
                os.unlink(tmp)
                raise RuntimeError(
                    "model checksum mismatch (download corrupted or "
                    f"substituted): sha256 {digest}")
            os.replace(tmp, path)
            log(f"model saved and verified: {path} ({size} bytes, "
                f"sha256 {digest})")
            return path
        except Exception as err:
            last_error = err
            log(f"model download attempt {attempt}/{attempts} failed:", err)
            if attempt < attempts:
                time.sleep(min(2 ** attempt, 10))
    raise RuntimeError(
        f"Could not download the detection model from {url}: {last_error}. "
        "Check the internet connection and re-run setup; a partial "
        "download is kept and resumed.")


def check_environment(model_path=None, load_model=False):
    model = model_path or default_model_path()
    version = sys.version_info[:2]
    result = {
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "python_supported": SUPPORTED_PYTHON[0] <= version <= SUPPORTED_PYTHON[1],
        "model": model,
        "model_exists": os.path.exists(model),
        "model_size": os.path.getsize(model) if os.path.exists(model) else 0,
    }
    # A present-but-truncated model used to report ready, then the
    # detector crash-looped on start. Verify the pinned hash (20 MB,
    # ~50 ms) so "ready" means the model will actually load.
    result["model_ok"] = bool(
        result["model_exists"] and verify_model_file(model))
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
    if load_model and result["model_ok"] and result["opencv"]:
        try:
            YoloxDetector(model)
            result["model_loads"] = True
        except Exception as err:
            result["model_loads"] = False
            result["model_load_error"] = str(err)
    result["ready"] = bool(
        result["python_supported"] and result["model_ok"]
        and result["opencv"] and result["numpy"]
        and result.get("model_loads", True))
    return result


def emit_heartbeat(worker):
    log("heartbeat", json.dumps(worker.heartbeat()))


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
        worker.state = "open"
        worker.process_detections(None, detections, 640, 480)
        if step % 5 == 0:
            emit_heartbeat(worker)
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
    parser.add_argument("--load-model", action="store_true",
                        help="with --check, also prove the model loads in OpenCV DNN")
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
        if not raw.strip():
            log("no config received on stdin; the backend must write one "
                "JSON line (cameras/api/secret) when spawning the detector")
            return 2
        try:
            config = json.loads(raw)
        except Exception as err:
            log("invalid JSON config on stdin:", err)
            return 2
    elif args.config:
        with open(args.config, "r", encoding="utf-8") as fh:
            config = json.load(fh)

    model_path = args.model or config.get("model") or default_model_path()
    if args.download_model:
        try:
            download_model(model_path)
        except Exception as err:
            log("model download failed:", err)
            return 1
        return 0
    if args.check:
        env = check_environment(model_path, load_model=args.load_model)
        print(json.dumps(env))
        # Non-zero when not ready so setup scripts cannot print
        # "ready" over a broken install; JSON is still printed.
        return 0 if env["ready"] else 3

    api = args.api or config.get("api") or os.environ.get(
        "PROCTIFY_API", "http://127.0.0.1:3000")
    secret = args.secret or config.get("secret") or os.environ.get(
        "PROCTIFY_CCTV_SECRET", "")
    poster = EventPoster(api, secret)
    if args.mock:
        run_mock(poster, args.mock_seconds)
        return 0

    cameras = [c for c in (config.get("cameras") or []) if c.get("url")]
    if not cameras and os.environ.get("CAMERA1_URL"):
        cameras = [{"slot": 1, "name": "Camera 1", "url": os.environ["CAMERA1_URL"],
                    "zone_preset": "full_room"}]
    if not cameras:
        log("no cameras configured; save Camera 1/2 in Proctify CCTV first")
        return 2
    fps = args.fps or config.get("fps") or 5
    expected = config.get("expected_people")
    try:
        detector = YoloxDetector(model_path,
                                 float(config.get("conf_threshold") or 0.35))
    except Exception as err:
        log("could not load detection model:", err,
            "— re-run scripts/setup-native-detection once")
        return 1
    stop_event = threading.Event()

    def _stop(signum, frame):
        stop_event.set()
    for sig in ("SIGTERM", "SIGINT", "SIGBREAK"):
        if hasattr(signal, sig):
            try:
                signal.signal(getattr(signal, sig), _stop)
            except Exception:
                pass
    single = len(cameras) == 1
    workers = []
    for cam in cameras:
        count_enabled = single or cam.get("zone_preset") == "full_room"
        worker = CameraWorker(cam, detector, poster, fps, expected,
                              count_enabled, stop_event)
        worker.start()
        workers.append(worker)
    log(f"native detection running: {len(workers)} camera(s), {fps} fps, no Docker")
    last_config_poll = 0.0
    try:
        while not stop_event.is_set():
            for worker in workers:
                emit_heartbeat(worker)
            if time.time() - last_config_poll >= 10:
                last_config_poll = time.time()
                remote = poster.fetch_config()
                if remote:
                    for worker in workers:
                        worker.expected_people = remote.get("expected_people")
                        if remote.get("fps"):
                            worker.fps = max(1, min(15, int(remote["fps"])))
            if not any(w.is_alive() for w in workers):
                log("all camera workers stopped unexpectedly")
                return 1
            stop_event.wait(2)
    except KeyboardInterrupt:
        stop_event.set()
    # Join camera workers before interpreter shutdown: daemon threads
    # still inside OpenCV native calls during exit abort the process
    # (SIGABRT) instead of stopping cleanly.
    for worker in workers:
        worker.join(timeout=3)
    log("native detection stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
