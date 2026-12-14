import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { venueSlug } from "./api.js";
import { Icon } from "./components.jsx";
import { isStaff } from "./domain.js";

// First-run guide for managers: a pulsing dot on the button to use and a box beside it
// saying what it's for, step by step through the main setup. Seen once per device and
// venue; "Udhëzuesi" in the top bar runs it again.
export const tourSeenKey = `bluebar-tour-seen:${venueSlug}`;

// What the guide checks off: [step it opens, label, done in this state, optional].
const ITEMS = [
  ["products", "Produktet", (s) => s.products.length > 0],
  // Made by themselves with the first product, and the manager takes orders without staff:
  // nice to have, not steps to finish.
  ["departments", "Repartet dhe kategoritë", (s) => s.departments.length > 0 && s.categories.length > 0, true],
  ["floor", "Salla", (s) => s.tables.some((t) => t.active)],
  ["waiters", "Kamarierët", (s) => s.waiters.some((w) => w.active && isStaff(w)), true],
  ["printers", "Printerët", (s) => s.printers.length > 0, true],
  ["fiscal", "Fiskalizimi", (s) => Boolean(s.fiscal?.enabled), true],
];

// page/tab: where the step happens. sel + on: the element to point at (the first visible
// one whose text matches); alt: the one to point at when that is hidden (the phone layout),
// with altText. Neither on screen: the box sits centred. item: the ITEMS row it ticks off.
const STEPS = [
  {
    list: true,
    title: "Mirë se vini në BlueBar",
    text: "Mjaftojnë dy hapa: produktet dhe salla. Të tjerat, kur t'ju duhen. Çdo hap merr ✓ sapo ta keni bërë. Mund ta mbyllni kurdo dhe ta rinisni nga \"Udhëzuesi\" lart.",
  },
  {
    item: "products", page: "Tavolinat", sel: "nav button", on: "Produktet",
    alt: [".nav-more", ""], altText: "Menuja e lokalit. Te \"Më shumë\" hapni Produktet për të shtuar çdo produkt me çmimin e tij.",
    title: "1. Produktet",
    text: "Menuja e lokalit. Hyni këtu për të shtuar çdo produkt me çmimin e tij.",
  },
  {
    item: "products", page: "Produktet", sel: ".title-actions button", on: "Importo",
    title: "Importo menunë",
    text: "Keni menunë në letër ose PDF? Fotografojeni: AI lexon produktet dhe çmimet për ju.",
  },
  {
    item: "products", page: "Produktet", sel: ".title-actions button", on: "Shto produkt",
    title: "Ose një nga një",
    text: "Mjaftojnë emri dhe çmimi: reparti dhe kategoria krijohen vetë.",
  },
  {
    item: "departments", page: "Cilësimet", tab: "Repartet dhe kategoritë", sel: ".settings-tabs button", on: "Repartet dhe kategoritë",
    title: "2. Repartet dhe kategoritë",
    text: "Krijohen vetë me produktet. Këtu i riemërtoni ose shtoni të tjera: repartet (bar, kuzhinë) dhe kategoritë e menusë.",
  },
  {
    item: "floor", page: "Tavolinat", sel: "button", on: "Ndrysho sallën", alt: ["button", "Ndërto sallën"],
    title: "3. Salla",
    text: "Shtoni tavolinat (\"Krijo 8 tavolina\" i shton me një prekje), pastaj i lëvizni ashtu siç janë në lokal.",
  },
  {
    item: "waiters", page: "Cilësimet", tab: "Kamarierët", sel: ".settings-tabs button", on: "Kamarierët",
    title: "4. Kamarierët",
    text: "Menaxheri merr porosi vetë. Kur keni staf, shtoni çdo kamarier me PIN-in e vet për ta hapur në telefon.",
  },
  {
    item: "printers", page: "Cilësimet", tab: "Printerët", sel: ".settings-tabs button", on: "Printerët",
    title: "5. Printerët",
    text: "Lidhni printerin e faturave dhe të reparteve. Pa printer, fletët shihen te ekrani Repartet.",
  },
  {
    item: "fiscal", page: "Cilësimet", tab: "Fiskalizimi", sel: ".settings-tabs button", on: "Fiskalizimi",
    title: "6. Fiskalizimi",
    text: "Lidhni BlueBill që faturat të shkojnë te tatimet. Provojeni fillimisht në mënyrën test.",
  },
  { list: true, page: "Tavolinat" },
];

const visible = (sel, on) =>
  [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(on) && e.getClientRects().length);

