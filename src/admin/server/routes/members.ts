import type { AdminContext } from "../credentials.ts";
import { Hono } from "@hono/hono";
import { z } from "zod";
import {
  type AdminMembers,
  MemberError,
  MemberInputSchema,
  MemberKeySchema,
  memberPermissions,
  MemberStatusSchema,
  RoleInputSchema,
  RoleNameSchema,
} from "../../../db/admin-members.ts";

const Page = z.object({
  limit: z.coerce.number().int().min(1).max(250).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
  status: MemberStatusSchema.optional(),
});

export function buildMemberApi(members: AdminMembers) {
  const app = new Hono<AdminContext>();
  app.onError((error, c) => {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: "Invalid membership input" }, 400);
    if (error instanceof MemberError) return c.json({ error: error.message }, error.status);
    console.error("Membership operation failed", error.name);
    return c.json({ error: "Internal server error" }, 500);
  });
  app.get("/permissions", (c) => c.json({ membership: memberPermissions }));
  app.get("/roles", async (c) => {
    const { limit, offset } = Page.parse(c.req.query());
    return c.json(await members.roles(limit, offset));
  });
  app.get("/roles/:name", async (c) => {
    const role = await members.role(RoleNameSchema.parse(c.req.param("name")));
    return role ? c.json(role) : c.json({ error: "Role not found" }, 404);
  });
  app.put("/roles/:name", async (c) => {
    const role = await members.saveRole(
      RoleNameSchema.parse(c.req.param("name")),
      RoleInputSchema.parse(await c.req.json()),
      c.get("adminPrincipal")?.id ?? "legacy-admin",
      c.get("adminRequestId") ?? crypto.randomUUID(),
    );
    return c.json(role);
  });
  app.delete(
    "/roles/:name",
    async (c) => await members.removeRole(RoleNameSchema.parse(c.req.param("name"))) ? c.json({ removed: true }) : c.json({ error: "Role not found" }, 404),
  );
  app.get("/members", (c) => {
    const { limit, offset, status } = Page.parse(c.req.query());
    return members.list(limit, offset, status).then((data) => c.json(data));
  });
  app.get("/membership-requests", (c) => {
    const { limit, offset } = Page.parse(c.req.query());
    return members.list(limit, offset, "pending").then((data) => c.json(data));
  });
  app.get("/members/:pubkey", async (c) => {
    const key = MemberKeySchema.parse(c.req.param("pubkey"));
    const result = await members.get(key);
    return result ? c.json(result) : c.json({ error: "Member not found" }, 404);
  });
  app.get("/members/:pubkey/storage", async (c) => {
    const key = MemberKeySchema.parse(c.req.param("pubkey"));
    return c.json(await members.storage(key));
  });
  app.get("/members/:pubkey/quota", async (c) => {
    const key = MemberKeySchema.parse(c.req.param("pubkey"));
    const result = await members.get(key);
    return result ? c.json({ ...result.quota, defaultTotalBytes: members.defaultQuotaBytes }) : c.json({ error: "Member not found" }, 404);
  });
  app.put("/members/:pubkey", async (c) => {
    const data = MemberInputSchema.omit({ pubkey: true }).parse(await c.req.json());
    const pubkey = MemberKeySchema.parse(c.req.param("pubkey"));
    const principal = c.get("adminPrincipal");
    const requestId = c.get("adminRequestId") ?? crypto.randomUUID();
    return c.json(await members.save({ ...data, pubkey }, principal?.id ?? "legacy-admin", requestId));
  });
  app.post("/membership-requests/:pubkey/:operation", async (c) => {
    const operation = z.enum(["approve", "reject"]).parse(c.req.param("operation"));
    const key = MemberKeySchema.parse(c.req.param("pubkey"));
    const updated = await members.transition(key, operation, c.get("adminPrincipal")?.id ?? "legacy-admin", c.get("adminRequestId") ?? crypto.randomUUID());
    return updated ? c.json(updated) : c.json({ error: "Membership request not found" }, 404);
  });
  app.post("/members/:pubkey/:operation", async (c) => {
    const operation = z.enum(["activate", "suspend", "block"]).parse(c.req.param("operation"));
    const key = MemberKeySchema.parse(c.req.param("pubkey"));
    const updated = await members.transition(key, operation, c.get("adminPrincipal")?.id ?? "legacy-admin", c.get("adminRequestId") ?? crypto.randomUUID());
    return updated ? c.json(updated) : c.json({ error: "Member not found" }, 404);
  });
  app.get("/membership-audit", (c) => {
    const { limit, offset } = Page.parse(c.req.query());
    return members.audit(limit, offset).then((data) => c.json(data));
  });
  return app;
}
