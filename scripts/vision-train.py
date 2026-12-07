# Teaches RF-DETR the places the camera works in (any room, not only a bar). Frames come from vision-record.py, their boxes are proposed by the
# current model and corrected by a person on /next/label.html; only frames marked correct are used.
# Then a fine-tune on this Mac, and a score of the old and new model on frames neither trained on:
# the new one replaces the old (vision-data.nosync/model.pth) only if it finds more, wrongly less.
#
# Stop scripts/vision-rfdetr.py first: both models together do not fit in 16 GB.
#   .vision-env/bin/python scripts/vision-train.py [epochs=40] [--auto] [--from DATASET_DIR]
# --auto: check only ~30 frames (the exam); the model labels all the others itself.
import json, pathlib, shutil, sys, time, warnings
warnings.filterwarnings("ignore")
import torch
from PIL import Image
from rfdetr import RFDETRMedium
from rfdetr.assets.coco_classes import COCO_CLASSES

DATA = pathlib.Path(__file__).resolve().parent.parent / "vision-data.nosync"
BASE = pathlib.Path.home() / ".roboflow/models/rf-detr-medium.pth"
# All 80 classes the model knows: training on fewer would make it forget the rest.
CLASSES = [COCO_CLASSES[i] for i in sorted(COCO_CLASSES)]
COCO_ID = {n: i for i, n in COCO_CLASSES.items()}
args = [a for a in sys.argv[1:] if not a.startswith("--")]
epochs = int(args[0]) if args else 40


def iou(a, b):
    i = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i + 1e-9)


def guess(teacher, image):
    """--auto: the model's own boxes for a frame nobody checked, kept only when it finds the same thing
    in the mirrored frame too, at 0.5 or more. What it misses stays missed: this mostly teaches it the
    camera's light and angle, not new things."""
    W, H = image.size
    def found(im):
        r = teacher.predict(im, threshold=0.5)
        return list(zip(r.xyxy.tolist(), r.class_id.tolist()))
    mirrored = [([W - x2, y1, W - x1, y2], c) for (x1, y1, x2, y2), c in found(image.transpose(Image.FLIP_LEFT_RIGHT))]
    return [{"label": COCO_CLASSES[c], "x": x1 / W, "y": y1 / H, "w": (x2 - x1) / W, "h": (y2 - y1) / H}
            for (x1, y1, x2, y2), c in found(image) if c in COCO_CLASSES and any(c == d and iou([x1, y1, x2, y2], q) >= 0.6 for q, d in mirrored)]


