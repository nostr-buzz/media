import { SaveRulesBodySchema } from "../contracts/rules.ts";
import type { Client } from "@libsql/client";
import { buildInvitationApi } from "./routes/apply.ts";
import { type Context, Hono, type MiddlewareHandler } from "@hono/hono";
import { bodyLimit } from "@hono/hono/body-limit";
import { getCookie, setCookie } from "@hono/hono/cookie";
import { HTTPException } from "@hono/hono/http-exception";
import { z } from "zod";
import { type AdminCredentials, type Principal, type Scope, scopes, SESSION_TTL, TokenSchema } from "../../db/admin-credentials.ts";
import type { AdminMembers } from "../../db/admin-members.ts";
import type { Config } from "../../config/schema.ts";
import type { ManagementServices } from "../services/index.ts";
import { ContentQuerySchema } from "../contracts/content.ts";
import { buildAdminApi } from "./routes/api.ts";
import { buildMemberApi } from "./routes/members.ts";

export type AdminContext = { Variables: { adminPrincipal: Principal; adminRequestId: string } };
const COOKIE = "__Host-nostr_buzz_media_admin";
const cookieOptions = { secure: true, httpOnly: true, sameSite: "Strict" as const, path: "/" };
const Page = z.object({ limit: z.coerce.number().int().min(1).max(250).default(50), offset: z.coerce.number().int().nonnegative().default(0) });
const loginErrors = {
  origin: "Open this page from the media server and try again.",
  throttle: "Too many sign-in attempts. Try again in one minute.",
  credential: "Sign-in failed. Check the credential and authenticator code, if required.",
} as const;
const loginHtml = (totp: boolean, error?: keyof typeof loginErrors) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Sign in · nostr.buzz Media</title>
  <link rel="icon" href="/favicon.ico">
  <link rel="stylesheet" href="/buzz/brand.css">
  <link rel="stylesheet" href="/buzz/operator-login.css">
</head>
<body>
  <main class="operator-login">
    <div class="operator-login__card">
      <div class="operator-login__brand">
        <img class="operator-login__logo" src="/buzz/icon.png" alt="" width="48" height="48">
        <div><strong class="operator-login__name">nostr<span class="operator-login__buzz">.buzz</span> Media</strong><small>Manage members, uploads and storage</small></div>
      </div>
      <div class="operator-login__form-area">
        <div><h1>Sign in</h1><p>Enter the administrator credential for this media server.</p></div>
        <form class="operator-login__form" method="post" action="/admin/login">
          <label>Administrator credential<input type="password" name="secret" minlength="64" maxlength="64" autocomplete="current-password" spellcheck="false" required></label>
          ${totp ? '<label>Authenticator code<input name="totp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required></label>' : ""}
          ${error ? `<p class="operator-login__alert" role="alert">${loginErrors[error]}</p>` : ""}
          <button type="submit">Sign in</button>
        </form>
        <a class="operator-login__back" href="/">Back to the media server</a>
      </div>
    </div>
  </main>
</body>
</html>`;

const origin = (config: Config) => config.publicDomain ? `https://${config.publicDomain.toLowerCase()}` : null;
const sameOrigin = (c: Context, config: Config) => c.req.header("Origin") === (origin(config) ?? new URL(c.req.url).origin);
const secretOf = (c: Context) => /^Bearer ([0-9a-f]{64})$/i.exec(c.req.header("Authorization") ?? "")?.[1];

export const adminSecurityHeaders: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
  c.header("Content-Security-Policy", "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
  await next();
};

