// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, createReadStream, createWriteStream } from "node:fs";
import { copyFile, link, open, rm, stat, truncate } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createGunzip, createGzip } from "node:zlib";
import { KWSPARSE_MAGIC, decodeKwsparseDelta, kwsparseHeader, type KwsparseDelta } from "../../js/core/kwsparse.ts";
import { AccountError, type AccountImage, type AccountStore, type SessionAccount } from "./account-store.ts";

const MiB = 2 ** 20;
const GiB = 2 ** 30;
const MAX_DISK_SIZE = 64 * GiB;
const MAX_EXPANDED_SIZE = 8 * GiB;
const BLOCK = 4096;
const HEADER_SIZE = 24;
const STAGED_TTL_MS = 15 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uploading = new Set<string>();

type UploadMode = "put" | "patch";

interface StagedUpload {
	id: string;
	mode: UploadMode;
	revision: string;
	nextRevision?: string;
	source: string;
	size: number;
	updatedAt: number;
}

const stagedUploads = new Map<string, StagedUpload>();

export async function clearStagedUpload(key: string): Promise<void> {
	const staged = stagedUploads.get(key);
	if (!staged) return;
	stagedUploads.delete(key);
	await rm(staged.source, { force: true }).catch(() => {});
}

async function sweepStagedUploads(now = Date.now()): Promise<void> {
	for (const [key, staged] of stagedUploads) {
		if (now - staged.updatedAt > STAGED_TTL_MS && !uploading.has(key)) {
			stagedUploads.delete(key);
			await rm(staged.source, { force: true }).catch(() => {});
		}
	}
}

function badImage(): AccountError {
	return new AccountError(400, "Upload a valid gzip-compressed unkernel data disk.");
}

function uploadLimit(): number {
	const mib = Number(process.env.UNKERNEL_DISK_LIMIT_MIB ?? "512");
	if (!Number.isInteger(mib) || mib < 1 || mib > 4096) throw new Error("Invalid UNKERNEL_DISK_LIMIT_MIB; expected 1–4096.");
	return mib * MiB;
}

/** Check all of the archive's indexes and length without expanding it in memory. */
async function inspect(source: string): Promise<number> {
	const inflater = createGunzip();
	const input = createReadStream(source);
	input.on("error", err => inflater.destroy(err));
	const image = input.pipe(inflater);
	const header = Buffer.alloc(HEADER_SIZE);
	const partialIndex = Buffer.alloc(8);
	let length = 0, diskSize = 0, indexBytes = 0, expected = 0, indexOffset = 0, previous = -1;
	try {
		for await (const chunk of image as AsyncIterable<Buffer>) {
			let data = chunk;
			const offset = length;
			length += data.length;
			if (length > MAX_EXPANDED_SIZE) throw new AccountError(413, "The expanded data disk exceeds the server limit.");
			if (offset < HEADER_SIZE) {
				const remaining = HEADER_SIZE - offset;
				data.copy(header, offset, 0, remaining);
				if (length < HEADER_SIZE) continue;
				if (header.toString("ascii", 0, 8) !== KWSPARSE_MAGIC || header.readUInt32LE(16) !== BLOCK) throw badImage();
				diskSize = Number(header.readBigUInt64LE(8));
				const blocks = header.readUInt32LE(20);
				if (diskSize <= 0 || diskSize > MAX_DISK_SIZE || diskSize % BLOCK || blocks > diskSize / BLOCK) throw badImage();
				indexBytes = 8 * blocks;
				expected = HEADER_SIZE + indexBytes + BLOCK * blocks;
				if (expected > MAX_EXPANDED_SIZE) throw new AccountError(413, "The expanded data disk exceeds the server limit.");
				data = data.subarray(remaining);
			}
			if (length > expected) throw badImage();
			for (let cursor = 0; indexBytes > 0 && cursor < data.length;) {
				const take = Math.min(8 - indexOffset, data.length - cursor);
				data.copy(partialIndex, indexOffset, cursor, cursor + take);
				indexOffset += take;
				indexBytes -= take;
				cursor += take;
				if (indexOffset < 8) continue;
				const index = Number(partialIndex.readBigUInt64LE(0));
				if (index <= previous || index >= diskSize / BLOCK) throw badImage();
				previous = index;
				indexOffset = 0;
			}
		}
	} catch (err) {
		if (err instanceof AccountError) throw err;
		const code = (err as NodeJS.ErrnoException).code;
		if (code?.startsWith("Z_")) throw badImage();
		throw err;
	} finally {
		input.destroy();
		inflater.destroy();
	}
	if (!expected || length !== expected) throw badImage();
	return diskSize;
}

