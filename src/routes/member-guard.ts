import type { MiddlewareHandler } from "@hono/hono";
import type { AdminMembers, MemberPermission } from "../db/admin-members.ts";
import { type BlossomVariables, requireAuth } from "../middleware/auth.ts";
import { errorResponse } from "../middleware/errors.ts";

export function memberGuard(
  members: AdminMembers | undefined,
  permission: MemberPermission,
  uploadsEnabled = true,
): MiddlewareHandler<{ Variables: BlossomVariables }> {
  return async (ctx, next) => {
    if (members) {
      try {
        if (!uploadsEnabled) {
          await ctx.req.raw.body?.cancel();
          return errorResponse(ctx, 403, "Uploads are disabled on this server");
        }
        const auth = requireAuth(ctx, permission === "mirror" ? "upload" : permission);
        if (!(await members.allowed(auth.pubkey, permission))) {
          await ctx.req.raw.body?.cancel();
          return errorResponse(ctx, 403, "Membership does not permit this operation");
        }
      } catch (error) {
        await ctx.req.raw.body?.cancel();
        throw error;
      }
    }
    await next();
  };
}
