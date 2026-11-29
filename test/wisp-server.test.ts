// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { test } from "node:test";
import { wispBackend } from "../js/core/net-wisp.ts";
import { handleWispUpgrade } from "../deploy/wisp-server.mjs";

function listen(server: { listen: (...args: unknown[]) => void; address: () => unknown }): Promise<number> {
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
}

test("the same-origin Wisp proxy carries TCP and refuses loopback", async () => {
	const http = createHttpServer((_req, res) => { res.writeHead(404).end(); });
	http.on("upgrade", (req, socket, head) => { if (!handleWispUpgrade(req, socket, head)) socket.destroy(); });
	const echo = createNetServer((s) => { s.once("data", (d) => s.end(d)); });
	const wispPort = await listen(http);
	const echoPort = await listen(echo);
	const backend = wispBackend(`ws://127.0.0.1:${wispPort}/wisp/`);
	try {
		process.env.UNKERNEL_WISP_ALLOW_LOOPBACK = "1";
		const echoed = await new Promise<string>((resolve, reject) => {
			let data = "";
			const conn = backend.connect({ host: "127.0.0.1", port: echoPort }, {
				onConnect() { conn.write(Buffer.from("emacs-ok")); },
				onData(u8) { data += Buffer.from(u8).toString(); },
				onEnd() {},
				onDrain() {},
				onClose(err) { if (err) reject(err); else resolve(data); },
			});
		});
		assert.equal(echoed, "emacs-ok");

		delete process.env.UNKERNEL_WISP_ALLOW_LOOPBACK;
		const refused = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("loopback was not refused")), 3000);
			backend.connect({ host: "127.0.0.1", port: echoPort }, {
				onConnect() {},
				onData() {},
				onEnd() {},
				onDrain() {},
				onClose(err) {
					clearTimeout(timer);
					if (!err) reject(new Error("loopback connected"));
					else resolve(err.message);
				},
			});
		});
		assert.match(refused, /blocked/);
	} finally {
		backend.close();
		http.closeAllConnections();
		http.close();
		echo.close();
		delete process.env.UNKERNEL_WISP_ALLOW_LOOPBACK;
	}
});

test("wisp-preload handles /wisp/ on a plain http.Server without an upgrade listener", async () => {
	await import("../deploy/wisp-preload.mjs");
	const http = createHttpServer((_req, res) => { res.writeHead(404).end(); });
	const echo = createNetServer((s) => { s.once("data", (d) => s.end(d)); });
	const wispPort = await listen(http);
	const echoPort = await listen(echo);
	const backend = wispBackend(`ws://127.0.0.1:${wispPort}/wisp/`);
	try {
		process.env.UNKERNEL_WISP_ALLOW_LOOPBACK = "1";
		const echoed = await new Promise<string>((resolve, reject) => {
			let data = "";
			const conn = backend.connect({ host: "127.0.0.1", port: echoPort }, {
				onConnect() { conn.write(Buffer.from("preload-ok")); },
				onData(u8) { data += Buffer.from(u8).toString(); },
				onEnd() {},
				onDrain() {},
				onClose(err) { if (err) reject(err); else resolve(data); },
			});
		});
		assert.equal(echoed, "preload-ok");
	} finally {
		backend.close();
		http.closeAllConnections();
		http.close();
		echo.close();
		delete process.env.UNKERNEL_WISP_ALLOW_LOOPBACK;
	}
});
