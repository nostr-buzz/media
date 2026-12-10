import { type AdminContext, adminSecurityHeaders, browserAdminAuth, browserSessionRoutes, buildTokenRoutes } from "./credentials.ts";
import { Hono } from "@hono/hono";
import { HTTPException } from "@hono/hono/http-exception";
import type { AdminCredentials } from "../../db/admin-credentials.ts";
import type { AdminMembers } from "../../db/admin-members.ts";
import type { Client } from "@libsql/client";
import { buildMemberApi } from "./routes/members.ts";
import { buildInvitationApi } from "./routes/apply.ts";
import type { Config } from "../../config/schema.ts";
import type { ManagementServices } from "../services/index.ts";
import { adminAuth, adminMutationGuard } from "./middleware/auth.ts";
import { buildAdminApi } from "./routes/api.ts";
import { isAdminPage } from "../contracts/pages.ts";

const SHELL_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>nostr.buzz Media · Management console</title><link rel="icon" href="/buzz/icon.png" type="image/png">
<link rel="stylesheet" href="/admin/assets/styles.css"><link rel="stylesheet" href="/buzz/brand.css"></head>
<body><div id="admin-root"><p>Loading management console…</p></div><noscript>This console requires JavaScript.</noscript>
<script type="module" src="/admin/assets/client.js"></script></body></html>`;

export interface AdminDependencies {
  config: Config;
  services: ManagementServices;
  db: Client;
  credentials?: AdminCredentials;
  members?: AdminMembers;
}

export function buildAdminApp({ config, services, db, credentials, members }: AdminDependencies): Hono<AdminContext> {
  const app = new Hono<AdminContext>();
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error("[admin] Request failed:", err);
    return c.json({ error: "Internal server error" }, 500);
  });
  app.use("*", adminSecurityHeaders);
  if (credentials) {
    browserSessionRoutes(app, credentials, config);
    app.use("*", browserAdminAuth(credentials, config), async (c, next) => {
      await next();
      if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
        const resource = c.req.path.split("/")[3] ?? "console";
        await credentials.audit(c.get("adminPrincipal").id, c.get("adminRequestId"), c.req.method, resource, c.res.status);
      }
    });
    app.route("/api", buildTokenRoutes(credentials));
    app.get("/api/openapi.json", async (c) => c.json(JSON.parse(await Deno.readTextFile(new URL("./openapi.json", import.meta.url)))));
    app.get("/docs", async (c) => {
      c.header(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      return c.html(await Deno.readTextFile(new URL("./swagger.html", import.meta.url)));
    });
    app.get(
      "/docs.js",
      (c) =>
        c.body("SwaggerUIBundle({url:'/admin/api/openapi.json',dom_id:'#swagger-ui',validatorUrl:null,persistAuthorization:false});", 200, {
          "Content-Type": "text/javascript; charset=utf-8",
        }),
    );
  } else {
    app.use("*", adminAuth(config), adminMutationGuard);
  }
  if (members) {
    app.route("/api", buildMemberApi(members));
    app.route("/api", buildInvitationApi(db));
  }
  app.route("/api", buildAdminApi(services));
  app.get("/assets/:file", async (c) => {
    const file = c.req.param("file");
    if (file !== "client.js" && file !== "styles.css") return c.notFound();
    try {
      const bytes = await Deno.readFile(new URL(`../../../public/admin/${file}`, import.meta.url));
      return c.body(bytes, 200, { "Content-Type": file.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8" });
    } catch (err) {
      if (!(err instanceof Deno.errors.NotFound)) throw err;
      return c.text("Admin assets unavailable. Run deno task build:admin.", 503);
    }
  });
  app.get("/console", (c) => c.redirect("/admin", 302));
  // The React shell is served for every registered console page; the client router renders it.
  app.get("*", (c, next) => {
    const path = c.req.path.replace(/^\/admin/, "") || "/";
    if (!isAdminPage(path)) return next();
    const flags = [
      members ? '<meta name="buzz-membership" content="enabled">' : "",
      credentials ? '<meta name="buzz-sessions" content="enabled">' : "",
    ].join("");
    return c.html(SHELL_HTML.replace("</head>", flags + "</head>"));
  });
  app.all("*", (c) => c.text("Admin page not found", 404));
  return app;
}
