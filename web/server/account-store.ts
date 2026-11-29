// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const SESSION_TTL = 7 * 24 * 60 * 60;
const derive = promisify(scrypt) as (password: string, salt: string, length: number, opts: { N: number; maxmem: number }) => Promise<Buffer>;
const scryptOptions = { N: 2 ** 16, maxmem: 96 * 1024 * 1024 };
const dummyVerifier = "empty-account-" + "0".repeat(32) + "." + "0".repeat(128);
let activePasswordHashes = 0;

export const SESSION_MAX_AGE = SESSION_TTL;

export class AccountError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export interface AccountUser {
	key: string;
	id: string;
	name: string;
	email: string;
	admin: boolean;
	mustChangePassword: boolean;
}

export interface AccountImage {
	name: string;
	size: number;
	diskSize: number;
	updatedAt: string;
	revision: string;
}

interface AccountRow {
	key: string;
	id: string;
	name: string;
	email: string;
	admin: number;
	must_change: number;
	password: string;
}

interface DiskRow {
	revision: string;
	size: number;
	disk_size: number;
	updated_at: string;
}

export interface SessionAccount {
	user: AccountUser;
	token: string;
}

const encode = (bytes: Buffer) => bytes.toString("hex");
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const randomToken = () => randomBytes(32).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);

async function passwordKey(password: string, salt: string): Promise<Buffer> {
	if (activePasswordHashes >= 4) throw new AccountError(429, "The server is busy. Try again shortly.");
	activePasswordHashes++;
	try { return await derive(password, salt, 64, scryptOptions); }
	finally { activePasswordHashes--; }
}

async function passwordHash(password: string): Promise<string> {
	const salt = encode(randomBytes(24));
	return salt + "." + encode(await passwordKey(password, salt));
}

async function passwordMatches(password: string, verifier: string): Promise<boolean> {
	const [salt, hash] = verifier.split(".");
	return timingSafeEqual(await passwordKey(password, salt!), Buffer.from(hash!, "hex"));
}

function user(row: AccountRow): AccountUser {
	const { key, id, name, email, admin, must_change } = row;
	return { key, id, name, email, admin: admin === 1, mustChangePassword: must_change === 1 };
}

function imageInfo(key: string, row: DiskRow): AccountImage {
	return {
		name: `${key}.${row.revision}.kwsparse.gz`, size: row.size, diskSize: row.disk_size,
		updatedAt: row.updated_at, revision: row.revision,
	};
}

export const defaultAccountState = () => resolve(
	process.env.UNKERNEL_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "unkernel-multiuser"),
);

export class AccountStore {
	readonly disks: string;
	readonly db: DatabaseSync;

	constructor(root: string) {
		this.disks = join(root, "disks");
		// The account database and user uploads are never in the web root.
		mkdirSync(root, { recursive: true, mode: 0o700 });
		if (statSync(root).mode & 0o077) throw new Error("Use a private state directory with permissions 0700.");
		mkdirSync(this.disks, { recursive: true, mode: 0o700 });
		chmodSync(this.disks, 0o700);
		const database = join(root, "accounts.sqlite");
		closeSync(openSync(database, "a", 0o600));
		chmodSync(database, 0o600);
		this.db = new DatabaseSync(database, { enableForeignKeyConstraints: true });
		this.db.exec(`
			PRAGMA busy_timeout = 5000;
			PRAGMA synchronous = FULL;
			CREATE TABLE IF NOT EXISTS users (
				key TEXT PRIMARY KEY,
				id TEXT UNIQUE NOT NULL,
				name TEXT NOT NULL,
				email TEXT COLLATE NOCASE UNIQUE NOT NULL,
				password TEXT NOT NULL,
				admin INTEGER NOT NULL DEFAULT 0,
				must_change INTEGER NOT NULL DEFAULT 0
			) STRICT;
			CREATE TABLE IF NOT EXISTS sessions (
				token TEXT PRIMARY KEY,
				user_key TEXT NOT NULL REFERENCES users(key) ON DELETE CASCADE,
				expires INTEGER NOT NULL
			) STRICT;
			CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_key);
			CREATE TABLE IF NOT EXISTS images (
				user_key TEXT PRIMARY KEY REFERENCES users(key) ON DELETE CASCADE,
				revision TEXT NOT NULL,
				size INTEGER NOT NULL,
				disk_size INTEGER NOT NULL,
				updated_at TEXT NOT NULL
			) STRICT;
		`);
		this.transaction(() => {
			// A crash after publishing metadata can leave the previous revision,
			// and a crash before commit can leave the new unpublished file.
			const active = new Set(this.db.prepare("SELECT user_key || '.' || revision || '.kwsparse.gz' AS name FROM images")
				.all().map(row => row.name));
			for (const name of readdirSync(this.disks)) {
				const path = join(this.disks, name);
				const orphan = /^[a-f0-9-]{36}\.[a-f0-9-]{36}\.kwsparse\.gz$/.test(name) && !active.has(name);
				const abandoned = /^upload-[a-f0-9-]{36}\.tmp$/.test(name) && Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 3600000;
				if (orphan || abandoned) rmSync(path, { force: true });
			}
		});
	}