export function Tour({ state, go, onClose }) {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState(null);
  const [alt, setAlt] = useState(false);
  const [, setSize] = useState("");
  // The box's real height, measured before it is painted: centring on a guess put it low.
  const [H, setH] = useState(180);
  const box = useRef(null);
  const step = STEPS[i];
  const last = i === STEPS.length - 1;
  const done = Object.fromEntries(ITEMS.map(([id, , ok]) => [id, ok(state)]));
  const required = ITEMS.filter((it) => !it[3]);
  const ready = required.filter(([id]) => done[id]).length;

  useLayoutEffect(() => {
    const h = box.current?.offsetHeight;
    if (h && h !== H) setH(h);
  });

  useEffect(() => {
    if (step.page) go(step.page, step.tab);
    setRect(null);
    setAlt(false);
    let el = null;
    // The page renders after go(), and the target may move (scroll, resize): follow it.
    const follow = () => {
      if (!el?.isConnected || !el.getClientRects().length) {
        const main = step.sel && visible(step.sel, step.on);
        el = main || (step.alt && visible(...step.alt));
        setAlt(!main && Boolean(el));
        el?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
      }
      const r = el?.getBoundingClientRect();
      setRect((p) => (!r ? null : p && p.top === r.top && p.left === r.left && p.width === r.width ? p : { top: r.top, left: r.left, width: r.width, height: r.height }));
    };
    const timer = setInterval(follow, 150);
    follow();
    return () => clearInterval(timer);
  }, [i]);

  useEffect(() => {
    const key = (e) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") setI((n) => Math.min(n + 1, STEPS.length - 1));
      else if (e.key === "ArrowLeft") setI((n) => Math.max(n - 1, 0));
    };
    // The box's place is worked out from the window size: lay it out again when that changes (rotation).
    const resize = () => setSize(`${innerWidth}x${innerHeight}`);
    addEventListener("keydown", key);
    addEventListener("resize", resize);
    return () => {
      removeEventListener("keydown", key);
      removeEventListener("resize", resize);
    };
  }, []);

  // The box beside the target: right of it if it fits, else below, else above; always on screen.
  const W = Math.min(step.list ? 380 : 340, innerWidth - 32);
  let pos = { left: (innerWidth - W) / 2, top: Math.max(16, (innerHeight - H) / 2) };
  if (rect) {
    const pad = 18;
    if (rect.left + rect.width + pad + W < innerWidth - 16) pos = { left: rect.left + rect.width + pad, top: rect.top + rect.height / 2 - H / 2 };
    else if (rect.top + rect.height + pad + H < innerHeight - 16) pos = { left: rect.left + rect.width / 2 - W / 2, top: rect.top + rect.height + pad };
    else pos = { left: rect.left + rect.width / 2 - W / 2, top: rect.top - pad - H };
    pos.left = Math.max(16, Math.min(pos.left, innerWidth - W - 16));
    pos.top = Math.max(16, Math.min(pos.top, innerHeight - H - 16));
  }

  const title = last ? (ready === required.length ? "Lokali është gati" : "Edhe pak") : step.title;
  const text = last
    ? ready === required.length
      ? "Produktet dhe salla janë gati: mund të filloni shërbimin. Kamarierët, printerët dhe fiskalizimi mund të shtohen kur të doni."
      : "Shtypni një hap pa ✓ për të vazhduar aty ku mbetët."
    : alt && step.altText ? step.altText : step.text;

  return (
    <div className="tour" aria-live="polite">
      <div
        className={`tour-spot ${rect ? "" : "none"}`}
        style={rect ? { top: rect.top - 6, left: rect.left - 6, width: rect.width + 12, height: rect.height + 12 } : undefined}
      />
      {rect && <span className="tour-dot" style={{ top: rect.top - 6, left: rect.left + rect.width + 6 }} />}
      <div key={i} ref={box} className="tour-box" role="dialog" aria-labelledby="tour-title" style={{ ...pos, width: W, ...(!rect && { transition: "none" }) }}>
        <div className="tour-head">
          <h2 id="tour-title">{title}</h2>
          {step.item && done[step.item] && (
            <span className="tour-done"><Icon name="check" size={13} />Kryer</span>
          )}
          <button type="button" className="icon-button" onClick={onClose} aria-label="Mbyll udhëzuesin">
            <Icon name="close" size={16} />
          </button>
        </div>
        <p>{text}</p>
        {step.list && (
          <>
            <div className="tour-progress" role="progressbar" aria-valuemin={0} aria-valuemax={required.length} aria-valuenow={ready} aria-label="Hapat kryesorë">
              <span style={{ width: `${(ready / required.length) * 100}%` }} />
            </div>
            <small className="tour-count">{ready} nga {required.length} hapat kryesorë gati</small>
            <ol className="tour-list">
              {ITEMS.map(([id, label, , optional], n) => (
                <li key={id}>
                  <button type="button" className={done[id] ? "done" : undefined} onClick={() => setI(STEPS.findIndex((s) => s.item === id))}>
                    <span className="tour-check" aria-hidden="true">{done[id] ? <Icon name="check" size={13} /> : n + 1}</span>
                    <span>{label}</span>
                    {optional && <small>opsionale</small>}
                    <span className="sr-only">{done[id] ? "kryer" : "pa kryer"}</span>
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}
        <div className="tour-foot">
          <span className="tour-dots" aria-label={`Hapi ${i + 1} nga ${STEPS.length}`}>
            {STEPS.map((s, n) => <i key={n} className={[n === i && "on", s.item && done[s.item] && "ok"].filter(Boolean).join(" ") || undefined} />)}
          </span>
          {i > 0 && <button type="button" onClick={() => setI(i - 1)}>Prapa</button>}
          <button type="button" className="primary" autoFocus onClick={() => (last ? onClose() : setI(i + 1))}>
            {last ? "Përfundo" : i === 0 ? "Fillo" : "Tjetër"}
          </button>
        </div>
      </div>
    </div>
  );
}