export function browserSessionRoutes(app: Hono<AdminContext>, credentials: AdminCredentials, config: Config) {
  app.use("/login", async (c, next) => {
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    await next();
  });
  app.get("/login", (c) => c.html(loginHtml(credentials.requiresTotp)));
  app.post("/login", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!sameOrigin(c, config)) return c.html(loginHtml(credentials.requiresTotp, "origin"), 403);
    if (!await credentials.beginLogin()) return c.html(loginHtml(credentials.requiresTotp, "throttle"), 429, { "Retry-After": "60" });
    const { secret, totp } = await c.req.parseBody();
    const identity = typeof secret === "string" ? await credentials.bootstrap(secret, totp) : null;
    const requestId = crypto.randomUUID();
    if (!identity) {
      await credentials.audit("anonymous", requestId, "login", "session", 401);
      return c.html(loginHtml(credentials.requiresTotp, "credential"), 401);
    }
    const prior = getCookie(c, COOKIE);
    if (prior) await credentials.end(prior);
    const { id, token } = await credentials.issue({ label: "Browser session", scopes: [...scopes], ttlSeconds: SESSION_TTL }, true);
    await credentials.audit(id, requestId, "login", "session", 200);
    setCookie(c, COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL });
    return c.redirect("/admin", 303);
  });
  app.post("/logout", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!sameOrigin(c, config)) return c.text("Cross-origin sign out rejected.", 403);
    const secret = getCookie(c, COOKIE);
    if (secret) await credentials.end(secret);
    setCookie(c, COOKIE, "", { ...cookieOptions, maxAge: 0 });
    return c.redirect("/admin/login", 303);
  });
}

export function browserAdminAuth(credentials: AdminCredentials, config: Config): MiddlewareHandler<AdminContext> {
  return async (c, next) => {
    const secret = getCookie(c, COOKIE);
    const actor = secret ? await credentials.find(secret, true) : null;
    if (!actor) {
      return c.req.method === "GET" && !c.req.path.startsWith("/admin/api") ? c.redirect("/admin/login", 303) : c.json({ error: "Sign in required" }, 401);
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !sameOrigin(c, config)) return c.json({ error: "Cross-origin admin mutation rejected" }, 403);
    c.set("adminPrincipal", actor);
    c.set("adminRequestId", crypto.randomUUID());
    c.header("X-Request-Id", c.get("adminRequestId"));
    await next();
  };
}

function classify(path: string): Scope | "users" | "content" | "settings" | null {
  if (["members", "membership-requests", "invitations", "roles", "permissions"].includes(path)) return "users";
  if (["membership-audit", "audit-logs"].includes(path)) return "audit:read";
  if (path === "api-tokens") return "tokens:manage";
  if (["blobs", "content", "reports", "bans", "moderation", "users"].includes(path)) return "content";
  if (["", "openapi.json", "system", "statistics", "storage", "retention", "rules", "prune", "configuration", "settings"].includes(path)) return "settings";
  return null;
}

