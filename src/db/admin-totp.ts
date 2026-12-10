import type { Client } from "@libsql/client";
import { decodeBase32 } from "@std/encoding/base32";
import { encodeHex } from "@std/encoding/hex";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

export class AdminTotp {
  private constructor(private key: Uint8Array, private id: string) {}

  static async fromBase32(secret: string) {
    const encoded = secret.trim().toUpperCase().replace(/=+$/, "");
    if (!/^[A-Z2-7]+$/.test(encoded)) throw new Error("Administrator TOTP key must be Base32");
    const key = decodeBase32(encoded);
    if (key.length < 20 || key.length > 64) throw new Error("Administrator TOTP key must be 20–64 bytes");
    return new AdminTotp(key, encodeHex(await crypto.subtle.digest("SHA-256", Uint8Array.from(key))));
  }

  async confirm(db: Client, code: unknown, now: number): Promise<boolean> {
    if (typeof code !== "string" || !/^[0-9]{6}$/.test(code)) return false;
    const current = Math.floor(now / 30);
    let accepted: number | undefined;
    const supplied = Buffer.from(code, "ascii");
    const counter = Buffer.alloc(8);
    for (let step = Math.max(0, current - 1); step <= current + 1; step++) {
      counter.writeBigUInt64BE(BigInt(step));
      const mac = createHmac("sha1", this.key).update(counter).digest();
      const offset = mac[19] & 15;
      const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
      const candidate = Buffer.from(String(value).padStart(6, "0"), "ascii");
      if (timingSafeEqual(candidate, supplied)) accepted = step;
    }
    if (accepted === undefined) return false;
    const result = await db.execute({
      sql: `INSERT INTO admin_totp_steps (key_id,last_step) VALUES (?,?) ON CONFLICT(key_id) DO UPDATE
            SET last_step=excluded.last_step WHERE admin_totp_steps.last_step<excluded.last_step`,
      args: [this.id, accepted],
    });
    return result.rowsAffected === 1;
  }
}