async function streamToFile(request: Request, source: string, offset: number, limit: number): Promise<number> {
	let written = 0;
	const input = Readable.fromWeb(request.body as NodeReadableStream<Uint8Array>);
	const output = offset === 0
		? createWriteStream(source, { flags: "wx", mode: 0o600 })
		: createWriteStream(source, { flags: "r+", start: offset, mode: 0o600 });
	await pipeline(input, async function* (chunks: AsyncIterable<Buffer>) {
		for await (const chunk of chunks) {
			written += chunk.length;
			if (offset + written > limit) throw new AccountError(413, "The data disk exceeds the server upload limit.");
			yield chunk;
		}
	}, output, { signal: request.signal });
	return offset + written;
}

function badDelta(): AccountError {
	return new AccountError(400, "Upload a valid gzip-compressed unkernel data disk delta.");
}

async function readDelta(source: string): Promise<KwsparseDelta> {
	const inflater = createGunzip();
	const input = createReadStream(source);
	input.on("error", err => inflater.destroy(err));
	const stream = input.pipe(inflater);
	const chunks: Buffer[] = [];
	let length = 0;
	try {
		for await (const chunk of stream as AsyncIterable<Buffer>) {
			length += chunk.length;
			if (length > MAX_EXPANDED_SIZE) throw new AccountError(413, "The expanded data disk delta exceeds the server limit.");
			chunks.push(chunk);
		}
	} catch (err) {
		if (err instanceof AccountError) throw err;
		const code = (err as NodeJS.ErrnoException).code;
		if (code?.startsWith("Z_")) throw badDelta();
		throw err;
	} finally {
		input.destroy();
		inflater.destroy();
	}
	let delta: KwsparseDelta;
	try {
		delta = decodeKwsparseDelta(Buffer.concat(chunks, length));
	} catch {
		throw badDelta();
	}
	if (delta.blockSize !== BLOCK || delta.size > MAX_DISK_SIZE) throw badDelta();
	return delta;
}

class ExactReader {
	private readonly iter: AsyncIterator<Buffer>;
	private queue: Buffer[] = [];
	private queued = 0;
	private headOffset = 0;
	private done = false;

	constructor(stream: AsyncIterable<Buffer>) {
		this.iter = stream[Symbol.asyncIterator]();
	}

	async readExact(n: number): Promise<Buffer> {
		if (n === 0) return Buffer.alloc(0);
		while (this.queued < n) {
			const next = await this.iter.next();
			if (next.done) {
				this.done = true;
				throw badImage();
			}
			if (next.value.length > 0) {
				this.queue.push(next.value);
				this.queued += next.value.length;
			}
		}
		const first = this.queue[0]!;
		const avail = first.length - this.headOffset;
		if (avail >= n) {
			const slice = first.subarray(this.headOffset, this.headOffset + n);
			this.headOffset += n;
			this.queued -= n;
			if (this.headOffset === first.length) {
				this.queue.shift();
				this.headOffset = 0;
			}
			return slice;
		}
		const out = Buffer.allocUnsafe(n);
		let copied = 0;
		while (copied < n) {
			const cur = this.queue[0]!;
			const take = Math.min(cur.length - this.headOffset, n - copied);
			cur.copy(out, copied, this.headOffset, this.headOffset + take);
			copied += take;
			this.headOffset += take;
			this.queued -= take;
			if (this.headOffset === cur.length) {
				this.queue.shift();
				this.headOffset = 0;
			}
		}
		return out;
	}