def build(auto):
    """Frames → Roboflow COCO layout. Neighbouring frames look alike, so frames are grouped in 30-second
    blocks and a test frame never has a near-copy in training. Reviewed only: blocks split 8/1/1.
    --auto: the frames a person checked are the test, the model labels the rest itself."""
    out = DATA / "dataset"; shutil.rmtree(out, ignore_errors=True)
    splits = {s: {"images": [], "annotations": [], "categories": [{"id": i + 1, "name": n} for i, n in enumerate(CLASSES)]} for s in ("train", "valid", "test")}
    teacher = RFDETRMedium(resolution=704) if auto else None
    for session in sorted((DATA / "frames").glob("*-*")):
        labels = json.loads((session / "labels.json").read_text()) if (session / "labels.json").exists() else {}
        exam = {int(n[:5]) // 15 for n, f in labels.items() if f.get("checked")}
        for path in sorted(session.glob("[0-9]*.jpg")):
            name, frame, block = path.name, labels.get(path.name, {}), int(path.name[:5]) // 15
            if frame.get("checked"):
                split, boxes = "test" if auto else "valid" if block % 10 == 8 else "test" if block % 10 == 9 else "train", frame["boxes"]
            elif auto and block not in exam:
                split, boxes = "valid" if block % 10 == 8 else "train", guess(teacher, Image.open(path).convert("RGB"))
            else:
                continue
            d = splits[split]; (out / split).mkdir(parents=True, exist_ok=True)
            W, H = Image.open(path).size; image_id = len(d["images"])
            shutil.copy(path, out / split / f"{session.name}-{name}")
            d["images"].append({"id": image_id, "file_name": f"{session.name}-{name}", "width": W, "height": H})
            for b in boxes:
                if b["label"] not in CLASSES: continue
                box = [b["x"] * W, b["y"] * H, b["w"] * W, b["h"] * H]
                d["annotations"].append({"id": len(d["annotations"]), "image_id": image_id, "category_id": CLASSES.index(b["label"]) + 1, "bbox": box, "area": box[2] * box[3], "iscrowd": 0})
    for s, d in splits.items():
        if not d["images"]: sys.exit(f"Asnjë kuadër për '{s}': kontrollo më shumë kuadro në /next/label.html" + (" (me --auto: ~30 kuadro, provimi)." if auto else " (duhen ~10 minuta regjistrim)."))
        (out / s / "_annotations.coco.json").write_text(json.dumps(d))
    print({s: len(d["images"]) for s, d in splits.items()}, "kuadro")
    del teacher; torch.mps.empty_cache()  # the labelling model's memory goes back before training needs it
    return out


def head_in_order(names):
    """RF-DETR keeps the first rows of its COCO class head when it trains on fewer classes, but those
    rows belong to COCO ids (row 1 is person), not to ours. Put each class's COCO row first so the
    fine-tune starts from what the model already knows instead of from crossed wires."""
    ckpt = torch.load(BASE, map_location="cpu", weights_only=False)
    rows = [COCO_ID[n] for n in names]; rows += [r for r in range(91) if r not in rows]
    for k, v in ckpt["model"].items():
        if "class_embed" in k: ckpt["model"][k] = v[rows].clone()
    path = DATA / "base-in-order.pth"; torch.save(ckpt, path)
    return path


def score(predict, test):
    """Recall and precision per class at IoU 0.5 and the page's default threshold, 0.35."""
    ann = json.loads((test / "_annotations.coco.json").read_text())
    names = {c["id"]: c["name"] for c in ann["categories"]}
    truth = {}
    for a in ann["annotations"]:
        x, y, w, h = a["bbox"]; truth.setdefault(a["image_id"], []).append((names[a["category_id"]], [x, y, x + w, y + h]))
    tally = {n: [0, 0, 0] for n in names.values()}  # hits, predicted, true
    for im in ann["images"]:
        preds = [p for p in predict(Image.open(test / im["file_name"]).convert("RGB")) if p[2] >= 0.35 and p[0] in tally]
        gt = truth.get(im["id"], [])
        for n in tally:
            g = [b for c, b in gt if c == n]; used = set()
            for _, b, _ in sorted((p for p in preds if p[0] == n), key=lambda p: -p[2]):
                best = max(((iou(b, q), j) for j, q in enumerate(g) if j not in used), default=(0, -1))
                if best[0] >= 0.5: used.add(best[1]); tally[n][0] += 1
            tally[n][1] += sum(p[0] == n for p in preds); tally[n][2] += len(g)
    f1 = {n: 2 * h / (p + t) for n, (h, p, t) in tally.items() if t}
    return f1, tally


def predictor(model, names):
    def predict(image):
        r = model.predict(image, threshold=0.2)
        return [(names.get(int(c)), b, float(s)) for b, c, s in zip(r.xyxy.tolist(), r.class_id.tolist(), r.confidence.tolist())]
    return predict


dataset = pathlib.Path(sys.argv[sys.argv.index("--from") + 1]) if "--from" in sys.argv else build("--auto" in sys.argv)
names = [c["name"] for c in sorted(json.loads((dataset / "train/_annotations.coco.json").read_text())["categories"], key=lambda c: c["id"])]
run = DATA / "runs" / time.strftime("%Y%m%d-%H%M")
model = RFDETRMedium(resolution=704, pretrain_weights=str(head_in_order(names)))
model.train(dataset_dir=str(dataset), epochs=epochs, batch_size=2, grad_accum_steps=4, device="mps", output_dir=str(run), num_workers=0)
del model

# "Old" is whatever the camera runs now: the bar's model from an earlier run, else the original.
CURRENT = DATA / "model.pth"
old_model = RFDETRMedium.from_checkpoint(CURRENT) if CURRENT.exists() else RFDETRMedium(resolution=704)
old_f1, old = score(predictor(old_model, dict(enumerate(old_model.class_names)) if CURRENT.exists() else COCO_CLASSES), dataset / "test")
del old_model
new_model = RFDETRMedium.from_checkpoint(run / "checkpoint_best_total.pth")
new_f1, new = score(predictor(new_model, dict(enumerate(new_model.class_names))), dataset / "test")
print(f"{'':14} {'para':>22} {'pas':>22}")
for n in old_f1:
    (oh, op, ot), (nh, np_, nt) = old[n], new[n]
    print(f"{n:14} gjet {oh / ot:4.0%} saktë {oh / max(op, 1):4.0%} │ gjet {nh / nt:4.0%} saktë {nh / max(np_, 1):4.0%}")
mean = lambda f: sum(f.values()) / len(f)
if mean(new_f1) > mean(old_f1):
    shutil.copy(run / "checkpoint_best_total.pth", CURRENT)
    print(f"I ri më i mirë (F1 {mean(old_f1):.2f} → {mean(new_f1):.2f}): u ruajt si {DATA / 'model.pth'}. Rinis vision-rfdetr.py.")
else:
    print(f"I ri nuk është më i mirë (F1 {mean(old_f1):.2f} → {mean(new_f1):.2f}): mbetet modeli i vjetër. Kontrollo/shto më shumë kuadro.")
