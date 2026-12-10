import { Hono } from "@hono/hono";
import { bodyLimit } from "@hono/hono/body-limit";
import type { Client } from "@libsql/client";
import { encodeHex } from "@std/encoding/hex";
import { validateEvent, verifyEvent } from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools";
import { z } from "zod";
import type { Config } from "../../../config/schema.ts";
import { MemberKeySchema } from "../../../db/admin-members.ts";

const hash = async (value: string) => encodeHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const secret = () => encodeHex(crypto.getRandomValues(new Uint8Array(32)));
const now = () => Math.floor(Date.now() / 1000);
const kind = 27_235;
const purpose = "nostr-buzz-media-membership";
const input = z.object({
  event: z.object({
    id: z.string().length(64),
    sig: z.string().length(128),
    pubkey: z.string().length(64),
    content: z.literal(""),
    created_at: z.number().int(),
    kind: z.literal(kind),
    tags: z.array(z.array(z.string().max(512)).max(5)).max(12),
  }),
  displayName: z.string().trim().max(120).default(""),
  invite: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
}).strict();

export async function createInvitation(db: Client, pubkey: string | null, ttl: number) {
  const id = crypto.randomUUID();
  const code = secret();
  const expiresAt = now() + ttl;
  await db.execute({
    sql: "INSERT INTO admin_membership_invites (id,digest,pubkey,expires_at) VALUES (?,?,?,?)",
    args: [id, await hash(code), pubkey, expiresAt],
  });
  return { id, code, expiresAt };
}

export function buildInvitationApi(db: Client) {
  const invite = z.object({ pubkey: MemberKeySchema.nullable().optional(), ttlSeconds: z.number().int().min(60).max(2_592_000) }).strict();
  const app = new Hono();
  app.get("/invitations", async (c) => {
    const limit = z.coerce.number().int().min(1).max(250).default(50).parse(c.req.query("limit"));
    const offset = z.coerce.number().int().nonnegative().default(0).parse(c.req.query("offset"));
    const { rows } = await db.execute({
      sql: "SELECT id,pubkey,expires_at,used_at,revoked_at FROM admin_membership_invites ORDER BY rowid DESC LIMIT ? OFFSET ?",
      args: [limit, offset],
    });
    return c.json({ items: rows, limit, offset });
  });
  app.post("/invitations", bodyLimit({ maxSize: 1024 }), async (c) => {
    const parsed = invite.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid invitation" }, 400);
    return c.json(await createInvitation(db, parsed.data.pubkey ?? null, parsed.data.ttlSeconds), 201);
  });
  app.delete("/invitations/:id", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Invalid invitation ID" }, 400);
    const { rowsAffected } = await db.execute({
      sql: "UPDATE admin_membership_invites SET revoked_at=COALESCE(revoked_at,?) WHERE id=?",
      args: [now(), id.data],
    });
    return rowsAffected ? c.json({ id: id.data, revoked: true }) : c.json({ error: "Invitation not found" }, 404);
  });
  return app;
}

