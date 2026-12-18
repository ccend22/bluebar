import React, { useEffect, useId } from "react";

// BlueBar's mark: the "b." drawn once, white on whatever tile holds it.
// BlueBar's mark: the blue line folding into a "b", the navy bar over it, straight on the page
// (no tile). On a dark page set --mark-bar to a light colour, or the navy bar disappears.
export const BrandMark = () => (
  <svg viewBox="-12 -12 344 344" width="100%" height="100%" aria-hidden="true">
    <g fill="none" strokeWidth="46" strokeLinecap="round" strokeLinejoin="round">
      <path stroke="#2399ec" d="M23 23V262a35 35 0 0 0 35 35H262a35 35 0 0 0 35-35V150a35 35 0 0 0-35-35H150a35 35 0 0 0-35 35V170a35 35 0 0 0 35 35H207" />
      <path style={{ stroke: "var(--mark-bar, #0e1b3d)" }} d="M160 23H297" />
    </g>
  </svg>
);

const paths = {
  tables: (
    <>
      <rect x="4" y="4" width="6" height="6" rx="1.5" />
      <rect x="14" y="4" width="6" height="6" rx="1.5" />
      <rect x="4" y="14" width="6" height="6" rx="1.5" />
      <rect x="14" y="14" width="6" height="6" rx="1.5" />
    </>
  ),
  receipt: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z" />
      <path d="M9 7h6M9 11h6M9 15h3" />
    </>
  ),
  stock: (
    <>
      <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8M12 13v9M7.5 5.5l9 5" />
    </>
  ),
  menu: (
    <>
      <path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H4V4Zm9 3a3 3 0 0 1 3-3h4v15h-3a4 4 0 0 0-4 2" />
      <path d="M7 8h3M7 12h3M16 8h1M16 12h1" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 4 4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  eye: (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M4 4l16 16M9.9 5.8A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.7 3.5M6.3 7.6C3.9 9.3 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.4 0 2.6-.3 3.7-.8" />
      <path d="M10 10.1a2.8 2.8 0 0 0 3.9 3.9" />
    </>
  ),
  arrow: <path d="m9 5 7 7-7 7" />,
  diagonal: <path d="M7 17 17 7M9 7h8v8" />,
  truck: <path d="M3 7h11v9H3zM14 10h4l3 3v3h-7M7.5 19.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17.5 19.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z" />,
  home: <path d="M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-5h4v5" />,
  bolt: <path d="M13 3 5 14h6l-1 7 8-11h-6l1-7z" />,
  wrench: <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" />,
  megaphone: <path d="M4 10v4h3l7 4V6l-7 4H4zM17.5 9a3 3 0 0 1 0 6M7 14l1 5h2" />,
  tag: <path d="M3 12V4h8l10 10-8 8L3 12zM7.5 8.5h.01" />,
  star: <path d="m12 4 2.5 5 5.5.8-4 3.9.9 5.5L12 16.6l-4.9 2.6.9-5.5-4-3.9 5.5-.8z" />,
  music: <path d="M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z" />,
  gift: <path d="M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7c-1.5-3-5-3-5-1s3 1 5 1zm0 0c1.5-3 5-3 5-1s-3 1-5 1z" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />,
  chevronDown: <path d="m5 9 7 7 7-7" />,
  back: <path d="m14 5-7 7 7 7" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  check: <path d="m5 12 4 4L19 6" />,
  backspace: (
    <>
      <path d="M9 6h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-6-6 6-6Z" />
      <path d="m11 10 4 4m0-4-4 4" />
    </>
  ),
  print: (
    <>
      <path d="M7 8V3h10v5M7 17H4V9h16v8h-3M7 14h10v7H7z" />
      <path d="M16 11h1" />
    </>
  ),
  edit: (
    <>
      <path d="m15 4 5 5-11 11H4v-5L15 4Zm-2 2 5 5" />
    </>
  ),
  coffee: (
    <>
      <path d="M5 8h11v7a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5V8ZM16 9h2a3 3 0 0 1 0 6h-2M4 22h14M8 3v2M12 2v3" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7v1" />
    </>
  ),
  card: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 10h18M6 15h4" />
    </>
  ),
  cash: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <circle cx="12" cy="12" r="3" />
      <path d="M5 9h1M18 15h1" />
    </>
  ),
  power: (
    <>
      <path d="M12 2v10" />
      <path d="M6.4 5.6a8 8 0 1 0 11.2 0" />
    </>
  ),
  location: (
    <>
      <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  rotate: (
    <>
      <path d="M3 12a9 9 0 1 1 3 6.7" />
      <path d="M3 21v-6h6" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M4.2 7.4l2.1 1.2M17.7 15.4l2.1 1.2M4.2 16.6l2.1-1.2M17.7 8.6l2.1-1.2" />
      <circle cx="12" cy="12" r="7.2" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  chart: (
    <>
      <path d="M4 20V10M12 20V4M20 20v-7" />
      <path d="M3 20h18" />
    </>
  ),
  list: (
    <>
      <path d="M9 6h12M9 12h12M9 18h12" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  sparkle: (
    <>
      <path d="M10 3.5l1.6 4.4a3 3 0 0 0 1.8 1.8l4.4 1.6-4.4 1.6a3 3 0 0 0-1.8 1.8L10 19.1l-1.6-4.4a3 3 0 0 0-1.8-1.8L2.2 11.3l4.4-1.6a3 3 0 0 0 1.8-1.8z" />
      <path d="M18.5 2.5v4M16.5 4.5h4" />
    </>
  ),
  paperclip: <path d="M20 11.5 12.5 19a5 5 0 0 1-7.1-7.1l7.8-7.8a3.3 3.3 0 0 1 4.7 4.7l-7.6 7.6a1.7 1.7 0 0 1-2.4-2.4L14.8 7" />,
  clipboard: (
    <>
      <rect x="5" y="4.5" width="14" height="17" rx="2.5" />
      <rect x="9" y="2.5" width="6" height="4" rx="1.2" />
    </>
  ),
  upload: (
    <>
      <path d="M7 17.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.6 1.46 3.75 3.75 0 0 1-.5 7.5" />
      <path d="M12 21v-9M8.5 15.5 12 12l3.5 3.5" />
    </>
  ),
};
export function Icon({ name, size = 20, ...props }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={name}
      {...props}
    >
      {paths[name] || paths.info}
    </svg>
  );
}
export function Search({
  value,
  onChange,
  label = "Kërko",
  placeholder = label,
}) {
  return (
    <div className="search">
      <Icon name="search" size={18} />
      <input
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <button
          className="icon-button"
          aria-label={`Pastro: ${label}`}
          onClick={() => onChange("")}
        >
          <Icon name="close" size={15} />
        </button>
      )}
    </div>
  );
}
export function Empty({ icon = "search", title, children, action }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name={icon} size={26} />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
// Each department gets a stable colour from its name, so a new "Grill" is tagged
// without anyone picking a colour.
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export function DepartmentTag({ name }) {
  if (!name) return null;
  return (
    <span
      className={`dept-tag ${name === "Tjetër" ? "neutral" : ""}`}
      style={{ "--tag-hue": hue(name) }}
    >
      {name}
    </span>
  );
}
export function Badge({ children, tone = "" }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
export function Field({ label, children, ...props }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children || <input {...props} />}
    </label>
  );
}
const PIN_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"];
// variant "terminal" (staff sign-in): the POS terminal look, "Pastro" and ⌫ in the bottom
// row. Like every PIN pad, it signs in by itself at the last digit: no button to confirm.
const TERMINAL_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"];
export function PinPad({ value, onChange, onComplete, length = 6, disabled, variant }) {
  const terminal = variant === "terminal";
  const press = (key) => {
    if (disabled) return;
    if (key === "clear") return onChange("");
    if (key === "back") return onChange(value.slice(0, -1));
    if (value.length >= length) return;
    const next = value + key;
    onChange(next);
    if (next.length === length) onComplete(next);
  };
  // On a computer the keyboard works too (sign-in and the new business PIN): digits and Backspace.
  useEffect(() => {
    if (disabled) return;
    const onKey = (e) => {
      if (e.target.closest?.("input, textarea")) return;
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("back");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (terminal)
    return (
      <div className="pin-pad terminal">
        <div className="pin-dots" aria-hidden="true">
          {Array.from({ length }, (_, i) => <span key={i} className={i < value.length ? "filled" : ""} />)}
        </div>
        <span className="sr-only" aria-live="polite">{value.length} nga {length} shifra</span>
        <div className="pin-keys">
          {TERMINAL_KEYS.map((key) =>
            key === "clear" ? (
              <button type="button" key={key} className="pin-clear" disabled={disabled || !value} onClick={() => press(key)}>Pastro</button>
            ) : key === "back" ? (
              <button type="button" key={key} className="pin-back" aria-label="Fshi shifrën e fundit" disabled={disabled || !value} onClick={() => press(key)}><Icon name="back" size={22} /></button>
            ) : (
              <button type="button" key={key} aria-label={`Shifra ${key}`} disabled={disabled || value.length >= length} onClick={() => press(key)}>{key}</button>
            ),
          )}
        </div>
      </div>
    );
  return (
    <div className="pin-pad">
      <div className="pin-dots" aria-hidden="true">
        {Array.from({ length }, (_, i) => (
          <span key={i} className={i < value.length ? "filled" : ""} />
        ))}
      </div>
      <span className="sr-only" aria-live="polite">
        {value.length} nga {length} shifra
      </span>
      <div className="pin-keys">
        {PIN_KEYS.map((key) =>
          key === "clear" ? (
            <button
              type="button"
              key={key}
              className="pin-clear"
              disabled={disabled || !value}
              onClick={() => press(key)}
            >
              Pastro
            </button>
          ) : key === "back" ? (
            <button
              type="button"
              key={key}
              className="icon-button"
              aria-label="Fshi shifrën e fundit"
              disabled={disabled || !value}
              onClick={() => press(key)}
            >
              <Icon name="backspace" />
            </button>
          ) : (
            <button
              type="button"
              key={key}
              aria-label={`Shifra ${key}`}
              disabled={disabled || value.length >= length}
              onClick={() => press(key)}
            >
              {key}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
// The Raportet look everywhere: a card's title with its tinted icon tile.
export function SectionHeading({ title, description, children, icon, tone = "" }) {
  return (
    <div className={`section-heading ${icon ? "has-icon" : ""}`}>
      {icon && <span className={`fin-section-icon ${tone}`}><Icon name={icon} size={18} /></span>}
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}
// Raportet's summary cards, used at the top of every page: [tone, icon, label, value, note].
// Tones: income (green), waiting (amber), spent (red), pending (orange), blue.
export function StatCards({ items }) {
  return (
    <div className="fin-cards page-stats">
      {items.map(([tone, icon, label, value, note]) => (
        <article key={label} className={`fin-card ${tone}`}>
          <span className="fin-card-icon"><Icon name={icon} size={20} /></span>
          <h3>{label}</h3>
          <strong>{value}</strong>
          <small>{note}</small>
        </article>
      ))}
    </div>
  );
}
// Every restaurant lays out tables differently; shape is an optional label so a
// manager can match the icon to the real furniture. Unset (or "Drejtkëndësh") keeps
// the original rectangular symbol, so existing tables look the same as before.
const tableShapes = {
  Rreth: (
    <>
      <circle
        cx="41"
        cy="29"
        r="17"
        fill="currentColor"
        fillOpacity=".045"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </>
  ),
  Katror: (
    <>
      <rect
        x="24"
        y="12"
        width="34"
        height="34"
        rx="7"
        fill="currentColor"
        fillOpacity=".045"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </>
  ),
  Bar: (
    <>
      <rect
        x="10"
        y="9"
        width="62"
        height="15"
        rx="4"
        fill="currentColor"
        fillOpacity=".045"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </>
  ),
  Oval: (
    <>
      <ellipse
        cx="41"
        cy="29"
        rx="24"
        ry="15"
        fill="currentColor"
        fillOpacity=".045"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </>
  ),
};
export function TableSymbol({ shape }) {
  return (
    <svg
      className="table-symbol"
      width="82"
      height="58"
      viewBox="0 0 82 58"
      fill="none"
      aria-hidden="true"
    >
      {(shape && tableShapes[shape]) || (
        <>
          <rect
            x="18"
            y="12"
            width="46"
            height="34"
            rx="7"
            fill="currentColor"
            fillOpacity=".045"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </>
      )}
    </svg>
  );
}

const tableShapeOptions = ["Rreth", "Katror", "Drejtkëndësh", "Oval", "Bar"];
// Controlled: every click reports the shape straight away, so the table being edited
// can preview it before anything is saved.
export function TableShapePicker({ value = "Drejtkëndësh", onChange }) {
  return (
    <fieldset className="shape-picker">
      <legend>Forma e tavolinës</legend>
      <div className="shape-options">
        {tableShapeOptions.map((shape) => (
          <label className="shape-option" key={shape}>
            <input
              type="radio"
              name="shape"
              value={shape}
              checked={shape === (value || "Drejtkëndësh")}
              onChange={() => onChange(shape)}
            />
            <TableSymbol shape={shape} />
            <span>{shape}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// A small "i" next to a label: a click shows a short explanation. The browser's own popover
// closes it on an outside click or Escape and keeps it above scrolling tables.
export function InfoTip({ label, children }) {
  const id = useId();
  const place = (e) => {
    const tip = e.currentTarget;
    if (e.newState !== "open") return void delete tip.dataset.placed;
    const r = document.querySelector(`[popovertarget="${CSS.escape(id)}"]`).getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left + r.width / 2 - tip.offsetWidth / 2, innerWidth - tip.offsetWidth - 8));
    const below = r.bottom + 6 + tip.offsetHeight < innerHeight;
    tip.style.left = `${left}px`;
    tip.style.top = `${below ? r.bottom + 6 : r.top - tip.offsetHeight - 6}px`;
    tip.dataset.placed = "1"; // hidden until placed, so it never flashes in the middle of the screen
  };
  return (
    <>
      <button type="button" className="info-tip" popoverTarget={id} aria-label={`Më shumë për: ${label}`}>i</button>
      <span id={id} popover="auto" role="tooltip" className="info-tip-body" onToggle={place}>
        <strong>{label}</strong>
        {children}
      </span>
    </>
  );
}
