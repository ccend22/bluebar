export const venueSlug = new URLSearchParams(window.location.search).get("business") || "bluebar";
const headers = { "Content-Type": "application/json", "X-BlueBar-Client": "1", "X-BlueBar-Venue": venueSlug };
let onUnauthorized = () => {};
// The app registers one handler that drops back to the sign-in screen when the session ends.
export const setUnauthorizedHandler = (fn) => {
  onUnauthorized = fn;
};
export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      ...options,
      headers,
      signal: AbortSignal.timeout(options.timeout ?? 20000),
    });
  } catch {
    throw new ApiError(
      "Serveri nuk përgjigjet. Kontrolloni lidhjen dhe provoni përsëri.",
      0,
    );
  }
  const body = await response
    .json()
    .catch(() => ({ error: "Përgjigje e pavlefshme nga serveri." }));
  if (response.status === 401) onUnauthorized();
  if (!response.ok)
    throw new ApiError(body.error || "Kërkesa dështoi.", response.status);
  return body;
}
// since: the revision this device already has; the reply is { unchanged: true } if nothing moved.
export const fetchState = (since) => request(since === undefined ? "/state" : `/state?since=${since}`);
// Best-effort; call after a payment succeeds. Safe to ignore failures — a manager can
// retry the same invoice later from Faturat, and this never blocks the sale itself.
export const fiscalizeInvoice = (id, method) =>
  send("POST", `/invoices/${id}/fiscalize`, method ? { method } : undefined);
export const sendCommand = (command) =>
  request("/commands", { method: "POST", body: JSON.stringify(command) });
const send = (method, path, body) =>
  request(path, { method, body: JSON.stringify(body ?? {}) });
export const fetchSession = () => request("/auth/session");
export const fetchMcpIntegration = () => request("/integrations/mcp");
export const fetchGptKey = () => request("/integrations/gpt");
export const createGptKey = () => send("POST", "/integrations/gpt");
export const revokeGptKey = () => send("DELETE", "/integrations/gpt");
export const fetchLoginWaiters = () => request("/auth/waiters");
export const loginWaiter = (waiterId, pin) => send("POST", "/auth/waiter-login", { waiterId, pin });
export const loginWaiterPattern = (waiterId, pattern) => send("POST", "/auth/waiter-pattern", { waiterId, pattern });
export const loginManager = (body) => send("POST", "/auth/manager-login", body);
export const logout = () => send("POST", "/auth/logout");
export const setWaiterPin = (id, pin) => send("PUT", `/accounts/waiters/${id}/pin`, { pin });
export const setWaiterPattern = (id, pattern) => send("PUT", `/accounts/waiters/${id}/pattern`, { pattern });

export const fetchVenue = () => request("/venue");
export const registerVenue = (body) => send("POST", "/venues/register", body);
export const luxhotelLogin = (token) => send("POST", "/luxhotel/login", { token });
export const fetchNetwork = () => request("/venue/network");
export const saveNetwork = (allowedIps) => send("PUT", "/venue/network", { allowedIps });
export const saveLoginMode = (loginMode) => send("PUT", "/venue/login-mode", { loginMode });
export const saveManagerLogin = (managerLogin) => send("PUT", "/venue/manager-login", { managerLogin });
// The signed-in manager's own name and/or PIN; the current PIN is always required.
export const updateMyAccount = (body) => send("PUT", "/accounts/me", body);
// Online menu: on/off (Cilësimet → Menuja online) and each product's photo (Produktet).
export const saveMenuSettings = (body) => send("PUT", "/venue/menu", body);
// Each active table's signed key: its QR code lets guests order for that table only.
export const fetchMenuTables = () => request("/venue/menu/tables");
// The menu's identity: welcome line, brand colour, logo.
export const fetchMenuBrand = () => request("/venue/menu-brand");
export const saveMenuBrand = (body) => send("PUT", "/venue/menu-brand", body);
export const saveMenuLogo = (dataUrl) => send("PUT", "/venue/menu-logo", { dataUrl });
export const deleteMenuLogo = () => send("DELETE", "/venue/menu-logo");
// Translate into English every product and category that has no English yet (DeepL).
export const translateMenu = () => send("POST", "/venue/menu/translate");
// Every menu name in every language, and a manager's fix of one ("" brings the translator back).
export const fetchMenuI18n = () => request("/venue/menu/i18n");
export const saveMenuI18n = (body) => send("PUT", "/venue/menu/i18n", body);
export const fetchProductPhoto = (id) => request(`/products/${id}/photo`);
export const saveProductPhoto = (id, dataUrl) => send("PUT", `/products/${id}/photo`, { dataUrl });
export const deleteProductPhoto = (id) => send("DELETE", `/products/${id}/photo`);
export function openBusiness(slug) {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("business", slug);
  window.location.assign(url);
}
export const fetchPrintStatus = () => request("/print/status");
// A one-time code (10 min) that pairs a venue computer for printing.
export const createPrintPairing = () => send("POST", "/print/pairing");
export const testPrinter = (printerId) => send("POST", "/print/test", { printerId });
// A test slip for a printer the print computer found but nobody added yet.
export const probePrinter = (host) => send("POST", "/print/test", { host });
// { queued: false } means no network printer covers it: print from the browser instead.
export const reprintDocument = (kind, id) => send("POST", "/print/reprint", { kind, id: String(id) });
// The business's own BlueBill token: write-only — the server only ever returns its hint.
export const fetchBlueBill = () => request("/integrations/bluebill");
export const saveBlueBill = (token) => send("PUT", "/integrations/bluebill", { token });
export const disconnectBlueBill = () => send("DELETE", "/integrations/bluebill");
export const testBlueBill = () => request("/integrations/bluebill/connection");
export const fetchShiftReport = (id) => request(`/shifts/${id}/report`);
export const fetchTableHistory = (id) => request(`/tables/${id}/history`);
export const fetchInvoiceHistory = (id) => request(`/invoices/${id}/history`);
export const reportStationsSeen = (stations) => send("POST", "/stations/seen", { stations });
export const fetchReport = (params) =>
  request(`/reports?${new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null))}`);
