import { validDocumentDate } from "../src/documentImport.js";
import Fastify from "fastify";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import { resolveVenue, tenantPool, registerVenue, publicVenue, validateNetworks, spendBudget } from "./tenants.js";
import { installer } from "./installers.js";
import { encode } from "../public/bluebar-print.mjs";
import { AppError, USB_QUEUE, lanIp } from "./commands.js";
import { readSnapshot, readRevision, bumpRevision, execute, executeOrderPatch, setInvoiceFiscalResult, auditPayload } from "./repository.js";
import { seal, open } from "./secretBox.js";
import { checkBlueBillConnection, fiscalizeInvoice, FISCAL_FAILURE_MESSAGES } from "./bluebill.js";
import { shiftReport } from "./shiftReport.js";
import { report } from "./reports.js";
import { gptVenue, registerGpt } from "./gpt.js";
import { accounts, finance } from "./finance.js";
import { deeplTranslator, LANGS } from "./translate.js";
import { geminiVoice, geminiMenuPhoto, geminiFurniture, geminiDelivery, geminiExpenses } from "./voice.js";
import { verifyLuxHotelToken } from "./luxhotel.js";
import { registerAdmin } from "./admin.js";
import { posOf, resolveExtras, tableShift } from "../src/domain.js";
import {
  agentKeyValid,
  agentStatus,
  createAgentKey,
  createPairing,
  redeemPairing,
  enqueueReprint,
  enqueueProbe,
  enqueueTest,
  finishJob,
  pendingJobs,
} from "./printing.js";
import {
  cookieName,
  endSession,
  findSession,
  ipPolicy,
  issueSession,
  loginManager,
  loginWaiter,
  loginWaiterByPin,
  loginWaiterPattern,
  setWaiterPattern,
  readCookie,
  sessionCookie,
  setWaiterPin,
  throttle,
  updateManagerAccount,
} from "./auth.js";

// ticket.*: a station screen may be signed in as any staff member.
// Discounts, comps and refunds are the manager's; moving and handing over are
// everyday service (each command still checks the table is the waiter's own).
const WAITER_COMMANDS = new Set([
  "order.add", "order.remove", "order.assign", "order.send", "order.pay", "order.handover", "order.move",
  "order.edit", "order.note", "order.fire", "order.remake",
  "ticket.done", "ticket.transfer", "ticket.accept",
  "guest.accept", "guest.reject", "guest.seen",
  // Whoever answers the phone takes the booking; the time slots are the manager's.
  "reservation.save", "reservation.delete",
]);
const publicUser = ({ role, waiterId, name }) => ({ role, waiterId, name });
const pin = { type: "string", pattern: "^[0-9]{6}$" };
const pattern = { type: "array", minItems: 4, maxItems: 9, items: { type: "integer", minimum: 1, maximum: 9 } };

const tokenMode = (token) => (token.startsWith("bb_test_") ? "test" : "live");
const tokenHint = (token) => `${token.slice(0, token.indexOf("_", 3) + 1)}…${token.slice(-4)}`;

