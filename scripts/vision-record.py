# Records training frames for the camera trial: one JPEG from the C270 every few seconds,
# saved on this Mac only: iCloud syncs ~/Documents but skips a folder named ".nosync".
# Point the camera at the tables, during service, before starting.
#
#   .vision-env/bin/python scripts/vision-record.py [camera=0] [every_s=2] [minutes=20]
import sys, time, pathlib, cv2

camera, every, minutes = int(sys.argv[1]) if len(sys.argv) > 1 else 0, float(sys.argv[2]) if len(sys.argv) > 2 else 2, float(sys.argv[3]) if len(sys.argv) > 3 else 20
out = pathlib.Path("vision-data.nosync/frames") / time.strftime("%Y%m%d-%H%M")
out.mkdir(parents=True, exist_ok=True)
cap = cv2.VideoCapture(camera, cv2.CAP_AVFOUNDATION)
cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280); cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)
if not cap.isOpened():
    sys.exit(f"Kamera {camera} nuk u hap.")
end, saved, last, prev = time.time() + minutes * 60, 0, None, None
print(f"Po regjistroj në {out} për {minutes:g} min · Ctrl+C për të ndaluar", flush=True)
try:
    while time.time() < end:
        ok, frame = cap.read()  # read continuously so the saved frame is current, not buffered
        if not ok:
            time.sleep(0.2); continue
        small = cv2.resize(frame, (64, 36))
        if time.time() - (last or 0) >= every:
            # skip near-identical frames: an empty room 600 times teaches nothing
            if prev is None or cv2.absdiff(small, prev).mean() > 2:
                cv2.imwrite(str(out / f"{saved:05d}.jpg"), frame, [cv2.IMWRITE_JPEG_QUALITY, 92]); saved += 1
                prev = small
            last = time.time()
except KeyboardInterrupt:
    pass
cap.release()
print(f"{saved} kuadro u ruajtën në {out}")
