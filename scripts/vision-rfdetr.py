# The camera trial's stronger engine: RF-DETR (Apache 2.0) on this computer, the role a
# small computer at the bar would play. The trial page sends it one JPEG frame at a time
# and gets back the people, glasses, tables, chairs and pets in it. Listens on 127.0.0.1 only:
# frames never leave the machine.
#
# Faces: only people who registered their own face (Cilësimet → Fytyrat e njohura) get a name.
# Every other face is compared and dropped in the same request; nothing about it is kept.
# Registered faces are 128 numbers per photo in vision-data.nosync/faces.json, on this Mac.
#
#   python3.12 -m venv .vision-env && .vision-env/bin/pip install rfdetr
#   .vision-env/bin/python scripts/vision-rfdetr.py
import io, json, os, pathlib, re, threading, time, urllib.request, warnings
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlsplit, parse_qs

warnings.filterwarnings("ignore")
import cv2, numpy as np
from PIL import Image
from rfdetr import RFDETRMedium

# All 80 everyday things RF-DETR knows (person, chair, cup, phone, laptop, car, …) by COCO id;
# the page decides which of them matter to a table.
from rfdetr.assets.coco_classes import COCO_CLASSES
LABELS = COCO_LABELS = dict(COCO_CLASSES)
ORIGINS = {"http://127.0.0.1:5185", "http://localhost:5185"}
PORT = 5186

DATA = pathlib.Path(__file__).resolve().parent.parent / "vision-data.nosync"
# The bar's own model, written by vision-train.py only when it beat this one on the bar's frames;
# delete the file to go back. Its classes are numbered 0.. in its own order, not by COCO id.
TRAINED = DATA / "model.pth"
if TRAINED.exists():
    model = RFDETRMedium.from_checkpoint(TRAINED)
    LABELS = dict(enumerate(model.class_names))
else:
    model = RFDETRMedium(resolution=704)  # vs default 576: +7 pts glasses/bottles, +3 chairs on bar photos, ~80 ms
model.predict(Image.new("RGB", (640, 480)), threshold=0.5)  # warm up before the first real frame

# YuNet finds faces (MIT), SFace turns one into 128 numbers (Apache 2.0); both OpenCV Zoo.
FACES = DATA / "faces.json"
SAME_FACE = 0.40  # SFace cosine; OpenCV suggests 0.363, a little stricter so nobody is named wrongly
def fetch(name, repo):
    path = DATA / "models" / name
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(f"https://huggingface.co/opencv/{repo}/resolve/main/{name}", path)
    return str(path)
finder = cv2.FaceDetectorYN.create(fetch("face_detection_yunet_2023mar.onnx", "face_detection_yunet"), "", (320, 320), 0.8)
reader = cv2.FaceRecognizerSF.create(fetch("face_recognition_sface_2021dec.onnx", "face_recognition_sface"), "")
# Person re-identification (OpenCV zoo, youtu re-id): one unit vector per person crop, ~35 ms.
# Returns are matched on it by the service; nothing is stored beyond the day's tracks.
reid = cv2.dnn.readNet(fetch("person_reid_youtu_2021nov.onnx", "person_reid_youtureid"))
REID_MEAN, REID_STD = np.array((0.485, 0.456, 0.406)), np.array((0.229, 0.224, 0.225))
def look_of(rgb):
    img = cv2.resize(rgb, (128, 256), interpolation=cv2.INTER_AREA)
    reid.setInput(cv2.dnn.blobFromImage(((img / 255.0 - REID_MEAN) / REID_STD).astype(np.float32)))
    v = reid.forward().reshape(-1)
    return (v / (np.linalg.norm(v) or 1)).round(4).tolist()
try:
    known = {n: [np.array(f, dtype=np.float32) for f in fs] for n, fs in json.loads(FACES.read_text()).items()}
except (FileNotFoundError, ValueError):
    known = {}
def save_faces():
    FACES.write_text(json.dumps({n: [f.round(5).tolist() for f in fs] for n, fs in known.items()}))
def faces_in(bgr):
    finder.setInputSize((bgr.shape[1], bgr.shape[0]))
    found = finder.detect(bgr)[1]
    return [] if found is None else [(f[:4], reader.feature(reader.alignCrop(bgr, f))) for f in found]
def name_of(feature):
    ranked = []
    for name, feats in known.items():
        score = max(reader.match(feature, f.reshape(1, -1), cv2.FaceRecognizerSF_FR_COSINE) for f in feats)
        ranked.append((score, name))
    ranked.sort(reverse=True)
    if not ranked or ranked[0][0] < SAME_FACE:
        return None
    # Two enrolled colleagues can look alike. Require a clear gap from the next identity;
    # the tracker also requires the same face result in two consecutive observations.
    if len(ranked) > 1 and ranked[0][0] - ranked[1][0] < 0.05:
        return None
    return ranked[0][1]


