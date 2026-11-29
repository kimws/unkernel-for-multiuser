// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import {
	changePassword, deleteAccount, listAccounts, signIn, signOut, signUp,
	type AccountUser, type AdminAccount,
} from "../accounts.ts";
import { fmtSize } from "../format.ts";
import { Dialog } from "./Dialog.tsx";
import { Mark } from "./icons.tsx";
import "./accounts.css";

function useAccountAction() {
	const running = useRef(false);
	const [pending, setPending] = useState("");
	const [message, setMessage] = useState("");
	const [error, setError] = useState("");
	function clear() {
		setMessage("");
		setError("");
	}
	async function run(label: string, action: () => Promise<void>) {
		if (running.current) return;
		running.current = true;
		clear();
		setPending(label);
		try {
			await action();
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Account request failed.");
		} finally {
			running.current = false;
			setPending("");
		}
	}
	return { pending, message, setMessage, error, clear, run };
}

type AccountAction = ReturnType<typeof useAccountAction>;

function ActionStatus({ action }: { action: AccountAction }) {
	return (
		<>
			{action.error && <p className="account-error" role="alert">{action.error}</p>}
			{(action.pending || action.message) && <p className="account-status" role="status">{action.pending || action.message}</p>}
		</>
	);
}

function value(fields: FormData, name: string): string {
	return String(fields.get(name) ?? "");
}

function PasswordForm({ busy, submit }: {
	busy: boolean;
	submit: (currentPassword: string, newPassword: string, confirm: string, reset: () => void) => void;
}) {
	function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = event.currentTarget;
		const fields = new FormData(form);
		submit(value(fields, "current"), value(fields, "new"), value(fields, "confirm"), () => form.reset());
	}
	return (
		<form className="account-form" onSubmit={onSubmit}>
			<label>Current password<input name="current" type="password" autoComplete="current-password" required maxLength={128} /></label>
			<label>New password<input name="new" type="password" autoComplete="new-password" aria-describedby="account-password-length" required minLength={10} maxLength={128} /></label>
			<p id="account-password-length" className="account-hint">Use at least 10 characters.</p>
			<label>Confirm new password<input name="confirm" type="password" autoComplete="new-password" required minLength={10} maxLength={128} /></label>
			<button className="btn btn-primary" type="submit" disabled={busy}>Change password</button>
		</form>
	);
}

function submitPassword(user: AccountUser, action: AccountAction, reload: boolean) {
	return (currentPassword: string, newPassword: string, confirm: string, reset: () => void) => {
		void action.run("Changing password…", async () => {
			if (confirm !== newPassword) throw new Error("The new passwords do not match.");
			await changePassword(user.key, currentPassword, newPassword);
			reset();
			if (reload) location.reload();
			else action.setMessage("Password changed.");
		});
	};
}

export function AccountGate({ initialUser, error }: { initialUser: AccountUser | null; error?: string }) {
	const [signup, setSignup] = useState(false);
	const action = useAccountAction();
	const busy = !!action.pending;
	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		const id = value(fields, "id");
		const password = value(fields, "password");
		void action.run(signup ? "Creating account…" : "Signing in…", async () => {
			if (signup) await signUp({ id, password, name: value(fields, "name"), email: value(fields, "email") });
			else await signIn(id, password);
			location.reload();
		});
	}

	let title = signup ? "Create an account" : "Sign in";
	let body: ReactNode = (
		<>
			<form key={String(signup)} className="account-form" onSubmit={submit}>
				{signup && <label>User name<input name="name" autoComplete="name" required minLength={2} maxLength={80} /></label>}
				<label>Login ID<input name="id" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={32}
					minLength={signup ? 3 : undefined} pattern={signup ? "[a-zA-Z0-9][a-zA-Z0-9_\\-]*" : undefined}
					aria-describedby={signup ? "account-id-hint" : undefined} /></label>
				{signup && <p id="account-id-hint" className="account-hint">Use 3–32 letters, digits, hyphens, or underscores. Start with a letter or digit.</p>}
				{signup && <label>Email<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>}
				<label>Password<input name="password" type="password" autoComplete={signup ? "new-password" : "current-password"} required maxLength={128}
					minLength={signup ? 10 : undefined} aria-describedby={signup ? "account-password-length" : undefined} /></label>
				{signup && <p id="account-password-length" className="account-hint">Use at least 10 characters.</p>}
				<button className="btn btn-primary" type="submit" disabled={busy}>{signup ? "Create account" : "Sign in"}</button>
			</form>
			<button className="btn" type="button" disabled={busy} onClick={() => { action.clear(); setSignup(!signup); }}>
				{signup ? "Back to sign in" : "Create an account"}
			</button>
		</>
	);
	if (error) {
		title = "Account unavailable";
		body = (
			<>
				<p className="account-error" role="alert">{error}</p>
				<button className="btn btn-primary" type="button" onClick={() => location.reload()}>Retry</button>
			</>
		);
	} else if (initialUser?.mustChangePassword) {
		title = "Change your password";
		body = (
			<>
				<p className="account-hint">Set a new password for {initialUser.id} before continuing.</p>
				<PasswordForm busy={busy} submit={submitPassword(initialUser, action, true)} />
				<button className="btn" type="button" disabled={busy} onClick={() => void action.run("Signing out…", async () => {
					await signOut(initialUser.key);
					location.reload();
				})}>Sign out</button>
			</>
		);
	}
	return (
		<main className="account-gate">
			<section className="account-card" aria-labelledby="account-gate-title">
				<div aria-hidden="true" className="account-mark"><Mark size={36} /></div>
				<h1 id="account-gate-title">{title}</h1>
				{body}
				<ActionStatus action={action} />
			</section>
		</main>
	);
}

