// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors

const BASE = "/api/accounts/";

export interface AccountUser {
	key: string;
	id: string;
	name: string;
	email: string;
	admin: boolean;
	mustChangePassword: boolean;
}

export interface AccountSession {
	user: AccountUser | null;
	enabled: boolean;
}

export interface AccountImage {
	name: string;
	size: number;
	diskSize: number;
	updatedAt: string;
	revision: string;
}

export interface AdminAccount extends AccountUser {
	image: AccountImage | null;
}

export class AccountError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "AccountError";
		this.status = status;
	}
}

async function request(path: string, options?: RequestInit): Promise<Response> {
	const response = await fetch(BASE + path, {
		...options,
		cache: "no-store",
		credentials: "same-origin",
		redirect: "error",
	});
	if (response.ok) return response;
	const body = await response.json().catch(() => null) as { message?: unknown } | null;
	const message = typeof body?.message === "string" ? body.message : `Account request failed (HTTP ${response.status}).`;
	throw new AccountError(response.status, message);
}

function accountHeaders(key: string): Record<string, string> {
	return { "X-Unkernel-Account": key };
}

function post(path: string, payload?: object, key?: string): Promise<Response> {
	const headers = new Headers(key ? accountHeaders(key) : undefined);
	if (payload) headers.set("Content-Type", "application/json");
	return request(path, { method: "POST", headers, body: payload ? JSON.stringify(payload) : undefined });
}

export async function loadAccount(): Promise<AccountSession> {
	const response = await request("session");
	return response.json() as Promise<AccountSession>;
}

export async function signUp(fields: { name: string; id: string; email: string; password: string }): Promise<void> {
	await post("signup", fields);
}

export async function signIn(id: string, password: string): Promise<void> {
	await post("login", { id, password });
}

export async function changePassword(key: string, currentPassword: string, newPassword: string): Promise<void> {
	await post("password", { currentPassword, newPassword }, key);
}

export async function signOut(key: string): Promise<void> {
	await post("logout", undefined, key);
}

export async function deleteAccount(key: string, password: string): Promise<void> {
	await post("delete", { password }, key);
}

export async function listAccounts(key: string): Promise<AdminAccount[]> {
	const response = await request("admin", { headers: accountHeaders(key) });
	const { users } = await response.json() as { users: AdminAccount[] };
	return users;
}

function diskRevision(response: Response): string {
	const revision = response.headers.get("ETag");
	if (!revision) throw new Error("The server response is missing the disk revision.");
	return revision;
}

export async function getDisk(key: string): Promise<{ blob: Blob | null; revision: string }> {
	const response = await request("disk", { headers: accountHeaders(key) });
	const revision = diskRevision(response);
	return { blob: response.status === 204 ? null : await response.blob(), revision };
}

const DISK_CHUNK_BYTES = 24 * 1024 * 1024;
const RETRY_DELAYS_MS = [600, 1500, 3000];

