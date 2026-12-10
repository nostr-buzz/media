import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { AdminMembers, type MemberInput } from "../../src/db/admin-members.ts";
import { countOwners, getMediaThumbnail } from "../../src/db/blobs.ts";
import { initDb, runMigrations } from "../../src/db/client.ts";

Deno.test("managed ownership quotas serialize concurrent grants and preserve shared blobs", async () => {
  const dir = await Deno.makeTempDir();
  const db = await initDb({ path: join(dir, "blossom.db") });
  try {
    await runMigrations(db);
    const members = new AdminMembers(db, 10);
    const a = getPublicKey(generateSecretKey());
    const b = getPublicKey(generateSecretKey());
    const input: MemberInput = { pubkey: a, status: "active", permissions: ["upload"], notes: "", displayName: "", expiresAt: null };
    await members.save(input, "test", "one");
    await members.save({ ...input, pubkey: b }, "test", "two");
    const makeBlob = (byte: string) => ({ sha256: byte.repeat(64), type: null, size: 8, uploaded: 100, nip94: null });
    let stored = 0;
    const put = () => {
      stored++;
      return Promise.resolve();
    };
    const candidates = [makeBlob("a"), makeBlob("b")];
    const results = await Promise.allSettled(candidates.map((blob) => members.store(a, "upload", blob, put)));
    assertEquals(results.filter((result) => result.status === "fulfilled").length, 1);
    assertEquals(stored, 1);
    const persisted = candidates[results[0].status === "fulfilled" ? 0 : 1];
    await members.store(a, "upload", persisted);
    await members.store(b, "upload", persisted);
    assertEquals(await countOwners(db, persisted.sha256), 2);
    assertEquals(await members.storage(a), { bytes: 8, files: 1 });
    assertEquals(await members.storage(b), { bytes: 8, files: 1 });

    await members.saveRole("limited", { label: "Limited", permissions: ["upload"], quota: { totalBytes: 12, fileBytes: 3 } }, "test", "role");
    await members.save({ ...input, pubkey: b, role: "limited" }, "test", "assign");
    const tiny = { ...makeBlob("c"), size: 3 };
    await members.store(b, "upload", tiny, put);
    const tooLarge = { ...makeBlob("d"), size: 4 };
    const [result] = await Promise.allSettled([members.store(b, "upload", tooLarge, put)]);
    assertEquals(result.status, "rejected");
    assertEquals(await members.storage(b), { bytes: 11, files: 2 });
    await members.saveRole("limited", { label: "Limited", permissions: ["upload"], quota: { uploadBytesPerMinute: 10 } }, "test", "bandwidth");
    assertEquals(await members.bandwidthLimit(b, "upload"), 10);
    const bandwidth = await Promise.all([members.chargeBandwidth(b, "upload", 6, 10), members.chargeBandwidth(b, "upload", 6, 10)]);
    assertEquals(bandwidth.filter(Boolean).length, 1);
    assertEquals(await members.chargeBandwidth(b, "upload", 4, 10), true);
    assertEquals(await members.chargeBandwidth(b, "upload", 1, 10), false);
    await members.save({ ...input, status: "suspended" }, "test", "three");
    assertEquals(await members.allowed(a, "upload"), false);
    assertEquals(await members.allowed(b, "upload"), true);
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("managed thumbnails use quota and survive a parent removal when they have owners", async () => {
  const db = await initDb({ path: ":memory:" });
  try {
    await runMigrations(db);
    const members = new AdminMembers(db, 15);
    const pubkey = getPublicKey(generateSecretKey());
    const member: MemberInput = { pubkey, status: "active", permissions: ["upload", "media"], notes: "", displayName: "", expiresAt: null };
    await members.save(member, "test", "member");
    const parent = { sha256: "4".repeat(64), type: "image/png", size: 10, uploaded: 100, nip94: null };
    const thumbnail = { ...parent, sha256: "5".repeat(64), size: 6 };
    await members.store(pubkey, "media", parent);
    const unsafe = await Promise.allSettled([members.store(pubkey, "media", thumbnail, undefined, parent.sha256)]);
    assertEquals(unsafe[0].status, "rejected");
    assertEquals(await getMediaThumbnail(db, parent.sha256), null);
    await members.save({ ...member, quota: { totalBytes: 16 } }, "test", "quota");
    await members.store(pubkey, "media", thumbnail, undefined, parent.sha256);
    assertEquals((await getMediaThumbnail(db, parent.sha256))?.sha256, thumbnail.sha256);
    assertEquals(await members.storage(pubkey), { bytes: 16, files: 2 });
    assertEquals(await members.removeStoredBlob(thumbnail.sha256, () => Promise.reject(new Error("retained")), true), false);
    await members.remove(pubkey, parent.sha256, () => Promise.resolve());
    assertEquals(await members.removeStoredBlob(thumbnail.sha256, () => Promise.reject(new Error("retained")), true), false);
    assertEquals(await members.storage(pubkey), { bytes: 6, files: 1 });
    await members.remove(pubkey, thumbnail.sha256, () => Promise.resolve());
    assertEquals(await members.storage(pubkey), { bytes: 0, files: 0 });
  } finally {
    db.close();
  }
});

import { LocalStorage } from "../../src/storage/local.ts";
import { ConfigSchema } from "../../src/config/schema.ts";
import { buildApp } from "../../src/server.ts";
import { encodeHex } from "@std/encoding/hex";
import { encodeBase64Url } from "@std/encoding/base64url";
import { finalizeEvent } from "nostr-tools/pure";
import { initPool } from "../../src/workers/pool.ts";

Deno.test({
  name: "Blossom admin scopes and token rotation protect managed protocol routes",
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const dir = await Deno.makeTempDir();
    const dbConfig = { path: join(dir, "blossom.db") };
    const db = await initDb(dbConfig);
    const pool = initPool(2, 4, 500, db, dbConfig);
    const storage = new LocalStorage(join(dir, "blobs"));
    await storage.setup();
    const bootstrap = "a".repeat(64);
    const digest = encodeHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bootstrap)));
    const bootstrapHashFile = join(dir, "bootstrap.sha256");
    await Deno.writeTextFile(bootstrapHashFile, digest);
    const config = ConfigSchema.parse({
      dashboard: { enabled: true, bootstrapHashFile },
      membership: { enabled: true, publicRequests: true, defaultQuotaBytes: 12 },
      storage: { rules: [{ type: "*", expiration: "1 month" }] },
      landing: { enabled: true },
      upload: { enabled: true, requireAuth: false },
      mirror: { enabled: true, requireAuth: false },
      media: { enabled: true, requireAuth: false },
      list: { enabled: true, requireAuth: false, allowListOthers: true },
    });
    const app = await buildApp(db, storage, config);
    const api = "/api/v1/admin";
    const request = async (path: string, method = "GET", token?: string, payload?: unknown) => {
      const response = await app.request(`https://blossom.test${path}`, {
        method,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(payload ? { "Content-Type": "application/json" } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      return { status: response.status, body: await response.json(), origin: response.headers.get("access-control-allow-origin") };
    };
    try {
      const landing = await app.request("https://blossom.test/");
      assertEquals(landing.status, 200);
      const landingHtml = await landing.text();
      assertEquals(landingHtml.includes('href="/membership"'), true);
      assertEquals(landingHtml.includes('href="/admin"'), true);
      assertEquals(landingHtml.includes("Management console"), true);
      const application = await app.request("https://blossom.test/membership");
      assertEquals(application.status, 200);
      assertEquals((await application.text()).includes("I have an invitation code"), true);
      const adminOrigin = "https://blossom.test";
      const login = await app.request(`${adminOrigin}/admin/login`, {
        method: "POST",
        headers: { Origin: adminOrigin },
        body: new URLSearchParams({ secret: bootstrap }),
      });
      assertEquals(login.status, 303);
      const cookie = login.headers.get("set-cookie")!.split(";")[0];
      const inviteFromPanel = (origin: string, authenticated = true) =>
        app.request(`${adminOrigin}/admin/api/invitations`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json", ...(authenticated ? { Cookie: cookie } : {}) },
          body: JSON.stringify({ ttlSeconds: 300 }),
        });
      assertEquals((await inviteFromPanel(adminOrigin, false)).status, 401);
      assertEquals((await inviteFromPanel("https://unrelated.test")).status, 403);
      const panelCode = await inviteFromPanel(adminOrigin);
      assertEquals(panelCode.status, 201);
      assertEquals(/^[0-9a-f]{64}$/.test((await panelCode.json()).code), true);
      const rejected = await request(`${api}/members`);
      assertEquals(rejected.status, 401);
      assertEquals(rejected.origin, null);
      const setup = await request(`${api}/api-tokens`, "POST", bootstrap, {
        label: "Membership administrator",
        scopes: ["tokens:manage", "users:read", "users:write", "settings:read", "content:read"],
        ttlSeconds: 3600,
      });
      assertEquals(setup.status, 201);
      const general = setup.body.token;
      const readOnly = (await request(`${api}/api-tokens`, "POST", general, {
        label: "Read-only",
        scopes: ["users:read"],
        ttlSeconds: 3600,
      })).body;
      const signing = generateSecretKey();
      const key = getPublicKey(signing);
      assertEquals((await request(`${api}/members/${key}`, "PUT", readOnly.token, { status: "active" })).status, 403);
      assertEquals((await request(`${api}/members/${key}`, "PUT", general, { status: "active", permissions: ["list"] })).status, 200);
      assertEquals((await request(`${api}/members/${key}`, "GET", readOnly.token)).status, 200);
      const rotated = await request(`${api}/api-tokens/${readOnly.id}/rotate`, "POST", general);
      assertEquals(rotated.status, 200);
      assertEquals((await request(`${api}/members/${key}`, "GET", readOnly.token)).status, 401);
      assertEquals((await request(`${api}/members/${key}`, "GET", rotated.body.token)).status, 200);
      assertEquals(JSON.stringify((await request(`${api}/api-tokens`, "GET", general)).body).includes(general), false);

      const credential = (action: string, sha256?: string) => {
        const now = Math.floor(Date.now() / 1000);
        const event = finalizeEvent({
          kind: 24242,
          created_at: now,
          content: action,
          tags: [["t", action], ["expiration", String(now + 60)], ...(sha256 ? [["x", sha256]] : [])],
        }, signing);
        return `Nostr ${encodeBase64Url(new TextEncoder().encode(JSON.stringify(event)))}`;
      };
      for (const [path, action] of [["/upload", "upload"], ["/mirror", "upload"], ["/media", "media"]]) {
        const res = await app.request(`https://blossom.test${path}`, { method: "PUT", headers: { Authorization: credential(action) }, body: "test data" });
        assertEquals(res.status, 403, path);
        await res.body?.cancel();
      }
      assertEquals((await app.request(`https://blossom.test/list/${key}`, { headers: { Authorization: credential("list") } })).status, 200);
      assertEquals((await request(`${api}/members/${key}`, "PUT", general, { status: "suspended", permissions: ["list"] })).status, 200);
      assertEquals((await app.request(`https://blossom.test/list/${key}`, { headers: { Authorization: credential("list") } })).status, 403);
      const challenge = await request("/api/v1/membership/challenge", "POST");
      assertEquals(challenge.status, 201);
      const newSigning = generateSecretKey();
      const applicant = getPublicKey(newSigning);
      const proof = finalizeEvent({
        kind: challenge.body.kind,
        content: "",
        created_at: Math.floor(Date.now() / 1000),
        tags: [["u", challenge.body.url], ["method", "POST"], ["purpose", challenge.body.purpose], ["challenge", challenge.body.challenge]],
      }, newSigning);
      assertEquals((await request("/api/v1/membership", "POST", undefined, { event: proof })).status, 201);
      const duplicate = await request("/api/v1/membership", "POST", undefined, { event: proof });
      assertEquals(duplicate.status, 409);
      assertEquals(duplicate.body.status, "pending");
      assertEquals((await request(`${api}/members/${applicant}`, "GET", general)).body.status, "pending");
      assertEquals((await request(`${api}/membership-requests/${applicant}/approve`, "POST", general)).status, 200);
      const alreadyActive = await request("/api/v1/membership", "POST", undefined, { event: proof });
      assertEquals(alreadyActive.status, 409);
      assertEquals(alreadyActive.body.status, "active");

      const invitedSigning = generateSecretKey();
      const invitedKey = getPublicKey(invitedSigning);
      const invite = await request(`${api}/invitations`, "POST", general, { pubkey: invitedKey, ttlSeconds: 300 });
      assertEquals(invite.status, 201);
      const nextChallenge = await request("/api/v1/membership/challenge", "POST");
      assertEquals(nextChallenge.status, 201);
      const invitedProof = finalizeEvent({
        kind: nextChallenge.body.kind,
        content: "",
        created_at: Math.floor(Date.now() / 1000),
        tags: [["u", nextChallenge.body.url], ["method", "POST"], ["purpose", nextChallenge.body.purpose], ["challenge", nextChallenge.body.challenge]],
      }, invitedSigning);
      const invited = await request("/api/v1/membership", "POST", undefined, { event: invitedProof, invite: invite.body.code });
      assertEquals(invited.status, 201);
      assertEquals((await request(`${api}/members/${invitedKey}`, "GET", general)).body.status, "pending");

      assertEquals((await request(`${api}/members/${key}/activate`, "POST", general)).status, 200);
      assertEquals((await request(`${api}/members/${key}`, "PUT", general, { status: "active", permissions: ["upload"] })).status, 200);
      const upload = async (data: string) => {
        const hash = encodeHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)));
        const response = await app.request("https://blossom.test/upload", {
          method: "PUT",
          body: data,
          headers: { Authorization: credential("upload", hash), "X-SHA-256": hash, "Content-Type": "text/plain", "Content-Length": String(data.length) },
        });
        await response.body?.cancel();
        return response.status;
      };
      assertEquals(await upload("a small file"), 201);
      assertEquals(await upload("too much"), 413);
      const smallHash = encodeHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("a small file")));
      const integrity = await request(`${api}/storage/integrity?sha256=${smallHash}`, "GET", general);
      assertEquals(integrity.body.integrity, "verified");
      const listed = await request(`${api}/blobs?minSize=12&maxSize=12&mimeType=text/plain`, "GET", general);
      assertEquals(listed.body.items.map((item: { sha256: string }) => item.sha256), [smallHash]);

      assertEquals(
        (await request(`${api}/members/${key}`, "PUT", general, {
          status: "active",
          permissions: ["upload"],
          quota: { uploadBytesPerMinute: 1, downloadBytesPerMinute: 5 },
        })).status,
        200,
      );
      // Even a dedup hit drains and accounts for the bytes the client sends.
      assertEquals(await upload("a small file"), 413);
      assertEquals(await upload("new file"), 413);
      const blob = `https://blossom.test/${smallHash}`;
      const headers = { Authorization: credential("get", smallHash), Range: "bytes=0-4" };
      const head = await app.request(blob, { method: "HEAD", headers });
      assertEquals(head.status, 200);
      const range = await app.request(blob, { headers });
      assertEquals(range.status, 206);
      assertEquals(await range.text(), "a sma");
      const limited = await app.request(blob, { headers });
      assertEquals(limited.status, 429);
      await limited.body?.cancel();
      const publicDownload = await app.request(blob);
      assertEquals(await publicDownload.text(), "a small file");
    } finally {
      pool.shutdown();
      db.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
