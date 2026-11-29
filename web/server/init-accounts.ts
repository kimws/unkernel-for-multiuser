// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import { AccountError, AccountStore, defaultAccountState } from "./account-store.ts";

try {
	const store = new AccountStore(defaultAccountState());
	try {
		if (!await store.initializeAdmin(process.env.UNKERNEL_ADMIN_PASSWORD)) process.exitCode = 2;
	} finally {
		store.db.close();
	}
} catch (error) {
	console.error(error instanceof AccountError ? error.message : "Unable to initialize the administrator account. Check the state directory permissions.");
	process.exitCode = 1;
}
