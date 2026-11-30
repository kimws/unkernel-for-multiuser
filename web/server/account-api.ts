// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { clearStagedUpload, patchImage, putImage } from "./account-images.ts";
import { AccountError, AccountStore, SESSION_MAX_AGE, defaultAccountState } from "./account-store.ts";

const PREFIX = "/api/accounts/";
const COOKIE = "unkernel_session";
const JSON_LIMIT = 8192;
const headers = {
	"cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin", "x-content-type-options": "nosniff",
};
type Data = Record<string, unknown>;

const reply = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
	Response.json(data, { status, headers: { ...headers, ...extra } });
const empty = (extra: Record<string, string> = {}) => new Response(null, { status: 204, headers: { ...headers, ...extra } });
const tag = (revision: string) => ({ etag: `"${revision}"` });

let storePromise: Promise<AccountStore> | undefined;
let openStore: AccountStore | undefined;
function accounts() {
	return storePromise ??= (async () => {
		openStore ??= new AccountStore(defaultAccountState());
		if (!await openStore.initializeAdmin(process.env.UNKERNEL_ADMIN_PASSWORD)) {
			throw new AccountError(503, "Initialize the administrator account before starting the server.");
		}
		return openStore;
	})().catch(error => {
		storePromise = undefined;
		throw error;
	});
}

// One host[:port]. Not used to accept X-Forwarded-Host: a page can set that header.
const HOST_RE = /^(\[(?:[a-f0-9:.]+)\]|(?:[a-z0-9_-]+\.)*[a-z0-9_-]+|(?:\d{1,3}\.){3}\d{1,3})(:\d{1,5})?$/;

function configuredOrigin(): string | undefined {
	const configured = process.env.UNKERNEL_ORIGIN;
	if (!configured) return undefined;
	const parsed = new URL(configured);
	if (!/^https?:$/.test(parsed.protocol) || parsed.origin !== configured) {
		throw new Error("UNKERNEL_ORIGIN must be an HTTP(S) origin without a path or trailing slash.");
	}
	return parsed.origin;
}

// TLS ends at a reverse proxy (Cloudflare Tunnel forwards here over HTTP).
// The browser origin is then https on this request's own host. The scheme
// comes from X-Forwarded-Proto; the host is the one the server already used.
function proxyOrigin(url: URL, req: Request): string | undefined {
	if (url.protocol !== "http:") return undefined;
	const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
	if (proto !== "https") return undefined;
	const host = url.host.toLowerCase();
	if (!HOST_RE.test(host)) return undefined;
	const parsed = new URL(`https://${host}`);
	return parsed.hostname === url.hostname ? parsed.origin : undefined;
}

function allowedOrigin(url: URL, req: Request): string {
	const configured = configuredOrigin();
	if (configured) return configured;
	const forwarded = proxyOrigin(url, req);
	return forwarded && req.headers.get("origin") === forwarded ? forwarded : url.origin;
}

function cookie(req: Request): string | undefined {
	return req.headers.get("cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
}

function sessionCookie(origin: string, value = ""): Record<string, string> {
	return {
		"set-cookie": `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/api/accounts/; Max-Age=${value ? SESSION_MAX_AGE : 0}${origin.startsWith("https:") ? "; Secure" : ""}`,
	};
}

async function readJSON(req: Request): Promise<Data> {
	const type = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (type !== "application/json" || !req.body) throw new AccountError(415, "Send a JSON request.");
	if (Number(req.headers.get("content-length")) > JSON_LIMIT) throw new AccountError(413, "The request is too large.");
	const reader = req.body.getReader();
	const decoder = new TextDecoder();
	let length = 0, text = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.length;
			if (length > JSON_LIMIT) {
				await reader.cancel().catch(() => {});
				throw new AccountError(413, "The request is too large.");
			}
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
	} finally {
		reader.releaseLock();
	}
	let data: unknown;
	try { data = JSON.parse(text); }
	catch { throw new AccountError(400, "Invalid JSON."); }
	if (typeof data !== "object" || !data || Array.isArray(data)) throw new AccountError(400, "Invalid account details.");
	return data as Data;
}

function stringField(input: Data, name: string, min: number, max: number, trim = false): string {
	const raw = input[name];
	const value = typeof raw === "string" ? (trim ? raw.trim() : raw) : "";
	if (value.length < min || value.length > max) {
		throw new AccountError(400, `${name[0]!.toUpperCase()}${name.slice(1)} must have ${min}–${max} characters.`);
	}
	return value;
}

function userId(input: Data): string {
	const id = stringField(input, "id", 3, 32, true).toLowerCase();
	if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) {
		throw new AccountError(400, "Use letters, digits, underscores or hyphens for the ID, starting with a letter or digit.");
	}
	return id;
}

const loginFailures = new Map<string, { count: number; resetAt: number }>();
const LOGIN_LIMIT = 10;
const LOGIN_INTERVAL = 5 * 60 * 1000;