export function buildApplicationApi(db: Client, config: Config) {
  const app = new Hono();
  const secured: import("@hono/hono").MiddlewareHandler = async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    );
    await next();
  };
  app.use("/membership", secured);
  app.use("/membership/*", secured);
  app.use("/api/v1/membership", secured);
  app.use("/api/v1/membership/*", secured);
  const address = (request: URL) => new URL("/api/v1/membership", config.publicDomain ? `https://${config.publicDomain}` : request.origin).href;
  app.get("/membership", (c) => {
    const code = '<input name="invite" maxlength="64" autocomplete="off" pattern="[0-9a-fA-F]{64}" dir="ltr"';
    const invitation = config.membership.publicRequests
      ? `<details class="membership-invite"><summary>I have an invitation code</summary><label>Invitation code ${code}></label></details>`
      : `<label>Invitation code ${code} required></label>`;
    return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Request nostr.buzz Media membership</title><link rel="icon" href="/buzz/icon.png" type="image/png"><link rel="stylesheet" href="/buzz/brand.css">
<link rel="stylesheet" href="/buzz/operator-login.css"><script src="/membership/form.js" type="module"></script></head>
<body class="operator-login"><main class="operator-login__card">
  <div class="operator-login__brand"><img class="operator-login__logo" src="/buzz/icon.png" alt="" width="48" height="48">
    <div><strong class="operator-login__name">nostr<span class="operator-login__buzz">.buzz</span> Media</strong><small>Apply to upload files</small></div></div>
  <div class="operator-login__form-area">
    <div><h1>Request membership</h1><p>Sign with your Nostr browser extension. An administrator will review your request before you can upload files.</p></div>
    <form method="post" class="operator-login__form">
      <label>Display name (optional) <input name="displayName" maxlength="120" autocomplete="nickname" dir="auto"></label>
      ${invitation}<button type="submit">Sign and send request</button><p class="membership-status" role="status"></p>
    </form>
    <a class="operator-login__back" href="/">Back to the media server</a>
  </div></main></body></html>`);
  });
  app.get("/membership/form.js", async (c) =>
    c.body(await Deno.readTextFile(new URL("./apply.js", import.meta.url)), 200, {
      "Content-Type": "text/javascript; charset=utf-8",
    }));
  app.post("/api/v1/membership/challenge", async (c) => {
    const challenge = secret();
    const issued = now();
    const changes = await db.batch([
      { sql: "DELETE FROM admin_membership_challenges WHERE expires_at<=?", args: [issued] },
      {
        sql: "INSERT INTO admin_membership_challenges (challenge,expires_at) SELECT ?,? WHERE (SELECT COUNT(*) FROM admin_membership_challenges)<2000",
        args: [challenge, issued + 300],
      },
    ], "write");
    if (!changes[1].rowsAffected) return c.json({ error: "Try again shortly" }, 429);
    return c.json({ challenge, kind, purpose, url: address(new URL(c.req.url)), expiresAt: issued + 300 }, 201);
  });
  app.post("/api/v1/membership", bodyLimit({ maxSize: 16384 }), async (c) => {
    const parsed = input.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid membership proof" }, 400);
    const { event, displayName, invite } = parsed.data;
    const proof = event as NostrEvent;
    const tag = (name: string) => event.tags.filter(([key]) => key === name).map((entry) => entry[1]);
    const [challenge] = tag("challenge");
    const timestamp = now();
    if (
      !challenge || tag("challenge").length !== 1 || !/^[0-9a-f]{64}$/.test(challenge) || Math.abs(event.created_at - timestamp) > 300 ||
      tag("u").join("|") !== address(new URL(c.req.url)) || tag("method").join("|") !== "POST" || tag("purpose").join("|") !== purpose ||
      !validateEvent(proof) || !verifyEvent(proof)
    ) return c.json({ error: "Invalid membership proof" }, 403);
    if (!invite && !config.membership.publicRequests) return c.json({ error: "An invitation is required" }, 403);
    const digest = invite ? await hash(invite) : null;
    const changes = await db.batch([
      {
        sql: `INSERT OR IGNORE INTO admin_members(pubkey,status,display_name,notes,permissions,created_at)
          SELECT ?1,'pending',?2,'','["upload"]',?3 WHERE EXISTS (SELECT 1 FROM admin_membership_challenges WHERE challenge=?4 AND expires_at>?3)
            AND (?5 IS NULL OR EXISTS (SELECT 1 FROM admin_membership_invites WHERE digest=?5 AND used_at IS NULL
              AND revoked_at IS NULL AND expires_at>?3 AND (pubkey IS NULL OR pubkey=?1)))`,
        args: [event.pubkey, displayName, timestamp, challenge, digest],
      },
      { sql: "UPDATE admin_membership_invites SET used_at=?1 WHERE digest=?2 AND changes()=1", args: [timestamp, digest] },
      { sql: "DELETE FROM admin_membership_challenges WHERE challenge=?", args: [challenge] },
    ], "write");
    if (!changes[0].rowsAffected) {
      const { rows: [member] } = await db.execute({
        sql: "SELECT status, expires_at FROM admin_members WHERE pubkey=?",
        args: [event.pubkey],
      });
      if (member?.status === "active") {
        if (member.expires_at !== null && Number(member.expires_at) <= timestamp) {
          return c.json({ status: "expired", error: "Your membership has expired. Ask an administrator to renew it." }, 409);
        }
        return c.json({ status: "active", error: "This Nostr account is already a member. You can upload from the homepage." }, 409);
      }
      if (member?.status === "pending") {
        return c.json({ status: "pending", error: "Your membership request is already pending administrator review." }, 409);
      }
      if (member) return c.json({ error: "This Nostr account has an existing membership. Ask an administrator to review it." }, 409);
      return c.json({
        error: invite
          ? "Could not verify this request or invitation. Sign again or ask the administrator for a fresh code."
          : "This signing request expired or was already used. Sign and send a new request.",
      }, 409);
    }
    return c.json({ status: "pending" }, 201);
  });
  return app;
}
