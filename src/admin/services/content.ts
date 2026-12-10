import { crypto as stdCrypto } from "@std/crypto";
import { encodeHex } from "@std/encoding/hex";
import type { IBlobStorage } from "../../storage/interface.ts";
import { HTTPException } from "@hono/hono/http-exception";
import { mimeToExt } from "../../utils/mime.ts";
import { computeExpiry, getGoverningRuleIndex } from "../../prune/rules.ts";
import type { ReportRecord } from "../../db/reports.ts";
import type { ServerRuntime } from "../../runtime.ts";
import type { BlobDetail, ReportDto } from "../contracts/blobs.ts";
import type { ContentPage, ContentQuery, InventorySummary } from "../contracts/content.ts";
import type { ManagementDatabase } from "./database.ts";

export function blobPath(sha256: string, type: string | null): string {
  const ext = mimeToExt(type);
  return `/${sha256}${ext ? `.${ext}` : ""}`;
}

export function toReportDto(report: ReportRecord): ReportDto {
  return {
    id: report.id,
    eventId: report.event_id,
    reporter: report.reporter,
    blob: report.blob,
    type: report.type,
    content: report.content,
    created: report.created,
  };
}

export function createContentService(db: ManagementDatabase, storage: IBlobStorage, runtime: ServerRuntime) {
  return {
    ownerless: db.listOwnerless,
    storageBreakdown: db.storageBreakdown,
    async list(query: ContentQuery): Promise<ContentPage> {
      const { q, owner, mimeType, minSize, maxSize, since, until } = query;
      const filter = { q, owner, type: mimeType, minSize, maxSize, since, until };
      const [rows, total] = await Promise.all([
        db.listAllBlobs({
          filter,
          limit: query.pageSize,
          offset: (query.page - 1) * query.pageSize,
          sort: [query.sort, query.dir === "asc" ? "ASC" : "DESC"],
        }),
        db.countBlobs(filter),
      ]);
      return {
        items: rows.map(({ sha256, size, type, uploaded, owners }) => ({ sha256, size, type, uploaded, owners, path: blobPath(sha256, type) })),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    },
    async summary(): Promise<InventorySummary> {
      const [{ blobCount, totalSize, dailyUploads }, counts] = await Promise.all([db.getStats(), db.getAdminCounts()]);
      return { blobCount, totalSize, dailyUploads, ...counts };
    },
    async detail(hash: string): Promise<BlobDetail | null> {
      const blob = await db.getBlob(hash);
      if (!blob) return null;
      const [relations, reports] = await Promise.all([
        db.getBlobRelations(hash),
        db.listReports({ filter: { blob: hash }, limit: 200 }),
      ]);
      // Retention: first-match over active rules, reported as an index into the managed list.
      const active = runtime.rules.current();
      const activeIndex = relations.thumbnailOf
        ? -1 // Thumbnails follow their parent and are never pruned by rule directly.
        : getGoverningRuleIndex({ type: blob.type, owners: relations.owners.map((o) => o.pubkey) }, active);
      const rule = activeIndex === -1 ? null : active[activeIndex];
      const entryIndexes = runtime.rules.entries().flatMap((entry, index) => entry.enabled === false ? [] : [index]);
      return {
        sha256: blob.sha256,
        size: blob.size,
        type: blob.type,
        uploaded: blob.uploaded,
        nip94: blob.nip94,
        path: blobPath(blob.sha256, blob.type),
        ...relations,
        reports: reports.map(toReportDto),
        retention: {
          ruleIndex: rule ? entryIndexes[activeIndex] : null,
          rule,
          basis: rule ? (rule.basis === "uploaded" || relations.accessed === null ? "uploaded" : "accessed") : null,
          expiresAt: rule ? computeExpiry({ uploaded: blob.uploaded, accessed: relations.accessed }, rule) : null,
        },
      };
    },
    async integrity(hash: string) {
      const record = await db.getBlob(hash);
      if (!record) return null;
      const stream = await storage.read(hash, mimeToExt(record.type));
      if (!stream) return { integrity: "missing", sha256: hash, expectedBytes: record.size };
      let bytes = 0;
      const cap = Math.min(record.size + 1, 1024 ** 3);
      const reader = stream.getReader();
      async function* measured() {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > cap) break;
            yield new Uint8Array(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }
      const actual = encodeHex(await stdCrypto.subtle.digest("SHA-256", measured()));
      const integrity = bytes > cap && record.size >= cap ? "limit" : bytes === record.size && actual === hash ? "verified" : "mismatch";
      return { integrity, sha256: hash, expectedBytes: record.size, observedBytes: bytes };
    },
    /** Preserve existing force-delete semantics: removes the blob for every owner. */
    async forceDelete(hash: string): Promise<void> {
      const blob = await db.getBlob(hash);
      if (runtime.members && blob) {
        const removed = await runtime.members.removeStoredBlob(hash, async () => {
          await storage.remove(hash, mimeToExt(blob.type));
        });
        if (!removed && await db.getBlob(hash)) throw new HTTPException(409, { message: "Blob is busy. Retry the deletion." });
        return;
      }
      await db.deleteBlob(hash);
      await storage.remove(hash, blob ? mimeToExt(blob.type) : "").catch((err) => {
        console.warn(`[admin] Failed to remove blob ${hash} from storage:`, err);
      });
    },
  };
}

export type ContentService = ReturnType<typeof createContentService>;
