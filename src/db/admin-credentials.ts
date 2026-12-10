import type { Client } from "@libsql/client";
import { encodeHex } from "@std/encoding/hex";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AdminTotp } from "./admin-totp.ts";

export const scopes = ["users:read", "users:write", "content:read", "content:write", "settings:read", "settings:write", "audit:read", "tokens:manage"] as const;
export type Scope = typeof scopes[number];
export type Principal = { id: string; scopes: readonly Scope[] };
export const SESSION_TTL = 28_800;
export const TokenSchema = z.object({
  label: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(scopes)).min(1).max(scopes.length),
  ttlSeconds: z.number().int().min(60).max(31_536_000),
}).strict();
export type TokenInput = z.output<typeof TokenSchema>;

async function digest(secret: string): Promise<string> {
  return encodeHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
}

const unix = () => Math.floor(Date.now() / 1000);

export class AdminCredentials {
  constructor(private db: Client, private bootstrapHash: string, private totp?: AdminTotp) {
    if (!/^[0-9a-f]{64}$/.test(bootstrapHash)) throw new Error("Admin bootstrap file must contain a SHA-256 digest in hex");
  }

  static async load(db: Client, path?: string, totpPath?: string) {
    if (!path) {
      if (totpPath) throw new Error("dashboard.totpSecretFile requires dashboard.bootstrapHashFile");
      return undefined;
    }
    const totp = totpPath ? await AdminTotp.fromBase32(await Deno.readTextFile(totpPath)) : undefined;
    return new AdminCredentials(db, (await Deno.readTextFile(path)).trim(), totp);
  }

  get requiresTotp() {
    return this.totp !== undefined;
  }

  async bootstrap(secret: string, code?: unknown): Promise<Principal | null> {
    if (!/^[0-9a-f]{64}$/.test(secret)) return null;
    const encode = new TextEncoder();
    if (!timingSafeEqual(encode.encode(await digest(secret)), encode.encode(this.bootstrapHash))) return null;
    if (this.totp && !await this.totp.confirm(this.db, code, unix())) return null;
    return { id: "bootstrap", scopes };
  }

  async find(secret: string, browser: boolean): Promise<Principal | null> {
    if (!/^[0-9a-f]{64}$/.test(secret)) return null;
    const { rows } = await this.db.execute({
      sql: "SELECT id,scopes FROM admin_credentials WHERE digest=? AND browser=? AND revoked_at IS NULL AND expires_at>?",
      args: [await digest(secret), browser, unix()],
    });
    return rows[0] ? { id: String(rows[0].id), scopes: JSON.parse(String(rows[0].scopes)) } : null;
  }

  private async newToken(input: TokenInput, browser: boolean) {
    const token = encodeHex(crypto.getRandomValues(new Uint8Array(32)));
    const id = crypto.randomUUID();
    const issued = unix();
    return {
      token,
      id,
      args: [id, await digest(token), input.label, JSON.stringify([...new Set(input.scopes)]), browser, issued, issued + input.ttlSeconds],
    };
  }

  async issue(input: TokenInput, browser = false) {
    const { args, token, id } = await this.newToken(input, browser);
    await this.db.batch([
      { sql: "DELETE FROM admin_credentials WHERE browser=1 AND expires_at<=?", args: [unix()] },
      { sql: "INSERT INTO admin_credentials (id,digest,label,scopes,browser,issued_at,expires_at) VALUES (?,?,?,?,?,?,?)", args },
    ], "write");
    return { id, token };
  }

  async list(limit: number, offset: number) {
    const { rows } = await this.db.execute({
      sql: "SELECT id,label,scopes,issued_at,expires_at,revoked_at FROM admin_credentials WHERE browser=0 ORDER BY issued_at DESC,id LIMIT ? OFFSET ?",
      args: [limit, offset],
    });
    return { items: rows.map((row) => ({ ...row, scopes: JSON.parse(String(row.scopes)) })), limit, offset };
  }

  async change(id: string, actor: Principal, rotate: boolean) {
    const { rows } = await this.db.execute({
      sql: "SELECT label,scopes,expires_at FROM admin_credentials WHERE id=? AND browser=0 AND revoked_at IS NULL AND expires_at>?",
      args: [id, unix()],
    });
    const current = rows[0];
    if (!current) return null;
    const held: Scope[] = JSON.parse(String(current.scopes));
    if (!held.every((scope) => actor.scopes.includes(scope))) return null;
    if (!rotate) {
      await this.db.execute({ sql: "UPDATE admin_credentials SET revoked_at=? WHERE id=? AND revoked_at IS NULL", args: [unix(), id] });
      return { id };
    }
    const replacement = await this.newToken({ label: String(current.label), scopes: held, ttlSeconds: Number(current.expires_at) - unix() }, false);
    const changes = await this.db.batch([
      {
        sql: "UPDATE admin_credentials SET revoked_at=? WHERE id=? AND revoked_at IS NULL AND expires_at>?",
        args: [unix(), id, unix()],
      },
      {
        sql: "INSERT INTO admin_credentials (id,digest,label,scopes,browser,issued_at,expires_at) SELECT ?,?,?,?,?,?,? WHERE changes()=1",
        args: replacement.args,
      },
    ], "write");
    return changes[1].rowsAffected ? { id: replacement.id, token: replacement.token } : null;
  }

  async end(secret: string) {
    await this.db.execute({
      sql: "UPDATE admin_credentials SET revoked_at=? WHERE digest=? AND browser=1 AND revoked_at IS NULL",
      args: [unix(), await digest(secret)],
    });
  }

  async audit(actor: string, requestId: string, operation: string, target: string, status: number, reason?: string) {
    await this.db.execute({
      sql: "INSERT INTO admin_access_audit (ts,actor,request_id,operation,target,status,reason) VALUES (?,?,?,?,?,?,?)",
      args: [unix(), actor, requestId, operation, target, status, reason?.replace(/Bearer [0-9a-f]{64}\b/gi, "Bearer [redacted]") ?? null],
    });
  }

  async auditRows(limit: number, offset: number) {
    const { rows } = await this.db.execute({
      sql: "SELECT id,ts,actor,request_id,operation,target,status,reason FROM admin_access_audit ORDER BY id DESC LIMIT ? OFFSET ?",
      args: [limit, offset],
    });
    return { items: rows, limit, offset };
  }

  async beginLogin() {
    const { rowsAffected } = await this.db.execute({
      sql: `INSERT INTO admin_login_limits (id,window,attempts) VALUES (1,?,1)
            ON CONFLICT(id) DO UPDATE SET window=excluded.window,
              attempts=CASE WHEN admin_login_limits.window=excluded.window THEN admin_login_limits.attempts+1 ELSE 1 END
            WHERE admin_login_limits.window<excluded.window
               OR (admin_login_limits.window=excluded.window AND admin_login_limits.attempts<15)`,
      args: [Math.floor(unix() / 60)],
    });
    return rowsAffected === 1;
  }
}
