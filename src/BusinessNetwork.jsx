import React, { useEffect, useState } from "react";
import { fetchNetwork, saveNetwork } from "./api.js";
import { Field, SectionHeading } from "./components.jsx";

export function BusinessNetwork({ venue }) {
  const [data, setData] = useState(null);
  const [entries, setEntries] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    fetchNetwork().then(value => {
      if (!active) return;
      setData(value);
      setEntries(value.allowedIps.join("\n"));
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  const list = (text) => text.split(/[\n,]/).map(x => x.trim()).filter(Boolean);
  async function store(ips, done) {
    setBusy(true); setMessage(""); setError("");
    try {
      const value = await saveNetwork(ips);
      setData(value); setEntries(value.allowedIps.join("\n"));
      setMessage(done);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  const here = data?.allowedIps.includes(data.currentIp);
  return <section className="panel">
    <SectionHeading icon="location" title="Interneti i lokalit" description="Kamarierët hyjnë në BlueBar vetëm kur janë lidhur me internetin e lokalit." />
    <p className="helper">Kodi për stafin: <strong>{venue?.slug || "bluebar"}</strong></p>
    {error && <p className="notice error" role="alert">{error}</p>}
    {message && <p className="notice" role="status">{message}</p>}
    {!data ? <p className="helper">{error ? "Rifreskoni faqen për ta provuar sërish." : "Po ngarkohet…"}</p> : <>
      <p className="helper">
        {here ? "✓ Interneti ku jeni tani është i lokalit: kamarierët e lidhur këtu mund të punojnë."
          : data.allowedIps.length ? "Interneti ku jeni tani nuk është i lokalit."
          : "Ende pa u zgjedhur: kamarierët nuk mund të hyjnë."}
      </p>
      {!here && <>
        <p className="helper">Jeni në lokal, i lidhur me Wi-Fi-n e tij? Shtypni butonin dhe mjafton.</p>
        <button className="primary" disabled={busy} onClick={() => store([...new Set([...data.allowedIps, data.currentIp])], "Interneti i lokalit u ruajt.")}>
          {busy ? "Po ruhet…" : "Ky është interneti i lokalit"}
        </button>
      </>}
      <details className="panel-fold">
        <summary>Për teknikun</summary>
        <form className="stack-form" onSubmit={(e) => { e.preventDefault(); store(list(entries), "Rrjeti i lokalit u ruajt."); }}>
          <Field label="IP-të e lejuara (një për rresht)">
            <textarea rows={3} value={entries} onChange={e => setEntries(e.target.value)} disabled={busy} placeholder="p.sh. 203.0.113.10" />
          </Field>
          <p className="helper">IP-ja juaj tani: {data.currentIp}</p>
          <button disabled={busy}>{busy ? "Po ruhet…" : "Ruaj"}</button>
        </form>
      </details>
    </>}
  </section>;
}