// A waiter's sealed PIN opens only for that waiter in that business.
const pinContext = (request, waiterId) => `${request.venue.schema_name}:waiter-pin:${waiterId}`;
export function buildApp({
  pool,
  provider = "PostgreSQL",
  origins = [],
  allowedIps = [],
  trustProxy = false,
  secureCookies = false,
  allowedHosts = ["localhost", "127.0.0.1"],
  // Legacy single-business setup; a token a manager saves in Cilësimet takes priority.
  blueBill = {
    token: process.env.BLUEBILL_API_TOKEN,
    venueSlug: process.env.BLUEBILL_VENUE_SLUG,
  },
  secretKey = process.env.BLUEBAR_SECRET_KEY,
  mcpOrigin = null,
  // Albanian → the online menu's other languages (null: no translation, the menu shows Albanian).
  translate = deeplTranslator(process.env.DEEPL_API_KEY),
  // A waiter's spoken order → menu products (null: no voice ordering).
  voice = geminiVoice(process.env.GEMINI_API_KEY || process.env.GEMINI_KEY),
  // A photo of a printed menu → rows for "Shto shumë" (null: no reading menus from photos).
  menuPhoto = geminiMenuPhoto(process.env.GEMINI_API_KEY || process.env.GEMINI_KEY),
  // A photo of the venue's table or floor → its drawing for the 3D floor (null: no drawing from photos).
  furniture = geminiFurniture(process.env.GEMINI_API_KEY || process.env.GEMINI_KEY),
  // A supplier's invoice → what arrived, by product; receipts or a statement → expenses.
  delivery = geminiDelivery(process.env.GEMINI_API_KEY || process.env.GEMINI_KEY),
  expensesReader = geminiExpenses(process.env.GEMINI_API_KEY || process.env.GEMINI_KEY),
  // A LuxHotel (Firebase) ID token → the LuxHotel account it proves; throws when it doesn't.
  luxhotel = (token) => verifyLuxHotelToken(token, process.env.LUXHOTEL_PROJECT_ID || process.env.VITE_LUXHOTEL_PROJECT_ID),
}) {
  const app = Fastify({
    logger: false,
    bodyLimit: 16384,
    requestTimeout: 20000,
    trustProxy,
  });
  const allowed = new Set(origins);
  const hosts = new Set(allowedHosts);
  const requestCookie = request => cookieName(secureCookies, request.venue.slug);
  const waiterIpOk = request => {
    const ips = request.venue.use_legacy_network ? allowedIps : request.venue.allowed_ips;
    if (!request.venue.use_legacy_network && !ips.length) return false;
    return ipPolicy(ips)(request.ip);
  };
  const loginBudget = throttle();
  // The audit log for changes that aren't commands (settings, PINs, photos, fiscalization…):
  // written before the reply leaves, only when it succeeded, with who made it. Secrets and
  // images never reach it (auditPayload).
  const AUDITED = {
    "PUT /api/venue/menu": "menu.settings",
    "PUT /api/venue/menu-brand": "menu.brand",
    "PUT /api/venue/menu-logo": "menu.logo",
    "DELETE /api/venue/menu-logo": "menu.logoRemove",
    "POST /api/venue/menu/translate": "menu.translate",
    "PUT /api/venue/menu/i18n": "menu.translationFix",
    "POST /api/accounts": "account.add",
    "PUT /api/accounts/:id": "account.edit",
    "DELETE /api/accounts/:id": "account.delete",
    "POST /api/accounts/moves": "account.move",
    "POST /api/expenses": "expense.add",
    "PUT /api/expenses/:id": "expense.edit",
    "DELETE /api/expenses/:id": "expense.delete",
    "PUT /api/products/:id/photo": "product.photo",
    "DELETE /api/products/:id/photo": "product.photoRemove",
    "PUT /api/integrations/bluebill": "fiscal.connect",
    "DELETE /api/integrations/bluebill": "fiscal.disconnect",
    "PUT /api/venue/network": "venue.network",
    "PUT /api/venue/manager-login": "login.manager",
    "PUT /api/venue/login-mode": "login.waiters",
    "PUT /api/accounts/waiters/:id/pin": "waiter.pin",
    "GET /api/accounts/waiters/:id/pin": "waiter.pinView",
    "PUT /api/accounts/waiters/:id/pattern": "waiter.pattern",
    "PUT /api/accounts/me": "account.me",
    "POST /api/print/pairing": "print.pairing",
    "POST /api/print/key": "print.key",
    "POST /api/print/test": "print.test",
    "POST /api/print/reprint": "print.reprint",
    "POST /api/integrations/gpt": "gpt.key",
    "DELETE /api/integrations/gpt": "gpt.keyRevoke",
  };
  app.addHook("onSend", async (request, reply, payload) => {
    const type = AUDITED[`${request.method} ${request.routeOptions?.url}`];
    if (!type || reply.statusCode >= 400 || !request.db) return payload;
    const id = request.params?.id;
    const target = id === undefined ? {} : type.startsWith("waiter.") ? { waiterId: Number(id) } : type.startsWith("expense.") ? { expenseId: id } : type.startsWith("account.") ? { accountId: Number(id) } : { productId: Number(id) };
    const body = request.body && typeof request.body === "object" ? request.body : {};
    await request.db.query(
      "INSERT INTO bluebar.commands(id, payload_hash, type, result, actor, payload) VALUES($1, '', $2, '{}'::jsonb, $3, $4)",
      [randomUUID(), type, request.user?.name || null, auditPayload({ ...target, ...body })],
    ).catch(() => {}); // never fails the change itself
    return payload;
  });
  // JSON over the wire gzipped when the browser takes it: the state snapshot shrinks ~6x, which
  // is what a waiter's phone on a weak connection waits for. Registered last, so it sees the
  // final body. Small replies and binary ones (print jobs, files) go out as they are.
  app.addHook("onSend", async (request, reply, payload) => {
    if (typeof payload !== "string" || payload.length < 1024 || reply.getHeader("content-encoding")) return payload;
    if (!/\bgzip\b/.test(request.headers["accept-encoding"] || "")) return payload;
    if (!String(reply.getHeader("content-type") || "").startsWith("application/json")) return payload;
    reply.header("Content-Encoding", "gzip").header("Vary", "Accept-Encoding").removeHeader("content-length");
    return gzipSync(payload);
  });
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "DENY");
    const host = request.headers.host?.split(":")[0];
    if (!hosts.has(host))
      return reply.code(403).send({ error: "Host i palejuar." });
    const path = request.url.split("?")[0];
    // Fetched by curl/PowerShell or a download link: carries only its one-time code.
    if (request.method === "GET" && path.startsWith("/api/print/install/")) return;
    // The public online menu: opened by guests' phones and <img> tags, read-only, no
    // session, and each route resolves its own business from the URL.
    if (request.method === "GET" && path.startsWith("/api/menu/")) return;
    // Product photos on staff screens: an <img> can't send the app's header, so this one
    // read-only route names its business in the URL (?b=) and still needs a staff session.
    // The 3D floor's drawings are <image>s too, and work the same way.
    if (request.method === "GET" && (path.startsWith("/api/product-photo/") || path.startsWith("/api/floor-asset/"))) {
      requireDb();
      request.venue = await resolveVenue(pool, new URL(request.url, "http://x").searchParams.get("b") || "bluebar");
      request.db = tenantPool(pool, request.venue.schema_name);
      return;
    }
    // ChatGPT Actions (OpenAI's servers, not a browser): read-only GETs, the business comes
    // from the bearer API key. The spec itself is public so the GPT editor can import it.
    if (path.startsWith("/api/gpt/")) {
      if (request.method !== "GET") return reply.code(405).send({ error: "Read-only API." });
      if (path === "/api/gpt/openapi.json") return;
      requireDb();
      request.venue = await gptVenue(pool, request.headers.authorization);
      request.db = tenantPool(pool, request.venue.schema_name);
      return;
    }
    const origin = request.headers.origin;
    if (origin && !allowed.has(origin))
      return reply.code(403).send({ error: "Origin i palejuar." });
    // No CORS: cross-site browser requests cannot add this non-simple header.
    if (request.headers["x-bluebar-client"] !== "1")
      return reply.code(403).send({ error: "Kërkesë e palejuar." });
    if (path === "/api/venues/register" || path === "/api/luxhotel/login" || path === "/api/print/pair" || path.startsWith("/api/menu/") || path.startsWith("/api/admin/")) return;
    requireDb();
    request.venue = await resolveVenue(pool, request.headers["x-bluebar-venue"] || "bluebar");
    request.db = tenantPool(pool, request.venue.schema_name);
  });
  const requireDb = () => {
    if (!pool)
      throw new AppError(
        "Mungon DATABASE_URL në .env. Vendosni lidhjen Neon dhe rinisni serverin.",
        503,
      );
  };
  // Runs before body validation so unauthenticated callers learn nothing about the schema.
  const session =
    (...roles) =>
    async (request) => {
      requireDb();
      const token = readCookie(request, requestCookie(request));
      const user = token && (await findSession(request.db, token));
      if (!user) throw new AppError("Sesioni ka skaduar. Hyni përsëri.", 401);
      if (user.role === "waiter" && !waiterIpOk(request))
        throw new AppError("Kamarierët punojnë vetëm kur janë lidhur me Wi-Fi-n e lokalit.", 403);
      if (roles.length && !roles.includes(user.role))
        throw new AppError("Nuk keni leje për këtë veprim.", 403);
      request.user = user;
      request.sessionToken = token;
    };
  // Managers get PIN status; waiters only see what a shift needs (no history, cash float or stock log).
  const present = async (data, request) => {
    const { user, db } = request;
    if (data.patch) return { ...data, provider };
    const fiscal = await fiscalStatus(request);
    const state = { ...data.state, fiscal: { enabled: fiscal.enabled, mode: fiscal.mode } };
    if (user.role === "manager") {
      const secrets = new Map(
        (
          await db.query(
            `SELECT waiter_id, secret_hash IS NOT NULL AS pin, pattern_hash IS NOT NULL AS pattern, shared_pin
             FROM bluebar.accounts WHERE role = 'waiter'`,
          )
        ).rows.map((r) => [r.waiter_id, r]),
      );
      const waiters = state.waiters.map((w) => ({
        ...w,
        hasPin: Boolean(secrets.get(w.id)?.pin),
        hasPattern: Boolean(secrets.get(w.id)?.pattern),
        // Found at sign-in to share its PIN with someone else: needs a new one.
        pinShared: Boolean(secrets.get(w.id)?.shared_pin),
      }));
      return { ...data, state: { ...state, waiters }, provider };
    }
    // A waiter given one room sees only its tables, and the shifts and slips of the tills
    // that serve them.
    const own = state.waiters.find((w) => w.id === user.waiterId)?.area;
    const ownTables = state.tables.filter((t) => t.active && (!own || t.area === own));
    const ownTills = new Set(ownTables.map((t) => posOf(state, t)));
    const mineTable = (id) => { const t = state.tables.find((x) => x.id === id); return Boolean(t) && (!own || t.area === own); };
    const openShifts = state.openShifts
      .filter((x) => !own || ownTills.has(x.posId))
      .map(({ id, posId, opened }) => ({ id, posId, opened }));
    return {
      ...data,
      state: {
        ...state,
        openShifts,
        shifts: [],
        movements: [],
        refunds: [],
        invoices: state.invoices.filter((i) => openShifts.some((x) => x.id === i.shiftId)),
        tables: ownTables,
        guestOrders: (state.guestOrders || []).filter((g) => mineTable(g.table)),
        guestAlerts: (state.guestAlerts || []).filter((g) => mineTable(g.table)),
        // Slips of other rooms' tables are none of this waiter's business.
        tickets: own ? state.tickets.filter((k) => mineTable(k.table)) : state.tickets,
      },
      provider,
    };
  };
  // Best-effort enrichment of an already-paid invoice, called from a dedicated endpoint
  // (never chained into order.pay itself) so a slow or unreachable BlueBill delays
  // fiscalization — retryable via the same endpoint — without ever affecting the payment.
  const serverToken = (request) =>
    blueBill.token && blueBill.venueSlug && request.venue.slug === blueBill.venueSlug ? blueBill.token : null;
  const connectionRow = async (request) =>
    (await request.db.query("SELECT * FROM bluebar.bluebill_connection")).rows[0];
  // The token this business fiscalizes with: its own (saved in Cilësimet), else the legacy
  // server one. null when neither is usable — including a saved token that no longer opens.
  const blueBillToken = async (request) => {
    const row = await connectionRow(request);
    if (row) {
      if (!secretKey) return null;
      try {
        return open(secretKey, row.token_cipher, request.venue.schema_name);
      } catch {
        return null;
      }
    }
    return serverToken(request);
  };
  // Safe to show a manager: never the token itself.
  const fiscalStatus = async (request) => {
    const row = await connectionRow(request);
    if (row) {
      const token = await blueBillToken(request);
      return {
        enabled: Boolean(token), source: "venue", mode: row.mode, hint: row.token_hint,
        connectedBy: row.connected_by, connectedAt: row.connected_at.toISOString?.() ?? row.connected_at,
        ...(!token && { problem: "Token-i i ruajtur nuk mund të lexohet më. Vendoseni përsëri." }),
      };
    }
    const legacy = serverToken(request);
    if (legacy) return { enabled: true, source: "server", mode: tokenMode(legacy), hint: tokenHint(legacy) };
    return { enabled: false, source: null, mode: null };
  };
  // methodOverride lets a manager report a different payment method to BlueBill than
  // what's on BlueBar's own record (see buildBlueBillPayload) — it's folded into the
  // idempotency key so switching methods on a retry gets a fresh BlueBill draft instead
  // of replaying the previous attempt's (mismatched) cached one.
  const fiscalizeInvoiceInState = async (request, invoiceId, result, methodOverride) => {
    const token = invoiceId && (await blueBillToken(request));
    if (!token) return result;
    const invoice = result.state.invoices.find((i) => i.id === invoiceId);
    // A fully comped bill sold nothing: there's nothing to report.
    if (!invoice || invoice.fiscalStatus === "fiskalizuar" || invoice.total === 0) return result;
    const withInvoice = (patch) => ({
      ...result,
      state: {
        ...result.state,
        invoices: result.state.invoices.map((i) => (i.id === invoiceId ? { ...i, ...patch } : i)),
      },
    });
    try {
      const key = `bluebar-${request.venue.slug}-${invoiceId}-${methodOverride || invoice.method}`;
      const fiscal = await fiscalizeInvoice(token, invoice, key, blueBill.fetchImpl, methodOverride);
      await setInvoiceFiscalResult(request.db, invoiceId, { status: "fiskalizuar", ...fiscal });
      return withInvoice({
        fiscalStatus: "fiskalizuar", fiscalIic: fiscal.iic, fiscalFic: fiscal.fic,
        fiscalVerificationUrl: fiscal.verificationUrl,
      });
    } catch (e) {
      await setInvoiceFiscalResult(request.db, invoiceId, { status: "dështoi" }).catch(() => {});
      // Not stored: tells the person who asked why, so they know what to do next.
      return { ...withInvoice({ fiscalStatus: "dështoi" }), fiscalError: FISCAL_FAILURE_MESSAGES[e.reason] || FISCAL_FAILURE_MESSAGES.rejected };
    }
  };
  const start = async (request, reply, accountId) => {
    const token = await issueSession(request.db, accountId);
    reply.header("Set-Cookie", sessionCookie(secureCookies, token, 12 * 3600, request.venue.slug));
    return { ...publicUser(await findSession(request.db, token)), venue: publicVenue(request.venue) };
  };
  // Sign-in and registration attempts: a fast in-memory check, then an hourly budget
  // in the database that every serverless instance shares.
  const attempt = async (request) => {
    if (!loginBudget(request.ip) || (await spendBudget(pool, `login:${request.ip}`)) > 300)
      throw new AppError("Shumë përpjekje. Provoni pas pak minutash.", 429);
  };

  app.post("/api/venues/register", {
    schema: { body: { type: "object", additionalProperties: false, required: ["slug", "name", "pin"],
      properties: { slug: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{2,39}$" }, name: { type: "string", minLength: 2, maxLength: 80 }, pin,
        website: { type: "string", maxLength: 200 }, luxhotelToken: { type: "string", maxLength: 4096 } } } },
  }, async (request, reply) => {
    requireDb();
    await attempt(request);
    // Honeypot: the form hides this field from people; anything that fills it is a bot.
    if (request.body.website) throw new AppError("Regjistrimi nuk u pranua.", 400);
    // "Regjistrohu me LuxHotel": the new business belongs to that LuxHotel account.
    const luxhotelUid = request.body.luxhotelToken ? (await luxhotel(request.body.luxhotelToken)).uid : null;
    const { venue, accountId } = await registerVenue(pool, { ...request.body, luxhotelUid }, request.ip).catch((error) => {
      if (error.code !== "23505") throw error;
      throw /luxhotel/.test(error.constraint || error.message)
        ? new AppError("Kjo llogari LuxHotel ka tashmë një biznes BlueBar. Hyni me LuxHotel.", 409)
        : new AppError("Ky kod biznesi është i zënë. Zgjidhni një tjetër.", 409);
    });
    request.venue = venue;
    request.db = tenantPool(pool, venue.schema_name);
    reply.code(201);
    return start(request, reply, accountId);
  });
  // "Hyr me LuxHotel": the LuxHotel account's own business, its manager signed in. No
  // business yet: 404, and the screen offers to create one with LuxHotel.
  app.post("/api/luxhotel/login", {
    schema: { body: { type: "object", additionalProperties: false, required: ["token"],
      properties: { token: { type: "string", maxLength: 4096 } } } },
  }, async (request, reply) => {
    requireDb();
    await attempt(request);
    const { uid } = await luxhotel(request.body.token);
    const venue = (await pool.query("SELECT * FROM bluebar_catalog.venues WHERE luxhotel_uid = $1", [uid])).rows[0];
    if (!venue) throw new AppError("Kjo llogari LuxHotel nuk ka ende biznes në BlueBar.", 404);
    if (venue.suspended_at) throw new AppError("Ky biznes është pezulluar. Kontaktoni BlueSquare.", 403);
    request.venue = venue;
    request.db = tenantPool(pool, venue.schema_name);
    const manager = (await request.db.query("SELECT id FROM bluebar.accounts WHERE role = 'manager' AND active ORDER BY id LIMIT 1")).rows[0];
    if (!manager) throw new AppError("Biznesi nuk ka menaxher aktiv.", 409);
    return start(request, reply, manager.id);
  });
  app.get("/api/venue", async request => publicVenue(request.venue));
  registerGpt(app, { pool, session });
  registerAdmin(app, { pool, secretKey, secureCookies });
  app.get("/api/integrations/mcp", { preValidation: session("manager") }, async (request) => {
    if (!mcpOrigin) return { endpoint: null };
    const connections = new URL("/oauth/bluebar/connections", mcpOrigin);
    connections.searchParams.set("business", request.venue.slug);
    return { endpoint: new URL("/mcp", mcpOrigin).href, connections: connections.href, business: request.venue.slug };
  });

  // ---- Online menu. Guests see only products the manager left visible, and only
  // their guest-facing fields: never stock, departments or anything about orders.
  const menuBudget = throttle(600, 10 * 60_000);
  const menuVenue = async (request) => {
    requireDb();
    if (!menuBudget(request.ip)) throw new AppError("Shumë kërkesa. Provoni pas pak.", 429);
    const venue = await resolveVenue(pool, request.params.slug);
    if (!venue.menu_enabled) throw new AppError("Menuja nuk është e disponueshme.", 404);
    return { venue, db: tenantPool(pool, venue.schema_name) };
  };
  const photoVersion = (at) => (at ? new Date(at).getTime().toString(36) : null);
  // A guest gets the words, not how they were made (a manager's fix and what it was for).
  const publicI18n = (i18n) =>
    Object.fromEntries(Object.entries(i18n || {}).map(([lang, { manual, source, ...words }]) => [lang, words]));
  app.get("/api/menu/:slug", async (request, reply) => {
    const { venue, db } = await menuVenue(request);
    const [categories, products, brand] = await Promise.all([
      db.query("SELECT name, i18n FROM bluebar.categories ORDER BY name"),
      db.query(`SELECT id, name, i18n, description, price, category, available, extras, photo_at, calories, portion
                FROM bluebar.products WHERE menu_visible ORDER BY name`),
      db.query("SELECT tagline, accent, logo_at, euro, euro_rate FROM bluebar.menu_branding WHERE id = 1"),
    ]);
    const b = brand.rows[0] || {};
    // A shared cache in front answers most guests for up to a minute; a phone always asks again,
    // so turning the menu off or changing a price never sticks on a guest's phone.
    reply.header("Cache-Control", "public, max-age=0, s-maxage=60");
    return {
      name: venue.name,
      ordering: Boolean(venue.menu_ordering),
      brand: { tagline: b.tagline || "", accent: b.accent || "blue", logo: photoVersion(b.logo_at) },
      // Lek for 1 €, when foreign guests see prices in euro; null: always Lek.
      euroRate: b.euro ? Number(b.euro_rate) : null,
      categories: categories.rows
        .filter((c) => products.rows.some((p) => p.category === c.name))
        .map((c) => ({ name: c.name, i18n: publicI18n(c.i18n) })),
      products: products.rows.map((p) => ({
        id: p.id, name: p.name, description: p.description, i18n: publicI18n(p.i18n),
        price: p.price, category: p.category, available: p.available, calories: p.calories ?? null, portion: p.portion || "",
        extras: (p.extras || []).map(({ name, price, group }) => (group ? { name, price, group } : { name, price })),
        photo: photoVersion(p.photo_at),
      })),
    };
  });
  app.get("/api/menu/:slug/photo/:id", async (request, reply) => {
    const { db } = await menuVenue(request);
    const id = Number(request.params.id);
    const photo = Number.isSafeInteger(id) && id > 0 && (await db.query(
      `SELECT f.type, f.data FROM bluebar.product_photos f JOIN bluebar.products p ON p.id = f.product_id
       WHERE f.product_id = $1 AND p.menu_visible`, [id])).rows[0];
    if (!photo) throw new AppError("Fotoja nuk u gjet.", 404);
    // The URL carries the photo's version (?v=), so it can be cached for good.
    reply.header("Cache-Control", "public, max-age=31536000, immutable").type(photo.type);
    return Buffer.from(photo.data);
  });
  app.put("/api/venue/menu", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, minProperties: 1,
      properties: { enabled: { type: "boolean" }, ordering: { type: "boolean" } } } },
  }, async (request) => {
    const { enabled = null, ordering = null } = request.body;
    const row = (await pool.query(
      `UPDATE bluebar_catalog.venues SET menu_enabled = COALESCE($1, menu_enabled), menu_ordering = COALESCE($2, menu_ordering)
       WHERE slug = $3 RETURNING menu_enabled, menu_ordering`,
      [enabled, ordering, request.venue.slug],
    )).rows[0];
    return { menuEnabled: row.menu_enabled, menuOrdering: row.menu_ordering };
  });

  // ---- Guests ordering from the menu. Only someone holding a table's QR code can order
  // for it: the code carries a key signed with the business's own secret. Nothing a
  // guest sends is trusted beyond product ids, quantities and chosen extras; every
  // order waits for staff (guest.accept) before it touches the table.
  const menuSecret = async (venue) =>
    venue.menu_secret ||
    (await pool.query(
      "UPDATE bluebar_catalog.venues SET menu_secret = COALESCE(menu_secret, $1) WHERE slug = $2 RETURNING menu_secret",
      [randomBytes(32).toString("base64url"), venue.slug],
    )).rows[0].menu_secret;
  const tableKey = (secret, tableId) => createHmac("sha256", secret).update(`table:${tableId}`).digest("base64url").slice(0, 16);
  const keyOk = async (venue, tableId, key) => {
    const expected = Buffer.from(tableKey(await menuSecret(venue), tableId));
    const given = Buffer.from(typeof key === "string" ? key : "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const hashToken = (token) => createHash("sha256").update(token).digest("hex");
  // Can this table order right now? (The menu asks before showing the order buttons.)
  const orderingAt = (venue, state, tableId) => {
    const table = state.tables.find((t) => t.id === tableId && t.active);
    if (!venue.menu_ordering || !table) return { open: false, reason: "off", message: "Porositë nga menuja nuk janë aktive." };
    return { open: true, table };
  };
  app.get("/api/menu/:slug/table/:table", async (request) => {
    const { venue, db } = await menuVenue(request);
    const tableId = Number(request.params.table);
    if (!Number.isSafeInteger(tableId) || !(await keyOk(venue, tableId, request.query.k)))
      return { table: tableId || null, open: false, reason: "key", message: "Skanoni kodin QR të tavolinës për të porositur." };
    const { open, reason, message } = orderingAt(venue, (await readSnapshot(db)).state, tableId);
    return { table: tableId, open, reason, message };
  });
  app.get("/api/venue/menu/tables", { preValidation: session("manager") }, async (request) => {
    const secret = await menuSecret(request.venue);
    const tables = (await request.db.query("SELECT id FROM bluebar.dining_tables WHERE active ORDER BY id")).rows;
    return { tables: tables.map((t) => ({ id: t.id, key: tableKey(secret, t.id) })) };
  });
  app.post("/api/menu/:slug/orders", {
    schema: {
      body: {
        type: "object", additionalProperties: false, required: ["table", "key", "items"],
        properties: {
          table: { type: "integer", minimum: 1 },
          key: { type: "string", maxLength: 40 },
          note: { type: "string", maxLength: 200 },
          items: {
            type: "array", minItems: 1, maxItems: 30,
            items: {
              type: "object", additionalProperties: false, required: ["productId", "qty"],
              properties: {
                productId: { type: "integer", minimum: 1 },
                qty: { type: "integer", minimum: 1, maximum: 20 },
                extras: { type: "array", maxItems: 10, items: { type: "string", maxLength: 60 } },
                note: { type: "string", maxLength: 120 },
              },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    const { venue, db } = await menuVenue(request);
    const { table: tableId, key, items, note = "" } = request.body;
    if (!(await keyOk(venue, tableId, key))) throw new AppError("Skanoni kodin QR të tavolinës për të porositur.", 403);
    if ((await spendBudget(pool, `guest-order:${request.ip}`)) > 20)
      throw new AppError("Shumë porosi nga kjo pajisje. Thërrisni kamarierin.", 429);
    const { state } = await readSnapshot(db);
    const { open, message } = orderingAt(venue, state, tableId);
    if (!open) throw new AppError(message, 409);
    // No waiter checks it before the kitchen does, so a table gets a bounded number of orders.
    const recent = (await db.query(
      "SELECT count(*)::int AS n FROM bluebar.guest_orders WHERE table_id = $1 AND created_at > now() - interval '30 minutes'", [tableId],
    )).rows[0].n;
    if (recent >= 6) throw new AppError("Shumë porosi nga kjo tavolinë. Thërrisni kamarierin.", 429);
    if (items.reduce((s, i) => s + i.qty, 0) > 40) throw new AppError("Porosia është shumë e madhe. Thërrisni kamarierin.", 400);
    const clean = items.map((item) => {
      const product = state.products.find((p) => p.id === item.productId && p.menuVisible !== false);
      if (!product) throw new AppError("Një produkt nuk është më në menu. Rifreskoni menunë.", 409);
      if (product.available === false) throw new AppError(`${product.name} ka mbaruar.`, 409);
      let extras;
      try {
        extras = resolveExtras(product, item.extras || []).map((x) => x.name);
      } catch (e) {
        throw new AppError(e.message, 400);
      }
      return { productId: product.id, qty: item.qty, extras, note: (item.note || "").trim() };
    });
    const token = randomBytes(18).toString("base64url");
    const id = (await db.query(
      "INSERT INTO bluebar.guest_orders(table_id, items, note, token_hash) VALUES($1,$2,$3,$4) RETURNING id",
      [tableId, JSON.stringify(clean), note.trim(), hashToken(token)],
    )).rows[0].id;
    // Straight to the table and its stations, as if the table's waiter had entered it. The
    // order is the table waiter's, else a waiter of that till's, else any active one.
    // If it can't go through (stock ran out, no active waiter, a concurrent change three
    // times running), it stays waiting and staff accept it by hand: never lost.
    const table = state.tables.find((t) => t.id === tableId);
    const active = state.waiters.filter((w) => w.active);
    const waiterId = table.waiter ?? (active.find((w) => w.area === table.area) ?? active.find((w) => !w.area) ?? active[0])?.id;
    let status = "pending";
    for (let attempt = 0; waiterId && attempt < 3 && status === "pending"; attempt++) {
      try {
        const { version } = await readSnapshot(db);
        await execute(db, { id: randomUUID(), version, type: "guest.accept", payload: { id, waiterId } }, { role: "system", name: "Menuja online" });
        status = "accepted";
      } catch (e) {
        if (e.statusCode !== 409) break;
      }
    }
    if (status === "pending") await bumpRevision(db);
    reply.code(201);
    return { id, token, status };
  });
  // The guest's phone follows its order: waiting, accepted (on its way) or rejected.
  app.get("/api/menu/:slug/orders/:id", async (request) => {
    const { db } = await menuVenue(request);
    const id = Number(request.params.id);
    const token = String(request.query.token || "");
    const row = Number.isSafeInteger(id) && token && (await db.query(
      "SELECT status, reason FROM bluebar.guest_orders WHERE id = $1 AND token_hash = $2", [id, hashToken(token)],
    )).rows[0];
    if (!row) throw new AppError("Porosia nuk u gjet.", 404);
    return { status: row.status, reason: row.reason };
  });
  // A product's photo, as the browser already shrank it (WebP or JPEG, at most ~400 KB).
  // Checked by its first bytes, not by what the request claims.
  const readPhoto = (dataUrl, { png = false, max = 400000 } = {}) => {
    const m = /^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/]+=*)$/.exec(dataUrl);
    const data = m && Buffer.from(m[2], "base64");
    const isWebp = data && data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP";
    const isJpeg = data && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    const isPng = png && data && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const ok = { "image/webp": isWebp, "image/jpeg": isJpeg, "image/png": isPng };
    if (!data || !ok[m[1]]) throw new AppError(png ? "Logo duhet të jetë PNG, WebP ose JPEG." : "Fotoja nuk është WebP ose JPEG i vlefshëm.", 400);
    if (data.length > max) throw new AppError("Fotoja është shumë e madhe.", 413);
    return { type: m[1], data };
  };
  const productId = (request) => {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new AppError("Produkti nuk ekziston.", 404);
    return id;
  };
  // A photo change isn't a till command (no version conflict for orders in flight), but it
  // bumps the revision so every open screen picks up the new photo on its next refresh.
  const photoChanged = (db, id, at) =>
    db.query(
      `WITH p AS (UPDATE bluebar.products SET photo_at = ${at} WHERE id = $1 RETURNING id)
       UPDATE bluebar.control SET revision = revision + 1 WHERE id = 1 AND EXISTS (SELECT 1 FROM p) RETURNING 1`,
      [id],
    );
  app.get("/api/product-photo/:id", { preValidation: session() }, async (request, reply) => {
    const photo = (await request.db.query("SELECT type, data FROM bluebar.product_photos WHERE product_id=$1", [productId(request)])).rows[0];
    if (!photo) throw new AppError("Fotoja nuk u gjet.", 404);
    // Versioned by the URL (?v=), private to this device's browser.
    reply.header("Cache-Control", "private, max-age=31536000, immutable").type(photo.type);
    return Buffer.from(photo.data);
  });
  app.get("/api/products/:id/photo", { preValidation: session("manager") }, async (request) => {
    const photo = (await request.db.query("SELECT type, data FROM bluebar.product_photos WHERE product_id=$1", [productId(request)])).rows[0];
    return { dataUrl: photo ? `data:${photo.type};base64,${Buffer.from(photo.data).toString("base64")}` : null };
  });
  app.put("/api/products/:id/photo", {
    // The one route that carries a picture: the app's 16 KB limit stays everywhere else.
    bodyLimit: 600000,
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["dataUrl"], properties: { dataUrl: { type: "string", maxLength: 560000 } } } },
  }, async (request) => {
    const id = productId(request);
    const { type, data } = readPhoto(request.body.dataUrl);
    await request.db.query(
      `INSERT INTO bluebar.product_photos(product_id, type, data) VALUES($1,$2,$3)
       ON CONFLICT(product_id) DO UPDATE SET type=$2, data=$3`, [id, type, data],
    ).catch((error) => {
      throw error.code === "23503" ? new AppError("Produkti nuk ekziston.", 404) : error;
    });
    await photoChanged(request.db, id, "now()");
    return { ok: true };
  });
  // The online menu's other languages, written by the translator whenever a product or
  // category is saved; the manager never types them. Awaited (a serverless function may
  // stop after replying), the languages in parallel so the translator's own timeout bounds
  // it, and never fails the save.
  const clip = (text, max) => String(text || "").slice(0, max);
  // Rows into every language: [{name, description?, extras?}] → per row {lang: {name,
  // description, extras: {Albanian extra: its translation}}}.
  const translateRows = async (rows) => {
    const at = [];
    const texts = rows.flatMap((r) => (at.push(at.length ? at.at(-1) + 2 + (rows[at.length - 1].extras?.length || 0) : 0),
      [r.name, r.description || "-", ...(r.extras || [])]));
    // Each piece once more after a short wait if DeepL is slow or busy: otherwise one language
    // failing would drop all five.
    const once = (batch, lang) =>
      translate(batch, lang).catch(() => new Promise((r) => setTimeout(r, 400)).then(() => translate(batch, lang)));
    const byLang = await Promise.all(LANGS.map(async (lang) => {
      const out = [];
      for (let i = 0; i < texts.length; i += 50) out.push(...(await once(texts.slice(i, i + 50), lang)));
      return out;
    }));
    return rows.map((r, n) => Object.fromEntries(LANGS.map((lang, l) => [lang, {
      name: clip(byLang[l][at[n]], 80),
      ...(r.description !== undefined && { description: r.description ? clip(byLang[l][at[n] + 1], 300) : "" }),
      ...(r.extras?.length && { extras: Object.fromEntries(r.extras.map((x, k) => [x, clip(byLang[l][at[n] + 2 + k], 60)])) }),
    }])));
  };
  // What a manager's fix of a product's translation was made for: if this changes, the fix is stale.
  const productSource = (p) => `${p.name}\n${p.description || ""}`;
  // What of a product's extras is translated: each extra's name and each group's name.
  const extraTexts = (extras = []) => [...new Set(extras.flatMap((x) => (x.group ? [x.name, x.group] : [x.name])))];
  const translateSaved = async (db, type, payload, state) => {
    if (!translate || !state) return;
    try {
      if (type === "product.save") {
        const name = String(payload.name || "").trim().toLowerCase();
        const p = state.products.find((x) => x.name.toLowerCase() === name);
        if (!p) return;
        const [fresh] = await translateRows([{ name: p.name, description: p.description || "", extras: extraTexts(p.extras) }]);
        const old = (await db.query("SELECT i18n FROM bluebar.products WHERE id=$1", [p.id])).rows[0]?.i18n || {};
        const source = productSource(p);
        const i18n = Object.fromEntries(LANGS.map((l) => [l, old[l]?.manual && old[l].source === source ? old[l] : fresh[l]]));
        await db.query("UPDATE bluebar.products SET i18n=$2 WHERE id=$1", [p.id, i18n]);
      } else {
        const category = String(payload.name || "").trim();
        const [i18n] = await translateRows([{ name: category }]);
        await db.query("UPDATE bluebar.categories SET i18n=$2 WHERE name=$1", [category, i18n]);
      }
      await bumpRevision(db);
    } catch {
      // Best effort: the menu keeps the Albanian until the next save or a manual translate.
    }
  };
  // Ordering by voice (Tavolina popup): the recording goes to Gemini with the products that
  // can be ordered now; only those ids come back, each with a sane quantity.
  const voiceBudget = throttle(120, 10 * 60_000);
  app.post("/api/voice-order", {
    preValidation: session(),
    bodyLimit: 2_000_000,
    schema: { body: { type: "object", additionalProperties: false, required: ["audio", "mime"], properties: {
      audio: { type: "string", minLength: 100, maxLength: 1_900_000 },
      mime: { type: "string", maxLength: 80, pattern: "^audio/[a-z0-9.+-]+(;.*)?$" },
    } } },
  }, async (request) => {
    if (!voice) throw new AppError("Porosia me zë nuk është konfiguruar në server (GEMINI_API_KEY).", 503);
    if (!voiceBudget(`${request.venue.slug}:${request.user.id}`)) throw new AppError("Shumë porosi me zë për pak kohë. Prisni një minutë.", 429);
    const products = (await request.db.query(
      "SELECT id, name FROM bluebar.products WHERE available AND (NOT track_stock OR stock > 0) ORDER BY name",
    )).rows;
    let out;
    try {
      out = await voice({ audio: request.body.audio, mime: request.body.mime.split(";")[0], products });
    } catch (e) {
      console.error("voice-order:", e.message);
      throw new AppError(`Shërbimi i zërit nuk u përgjigj${e.status ? ` (Gemini ${e.status})` : ""}. Provoni sërish.`, 502);
    }
    const known = new Set(products.map((p) => p.id));
    const items = new Map();
    for (const x of Array.isArray(out?.items) ? out.items : []) {
      const id = Number(x?.id), qty = Number(x?.qty);
      if (known.has(id) && Number.isInteger(qty) && qty > 0) items.set(id, Math.min(20, (items.get(id) || 0) + qty));
    }
    return { heard: String(out?.heard || "").slice(0, 500), items: [...items].map(([id, qty]) => ({ id, qty })) };
  });
  // The 3D floor (Menaxho sallën). "Nga një foto": Gemini draws the venue's own table or floor
  // from a photo; the manager looks at the drawing, then saves it as a floor asset. A table
  // wears one (dining_tables.sprite), the room's floor is one (control.floor_texture).
  const assetId = (request) => {
    const id = request.params?.id ?? request.body?.assetId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id || "")) throw new AppError("Vizatimi nuk u gjet.", 404);
    return id;
  };
  const pictureBody = (extra, required) => ({ body: { type: "object", additionalProperties: false, required, properties: {
    kind: { type: "string", enum: ["table", "floor"] }, ...extra,
  } } });
  const drawBudget = throttle(20, 10 * 60_000);
  app.post("/api/floor/draw", {
    preValidation: session("manager"),
    bodyLimit: 2_000_000,
    schema: pictureBody({ image: { type: "string", maxLength: 1_900_000, pattern: "^data:image/(jpeg|png|webp);base64," } }, ["kind", "image"]),
  }, async (request) => {
    if (!furniture) throw new AppError("Vizatimi nga foto nuk është konfiguruar në server (GEMINI_API_KEY).", 503);
    if (!drawBudget(request.venue.slug)) throw new AppError("Shumë foto për pak kohë. Prisni disa minuta.", 429);
    const [head, image] = request.body.image.split(",");
    try {
      const out = await furniture({ image, mime: head.slice(5, head.indexOf(";")), kind: request.body.kind });
      return { image: `data:${out.mime};base64,${out.image}` };
    } catch (e) {
      console.error("floor/draw:", e.message);
      // 429 here is the key's missing image quota (Google's image model isn't in the free tier).
      if (e.status === 429) throw new AppError("Vizatimi me AI kërkon kuotë për imazhe te Google (plan me pagesë për çelësin Gemini).", 503);
      throw new AppError(`Vizatimi nuk u bë${e.status ? ` (Gemini ${e.status})` : ""}. Provoni sërish.`, 502);
    }
  });
  app.post("/api/floor/assets", {
    preValidation: session("manager"),
    bodyLimit: 900_000,
    schema: pictureBody({ name: { type: "string", minLength: 1, maxLength: 40 }, dataUrl: { type: "string", maxLength: 850_000 } }, ["kind", "name", "dataUrl"]),
  }, async (request) => {
    const { kind, name, dataUrl } = request.body;
    const { type, data } = readPhoto(dataUrl, { png: true, max: 600_000 });
    if (Number((await request.db.query("SELECT count(*) FROM bluebar.floor_assets")).rows[0].count) >= 40)
      throw new AppError("Deri në 40 vizatime. Fshini një që nuk përdoret.", 400);
    const id = randomUUID();
    await request.db.query("INSERT INTO bluebar.floor_assets(id, kind, name, type, data) VALUES($1,$2,$3,$4,$5)", [id, kind, name.trim() || "Pa emër", type, data]);
    // A new floor is laid at once; a table drawing waits to be given to a table.
    if (kind === "floor") await request.db.query("UPDATE bluebar.control SET floor_texture = $1 WHERE id = 1", [id]);
    await bumpRevision(request.db);
    return { id };
  });
  app.get("/api/floor-asset/:id", { preValidation: session() }, async (request, reply) => {
    const asset = (await request.db.query("SELECT type, data FROM bluebar.floor_assets WHERE id=$1", [assetId(request)])).rows[0];
    if (!asset) throw new AppError("Vizatimi nuk u gjet.", 404);
    // A drawing never changes under its id.
    reply.header("Cache-Control", "private, max-age=31536000, immutable").type(asset.type);
    return Buffer.from(asset.data);
  });
  app.delete("/api/floor/assets/:id", { preValidation: session("manager") }, async (request) => {
    // Tables wearing it and the floor go back to the standard look (ON DELETE SET NULL).
    await request.db.query("DELETE FROM bluebar.floor_assets WHERE id=$1", [assetId(request)]);
    await bumpRevision(request.db);
    return { ok: true };
  });
  const assetChoice = { body: { type: "object", additionalProperties: false, required: ["assetId"], properties: { assetId: { type: ["string", "null"], maxLength: 36 } } } };
  const chosenAsset = async (request, kind) => {
    if (request.body.assetId === null) return null;
    const id = assetId({ body: request.body });
    if (!(await request.db.query("SELECT 1 FROM bluebar.floor_assets WHERE id=$1 AND kind=$2", [id, kind])).rows.length) throw new AppError("Vizatimi nuk u gjet.", 404);
    return id;
  };
  app.put("/api/floor/tables/:id/sprite", { preValidation: session("manager"), schema: assetChoice }, async (request) => {
    // "all": every table in the room wears it.
    const all = request.params.id === "all", table = Number(request.params.id);
    const done = (all || Number.isInteger(table)) &&
      (await request.db.query("UPDATE bluebar.dining_tables SET sprite=$2 WHERE $3 OR id=$1 RETURNING id", [all ? 0 : table, await chosenAsset(request, "table"), all])).rows.length;
    if (!done) throw new AppError("Tavolina nuk ekziston.", 404);
    await bumpRevision(request.db);
    return { ok: true };
  });
  app.put("/api/floor/texture", { preValidation: session("manager"), schema: assetChoice }, async (request) => {
    await request.db.query("UPDATE bluebar.control SET floor_texture=$1 WHERE id=1", [await chosenAsset(request, "floor")]);
    await bumpRevision(request.db);
    return { ok: true };
  });
  // Inventari and Shpenzimet → "Importo me AI": a photo or pasted text read by Gemini into rows
  // the manager checks before anything is saved. One budget for both, per venue.
  const documentBudget = throttle(30, 10 * 60_000);
  const documentBody = { body: { type: "object", additionalProperties: false, properties: {
    image: { type: "string", maxLength: 1_900_000, pattern: "^data:image/(jpeg|png|webp);base64," },
    text: { type: "string", minLength: 1, maxLength: 20000 },
    note: { type: "string", maxLength: 300 },
  }, oneOf: [{ required: ["image"] }, { required: ["text"] }] } };
  // Google's AI stayed overloaded or slow through every retry: say so plainly, it's not the photo.
  const BUSY = "AI i Google është i zënë tani. Provoni sërish pas 1–2 minutash.";
  const readDocument = async (request, reader, extra = {}) => {
    if (!reader) throw new AppError("Leximi me AI nuk është konfiguruar në server (GEMINI_API_KEY).", 503);
    if (!documentBudget(request.venue.slug)) throw new AppError("Shumë dokumente për pak kohë. Prisni disa minuta.", 429);
    const { image: dataUrl, text, note } = request.body;
    const [head, image] = dataUrl ? dataUrl.split(",") : [];
    try {
      return await reader({ ...(image ? { image, mime: head.slice(5, head.indexOf(";")) } : { text }), note: note?.trim(), ...extra });
    } catch (e) {
      console.error("ai document:", e.message);
      if (e.name === "TimeoutError" || e.name === "AbortError")
        throw new AppError("AI nuk u përgjigj në kohë. Provoni sërish ose ngarkoni një foto vetëm të rreshtave të faturës.", 504);
      throw e.busy ? new AppError(BUSY, 503) : new AppError(`Dokumenti nuk u lexua${e.status ? ` (Gemini ${e.status})` : ""}. Provoni sërish.`, 502);
    }
  };
  const tidy = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  app.post("/api/stock/from-photo", { preValidation: session("manager"), bodyLimit: 2_000_000, schema: documentBody }, async (request) => {
    const products = (await request.db.query("SELECT id, name FROM bluebar.products WHERE track_stock ORDER BY name")).rows;
    const out = await readDocument(request, delivery, { products });
    const known = new Set(products.map((p) => p.id));
    return {
      items: (Array.isArray(out?.items) ? out.items : [])
        .map((x) => ({ id: known.has(Number(x?.id)) ? Number(x.id) : null, name: tidy(x?.name, 80), qty: Math.round(Number(x?.qty)) }))
        .filter((x) => x.name && Number.isInteger(x.qty) && x.qty > 0 && x.qty <= 100000)
        .slice(0, 200),
    };
  });
  app.post("/api/expenses/from-photo", { preValidation: session("manager"), bodyLimit: 2_000_000, schema: documentBody }, async (request) => {
    const out = await readDocument(request, expensesReader);
    return {
      expenses: (Array.isArray(out?.expenses) ? out.expenses : [])
        .map((x) => ({
          date: validDocumentDate(x?.date) ? x.date : "",
          amount: Math.round(Number(x?.amount)),
          category: tidy(x?.category, 40) || "Të tjera",
          method: x?.method === "Cash" || x?.method === "Bankë" ? x.method : "",
          note: tidy(x?.note, 200),
        }))
        .filter((x) => Number.isInteger(x.amount) && x.amount > 0 && x.amount <= 100000000)
        .slice(0, 100),
    };
  });
  // Produktet → "Importo me AI": a menu photo (or its pasted text) goes to Gemini, the rows come
  // back for the import table; nothing is saved until the manager presses "Ruaj".
  const menuPhotoBudget = throttle(30, 10 * 60_000);
  app.post("/api/products/from-photo", {
    preValidation: session("manager"),
    bodyLimit: 2_000_000,
    schema: { body: { type: "object", additionalProperties: false, properties: {
      image: { type: "string", maxLength: 1_900_000, pattern: "^data:image/(jpeg|png|webp);base64," },
      text: { type: "string", minLength: 1, maxLength: 20000 },
      note: { type: "string", maxLength: 300 },
      estimate: { type: "boolean" },
      departments: { type: "boolean" },
    }, oneOf: [{ required: ["image"] }, { required: ["text"] }] } },
  }, async (request) => {
    if (!menuPhoto) throw new AppError("Leximi i menusë nga foto nuk është konfiguruar në server (GEMINI_API_KEY).", 503);
    if (!menuPhotoBudget(request.venue.slug)) throw new AppError("Shumë foto për pak kohë. Prisni disa minuta.", 429);
    const { image: dataUrl, text, note, estimate = false } = request.body;
    // The venue's own departments, read here (not from the request): the AI picks one of them.
    const departments = request.body.departments
      ? (await request.db.query("SELECT name FROM bluebar.departments ORDER BY name")).rows.map((d) => d.name)
      : [];
    const [head, image] = dataUrl ? dataUrl.split(",") : [];
    let out;
    try {
      out = await menuPhoto(image ? { image, mime: head.slice(5, head.indexOf(";")), note: note?.trim(), estimate, departments } : { text, note: note?.trim(), estimate, departments });
    } catch (e) {
      console.error("products/from-photo:", e.message);
      throw e.busy ? new AppError(BUSY, 503) : new AppError(`Fotoja nuk u lexua${e.status ? ` (Gemini ${e.status})` : ""}. Provoni sërish.`, 502);
    }
    const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
    // What Gemini sends back is checked like any input: sizes become one "Madhësia" group
    // priced from the smallest (whose price is the product's), add-ons become extras.
    const lek = (v) => Math.round(Number(v));
    const options = (list, max) => (Array.isArray(list) ? list : [])
      .map((o) => ({ name: clean(o?.name, 40), price: lek(o?.price) }))
      .filter((o) => o.name && Number.isFinite(o.price) && o.price >= 0 && o.price <= 1000000)
      .filter((o, i, all) => all.findIndex((y) => y.name.toLocaleLowerCase() === o.name.toLocaleLowerCase()) === i)
      .slice(0, max);
    const products = (Array.isArray(out?.products) ? out.products : [])
      .map((x) => {
        const sizes = options(x?.sizes, 6).filter((o) => o.price > 0).sort((a, b) => a.price - b.price);
        const price = sizes.length > 1 ? sizes[0].price : lek(x?.price);
        const calories = lek(x?.calories);
        return {
          name: clean(x?.name, 80), price, category: clean(x?.category, 40),
          // Only a department the venue has; anything else is left for the manager.
          department: departments.find((d) => d.toLocaleLowerCase() === clean(x?.department, 40).toLocaleLowerCase()) || "",
          description: clean(x?.description, 300), portion: sizes.length > 1 ? "" : clean(x?.portion, 40),
          calories: Number.isInteger(calories) && calories > 0 && calories <= 5000 ? calories : null,
          extras: [
            ...(sizes.length > 1 ? sizes.map((o) => ({ name: o.name, price: o.price - price, group: "Madhësia" })) : []),
            ...options(x?.addOns, 12).filter((o) => o.price <= 100000 && !sizes.some((s) => s.name.toLocaleLowerCase() === o.name.toLocaleLowerCase())),
          ],
        };
      })
      .filter((x) => x.name && Number.isFinite(x.price) && x.price > 0)
      .slice(0, 200);
    return { products };
  });
  // Cilësimet → Menuja online → "Përkthe menunë": everything missing a language.
  // Everything still missing a language: what "Përkthe menunë" does, and what follows a
  // bulk import ("Shto shumë"), whose products and new categories aren't saved one by one.
  const translateMissing = async (db) => {
    const missing = `NOT (i18n ?& '{${LANGS.join(",")}}')`;
    const products = (await db.query(`SELECT id, name, description, extras FROM bluebar.products WHERE ${missing} ORDER BY id LIMIT 200`)).rows;
    const categories = (await db.query(`SELECT name FROM bluebar.categories WHERE ${missing}`)).rows;
    if (!products.length && !categories.length) return { products: 0, categories: 0 };
    const out = await translateRows([...products.map((p) => ({ name: p.name, description: p.description || "", extras: extraTexts(p.extras) })), ...categories.map((c) => ({ name: c.name }))]);
    for (const [n, p] of products.entries())
      await db.query("UPDATE bluebar.products SET i18n=$2 WHERE id=$1", [p.id, out[n]]);
    for (const [n, c] of categories.entries())
      await db.query("UPDATE bluebar.categories SET i18n=$2 WHERE name=$1", [c.name, out[products.length + n]]);
    await bumpRevision(db);
    return { products: products.length, categories: categories.length };
  };
  app.post("/api/venue/menu/translate", { preValidation: session("manager") }, async (request) => {
    if (!translate) throw new AppError("Përkthimi automatik nuk është konfiguruar (DEEPL_API_KEY).", 503);
    try {
      return await translateMissing(request.db);
    } catch {
      throw new AppError("Shërbimi i përkthimit nuk u përgjigj. Provoni pas pak.", 502);
    }
  });
  // Cilësimet → Menuja online → "Korrigjo përkthimet": every name in every language, and a
  // manager's fix for one. A fix stays through later saves while the Albanian it was made for
  // is unchanged; an empty name drops the fix and the translator writes that language again.
  app.get("/api/venue/menu/i18n", { preValidation: session("manager") }, async (request) => {
    const [products, categories] = await Promise.all([
      request.db.query("SELECT id, name, description, i18n FROM bluebar.products ORDER BY category, name"),
      request.db.query("SELECT name, i18n FROM bluebar.categories ORDER BY name"),
    ]);
    const view = (i18n) => Object.fromEntries(Object.entries(i18n || {}).map(([l, x]) => [l, { name: x.name || "", description: x.description || "", manual: Boolean(x.manual) }]));
    return {
      languages: LANGS,
      translation: Boolean(translate),
      products: products.rows.map((p) => ({ id: p.id, name: p.name, description: p.description, i18n: view(p.i18n) })),
      categories: categories.rows.map((c) => ({ name: c.name, i18n: view(c.i18n) })),
    };
  });
  app.put("/api/venue/menu/i18n", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["kind", "key", "lang", "name"], properties: {
      kind: { type: "string", enum: ["product", "category"] },
      key: { anyOf: [{ type: "string", maxLength: 40 }, { type: "integer" }] },
      lang: { type: "string", enum: LANGS },
      name: { type: "string", maxLength: 80 },
      description: { type: "string", maxLength: 300 },
    } } },
  }, async (request) => {
    const { kind, key, lang, description } = request.body;
    const name = request.body.name.trim();
    const row = kind === "product"
      ? (await request.db.query("SELECT id, name, description, i18n FROM bluebar.products WHERE id = $1", [Number(key) || 0])).rows[0]
      : (await request.db.query("SELECT name, i18n FROM bluebar.categories WHERE name = $1", [String(key)])).rows[0];
    if (!row) throw new AppError(kind === "product" ? "Produkti nuk ekziston." : "Kategoria nuk ekziston.", 404);
    const i18n = { ...(row.i18n || {}) };
    if (!name) delete i18n[lang];
    else i18n[lang] = {
      ...i18n[lang],
      name: clip(name, kind === "product" ? 80 : 40),
      ...(kind === "product" && description !== undefined && { description: clip(description.trim(), 300) }),
      manual: true,
      source: kind === "product" ? productSource(row) : row.name,
    };
    if (kind === "product") await request.db.query("UPDATE bluebar.products SET i18n=$2 WHERE id=$1", [row.id, i18n]);
    else await request.db.query("UPDATE bluebar.categories SET i18n=$2 WHERE name=$1", [row.name, i18n]);
    // Dropped fix: the translator writes that language again (best effort).
    if (!name && translate) await translateMissing(request.db).catch(() => {});
    await bumpRevision(request.db);
    return { ok: true };
  });
  // The menu's identity (Cilësimet → Menuja online): welcome line, brand colour, logo.
  const ACCENTS = ["blue", "terracotta", "olive", "plum", "teal", "amber"];
  app.get("/api/venue/menu-brand", { preValidation: session("manager") }, async (request) => {
    const b = (await request.db.query("SELECT tagline, accent, logo_type, logo, euro, euro_rate FROM bluebar.menu_branding WHERE id = 1")).rows[0];
    return { tagline: b.tagline, accent: b.accent, euro: b.euro, euroRate: Number(b.euro_rate),
      logo: b.logo ? `data:${b.logo_type};base64,${Buffer.from(b.logo).toString("base64")}` : null, translation: Boolean(translate) };
  });
  app.put("/api/venue/menu-brand", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["tagline", "accent"],
      properties: { tagline: { type: "string", maxLength: 90 }, accent: { type: "string", enum: ACCENTS },
        euro: { type: "boolean" }, euroRate: { type: "number", exclusiveMinimum: 0, maximum: 100000 } } } },
  }, async (request) => {
    const { tagline, accent, euro, euroRate } = request.body;
    const b = (await request.db.query(
      `UPDATE bluebar.menu_branding SET tagline=$1, accent=$2, euro=COALESCE($3, euro), euro_rate=COALESCE(round($4::numeric, 2), euro_rate)
       WHERE id = 1 RETURNING euro, euro_rate`, [tagline.trim(), accent, euro ?? null, euroRate ?? null])).rows[0];
    return { tagline: tagline.trim(), accent, euro: b.euro, euroRate: Number(b.euro_rate) };
  });
  app.put("/api/venue/menu-logo", {
    bodyLimit: 450000,
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["dataUrl"], properties: { dataUrl: { type: "string", maxLength: 410000 } } } },
  }, async (request) => {
    const { type, data } = readPhoto(request.body.dataUrl, { png: true, max: 300000 });
    await request.db.query("UPDATE bluebar.menu_branding SET logo_type=$1, logo=$2, logo_at=now() WHERE id = 1", [type, data]);
    return { ok: true };
  });
  app.delete("/api/venue/menu-logo", { preValidation: session("manager") }, async (request) => {
    await request.db.query("UPDATE bluebar.menu_branding SET logo_type=NULL, logo=NULL, logo_at=NULL WHERE id = 1");
    return { ok: true };
  });
  app.get("/api/menu/:slug/logo", async (request, reply) => {
    const { db } = await menuVenue(request);
    const b = (await db.query("SELECT logo_type, logo FROM bluebar.menu_branding WHERE id = 1 AND logo IS NOT NULL")).rows[0];
    if (!b) throw new AppError("Logo nuk u gjet.", 404);
    reply.header("Cache-Control", "public, max-age=31536000, immutable").type(b.logo_type);
    return Buffer.from(b.logo);
  });
  app.delete("/api/products/:id/photo", { preValidation: session("manager") }, async (request) => {
    const id = productId(request);
    await request.db.query("DELETE FROM bluebar.product_photos WHERE product_id=$1", [id]);
    await photoChanged(request.db, id, "NULL");
    return { ok: true };
  });
  app.get("/api/integrations/bluebill/connection", {
    preValidation: session("manager"),
  }, async request => {
    // A BlueBill token is scoped to one business. Never probe it from another tenant.
    const token = await blueBillToken(request);
    if (!token) return { configured: false, connected: false };
    return {
      configured: true,
      ...await checkBlueBillConnection(token, blueBill.fetchImpl),
    };
  });
  app.get("/api/integrations/bluebill", { preValidation: session("manager") }, async (request) => ({
    ...(await fiscalStatus(request)),
    canSave: Boolean(secretKey),
  }));
  app.put("/api/integrations/bluebill", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["token"],
      properties: { token: { type: "string", pattern: "^bb_[a-z]+_[A-Za-z0-9_-]{16,200}$" } } } },
  }, async (request) => {
    if (!secretKey)
      throw new AppError("Serveri nuk ka çelësin e enkriptimit (BLUEBAR_SECRET_KEY). Kontaktoni administratorin.", 503);
    const { token } = request.body;
    // Only a token BlueBill itself accepts gets saved — a typo shows up now, not at the first sale.
    const check = await checkBlueBillConnection(token, blueBill.fetchImpl);
    if (!check.connected)
      throw check.providerStatus == null
        ? new AppError("BlueBill nuk u arrit. Kontrolloni internetin dhe provoni përsëri.", 502)
        : new AppError("BlueBill nuk e pranoi këtë token. Kopjojeni të plotë nga BlueBill dhe provoni përsëri.", 400);
    await request.db.query(
      `INSERT INTO bluebar.bluebill_connection (id, token_cipher, token_hint, mode, connected_by, connected_at)
       VALUES (true, $1, $2, $3, $4, now())
       ON CONFLICT (id) DO UPDATE SET token_cipher = $1, token_hint = $2, mode = $3, connected_by = $4, connected_at = now()`,
      [seal(secretKey, token, request.venue.schema_name), tokenHint(token), tokenMode(token), request.user.name],
    );
    await bumpRevision(request.db);
    return { ...(await fiscalStatus(request)), canSave: true };
  });
  app.delete("/api/integrations/bluebill", { preValidation: session("manager") }, async (request) => {
    await request.db.query("DELETE FROM bluebar.bluebill_connection");
    await bumpRevision(request.db);
    return { ...(await fiscalStatus(request)), canSave: Boolean(secretKey) };
  });
  app.get("/api/venue/network", { preValidation: session("manager") }, async request => ({
    allowedIps: request.venue.use_legacy_network ? allowedIps : request.venue.allowed_ips,
    currentIp: request.ip.replace(/^::ffff:/i, ""),
  }));
  app.put("/api/venue/network", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["allowedIps"],
      properties: { allowedIps: { type: "array", maxItems: 20, items: { type: "string", maxLength: 60 } } } } },
  }, async request => {
    const ips = validateNetworks(request.body.allowedIps);
    await pool.query("UPDATE bluebar_catalog.venues SET allowed_ips=$1, use_legacy_network=false WHERE slug=$2", [ips, request.venue.slug]);
    return { allowedIps: ips, currentIp: request.ip.replace(/^::ffff:/i, "") };
  });
  // --- Network printing: the in-venue agent (public/bluebar-print.mjs) pulls jobs here.
  const printAgent = async (request) => {
    requireDb();
    const key = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!(await agentKeyValid(request.db, key)))
      throw new AppError("Çelësi i agjentit të printimit është i pavlefshëm.", 401);
  };
  app.get("/api/print/jobs", { preValidation: printAgent }, async (request, reply) => {
    // What the print computer found, offered in the form: "x-bluebar-usb: queue1,queue2"
    // (its own print queues, each URL-encoded) and "x-bluebar-found: 192.168.1.50,…"
    // (network printers answering on port 9100). null when the agent doesn't say.
    const list = (name, valid) => {
      const value = request.headers[name];
      if (typeof value !== "string") return null;
      const items = value.split(",").map((q) => {
        try { return decodeURIComponent(q).trim(); } catch { return ""; }
      });
      return [...new Set(items.filter(valid))].slice(0, 20);
    };
    const usbPrinters = list("x-bluebar-usb", (q) => USB_QUEUE.test(`usb:${q}`));
    const networkPrinters = list("x-bluebar-found", lanIp);
    const jobs = await pendingJobs(request.db, request.venue.name, usbPrinters, networkPrinters);
    if (request.query.format !== "lines") return { jobs };
    // For the script agents (bash/PowerShell): "id host port base64(ESC/POS)" per line. A
    // Windows queue name can hold spaces: it travels URL-encoded ("usb:EPSON%20TM-T20").
    const field = (host) => (host.startsWith("usb:") ? `usb:${encodeURIComponent(host.slice(4))}` : host);
    reply.type("text/plain; charset=utf-8");
    return jobs
      .map((j) => `${j.id} ${field(j.printer.host)} ${j.printer.port} ${encode(j.document, j.printer.width, { ascii: j.printer.ascii, cut: j.printer.cutter }).toString("base64")}`)
      .join("\n");
  });
  // Pairing a venue computer: the manager gets a one-time code; the installer that
  // carries it trades it for the agent key. A new pairing disconnects the old computer.
  app.post("/api/print/pairing", { preValidation: session("manager") }, async (request) =>
    createPairing(pool, request.venue.slug));
  app.get("/api/print/install/:file", async (request, reply) => {
    const [, code, kind] = /^([A-Za-z0-9_-]{32})\.(sh|ps1|cmd)$/.exec(request.params.file) || [];
    if (!code) throw new AppError("Nuk u gjet.", 404);
    const host = request.headers.host;
    const url = `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https"}://${host}`;
    if (kind === "cmd")
      reply.type("application/octet-stream").header("Content-Disposition", 'attachment; filename="BlueBar Print.cmd"');
    else reply.type("text/plain; charset=utf-8");
    return installer(kind, url, code);
  });
  app.post("/api/print/pair", {
    schema: { body: { type: "object", additionalProperties: false, required: ["code"],
      properties: { code: { type: "string", pattern: "^[A-Za-z0-9_-]{32}$" } } } },
  }, async (request, reply) => {
    requireDb();
    if ((await spendBudget(pool, `pair:${request.ip}`)) > 20)
      throw new AppError("Shumë përpjekje. Provoni pas një ore.", 429);
    const slug = await redeemPairing(pool, request.body.code);
    if (!slug) throw new AppError("Kodi nuk vlen më. Krijoni një të ri te Cilësimet → Printerët.", 400);
    const venue = await resolveVenue(pool, slug);
    const key = await createAgentKey(tenantPool(pool, venue.schema_name));
    if (request.query.format !== "lines") return { venue: venue.slug, name: venue.name, key };
    reply.type("text/plain; charset=utf-8");
    return [venue.slug, key, venue.name.replace(/\s+/g, " ")].join("\n");
  });
  app.post("/api/print/jobs/:id", {
    preValidation: printAgent,
    schema: {
      params: { type: "object", properties: { id: { type: "string", maxLength: 64 } } },
      body: { type: "object", additionalProperties: false, required: ["ok"],
        properties: { ok: { type: "boolean" }, error: { type: "string", maxLength: 200 } } },
    },
  }, async (request) => {
    await finishJob(request.db, request.params.id, request.body.ok, request.body.error);
    return { ok: true };
  });
  app.get("/api/print/status", { preValidation: session("manager") }, async (request) => agentStatus(request.db));
  // Shown once: only its hash is stored. Creating a new key disconnects the old agent.
  app.post("/api/print/key", { preValidation: session("manager") }, async (request) => ({
    key: await createAgentKey(request.db),
  }));
  app.post("/api/print/test", {
    preValidation: session("manager"),
    // printerId: a saved printer. host: one the print computer found but nobody added yet.
    schema: { body: { type: "object", additionalProperties: false,
      properties: { printerId: { type: "integer", minimum: 1 }, host: { type: "string", maxLength: 80 } } } },
  }, async (request) => {
    const { printerId, host } = request.body;
    if (host !== undefined) {
      if (!(await enqueueProbe(request.db, host))) throw new AppError("Ky printer nuk u gjet nga kompjuteri i printimit.", 404);
    } else if (!(await enqueueTest(request.db, printerId))) throw new AppError("Printeri nuk ekziston.", 404);
    return { queued: true };
  });
  app.post("/api/print/reprint", {
    preValidation: session(),
    schema: { body: { type: "object", additionalProperties: false, required: ["kind", "id"],
      properties: { kind: { type: "string", enum: ["ticket", "invoice", "shift", "bill"] }, id: { type: "string", maxLength: 64 } } } },
  }, async (request) => {
    // Shift reports hold the cash count: managers only.
    if (request.body.kind === "shift" && request.user.role !== "manager")
      throw new AppError("Nuk keni leje për këtë veprim.", 403);
    return { queued: await enqueueReprint(request.db, request.body.kind, request.body.id) };
  });
  // A Repartet screen checks in for the stations it shows, so the configuration check
  // knows a station without a printer still has a working device.
  app.post("/api/stations/seen", {
    preValidation: session(),
    schema: { body: { type: "object", additionalProperties: false, required: ["stations"],
      properties: { stations: { type: "array", maxItems: 50, items: { type: "integer", minimum: 1 } } } } },
  }, async (request) => {
    await request.db.query("UPDATE bluebar.stations SET device_seen_at = now() WHERE id = ANY($1)", [request.body.stations]);
    return { ok: true };
  });
  // An order's change history: its table's events since the order before it closed
  // (paid or cancelled). For an invoice, the order that ended in its payment.
  const HISTORY = `SELECT e.kind, e.detail, e.actor, e.created_at FROM bluebar.order_events e
    WHERE e.table_id = $1 AND e.kind <> 'ready' AND e.id <= $2 AND e.id > COALESCE((
      SELECT max(x.id) FROM bluebar.order_events x
      WHERE x.table_id = $1 AND x.kind IN ('pay', 'cancel') AND x.id < $2), 0)
    ORDER BY e.id`;
  const history = async (db, tableId, untilId) =>
    (await db.query(HISTORY, [tableId, untilId])).rows.map((e) => ({
      kind: e.kind, detail: e.detail, actor: e.actor, date: e.created_at.toISOString?.() ?? e.created_at,
    }));
  app.get("/api/tables/:id/history", {
    preValidation: session(),
    schema: { params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } } },
  }, async (request) => history(request.db, request.params.id, Number.MAX_SAFE_INTEGER));
  app.get("/api/invoices/:id/history", {
    preValidation: session("manager"),
    schema: { params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } } },
  }, async (request) => {
    const pay = (
      await request.db.query("SELECT id, table_id FROM bluebar.order_events WHERE invoice_id = $1 AND kind = 'pay'", [request.params.id])
    ).rows[0];
    return pay ? history(request.db, pay.table_id, Number(pay.id)) : [];
  });
  // Financat: a period's income and spending (server/finance.js), and the expenses themselves.
  const period = { type: "object", additionalProperties: false, required: ["from", "to"], properties: {
    from: { type: "string", format: "date-time" }, to: { type: "string", format: "date-time" },
  } };
  app.get("/api/finance", { preValidation: session("manager"), schema: { querystring: period } }, async (request) =>
    finance(request.db, request.query));
  const expense = (r) => ({
    id: r.id, spentAt: new Date(r.spent_at).toISOString(), amount: r.amount, category: r.category,
    method: r.method, status: r.status, note: r.note, by: r.created_by, kind: r.kind || "shpenzim",
    file: r.file_name ? { name: r.file_name, type: r.file_type, size: r.file_size } : null,
  });
  app.get("/api/expenses", { preValidation: session("manager"), schema: { querystring: period } }, async (request) => ({
    expenses: (await request.db.query(
      `SELECT e.*, f.name AS file_name, f.type AS file_type, f.size AS file_size
       FROM bluebar.expenses e LEFT JOIN bluebar.expense_files f ON f.expense_id = e.id
       WHERE e.spent_at >= $1 AND e.spent_at < $2 ORDER BY e.spent_at DESC, e.created_at DESC LIMIT 1000`,
      [request.query.from, request.query.to],
    )).rows.map(expense),
  }));
  const expenseBody = { body: { type: "object", additionalProperties: false, required: ["spentAt", "amount", "category", "method", "status"], properties: {
    spentAt: { type: "string", format: "date-time" },
    amount: { type: "integer", minimum: 1, maximum: 100000000 },
    category: { type: "string", minLength: 1, maxLength: 40, pattern: "\\S" },
    method: { type: "string", enum: ["Cash", "Bankë"] },
    status: { type: "string", enum: ["aprovuar", "pritje"] },
    note: { type: "string", maxLength: 200 },
    kind: { type: "string", enum: ["shpenzim", "hyrje"] },
  } } };
  const expenseId = (request) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(request.params.id)) throw new AppError("Shpenzimi nuk ekziston.", 404);
    return request.params.id;
  };
  app.post("/api/expenses", { preValidation: session("manager"), schema: expenseBody }, async (request) => {
    const b = request.body;
    const row = (await request.db.query(
      `INSERT INTO bluebar.expenses(id, spent_at, amount, category, method, status, note, created_by, kind)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [randomUUID(), b.spentAt, b.amount, b.category.trim(), b.method, b.status, (b.note || "").trim(), request.user.name || null, b.kind || "shpenzim"],
    )).rows[0];
    return { expense: expense(row) };
  });
  app.put("/api/expenses/:id", { preValidation: session("manager"), schema: expenseBody }, async (request) => {
    const b = request.body;
    const row = (await request.db.query(
      `UPDATE bluebar.expenses SET spent_at=$2, amount=$3, category=$4, method=$5, status=$6, note=$7, kind=$8 WHERE id=$1 RETURNING *`,
      [expenseId(request), b.spentAt, b.amount, b.category.trim(), b.method, b.status, (b.note || "").trim(), b.kind || "shpenzim"],
    )).rows[0];
    if (!row) throw new AppError("Shpenzimi nuk ekziston.", 404);
    return { expense: expense(row) };
  });
  // Cilësimet → Transaksione shows how much each category is used: count and total, all time.
  app.get("/api/transaction-categories/usage", { preValidation: session("manager") }, async (request) => ({
    usage: (await request.db.query(
      "SELECT kind, category, count(*)::int AS count, sum(amount)::bigint AS total FROM bluebar.expenses GROUP BY kind, category",
    )).rows.map((r) => ({ kind: r.kind, category: r.category, count: r.count, total: Number(r.total) })),
  }));
  // Shared settings update both lists together. Older clients can still update a single kind.
  app.put("/api/transaction-categories", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["kind", "categories"], properties: {
      kind: { type: "string", enum: ["shpenzim", "hyrje", "all"] },
      categories: { type: "array", maxItems: 120, items: { type: "string", minLength: 1, maxLength: 40, pattern: "\\S" } },
      // Each category's icon, by name (a key of the app's icon set).
      icons: { type: "object", maxProperties: 120, additionalProperties: { type: "string", pattern: "^[a-z]{2,20}$" } },
      rename: { type: "object", additionalProperties: false, required: ["from", "to"], properties: {
        from: { type: "string", minLength: 1, maxLength: 40 }, to: { type: "string", minLength: 1, maxLength: 40, pattern: "\\S" } } },
    } } },
  }, async (request) => {
    const { kind, rename, icons } = request.body;
    const categories = request.body.categories.map((c) => c.trim());
    const seen = new Set();
    for (const c of categories) {
      const key = c.toLocaleLowerCase("sq");
      if (seen.has(key)) throw new AppError(`Kategoria "${c}" është dy herë.`);
      seen.add(key);
    }
    const client = await request.db.connect();
    try {
      await client.query("BEGIN");
      const current = (await client.query("SELECT transaction_categories AS c FROM bluebar.control WHERE id = 1 FOR UPDATE")).rows[0]?.c || {};
      const kinds = kind === "all" ? ["shpenzim", "hyrje"] : [kind];
      const next = { ...current };
      for (const key of kinds) {
        next[key] = categories;
        if (icons) next.icons = { ...next.icons, [key]: Object.fromEntries(Object.entries(icons).filter(([name]) => categories.includes(name))) };
      }
      await client.query("UPDATE bluebar.control SET transaction_categories = $1, version = version + 1 WHERE id = 1", [JSON.stringify(next)]);
      if (rename && rename.from !== rename.to.trim()) {
        if (kind === "all") {
          await client.query("UPDATE bluebar.expenses SET category = $2 WHERE lower(category) = lower($1)", [rename.from, rename.to.trim()]);
        } else {
          await client.query("UPDATE bluebar.expenses SET category = $3 WHERE kind = $1 AND category = $2", [kind, rename.from, rename.to.trim()]);
        }
      }
      await client.query("COMMIT");
      return { transactionCategories: next };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });
  app.delete("/api/expenses/:id", { preValidation: session("manager") }, async (request) => {
    const gone = (await request.db.query("DELETE FROM bluebar.expenses WHERE id=$1 RETURNING id", [expenseId(request)])).rows.length;
    if (!gone) throw new AppError("Shpenzimi nuk ekziston.", 404);
    return { ok: true };
  });
  // An expense's attachment: a photo of the receipt or a PDF, checked by its first bytes (not by
  // what the browser claims), up to 2.5 MB; one per expense, replaced on upload.
  const FILE_KINDS = {
    "image/jpeg": (d) => d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff,
    "image/png": (d) => d.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    "image/webp": (d) => d.subarray(0, 4).toString("latin1") === "RIFF" && d.subarray(8, 12).toString("latin1") === "WEBP",
    "application/pdf": (d) => d.subarray(0, 5).toString("latin1") === "%PDF-",
  };
  const MAX_FILE = 2_621_440;
  const readFile = (dataUrl) => {
    const m = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/]+=*)$/.exec(dataUrl);
    const data = m && Buffer.from(m[2], "base64");
    if (!data?.length || !FILE_KINDS[m[1]](data)) throw new AppError("Bashkëngjitni një foto (JPEG, PNG, WebP) ose një PDF.", 400);
    if (data.length > MAX_FILE) throw new AppError("Skedari është më i madh se 2.5 MB.", 413);
    return { type: m[1], data };
  };
  const ownExpense = async (request) => {
    const id = expenseId(request);
    if (!(await request.db.query("SELECT 1 FROM bluebar.expenses WHERE id=$1", [id])).rows.length) throw new AppError("Shpenzimi nuk ekziston.", 404);
    return id;
  };
  app.put("/api/expenses/:id/file", {
    preValidation: session("manager"),
    bodyLimit: 3_600_000,
    schema: { body: { type: "object", additionalProperties: false, required: ["name", "dataUrl"], properties: {
      name: { type: "string", minLength: 1, maxLength: 120 }, dataUrl: { type: "string", maxLength: 3_500_000 },
    } } },
  }, async (request) => {
    const id = await ownExpense(request);
    const { type, data } = readFile(request.body.dataUrl);
    const name = request.body.name.replace(/[\u0000-\u001f/\\]/g, "").trim().slice(0, 120) || "dokument";
    await request.db.query(
      `INSERT INTO bluebar.expense_files(expense_id, name, type, data, size) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT (expense_id) DO UPDATE SET name=$2, type=$3, data=$4, size=$5, created_at=now()`,
      [id, name, type, data, data.length],
    );
    return { file: { name, type, size: data.length } };
  });
  app.get("/api/expenses/:id/file", { preValidation: session("manager") }, async (request, reply) => {
    const row = (await request.db.query("SELECT name, type, data FROM bluebar.expense_files WHERE expense_id=$1", [expenseId(request)])).rows[0];
    if (!row) throw new AppError("Ky shpenzim nuk ka dokument.", 404);
    // Shown in the browser, never run: a fixed type from our own list, and no sniffing.
    reply.header("Content-Type", row.type);
    reply.header("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "private, no-store");
    return reply.send(row.data);
  });
  app.delete("/api/expenses/:id/file", { preValidation: session("manager") }, async (request) => {
    await request.db.query("DELETE FROM bluebar.expense_files WHERE expense_id=$1", [await ownExpense(request)]);
    return { ok: true };
  });
  // Llogaritë financiare: the accounts, their balances, and money moved by hand.
  app.get("/api/accounts", { preValidation: session("manager") }, async (request) => ({ accounts: await accounts(request.db) }));
  const accountBody = { body: { type: "object", additionalProperties: false, required: ["name", "group", "kind"], properties: {
    name: { type: "string", minLength: 1, maxLength: 40, pattern: "\\S" },
    group: { type: "string", enum: ["own", "partner"] },
    kind: { type: "string", enum: ["cash", "bank", "card", "other"] },
    opening: { type: "integer", minimum: -100000000, maximum: 100000000 },
    receives: { type: ["string", "null"], enum: ["Cash", "Bankë", null] },
  } } };
  // One account per payment method: giving it to this one takes it from any other.
  const saveAccount = async (db, id, b) => {
    if (b.receives) await db.query("UPDATE bluebar.money_accounts SET receives = NULL WHERE receives = $1 AND id IS DISTINCT FROM $2", [b.receives, id]);
    const values = [b.name.trim(), b.group, b.kind, b.opening ?? 0, b.receives ?? null];
    return id
      ? (await db.query("UPDATE bluebar.money_accounts SET name=$2, grp=$3, kind=$4, opening=$5, receives=$6 WHERE id=$1 RETURNING id", [id, ...values])).rows[0]
      : (await db.query("INSERT INTO bluebar.money_accounts(name, grp, kind, opening, receives) VALUES($1,$2,$3,$4,$5) RETURNING id", values)).rows[0];
  };
  app.post("/api/accounts", { preValidation: session("manager"), schema: accountBody }, async (request) => saveAccount(request.db, null, request.body));
  app.put("/api/accounts/:id", { preValidation: session("manager"), schema: accountBody }, async (request) => {
    const row = await saveAccount(request.db, Number(request.params.id) || 0, request.body);
    if (!row) throw new AppError("Llogaria nuk ekziston.", 404);
    return row;
  });
  app.delete("/api/accounts/:id", { preValidation: session("manager") }, async (request) => {
    const gone = (await request.db.query("DELETE FROM bluebar.money_accounts WHERE id=$1 RETURNING id", [Number(request.params.id) || 0])).rows.length;
    if (!gone) throw new AppError("Llogaria nuk ekziston.", 404);
    return { ok: true };
  });
  app.post("/api/accounts/moves", { preValidation: session("manager"), schema: { body: { type: "object", additionalProperties: false, required: ["amount"], properties: {
    from: { type: ["integer", "null"] }, to: { type: ["integer", "null"] },
    amount: { type: "integer", minimum: 1, maximum: 100000000 },
    note: { type: "string", maxLength: 200 },
  } } } }, async (request) => {
    const { from = null, to = null, amount, note = "" } = request.body;
    if (from === null && to === null) throw new AppError("Zgjidhni një llogari.", 400);
    if (from === to) throw new AppError("Zgjidhni dy llogari të ndryshme.", 400);
    await request.db.query(
      "INSERT INTO bluebar.money_moves(id, from_account, to_account, amount, note, created_by) VALUES($1,$2,$3,$4,$5,$6)",
      [randomUUID(), from, to, amount, note.trim(), request.user.name || null],
    ).catch((e) => {
      throw e.code === "23503" ? new AppError("Llogaria nuk ekziston.", 404) : e;
    });
    return { ok: true };
  });
  app.get("/api/reports", {
    preValidation: session("manager"),
    schema: {
      querystring: {
        type: "object", additionalProperties: false, required: ["from", "to"],
        properties: {
          from: { type: "string", format: "date-time" },
          to: { type: "string", format: "date-time" },
          basis: { type: "string", enum: ["day", "shift"] },
          pos: { type: "integer", minimum: 1 },
          shift: { type: "integer", minimum: 1 },
          area: { type: "string", maxLength: 40 },
          waiter: { type: "integer", minimum: 1 },
        },
      },
    },
  }, async (request) => {
    const q = request.query;
    if (!(new Date(q.from) < new Date(q.to))) throw new AppError("Periudha është e pavlefshme.");
    if (new Date(q.to) - new Date(q.from) > 400 * 86400_000) throw new AppError("Zgjidhni një periudhë deri në një vit.");
    return report(request.db, q);
  });
  app.get("/api/shifts/:id/report", {
    preValidation: session("manager"),
    schema: { params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } } },
  }, async (request) => {
    const report = await shiftReport(request.db, request.params.id);
    if (!report) throw new AppError("Turni nuk ekziston.", 404);
    return report;
  });

  app.put("/api/venue/manager-login", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["managerLogin"],
      properties: { managerLogin: { type: "string", enum: ["pin_only", "name_pin"] } } } },
  }, async (request) => {
    await pool.query("UPDATE bluebar_catalog.venues SET manager_login=$1 WHERE slug=$2", [request.body.managerLogin, request.venue.slug]);
    return { managerLogin: request.body.managerLogin };
  });
  app.put("/api/venue/login-mode", {
    preValidation: session("manager"),
    schema: { body: { type: "object", additionalProperties: false, required: ["loginMode"],
      properties: { loginMode: { type: "string", enum: ["name_pin", "pin_only", "pattern"] } } } },
  }, async request => {
    if (request.body.loginMode === "pattern") {
      const missing = await request.db.query(
        `SELECT count(*)::integer AS count FROM bluebar.waiters w
         LEFT JOIN bluebar.accounts a ON a.waiter_id = w.id AND a.active
         WHERE w.active AND a.pattern_hash IS NULL`,
      );
      if (missing.rows[0].count)
        throw new AppError(`Vendosni pattern për ${missing.rows[0].count} kamarierë aktivë para se të ndryshoni hyrjen.`, 400);
    } else {
      const missing = await request.db.query(
        `SELECT count(*)::integer AS count FROM bluebar.waiters w
         LEFT JOIN bluebar.accounts a ON a.waiter_id = w.id AND a.active
         WHERE w.active AND a.secret_hash IS NULL`,
      );
      if (missing.rows[0].count)
        throw new AppError(`Vendosni PIN për ${missing.rows[0].count} kamarierë aktivë para se të ndryshoni hyrjen.`, 400);
    }
    await pool.query("UPDATE bluebar_catalog.venues SET login_mode=$1 WHERE slug=$2", [request.body.loginMode, request.venue.slug]);
    return { loginMode: request.body.loginMode };
  });

  app.get("/api/health", async () => {
    requireDb();
    await pool.query("SELECT version FROM bluebar.control WHERE id=1");
    return { status: "connected" };
  });
  // Names for the waiter sign-in picker; only served to the venue network.
  app.get("/api/auth/waiters", async (request) => {
    requireDb();
    if (!waiterIpOk(request)) return { allowed: false, waiters: [] };
    const { rows } = await request.db.query(
      `SELECT w.id, w.name, a.secret_hash IS NOT NULL AS "hasPin", a.pattern_hash IS NOT NULL AS "hasPattern"
       FROM bluebar.waiters w JOIN bluebar.accounts a ON a.waiter_id = w.id
       WHERE w.active AND a.active ORDER BY w.name`,
    );
    return { allowed: true, waiters: rows };
  });
  app.post(
    "/api/auth/waiter-login",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["pin"],
          // waiterId is omitted in pin_only login mode — the PIN alone picks the account.
          properties: { waiterId: { type: "integer", minimum: 1 }, pin },
        },
      },
    },
    async (request, reply) => {
      requireDb();
      if (!waiterIpOk(request))
        throw new AppError("Kamarierët hyjnë vetëm kur janë lidhur me Wi-Fi-n e lokalit. Menaxheri e zgjedh te Cilësimet → Stafi dhe hyrja.", 403);
      await attempt(request);
      if (request.venue.login_mode === "pattern")
        throw new AppError("Përdorni pattern për të hyrë.", 403);
      const accountId = request.body.waiterId
        ? await loginWaiter(request.db, request.body)
        : await loginWaiterByPin(request.db, request.body.pin);
      return start(request, reply, accountId);
    },
  );
  app.post(
    "/api/auth/manager-login",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["pin"],
          properties: { pin, username: { type: "string", maxLength: 60 } },
        },
      },
    },
    async (request, reply) => {
      requireDb();
      await attempt(request);
      // "Emri + kodi": the name is required and must match. "Vetëm kodi": the PIN alone.
      const byName = request.venue.manager_login === "name_pin";
      const username = request.body.username?.trim();
      if (byName && !username) throw new AppError("Shkruani emrin e menaxherit.", 400);
      return start(request, reply, await loginManager(request.db, { pin: request.body.pin, username: byName ? username : undefined }));
    },
  );
  app.get("/api/auth/session", { preValidation: session() }, async (request) =>
    ({ ...publicUser(request.user), venue: publicVenue(request.venue) }),
  );
  app.post("/api/auth/logout", async (request, reply) => {
    requireDb();
    const token = readCookie(request, requestCookie(request));
    if (token) await endSession(request.db, token);
    reply.header("Set-Cookie", sessionCookie(secureCookies, "", 0, request.venue.slug));
    return { ok: true };
  });
  app.put(
    "/api/accounts/waiters/:id/pin",
    {
      preValidation: session("manager"),
      schema: {
        params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } },
        body: { type: "object", additionalProperties: false, required: ["pin"], properties: { pin } },
      },
    },
    async (request) => {
      const { id } = request.params, { pin } = request.body;
      await setWaiterPin(request.db, id, pin, secretKey ? seal(secretKey, pin, pinContext(request, id)) : null);
      return { ok: true };
    },
  );
  // The manager looks at a waiter's PIN (Kamarierët → "Shfaq"); every look goes in the log.
  app.get(
    "/api/accounts/waiters/:id/pin",
    { preValidation: session("manager"), schema: { params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } } } },
    async (request) => {
      const { id } = request.params;
      const row = (await request.db.query("SELECT pin_cipher FROM bluebar.accounts WHERE waiter_id = $1", [id])).rows[0];
      try {
        if (row?.pin_cipher && secretKey) return { pin: open(secretKey, row.pin_cipher, pinContext(request, id)) };
      } catch {}
      throw new AppError("Ky PIN është vendosur para se PIN-et të ruheshin për t'u parë. Vendosni një PIN të ri dhe do ta shihni këtu.", 404);
    },
  );
  // The signed-in manager's own name and PIN (Cilësimet → Llogaria juaj).
  app.put(
    "/api/accounts/me",
    {
      preValidation: session("manager"),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["currentPin"],
          properties: { currentPin: { type: "string", maxLength: 6 }, username: { type: "string", maxLength: 40 }, newPin: pin },
        },
      },
    },
    async (request) => {
      await attempt(request);
      const username = request.body.username?.trim().toLowerCase();
      await updateManagerAccount(request.db, request.user.id, { ...request.body, username }, request.sessionToken);
      return publicUser(await findSession(request.db, request.sessionToken));
    },
  );
  app.put(
    "/api/accounts/waiters/:id/pattern",
    {
      preValidation: session("manager"),
      schema: {
        params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } },
        body: { type: "object", additionalProperties: false, required: ["pattern"], properties: { pattern } },
      },
    },
    async (request) => {
      await setWaiterPattern(request.db, request.params.id, request.body.pattern);
      return { ok: true };
    },
  );
  app.post(
    "/api/auth/waiter-pattern",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["waiterId", "pattern"],
          properties: { waiterId: { type: "integer", minimum: 1 }, pattern },
        },
      },
    },
    async (request, reply) => {
      requireDb();
      if (!waiterIpOk(request))
        throw new AppError("Kamarierët hyjnë vetëm kur janë lidhur me Wi-Fi-n e lokalit. Menaxheri e zgjedh te Cilësimet → Stafi dhe hyrja.", 403);
      await attempt(request);
      if (request.venue.login_mode !== "pattern")
        throw new AppError("Hyrja me pattern nuk është aktive për këtë lokal.", 403);
      return start(request, reply, await loginWaiterPattern(request.db, request.body));
    },
  );
  app.get("/api/state", {
    preValidation: session(),
    schema: { querystring: { type: "object", properties: { since: { type: "integer", minimum: 0 } } } },
  }, async (request) => {
    const since = request.query.since;
    if (since !== undefined && (await readRevision(request.db)) === since) return { unchanged: true, revision: since };
    return present(await readSnapshot(request.db), request);
  });
  app.post(
    "/api/invoices/:id/fiscalize",
    {
      // Any authenticated session, matching order.pay: a waiter fiscalizes the sale
      // they just closed, a manager retries one later from Faturat.
      preValidation: session(),
      schema: {
        params: { type: "object", properties: { id: { type: "integer", minimum: 1 } } },
        // type includes "null" because a plain POST with no body (the common case —
        // no method override) arrives as an unparsed, bodyless request, not "{}".
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { method: { type: "string", enum: ["Cash", "Kartë"] } },
        },
      },
    },
    async (request) => {
      if (!(await blueBillToken(request))) throw new AppError("BlueBill nuk është konfiguruar për këtë biznes.", 503);
      const snapshot = await readSnapshot(request.db);
      if (!snapshot.state.invoices.some((i) => i.id === request.params.id))
        throw new AppError("Fatura nuk ekziston.", 404);
      const result = await fiscalizeInvoiceInState(request, request.params.id, snapshot, request.body?.method);
      return present(result, request);
    },
  );
  app.post(
    "/api/commands",
    {
      preValidation: session(),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["id", "version", "type", "payload"],
          properties: {
            id: { type: "string", format: "uuid" },
            version: { type: "integer", minimum: 0 },
            type: {
              type: "string",
              enum: [
                "order.add",
                "order.remove",
                "order.assign",
                "order.send",
                "order.pay",
                "order.cancel",
                "order.handover",
                "order.move",
                "order.edit",
                "order.note",
                "order.fire",
                "order.remake",
                "invoice.refund",
                "invoice.edit",
                "ticket.done",
                "ticket.transfer",
                "ticket.accept",
                "printer.save",
                "printer.delete",
                "table.save",
                "tables.save",
                "table.toggle",
                "table.delete",
                "table.layout",
                "product.save",
                "products.import",
                "stock.receiveMany",
                "category.create",
                "guest.accept",
                "guest.reject",
                "guest.seen",
                "department.create",
                "department.rename",
                "department.delete",
                "category.rename",
                "category.delete",
                "stock.receive",
                "stock.adjust",
                "product.stockRules",
                "waiter.create",
                "waiter.toggle",
                "waiter.area",
                "waiter.delete",
                "pos.save",
                "pos.delete",
                "shift.open",
                "shift.close",
                "shift.cash",
                "waiter.handover",
                "reservation.save",
                "reservation.delete",
                "reservation.slots",
                "floor.style",
                "floor.rooms",
                "menu.photos",
                "floor.objects",
                "room.save",
                "floor.material",
                "floor.color",
              ],
            },
            payload: { type: "object" },
          },
        },
      },
    },
    async (request) => {
      const { user, body } = request;
      if (user.role === "waiter") {
        const own = ["order.add", "order.assign"].includes(body.type)
          ? body.payload.waiterId === user.waiterId
          : true;
        if (!WAITER_COMMANDS.has(body.type) || !own)
          throw new AppError("Nuk keni leje për këtë veprim.", 403);
      }
      // Fiscalization is a separate request the client fires right after a successful
      // payment (see /api/invoices/:id/fiscalize below) — not chained into order.pay
      // itself. BlueBill's fiscalize call can take several seconds for a real tax-
      // authority round trip; a slow BlueBill must never make a completed payment look
      // like it failed, or race the server's own request timeout.
      const result = ["order.add", "order.remove"].includes(body.type)
        ? await executeOrderPatch(request.db, body, user)
        : await execute(request.db, body, user);
      if (["product.save", "category.create", "category.rename"].includes(body.type)) await translateSaved(request.db, body.type, body.payload, result.state);
      // Best effort, like a single save: the menu keeps the Albanian until the next try.
      if (body.type === "products.import" && translate) await translateMissing(request.db).catch(() => {});
      return present(result, request);
    },
  );
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError)
      return reply.code(error.statusCode).send({ error: error.message });
    if (error.validation)
      return reply
        .code(400)
        .send({ error: "Formati i kërkesës është i pavlefshëm." });
    if (error.code === "23505")
      return reply
        .code(409)
        .send({
          error: "Ky regjistrim ekziston. Rifreskoni dhe provoni sërish.",
        });
    if (error.code === "42P01")
      return reply
        .code(503)
        .send({ error: "Skema mungon. Ekzekutoni npm run db:migrate." });
    if (error.statusCode === 413)
      return reply.code(413).send({ error: "Kërkesa është shumë e madhe." });
    // Fastify's own refusals (malformed JSON, wrong content type) are the request's fault, not the database's.
    if (error.statusCode >= 400 && error.statusCode < 500)
      return reply.code(error.statusCode).send({ error: "Formati i kërkesës është i pavlefshëm." });
    // Never include SQL, a DSN, credentials, parameters or provider messages in responses/logs.
    // The log gets only what kind of failure it was: the route, the error's code and type, and the
    // message itself only for a known connection problem (it carries none of those).
    const connection = /terminated|timeout|ECONN|closed|connect|socket/i.test(String(error.message || ""));
    console.error(`request failed: ${request.method} ${request.routeOptions?.url || "?"} code=${error.code || "-"} ${error.name || "Error"}${connection ? `: ${String(error.message).slice(0, 120)}` : ""}`);
    return reply
      .code(503)
      .send({
        error:
          "Lidhja me databazën dështoi. Kontrolloni konfigurimin dhe provoni sërish.",
      });
  });
  return app;
}