# Network (IP) cameras. Their RTSP addresses, passwords included, are typed on the page on this Mac and
# kept in vision-data.nosync/camera.txt (owner-only), one per line: line 1 is camera 1. A thread per
# camera reads it nonstop and keeps only the newest frame, so the page never analyses one that sat in
# a buffer; a dropped stream is retried.
CAMERA = DATA / "camera.txt"
MAX_CAMERAS = 8
cameras = (CAMERA.read_text().splitlines() if CAMERA.exists() else [])[:MAX_CAMERAS]
latest = {}  # camera index → (time, BGR frame)
saved = [0] * MAX_CAMERAS  # bumped on every save: saving the same address again retries at once
os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")  # TCP: no torn frames over Wi-Fi
def address(i):
    return cameras[i].strip() if i < len(cameras) else ""
def watch(i):
    wait = 3
    while True:
        url = address(i); turn = (url, saved[i])
        if not url:
            time.sleep(1); wait = 3; continue
        # "0": a USB camera. FFmpeg opens one stream at a time, so an unreachable camera may hold the
        # others back at most 15 s per try (a P2P tunnel can take 10 s to open), not FFmpeg's default 30 s.
        cap = cv2.VideoCapture(int(url), cv2.CAP_AVFOUNDATION) if url.isdigit() else \
            cv2.VideoCapture(url, cv2.CAP_FFMPEG, [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 15000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 15000])
        while turn == (address(i), saved[i]):
            ok, frame = cap.read()
            if not ok: break
            latest[i] = (time.time(), frame); wait = 3
        cap.release(); latest.pop(i, None)
        # A wrong password retried every 3 s gets this Mac locked out (Hikvision, Dahua):
        # keep doubling the pause up to 2 minutes until a frame arrives or the address changes.
        for _ in range(wait):
            if turn != (address(i), saved[i]): break
            time.sleep(1)
        wait = min(wait * 2, 120)
for i in range(MAX_CAMERAS):
    threading.Thread(target=watch, args=(i,), daemon=True).start()
def camera_frame(i=0):
    item = latest.get(i)  # one read: the thread may clear it meanwhile
    if item is None or time.time() - item[0] > 3: return None
    frame = item[1]; scale = min(1, 960 / frame.shape[1])
    if scale < 1: frame = cv2.resize(frame, (round(frame.shape[1] * scale), round(frame.shape[0] * scale)), interpolation=cv2.INTER_AREA)
    return cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])[1].tobytes()
def camera_states():
    fresh = lambda i: (item := latest.get(i)) is not None and time.time() - item[0] <= 3  # no JPEG work: health must answer fast
    states = ["none" if not address(i) else "live" if fresh(i) else "connecting" for i in range(MAX_CAMERAS)]
    while states and states[-1] == "none": states.pop()
    return states