function loginAttempt(id: string): void {
	const now = Date.now();
	if (loginFailures.size >= 4096) {
		for (const [key, entry] of loginFailures) if (entry.resetAt <= now) loginFailures.delete(key);
		if (loginFailures.size >= 4096 && !loginFailures.has(id)) throw new AccountError(429, "Too many login requests. Try again shortly.");
	}
	let entry = loginFailures.get(id);
	if (!entry || entry.resetAt <= now) {
		entry = { count: 0, resetAt: now + LOGIN_INTERVAL };
		loginFailures.set(id, entry);
	}
	if (entry.count >= LOGIN_LIMIT) throw new AccountError(429, "Too many login attempts. Try again in a few minutes.");
	entry.count++;
}

const methods: Record<string, readonly string[]> = {
	session: ["GET"], signup: ["POST"], login: ["POST"], password: ["POST"], logout: ["POST"], delete: ["POST"],
	disk: ["GET", "PUT", "PATCH"], admin: ["GET"],
};

export function accountApi(req: Request, url = new URL(req.url)): Promise<Response> {
	return route(req, url).catch((error: unknown) => {
		if (error instanceof AccountError) return reply({ message: error.message }, error.status);
		console.error("[accounts]", error);
		return reply({ message: "The account service could not complete this request." }, 500);
	});
}

async function route(req: Request, url: URL): Promise<Response> {
	const action = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : "";
	const allowed = Object.hasOwn(methods, action) ? methods[action] : undefined;
	if (!allowed) return reply({ message: "Unknown account endpoint." }, 404);
	if (!allowed.includes(req.method)) return reply({ message: "Method not allowed." }, 405, { allow: allowed.join(", ") });
	const enabled = process.env.UNKERNEL_ACCOUNTS !== "0";
	if (!enabled) {
		return action === "session" ? reply({ enabled, user: null }) : reply({ message: "Accounts are disabled." }, 404);
	}
	const origin = allowedOrigin(url, req);
	if (req.method !== "GET" && req.headers.get("origin") !== origin) throw new AccountError(403, "Cross-origin request rejected.");

	const store = await accounts();
	const account = store.session(cookie(req));
	if (action === "session") return reply({ enabled, user: account?.user ?? null });
	if (action === "signup" || action === "login") {
		if (account) throw new AccountError(409, "Log out of the current account first.");
		const data = await readJSON(req);
		const id = userId(data);
		if (action === "login") {
			loginAttempt(id);
			const result = await store.login(id, stringField(data, "password", 1, 128));
			loginFailures.delete(id);
			return reply({ user: result.user }, 200, sessionCookie(origin, result.cookie));
		}
		const name = stringField(data, "name", 2, 80, true);
		const email = stringField(data, "email", 3, 254, true).toLowerCase();
		if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) throw new AccountError(400, "Enter a valid email address.");
		const result = await store.signup(id, name, email, stringField(data, "password", 10, 128));
		return reply({ user: result.user }, 201, sessionCookie(origin, result.cookie));
	}

	if (!account) throw new AccountError(401, "Sign in to continue.");
	if (req.headers.get("x-unkernel-account") !== account.user.key) {
		throw new AccountError(409, "The active account changed. Reload the page to continue.");
	}
	if (action === "logout") {
		await clearStagedUpload(account.user.key);
		store.logout(account);
		return empty(sessionCookie(origin));
	}
	if (action === "password") {
		const data = await readJSON(req);
		const user = await store.changePassword(account, stringField(data, "currentPassword", 1, 128), stringField(data, "newPassword", 10, 128));
		return reply({ user });
	}
	if (account.user.mustChangePassword) throw new AccountError(403, "Change the initial administrator password to continue.");
	if (action === "delete") {
		const data = await readJSON(req);
		await clearStagedUpload(account.user.key);
		await store.delete(account, stringField(data, "password", 1, 128));
		return empty(sessionCookie(origin));
	}
	if (action === "admin") {
		if (!account.user.admin) throw new AccountError(403, "Administrator access is required.");
		return reply({ users: store.listUsers() });
	}
	if (req.method === "PUT") {
		const image = await putImage(store, account, req);
		return empty(tag(image.revision));
	}
	if (req.method === "PATCH") {
		const image = await patchImage(store, account, req);
		return empty(tag(image.revision));
	}
	const result = store.openImage(account);
	if (!result) return empty(tag("0"));
	const { image, fd } = result;
	const stream = Readable.toWeb(createReadStream(image.name, { fd })) as ReadableStream<Uint8Array>;
	return new Response(stream, {
		headers: {
			...headers, ...tag(image.revision), "content-type": "application/gzip", "content-length": String(image.size),
			"content-disposition": "attachment; filename=kwdata.kwsparse.gz",
		},
	});
}
