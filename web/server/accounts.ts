// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors
import { defineHandler } from "nitro";
import { accountApi } from "./account-api.ts";

export default defineHandler(event => accountApi(event.req, event.url));
