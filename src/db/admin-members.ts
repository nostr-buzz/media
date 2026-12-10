import type { Client, InStatement, Row } from "@libsql/client";
import { z } from "zod";
import { nip19 } from "nostr-tools";
import { validateEvent } from "nostr-tools/pure";
import { normalizePubkey } from "../policy/moderation-schema.ts";
import { type BlobRecord, insertBlob, ownershipStatements } from "./blobs.ts";

export const memberPermissions = ["upload", "mirror", "media", "list", "delete"] as const;
export type MemberPermission = typeof memberPermissions[number];
const quotas = z.object({
  totalBytes: z.number().int().nonnegative().nullable().optional(),
  fileBytes: z.number().int().nonnegative().nullable().optional(),
  dailyBytes: z.number().int().nonnegative().nullable().optional(),
  monthlyBytes: z.number().int().nonnegative().nullable().optional(),
  fileCount: z.number().int().nonnegative().nullable().optional(),
  concurrentWrites: z.number().int().min(1).max(100).nullable().optional(),
  uploadBytesPerMinute: z.number().int().nonnegative().nullable().optional(),
  downloadBytesPerMinute: z.number().int().nonnegative().nullable().optional(),
  unlimited: z.boolean().optional(),
}).strict();

export const MemberKeySchema = z.string().max(100).transform((input, ctx) => {
  const key = normalizePubkey(input);
  if (!key || !validateEvent({ pubkey: key, content: "", created_at: 0, kind: 1, tags: [] })) {
    ctx.addIssue({ code: "custom", message: "Expected a valid hex public key or npub" });
    return z.NEVER;
  }
  return key;
});

export const RoleNameSchema = z.string().min(1).max(40).regex(/^[a-z0-9-]+$/);
export const RoleInputSchema = z.object({
  label: z.string().trim().min(1).max(120),
  permissions: z.array(z.enum(memberPermissions)).max(memberPermissions.length),
  quota: quotas.optional(),
}).strict();
type RoleInput = z.output<typeof RoleInputSchema>;

export const MemberStatusSchema = z.enum(["pending", "active", "suspended", "blocked", "rejected"]);
export const MemberInputSchema = z.object({
  pubkey: MemberKeySchema,
  status: MemberStatusSchema.default("pending"),
  role: RoleNameSchema.optional(),
  permissions: z.array(z.enum(memberPermissions)).max(memberPermissions.length).default(["upload"]),
  notes: z.string().max(2000).default(""),
  displayName: z.string().max(120).default(""),
  expiresAt: z.number().int().positive().nullable().default(null),
  quota: quotas.optional(),
}).strict();
export type MemberInput = z.output<typeof MemberInputSchema>;

export class MemberError extends Error {
  constructor(readonly status: 403 | 409 | 413, message: string) {
    super(message);
  }
}

function decodeQuota(row: Row) {
  return {
    totalBytes: row.total_bytes === null ? null : Number(row.total_bytes),
    fileBytes: row.file_bytes === null ? null : Number(row.file_bytes),
    dailyBytes: row.daily_bytes === null ? null : Number(row.daily_bytes),
    monthlyBytes: row.monthly_bytes === null ? null : Number(row.monthly_bytes),
    fileCount: row.file_count === null ? null : Number(row.file_count),
    concurrentWrites: row.concurrent_writes === null ? null : Number(row.concurrent_writes),
    uploadBytesPerMinute: row.upload_bytes_per_minute == null ? null : Number(row.upload_bytes_per_minute),
    downloadBytesPerMinute: row.download_bytes_per_minute == null ? null : Number(row.download_bytes_per_minute),
    unlimited: !!row.unlimited,
  };
}

function decode(row: Row) {
  return {
    pubkey: String(row.pubkey),
    npub: nip19.npubEncode(String(row.pubkey)),
    status: String(row.status),
    displayName: String(row.display_name),
    notes: String(row.notes),
    permissions: JSON.parse(String(row.permissions)) as MemberPermission[],
    createdAt: Number(row.created_at),
    approvedAt: row.approved_at === null ? null : Number(row.approved_at),
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
    role: String(row.role ?? "member"),
    quota: decodeQuota(row),
  };
}

