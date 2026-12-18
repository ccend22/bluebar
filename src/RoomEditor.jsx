import React, { useEffect, useRef, useState } from "react";
import { useConfirm } from "./ConfirmDialog.jsx";
import { MAX_SPAN, inRoom, objectSpaces, openSpot, rectFits, rectOf, roomBox, sizeFor, spanOf, spread } from "./floorGeometry.js";
import { tableName } from "./domain.js";
import { deleteFloorAsset, drawFloorAsset, saveFloorAsset, setFloorTexture, setTableSprite } from "./api.js";
import { shrink } from "./OnlineMenu.jsx";
import { FloorPlan } from "./FloorPlan.jsx";
import { OBJECT_KINDS, ObjectArt, ROOM_PX, STEP_X, STEP_Y, boxOf, fitRoom, fromPx, newObject, snapPosition, toPx } from "./FloorObjects.jsx";
import { FLOOR_MATERIALS, floorLook } from "./floorMaterials.js";
import { Icon, TableShapePicker } from "./components.jsx";

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const FURNITURE_SWATCHES = [
  ["Arrë", "#774e38"], ["Rërë", "#dbc4a3"], ["Grafit", "#343b45"],
  ["Ulliri", "#68725a"], ["Blu e thellë", "#365878"], ["Terrakotë", "#a66550"],
];

function ColorControl({ label, color, fallback, onChange, mixed = false }) {
  return (
    <fieldset className="room-color-control">
      <legend>{label}</legend>
      <div className="room-color-swatches">
        {FURNITURE_SWATCHES.map(([name, value]) => (
          <button key={value} type="button" aria-label={`${label}, ${name}`} aria-pressed={color === value}
            title={name} style={{ "--swatch": value }} onClick={() => onChange(value)} />
        ))}
      </div>
      <div className="room-color-custom">
        <label>
          <input type="color" value={color || fallback} onChange={(e) => onChange(e.target.value)} aria-label={`Ngjyrë me porosi për ${label.toLowerCase()}`} />
          <span>{mixed ? "Të përziera" : color || "Me porosi"}</span>
        </label>
        <button type="button" className="text-button" disabled={!color && !mixed} onClick={() => onChange(null)}>Parazgjedhje</button>
      </div>
    </fieldset>
  );
}

// Gemini draws a table on flat green: the green is cut away and the empty margin trimmed, so
// the drawing sits on the floor.
// ponytail: a plain green screen; a green table or a plant on it would be cut too. Ask the
// model for another background colour per photo if that ever happens.
async function cutOut(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const scale = Math.min(1, 640 / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h), d = pixels.data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < d.length; i += 4) {
    const green = d[i + 1] - Math.max(d[i], d[i + 2]);
    // Plainly green: gone. An edge pixel keeps part of itself, without its green cast.
    if (green > 30) {
      d[i + 3] = green > 90 ? 0 : Math.round(((90 - green) / 60) * d[i + 3]);
      d[i + 1] = Math.max(d[i], d[i + 2]);
    }
    if (d[i + 3] > 24) {
      const x = (i / 4) % w, y = Math.floor(i / 4 / w);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) throw new Error("Vizatimi doli bosh. Provoni një foto tjetër.");
  ctx.putImageData(pixels, 0, 0);
  // Square, so it can turn with the table without stretching.
  const side = Math.max(x1 - x0, y1 - y0) + 1;
  const out = document.createElement("canvas");
  out.width = out.height = side;
  out.getContext("2d").drawImage(canvas, x0, y0, x1 - x0 + 1, y1 - y0 + 1, (side - (x1 - x0 + 1)) / 2, (side - (y1 - y0 + 1)) / 2, x1 - x0 + 1, y1 - y0 + 1);
  const url = out.toDataURL("image/webp", 0.9);
  // Safari can't write WebP: PNG keeps the transparency.
  return url.startsWith("data:image/webp") ? url : out.toDataURL("image/png");
}

// A floor without the drawing AI: a square of floor from the lower middle of the photo, mirrored
// four ways into a 512 px tile, so it repeats without seams.
async function floorTile(file) {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height) * 0.55;
  const sx = (img.width - side) / 2;
  const sy = Math.max(0, img.height - side - img.height * 0.08);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext("2d");
  for (const [fx, fy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    ctx.save();
    ctx.translate(fx < 0 ? 512 : 0, fy < 0 ? 512 : 0);
    ctx.scale(fx, fy);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, 256, 256);
    ctx.restore();
  }
  return canvas.toDataURL("image/jpeg", 0.86);
}

