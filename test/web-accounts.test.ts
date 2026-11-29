// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { encodeKwsparse } from "../js/core/kwsparse.ts";
import { accountApi } from "../web/server/account-api.ts";
import { AccountStore, type AccountImage, type AccountUser } from "../web/server/account-store.ts";

const origin = "https://unkernel.example.test";
const initial = "fixture-initial-admin";
const password = "fixture-password";
const changed = "fixture-changed-password";

interface Session {
	cookie: string;
	user: AccountUser;
}

function call(action: string, method = "GET", session?: Session, data?: unknown, headers?: HeadersInit) {
	const requestHeaders = new Headers({ origin });
	if (session) {
		requestHeaders.set("Cookie", session.cookie);
		requestHeaders.set("X-Unkernel-Account", session.user.key);
	}
	if (data !== undefined) requestHeaders.set("Content-Type", data instanceof Blob ? "application/gzip" : "application/json");
	new Headers(headers).forEach((value, name) => requestHeaders.set(name, value));
	const body = data === undefined || data instanceof Blob ? data : JSON.stringify(data);
	return accountApi(new Request(origin + "/api/accounts/" + action, { method, headers: requestHeaders, body }));
}

async function session(res: Response, status: number): Promise<Session> {
	assert.equal(res.status, status, res.ok ? undefined : await res.text());
	const cookie = res.headers.get("set-cookie");
	assert.ok(cookie?.includes("HttpOnly"));
	assert.ok(cookie?.includes("SameSite=Strict"));
	assert.ok(cookie?.includes("Secure"));
	const { user } = await res.json() as { user: AccountUser };
	return { cookie: cookie!.split(";")[0]!, user };
}

function exportDisk(block: number): Blob {
	return new Blob([new Uint8Array(gzipSync(encodeKwsparse({
		size: 4 * 2 ** 30, blocks: [[block, new Uint8Array(4096).fill(1)]],
	})))]);
}

