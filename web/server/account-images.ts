// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { KWSPARSE_MAGIC } from "../../js/core/kwsparse.ts";
import { AccountError, type AccountStore, type SessionAccount } from "./account-store.ts";

const MiB = 2 ** 20;
const GiB = 2 ** 30;
const MAX_DISK_SIZE = 64 * GiB;
const MAX_EXPANDED_SIZE = 8 * GiB;
const BLOCK = 4096;
const HEADER_SIZE = 24;
const uploading = new Set<string>();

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

export async function putImage(store: AccountStore, account: SessionAccount, request: Request) {
	const key = account.user.key;
	const revision = /^"([a-f0-9-]{36}|0)"$/.exec(request.headers.get("if-match") ?? "")?.[1];
	if (!revision) throw new AccountError(428, "A data disk revision is required.");
	if ((store.getImage(key)?.revision ?? "0") !== revision) {
		throw new AccountError(412, "A newer version of the data disk is on the server. Sign in again to load it.");
	}
	if (request.headers.get("content-type") !== "application/gzip" || !request.body) throw badImage();
	const limit = uploadLimit();
	if (Number(request.headers.get("content-length")) > limit) throw new AccountError(413, "The data disk exceeds the server upload limit.");
	if (uploading.has(key)) throw new AccountError(409, "A save for this account is already in progress.");
	if (uploading.size >= 4) throw new AccountError(429, "The server is busy. Try again shortly.");
	const source = join(store.disks, `upload-${randomUUID()}.tmp`);
	uploading.add(key);
	try {
		let size = 0;
		const input = Readable.fromWeb(request.body as NodeReadableStream<Uint8Array>);
		await pipeline(input, async function* (chunks: AsyncIterable<Buffer>) {
			for await (const chunk of chunks) {
				size += chunk.length;
				if (size > limit) throw new AccountError(413, "The data disk exceeds the server upload limit.");
				yield chunk;
			}
		}, createWriteStream(source, { flags: "wx", mode: 0o600 }), { signal: request.signal });
		const diskSize = await inspect(source);
		const file = await open(source, "r+");
		try { await file.sync(); }
		finally { await file.close(); }
		return store.saveImage(account, revision, source, size, diskSize);
	} finally {
		try { await rm(source, { force: true }); }
		finally { uploading.delete(key); }
	}
}