// A photo → Gemini's drawing → shown to the manager before it is used. When Google won't draw
// (no image quota, busy), a floor is made from the photo itself instead.
function PhotoButton({ label, kind, busy, onDrawn, onError, setBusy }) {
  return (
    <label className={`button-like ${busy ? "disabled" : ""}`}>
      <Icon name="sparkle" size={17} /> {label}
      <input
        type="file"
        accept="image/*"
        hidden
        disabled={busy}
        onChange={async (e) => {
          const file = e.target.files[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          try {
            const { image } = await drawFloorAsset(kind, await shrink(file, { size: 1280 }));
            onDrawn(kind === "table" ? await cutOut(image) : await shrink(await (await fetch(image)).blob(), { size: 512 }));
          } catch (err) {
            if (kind === "floor") {
              try { onError(""); onDrawn(await floorTile(file)); } catch { onError(err.message); }
            } else onError(err.message);
          }
          setBusy(false);
        }}
      />
    </label>
  );
}

// Menaxho sallën: the room itself, big, and editable in place. Drag a table to move it; tap it
// for its panel, or pull its corner handles to turn and size it. A changed table turns yellow
// until the changes are confirmed, all at once, or thrown away.
// tables: the room's active tables, drawn as drafted. draft: the changes, by table id (whole
// table.save rows); onDraft(id, patch) adds to them.
// The venue's rooms as cards, one to pick; in the editor, the last card makes a new one.
export function RoomBar({ rooms, current, onPick, naming = null, setNaming, onAdd, onDelete }) {
  return (
    <div className="room-bar" role="tablist" aria-label="Sallat e lokalit">
      {rooms.map((r) => (
        <span key={r.name} className={`room-card-wrap ${onDelete && r.name === current ? "deletable" : ""}`}>
          <button type="button" role="tab" aria-selected={r.name === current} className="room-card" onClick={() => onPick(r.name)}>
            <span className="room-card-icon" aria-hidden="true"><Icon name="tables" size={18} /></span>
            <span className="room-card-text">
              <strong>{r.name}</strong>
              <small>{r.note ?? (r.count ? `${r.count} tavolina` : "Pa tavolina ende")}</small>
            </span>
          </button>
          {onDelete && r.name === current && (
            <button type="button" className="room-card-delete" aria-label={`Fshi sallën ${r.name}`} title="Fshi sallën" onClick={() => onDelete(r.name)}>
              <Icon name="trash" size={15} />
            </button>
          )}
        </span>
      ))}
      {onAdd && (naming === null ? (
        <button type="button" className="room-card room-card-add" onClick={() => setNaming("")}>
          <span className="room-card-icon" aria-hidden="true"><Icon name="plus" size={18} /></span>
          <span className="room-card-text"><strong>Sallë e re</strong><small>Tarracë, kat, VIP…</small></span>
        </button>
      ) : (
        <form className="room-card room-card-form" onSubmit={(e) => (e.preventDefault(), onAdd())}>
          <input
            autoFocus
            aria-label="Emri i sallës së re"
            placeholder="Emri i sallës, p.sh. Tarraca"
            maxLength={40}
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setNaming(null)}
          />
          <button type="submit" className="primary" disabled={!naming.trim()}>
            <Icon name="plus" size={16} /> Shto sallën
          </button>
          <button type="button" className="icon-button" aria-label="Anulo" onClick={() => setNaming(null)}>
            <Icon name="close" size={16} />
          </button>
        </form>
      ))}
    </div>
  );
}