const ACTIVE = "m.status='active' AND (m.expires_at IS NULL OR m.expires_at>?2)";
const PERMITTED = `EXISTS (SELECT 1 FROM json_each(m.permissions) WHERE value=?3)
  AND EXISTS (SELECT 1 FROM json_each(r.permissions) WHERE value=?3)
  AND (?3 NOT IN ('media','mirror') OR (
    EXISTS (SELECT 1 FROM json_each(m.permissions) WHERE value='upload')
    AND EXISTS (SELECT 1 FROM json_each(r.permissions) WHERE value='upload')))`;
const OWNED = `SELECT COALESCE(SUM(b.size),0) AS bytes, COUNT(*) AS files
  FROM owners o JOIN blobs b ON o.blob=b.sha256 WHERE o.pubkey=?1`;
type BandwidthDirection = "upload" | "download";

export class AdminMembers {
  constructor(private db: Client, readonly defaultQuotaBytes: number) {}

  async allowed(key: string, permission: MemberPermission): Promise<boolean> {
    const result = await this.db.execute({
      sql: `SELECT 1 FROM admin_members m JOIN admin_roles r ON r.name=COALESCE(m.role,'member') WHERE m.pubkey=?1 AND ${ACTIVE} AND ${PERMITTED}`,
      args: [key, Math.floor(Date.now() / 1000), permission],
    });
    return result.rows.length !== 0;
  }

  async get(pubkey: string) {
    const { rows } = await this.db.execute({ sql: "SELECT * FROM admin_members WHERE pubkey=?", args: [pubkey] });
    return rows[0] ? decode(rows[0]) : null;
  }

  async list(limit: number, offset: number, status?: string) {
    const { rows } = await this.db.execute({
      sql: "SELECT * FROM admin_members WHERE (?1 IS NULL OR status=?1) ORDER BY pubkey LIMIT ?2 OFFSET ?3",
      args: [status ?? null, limit, offset],
    });
    return { items: rows.map(decode), limit, offset };
  }

  async save(member: MemberInput, actor: string, requestId: string) {
    const now = Math.floor(Date.now() / 1000);
    const { quota } = member;
    if (member.role && !(await this.role(member.role))) throw new MemberError(409, "Unknown membership role");
    const statements: InStatement[] = [{
      sql: `INSERT INTO admin_member_audit (created_at,actor,request_id,operation,pubkey,previous,next)
            VALUES (?,?,?,'save-member',?,(SELECT json_object('status',status,'permissions',json(permissions),'expiresAt',expires_at,'quotaBytes',total_bytes,'role',role)
              FROM admin_members WHERE pubkey=?),?)`,
      args: [
        now,
        actor,
        requestId,
        member.pubkey,
        member.pubkey,
        JSON.stringify({ status: member.status, permissions: member.permissions, expiresAt: member.expiresAt, role: member.role, quota }),
      ],
    }, {
      sql: `INSERT INTO admin_members
              (pubkey,status,display_name,notes,permissions,created_at,approved_at,expires_at,total_bytes,file_bytes,
               daily_bytes,monthly_bytes,file_count,concurrent_writes,unlimited,role,upload_bytes_per_minute,download_bytes_per_minute)
            VALUES (?1,?2,?3,?4,?5,?6,CASE WHEN ?2='active' THEN ?6 END,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
            ON CONFLICT(pubkey) DO UPDATE SET status=excluded.status, display_name=excluded.display_name, notes=excluded.notes,
              permissions=excluded.permissions, expires_at=excluded.expires_at, approved_at=COALESCE(admin_members.approved_at,excluded.approved_at),
              total_bytes=excluded.total_bytes,file_bytes=excluded.file_bytes,daily_bytes=excluded.daily_bytes,monthly_bytes=excluded.monthly_bytes,
              file_count=excluded.file_count,concurrent_writes=excluded.concurrent_writes,unlimited=excluded.unlimited,role=COALESCE(excluded.role,admin_members.role),
              upload_bytes_per_minute=excluded.upload_bytes_per_minute,download_bytes_per_minute=excluded.download_bytes_per_minute
            WHERE admin_members.status!='blocked' OR excluded.status='blocked'`,
      args: [
        member.pubkey,
        member.status,
        member.displayName,
        member.notes,
        JSON.stringify([...new Set(member.permissions)]),
        now,
        member.expiresAt,
        quota?.totalBytes ?? null,
        quota?.fileBytes ?? null,
        quota?.dailyBytes ?? null,
        quota?.monthlyBytes ?? null,
        quota?.fileCount ?? null,
        quota?.concurrentWrites ?? null,
        quota?.unlimited ?? false,
        member.role ?? null,
        quota?.uploadBytesPerMinute ?? null,
        quota?.downloadBytesPerMinute ?? null,
      ],
    }, {
      sql: "UPDATE admin_member_audit SET operation='save-member-rejected' WHERE id=(SELECT MAX(id) FROM admin_member_audit) AND changes()=0",
      args: [],
    }];
    const results = await this.db.batch(statements, "write");
    if (results[1].rowsAffected === 0) throw new MemberError(409, "Blocked accounts cannot be reactivated");
    return await this.get(member.pubkey);
  }