	async expectEnd(): Promise<void> {
		if (this.queued > 0) throw badImage();
		if (this.done) return;
		for (;;) {
			const next = await this.iter.next();
			if (next.done) {
				this.done = true;
				return;
			}
			if (next.value.length > 0) throw badImage();
		}
	}
}

async function mergeDeltaToFile(fd: number, existingName: string, delta: KwsparseDelta, target: string): Promise<{ size: number; diskSize: number }> {
	const inflater = createGunzip();
	const input = createReadStream(existingName, { fd });
	input.on("error", err => inflater.destroy(err));
	const imageStream = input.pipe(inflater);
	const reader = new ExactReader(imageStream as AsyncIterable<Buffer>);

	const gzip = createGzip({ level: 1 });
	const output = createWriteStream(target, { flags: "wx", mode: 0o600 });
	const outDone = pipeline(gzip, output);
	// Prevent unhandled rejection if an error happens before we await outDone.
	outDone.catch(() => {});

	let outErr: unknown = null;
	gzip.on("error", err => { outErr ??= err; });
	output.on("error", err => { outErr ??= err; });

	const writeChunk = async (chunk: Uint8Array) => {
		if (outErr) throw outErr;
		if (!gzip.write(chunk)) {
			await Promise.race([once(gzip, "drain"), outDone]);
			if (outErr) throw outErr;
		}
	};

	try {
		const header = await reader.readExact(HEADER_SIZE);
		if (header.toString("ascii", 0, 8) !== KWSPARSE_MAGIC || header.readUInt32LE(16) !== BLOCK) throw badImage();
		const oldDiskSize = Number(header.readBigUInt64LE(8));
		const oldCount = header.readUInt32LE(20);
		if (oldDiskSize <= 0 || oldDiskSize > MAX_DISK_SIZE || oldDiskSize % BLOCK || oldCount > oldDiskSize / BLOCK) throw badImage();
		if (delta.size < oldDiskSize) throw badDelta();
		const newDiskSize = delta.size;

		const indexBuf = await reader.readExact(8 * oldCount);
		const oldIndices: number[] = new Array(oldCount);
		let prev = -1;
		for (let i = 0; i < oldCount; i++) {
			const idx = Number(indexBuf.readBigUInt64LE(8 * i));
			if (idx <= prev || idx >= oldDiskSize / BLOCK) throw badImage();
			oldIndices[i] = prev = idx;
		}

		const clearSet = new Set(delta.clearIndices);
		const setIndices = delta.setIndices;
		const newIndices: number[] = [];
		for (let i = 0, j = 0; i < oldCount || j < setIndices.length;) {
			if (j >= setIndices.length) {
				const ob = oldIndices[i++]!;
				if (!clearSet.has(ob)) newIndices.push(ob);
			} else if (i >= oldCount) {
				newIndices.push(setIndices[j++]!);
			} else {
				const ob = oldIndices[i]!;
				const sb = setIndices[j]!;
				if (ob < sb) {
					if (!clearSet.has(ob)) newIndices.push(ob);
					i++;
				} else if (sb < ob) {
					newIndices.push(sb);
					j++;
				} else {
					newIndices.push(sb);
					i++;
					j++;
				}
			}
		}

		const expanded = HEADER_SIZE + 8 * newIndices.length + BLOCK * newIndices.length;
		if (expanded > MAX_EXPANDED_SIZE) throw new AccountError(413, "The expanded data disk exceeds the server limit.");

		await writeChunk(kwsparseHeader(newDiskSize, BLOCK, newIndices));

		let j = 0;
		for (let i = 0; i < oldCount; i++) {
			const ob = oldIndices[i]!;
			while (j < setIndices.length && setIndices[j]! < ob) {
				await writeChunk(delta.block(j));
				j++;
			}
			const oldBlock = await reader.readExact(BLOCK);
			if (j < setIndices.length && setIndices[j]! === ob) {
				await writeChunk(delta.block(j));
				j++;
			} else if (!clearSet.has(ob)) {
				await writeChunk(oldBlock);
			}
		}
		while (j < setIndices.length) {
			await writeChunk(delta.block(j));
			j++;
		}

		await reader.expectEnd();
		gzip.end();
		await outDone;

		const file = await open(target, "r+");
		try { await file.sync(); }
		finally { await file.close(); }
		const info = await stat(target);
		return { size: info.size, diskSize: newDiskSize };
	} catch (err) {
		gzip.destroy();
		output.destroy();
		if (err instanceof AccountError) throw err;
		const code = (err as NodeJS.ErrnoException).code;
		if (code?.startsWith("Z_")) throw badImage();
		throw err;
	} finally {
		input.destroy();
		inflater.destroy();
	}
}

