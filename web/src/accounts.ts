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

export async function saveDisk(key: string, blob: Blob, revision: string): Promise<string> {
	const response = await request("disk", {
		method: "PUT",
		headers: { ...accountHeaders(key), "Content-Type": "application/gzip", "If-Match": revision },
		body: blob,
	});
	return diskRevision(response);
}