export function buildExternalApi(credentials: AdminCredentials, services: ManagementServices, config: Config, db: Client, members?: AdminMembers) {
  const app = new Hono<AdminContext>();
  app.use("*", adminSecurityHeaders, bodyLimit({ maxSize: 1_048_576 }));
  app.notFound((c) => c.json({ error: "Resource not found", requestId: c.get("adminRequestId") }, 404));
  app.onError((error, c) => {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: "Invalid request", requestId: c.get("adminRequestId") }, 400);
    if (error instanceof HTTPException && error.status === 409) return c.json({ error: error.message, requestId: c.get("adminRequestId") }, 409);
    console.error("Administrative API failed", error.name);
    return c.json({ error: "Internal server error", requestId: c.get("adminRequestId") }, 500);
  });
  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("adminRequestId", requestId);
    c.header("X-Request-Id", requestId);
    const [, route = ""] = c.req.path.split("/api/v1/admin");
    const parts = route.split("/").filter(Boolean);
    const resource = parts[0] ?? "";
    const group = classify(resource);
    const read = c.req.method === "GET" || c.req.method === "HEAD";
    const secret = secretOf(c);
    let principal = secret ? await credentials.find(secret, false) : null;
    if (!principal && secret && resource === "api-tokens" && parts.length === 1 && c.req.method === "POST") {
      if (!await credentials.beginLogin()) return c.json({ error: "Try again in one minute", requestId }, 429, { "Retry-After": "60" });
      principal = await credentials.bootstrap(secret, c.req.header("X-Admin-TOTP"));
      await credentials.audit(principal?.id ?? "anonymous", requestId, "login", "api-tokens", principal ? 200 : 401);
    }
    if (!principal) return c.json({ error: "Valid bearer credentials required", requestId }, 401, { "WWW-Authenticate": "Bearer" });
    if (!group) return c.json({ error: "Resource not found", requestId }, 404);
    const scope: Scope = group.includes(":") ? group as Scope : `${group}:${read ? "read" : "write"}` as Scope;
    if (!principal.scopes.includes(scope)) return c.json({ error: "Permission denied", requestId }, 403);
    c.set("adminPrincipal", principal);
    await next();
    if (!read) await credentials.audit(principal.id, requestId, c.req.method, resource, c.res.status);
  });
  app.get("/", (c) => c.json({ service: "nostr.buzz Media", version: "v1", specification: "/api/v1/admin/openapi.json" }));
  app.get("/openapi.json", async (c) => c.json(JSON.parse(await Deno.readTextFile(new URL("./openapi.json", import.meta.url)))));
  app.get("/system/info", (c) => c.json({ service: "nostr.buzz Media", storageBackend: config.storage.backend, membershipEnabled: !!members }));
  app.get("/system/health", async (c) => {
    await services.content.summary();
    return c.json({ status: "ready" });
  });
  app.get("/statistics", async (c) => c.json(await services.content.summary()));
  app.get("/blobs", async (c) => c.json(await services.content.list(ContentQuerySchema.parse(c.req.query()))));
  app.get("/storage", (c) => c.json({ backend: config.storage.backend }));
  app.get("/storage/statistics", async (c) =>
    c.json({
      ...await services.content.summary(),
      byMimeType: await services.content.storageBreakdown(),
    }));
  app.get("/storage/orphans", async (c) => {
    const params = z.object({
      limit: z.coerce.number().int().min(1).max(250).default(50),
      after: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    }).parse(c.req.query());
    return c.json(await services.content.ownerless(params.limit, params.after ?? ""));
  });
  app.get("/storage/integrity", async (c) => {
    const hash = z.string().regex(/^[0-9a-f]{64}$/).parse(c.req.query("sha256"));
    const verification = await services.content.integrity(hash);
    return verification ? c.json(verification) : c.notFound();
  });
  app.get("/storage/policies", async (c) => c.json(await services.rules.view()));
  app.put("/storage/policies", async (c) => {
    const body = SaveRulesBodySchema.parse(await c.req.json());
    return c.json(await services.rules.save(body.rules, body.hash));
  });
  app.get("/retention", async (c) => c.json(await services.rules.view()));
  app.post("/blobs/bulk-delete", async (c) => {
    const request = z.object({
      hashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(100),
      reason: z.string().trim().min(1).max(500),
    }).strict().parse(await c.req.json());
    const removed: string[] = [];
    const actor = c.get("adminPrincipal").id;
    const id = c.get("adminRequestId");
    for (const hash of new Set(request.hashes)) {
      await credentials.audit(actor, id, "request-blob-removal", hash, 202, request.reason);
      try {
        await services.content.forceDelete(hash);
        removed.push(hash);
      } catch (error) {
        await credentials.audit(actor, id, "blob-removal-failed", hash, 500);
        throw error;
      }
      await credentials.audit(actor, id, "blob-removed", hash, 200);
    }
    return c.json({ removed });
  });
  app.get("/settings", async (c) => c.json(await services.configuration.summary()));
  app.get("/audit-logs", (c) => {
    const { limit, offset } = Page.parse(c.req.query());
    return credentials.auditRows(limit, offset).then((data) => c.json(data));
  });
  app.route("/", buildTokenRoutes(credentials));
  if (members) {
    app.route("/", buildMemberApi(members));
    app.route("/", buildInvitationApi(db));
  }
  app.route("/", buildAdminApi(services));
  return app;
}

export function buildTokenRoutes(credentials: AdminCredentials) {
  const app = new Hono<AdminContext>();
  app.get("/api-tokens", (c) => {
    const { limit, offset } = Page.parse(c.req.query());
    return credentials.list(limit, offset).then((data) => c.json(data));
  });
  app.post("/api-tokens", async (c) => {
    const input = TokenSchema.parse(await c.req.json());
    if (!input.scopes.every((scope) => c.get("adminPrincipal").scopes.includes(scope))) return c.json({ error: "Permission denied" }, 403);
    return c.json(await credentials.issue(input), 201);
  });
  app.post("/api-tokens/:id/:action", async (c) => {
    const action = c.req.param("action");
    if (action !== "rotate" && action !== "revoke") return c.notFound();
    const changed = await credentials.change(z.uuid().parse(c.req.param("id")), c.get("adminPrincipal"), action === "rotate");
    return changed ? c.json(changed) : c.notFound();
  });
  return app;
}