async function commitSource(store: AccountStore, account: SessionAccount, revision: string, source: string, size: number, nextRevision?: string): Promise<AccountImage> {
	const diskSize = await inspect(source);
	const file = await open(source, "r+");
	try { await file.sync(); }
	finally { await file.close(); }
	return store.saveImage(account, revision, source, size, diskSize, nextRevision);
}

async function commitDelta(store: AccountStore, account: SessionAccount, revision: string, deltaSource: string, nextRevision?: string): Promise<AccountImage> {
	const delta = await readDelta(deltaSource);
	const opened = store.openImage(account);
	if (!opened || opened.image.revision !== revision) {
		if (opened) closeSync(opened.fd);
		throw new AccountError(412, "A newer version of the data disk is on the server. Sign in again to load it.");
	}
	if (delta.size < opened.image.diskSize) {
		closeSync(opened.fd);
		throw badDelta();
	}
	const mergedSource = join(store.disks, `merge-${randomUUID()}.tmp`);
	try {
		if (delta.setIndices.length === 0 && delta.clearIndices.length === 0 && delta.size === opened.image.diskSize) {
			closeSync(opened.fd);
			const existingPath = join(store.disks, opened.image.name);
			try { await link(existingPath, mergedSource); }
			catch { await copyFile(existingPath, mergedSource); }
			return store.saveImage(account, revision, mergedSource, opened.image.size, opened.image.diskSize, nextRevision);
		}
		const { size, diskSize } = await mergeDeltaToFile(opened.fd, opened.image.name, delta, mergedSource);
		return store.saveImage(account, revision, mergedSource, size, diskSize, nextRevision);
	} finally {
		await rm(mergedSource, { force: true }).catch(() => {});
	}
}