	private transaction<T>(operation: () => T): T {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = operation();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	async initializeAdmin(secret: string | undefined): Promise<boolean> {
		if (this.findUser("admin")) return true;
		if (!secret) return false;
		if (secret.length < 8 || secret.length > 128) throw new AccountError(400, "The initial administrator password must have 8–128 characters.");
		const password = await passwordHash(secret);
		this.db.prepare(`INSERT INTO users (key, id, name, email, password, admin, must_change)
			VALUES (?, 'admin', 'Administrator', 'admin@localhost', ?, 1, 1) ON CONFLICT(id) DO NOTHING`)
			.run(randomUUID(), password);
		return true;
	}

	private findUser(id: string): AccountRow | undefined {
		return this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as AccountRow | undefined;
	}

	private newSession(row: AccountRow): { user: AccountUser; cookie: string } {
		const cookie = randomToken();
		this.db.prepare("DELETE FROM sessions WHERE expires <= ?").run(seconds());
		this.db.prepare("INSERT INTO sessions (token, user_key, expires) VALUES (?, ?, ?)")
			.run(hashToken(cookie), row.key, seconds() + SESSION_TTL);
		return { user: user(row), cookie };
	}

	async signup(id: string, name: string, email: string, secret: string) {
		// Check cheaply before hashing, then recheck inside the commit.
		if (this.conflicts(id, email)) throw new AccountError(409, "This ID or email address is already registered.");
		const password = await passwordHash(secret);
		return this.transaction(() => {
			if (this.conflicts(id, email)) throw new AccountError(409, "This ID or email address is already registered.");
			const key = randomUUID();
			this.db.prepare("INSERT INTO users (key, id, name, email, password) VALUES (?, ?, ?, ?, ?)").run(key, id, name, email, password);
			return this.newSession(this.findUser(id)!);
		});
	}

	private conflicts(id: string, email: string): boolean {
		return id === "admin" || !!this.db.prepare("SELECT 1 FROM users WHERE id = ? OR email = ?").get(id, email);
	}

	async login(id: string, secret: string) {
		const row = this.findUser(id);
		if (!await passwordMatches(secret, row?.password ?? dummyVerifier) || !row) {
			throw new AccountError(401, "Invalid user ID or password.");
		}
		return this.transaction(() => {
			const current = this.findUser(id);
			if (current?.key !== row.key || current.password !== row.password) throw new AccountError(401, "Invalid user ID or password.");
			return this.newSession(current);
		});
	}

	session(cookie: string | undefined): SessionAccount | null {
		if (!cookie || !/^[A-Za-z0-9_-]{43}$/.test(cookie)) return null;
		const token = hashToken(cookie);
		const row = this.sessionUser(token);
		return row ? { user: user(row), token } : null;
	}

	private sessionUser(token: string): AccountRow | undefined {
		return this.db.prepare("SELECT users.* FROM users JOIN sessions ON users.key = sessions.user_key WHERE sessions.token = ? AND expires > ?")
			.get(token, seconds()) as unknown as AccountRow | undefined;
	}

	private checkSession(account: SessionAccount): AccountRow {
		const row = this.sessionUser(account.token);
		if (!row || row.key !== account.user.key) throw new AccountError(401, "Sign in again to continue.");
		return row;
	}

	logout(account: SessionAccount) {
		this.db.prepare("DELETE FROM sessions WHERE token = ?").run(account.token);
	}

	async changePassword(account: SessionAccount, current: string, replacement: string) {
		const row = this.checkSession(account);
		if (!await passwordMatches(current, row.password)) throw new AccountError(403, "The current password is incorrect.");
		if (current === replacement) throw new AccountError(400, "Choose a different password.");
		const password = await passwordHash(replacement);
		return this.transaction(() => {
			if (this.checkSession(account).password !== row.password) throw new AccountError(409, "The password changed. Try again.");
			this.db.prepare("UPDATE users SET password = ?, must_change = 0 WHERE key = ?").run(password, row.key);
			this.db.prepare("DELETE FROM sessions WHERE user_key = ? AND token <> ?").run(row.key, account.token);
			return user(this.findUser(row.id)!);
		});
	}

	async delete(account: SessionAccount, secret: string) {
		const row = this.checkSession(account);
		if (row.admin) throw new AccountError(403, "The built-in administrator account cannot be deleted.");
		if (!await passwordMatches(secret, row.password)) throw new AccountError(403, "The current password is incorrect.");
		const previous = this.transaction(() => {
			if (this.checkSession(account).password !== row.password) throw new AccountError(409, "The password changed. Try again.");
			const previous = this.getImage(row.key);
			this.db.prepare("DELETE FROM users WHERE key = ?").run(row.key);
			return previous;
		});
		if (previous) this.removeImage(previous.name);
	}

	getImage(key: string): AccountImage | null {
		const row = this.db.prepare("SELECT revision, size, disk_size, updated_at FROM images WHERE user_key = ?").get(key) as unknown as DiskRow | undefined;
		return row ? imageInfo(key, row) : null;
	}

	openImage(account: SessionAccount) {
		// Open the revision under the same lock as replacements/deletions so
		// the stream keeps its exact revision even if a writer removes its name.
		return this.transaction(() => {
			const image = this.getImage(this.checkSession(account).key);
			return image ? { image, fd: openSync(join(this.disks, image.name), "r") } : null;
		});
	}

	saveImage(account: SessionAccount, previousRevision: string, source: string, size: number, diskSize: number, nextRevision?: string): AccountImage {
		const key = account.user.key;
		const result = this.transaction(() => {
			this.checkSession(account);
			const previous = this.getImage(key);
			if (nextRevision && previous?.revision === nextRevision) {
				return { previous: null, image: previous };
			}
			if ((previous?.revision ?? "0") !== previousRevision) {
				throw new AccountError(412, "A newer version of the data disk is on the server. Sign in again to load it.");
			}
			const revision = nextRevision || randomUUID();
			const row = { revision, size, disk_size: diskSize, updated_at: new Date().toISOString() };
			const image = imageInfo(key, row);
			renameSync(source, join(this.disks, image.name));
			this.db.prepare(`INSERT INTO images (user_key, revision, size, disk_size, updated_at) VALUES (?, ?, ?, ?, ?)
				ON CONFLICT(user_key) DO UPDATE SET revision = excluded.revision, size = excluded.size,
				disk_size = excluded.disk_size, updated_at = excluded.updated_at`).run(key, revision, size, diskSize, row.updated_at);
			return { previous, image };
		});
		if (result.previous) this.removeImage(result.previous.name);
		return result.image;
	}

	private removeImage(name: string) {
		// On a process failure the constructor sweeps files with no live row.
		rmSync(join(this.disks, name), { force: true });
	}

	listUsers(): Array<AccountUser & { image: AccountImage | null }> {
		return this.db.prepare(`SELECT users.key, id, name, email, admin, must_change,
			revision, size, disk_size, updated_at FROM users LEFT JOIN images ON users.key = images.user_key ORDER BY id`)
			.all().map(row => {
				const account = row as unknown as AccountRow & DiskRow;
				return { ...user(account), image: account.revision ? imageInfo(account.key, account) : null };
			});
	}
}