export function RoomEditor({ state, tables: allTables, update, notify, refresh, selected, onSelect, draft, onDraft, room: changes, dirty, onSave, onDone, area, onRoom }) {
  const confirm = useConfirm();
  const removeTable = async (table) => {
    const name = tableName(table);
    const accepted = await confirm({
      title: "Fshi tavolinën?",
      description: "Tavolina do të hiqet përgjithmonë nga plani i sallës.",
      detail: { name },
      action: "Fshi tavolinën",
      destructive: true,
    });
    if (!accepted) return;
    if (table.id < 0) changes.setAdded(({ [table.id]: _, ...rest }) => rest);
    else changes.setRemoved((removed) => ({ ...removed, [table.id]: true }));
    onSelect(null);
  };
  // Every room is its own floor: the room being arranged, and only its tables. A room just
  // named ("+ Sallë tjetër") has no tables yet: it lives here until its first one.
  const [naming, setNaming] = useState(null);
  const [newRoom, setNewRoom] = useState(null);
  // In the order they were made (by their first table); a room just named comes last.
  const zones = [...new Set([...[...allTables].sort((a, b) => (a.id < 0) - (b.id < 0) || Math.abs(a.id) - Math.abs(b.id)).map((x) => x.area), ...(newRoom ? [newRoom] : [])])];
  const room = zones.includes(area) ? area : zones[0];
  const tables = allTables.filter((x) => x.area === room);
  const [saving, setSaving] = useState(false);
  // Yellow on the plan: tables changed or new since the last "Ruaj".
  const drafted = [...Object.keys(draft).map(Number), ...Object.keys(changes.added).map(Number)];
  const save = async () => { setSaving(true); await onSave(); setSaving(false); };
  // A floor-level choice (look, split into rooms, floor): drafted; back to the saved value, no change.
  const setFloor = (key, value, saved) => changes.setFloor(({ [key]: _, ...rest }) => (value === saved ? rest : { ...rest, [key]: value }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [drawing, setDrawing] = useState(null); // { kind, image }
  const t = tables.find((x) => x.id === selected);
  const look = changes.floor.style ?? state.floorStyle ?? "3d";
  const material = changes.floor.material ?? state.floorMaterial ?? "oak";
  const floorColor = changes.floor.color !== undefined ? changes.floor.color : state.floorColor ?? null;
  // "Jo në sallë": tables out of the room, as drafted (taken out now, or out already).
  const inactive = state.tables.filter((x) => !changes.removed[x.id] && x.active === Boolean(changes.toggled[x.id]));
  const toggleTable = (id) => changes.setToggled(({ [id]: was, ...rest }) => (was ? rest : { ...rest, [id]: true }));
  const areas = [...new Set(state.tables.map((x) => x.area))];
  const saveTable = (patch) => onDraft(t.id, patch);
  // Turned or resized where it stands: only if it stays in the room, clear of the others.
  const place = (patch, at = t) => {
    const next = { ...t, ...patch };
    const where = inRoom(next, at);
    const others = [...tables.filter((x) => x.id !== t.id).map((x) => rectOf(x)), ...blocked];
    if (!rectFits(rectOf(next, where), others)) return notify("Nuk ka vend aty: lëvizni pak tavolinat përreth.", "error");
    onDraft(t.id, { ...patch, ...where });
  };
  const span = t && spanOf(t);
  // Growing to the right and down: the top-left corner stays where it is.
  const resize = (cols, rows) => {
    const size = sizeFor(t.shape, clamp(cols, 1, MAX_SPAN), t.shape === "Bar" ? 1 : clamp(rows, 1, MAX_SPAN));
    const before = rectOf(t), after = rectOf({ ...t, ...size });
    place(size, { posX: before.x + after.w / 2, posY: before.y + after.h / 2 });
  };
  // A new table is a draft too: placed on the first free block, as the server would.
  const add = () => {
    const size = sizeFor("Katror", 1, 1);
    const spot = openSpot({ shape: "Katror", ...size, rotation: 0 }, [...tables.map((x) => rectOf(x)), ...blocked]);
    if (!spot) return notify("Nuk ka më vend në sallë: lëvizni ose zvogëloni disa tavolina.", "error");
    const id = -Date.now();
    // Shown as the number the server will give it on "Ruaj" (the next after the highest).
    const number = Math.max(0, ...state.tables.map((x) => x.id), ...Object.values(changes.added).map((x) => x.number)) + 1;
    changes.setAdded((added) => ({ ...added, [id]: { id, number, label: "", area: room || areas[0] || "Salla", shape: "Katror", seats: 4, ...size, rotation: 0, ...spot, lines: [], active: true, waiter: null, sprite: null, tableColor: null, chairColor: null } }));
    onSelect(id);
  };
  // Saved drawings no table or floor uses any more go too.
  const forget = (id) => id && !state.tables.some((x) => x.sprite === id && x.id !== t?.id) && state.floorTexture !== id && deleteFloorAsset(id).catch(() => {});
  const run = async (work, message) => {
    setBusy(true);
    setError("");
    try {
      await work();
      await refresh();
      if (message) notify(message);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };
  useEffect(() => setDrawing((d) => (d?.kind === "table" ? null : d)), [selected]);
  // The room's objects (walls, doors, plants…): this room's, and those from before rooms had their own. Each
  // change saves the whole list; a new one starts in the middle, chosen, ready to drag.
  const [objectId, setObjectId] = useState(null);
  // Objects are part of the room's draft: changed here, saved with "Ruaj".
  const allObjects = changes.objects ?? state.floorObjects ?? [];
  const savedObjects = new Map((state.floorObjects || []).map((o) => [o.id, JSON.stringify(o)]));
  const changedObjects = new Set(allObjects.filter((o) => savedObjects.get(o.id) !== JSON.stringify(o)).map((o) => o.id));
  const objects = allObjects.filter((o) => !o.area || o.area === room);
  // What tables must keep clear of: the objects the room shows (only in the 3D look).
  const blocked = look === "3d" ? objectSpaces(objects) : [];
  const obj = objects.find((o) => o.id === objectId);
  // One colour for several tables: the one they share, or none when they differ.
  const commonColor = (list, key) => new Set(list.map((table) => table[key] ?? null));
  // The plain look draws no chairs: only the tables' colour there.
  const tableColors = (list) => [["tableColor", "Tavolina", "#774e38"], ...(look === "3d" ? [["chairColor", "Karriget", "#343b45"]] : [])].map(([key, label, fallback]) => {
    const colors = commonColor(list, key);
    return <ColorControl key={key} label={label} fallback={fallback}
      color={colors.size === 1 ? colors.values().next().value : null} mixed={colors.size > 1}
      onChange={(color) => list.forEach((table) => onDraft(table.id, { [key]: color }))} />;
  });
  useEffect(() => { if (selected) setObjectId(null); }, [selected]);
  // Back to exactly the saved list: nothing pending for the objects any more.
  const saveObjects = async (list) => {
    const same = list.length === savedObjects.size && list.every((o) => savedObjects.get(o.id) === JSON.stringify(o));
    changes.setObjects(same ? null : list);
    return true;
  };
  const changeObject = (id, patch) => saveObjects(allObjects.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  // From the library: dragged onto the plan (lands where it is let go, on the grid) or
  // double-clicked / double-tapped (lands in the middle). Enter on a focused tile adds it too.
  // Where a double-clicked object lands: the free grid spot nearest the middle of the room, so
  // it is never hidden under a table or another object (rugs lie under, so they don't count).
  const freeSpot = (o) => {
    const taken = [...tables.map((t) => { const r = rectOf(t); return { l: r.x, r: r.x + r.w, t: r.y, b: r.y + r.h }; }), ...objects.filter((x) => x.kind !== "rug").map(boxOf)];
    const spots = [];
    for (let y = STEP_Y / 2; y < 100; y += STEP_Y / 2) for (let x = STEP_X / 2; x < 100; x += STEP_X / 2) spots.push({ x, y });
    spots.sort((a, b) => Math.hypot((a.x - 50) * 1.6, a.y - 50) - Math.hypot((b.x - 50) * 1.6, b.y - 50));
    return spots.find((s) => {
      const b = boxOf({ ...o, ...s });
      return b.l >= 0 && b.r <= 100 && b.t >= 0 && b.b <= 100 && !taken.some((k) => b.l < k.r && b.r > k.l && b.t < k.b && b.b > k.t);
    }) || { x: 50, y: 50 };
  };
  const addObject = async (kind, at) => {
    const blank = newObject(kind, room);
    const fresh = { ...blank, ...(at || freeSpot(blank)) };
    const o = { ...fresh, ...(at && snapPosition(fresh, [])), guides: undefined };
    Object.assign(o, fitRoom(o));
    delete o.guides;
    if (await saveObjects([...allObjects, o])) (onSelect(null), setObjectId(o.id));
  };
  // A double click on an object in the room: a copy of it, one grid step down and right.
  const copyObject = (id) => {
    const obj = allObjects.find((o) => o.id === id);
    if (!obj) return;
    const copy = { ...obj, id: newObject(obj.kind).id };
    Object.assign(copy, fitRoom({ ...copy, x: obj.x + STEP_X, y: obj.y + STEP_Y }));
    saveObjects([...allObjects, copy]);
    setObjectId(copy.id);
  };
  const lastTap = useRef(null);
  const tapTile = (e, kind) => {
    // Enter on the tile; the second click of a double click (as fast as the computer is set
    // for); or two taps within 0.6 s on a phone.
    if (e.detail === 0) return addObject(kind);
    const now = Date.now(), last = lastTap.current;
    lastTap.current = { kind, time: now };
    if (e.detail === 2 || (e.detail < 2 && last?.kind === kind && now - last.time < 600)) (lastTap.current = null, addObject(kind));
  };
  const OBJECT_DRAG = "application/x-bluebar-object";
  const dropObject = (e) => {
    const kind = e.dataTransfer.getData(OBJECT_DRAG);
    const plan = e.currentTarget.querySelector(".floor-plan");
    if (!OBJECT_KINDS[kind] || !plan) return;
    e.preventDefault();
    const box = roomBox(plan);
    const x = ((e.clientX - box.left) / box.width) * 100, y = ((e.clientY - box.top) / box.height) * 100;
    if (x >= 0 && x <= 100 && y >= 0 && y <= 100) addObject(kind, { x, y }); // let go outside the room: nothing
  };
  // "Ndrysho vendosjen": the tables over the room in a tidy pattern, another one each press
  // (spread, floorGeometry.js); furniture and walls stay where they are. Drafted like any change:
  // "Ruaj" keeps it. "Zhbëj" puts the room back as it was before the first press. An empty
  // room (a new business) gets 8 tables first.
  const [undo, setUndo] = useState(null);
  const [layout, setLayout] = useState(0);
  const starter = () => {
    const first = Math.max(0, ...state.tables.map((x) => x.id), ...Object.values(changes.added).map((x) => x.number));
    const kinds = [["Katror", 1, 1], ["Katror", 1, 1], ["Katror", 1, 1], ["Katror", 1, 1], ["Rreth", 1, 1], ["Rreth", 1, 1], ["Drejtkëndësh", 2, 1], ["Drejtkëndësh", 2, 1]];
    return kinds.map(([shape, cols, rows], i) => ({
      id: -(Date.now() + i), number: first + i + 1, label: "", area: room || areas[0] || "Salla", shape, seats: cols > 1 ? 6 : 4,
      ...sizeFor(shape, cols, rows), rotation: 0, posX: 50, posY: 50, lines: [], active: true, waiter: null, sprite: null, tableColor: null, chairColor: null,
    }));
  };
  const tidyRoom = () => {
    if (!undo) setUndo({ added: changes.added, at: Object.fromEntries(tables.filter((x) => x.id > 0).map((x) => [x.id, { posX: x.posX, posY: x.posY }])) });
    const fresh = tables.length ? [] : starter();
    const moves = spread([...tables, ...fresh], layout, blocked);
    setLayout(layout + 1);
    for (const x of tables) if (moves[x.id]) onDraft(x.id, moves[x.id]);
    if (fresh.length) changes.setAdded((added) => ({ ...added, ...Object.fromEntries(fresh.map((x) => [x.id, { ...x, ...moves[x.id] }])) }));
    onSelect(null);
    setObjectId(null);
  };
  const switchRoom = (z) => {
    onSelect(null);
    setObjectId(null);
    setUndo(null);
    setLayout(0);
    onRoom(z);
  };
  // A new room opens empty, ready for "Krijo 8 tavolina"; a name it already has just opens that one.
  const addRoom = () => {
    const name = (naming || "").trim();
    setNaming(null);
    if (!name) return;
    const same = zones.find((z) => z.toLocaleLowerCase("sq") === name.toLocaleLowerCase("sq"));
    if (!same) setNewRoom(name);
    switchRoom(same || name);
  };
  // A whole room goes: its tables and objects, kept as a draft until "Ruaj" like any change.
  // Never with an open order; a table with past invoices is only taken off the floor (its
  // history stays), the others are deleted.
  const deleteRoom = async (z) => {
    const own = allTables.filter((x) => x.area === z);
    if (own.some((x) => x.lines.length)) return notify(`Salla "${z}" ka tavolina me porosi të hapura: mbyllini ato fillimisht.`, "error");
    const accepted = await confirm({
      title: `Fshi sallën "${z}"?`,
      description: own.length
        ? `Hiqen ${own.length} ${own.length === 1 ? "tavolina" : "tavolinat"} dhe objektet e saj. Faturat e kaluara nuk preken. Ruhet kur shtypni "Ruaj".`
        : "Salla është bosh. Ruhet kur shtypni \"Ruaj\".",
      action: "Fshi sallën",
      destructive: true,
    });
    if (!accepted) return;
    const history = (id) => state.invoices.some((i) => i.table === id) || state.tickets.some((k) => k.table === id);
    const drafts = own.filter((x) => x.id < 0).map((x) => x.id);
    if (drafts.length) changes.setAdded((added) => Object.fromEntries(Object.entries(added).filter(([id]) => !drafts.includes(Number(id)))));
    for (const x of own.filter((x) => x.id > 0)) {
      if (history(x.id)) { if (!changes.toggled[x.id]) toggleTable(x.id); }
      else changes.setRemoved((removed) => ({ ...removed, [x.id]: true }));
    }
    if (allObjects.some((o) => o.area === z)) saveObjects(allObjects.filter((o) => o.area !== z));
    if (newRoom === z) setNewRoom(null);
    switchRoom(zones.find((x) => x !== z) ?? null);
  };
  const undoTidy = () => {
    changes.setAdded(undo.added);
    for (const [id, at] of Object.entries(undo.at)) onDraft(Number(id), at);
    setUndo(null);
    setLayout(0);
    onSelect(null);
  };
  const removeObject = async (o) => {
    if (await saveObjects(allObjects.filter((x) => x.id !== o.id))) setObjectId(null);
  };
  // Delete or Backspace takes the chosen object away (not while typing in a field).
  useEffect(() => {
    if (!obj || saving) return;
    const key = (e) => {
      if (document.activeElement?.closest("dialog[open]")) return;
      if ((e.key === "Delete" || e.key === "Backspace") && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) (e.preventDefault(), removeObject(obj));
      if (e.key === "Escape") setObjectId(null);
      // Arrows nudge it one grid step (Shift: a whole table cell).
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (arrow && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) {
        e.preventDefault();
        const k = e.shiftKey ? 4 : 1;
        changeObject(obj.id, fitRoom({ ...obj, x: obj.x + arrow[0] * STEP_X * k, y: obj.y + arrow[1] * STEP_Y * k }));
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <div className="room-edit">
      <div className="room-edit-tools">
        <button type="button" className="primary" onClick={add}>
          <Icon name="plus" size={18} /> Shto tavolinë
        </button>
        <button type="button" onClick={tidyRoom} title={tables.length ? "Çdo shtypje i vendos tavolinat ndryshe në sallë; mobiljet nuk lëvizin." : "8 tavolina të shpërndara në sallë. Pastaj i lëvizni, i ndryshoni ose i fshini."}>
          <Icon name="sparkle" size={17} /> {tables.length ? "Ndrysho vendosjen" : "Krijo 8 tavolina"}
        </button>
        {undo && (
          <button type="button" onClick={undoTidy}>
            Zhbëj
          </button>
        )}
        {/* How everyone sees the room on Tavolinat. */}
        <div className="tabs room-look" role="group" aria-label="Pamja e sallës">
          {[["3d", "3D"], ["flat", "E thjeshtë"]].map(([value, label]) => (
            <button key={value} type="button" aria-pressed={look === value} onClick={() => setFloor("style", value, state.floorStyle || "3d")}>
              {label}
            </button>
          ))}
        </div>
        <span className="room-edit-hint">Tërhiqni një tavolinë për ta lëvizur · prekeni për ta ndryshuar · tërhiqni qoshen për madhësinë</span>
        <div className="room-edit-actions">
          {dirty && <span className="room-unsaved" role="status">Ndryshime pa ruajtur</span>}
          <button type="button" className="primary" onClick={save} disabled={saving || !dirty}>
            <Icon name="check" size={17} /> {saving ? "Po ruhet…" : "Ruaj"}
          </button>
          <button type="button" className="icon-button" aria-label="Mbyll editorin e sallës" title="Mbyll editorin" onClick={onDone} disabled={saving}>
            <Icon name="close" size={20} />
          </button>
        </div>
      </div>
      {zones.length > 0 && (
        <RoomBar
          rooms={zones.map((z) => ({ name: z, count: allTables.filter((x) => x.area === z).length }))}
          current={room}
          onPick={switchRoom}
          naming={naming}
          setNaming={setNaming}
          onAdd={addRoom}
          onDelete={deleteRoom}
        />
      )}
      {inactive.length > 0 && (
        <div className="room-edit-inactive">
          <span>Jo në sallë:</span>
          {inactive.map((x) => (
            <button key={x.id} type="button" onClick={() => toggleTable(x.id)}>
              <Icon name="plus" size={15} /> {tableName(x)}
            </button>
          ))}
        </div>
      )}
      {busy && <p className="ai-reading" role="status"><span className="ai-spinner" /> AI po e vizaton… zakonisht 15–40 sekonda.</p>}
      {error && <p className="ai-error" role="alert">{error}</p>}
      <div className="room-edit-body with-panel" inert={saving}
        onDragOver={(e) => e.dataTransfer.types.includes(OBJECT_DRAG) && (e.preventDefault(), (e.dataTransfer.dropEffect = "copy"))}
        onDrop={dropObject}>
        <FloorPlan
          tables={tables}
          waiters={state.waiters}
          look={look}
          drafted={new Set(drafted)}
          texture={state.floorTexture}
          editing
          selected={selected}
          onSelectTable={(x) => onSelect(x?.id ?? null)}
          onLayoutChange={onDraft}
          // A table just added (not saved yet) goes at once; a saved one asks first.
          onRemoveTable={(x) => (x.id < 0 ? (changes.setAdded(({ [x.id]: _, ...rest }) => rest), onSelect(null)) : removeTable(x))}
          material={material}
          floorColor={floorColor}
          objects={objects}
          changedObjects={changedObjects}
          selectedObject={objectId}
          onSelectObject={setObjectId}
          onObjectChange={changeObject}
          onObjectCopy={copyObject}
        />
        {drawing?.kind === "floor" ? (
          <aside className="panel room-panel">
            <h2>Dyshemeja e re</h2>
            <img className="room-drawing floor" src={drawing.image} alt="Dyshemeja e vizatuar nga foto" />
            <div className="actions">
              <button type="button" onClick={() => setDrawing(null)}>Hidhe</button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => {
                  const old = state.floorTexture;
                  run(async () => {
                    await saveFloorAsset("floor", "Dyshemeja", drawing.image);
                    if (old) await deleteFloorAsset(old);
                    setDrawing(null);
                  }, "Dyshemeja e re u shtrua.");
                }}
              >
                Shtroje
              </button>
            </div>
          </aside>
        ) : obj ? (
          <ObjectPanel
            key={obj.id}
            obj={obj}
            onClose={() => setObjectId(null)}
            onChange={(patch) => changeObject(obj.id, patch)}
            onRemove={() => removeObject(obj)}
          />
        ) : !t ? (
          <aside className="panel room-panel room-library">
            <h2>Salla</h2>
            {look === "3d" && (
              <section aria-labelledby="room-floor-title">
                <h3 id="room-floor-title">Dyshemeja</h3>
                <div className="room-floors" role="radiogroup" aria-label="Dyshemeja">
                  {FLOOR_MATERIALS.map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={!state.floorTexture && material === m}
                      onClick={() => setFloor("material", m, state.floorMaterial || "oak")}
                    >
                      <span className="room-floor-swatch" style={{ backgroundImage: floorLook(m).image, ...(floorColor && { backgroundColor: floorColor, backgroundBlendMode: "multiply" }) }} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                {!state.floorTexture && (
                  <ColorControl label="Ngjyra e dyshemesë" color={floorColor} fallback="#d8c6a4" onChange={(color) => setFloor("color", color, state.floorColor ?? null)} />
                )}
                <div className="room-floor-photo">
        <PhotoButton label={state.floorTexture ? "Ndrysho dyshemenë" : "Dysheme nga foto"} kind="floor" busy={busy} setBusy={setBusy} onError={setError} onDrawn={(image) => setDrawing({ kind: "floor", image })} />
        {state.floorTexture && (
          <button type="button" disabled={busy} onClick={() => { const old = state.floorTexture; run(() => setFloorTexture(null).then(() => deleteFloorAsset(old)), "Dyshemeja u hoq."); }}>
            Hiq dyshemenë
          </button>
        )}
                </div>
                {state.floorTexture && <p className="helper">Dyshemeja nga foto zëvendëson materialin. Hiqeni për t'u kthyer te materiali i zgjedhur.</p>}
              </section>
            )}
            {tables.length > 0 && (
              <section aria-labelledby="room-table-colors-title" className="room-colors-section">
                <h3 id="room-table-colors-title">Ngjyrat e tavolinave</h3>
                <p className="helper">Për të gjitha tavolinat e sallës. Klikoni një tavolinë{look === "3d" ? " ose objekt" : ""} në plan për ngjyrën e vet.</p>
                {tableColors(tables)}
              </section>
            )}
            {look !== "3d" ? (
              <p className="helper room-flat-note">Muret, bimët, divanet dhe shenjat shfaqen te pamja <b>3D</b>. Pamja e thjeshtë tregon vetëm tavolinat.</p>
            ) : (
            <section aria-labelledby="room-objects-title">
              <h3 id="room-objects-title">Shto në sallë</h3>
              <p className="helper">Tërhiqeni objektin në sallë, ose klikojeni dy herë që të dalë në mes. Dy klikime mbi një objekt në sallë e kopjojnë.</p>
              <div className="room-objects">
                {Object.entries(OBJECT_KINDS).map(([kind, k]) => (
                  <button key={kind} type="button" draggable title="Tërhiqeni në sallë ose klikojeni dy herë"
                    onClick={(e) => tapTile(e, kind)}
                    onDragStart={(e) => { e.dataTransfer.setData(OBJECT_DRAG, kind); e.dataTransfer.effectAllowed = "copy"; }}>
                    <span className={`room-object-preview small fo-${kind}`} aria-hidden="true"><ObjectArt kind={kind} text={k.text} /></span>
                    <span>{k.name}</span>
                  </button>
                ))}
              </div>
              <p className="helper">Muret dhe dritaret ndajnë sallën; bimët, divanet dhe shenjat e bëjnë si në realitet. Kamarierët i shohin, por prekin vetëm tavolinat.</p>
              {objects.length > 0 && (
                <button
                  type="button"
                  className="room-align"
                  onClick={() => {
                    // Every object of this room onto the grid (or flush to the room's walls).
                    const mine = new Set(objects.map((o) => o.id));
                    saveObjects(allObjects.map((o) => { if (!mine.has(o.id)) return o; const r = Math.round((o.r || 0) / 45) * 45 % 360; const snapped = { ...o, r, ...snapPosition({ ...o, r }, []) }; return { ...snapped, ...fitRoom(snapped), guides: undefined }; }), "Objektet u drejtuan në rrjetë.");
                  }}
                >
                  <Icon name="check" size={16} /> Drejto objektet
                </button>
              )}
            </section>
            )}
          </aside>
        ) : (
          <aside className="panel room-panel" key={`${t.id}-${Boolean(draft[t.id])}`}>
            <div className="room-panel-head">
              <h2>{tableName(t)}</h2>
              <button type="button" className="icon-button" aria-label="Mbyll" onClick={() => onSelect(null)}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <label className="field">
              <span>Emri (opsional)</span>
              <input
                defaultValue={t.label || ""}
                maxLength={20}
                placeholder={`bosh = ${String(t.number ?? t.id).padStart(2, "0")}`}
                onBlur={(e) => e.target.value.trim() !== (t.label || "") && saveTable({ label: e.target.value.trim() })}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </label>
            <section className="room-colors-section" aria-label="Ngjyrat e tavolinës">
              <h3>Ngjyrat</h3>
              {tableColors([t])}
            </section>
            <label className="field">
              <span>Zona</span>
              <input
                defaultValue={t.area}
                list="room-areas"
                maxLength={40}
                onBlur={(e) => {
                  const value = e.target.value.trim();
                  if (!value) e.target.value = t.area;
                  else if (value !== t.area) saveTable({ area: value });
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
              <datalist id="room-areas">{areas.map((a) => <option key={a} value={a} />)}</datalist>
            </label>
            <TableShapePicker
              value={t.shape}
              onChange={(shape) => saveTable({ shape, ...((shape === "Bar") !== (t.shape === "Bar") ? sizeFor(shape, span.cols, span.rows) : {}) })}
            />
            <div className="room-steppers">
              <div className="field">
                <span>Vende</span>
                <div className="quantity seats-stepper">
                  <button type="button" aria-label="Një vend më pak" disabled={t.seats <= 1} onClick={() => saveTable({ seats: t.seats - 1 })}>−</button>
                  <span>{t.seats}</span>
                  <button type="button" aria-label="Një vend më shumë" disabled={t.seats >= 12} onClick={() => saveTable({ seats: t.seats + 1 })}>+</button>
                </div>
              </div>
              <div className="field">
                <span>Gjerësia</span>
                <div className="quantity seats-stepper">
                  <button type="button" aria-label="Më e ngushtë" disabled={span.cols <= 1} onClick={() => resize(span.cols - 1, span.rows)}>−</button>
                  <span>{span.cols}</span>
                  <button type="button" aria-label="Më e gjerë" disabled={span.cols >= MAX_SPAN} onClick={() => resize(span.cols + 1, span.rows)}>+</button>
                </div>
              </div>
              {t.shape !== "Bar" && (
                <div className="field">
                  <span>Gjatësia</span>
                  <div className="quantity seats-stepper">
                    <button type="button" aria-label="Më e shkurtër" disabled={span.rows <= 1} onClick={() => resize(span.cols, span.rows - 1)}>−</button>
                    <span>{span.rows}</span>
                    <button type="button" aria-label="Më e gjatë" disabled={span.rows >= MAX_SPAN} onClick={() => resize(span.cols, span.rows + 1)}>+</button>
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                // An eighth of a turn: a square table on the diagonal, as many rooms set them.
                const rotation = (t.rotation + 45) % 360;
                place({ rotation });
              }}
            >
              <Icon name="rotate" size={17} /> Rrotullo
            </button>
            {look === "3d" && t.id < 0 && <p className="helper">Pamja nga foto shtohet pasi ta ruani sallën.</p>}
            {look === "3d" && t.id > 0 && <div className="room-photo">
              {drawing?.kind === "table" ? (
                <>
                  <img className="room-drawing" src={drawing.image} alt="Tavolina e vizatuar nga foto" />
                  <div className="actions">
                    <button type="button" onClick={() => setDrawing(null)}>Hidhe</button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => {
                        const old = t.sprite;
                        run(async () => {
                          const { id } = await saveFloorAsset("table", tableName(t), drawing.image);
                          await setTableSprite(t.id, id);
                          forget(old);
                          setDrawing(null);
                        }, "Tavolina mori pamjen nga foto.");
                      }}
                    >
                      Vendose
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <PhotoButton label={t.sprite ? "Foto tjetër" : "Pamja nga foto (AI)"} kind="table" busy={busy} setBusy={setBusy} onError={setError} onDrawn={(image) => setDrawing({ kind: "table", image })} />
                  {t.sprite && (
                    <button type="button" disabled={busy} onClick={() => { const old = t.sprite; run(async () => { await setTableSprite(t.id, null); forget(old); }); }}>
                      Hiq foton
                    </button>
                  )}
                </>
              )}
            </div>}
            <div className="room-panel-foot">
              <button
                type="button"
                className="subtle-button"
                disabled={t.lines.length > 0}
                title={t.lines.length ? "Ka porosi të hapura" : undefined}
                onClick={() => {
                  // A new table taken out simply goes; a saved one waits under "Jo në sallë".
                  if (t.id < 0) changes.setAdded(({ [t.id]: _, ...rest }) => rest);
                  else toggleTable(t.id);
                  onSelect(null);
                }}
              >
                Hiqe nga salla
              </button>
              <button
                type="button"
                className="subtle-button danger"
                disabled={t.lines.length > 0}
                onClick={() => removeTable(t)}
              >
                Fshije
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

// A size or a position in the room's px: type it, or step it a grid square at a time.
function PxField({ label, value, step, min, max, onCommit }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (v) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return setText(String(value));
    const next = Math.min(max, Math.max(min, n));
    setText(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <div className="px-field">
      <span>{label}</span>
      <div className="px-stepper">
        <button type="button" aria-label={`${label}: më pak`} disabled={value <= min} onClick={() => commit(value - step)}>−</button>
        <input
          inputMode="numeric"
          aria-label={`${label} në px`}
          value={text}
          onChange={(e) => setText(e.target.value.replace(/[^0-9-]/g, ""))}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); commit(value + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? step : 1)); }
          }}
        />
        <i>px</i>
        <button type="button" aria-label={`${label}: më shumë`} disabled={value >= max} onClick={() => commit(value + step)}>+</button>
      </div>
    </div>
  );
}

// The chosen object's inspector: what it is (and swap it for another kind in the same place),
// its size and place in the room's px (1600 × 1000), its turn, a sign's text.
function ObjectPanel({ obj, onClose, onChange, onRemove }) {
  // Colour only for things that have a surface to colour (not a sign's plate or a window).
  const colorable = !["sign", "window", "door"].includes(obj.kind);
  const kind = OBJECT_KINDS[obj.kind];
  const gx = toPx(STEP_X, "x"), gy = toPx(STEP_Y, "y"); // one grid square: 50 × 50 px
  // Any change goes through fitRoom, so the object always stays inside the room.
  const apply = (patch) => { const next = { ...obj, ...patch }; onChange({ ...patch, ...fitRoom(next) }); };
  const setW = (px) => apply(kind.square ? { w: fromPx(px, "x"), h: fromPx(px, "y") } : { w: fromPx(px, "x") });
  return (
    <aside className="panel room-panel object-panel">
      <div className="object-head">
        <span className={`room-object-preview fo-${obj.kind}`} aria-hidden="true"><ObjectArt kind={obj.kind} text={obj.text} /></span>
        <div>
          <h2>{kind.name}</h2>
          <p>{toPx(obj.w, "x")} × {toPx(obj.h, "y")} px · {obj.r || 0}°</p>
        </div>
        <button type="button" className="icon-button" aria-label="Mbyll" onClick={onClose}><Icon name="close" size={18} /></button>
      </div>

      {obj.kind === "sign" && (
        <label className="field">
          <span>Teksti</span>
          <input
            defaultValue={obj.text || ""}
            maxLength={30}
            placeholder="p.sh. Hyrja, Bar, WC, Dalje emergjence"
            onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== obj.text && onChange({ text: e.target.value.trim() })}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </label>
      )}

      {colorable && (
        <section className="object-section">
          <ColorControl label="Ngjyra" color={obj.color ?? null} fallback="#68725a" onChange={(color) => onChange({ color })} />
        </section>
      )}

      <section className="object-section">
        <h3>Madhësia</h3>
        <div className="px-grid">
          {kind.square ? (
            <PxField label="Madhësia" value={toPx(obj.w, "x")} step={gx / 2} min={toPx(kind.min[0], "x")} max={ROOM_PX.y} onCommit={setW} />
          ) : (
            <>
              <PxField label={kind.fixed ? "Gjatësia" : "Gjerësia"} value={toPx(obj.w, "x")} step={gx} min={toPx(kind.min[0], "x")} max={ROOM_PX.x} onCommit={setW} />
              {!kind.fixed && <PxField label="Thellësia" value={toPx(obj.h, "y")} step={gy / 2} min={toPx(kind.min[1], "y")} max={ROOM_PX.y} onCommit={(px) => apply({ h: fromPx(px, "y") })} />}
            </>
          )}
        </div>
      </section>

      <section className="object-section">
        <h3>Pozicioni</h3>
        <div className="px-grid">
          <PxField label="Majtas–djathtas" value={toPx(obj.x, "x")} step={gx} min={0} max={ROOM_PX.x} onCommit={(px) => apply({ x: fromPx(px, "x") })} />
          <PxField label="Lart–poshtë" value={toPx(obj.y, "y")} step={gy} min={0} max={ROOM_PX.y} onCommit={(px) => apply({ y: fromPx(px, "y") })} />
        </div>
      </section>

      <section className="object-section">
        <h3>Rrotullimi</h3>
        <div className="rotation-chips" role="radiogroup" aria-label="Rrotullimi">
          {[0, 45, 90, 135, 180, 225, 270, 315].map((r) => (
            <button key={r} type="button" role="radio" aria-checked={(obj.r || 0) === r} onClick={() => apply({ r })}>{r}°</button>
          ))}
        </div>
      </section>

      <section className="object-section">
        <h3>Lloji</h3>
        <div className="kind-chips" role="radiogroup" aria-label="Lloji i objektit">
          {Object.entries(OBJECT_KINDS).map(([k, def]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={obj.kind === k}
              title={def.name}
              onClick={() => obj.kind !== k && apply({ kind: k, w: def.w, h: def.h, ...(def.text ? { text: obj.text || def.text } : {}) })}
            >
              <span className={`room-object-preview tiny fo-${k}`} aria-hidden="true"><ObjectArt kind={k} text={def.text} /></span>
              <span>{def.name}</span>
            </button>
          ))}
        </div>
      </section>

      <div className="object-foot">
        <button type="button" className="danger-soft" onClick={onRemove}><Icon name="trash" size={16} /> Hiqe</button>
      </div>
      <p className="helper object-tip">Tërhiqeni në sallë: kapet vetë te muret, objektet dhe rrjeta. Dy klikime mbi të e kopjojnë. Shigjetat e lëvizin 50 px; Alt e lë të lirë.</p>
    </aside>
  );
}