async function receiveUpload(
	mode: UploadMode,
	store: AccountStore,
	account: SessionAccount,
	request: Request,
): Promise<{ revision: string }> {
	await sweepStagedUploads();
	const key = account.user.key;
	const revision = /^"([a-f0-9-]{36}|0)"$/.exec(request.headers.get("if-match") ?? "")?.[1];
	if (!revision) throw new AccountError(428, "A data disk revision is required.");
	const nextHeader = request.headers.get("x-unkernel-next-revision");
	const nextRevision = nextHeader === null ? undefined : nextHeader.trim().toLowerCase();
	if (nextRevision !== undefined && (!UUID_RE.test(nextRevision) || nextRevision === revision)) {
		throw new AccountError(400, "Invalid next disk revision.");
	}
	const existing = store.getImage(key);
	if (nextRevision && existing?.revision === nextRevision) {
		void request.body?.cancel().catch(() => {});
		await clearStagedUpload(key);
		return existing;
	}
	if ((existing?.revision ?? "0") !== revision) {
		await clearStagedUpload(key);
		throw new AccountError(412, "A newer version of the data disk is on the server. Sign in again to load it.");
	}
	if (mode === "patch" && (!existing || revision === "0")) {
		throw new AccountError(412, "Upload a full data disk before sending incremental updates.");
	}
	if (request.headers.get("content-type") !== "application/gzip" || !request.body) {
		throw mode === "patch" ? badDelta() : badImage();
	}
	const limit = uploadLimit();
	if (Number(request.headers.get("content-length")) > limit) throw new AccountError(413, "The data disk exceeds the server upload limit.");
	const uploadId = request.headers.get("x-unkernel-upload-id")?.trim().toLowerCase();
	const offsetHeader = request.headers.get("x-unkernel-upload-offset");
	const finalHeader = request.headers.get("x-unkernel-upload-final");
	const chunked = uploadId !== undefined || offsetHeader !== null || finalHeader !== null;
	let offset = 0;
	let isFinal = true;
	if (chunked) {
		if (!uploadId || !UUID_RE.test(uploadId) || !offsetHeader || !/^\d+$/.test(offsetHeader) || (finalHeader !== "0" && finalHeader !== "1")) {
			throw new AccountError(400, "Invalid chunked upload headers.");
		}
		offset = Number(offsetHeader);
		if (!Number.isSafeInteger(offset) || offset < 0 || offset > limit) throw mode === "patch" ? badDelta() : badImage();
		isFinal = finalHeader === "1";
	}
	if (uploading.has(key)) throw new AccountError(409, "A save for this account is already in progress.");
	if (uploading.size >= 4) throw new AccountError(429, "The server is busy. Try again shortly.");

	const commit = (source: string, size: number) =>
		mode === "patch"
			? commitDelta(store, account, revision, source, nextRevision)
			: commitSource(store, account, revision, source, size, nextRevision);

	uploading.add(key);
	try {
		if (!chunked) {
			await clearStagedUpload(key);
			const source = join(store.disks, `upload-${randomUUID()}.tmp`);
			try {
				const size = await streamToFile(request, source, 0, limit);
				return await commit(source, size);
			} finally {
				await rm(source, { force: true });
			}
		}

		if (offset === 0) {
			await clearStagedUpload(key);
			const source = join(store.disks, `upload-${randomUUID()}.tmp`);
			let keep = false;
			try {
				const size = await streamToFile(request, source, 0, limit);
				if (!isFinal) {
					stagedUploads.set(key, { id: uploadId!, mode, revision, nextRevision, source, size, updatedAt: Date.now() });
					keep = true;
					return { revision };
				}
				return await commit(source, size);
			} finally {
				if (!keep) await rm(source, { force: true });
			}
		}

		const staged = stagedUploads.get(key);
		if (!staged || staged.mode !== mode || staged.id !== uploadId || staged.revision !== revision || staged.nextRevision !== nextRevision) {
			throw new AccountError(409, "The chunked upload session expired. Retry saving.");
		}
		if (offset > staged.size) throw mode === "patch" ? badDelta() : badImage();
		if (offset < staged.size) await truncate(staged.source, offset);
		const size = await streamToFile(request, staged.source, offset, limit);
		staged.size = size;
		staged.updatedAt = Date.now();
		if (!isFinal) return { revision };
		stagedUploads.delete(key);
		try {
			return await commit(staged.source, size);
		} finally {
			await rm(staged.source, { force: true });
		}
	} finally {
		uploading.delete(key);
	}
}

export function putImage(store: AccountStore, account: SessionAccount, request: Request): Promise<{ revision: string }> {
	return receiveUpload("put", store, account, request);
}

export function patchImage(store: AccountStore, account: SessionAccount, request: Request): Promise<{ revision: string }> {
	return receiveUpload("patch", store, account, request);
}