test("accounts isolate, restore and delete their data disk; admins can inspect disk metadata", async t => {
	const root = await mkdtemp(join(tmpdir(), "unkernel-account-test-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	process.env.UNKERNEL_STATE_DIR = root;
	process.env.UNKERNEL_ADMIN_PASSWORD = initial;
	process.env.UNKERNEL_ORIGIN = origin;

	process.env.UNKERNEL_ACCOUNTS = "0";
	assert.deepEqual(await (await call("session")).json(), { enabled: false, user: null });
	assert.deepEqual(await readdir(root), []);
	delete process.env.UNKERNEL_ACCOUNTS;

	assert.equal((await call("disk")).status, 401);
	assert.equal((await call("login", "POST", undefined, { id: "admin", password: initial }, { origin: "https://preview.test" })).status, 403);
	const admin = await session(await call("login", "POST", undefined, { id: "admin", password: initial }), 200);
	assert.equal(admin.user.mustChangePassword, true);
	assert.equal((await call("admin", "GET", admin)).status, 403);
	assert.equal((await call("disk", "GET", admin)).status, 403);
	assert.equal((await call("password", "POST", admin, { currentPassword: initial, newPassword: changed })).status, 200);

	const details = { id: "Alice", name: "Alice", email: "alice@example.test", password };
	const alice = await session(await call("signup", "POST", undefined, details), 201);
	assert.equal(alice.user.id, "alice");
	assert.equal((await call("signup", "POST", undefined, details)).status, 409);
	assert.equal((await call("admin", "GET", alice)).status, 403);
	const other = await session(await call("signup", "POST", undefined, { ...details, id: "other", email: "other@example.test" }), 201);
	assert.equal((await call("disk", "GET", other, undefined, { "X-Unkernel-Account": alice.user.key })).status, 409);
	assert.equal((await call("disk", "GET", alice)).status, 204);
	assert.equal((await call("disk", "GET", alice)).headers.get("etag"), '"0"');

	const blob = exportDisk(2);
	const corrupt = new Blob([new Uint8Array(gzipSync(Buffer.from("not a disk")))]);
	assert.equal((await call("disk", "PUT", alice, corrupt, { "if-match": '"0"' })).status, 400);
	assert.equal((await call("disk", "PUT", alice, blob)).status, 428);
	const stored = await call("disk", "PUT", alice, blob, { "if-match": '"0"' });
	assert.equal(stored.status, 204);
	const etag = stored.headers.get("etag");
	assert.ok(etag && etag !== '"0"');
	const updated = await call("disk", "PUT", alice, exportDisk(3), {
		"if-match": etag,
		"x-unkernel-next-revision": "11111111-2222-4333-8444-555555555555",
	});
	assert.equal(updated.status, 204);
	assert.equal(updated.headers.get("etag"), '"11111111-2222-4333-8444-555555555555"');
	// Retrying the same next-revision after a lost response succeeds idempotently instead of failing with 412.
	const retried = await call("disk", "PUT", alice, exportDisk(3), {
		"if-match": etag,
		"x-unkernel-next-revision": "11111111-2222-4333-8444-555555555555",
	});
	assert.equal(retried.status, 204);
	assert.equal(retried.headers.get("etag"), updated.headers.get("etag"));
	assert.equal((await call("disk", "PUT", alice, blob, { "if-match": etag })).status, 412);
	assert.equal((await call("disk", "PUT", alice, blob, {
		"if-match": etag,
		"x-unkernel-next-revision": "22222222-2222-4333-8444-555555555555",
	})).status, 412);

	// Chunked upload assembles slices (and supports retrying a partial slice) under one next-revision.
	const chunkDisk = exportDisk(5);
	const chunkBytes = await chunkDisk.bytes();
	const mid = Math.floor(chunkBytes.length / 2);
	const uploadId = "33333333-2222-4333-8444-555555555555";
	const chunkNextRev = "44444444-2222-4333-8444-555555555555";
	const part1 = await call("disk", "PUT", alice, new Blob([chunkBytes.subarray(0, mid)]), {
		"if-match": updated.headers.get("etag")!,
		"x-unkernel-next-revision": chunkNextRev,
		"x-unkernel-upload-id": uploadId,
		"x-unkernel-upload-offset": "0",
		"x-unkernel-upload-final": "0",
	});
	assert.equal(part1.status, 204);
	// Overwriting from an earlier offset truncates cleanly before appending the rest.
	const part2 = await call("disk", "PUT", alice, new Blob([chunkBytes.subarray(mid - 4)]), {
		"if-match": updated.headers.get("etag")!,
		"x-unkernel-next-revision": chunkNextRev,
		"x-unkernel-upload-id": uploadId,
		"x-unkernel-upload-offset": String(mid - 4),
		"x-unkernel-upload-final": "1",
	});
	assert.equal(part2.status, 204);
	assert.equal(part2.headers.get("etag"), `"${chunkNextRev}"`);
	assert.equal((await call("disk", "GET", other)).status, 204);

	const result = await call("admin", "GET", admin);
	assert.equal(result.status, 200);
	const { users } = await result.json() as { users: (AccountUser & { image: AccountImage | null })[] };
	const image = users.find(u => u.id === "alice")?.image;
	assert.ok(image);
	assert.equal(image.diskSize, 4 * 2 ** 30);
	assert.deepEqual(await readdir(join(root, "disks")), [image.name]);
	const restarted = new AccountStore(root);
	assert.equal(await restarted.initializeAdmin(undefined), true);
	assert.deepEqual(restarted.getImage(alice.user.key), image);
	restarted.db.close();

	assert.equal((await call("logout", "POST", alice)).status, 204);
	assert.equal((await call("disk", "GET", alice)).status, 401);
	const resumed = await session(await call("login", "POST", undefined, { id: "alice", password }), 200);
	const read = await call("disk", "GET", resumed);
	assert.equal(read.headers.get("etag"), part2.headers.get("etag"));
	assert.deepEqual(await read.bytes(), await exportDisk(5).bytes());

	const secondSession = await session(await call("login", "POST", undefined, { id: "alice", password }), 200);
	assert.equal((await call("password", "POST", resumed, { currentPassword: password, newPassword: changed })).status, 200);
	assert.equal((await call("disk", "GET", secondSession)).status, 401);
	assert.equal((await call("delete", "POST", resumed, { password })).status, 403);
	assert.equal((await call("delete", "POST", resumed, { password: changed })).status, 204);
	assert.equal((await call("disk", "GET", resumed)).status, 401);
	assert.equal((await call("login", "POST", undefined, { id: "alice", password: changed })).status, 401);
	assert.deepEqual(await readdir(join(root, "disks")), []);

	// UNKERNEL_ORIGIN stays authoritative. A forwarded scheme cannot widen it.
	const pinned = await accountApi(new Request("http://unkernel.kimws.com/api/accounts/login", {
		method: "POST",
		headers: { origin: "https://unkernel.kimws.com", "x-forwarded-proto": "https", "content-type": "application/json" },
		body: JSON.stringify({ id: "admin", password: changed }),
	}));
	assert.equal(pinned.status, 403);

	// Cloudflare Tunnel terminates TLS and forwards HTTP. The browser origin is
	// https on the same host, and X-Forwarded-Host must not choose that host.
	const savedOrigin = process.env.UNKERNEL_ORIGIN;
	delete process.env.UNKERNEL_ORIGIN;
	try {
		const login = (target: string, sent: string, extra?: Record<string, string>) => accountApi(new Request(target + "/api/accounts/login", {
			method: "POST",
			headers: { origin: sent, "content-type": "application/json", ...extra },
			body: JSON.stringify({ id: "admin", password: changed }),
		}));
		assert.equal((await login("http://unkernel.kimws.com", "https://evil.example", { "x-forwarded-proto": "https", "x-forwarded-host": "evil.example" })).status, 403);
		assert.equal((await login("http://127.0.0.1:8080", "https://unkernel.kimws.com", { "x-forwarded-proto": "https", "x-forwarded-host": "unkernel.kimws.com" })).status, 403);
		assert.equal((await login("http://unkernel.kimws.com", "https://unkernel.kimws.com")).status, 403);
		assert.equal((await login("http://unkernel.kimws.com", "https://unkernel.kimws.com", { "x-forwarded-proto": "http" })).status, 403);
		const proxied = await login("http://unkernel.kimws.com", "https://unkernel.kimws.com", { "x-forwarded-proto": "https, http" });
		assert.equal(proxied.status, 200);
		assert.match(proxied.headers.get("set-cookie") ?? "", /Secure/);
		const local = await login("http://127.0.0.1:8080", "http://127.0.0.1:8080");
		assert.equal(local.status, 200);
		assert.doesNotMatch(local.headers.get("set-cookie") ?? "", /Secure/);
	} finally {
		process.env.UNKERNEL_ORIGIN = savedOrigin;
	}
});
