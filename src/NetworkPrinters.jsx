import React, { useEffect, useState } from "react";
import { createPrintPairing, fetchPrintStatus, probePrinter, testPrinter, venueSlug } from "./api.js";
import { Badge, DepartmentTag, Field, Icon, SectionHeading } from "./components.jsx";
import { ChoiceField } from "./ChoiceField.jsx";

const PAPER = [
  { width: 56, label: "88 mm" },
  { width: 48, label: "80 mm" },
  { width: 42, label: "80 mm (42 shenja)" },
  { width: 32, label: "58 mm" },
];
const online = (status) => status?.lastSeen && Date.now() - new Date(status.lastSeen) < 15000;

// Manager setup for the venue's LAN printers and the agent that drives them.
export function NetworkPrinters({ state, update, notify }) {
  const [editing, setEditing] = useState(null);
  const [status, setStatus] = useState(null);
  const departments = [...state.departments, "Tjetër"];

  useEffect(() => {
    let alive = true;
    const load = () => fetchPrintStatus().then((s) => alive && setStatus(s)).catch(() => {});
    load();
    const timer = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  async function save(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const payload = {
      ...(editing.id ? { id: editing.id } : {}),
      name: form.get("name").trim(),
      host: usb ? `usb:${form.get("queue").trim()}` : form.get("host").trim(),
      port: usb ? 9100 : Number(form.get("port") || 9100),
      ascii: form.get("ascii") === "on",
      cutter: form.get("cutter") === "on",
      width: Number(form.get("width")),
      departments: form.getAll("departments"),
      receipts: form.get("receipts") === "on",
      prebill: form.get("prebill") === "on",
      ...(form.get("posId") && { posId: Number(form.get("posId")) }),
    };
    if (await update("printer.save", payload, editing.id ? "Printeri u ruajt." : "Printeri u shtua.")) setEditing(null);
  }

  // Network (IP) or USB on the print computer ("usb:<queue>").
  const usb = editing?.usb ?? Boolean(editing?.host?.startsWith("usb:"));
  const queues = status?.usbPrinters ?? [];
  const queue = editing?.host?.startsWith("usb:") ? editing.host.slice(4) : queues[0];
  // What the print computer found that isn't added yet: one tap to try, one to add.
  const found = [
    ...(status?.networkPrinters ?? []).map((ip) => ({ host: ip, label: ip, usb: false })),
    ...queues.map((q) => ({ host: `usb:${q}`, label: `USB · ${q.replaceAll("_", " ")}`, usb: true })),
  ].filter((f) => !state.printers.some((p) => p.host === f.host));
  // One visible switch for the whole venue instead of a setting hidden in each printer.
  const tills = state.printers.filter((p) => p.receipts);
  const prebill = tills.length > 0 && tills.every((p) => p.prebill);
  async function togglePrebill(on) {
    for (const p of tills) await update("printer.save", { ...p, prebill: on }, on ? "Fatura do të dalë me çdo porosi." : "Fatura do të dalë vetëm kur paguhet.");
  }

  return (
    <>
      <section className="panel">
        <SectionHeading icon="print"
          title="Printerët"
          description="Çdo repart printon te printeri i vet; arka printon faturën e plotë."
        >
          {!editing && (
            <button onClick={() => setEditing({ width: 56, departments: [], receipts: false })}>
              <Icon name="plus" size={16} /> Shto
            </button>
          )}
        </SectionHeading>
        {!editing && found.length > 0 && (
          <div className="printer-found">
            <p className="helper">
              {found.length === 1 ? "U gjet 1 printer" : `U gjetën ${found.length} printerë`}. “Provo” nxjerr një fletë te ai printer,
              që të shihni cili është.
            </p>
            <div className="printer-list">
              {found.map((f) => (
                <article key={f.host} className="printer-card">
                  <div>
                    <strong>{f.label}</strong>
                    <small>{f.usb ? "I lidhur me kompjuterin e printimit" : "Në rrjetin e lokalit"}</small>
                  </div>
                  <div className="printer-actions">
                    <button
                      onClick={() =>
                        probePrinter(f.host)
                          .then(() => notify(`Prova u dërgua te ${f.label}.`))
                          .catch((e) => notify(e.message, "error"))
                      }
                    >
                      Provo
                    </button>
                    <button className="primary" onClick={() => setEditing({ host: f.host, port: 9100, usb: f.usb, width: 56, departments: [], receipts: false })}>
                      <Icon name="plus" size={16} /> Shto
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}
        {editing ? (
          <form className="stack-form" onSubmit={save} key={editing.id || "new"}>
            <Field label="Emri" name="name" defaultValue={editing.name || ""} placeholder="p.sh. Kuzhina" maxLength={40} required autoFocus />
            <div className="tabs" aria-label="Lidhja e printerit">
              <button type="button" aria-pressed={!usb} onClick={() => setEditing({ ...editing, usb: false })}>
                Rrjeti (IP)
              </button>
              <button type="button" aria-pressed={usb} onClick={() => setEditing({ ...editing, usb: true })}>
                USB
              </button>
            </div>
            {usb ? (
              queues.length ? (
                <ChoiceField
                  label="Printeri në kompjuterin e printimit"
                  name="queue"
                  defaultValue={queue}
                  options={[...new Set([queue, ...queues])].filter(Boolean).map((q) => ({ value: q, label: q.replaceAll("_", " ") }))}
                />
              ) : (
                <>
                  <Field label="Emri i printerit në kompjuter" name="queue" defaultValue={queue || ""} placeholder="p.sh. GEZHI_micro_printer" pattern="[A-Za-z0-9 _.\(\)#\-]{1,60}" required />
                  <p className="helper">Lidhni kompjuterin e printimit (më poshtë) dhe printerët e tij USB shfaqen këtu në listë.</p>
                </>
              )
            ) : (
              <div>
                <Field label="Adresa e printerit (IP)" name="host" defaultValue={editing.host?.startsWith("usb:") ? "" : editing.host || ""} placeholder="192.168.1.50" required />
                <input type="hidden" name="port" value={editing.port || 9100} />
              </div>
            )}
            <fieldset className="printer-choice">
              <legend>Letra</legend>
              {PAPER.map((p) => (
                <label key={p.width}>
                  <input type="radio" name="width" value={p.width} defaultChecked={(editing.width ?? 56) === p.width} />
                  {p.label}
                </label>
              ))}
            </fieldset>
            <fieldset className="printer-choice">
              <legend>Printon</legend>
              {departments.map((d) => (
                <label key={d}>
                  <input type="checkbox" name="departments" value={d} defaultChecked={editing.departments.includes(d)} />
                  <DepartmentTag name={d} />
                </label>
              ))}
              <label>
                <input
                  type="checkbox"
                  name="receipts"
                  checked={Boolean(editing.receipts)}
                  onChange={(e) => setEditing({ ...editing, receipts: e.target.checked })}
                />
                <strong>Faturat e arkës</strong>
              </label>
            </fieldset>
            {editing.receipts && (
              <label className="printer-ascii">
                <input type="checkbox" name="prebill" defaultChecked={editing.prebill} />
                <span>
                  Para-fatura me çdo porosi
                  <small>Kur kamarieri dërgon porosinë, del vetë para-fatura e tavolinës, që t'i shkojë klientit bashkë me porosinë. Pagesa (cash ose kartë) bëhet në fund, si zakonisht.</small>
                </span>
              </label>
            )}
            {state.pointsOfSale.length > 1 && (
              <ChoiceField
                label="Printon për kasën"
                name="posId"
                defaultValue={String(editing.posId ?? "")}
                options={[
                  { value: "", label: "Të gjitha kasat" },
                  ...state.pointsOfSale.map((k) => ({ value: String(k.id), label: k.name })),
                ]}
              />
            )}
            <label className="printer-ascii">
              <input type="checkbox" name="cutter" defaultChecked={editing.cutter !== false} />
              <span>
                Prerëse automatike
                <small>Fatura pritet vetë. Hiqeni nëse prerësja nuk punon: letra del e plotë për t'u grisur.</small>
              </span>
            </label>
            <label className="printer-ascii">
              <input type="checkbox" name="ascii" defaultChecked={editing.ascii} />
              <span>
                Printo pa ë dhe ç
                <small>Për printera që i shfaqin si “?” ose shenja kineze: printohen si e dhe c.</small>
              </span>
            </label>
            {!usb && (
              <p className="helper">IP-ja shfaqet në fletën e vetë-testit të printerit (mbani butonin FEED gjatë ndezjes).</p>
            )}
            <div className="actions">
              <button type="button" onClick={() => setEditing(null)}>Anulo</button>
              <button className="primary">{editing.id ? "Ruaj" : "Shto printerin"}</button>
            </div>
          </form>
        ) : state.printers.length ? (
          <>
          {tills.length > 0 && (
            <label className="printer-ascii printer-prebill">
              <input type="checkbox" checked={prebill} onChange={(e) => togglePrebill(e.target.checked)} />
              <span>
                Fatura i shkon klientit bashkë me porosinë
                <small>Kur kamarieri shtyp “Dërgo”, te arka del vetë fatura e tavolinës (pa pagesë). Klienti paguan në fund, cash ose kartë.</small>
              </span>
            </label>
          )}
          <div className="printer-list">
            {state.printers.map((p) => (
              <article key={p.id} className="printer-card">
                <div>
                  <strong>{p.name}</strong>
                  <small>
                    {p.host.startsWith("usb:") ? "Me kabllo USB" : "Në rrjetin e lokalit"} · letër{" "}
                    {PAPER.find((paper) => paper.width === p.width)?.label || `${p.width} shenja`}
                  </small>
                  <div className="printer-targets">
                    {p.departments.map((d) => (
                      <DepartmentTag key={d} name={d} />
                    ))}
                    {p.receipts && <Badge tone="green">Faturat</Badge>}
                    {p.prebill && <Badge>Para-fatura me porosinë</Badge>}
                    {p.posId && state.pointsOfSale.length > 1 && (
                      <Badge>{state.pointsOfSale.find((k) => k.id === p.posId)?.name}</Badge>
                    )}
                  </div>
                </div>
                <div className="printer-actions">
                  <button
                    onClick={() =>
                      testPrinter(p.id)
                        .then(() => notify(`Prova u dërgua te ${p.name}.`))
                        .catch((e) => notify(e.message, "error"))
                    }
                  >
                    Provo
                  </button>
                  <button className="icon-button" aria-label={`Ndrysho ${p.name}`} onClick={() => setEditing(p)}>
                    <Icon name="edit" size={17} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label={`Fshi ${p.name}`}
                    onClick={() => update("printer.delete", { id: p.id }, "Printeri u fshi.")}
                  >
                    <Icon name="close" size={17} />
                  </button>
                </div>
              </article>
            ))}
          </div>
          </>
        ) : (
          !found.length && (
            <p className="helper">
              {status?.configured
                ? "Kompjuteri i printimit i gjen vetë printerët e ndezur në rrjet dhe ata USB: shfaqen këtu brenda një minute."
                : "Lidhni kompjuterin e printimit (më poshtë) dhe printerët e lokalit shfaqen këtu vetë."}{" "}
              Pa printer rrjeti, fletët printohen nga shfletuesi i pajisjes së repartit.
            </p>
          )
        )}
      </section>
      <PrintComputer status={status} notify={notify} />
      <section className="panel">
        <SectionHeading icon="print"
          title="Printim pa dritare"
          description="Për kompjuterin e arkës: faturat dalin direkt te printeri, pa dritaren e printimit."
        />
        {/* Set up once per computer: the steps stay folded until needed. */}
        <details className="panel-fold">
          <summary>Shfaq hapat e instalimit</summary>
          <DesktopInstall notify={notify} />
        </details>
      </section>
    </>
  );
}

const SYSTEMS = [
  ["windows", "Windows"],
  ["mac", "Mac"],
  ["linux", "Linux"],
];
const thisSystem = () =>
  /Windows/.test(navigator.userAgent) ? "windows" : /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) ? "linux" : "mac";

// The venue computer that carries print jobs to the printers. Pairing gives a one-time
// code baked into an installer: double-click on Windows, one pasted line on Mac/Linux.
function PrintComputer({ status, notify }) {
  const [pairing, setPairing] = useState(null);
  const [system, setSystem] = useState(thisSystem);
  const [busy, setBusy] = useState(false);
  const base = `${window.location.origin}/api/print/install/${pairing?.code}`;
  const line = system === "windows" ? `irm ${base}.ps1 | iex` : `curl -fsSL ${base}.sh | bash`;
  // Paired once the agent checks in after this code was made.
  const paired =
    pairing && status?.lastSeen && new Date(status.lastSeen) > new Date(pairing.expiresAt) - 10 * 60_000;
  useEffect(() => {
    if (!paired) return;
    setPairing(null);
    notify("Kompjuteri u lidh. Fletët printohen tani prej tij.");
  }, [paired]);

  async function start() {
    setBusy(true);
    try {
      setPairing(await createPrintPairing());
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBusy(false);
    }
  }
  const copy = () => navigator.clipboard?.writeText(line).then(() => notify("U kopjua."));
  const expires = pairing && new Date(pairing.expiresAt);
  const until = expires && [expires.getHours(), expires.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");

  return (
    <section className="panel">
      <SectionHeading icon="settings"
        title="Kompjuteri i printimit"
        description="Një kompjuter i lokalit, në të njëjtin rrjet me printerët, që dërgon fletët te ta."
      />
      <div className="agent-row">
      <p className={`agent-status ${online(status) ? "on" : ""}`}>
        <span />
        {!status?.configured
          ? "Asnjë kompjuter i lidhur"
          : online(status)
            ? `Në linjë${status.pending ? ` · ${status.pending} në radhë` : ""}`
            : `Jashtë linje${status.pending ? ` · ${status.pending} fletë presin` : ""}`}
      </p>
      {!pairing && (
        <button className={status?.configured ? "" : "primary"} disabled={busy} onClick={start}>
          <Icon name="print" size={16} />
          {status?.configured ? "Lidh një tjetër" : "Lidh një kompjuter"}
        </button>
      )}
      </div>
      {pairing ? (
        <div className="pair-setup">
          <div className="tabs" aria-label="Sistemi i kompjuterit">
            {SYSTEMS.map(([id, label]) => (
              <button key={id} aria-pressed={system === id} onClick={() => setSystem(id)}>
                {label}
              </button>
            ))}
          </div>
          {system === "windows" ? (
            <ol className="pair-steps">
              <li>
                Në kompjuterin e lokalit, hapni BlueBar dhe shkarkoni:
                <a className="button-link primary-link" href={`${base}.cmd`} download="BlueBar Print.cmd">
                  <Icon name="print" size={16} /> Shkarko BlueBar Print
                </a>
              </li>
              <li>Hapeni skedarin. Nëse Windows pyet, zgjidhni <strong>Run / Ekzekuto</strong>.</li>
              <li>Kaq. Kur shfaqet “Gati!”, mund ta mbyllni dritaren.</li>
            </ol>
          ) : (
            <ol className="pair-steps">
              <li>Në kompjuterin e lokalit hapni <strong>Terminal</strong>{system === "mac" ? " (Cmd + Space, shkruani “Terminal”)" : ""}.</li>
              <li>
                Ngjitni këtë rresht dhe shtypni Enter:
                <span className="pair-line">
                  <code>{line}</code>
                  <button onClick={copy}>Kopjo</button>
                </span>
              </li>
              <li>Kaq. Kur shfaqet “Gati!”, mund ta mbyllni dritaren.</li>
            </ol>
          )}
          {system === "windows" && (
            <details className="pair-alt">
              <summary>Ose me PowerShell</summary>
              <span className="pair-line">
                <code>{line}</code>
                <button onClick={copy}>Kopjo</button>
              </span>
            </details>
          )}
          <p className="helper">
            Kjo lidhje vlen deri në {until} dhe vetëm një herë. Pastaj programi niset vetë sa herë ndizet kompjuteri.
          </p>
          <button className="text-button" onClick={() => setPairing(null)}>Anulo</button>
        </div>
      ) : (
        <p className="helper">
          {status?.configured
            ? "Lidhja e një kompjuteri tjetër shkëput atë të mëparshmin."
            : "Lidheni një herë: pa instalime shtesë, dhe niset vetë sa herë ndizet kompjuteri."}
        </p>
      )}
    </section>
  );
}

// A "BlueBar" icon on the desktop that opens BlueBar as its own window with Chrome's
// --kiosk-printing: every print goes straight to the computer's default printer, no
// print window. Its own Chrome profile, so the flag holds even with Chrome already open.
// Nothing runs in the background and nothing is paired: just a shortcut.
// The same steps open from the "Instalo" offer on a computer (main.jsx).
export function DesktopInstall({ notify }) {
  const [system, setSystem] = useState(thisSystem);
  // desktop=1: opened from this icon (pwa.js remembers it and stops offering to install).
  const app = `${window.location.origin}/?business=${encodeURIComponent(venueSlug)}&desktop=1`;
  const mac = `osacompile -o "$HOME/Desktop/BlueBar.app" -e 'do shell script "open -na \\"Google Chrome\\" --args --kiosk-printing --user-data-dir=$HOME/.bluebar-chrome --app=${app.replaceAll("&", "\\\\&")}"' && open "$HOME/Desktop/BlueBar.app" && echo "Gati! BlueBar u hap."`;
  const linux = `printf '[Desktop Entry]\\nType=Application\\nName=BlueBar\\nExec=google-chrome --kiosk-printing --user-data-dir=%s/.bluebar-chrome "--app=${app}"\\n' "$HOME" > "$HOME/Desktop/BlueBar.desktop" && chmod +x "$HOME/Desktop/BlueBar.desktop" && echo "Gati!"`;
  const windows = [
    `$c = @("$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe", "\${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe", "$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe", "\${env:ProgramFiles(x86)}\\Microsoft\\Edge\\Application\\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1`,
    `if (-not $c) { Write-Host "Nuk u gjet Chrome ose Edge."; exit 1 }`,
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Desktop'))\\BlueBar.lnk")`,
    `$s.TargetPath = $c`,
    `$s.Arguments = "--kiosk-printing --user-data-dir=\`"$env:LOCALAPPDATA\\BlueBar\\Chrome\`" --app=${app}"`,
    `$s.Save()`,
    `Write-Host "Gati! Hapni BlueBar nga Desktop."`,
  ].join("; ");
  const line = system === "mac" ? mac : system === "linux" ? linux : windows;
  const copy = () => navigator.clipboard?.writeText(line).then(() => notify("U kopjua."));
  // Windows: a file to double-click. PowerShell takes the script base64-encoded (UTF-16LE),
  // so no quoting survives cmd's own rules.
  const download = () => {
    const bytes = new Uint8Array(windows.length * 2);
    for (let i = 0; i < windows.length; i++) (bytes[i * 2] = windows.charCodeAt(i) & 255), (bytes[i * 2 + 1] = windows.charCodeAt(i) >> 8);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    const cmd = `@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${btoa(bin)}\r\npause\r\n`;
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([cmd], { type: "application/octet-stream" })), download: "BlueBar ne Desktop.cmd" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
      <div className="pair-setup">
        <div className="tabs" aria-label="Sistemi i kompjuterit">
          {SYSTEMS.map(([id, label]) => (
            <button key={id} aria-pressed={system === id} onClick={() => setSystem(id)}>
              {label}
            </button>
          ))}
        </div>
        <ol className="pair-steps">
          <li>Vendosni printerin e faturave si <strong>printer kryesor (default)</strong> të kompjuterit.</li>
          {system === "windows" ? (
            <li>
              Shkarkoni dhe hapni skedarin (nëse Windows pyet, <strong>Run / Ekzekuto</strong>):
              <button className="button-link primary-link" onClick={download}>
                <Icon name="print" size={16} /> Shkarko ikonën BlueBar
              </button>
            </li>
          ) : (
            <li>
              Hapni <strong>Terminal</strong>, ngjitni këtë rresht dhe shtypni Enter:
              <span className="pair-line">
                <code>{line}</code>
                <button onClick={copy}>Kopjo</button>
              </span>
            </li>
          )}
          <li>Hapni BlueBar gjithmonë nga ikona e re në desktop. Herën e parë hyni një herë me PIN.</li>
        </ol>
        {system === "windows" && (
          <details className="pair-alt">
            <summary>Ose me PowerShell</summary>
            <span className="pair-line">
              <code>{line}</code>
              <button onClick={copy}>Kopjo</button>
            </span>
          </details>
        )}
        <p className="helper">Kërkon Google Chrome (në Windows edhe Edge). Nëse kompjuteri ka “BlueBar Print” të lidhur, ai ka përparësi për printerët e rrjetit.</p>
      </div>
  );
}