  async role(name: string) {
    const { rows } = await this.db.execute({ sql: "SELECT * FROM admin_roles WHERE name=?", args: [name] });
    return rows[0]
      ? {
        name,
        label: String(rows[0].label),
        builtIn: !!rows[0].built_in,
        permissions: JSON.parse(String(rows[0].permissions)) as MemberPermission[],
        quota: decodeQuota(rows[0]),
      }
      : null;
  }

  async roles(limit: number, offset: number) {
    const { rows } = await this.db.execute({ sql: "SELECT name FROM admin_roles ORDER BY built_in DESC,name LIMIT ? OFFSET ?", args: [limit, offset] });
    return { items: await Promise.all(rows.map((row) => this.role(String(row.name)))), limit, offset };
  }

  async saveRole(name: string, data: RoleInput, actor: string, requestId: string) {
    const q = data.quota;
    await this.db.batch([{
      sql: `INSERT INTO admin_member_audit (created_at,actor,request_id,operation,pubkey,previous,next) VALUES (?,?,?,'save-role',?,
        (SELECT json_object('label',label,'permissions',json(permissions),'quotaBytes',total_bytes) FROM admin_roles WHERE name=?),?)`,
      args: [Math.floor(Date.now() / 1000), actor, requestId, name, name, JSON.stringify(data)],
    }, {
      sql: `INSERT INTO admin_roles (name,label,built_in,permissions,total_bytes,file_bytes,daily_bytes,monthly_bytes,file_count,concurrent_writes,unlimited,
        upload_bytes_per_minute,download_bytes_per_minute)
        VALUES (?,?,0,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET label=excluded.label, permissions=excluded.permissions,
        total_bytes=excluded.total_bytes,file_bytes=excluded.file_bytes,daily_bytes=excluded.daily_bytes,monthly_bytes=excluded.monthly_bytes,
        file_count=excluded.file_count,concurrent_writes=excluded.concurrent_writes,unlimited=excluded.unlimited,
        upload_bytes_per_minute=excluded.upload_bytes_per_minute,download_bytes_per_minute=excluded.download_bytes_per_minute`,
      args: [
        name,
        data.label,
        JSON.stringify(data.permissions),
        q?.totalBytes ?? null,
        q?.fileBytes ?? null,
        q?.dailyBytes ?? null,
        q?.monthlyBytes ?? null,
        q?.fileCount ?? null,
        q?.concurrentWrites ?? null,
        q?.unlimited ?? false,
        q?.uploadBytesPerMinute ?? null,
        q?.downloadBytesPerMinute ?? null,
      ],
    }], "write");
    return this.role(name);
  }

  async removeRole(name: string) {
    const result = await this.db.execute({
      sql: `DELETE FROM admin_roles WHERE name=?1 AND built_in=0
      AND NOT EXISTS (SELECT 1 FROM admin_members WHERE role=?1)`,
      args: [name],
    });
    if (!result.rowsAffected && await this.role(name)) throw new MemberError(409, "The role is assigned or built in");
    return !!result.rowsAffected;
  }

  async transition(pubkey: string, action: "approve" | "reject" | "activate" | "suspend" | "block", actor: string, requestId: string) {
    const [status, allowed] = ({
      approve: ["active", ["pending", "active"]],
      reject: ["rejected", ["pending", "rejected"]],
      activate: ["active", ["pending", "suspended", "active"]],
      suspend: ["suspended", ["active", "suspended"]],
      block: ["blocked", ["pending", "active", "suspended", "blocked", "rejected"]],
    } as const)[action];
    const now = Math.floor(Date.now() / 1000);
    const result = await this.db.batch([
      {
        sql: `INSERT INTO admin_member_audit (created_at,actor,request_id,operation,pubkey,previous,next)
              SELECT ?,?,?,?,pubkey,json_object('status',status),json_object('status',?) FROM admin_members
              WHERE pubkey=? AND status IN (SELECT value FROM json_each(?))`,
        args: [now, actor, requestId, action, status, pubkey, JSON.stringify(allowed)],
      },
      {
        sql: `UPDATE admin_members SET status=?1,approved_at=CASE WHEN ?1='active' THEN COALESCE(approved_at,?2) ELSE approved_at END
              WHERE pubkey=?3 AND changes()=1`,
        args: [status, now, pubkey],
      },
    ], "write");
    if (!result[1].rowsAffected) {
      if (!(await this.get(pubkey))) return null;
      throw new MemberError(409, "Invalid membership transition");
    }
    return await this.get(pubkey);
  }

