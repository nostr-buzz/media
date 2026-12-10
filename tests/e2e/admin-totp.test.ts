import { assertEquals } from "@std/assert";
import { encodeHex } from "@std/encoding/hex";
import { join } from "@std/path";
import { createHmac } from "node:crypto";
import { Buffer } from "node:buffer";
import { ConfigSchema } from "../../src/config/schema.ts";
import { AdminTotp } from "../../src/db/admin-totp.ts";
import { initDb, runMigrations } from "../../src/db/client.ts";
import { buildApp } from "../../src/server.ts";
import { LocalStorage } from "../../src/storage/local.ts";

const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

Deno.test("TOTP follows the RFC test vector and accepts each code only once under concurrency", async () => {
  const db = await initDb({ path: ":memory:" });
  try {
    await runMigrations(db);
    const totp = await AdminTotp.fromBase32(seed);
    const attempts = await Promise.all(Array.from({ length: 8 }, () => totp.confirm(db, "287082", 59)));
    assertEquals(attempts.filter(Boolean).length, 1);
    assertEquals(await totp.confirm(db, "287082", 60), false);
  } finally {
    db.close();
  }
});

Deno.test("the second factor applies to browser and token bootstrap", async () => {
  const directory = await Deno.makeTempDir();
  const db = await initDb({ path: join(directory, "data.sqlite") });
  try {
    const storage = new LocalStorage(join(directory, "blobs"));
    await storage.setup();
    const secret = "f".repeat(64);
    const bootstrapHashFile = join(directory, "digest");
    const totpSecretFile = join(directory, "totp");
    await Deno.writeTextFile(bootstrapHashFile, encodeHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))));
    await Deno.writeTextFile(totpSecretFile, seed);
    const app = await buildApp(db, storage, ConfigSchema.parse({ dashboard: { enabled: true, bootstrapHashFile, totpSecretFile } }));
    const origin = "https://blossom.test";
    const browser = (totp?: string) =>
      app.request(`${origin}/admin/login`, {
        method: "POST",
        headers: { origin },
        body: new URLSearchParams(totp ? { secret, totp } : { secret }),
      });
    const issue = (totp?: string) =>
      app.request(`${origin}/api/v1/admin/api-tokens`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", ...(totp ? { "x-admin-totp": totp } : {}) },
        body: JSON.stringify({ label: "test", scopes: ["settings:read"], ttlSeconds: 60 }),
      });
    assertEquals((await browser()).status, 401);
    assertEquals((await issue()).status, 401);

    const buffer = Buffer.alloc(8);
    buffer.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const hash = createHmac("sha1", "12345678901234567890").update(buffer).digest();
    const code = String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
    assertEquals((await browser(code)).status, 303);
    assertEquals((await issue(code)).status, 401);
    assertEquals((await browser(code)).status, 401);
  } finally {
    db.close();
    await Deno.remove(directory, { recursive: true });
  }
});