/** RFC 4122 v4 UUID without requiring a secure context (plain HTTP LAN works too). */
export function newDiskRevisionId(): string {
	const b = crypto.getRandomValues(new Uint8Array(16));
	b[6] = (b[6]! & 0x0f) | 0x40;
	b[8] = (b[8]! & 0x3f) | 0x80;
	const h = Array.from(b, (x) => x.toString(16).padStart(2, "0"));
	return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h.slice(6, 8).join("")}-${h.slice(8, 10).join("")}-${h.slice(10).join("")}`;
}

function isTransientUploadError(err: unknown): boolean {
	if (err instanceof AccountError) {
		if (err.status === 429 || err.status === 502 || err.status === 503 || err.status === 504) return true;
		if (err.status === 409 && /in progress|expired/i.test(err.message)) return true;
		return false;
	}
	return err instanceof TypeError;
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function putDiskWithXhr(
	method: "PUT" | "PATCH",
	url: string,
	headers: Record<string, string>,
	body: Blob,
	signal?: AbortSignal,
	onUploadBytes?: (loaded: number) => void,
	onUploadDone?: () => void,
): Promise<{ status: number; etag: string | null }> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
			return;
		}
		const xhr = new XMLHttpRequest();
		const cleanup = () => signal?.removeEventListener("abort", onAbort);
		const onAbort = () => {
			xhr.abort();
			reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		xhr.open(method, url);
		xhr.responseType = "text";
		for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
		if (onUploadBytes) {
			xhr.upload.onprogress = (e) => {
				if (e.lengthComputable || e.loaded > 0) onUploadBytes(Math.min(e.loaded, body.size));
			};
		}
		if (onUploadDone) {
			xhr.upload.onload = () => {
				onUploadBytes?.(body.size);
				onUploadDone();
			};
		}
		xhr.onload = () => {
			cleanup();
			if (xhr.status >= 200 && xhr.status < 300) {
				resolve({ status: xhr.status, etag: xhr.getResponseHeader("ETag") });
				return;
			}
			let message = `Account request failed (HTTP ${xhr.status}).`;
			try {
				const parsed = JSON.parse(xhr.responseText) as { message?: unknown } | null;
				if (typeof parsed?.message === "string") message = parsed.message;
			} catch {}
			reject(new AccountError(xhr.status, message));
		};
		xhr.onerror = () => {
			cleanup();
			reject(new TypeError("Network error while uploading disk image."));
		};
		xhr.onabort = () => {
			cleanup();
			reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
		};
		xhr.send(body);
	});
}

async function putDiskSlice(
	method: "PUT" | "PATCH",
	key: string,
	body: Blob,
	revision: string,
	nextRevision: string,
	signal?: AbortSignal,
	chunk?: { id: string; offset: number; final: boolean },
	onUploadBytes?: (loaded: number) => void,
	onUploadDone?: () => void,
): Promise<string> {
	const headers: Record<string, string> = {
		...accountHeaders(key),
		"Content-Type": "application/gzip",
		"If-Match": revision,
		"X-Unkernel-Next-Revision": nextRevision,
	};
	if (chunk) {
		headers["X-Unkernel-Upload-Id"] = chunk.id;
		headers["X-Unkernel-Upload-Offset"] = String(chunk.offset);
		headers["X-Unkernel-Upload-Final"] = chunk.final ? "1" : "0";
	}
	for (let attempt = 0; ; attempt++) {
		try {
			if (typeof XMLHttpRequest === "function" && (onUploadBytes || onUploadDone)) {
				const res = await putDiskWithXhr(method, BASE + "disk", headers, body, signal, onUploadBytes, onUploadDone);
				if (!res.etag) throw new Error("The server response is missing the disk revision.");
				return res.etag;
			}
			const response = await request("disk", { method, headers, body, signal });
			return diskRevision(response);
		} catch (err) {
			if (signal?.aborted || attempt >= RETRY_DELAYS_MS.length || !isTransientUploadError(err)) throw err;
			// A chunked session that expired (e.g. server restarted) must restart from offset 0.
			if (chunk && chunk.offset > 0 && err instanceof AccountError && err.status === 409 && /expired/i.test(err.message)) {
				throw err;
			}
			await waitMs(RETRY_DELAYS_MS[attempt]!, signal);
		}
	}
}

export interface SaveDiskOptions {
	method?: "PUT" | "PATCH";
	nextRevision?: string;
	signal?: AbortSignal;
	onProgress?: (sentBytes: number, totalBytes: number) => void;
	onVerifying?: () => void;
}

export type AccountProgress = string | {
	label: string;
	/** 0..1 for determinate progress, null for an active indeterminate bar. */
	progress?: number | null;
};

export async function saveDisk(key: string, blob: Blob, revision: string, options: SaveDiskOptions = {}): Promise<string> {
	const currentId = /^"([a-f0-9-]{36}|0)"$/.exec(revision)?.[1];
	let nextRevision = options.nextRevision ?? newDiskRevisionId();
	if (nextRevision === currentId) nextRevision = newDiskRevisionId();
	const method = options.method ?? "PUT";
	const { signal, onProgress, onVerifying } = options;
	onProgress?.(0, blob.size);
	if (blob.size <= DISK_CHUNK_BYTES) {
		const etag = await putDiskSlice(
			method, key, blob, revision, nextRevision, signal, undefined,
			onProgress ? (loaded) => onProgress(loaded, blob.size) : undefined,
			onVerifying,
		);
		onProgress?.(blob.size, blob.size);
		return etag;
	}
	for (let restart = 0; ; restart++) {
		const uploadId = newDiskRevisionId();
		try {
			let lastRevision = revision;
			for (let offset = 0; offset < blob.size; offset += DISK_CHUNK_BYTES) {
				const end = Math.min(offset + DISK_CHUNK_BYTES, blob.size);
				const final = end >= blob.size;
				lastRevision = await putDiskSlice(
					method, key, blob.slice(offset, end, "application/gzip"), revision, nextRevision, signal,
					{ id: uploadId, offset, final },
					onProgress ? (loaded) => onProgress(Math.min(offset + loaded, end), blob.size) : undefined,
					final ? onVerifying : undefined,
				);
				onProgress?.(end, blob.size);
			}
			return lastRevision;
		} catch (err) {
			if (restart < 2 && err instanceof AccountError && err.status === 409 && /expired/i.test(err.message)) {
				await waitMs(600, signal);
				continue;
			}
			throw err;
		}
	}
}
