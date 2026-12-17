import React, { useEffect, useRef, useState } from "react";
import { bill, COURSES, money, pendingUnits, posOf, since, tableName } from "./domain.js";
import { ChoiceField } from "./ChoiceField.jsx";
import { VoicePanel, useRecorder } from "./VoiceOrder.jsx";
import { parseOrder } from "./voice.js";
import { voiceOrder, handOrder } from "./api.js";
import { HandPad } from "./HandOrder.jsx";
import { DepartmentTag, Empty, Field, Icon, Search } from "./components.jsx";
import { OrderHistory } from "./OrderHistory.jsx";
import { venueSlug } from "./api.js";

const WIDE = "(min-width: 900px)";
// "09.10 · 13:21": day.month, 24-hour, never ambiguous.
const billDate = (since) => {
  const d = new Date(since || Date.now());
  const two = (n) => String(n).padStart(2, "0");
  return `${two(d.getDate())}.${two(d.getMonth() + 1)} · ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const photoOf = (p) => (p.photoAt ? `/api/product-photo/${p.id}?b=${encodeURIComponent(venueSlug)}&v=${encodeURIComponent(p.photoAt)}` : null);

// The waiter's whole job at a table, in one large popup: the menu with photos, the order
// being built beside it (stacked behind a switch on phones), and the footer's buttons —
// "Dërgo" while something hasn't gone to a station yet, else "Paguaj".
export function TableOrder({
  table,
  state,
  role,
  user,
  waiter,
  onWaiterChange,
  mode,
  setMode,
  query,
  setQuery,
  category,
  setCategory,
  products,
  available,
  update,
  notify,
  onClose,
  onSend,
  onPay,
  onPrintBill,
  onAddProducts,
  cancelling,
  setCancelling,
  headingRef,
}) {
  const [menu, setMenu] = useState(null);
  // One inline form at a time: move, handover, note.
  const [panel, setPanel] = useState(null);
  // The line being edited.
  const [editKey, setEditKey] = useState(null);
  const heading = useRef(null);
  // Wide enough for menu and order side by side; a phone keeps the Menuja / Porosia switch.
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const change = () => setWide(mq.matches);
    mq.addEventListener("change", change);
    return () => mq.removeEventListener("change", change);
  }, []);
  // Escape closes the popup, unless a menu, an inline form or the payment dialog is open.
  useEffect(() => {
    const escape = (e) => e.key === "Escape" && !menu && !panel && !document.querySelector("dialog[open]") && onClose();
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [menu, panel, onClose]);
  useEffect(() => (setMenu(null), setPanel(null), setEditKey(null)), [table.id]);
  useEffect(() => {
    if (!menu) return;
    const outside = (e) => !heading.current?.contains(e.target) && setMenu(null);
    const escape = (e) => e.key === "Escape" && setMenu(null);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const isWaiter = role === "Kamarier";
  const hasOrder = table.lines.length > 0;
  const ownerId = hasOrder ? table.waiter : waiter;
  const owner = state.waiters.find((w) => w.id === ownerId);
  // A waiter looking at a colleague's table can see it, but must claim it first.
  const foreign = isWaiter && hasOrder && table.waiter !== user.waiterId;
  // The till's shift opens by itself with the first order, so only these can block adding.
  // A manager with no waiter chosen orders as "Menaxheri" (the server makes it if needed).
  const canAdd = (Boolean(ownerId) || !isWaiter) && !foreign;
  // Why nothing can be added, said plainly (greyed products alone don't explain it).
  const blocked = !canAdd && !ownerId
      ? "Zgjidhni kamarierin lart, pranë emrit të tavolinës, për të shtuar produkte."
      : foreign
        ? `Kjo tavolinë është e ${owner?.name || "një kolegu"}. Merreni përsipër për të shtuar produkte.`
        : "";
  // How many of each product the table has, over all its lines (a note or course makes a line of its own).
  const qtyOf = new Map();
  for (const l of table.lines) qtyOf.set(l.id, (qtyOf.get(l.id) || 0) + l.qty);
  const fresh = (l) => l.qty - (l.sent || 0);
  const pending = table.lines.reduce((s, l) => s + fresh(l), 0);
  // What "Dërgo" sends now; what waits (on hold, or a course not started yet).
  const sendable = pendingUnits(table).reduce((s, l) => s + fresh(l), 0);
  const nextCourse = Math.min(
    ...table.lines.filter((l) => fresh(l) > 0 && !l.hold && l.course > (table.course || 1)).map((l) => l.course),
  );
  const waitingCourse = Number.isFinite(nextCourse) ? nextCourse : null;
  const waitingUnits = waitingCourse ? table.lines.filter((l) => fresh(l) > 0 && !l.hold && l.course === waitingCourse).reduce((s, l) => s + fresh(l), 0) : 0;
  const items = table.lines.reduce((s, l) => s + l.qty, 0);
  const b = bill(table);
  const isOwner = !isWaiter || table.waiter === user.waiterId;
  const tillName = (id) => state.pointsOfSale.find((k) => k.id === id)?.name;
  const here = posOf(state, table);
  const open = (name) => (setMenu(null), setPanel(panel === name ? null : name));
  const departmentOf = (id) => state.products.find((p) => p.id === id)?.department || "Tjetër";
  const lines = [...table.lines].sort((a, b) => (fresh(b) > 0) - (fresh(a) > 0));
  const [showHistory, setShowHistory] = useState(false);
  // Product photos on the tiles: one choice for the whole venue (Cilësimet → Porositë).
  const photos = state.orderPhotos !== false;
  // Ordering by voice: what the waiter said and the products it named (null: no panel).
  const [spoken, setSpoken] = useState(null);
  const [adding, setAdding] = useState(false);
  const orderable = () => state.products.filter((p) => p.available !== false && available(p) > 0);
  // When the waiter corrects the heard words by hand, the list follows (read on the device).
  const itemsFor = (text) => parseOrder(text, orderable()).map((x) => fit(x.product, x.qty));
  const hear = (text) => setSpoken({ text, items: itemsFor(text) });
  // Shown under the mic, inside the popup: the app's notice bar sits behind it.
  const [voiceError, setVoiceError] = useState("");
  // The recording goes to the server (Gemini), which returns what was said and which products.
  const [thinking, setThinking] = useState(false);
  const fit = (product, qty) => ({ product, max: Math.min(20, available(product)), qty: Math.min(qty, available(product)) });
  const voice = useRecorder(async (audio, preview) => {
    // No usable recording, only the live preview's words: read those on the device.
    if (!audio) return hear(preview);
    setThinking(true);
    try {
      const r = await voiceOrder(audio, "audio/wav");
      const items = r.items.map((x) => [state.products.find((p) => p.id === x.id), x.qty]).filter(([p]) => p && available(p) > 0);
      setSpoken({ text: r.heard, items: items.map(([p, qty]) => fit(p, qty)) });
    } catch (e) {
      setVoiceError(e.message);
    } finally {
      setThinking(false);
    }
  }, setVoiceError);
  // One unit per command, as tapping a tile would; stops at the first refusal (the reason shows).
  const addSpoken = async () => {
    setAdding(true);
    try {
      for (const x of spoken.items) for (let n = 0; n < x.qty; n++) if (!(await add(x.product.id))) return;
      setSpoken(null);
    } finally {
      setAdding(false);
    }
  };
  // Ordering in writing: the waiter writes on the phone as on a notepad; what's read goes
  // straight into the order (not yet sent), then the order view shows it for "Dërgo".
  const [writing, setWriting] = useState(false);
  const [reading, setReading] = useState(false);
  const [handError, setHandError] = useState("");
  const readHand = async (image, clear) => {
    setReading(true);
    setHandError("");
    try {
      const r = await handOrder(image);
      const found = r.items.map((x) => [state.products.find((p) => p.id === x.id), x.qty]).filter(([p]) => p && available(p) > 0);
      if (!found.length) {
        setHandError(r.heard ? `U lexua “${r.heard}”, por asnjë produkt i menusë. Shkruani emrin pak më qartë.` : "Shkrimi nuk u lexua. Shkruani pak më të madh dhe më qartë.");
        return;
      }
      for (const [p, qty] of found) for (let n = 0; n < Math.min(qty, available(p)); n++) if (!(await add(p.id))) return;
      clear();
      setWriting(false);
      notify(`U shtuan: ${found.map(([p, qty]) => `${qty} × ${p.name}`).join(", ")}. Shikojini dhe shtypni “Dërgo”.`);
      if (!wide) setMode("summary");
    } catch (e) {
      setHandError(e.message);
    } finally {
      setReading(false);
    }
  };
  const tickets = state.tickets.filter((k) => k.table === table.id && !k.invoice && !k.cancelledAt && !k.void);
  // One chip per place preparing this order: its station (if stations are set up), else its department.
  const placeOf = (k) => (state.stations || []).find((x) => x.id === k.station)?.name || k.department;
  const stations = [...new Set(tickets.map(placeOf))].map((place) => {
    const own = tickets.filter((k) => placeOf(k) === place);
    return { key: place, department: own[0].department, label: place !== own[0].department ? place : null, ready: own.every((k) => k.doneAt) };
  });
  const minutes = hasOrder && table.occupiedSince ? since(table.occupiedSince) : null;
  // From the menu: a plain unit. From a line's "+": one more made the same way.
  const add = (productId, details = {}) =>
    update("order.add", { tableId: table.id, productId, waiterId: ownerId, ...details });
  const sameAs = (l) => ({
    ...(l.course ? { course: l.course } : {}),
    ...(l.note ? { note: l.note } : {}),
    ...(l.allergy ? { allergy: l.allergy } : {}),
    ...(l.extras?.length ? { extras: l.extras.map((x) => x.name) } : {}),
    ...(l.hold ? { hold: true } : {}),
  });
  // One tap removes a unit; if the station already has it, it gets a cancellation slip.
  const remove = (line) =>
    update("order.remove", { tableId: table.id, productId: line.id, lineKey: line.key }, fresh(line) === 0 ? `1 × ${line.name} u anulua; reparti u njoftua.` : undefined);
  const product = (id) => state.products.find((p) => p.id === id);
  const menuView = (
          <div className={`menu-view ${writing ? "writing" : ""}`}>
            <div className="menu-tools">
              <Search label="Kërko produkt" placeholder="Kërko në menu…" value={query} onChange={setQuery} />
              {canAdd && (
                <button type="button" className={`voice-mic ${voice.recording ? "listening" : ""}`} disabled={thinking} aria-pressed={voice.recording} aria-label={voice.recording ? "Mbaro porosinë me zë" : "Porosit me zë"} onClick={() => (setSpoken(null), setVoiceError(""), voice.start())}>
                  <Icon name="mic" size={28} />
                  {voice.recording && <span>Mbaro</span>}
                </button>
              )}
              {canAdd && (
                <button type="button" className={`voice-mic hand-pen ${writing ? "listening" : ""}`} aria-pressed={writing} aria-label="Shkruaj porosinë me dorë" onClick={() => (setHandError(""), setWriting(!writing))}>
                  <Icon name="edit" size={26} />
                </button>
              )}
            </div>
            {writing && <HandPad busy={reading} error={handError} onRead={readHand} onClose={() => setWriting(false)} />}
            {voiceError && (
              <p className="voice-error" role="alert">
                <Icon name="info" size={16} /> {voiceError}
                <button type="button" className="icon-button" aria-label="Mbyll" onClick={() => setVoiceError("")}><Icon name="close" size={14} /></button>
              </p>
            )}
            {/* While the waiter talks: what's heard and, under it, the order as understood so far. */}
            {(voice.recording || thinking) && <VoicePanel live={voice.recording} thinking={thinking} seconds={voice.seconds} limit={voice.limit} preview={voice.live} items={[]} />}
            {spoken && (
              <VoicePanel
                heard={spoken.text}
                items={spoken.items}
                onText={hear}
                busy={adding}
                onChange={(id, qty) => setSpoken((s) => ({ ...s, items: s.items.map((x) => (x.product.id === id ? { ...x, qty } : x)) }))}
                onAdd={addSpoken}
                onRetry={() => (setSpoken(null), setVoiceError(""), voice.start())}
                onClose={() => setSpoken(null)}
              />
            )}
            {blocked && (
              <div className="notice warning order-blocked" role="status">
                <Icon name="info" size={18} />
                <span>{blocked}</span>
              </div>
            )}
            <div className="chip-row" aria-label="Kategoritë e menusë">
              {["Të gjitha", ...state.categories].map((c) => (
                <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>
                  {c}
                </button>
              ))}
            </div>
            <div className={`menu-grid ${photos ? "" : "no-photos"}`}>
              {products.map((p) => {
                const qty = qtyOf.get(p.id) || 0;
                const off = p.available === false;
                const out = off || available(p) <= 0;
                // The minus takes the last unit not yet sent; if all went, the last one (a cancellation slip).
                const lines = table.lines.filter((l) => l.id === p.id);
                const last = lines.findLast((l) => fresh(l) > 0) || lines.at(-1);
                return (
                  <div key={p.id} className={`menu-tile-wrap ${qty ? "in-order" : ""}`}>
                  <button
                    className={`menu-tile ${qty ? "in-order" : ""}`}
                    disabled={!canAdd || out}
                    aria-label={`Shto ${p.name}, ${money(p.price)}${qty ? `, ${qty} në porosi` : ""}`}
                    onClick={() => add(p.id)}
                  >
                    {photos && (
                      <span className="menu-tile-photo" aria-hidden="true">
                        {photoOf(p) ? <img src={photoOf(p)} alt="" loading="lazy" /> : <b>{p.name.slice(0, 1)}</b>}
                      </span>
                    )}
                    <span className="menu-tile-name">{p.name}</span>
                    <span className="menu-tile-price">{off ? "Jo në dispozicion" : out ? "Pa stok" : money(p.price)}</span>
                    {qty === 0 && (
                      <span className="menu-tile-add" aria-hidden="true">
                        <Icon name="plus" size={14} />
                      </span>
                    )}
                  </button>
                  {/* In the order: a strip of its own under the card, − count +, each part a full
                      thumb wide and apart from the card, so a minus never lands on an add. */}
                  {qty > 0 && (
                    <div className="menu-tile-stepper">
                      <button type="button" className="menu-tile-minus" aria-label={`Hiq një ${p.name}`} disabled={!canAdd || !last} onClick={() => remove(last)}>
                        <Icon name="minus" size={20} />
                      </button>
                      <span className="menu-tile-qty" key={qty} aria-live="polite">{qty}</span>
                      <button type="button" className="menu-tile-plus" aria-label={`Shto një ${p.name}`} disabled={!canAdd || out} onClick={() => add(p.id)}>
                        <Icon name="plus" size={20} />
                      </button>
                    </div>
                  )}
                  </div>
                );
              })}
            </div>
            {!products.length && (
              <div className="inline-empty">
                <p>
                  {query.trim() ? "Nuk u gjet asnjë produkt me këtë emër." : "Menuja është ende bosh."}
                  {role !== "Menaxher" && " Kërkojini menaxherit ta shtojë."}
                </p>
                {role === "Menaxher" && (
                  <button className="primary" onClick={onAddProducts}>
                    <Icon name="plus" size={16} /> Shto produkte
                  </button>
                )}
              </div>
            )}
          </div>
  );
  // Total and the next step (Paguaj / Dërgo): at the foot of the order column when the
  // menu sits beside it, at the bottom of the popup on a phone.
  const footer = hasOrder && (
        <div className="order-footer">
          <div className="order-footer-total">
            <span>
              {items} {items === 1 ? "artikull" : "artikuj"}
              {pending > 0 && <em> · {pending} pa dërguar</em>}
            </span>
            <strong>{money(b.remaining)}</strong>
          </div>
          {(b.comps > 0 || b.discount > 0 || b.paid > 0) && (
            <dl className="bill-lines" aria-label="Llogaria">
              {(b.comps > 0 || b.discount > 0) && (<><dt>Artikujt</dt><dd>{money(b.subtotal)}</dd></>)}
              {b.comps > 0 && (<><dt>Qerasje</dt><dd>−{money(b.comps)}</dd></>)}
              {b.discount > 0 && (<><dt>Ulje{table.discount?.kind === "percent" ? ` ${table.discount.value}%` : ""}</dt><dd>−{money(b.discount)}</dd></>)}
              <dt>Totali</dt><dd>{money(b.due)}</dd>
              {b.paid > 0 && (<><dt>Paguar</dt><dd>{money(b.paid)}</dd><dt className="bill-left">Mbetur</dt><dd className="bill-left">{money(b.remaining)}</dd></>)}
            </dl>
          )}
          <div className={`order-footer-actions ${sendable > 0 || waitingCourse ? "split" : ""}`}>
            {sendable > 0 ? (
              <>
                <button disabled={foreign} onClick={onPay}>
                  Paguaj
                </button>
                <button className="primary" disabled={foreign} onClick={() => onSend(table)}>
                  <Icon name="arrow" size={17} />
                  Dërgo në repartet · {sendable}
                </button>
              </>
            ) : waitingCourse ? (
              <>
                <button disabled={foreign} onClick={onPay}>
                  Paguaj
                </button>
                <button
                  className="primary"
                  disabled={foreign}
                  onClick={() => update("order.fire", { tableId: table.id, course: waitingCourse }, `filloi kursi: ${COURSES[waitingCourse]}.`)}
                >
                  <Icon name="arrow" size={17} />
                  Fillo: {COURSES[waitingCourse]} · {waitingUnits}
                </button>
              </>
            ) : (
              <button className="primary" disabled={foreign} onClick={onPay}>
                <Icon name="check" size={17} />
                Paguaj · {money(b.remaining)}
              </button>
            )}
          </div>
        </div>
  );
  const orderView = (
          <div className="order-view">
            {(table.allergy || table.note) && (
              <p className="order-note">
                {table.allergy && <b className="allergy-mark">ALERGJI: {table.allergy}</b>}
                {table.note && <span>{table.note}</span>}
              </p>
            )}
            {editKey && table.lines.some((l) => l.key === editKey) && (
              <LinePanel
                key={editKey}
                table={table}
                line={table.lines.find((l) => l.key === editKey)}
                product={product(table.lines.find((l) => l.key === editKey).id)}
                update={update}
                onClose={() => setEditKey(null)}
              />
            )}
            {stations.length > 0 && (
              <div className="station-status" aria-label="Gjendja në repartet">
                {stations.map((s) => (
                  <span key={s.key} className={s.ready ? "ready" : ""}>
                    <DepartmentTag name={s.department} />
                    {s.label && <b>{s.label}</b>}
                    {s.ready ? (
                      <>
                        <Icon name="check" size={13} /> Gati
                      </>
                    ) : (
                      "Në përgatitje"
                    )}
                  </span>
                ))}
              </div>
            )}
            {hasOrder ? (
              // Printed like the bill it becomes: table, waiter and time on top, the lines,
              // and the total at the foot, on a strip of receipt paper.
              <div className="order-bill">
                <header className="order-bill-head">
                  <strong>{tableName(table)}</strong>
                  <span>{table.area}{owner ? ` · ${owner.name}` : ""}</span>
                  <span>{billDate(table.occupiedSince)}</span>
                </header>
              <ul className="order-list">
                {lines.map((l) => {
                  const unsent = fresh(l);
                  const locked = isWaiter && unsent === 0;
                  return (
                    <li key={l.key || l.id} className={unsent > 0 ? "fresh" : ""}>
                      <div className="order-item-main">
                        <button
                          type="button"
                          className="line-name"
                          disabled={foreign}
                          aria-label={`Ndrysho ${l.name}: shënim, shtesa, kurs`}
                          onClick={() => setEditKey(editKey === l.key ? null : l.key)}
                        >
                          {l.name}
                        </button>
                        {(l.extras?.length > 0 || l.note || l.allergy || l.course > 0 || (l.hold && unsent > 0)) && (
                          <span className="line-details">
                            {l.course > 0 && <span className="course-mark">{COURSES[l.course]}</span>}
                            {l.hold && unsent > 0 && <span className="hold-mark">Në pritje</span>}
                            {l.allergy && <b className="allergy-mark">ALERGJI: {l.allergy}</b>}
                            {l.extras?.map((x) => <span key={x.name}>+ {x.name}</span>)}
                            {l.note && <em>{l.note}</em>}
                          </span>
                        )}
                        <small>
                          <DepartmentTag name={departmentOf(l.id)} />
                          {l.comp > 0 && <span className="comp-mark">{l.comp} qerasur</span>}
                          {unsent > 0 ? (
                            <span className="pending-mark">
                              {l.sent ? `${unsent} e re · ${l.sent} dërguar` : "E re"}
                            </span>
                          ) : (
                            <span className="sent-mark">
                              <Icon name="check" size={12} /> Dërguar
                            </span>
                          )}
                        </small>
                      </div>
                      <div className="quantity">
                        <button
                          // Sent to a station: a waiter can't take it back, but a tap says why
                          // (a disabled button on a tablet just looks broken).
                          disabled={foreign}
                          aria-disabled={locked || undefined}
                          title={locked ? "Dërguar në repart — vetëm menaxheri mund ta heqë" : undefined}
                          aria-label={`Hiq një ${l.name}`}
                          onClick={() =>
                            locked
                              ? notify(`${l.name} është dërguar te reparti. Vetëm menaxheri mund ta heqë: thërrisni menaxherin.`, "error")
                              : remove(l)
                          }
                        >
                          −
                        </button>
                        <span>{l.qty}</span>
                        <button
                          disabled={!canAdd || !product(l.id) || available(product(l.id)) <= 0}
                          aria-label={`Shto një ${l.name}`}
                          onClick={() => add(l.id, sameAs(l))}
                        >
                          +
                        </button>
                      </div>
                      <b>{money(l.price * (l.qty - (l.comp || 0)))}</b>
                    </li>
                  );
                })}
              </ul>
                <div className="order-bill-sum">
                  {(b.comps > 0 || b.discount > 0) && <p><span>Artikujt</span><span>{money(b.subtotal)}</span></p>}
                  {b.comps > 0 && <p><span>Qerasje</span><span>−{money(b.comps)}</span></p>}
                  {b.discount > 0 && <p><span>Ulje</span><span>−{money(b.discount)}</span></p>}
                  <p className="order-bill-total"><span>Totali</span><span>{money(b.due)}</span></p>
                  {b.paid > 0 && <p><span>Paguar</span><span>−{money(b.paid)}</span></p>}
                </div>
              </div>
            ) : (
              <Empty
                icon="coffee"
                title="Tavolina është bosh"
                action={
                  !wide && (
                    <button className="primary" onClick={() => setMode("add")}>
                      <Icon name="plus" size={16} /> Hap menunë
                    </button>
                  )
                }
              >
                {wide ? "Prekni një produkt majtas për ta shtuar në porosi." : "Shtoni produktet nga menuja."}
              </Empty>
            )}
            {hasOrder && showHistory && (
              <section className="order-history-panel" aria-label="Historiku i porosisë">
                <h3>Historiku</h3>
                <OrderHistory tableId={table.id} refreshKey={JSON.stringify(table.lines) + table.waiter} />
              </section>
            )}
          </div>
  );

  return (
    <section className="order" aria-label={`Porosia: ${tableName(table)}`}>
      <div className="order-heading" ref={heading}>
        <div className="order-heading-text">
          <h2 ref={headingRef} tabIndex={-1}>
            {tableName(table)}
          </h2>
          <p>
            <span>{table.area}</span>
            {isWaiter || !state.waiters.some((w) => w.active) ? (
              <span>{owner?.name || "Menaxheri"}</span>
            ) : (
              <span>
                <button
                  type="button"
                  className="waiter-chip"
                  aria-haspopup="menu"
                  aria-expanded={menu === "waiter"}
                  onClick={() => setMenu(menu === "waiter" ? null : "waiter")}
                >
                  {owner?.name || "Zgjidh kamarierin"}
                  <Icon name="chevronDown" size={13} />
                </button>
              </span>
            )}
            {minutes !== null && <span>{minutes}</span>}
          </p>
        </div>
        <div className="order-heading-actions">
          {hasOrder && (
            <button
              className="icon-button"
              aria-label="Më shumë veprime"
              aria-haspopup="menu"
              aria-expanded={menu === "more"}
              onClick={() => setMenu(menu === "more" ? null : "more")}
            >
              <Icon name="more" />
            </button>
          )}
          <button className="icon-button" onClick={onClose} aria-label="Kthehu te tavolinat">
            <Icon name="close" />
          </button>
        </div>
        {menu === "more" && (
          <div className="order-popover right" role="menu">
            {/* The order: note, bill, history. */}
            {isOwner && (
              <button role="menuitem" onClick={() => open("note")}>
                <Icon name="edit" size={17} />
                Shënim / alergji
              </button>
            )}
            <button role="menuitem" onClick={() => (setMenu(null), onPrintBill(table))}>
              <Icon name="print" size={17} />
              Printo para-faturën
            </button>
            <button role="menuitem" onClick={() => (setMenu(null), setMode("summary"), setShowHistory(!showHistory))}>
              <Icon name="clock" size={17} />
              {showHistory ? "Fshih historikun" : "Historiku"}
            </button>
            {/* The table: where it sits and who serves it. */}
            {isOwner && <hr className="menu-sep" />}
            {isOwner && (
              <button role="menuitem" onClick={() => open("move")}>
                <Icon name="arrow" size={17} />
                Zhvendos ose bashko
              </button>
            )}
            {isOwner && (
              <button role="menuitem" onClick={() => open("handover")}>
                <Icon name="people" size={17} />
                Dorëzo te kolegu
              </button>
            )}
            {/* The manager's: cancelling the order. */}
            {!isWaiter && <hr className="menu-sep" />}
            {!isWaiter && (
              <button role="menuitem" className="danger" onClick={() => (setMenu(null), setCancelling(true))}>
                <Icon name="close" size={17} />
                Anulo porosinë
              </button>
            )}
          </div>
        )}
        {menu === "waiter" && (
          <div className="order-popover" role="menu">
            {state.waiters
              .filter((w) => w.active || w.id === ownerId)
              .map((w) => (
                <button
                  key={w.id}
                  role="menuitemradio"
                  aria-checked={w.id === ownerId}
                  onClick={() => (setMenu(null), w.id !== ownerId && onWaiterChange(w.id))}
                >
                  {w.name}
                  {w.id === ownerId && <Icon name="check" size={16} />}
                </button>
              ))}
          </div>
        )}
      </div>

      <div className="order-body">
        {foreign && (
          <div className="claim-banner">
            <span>
              Kjo tavolinë është e <b>{owner?.name || "një kolegu"}</b>.
            </span>
            <button
              className="primary"
              onClick={() => update("order.assign", { tableId: table.id, waiterId: user.waiterId })}
            >
              Merre tavolinën
            </button>
          </div>
        )}
        {cancelling && (
          <form
            className="stack-form order-cancel-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const reason = new FormData(e.currentTarget).get("reason");
              const data = await update("order.cancel", { tableId: table.id, reason }, "Porosia u anulua dhe tavolina u lirua.");
              if (data) {
                setCancelling(false);
                onClose();
              }
            }}
          >
            <Field label="Arsyeja e anulimit" name="reason" minLength={3} maxLength={200} required placeholder="p.sh. Klienti u largua" autoFocus />
            <p className="helper">Anulohet porosia e papaguar; reparteve u shkon fleta "Anuluar".</p>
            <div className="actions">
              <button type="button" onClick={() => setCancelling(false)}>Kthehu</button>
              <button className="danger-button">Anulo porosinë</button>
            </div>
          </form>
        )}

        {panel === "move" && (
          <MovePanel
            state={state}
            table={table}
            here={here}
            tillName={tillName}
            onCancel={() => setPanel(null)}
            onMove={async (to, merge) => {
              const data = await update(
                "order.move",
                { tableId: table.id, toTableId: to, merge },
                merge ? `llogaria u bashkua me: ${tableName(to, state.tables)}.` : `porosia kaloi te: ${tableName(to, state.tables)}.`,
              );
              if (data) (setPanel(null), onClose());
            }}
          />
        )}
        {panel === "handover" && (
          <form
            className="stack-form order-panel"
            onSubmit={async (e) => {
              e.preventDefault();
              const waiterId = Number(new FormData(e.currentTarget).get("waiterId"));
              const name = state.waiters.find((w) => w.id === waiterId)?.name;
              if (await update("order.handover", { tableId: table.id, waiterId }, `tavolina iu dorëzua ${name}.`)) setPanel(null);
            }}
          >
            <ChoiceField
              label="Dorëzo te"
              name="waiterId"
              options={state.waiters
                .filter((w) => w.active && w.id !== table.waiter && (!w.area || w.area === table.area))
                .map((w) => ({ value: String(w.id), label: w.name }))}
            />
            <p className="helper">Kolegu e merr tavolinën me gjithë porosinë dhe pagesat e bëra.</p>
            <div className="actions">
              <button type="button" onClick={() => setPanel(null)}>Kthehu</button>
              <button className="primary">Dorëzo</button>
            </div>
          </form>
        )}

        {panel === "note" && <OrderNotePanel table={table} state={state} update={update} onClose={() => setPanel(null)} />}

        {!wide && (
        <div className="order-segment" role="tablist" aria-label="Pamja e porosisë">
          <button role="tab" aria-selected={mode === "add"} onClick={() => setMode("add")}>
            Menuja
          </button>
          <button role="tab" aria-selected={mode === "summary"} onClick={() => setMode("summary")}>
            Porosia
            {items > 0 && <span className="segment-count">{items}</span>}
          </button>
        </div>
        )}

        {wide ? (
          <div className="order-split">
            <div className="order-split-menu">{menuView}</div>
            <div className="order-split-order" aria-label="Porosia">
              <div className="order-split-scroll">{orderView}</div>
              {footer}
            </div>
          </div>
        ) : mode === "add" ? (
          menuView
        ) : (
          orderView
        )}
      </div>

      {/* Phones: Paguaj / Dërgo only on Porosia; on Menuja they'd sit under the waiter's thumb. */}
      {!wide && mode !== "add" && footer}
    </section>
  );
}

// Where the order goes: an empty table takes it; a table with an order merges the two
// bills, after a second tap. Between tills it says where the bill will be paid.
function MovePanel({ state, table, here, tillName, onCancel, onMove }) {
  const [to, setTo] = useState("");
  const target = state.tables.find((t) => t.id === Number(to));
  const otherTill = target && posOf(state, target) !== here;
  const options = state.tables
    .filter((t) => t.active && t.id !== table.id)
    .map((t) => ({
      value: String(t.id),
      label: `${tableName(t)} · ${t.area}${t.lines.length ? " · ka porosi" : " · e lirë"}`,
    }));
  return (
    <div className="stack-form order-panel">
      <ChoiceField label="Zhvendos te" value={to} options={[{ value: "", label: "Zgjidhni tavolinën" }, ...options]} onChange={setTo} />
      {target && (
        <p className="helper">
          {target.lines.length
            ? `${tableName(target)} ka porosinë e vet: dy llogaritë bashkohen në një.`
            : `Porosia, pagesat dhe fletët e reparteve kalojnë te: ${tableName(target)}.`}
          {otherTill &&
            ` ${tableName(target)} i përket kasës "${tillName(posOf(state, target))}": llogaria do të paguhet atje.${
              table.payments?.length ? " Kjo llogari ka pagesa të pjesshme, prandaj nuk mund të kalojë në kasë tjetër." : ""
            }`}
        </p>
      )}
      <div className="actions">
        <button type="button" onClick={onCancel}>Kthehu</button>
        <button className="primary" disabled={!target} onClick={() => onMove(target.id, target.lines.length > 0)}>
          {target?.lines.length ? "Bashko llogaritë" : "Zhvendos"}
        </button>
      </div>
    </div>
  );
}

// Comps (qerasje), manager only: one reason, then +/− per line. Kept off the order lines
// so every line reads the same.
function LinePanel({ table, line, product, update, onClose }) {
  const unsent = line.qty - (line.sent || 0);
  const [one, setOne] = useState(false);
  const extras = product?.extras || [];
  const save = async (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const payload = {
      tableId: table.id,
      lineKey: line.key,
      note: f.get("note") || "",
      allergy: f.get("allergy") || "",
      extras: [...f.getAll("extras"), ...[...new Set(extras.filter((x) => x.group).map((x) => x.group))].map((g) => f.get(`extras:${g}`)).filter(Boolean)],
      ...(line.sent ? {} : { course: line.course || 0 }),
      ...(unsent ? { hold: f.get("hold") === "on" } : {}),
      ...(one ? { one: true, course: line.course || 0 } : {}),
      ...(f.get("reason") ? { reason: f.get("reason") } : {}),
    };
    if (await update("order.edit", payload, `${line.name}: u ndryshua.`)) onClose();
  };
  return (
    <form className="stack-form order-panel line-panel" onSubmit={save}>
      <strong>{line.name}</strong>
      {line.qty > 1 && unsent > 0 && (
        <label className="check-row">
          <input type="checkbox" checked={one} onChange={(e) => setOne(e.target.checked)} />
          Vetëm për 1 copë (rresht më vete)
        </label>
      )}
      <Field label="Shënim" name="note" defaultValue={line.note || ""} maxLength={200} placeholder="p.sh. pa qepë, mesatar" />
      <Field label="Alergji" name="allergy" defaultValue={line.allergy || ""} maxLength={200} placeholder="p.sh. arra, gluten" />
      {extras.length > 0 && (
        <fieldset className="printer-choice">
          <legend>Variante dhe shtesa</legend>
          {extras.map((x) => (
            <label key={x.name}>
              {/* An option of a group is one choice (radio); an add-on is a tick. */}
              <input
                type={x.group ? "radio" : "checkbox"}
                name={x.group ? `extras:${x.group}` : "extras"}
                value={x.name}
                defaultChecked={(line.extras || []).some((y) => y.name === x.name)}
              />
              {x.group && <small>{x.group} · </small>}
              {x.name}
              {x.price > 0 && <small> +{money(x.price)}</small>}
            </label>
          ))}
        </fieldset>
      )}
      {unsent > 0 && (
        <label className="check-row">
          <input type="checkbox" name="hold" defaultChecked={Boolean(line.hold)} />
          Mbaje në pritje (nuk dërgohet derisa ta lëshoni)
        </label>
      )}
      {line.sent > 0 && !one && (
        <Field
          label={`Arsyeja (${line.sent} copë janë te reparti: merr njoftim)`}
          name="reason"
          maxLength={200}
          placeholder="p.sh. klienti ndryshoi kërkesën"
        />
      )}
      <div className="actions">
        <button type="button" onClick={onClose}>Mbyll</button>
        {line.sent > 0 && (
          <button
            type="button"
            onClick={async (e) => {
              const reason = e.currentTarget.form.elements.reason?.value || "";
              if (await update("order.remake", { tableId: table.id, lineKey: line.key, reason }, `1 × ${line.name} po ripërgatitet.`)) onClose();
            }}
          >
            Ripërgatit 1
          </button>
        )}
        <button className="primary">Ruaj</button>
      </div>
    </form>
  );
}

// The order's own note and allergy; once anything is at a station, a change needs a
// reason and every station is told.
function OrderNotePanel({ table, state, update, onClose }) {
  const sent = state.tickets.some((k) => k.table === table.id && !k.invoice && !k.cancelledAt);
  return (
    <form
      className="stack-form order-panel"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const payload = { tableId: table.id, note: f.get("note") || "", allergy: f.get("allergy") || "", ...(f.get("reason") ? { reason: f.get("reason") } : {}) };
        if (await update("order.note", payload, "shënimi i porosisë u ruajt.")) onClose();
      }}
    >
      <Field label="Shënim për porosinë" name="note" defaultValue={table.note || ""} maxLength={200} placeholder="p.sh. ditëlindje, sillni tortën në fund" autoFocus />
      <Field label="Alergji (vlen për gjithë tavolinën)" name="allergy" defaultValue={table.allergy || ""} maxLength={200} placeholder="p.sh. celiak" />
      {sent && <Field label="Arsyeja (repartet marrin njoftim)" name="reason" maxLength={200} />}
      <div className="actions">
        <button type="button" onClick={onClose}>Kthehu</button>
        <button className="primary">Ruaj</button>
      </div>
    </form>
  );
}