def camera_index(query):
    try: i = int(parse_qs(query).get("cam", ["0"])[0])
    except ValueError: return None
    return i if 0 <= i < MAX_CAMERAS else None


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body=None):
        self.send_response(code)
        origin = self.headers.get("Origin")
        if origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Vary", "Origin")
        data = json.dumps(body).encode() if body is not None else b""
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(204)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/health":
            states = camera_states()
            return self.reply(200, {"model": "RF-DETR Medium · i trajnuar për lokalin" if LABELS is not COCO_LABELS else "RF-DETR Medium 704",
                                    "ip": "live" if "live" in states else "connecting" if states else "none", "cameras": states})
        if url.path == "/ip/frame":
            i = camera_index(url.query)
            jpeg = None if i is None else camera_frame(i)
            if jpeg is None:
                return self.reply(503, {"error": "Kamera IP nuk po jep pamje." if i is not None and address(i) else "Asnjë kamerë IP e ruajtur."})
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg"); self.send_header("Content-Length", str(len(jpeg)))
            self.end_headers(); return self.wfile.write(jpeg)
        if url.path == "/faces":
            return self.reply(200, {"names": {n: len(fs) for n, fs in known.items()}})
        self.reply(404, {"error": "not found"})

    def do_DELETE(self):
        url = urlsplit(self.path); name = parse_qs(url.query).get("name", [""])[0]
        if url.path != "/faces" or name not in known:
            return self.reply(404, {"error": "not found"})
        with inference:
            del known[name]; save_faces()
        self.reply(200, {"names": {n: len(fs) for n, fs in known.items()}})

    def image(self):
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= 4_000_000:
            return None
        try:
            return Image.open(io.BytesIO(self.rfile.read(size))).convert("RGB")
        except Exception:
            return None

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path == "/faces":
            return self.enrol(parse_qs(url.query).get("name", [""])[0].strip())
        if url.path == "/ip/camera":
            return self.set_camera(camera_index(url.query))
        if url.path != "/detect":
            return self.reply(404, {"error": "not found"})
        image = self.image()
        if image is None:
            return self.reply(400, {"error": "not an image"})
        W, H = image.size
        started = time.perf_counter()
        with inference:
            found = model.predict(image, threshold=0.2)
        boxes = [
            {"x": x1 / W, "y": y1 / H, "w": (x2 - x1) / W, "h": (y2 - y1) / H, "label": LABELS[int(c)], "score": float(s)}
            for (x1, y1, x2, y2), c, s in zip(found.xyxy.tolist(), found.class_id.tolist(), found.confidence.tolist())
            if int(c) in LABELS
        ]
        if parse_qs(url.query).get("looks"):  # the background service: a re-id vector per person, so returns keep their number
            pixels = np.asarray(image)
            with inference:
                for b in boxes:
                    if b["label"] != "person": continue
                    x1, y1 = min(W - 1, int(b["x"] * W)), min(H - 1, int(b["y"] * H)); x2, y2 = max(x1 + 1, int((b["x"] + b["w"]) * W)), max(y1 + 1, int((b["y"] + b["h"]) * H))
                    b["look"] = look_of(pixels[y1:y2, x1:x2])
        if known:  # name a person only by a registered face inside the top half of their box
            with inference:
                named = [(box, name_of(feature)) for box, feature in faces_in(np.asarray(image)[:, :, ::-1].copy())]
            for (x, y, w, h), name in named:
                cx, cy = (x + w / 2) / W, (y + h / 2) / H
                holders = [b for b in boxes if b["label"] == "person" and b["x"] <= cx <= b["x"] + b["w"] and b["y"] <= cy <= b["y"] + b["h"] / 2]
                if name and holders:
                    min(holders, key=lambda b: b["w"] * b["h"])["name"] = name
        self.reply(200, {"boxes": boxes, "ms": round((time.perf_counter() - started) * 1000)})

    def enrol(self, name):
        if not re.fullmatch(r"[^\W\d_][\w .'-]{0,29}", name):
            return self.reply(400, {"error": "Emri: 1–30 shkronja."})
        image = self.image()
        if image is None:
            return self.reply(400, {"error": "not an image"})
        with inference:
            found = faces_in(np.asarray(image)[:, :, ::-1].copy())
            if len(found) == 1:
                known[name] = (known.get(name, []) + [found[0][1].ravel()])[-12:]
                save_faces()
        if len(found) != 1:
            return self.reply(422, {"error": "Duhet saktësisht një fytyrë në pamje." if found else "Nuk u gjet fytyrë."})
        self.reply(200, {"names": {n: len(fs) for n, fs in known.items()}})

    def set_camera(self, i):
        size = int(self.headers.get("Content-Length") or 0)
        url = self.rfile.read(size).decode(errors="replace").strip() if 0 < size <= 2000 else ""
        if i is None:
            return self.reply(400, {"error": f"Kamera duhet të jetë 1–{MAX_CAMERAS}."})
        channel = re.fullmatch(r"kanal\s*(\d{1,2})", url, re.I)
        if channel:  # another channel of camera 1's recorder: its password never has to be typed again
            n, first = int(channel[1]), address(0)
            url = re.sub(r"channel=\d+", f"channel={n}", first) if "channel=" in first else re.sub(r"(/Channels/)\d+(0\d)", rf"\g<1>{n}\2", first)
            if not first or url == first and n != 1:
                return self.reply(400, {"error": "“kanal N” punon kur Kamera 1 është një regjistrues Dahua ose Hikvision."})
        if url and not re.fullmatch(r"(rtsp|rtsps|http|https)://\S+|\d", url):
            return self.reply(400, {"error": "Adresa duhet të fillojë me rtsp:// (ose numri i kamerës USB, p.sh. 0)"})
        slots = [address(k) for k in range(max(len(cameras), i + 1))]
        slots[i] = url
        while slots and not slots[-1]: slots.pop()
        if slots:
            CAMERA.unlink(missing_ok=True); CAMERA.touch(0o600); CAMERA.write_text("\n".join(slots))  # owner-only before the passwords are in it
        else:
            CAMERA.unlink(missing_ok=True)
        cameras[:] = slots; saved[i] += 1
        self.reply(200, {"ip": "connecting" if url else "none", "cameras": camera_states()})

    def log_message(self, *args):
        pass


print(f"RF-DETR gati: http://127.0.0.1:{PORT}  (vetëm ky kompjuter)", flush=True)
# Threads: health checks and camera pictures never wait behind an analysis; the model and the face
# reader still take one frame at a time.
inference = threading.Lock()
ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