function AccountList({ users }: { users: AdminAccount[] | null }) {
	if (!users) return null;
	if (!users.length) return <p className="account-hint">No accounts found.</p>;
	return (
		<ul className="account-users" aria-label="Users and data disks">
			{users.map((user) => (
				<li key={user.key}>
					<div className="account-user-heading"><strong>{user.name}</strong>{user.admin && <span>Administrator</span>}</div>
					<dl className="account-details">
						<dt>Login ID</dt><dd>{user.id}</dd>
						<dt>Email</dt><dd>{user.email || "—"}</dd>
						<dt>Data disk</dt><dd>{user.image ? user.image.name : "No saved disk"}</dd>
						{user.image && <>
							<dt>Stored size</dt><dd>{fmtSize(user.image.size)}</dd>
							<dt>Disk capacity</dt><dd>{fmtSize(user.image.diskSize)}</dd>
							<dt>Last saved</dt><dd><time dateTime={user.image.updatedAt}>{new Date(user.image.updatedAt).toLocaleString()}</time></dd>
							<dt>Revision</dt><dd>{user.image.revision}</dd>
						</>}
					</dl>
				</li>
			))}
		</ul>
	);
}

export function AccountPanel({ user, saveAndPowerOff, powerOffForDeletion }: {
	user: AccountUser;
	saveAndPowerOff: () => Promise<void>;
	powerOffForDeletion: () => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [view, setView] = useState<"account" | "admin" | "delete">("account");
	const [users, setUsers] = useState<AdminAccount[] | null>(null);
	const action = useAccountAction();
	const busy = !!action.pending;
	function refreshUsers() {
		void action.run("Loading accounts…", async () => setUsers(await listAccounts(user.key)));
	}
	function logout() {
		void action.run("Powering off Linux and saving your data disk…", async () => {
			await saveAndPowerOff();
			await signOut(user.key);
			location.reload();
		});
	}
	function remove(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const password = value(new FormData(event.currentTarget), "password");
		void action.run("Powering off Linux and deleting your account…", async () => {
			await powerOffForDeletion();
			await deleteAccount(user.key, password);
			location.reload();
		});
	}
	function close() {
		if (!busy) {
			setOpen(false);
			setView("account");
			setUsers(null);
			action.clear();
		}
	}
	return (
		<>
			<button className="btn account-trigger" type="button" aria-haspopup="dialog" aria-expanded={open}
				onClick={() => setOpen(true)}>Account</button>
			<Dialog id="account-panel" open={open} onCancel={close} labelledBy="account-panel-title" className="account-panel" size="sheet">
				<div className="account-panel-content">
					<header className="account-panel-header">
						<div><h2 id="account-panel-title">Account</h2><p className="account-hint">{user.name} · {user.id}</p></div>
						<button className="btn" type="button" onClick={close} disabled={busy}>Close</button>
					</header>
					{user.admin && <nav className="account-actions" aria-label="Account views">
						<button className="btn" type="button" aria-pressed={view === "account"} onClick={() => { action.clear(); setView("account"); }} disabled={busy}>My account</button>
						<button className="btn" type="button" aria-pressed={view === "admin"} onClick={() => { setView("admin"); refreshUsers(); }} disabled={busy}>Users and data disks</button>
					</nav>}
					{view === "account" && <>
						<PasswordForm busy={busy} submit={submitPassword(user, action, false)} />
						<div className="account-actions">
							<button className="btn" type="button" disabled={busy} onClick={logout}>Save and sign out</button>
							{!user.admin && <button className="btn btn-danger" type="button" disabled={busy} onClick={() => { action.clear(); setView("delete"); }}>Delete account</button>}
						</div>
					</>}
					{view === "admin" && <>
						<button className="btn" type="button" onClick={refreshUsers} disabled={busy}>Refresh list</button>
						<AccountList users={users} />
					</>}
					{view === "delete" && <form className="account-form" onSubmit={remove}>
						<p className="account-hint">Deleting your account permanently deletes its saved Linux data disk.</p>
						<label>Current password<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
						<div className="account-actions">
							<button className="btn" type="button" disabled={busy} onClick={() => { action.clear(); setView("account"); }}>Cancel</button>
							<button className="btn btn-danger" type="submit" disabled={busy}>Permanently delete account</button>
						</div>
					</form>}
					<ActionStatus action={action} />
				</div>
			</Dialog>
		</>
	);
}