  async storage(pubkey: string) {
    const { rows } = await this.db.execute({ sql: OWNED, args: [pubkey] });
    return { bytes: Number(rows[0].bytes), files: Number(rows[0].files) };
  }

  async bandwidthLimit(pubkey: string, direction: BandwidthDirection): Promise<number | null> {
    const column = direction === "upload" ? "upload_bytes_per_minute" : "download_bytes_per_minute";
    const { rows } = await this.db.execute({
      sql: `SELECT CASE WHEN m.unlimited=1 OR r.unlimited=1 THEN NULL
                  ELSE COALESCE(m.${column},r.${column}) END AS byte_limit
            FROM admin_members m JOIN admin_roles r ON r.name=COALESCE(m.role,'member') WHERE m.pubkey=?`,
      args: [pubkey],
    });
    return rows[0]?.byte_limit == null ? null : Number(rows[0].byte_limit);
  }

  async chargeBandwidth(pubkey: string, direction: BandwidthDirection, bytes: number, limit: number): Promise<boolean> {
    if (bytes > limit) return false;
    const result = await this.db.execute({
      sql: `INSERT INTO admin_bandwidth_usage (pubkey,direction,minute,bytes) VALUES (?1,?2,unixepoch()/60,?3)
            ON CONFLICT(pubkey,direction) DO UPDATE SET minute=excluded.minute,
              bytes=CASE WHEN admin_bandwidth_usage.minute=excluded.minute THEN admin_bandwidth_usage.bytes+excluded.bytes ELSE excluded.bytes END
            WHERE admin_bandwidth_usage.minute<excluded.minute
               OR (admin_bandwidth_usage.minute=excluded.minute AND admin_bandwidth_usage.bytes<=?4-excluded.bytes)`,
      args: [pubkey, direction, bytes, limit],
    });
    return result.rowsAffected === 1;
  }

  async audit(limit: number, offset: number) {
    const { rows } = await this.db.execute({
      sql: "SELECT id,created_at,actor,request_id,operation,pubkey,previous,next FROM admin_member_audit ORDER BY id DESC LIMIT ? OFFSET ?",
      args: [limit, offset],
    });
    return { items: rows, limit, offset };
  }

