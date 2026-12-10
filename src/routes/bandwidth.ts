import type { AdminMembers } from "../db/admin-members.ts";
import { BYTE_LIMIT_ERROR } from "../utils/streams.ts";

export const UPLOAD_BANDWIDTH_LIMIT = "Upload bandwidth quota exceeded";

export async function uploadBandwidthLimit(
  members: AdminMembers | undefined,
  pubkey: string | undefined,
  body: ReadableStream<Uint8Array> | null,
): Promise<ReadableStream<Uint8Array> | null> {
  if (!members || !pubkey || !body) return body;
  const limit = await members.bandwidthLimit(pubkey, "upload").catch(async (error) => {
    await body.cancel().catch(() => {});
    throw error;
  });
  if (limit === null) return body;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      if (chunk.byteLength && !await members.chargeBandwidth(pubkey, "upload", chunk.byteLength, limit).catch(() => false)) {
        throw new Error(`${BYTE_LIMIT_ERROR}: ${UPLOAD_BANDWIDTH_LIMIT}`);
      }
      controller.enqueue(chunk);
    },
  }));
}