// The waiter's spoken order (a WAV, base64): what was heard and which products.
export const voiceOrder = (audio, mime) => request("/voice-order", { method: "POST", body: JSON.stringify({ audio, mime }) });
// The order written by hand on the screen (a JPEG): the same reading, from a picture.
export const handOrder = (image) => request("/voice-order", { method: "POST", body: JSON.stringify({ image, mime: "image/jpeg" }), timeout: 35000 });
// Gemini reads a whole menu in up to ~45 s, longer than the usual wait.
export const readMenuPhoto = (input) => request("/products/from-photo", { method: "POST", body: JSON.stringify(input), timeout: 125000 });
// The 3D floor: a drawing made from the venue's photo (Gemini takes up to a minute and a half),
// kept as a floor asset; a table wears one ("all": every table), the room's floor is one.
export const drawFloorAsset = (kind, image) => request("/floor/draw", { method: "POST", body: JSON.stringify({ kind, image }), timeout: 100000 });
export const saveFloorAsset = (kind, name, dataUrl) => send("POST", "/floor/assets", { kind, name, dataUrl });
export const deleteFloorAsset = (id) => send("DELETE", `/floor/assets/${id}`);
export const setTableSprite = (table, assetId) => send("PUT", `/floor/tables/${table}/sprite`, { assetId });
export const setFloorTexture = (assetId) => send("PUT", "/floor/texture", { assetId });
// An <img> can't send the app's header, so the picture's URL names the business itself.
export const floorAssetUrl = (id) => `/api/floor-asset/${id}?b=${venueSlug}`;
// Financat: a period's income and spending, and the expenses the manager enters.
const range = (from, to) => `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
export const fetchFinance = (from, to) => request(`/finance?${range(from, to)}`);
export const fetchExpenses = (from, to) => request(`/expenses?${range(from, to)}`);
export const saveExpense = (expense) => (expense.id ? send("PUT", `/expenses/${expense.id}`, { ...expense, id: undefined }) : send("POST", "/expenses", expense));
export const deleteExpense = (id) => send("DELETE", `/expenses/${id}`);
// One kind's category list (Cilësimet → Transaksione); rename: { from, to } moves past transactions too.
export const fetchCategoryUsage = () => request("/transaction-categories/usage");
export const saveTransactionCategories = (kind, categories, rename, icons) =>
  send("PUT", "/transaction-categories", { kind, categories, ...(rename && { rename }), ...(icons && { icons }) });
// An expense's attachment: upload (a photo or PDF as a data URL), open (as a blob), remove.
export const saveExpenseFile = (id, name, dataUrl) =>
  request(`/expenses/${id}/file`, { method: "PUT", body: JSON.stringify({ name, dataUrl }), timeout: 60000 });
export const deleteExpenseFile = (id) => send("DELETE", `/expenses/${id}/file`);
export async function fetchExpenseFile(id) {
  const response = await fetch(`/api/expenses/${id}/file`, { credentials: "same-origin", headers: { "X-BlueBar-Client": "1", "X-BlueBar-Venue": venueSlug } });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Dokumenti nuk u hap.");
  return response.blob();
}
export const fetchAccounts = () => request("/accounts");
export const saveAccount = ({ id, ...account }) => (id ? send("PUT", `/accounts/${id}`, account) : send("POST", "/accounts", account));
export const deleteAccount = (id) => send("DELETE", `/accounts/${id}`);
export const moveMoney = (move) => send("POST", "/accounts/moves", move);
// "Importo me AI" for documents: allow time for detailed invoice images.
const readDocument = (path) => (input, note) =>
  request(path, { method: "POST", body: JSON.stringify({ ...input, ...(note && { note }) }), timeout: 125000 });
export const readDelivery = readDocument("/stock/from-photo");
export const readExpenses = readDocument("/expenses/from-photo");