  /** Reserve logical ownership before persisting the physical object. The DB
   * checks existing ownership and in-flight reservations in one write. */
  async store(pubkey: string, permission: MemberPermission, blob: BlobRecord, write?: () => Promise<void>, thumbnailOf?: string) {
    const now = Math.floor(Date.now() / 1000);
    const day = Math.floor(now / 86_400);
    const today = new Date(now * 1000);
    const month = Math.floor(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1) / 86_400_000);
    const id = crypto.randomUUID();
    const reserved = await this.db.batch([
      { sql: "DELETE FROM admin_storage_reservations WHERE expires_at<=?", args: [now] },
      { sql: "DELETE FROM admin_pending_deletes WHERE expires_at<=?", args: [now] },
      {
        sql: `WITH owned AS (${OWNED}),
           pending AS (SELECT COALESCE(SUM(bytes),0) AS bytes, COALESCE(SUM(files),0) AS files, COUNT(*) AS writes
                       FROM admin_storage_reservations WHERE pubkey=?1 AND expires_at>?2),
           object AS (SELECT COALESCE((SELECT size FROM blobs WHERE sha256=?4),?5) AS size,
                      NOT EXISTS(SELECT 1 FROM owners WHERE pubkey=?1 AND blob=?4) AS new_owner),
           history AS (SELECT COALESCE(SUM(CASE WHEN day=?8 THEN bytes END),0) AS daily,COALESCE(SUM(bytes),0) AS monthly
                       FROM admin_storage_usage WHERE pubkey=?1 AND day>=?9)
         INSERT INTO admin_storage_reservations (id,pubkey,blob,bytes,files,expires_at)
         SELECT ?6,?1,?4,size*new_owner,new_owner,?2+3600
         FROM admin_members m JOIN admin_roles r ON r.name=COALESCE(m.role,'member'),owned,pending,object,history
         WHERE m.pubkey=?1 AND ${ACTIVE} AND ${PERMITTED}
           AND NOT EXISTS (SELECT 1 FROM admin_pending_deletes WHERE blob=?4)
           AND (?10 IS NULL OR (?10!=?4 AND EXISTS(SELECT 1 FROM owners WHERE pubkey=?1 AND blob=?10)
             AND NOT EXISTS(SELECT 1 FROM media_thumbnails WHERE parent_sha256=?10 AND thumbnail_sha256!=?4)))
           AND pending.writes<COALESCE(m.concurrent_writes,r.concurrent_writes,2)
           AND (m.unlimited=1 OR r.unlimited=1 OR
             ((COALESCE(m.file_bytes,r.file_bytes) IS NULL OR size<=COALESCE(m.file_bytes,r.file_bytes))
               AND (new_owner=0 OR (
                 owned.bytes+pending.bytes+size<=COALESCE(m.total_bytes,r.total_bytes,?7)
                 AND (COALESCE(m.file_count,r.file_count) IS NULL OR owned.files+pending.files+1<=COALESCE(m.file_count,r.file_count))
                 AND (COALESCE(m.daily_bytes,r.daily_bytes) IS NULL OR history.daily+pending.bytes+size<=COALESCE(m.daily_bytes,r.daily_bytes))
                 AND (COALESCE(m.monthly_bytes,r.monthly_bytes) IS NULL OR history.monthly+pending.bytes+size<=COALESCE(m.monthly_bytes,r.monthly_bytes))))))
         ON CONFLICT(blob) DO NOTHING`,
        args: [pubkey, now, permission, blob.sha256, blob.size, id, this.defaultQuotaBytes, day, month, thumbnailOf ?? null],
      },
    ], "write");
    if (reserved[2].rowsAffected === 0) {
      if (!(await this.allowed(pubkey, permission))) throw new MemberError(403, "Membership does not permit this operation");
      throw new MemberError(413, "Storage quota or concurrent write limit exceeded");
    }
    try {
      if (write) {
        const present = await this.db.execute({ sql: "SELECT 1 FROM blobs WHERE sha256=?", args: [blob.sha256] });
        if (!present.rows.length) await write();
      }
      // Ownership and quota conversion are a single transaction. Guard every
      // statement so a stale reservation cannot publish a new DB record.
      const [object, owner, accessed] = ownershipStatements(blob, pubkey, now, id);
      const thumbnailStatements: InStatement[] = thumbnailOf === undefined ? [] : [{
        sql: `DELETE FROM admin_storage_reservations WHERE id=?1 AND (
              NOT EXISTS(SELECT 1 FROM owners WHERE pubkey=?2 AND blob=?3)
              OR EXISTS(SELECT 1 FROM media_thumbnails WHERE parent_sha256=?3 AND thumbnail_sha256!=?4))`,
        args: [id, pubkey, thumbnailOf, blob.sha256],
      }];
      const completed = await this.db.batch([
        ...thumbnailStatements,
        object,
        owner,
        {
          sql: `INSERT INTO admin_storage_usage (pubkey,day,bytes)
                SELECT pubkey,?,bytes FROM admin_storage_reservations WHERE id=? AND expires_at>unixepoch() AND files=1 AND changes()=1
                ON CONFLICT(pubkey,day) DO UPDATE SET bytes=admin_storage_usage.bytes+excluded.bytes`,
          args: [day, id],
        },
        accessed,
        ...(thumbnailOf === undefined ? [] : [{
          sql: `INSERT OR IGNORE INTO media_thumbnails (parent_sha256,thumbnail_sha256)
                SELECT ?,? WHERE EXISTS (SELECT 1 FROM admin_storage_reservations WHERE id=? AND expires_at>unixepoch())`,
          args: [thumbnailOf, blob.sha256, id],
        }]),
        { sql: "DELETE FROM admin_storage_reservations WHERE id=? AND expires_at>unixepoch()", args: [id] },
      ], "write");
      if (!completed.at(-1)?.rowsAffected) throw new MemberError(409, "The upload quota reservation expired or the media changed");
    } finally {
      await this.db.execute({ sql: "DELETE FROM admin_storage_reservations WHERE id=?", args: [id] });
    }
  }

  /** Remove one owner's grant. When it is the last grant, a persistent lease
   * prevents an upload from recreating the record during physical deletion. */
  async remove(pubkey: string, blob: string, removePhysical: () => Promise<void>) {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    const decisions = await this.db.batch([
      {
        sql: `INSERT INTO admin_pending_deletes (blob,id,expires_at)
              SELECT ?1,?2,?3+3600 WHERE
                EXISTS (SELECT 1 FROM owners WHERE blob=?1 AND pubkey=?4)
                AND (SELECT COUNT(*) FROM owners WHERE blob=?1)=1
                AND NOT EXISTS (SELECT 1 FROM admin_storage_reservations WHERE blob=?1 AND expires_at>?3)
              ON CONFLICT(blob) DO UPDATE SET id=excluded.id,expires_at=excluded.expires_at
              WHERE admin_pending_deletes.expires_at<=?3`,
        args: [blob, id, now, pubkey],
      },
      {
        sql: `DELETE FROM owners WHERE blob=?1 AND pubkey=?2
              AND NOT EXISTS (SELECT 1 FROM admin_storage_reservations WHERE blob=?1 AND expires_at>?3)
              AND ((SELECT COUNT(*) FROM owners WHERE blob=?1)>1 OR EXISTS (SELECT 1 FROM admin_pending_deletes WHERE blob=?1 AND id=?4))`,
        args: [blob, pubkey, now, id],
      },
      {
        sql: `DELETE FROM blobs WHERE sha256=?1 AND NOT EXISTS (SELECT 1 FROM owners WHERE blob=?1)
              AND EXISTS (SELECT 1 FROM admin_pending_deletes WHERE blob=?1 AND id=?2)`,
        args: [blob, id],
      },
    ], "write");
    if (!decisions[1].rowsAffected) throw new MemberError(409, "Ownership changed or the blob is being written");
    if (!decisions[0].rowsAffected) return;
    try {
      if (decisions[2].rowsAffected) await removePhysical();
    } finally {
      await this.db.execute({ sql: "DELETE FROM admin_pending_deletes WHERE id=?", args: [id] });
    }
  }

  async removeStoredBlob(blob: string, removePhysical: () => Promise<void>, onlyUnowned = false): Promise<boolean> {
    const id = crypto.randomUUID();
    const lease = await this.db.execute({
      sql: `INSERT INTO admin_pending_deletes (blob,id,expires_at)
              SELECT ?1,?2,unixepoch()+3600 WHERE EXISTS(SELECT 1 FROM blobs WHERE sha256=?1)
                AND (?3=0 OR (NOT EXISTS(SELECT 1 FROM owners WHERE blob=?1)
                  AND NOT EXISTS(SELECT 1 FROM media_thumbnails WHERE thumbnail_sha256=?1)))
                AND NOT EXISTS(SELECT 1 FROM admin_storage_reservations WHERE blob=?1 AND expires_at>unixepoch())
              ON CONFLICT(blob) DO UPDATE SET id=excluded.id,expires_at=excluded.expires_at
              WHERE admin_pending_deletes.expires_at<=unixepoch()`,
      args: [blob, id, onlyUnowned],
    });
    if (!lease.rowsAffected) return false;
    try {
      await removePhysical();
      const result = await this.db.execute({
        sql: "DELETE FROM blobs WHERE sha256=?1 AND EXISTS(SELECT 1 FROM admin_pending_deletes WHERE blob=?1 AND id=?2)",
        args: [blob, id],
      });
      return result.rowsAffected === 1;
    } finally {
      await this.db.execute({ sql: "DELETE FROM admin_pending_deletes WHERE id=?", args: [id] });
    }
  }
}

/** Legacy deployments keep their existing upload behavior. Managed deployments
 * require a verified member on each path and convert a quota reservation. */
export async function storeOwnership(
  db: Client,
  members: AdminMembers | undefined,
  pubkey: string | undefined,
  permission: MemberPermission,
  blob: BlobRecord,
  write?: () => Promise<void>,
) {
  if (members) {
    if (!pubkey) throw new MemberError(403, "Membership does not permit this operation");
    await members.store(pubkey, permission, blob, write);
  } else {
    if (write) await write();
    await insertBlob(db, blob, pubkey ?? "anonymous");
  }
}
