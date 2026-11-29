// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 unkernel contributors
// A same-origin Wisp v1 TCP proxy (js/core/net-wisp.ts). The public proxy
// accepts only its own page origins, so a server started here carries the
// guest's TCP itself. apt then reaches deb.debian.org, whose archive
// accepts the encoded names the CORS mirror rejects.

import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { connect, isIP } from "node:net";

const CREDIT = 64;
const MAX_FRAME = 64 * 1024;

function packet(type, id, payload = Buffer.alloc(0)) {
	const b = Buffer.alloc(5 + payload.length);
	b[0] = type;
	b.writeUInt32LE(id >>> 0, 1);
	if (payload.length) b.set(payload, 5);
	return b;
}

function credit() {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(CREDIT, 0);
	return b;
}

/** Loopback and link-local targets are refused. Tests opt in with UNKERNEL_WISP_ALLOW_LOOPBACK=1. */
export function wispBlocked(address) {
	if (process.env.UNKERNEL_WISP_ALLOW_LOOPBACK === "1") return false;
	if (address === "::" || address === "::1") return true;
	if (isIP(address) === 6) return address.toLowerCase().startsWith("fe80:");
	if (isIP(address) !== 4) return true;
	const [a, b] = address.split(".").map(Number);
	return a === 0 || a === 127 || (a === 169 && b === 254);
}

/**
 * Answer a Wisp WebSocket upgrade. Returns false when the request is not
 * for /wisp/, and the caller should keep its own upgrade handling.
 */
export function handleWispUpgrade(req, socket, head) {
	const path = (req.url ?? "/").split("?")[0];
	if (path !== "/wisp" && path !== "/wisp/") return false;
	const key = req.headers["sec-websocket-key"];
	if (!key || String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
		socket.destroy();
		return true;
	}
	const accept = createHash("sha1").update(String(key) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
	socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
		`Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
	socket.setNoDelay?.(true);
	const streams = new Map();
	let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
	let frags = [];
	let closed = false;

	const frame = (op, payload) => {
		if (closed) return;
		const n = payload.length;
		const h = n < 126 ? Buffer.from([0x80 | op, n])
			: n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255])
			: Buffer.of(0x80 | op, 127, 0, 0, 0, 0, (n / 2 ** 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
		socket.write(h);
		if (n) socket.write(payload);
	};
	const send = (type, id, payload) => frame(2, packet(type, id, payload));
	const endStream = (id, reason) => {
		const st = streams.get(id);
		if (!st || st.done) return;
		st.done = true;
		streams.delete(id);
		st.sock?.destroy();
		send(0x04, id, Buffer.of(reason));
	};

	const openTcp = async (id, host, port, st) => {
		let found = [];
		try {
			found = await lookup(host, { all: true, verbatim: true });
		} catch { /* the name did not resolve */ }
		if (st.done) return;
		const address = (found.find((a) => a.family === 4 && !wispBlocked(a.address)) ?? found.find((a) => !wispBlocked(a.address)))?.address;
		if (!address) return endStream(id, found.length ? 0x48 : 0x42);
		const sock = connect({ host: address, port });
		st.sock = sock;
		sock.setNoDelay(true);
		sock.setTimeout(20000, () => endStream(id, 0x43));
		sock.on("connect", () => {
			sock.setTimeout(0);
			st.connected = true;
			for (const q of st.early.splice(0)) sock.write(q);
		});
		sock.on("data", (chunk) => {
			let off = 0;
			while (off < chunk.length) {
				const n = Math.min(MAX_FRAME, chunk.length - off);
				send(0x02, id, chunk.subarray(off, off + n));
				off += n;
			}
			if (socket.writableLength > 1 << 20) sock.pause();
		});
		sock.on("end", () => endStream(id, 0x02));
		sock.on("error", () => endStream(id, 0x44));
	};
	socket.on("drain", () => { for (const st of streams.values()) st.sock?.resume(); });

	const onMessage = (msg) => {
		if (msg.length < 5) return;
		const id = msg.readUInt32LE(1);
		if (msg[0] === 0x01) {
			if (msg.length < 8) return send(0x04, id, Buffer.of(0x41));
			const kind = msg[5], port = msg.readUInt16LE(6), host = msg.subarray(8).toString();
			if (kind !== 1 || !host || !port) return send(0x04, id, Buffer.of(0x48));
			const st = { sock: null, connected: false, early: [], done: false };
			streams.set(id, st);
			void openTcp(id, host, port, st);
			return;
		}
		const st = streams.get(id);
		if (!st) return;
		if (msg[0] === 0x02) {
			const data = msg.subarray(5);
			if (st.connected && st.sock?.writable) st.sock.write(data);
			else st.early.push(Buffer.from(data));
			send(0x03, id, credit());
		} else if (msg[0] === 0x04) {
			st.done = true;
			streams.delete(id);
			st.sock?.end();
		}
	};

	socket.on("data", (chunk) => {
		buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
		while (buf.length >= 2 && !closed) {
			const fin = buf[0] & 0x80, op = buf[0] & 15;
			let len = buf[1] & 127, off = 2;
			if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
			else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
			if (buf.length < off + 4 + len) return;
			const mask = buf.subarray(off, off + 4);
			const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
			for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
			buf = buf.subarray(off + 4 + len);
			if (op === 8) { socket.end(); return; }
			if (op === 9) { frame(10, payload); continue; }
			if (op === 10) continue;
			if (op !== 0) frags = [];
			frags.push(payload);
			if (fin) {
				const msg = frags.length === 1 ? frags[0] : Buffer.concat(frags);
				frags = [];
				onMessage(msg);
			}
		}
	});
	socket.on("close", () => {
		closed = true;
		for (const st of streams.values()) st.sock?.destroy();
		streams.clear();
	});
	socket.on("error", () => {});
	send(0x03, 0, credit());
	return true;
}
