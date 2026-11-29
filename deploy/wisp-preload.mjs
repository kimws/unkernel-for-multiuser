// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026 unkernel contributors
// Loaded before the page server (start-server.sh). /wisp/ is the guest
// network; every other request, including other upgrades, is unchanged.

import http from "node:http";
import https from "node:https";
import { handleWispUpgrade } from "./wisp-server.mjs";

const noop = () => {};
const attached = new WeakSet();

for (const Server of [http.Server, https.Server]) {
	const listen = Server.prototype.listen;
	Server.prototype.listen = function (...args) {
		if (!attached.has(this)) {
			attached.add(this);
			// Node only emits "upgrade" when at least one listener is registered.
			this.on("upgrade", noop);
		}
		return listen.apply(this, args);
	};
	const emit = Server.prototype.emit;
	Server.prototype.emit = function (event, ...args) {
		if (event === "upgrade") {
			if (handleWispUpgrade(args[0], args[1], args[2])) return true;
			if (this.listenerCount("upgrade") <= (attached.has(this) ? 1 : 0)) {
				args[1]?.destroy?.();
				return false;
			}
		}
		return emit.call(this, event, ...args);
	};
}
