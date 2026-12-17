import React, { useEffect, useRef, useState } from "react";
import { Icon } from "./components.jsx";

// The waiter's notepad on the phone: write the order with a finger, as on paper; "Lexo" sends
// the writing to be read (server: Gemini), and the products go into the order.
export function HandPad({ busy, error, onRead, onClose }) {
  const canvas = useRef(null);
  const strokes = useRef([]);
  const [count, setCount] = useState(0);

  // The canvas matches its box at the screen's pixel density; strokes are kept in CSS pixels.
  const redraw = () => {
    const c = canvas.current;
    const ratio = window.devicePixelRatio || 1;
    const ctx = c.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#13202e";
    for (const s of strokes.current) {
      ctx.beginPath();
      s.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (s.length === 1) ctx.lineTo(s[0][0] + 0.1, s[0][1]);
      ctx.stroke();
    }
  };
  useEffect(() => {
    const c = canvas.current;
    const fit = () => {
      const ratio = window.devicePixelRatio || 1;
      c.width = Math.round(c.clientWidth * ratio);
      c.height = Math.round(c.clientHeight * ratio);
      redraw();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);

  const at = (e) => {
    const r = canvas.current.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const down = (e) => {
    if (busy) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    strokes.current.push([at(e)]);
    redraw();
  };
  const move = (e) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const s = strokes.current.at(-1);
    for (const p of e.nativeEvent.getCoalescedEvents?.() || [e.nativeEvent]) s.push(at(p));
    redraw();
  };
  const up = () => setCount(strokes.current.length);
  const undo = () => (strokes.current.pop(), redraw(), setCount(strokes.current.length));
  const clear = () => ((strokes.current = []), redraw(), setCount(0));

  // Black on white, at most 1000 px wide: small to send, clear to read.
  const read = () => {
    const c = canvas.current;
    const scale = Math.min(1, 1000 / c.width);
    const out = document.createElement("canvas");
    out.width = Math.round(c.width * scale);
    out.height = Math.round(c.height * scale);
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(c, 0, 0, out.width, out.height);
    onRead(out.toDataURL("image/jpeg", 0.85).split(",")[1], clear);
  };

  return (
    <section className="hand-pad" aria-label="Shkruaj porosinë me dorë">
      <div className="hand-pad-head">
        <strong>Shkruani porosinë</strong>
        <span>si në bllok: “2 esp, 1 makiato, 3 korça”</span>
        <button type="button" className="icon-button" aria-label="Mbyll bllokun" onClick={onClose} disabled={busy}>
          <Icon name="close" size={20} />
        </button>
      </div>
      <canvas
        ref={canvas}
        className={`hand-pad-paper ${busy ? "reading" : ""}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        aria-label="Fusha e shkrimit"
      />
      {error && (
        <p className="voice-error" role="alert">
          <Icon name="info" size={16} /> {error}
        </p>
      )}
      <div className="hand-pad-actions">
        <button type="button" onClick={undo} disabled={!count || busy}>Zhbëj</button>
        <button type="button" onClick={clear} disabled={!count || busy}>Fshi</button>
        <button type="button" className="primary" onClick={read} disabled={!count || busy}>
          {busy ? "Po lexohet…" : <><Icon name="check" size={18} /> Lexo dhe shto</>}
        </button>
      </div>
    </section>
  );
}
