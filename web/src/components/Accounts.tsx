// SPDX-License-Identifier: MIT
// Copyright (C) 2026 unkernel contributors

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
	changePassword, deleteAccount, listAccounts, signIn, signOut, signUp,
	type AccountProgress, type AccountUser, type AdminAccount,
} from "../accounts.ts";
import { fmtSize } from "../format.ts";
import { KW } from "../kw.ts";
import { Dialog } from "./Dialog.tsx";
import { ChevronIcon, DiskIcon, Mark, PowerIcon } from "./icons.tsx";
import { Menu, type MenuClose, type MenuEntry } from "./Menu.tsx";
import "./accounts.css";

export type AccountView = "logout" | "password" | "delete" | "admin";

const UserIcon = () => (
	<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<circle cx="12" cy="8" r="4" />
		<path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
	</svg>
);

const LockIcon = () => (
	<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<rect x="4" y="11" width="16" height="10" rx="2" />
		<path d="M8 11V7a4 4 0 0 1 8 0v4" />
	</svg>
);

const TrashIcon = () => (
	<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14M10 11v6M14 11v6" />
	</svg>
);

interface PendingState {
	label: string;
	progress?: number | null;
}

function toPending(step: AccountProgress): PendingState {
	return typeof step === "string" ? { label: step } : step;
}

function useAccountAction() {
	const running = useRef(false);
	const [pending, setPending] = useState<PendingState | null>(null);
	const [elapsed, setElapsed] = useState(0);
	const [message, setMessage] = useState("");
	const [error, setError] = useState("");
	useEffect(() => {
		if (!pending) {
			setElapsed(0);
			return;
		}
		const startedAt = Date.now();
		setElapsed(0);
		const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
		return () => clearInterval(timer);
	}, [pending !== null]);
	function clear() {
		setMessage("");
		setError("");
	}
	async function run(label: AccountProgress, action: (step: (status: AccountProgress) => void) => Promise<void>): Promise<boolean> {
		if (running.current) return false;
		running.current = true;
		clear();
		setPending(toPending(label));
		try {
			await action((next) => setPending(toPending(next)));
			return true;
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Account request failed.");
			return false;
		} finally {
			running.current = false;
			setPending(null);
		}
	}
	return { pending, elapsed, message, setMessage, error, clear, run };
}

type AccountAction = ReturnType<typeof useAccountAction>;

function ActionStatus({ action }: { action: AccountAction }) {
	const p = action.pending;
	const hasBar = p !== null && p.progress !== undefined;
	const pct = typeof p?.progress === "number" ? Math.max(0, Math.min(100, Math.round(p.progress * 100))) : null;
	return (
		<>
			{action.error && <p className="account-error" role="alert">{action.error}</p>}
			{p && (
				<div className="account-progress" role="status" aria-live="polite" aria-busy="true">
					<div className="account-progress-row">
						<span className="account-spinner" aria-hidden="true" />
						<span className="account-progress-label">{p.label}</span>
						{(pct !== null || action.elapsed >= 2) && (
							<span className="account-progress-meta">
								{pct !== null ? `${pct}%` : `${action.elapsed}s`}
							</span>
						)}
					</div>
					{hasBar && (
						<div
							className="account-progress-track"
							role="progressbar"
							aria-label={p.label}
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={pct ?? undefined}
							data-indeterminate={pct === null ? "" : undefined}>
							<span className="account-progress-fill" style={pct !== null ? { width: `${pct}%` } : undefined} />
						</div>
					)}
					{hasBar && action.elapsed >= 3 && (
						<p className="account-progress-hint">Saving your disk image… Please keep this tab open until it finishes.</p>
					)}
				</div>
			)}
			{!p && action.message && <p className="account-status" role="status">{action.message}</p>}
		</>
	);
}

function value(fields: FormData, name: string): string {
	return String(fields.get(name) ?? "");
}

function PasswordForm({ busy, submit, onCancel }: {
	busy: boolean;
	submit: (currentPassword: string, newPassword: string, confirm: string, reset: () => void) => void;
	onCancel?: () => void;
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
			<p id="account-password-length" className="account-hint">Use at least 10 characters. Other active sessions for this account will be logged out.</p>
			<label>Confirm new password<input name="confirm" type="password" autoComplete="new-password" required minLength={10} maxLength={128} /></label>
			<div className="account-actions">
				{onCancel && <button className="btn" type="button" disabled={busy} onClick={onCancel}>Close</button>}
				<button className="btn btn-primary" type="submit" disabled={busy}>Change password</button>
			</div>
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
			else action.setMessage("Password changed successfully.");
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
				<button className="btn" type="button" disabled={busy} onClick={() => void action.run("Logging out…", async () => {
					await signOut(initialUser.key);
					location.reload();
				})}>Log out</button>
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
				<footer className="account-license">
					<span>Open source: GPL-2.0-or-later / MIT</span>
					<span>·</span>
					<a href="/licenses.md" target="_blank" rel="noopener">Licenses</a>
					<span>·</span>
					<a href="https://github.com/kimws/unkernel-for-multiuser" target="_blank" rel="noopener">Source</a>
				</footer>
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

const VIEW_TITLE: Record<AccountView, string> = {
	logout: "Log out",
	password: "Change password",
	delete: "Delete account",
	admin: "Users and data disks",
};

export function AccountPanel({
	user,
	saveAndPowerOff,
	stopWithoutSaving,
	prepareForDeletion,
}: {
	user: AccountUser;
	saveAndPowerOff: (onStep?: (status: AccountProgress) => void) => Promise<void>;
	stopWithoutSaving: () => Promise<void>;
	prepareForDeletion: () => Promise<() => void>;
}) {
	const triggerRef = useRef<HTMLButtonElement>(null);
	const logoutBtnRef = useRef<HTMLButtonElement>(null);
	const onTrigger = useRef(false);
	const swallow = useRef(0);
	const [menuAnchor, setMenuAnchor] = useState<{ kb: boolean; at: DOMRect } | null>(null);
	const [activeView, setActiveView] = useState<AccountView | null>(null);
	const [saveFailedOnce, setSaveFailedOnce] = useState(false);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [logoutAction, setLogoutAction] = useState<"save" | "discard" | "export" | null>(null);
	const [users, setUsers] = useState<AdminAccount[] | null>(null);
	const action = useAccountAction();
	const busy = !!action.pending;

	function refreshUsers() {
		void action.run("Loading accounts…", async () => setUsers(await listAccounts(user.key)));
	}

	function openView(next: AccountView = "logout") {
		if (busy) return;
		if (next === "delete" && user.admin) return;
		if (next === "admin" && !user.admin) return;
		setMenuAnchor(null);
		action.clear();
		setSaveFailedOnce(false);
		setConfirmDiscard(false);
		setActiveView(next);
		if (next === "admin") {
			void action.run("Loading accounts…", async () => setUsers(await listAccounts(user.key)));
		}
	}

	useEffect(() => {
		KW.openAccount = openView;
		return () => {
			if (KW.openAccount === openView) delete KW.openAccount;
		};
	});

	useEffect(() => {
		if (activeView === "logout" && !busy) {
			logoutBtnRef.current?.focus();
		}
	}, [activeView, busy]);

	useEffect(() => {
		if (!menuAnchor) return;
		const down = (e: PointerEvent) => { onTrigger.current = !!triggerRef.current?.contains(e.target as Node); };
		addEventListener("pointerdown", down, true);
		return () => removeEventListener("pointerdown", down, true);
	}, [menuAnchor]);

	function closeMenu(how: MenuClose) {
		const kb = menuAnchor?.kb;
		setMenuAnchor(null);
		if (how === "away") {
			if (onTrigger.current) swallow.current = performance.now();
			onTrigger.current = false;
			return;
		}
		if (how === "key" && kb) triggerRef.current?.focus({ preventScroll: true });
	}

	function closeDialog() {
		if (busy) return;
		setActiveView(null);
		setSaveFailedOnce(false);
		setConfirmDiscard(false);
		setUsers(null);
		action.clear();
	}

	function logout() {
		setConfirmDiscard(false);
		setLogoutAction("save");
		void action.run({ label: "Powering off Linux and saving your data disk…", progress: null }, async (step) => {
			await saveAndPowerOff(step);
			step({ label: "Logging out…", progress: null });
			await signOut(user.key);
			location.reload();
		}).then((ok) => {
			setLogoutAction(null);
			if (!ok) setSaveFailedOnce(true);
		});
	}

	function forceLogoutWithoutSaving() {
		setLogoutAction("discard");
		void action.run("Discarding unsaved changes and logging out…", async () => {
			await stopWithoutSaving();
			await signOut(user.key);
			location.reload();
		}).finally(() => setLogoutAction(null));
	}

	function exportDiskImage() {
		setLogoutAction("export");
		void action.run({ label: "Exporting disk image…", progress: null }, async () => {
			if (!KW.exportData) throw new Error("The data disk is not ready yet.");
			const exported = await KW.exportData();
			action.setMessage(`Downloaded ${exported.name} (${fmtSize(exported.bytes)}).`);
		}).finally(() => setLogoutAction(null));
	}

	function remove(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const password = value(new FormData(event.currentTarget), "password");
		void action.run("Verifying password and deleting your account…", async (step) => {
			const resumeCheckpoints = await prepareForDeletion();
			try {
				await deleteAccount(user.key, password);
			} catch (err) {
				resumeCheckpoints();
				throw err;
			}
			step("Stopping Linux desktop…");
			await stopWithoutSaving();
			location.reload();
		});
	}

	const menuItems: MenuEntry[] = [
		{ id: "account-menu-logout", label: "Log out…", icon: <PowerIcon />, run: () => openView("logout") },
		{ id: "account-menu-password", label: "Change password…", icon: <LockIcon />, run: () => openView("password") },
		...(user.admin ? [{ id: "account-menu-admin", label: "Users and data disks…", icon: <DiskIcon size={13} />, run: () => openView("admin") }] : []),
		...(!user.admin ? [null, { id: "account-menu-delete", label: "Delete account…", icon: <TrashIcon />, run: () => openView("delete") }] : []),
	];

	return (
		<>
			<button
				ref={triggerRef}
				id="account-trigger"
				className="btn account-trigger"
				type="button"
				title={`Account: ${user.name} (${user.id})`}
				aria-label={`Account menu: ${user.id}`}
				aria-haspopup="menu"
				aria-expanded={!!menuAnchor}
				aria-controls={menuAnchor ? "account-menu" : undefined}
				onMouseDown={(e) => e.preventDefault()}
				onKeyDown={(e) => {
					if (e.key === "ArrowDown" && !menuAnchor && triggerRef.current) {
						e.preventDefault();
						setMenuAnchor({ kb: true, at: triggerRef.current.getBoundingClientRect() });
					}
				}}
				onClick={(e) => {
					if (performance.now() - swallow.current < 1500) { swallow.current = 0; return; }
					if (menuAnchor) closeMenu("key");
					else if (triggerRef.current) setMenuAnchor({ kb: e.detail === 0, at: triggerRef.current.getBoundingClientRect() });
				}}>
				<UserIcon />
				<span className="account-trigger-id">{user.id}</span>
				<ChevronIcon size={11} className="account-trigger-chevron" />
			</button>

			{menuAnchor && (
				<Menu
					id="account-menu"
					label={`Account: ${user.id}`}
					header={`${user.name} · ${user.id}`}
					items={menuItems}
					anchor={menuAnchor.at}
					onClose={closeMenu}
				/>
			)}

			<Dialog
				id="account-panel"
				open={activeView !== null}
				onCancel={closeDialog}
				labelledBy="account-panel-title"
				className="account-panel"
				size="sheet">
				{activeView && (
					<div className="account-panel-content">
						<header className="account-panel-header">
							<div>
								<h2 id="account-panel-title">{VIEW_TITLE[activeView]}</h2>
								<p className="account-hint">{user.name} · {user.id}{user.admin ? " · Administrator" : ""}</p>
							</div>
							<button className="btn" type="button" onClick={closeDialog} disabled={busy}>Close</button>
						</header>

						{activeView === "logout" && (
							<div className="account-section">
								<p className="account-note">
									<strong>Save &amp; log out</strong> flushes open shells and files, powers off Linux cleanly, and uploads your latest disk image to the server.{" "}
									<strong>Log out without saving</strong> stops Linux immediately without uploading unsaved changes.
								</p>
								{!confirmDiscard ? (
									<>
										<div className="account-logout-backup">
											<span className="account-hint">Optional local backup before logging out:</span>
											<button className="btn" id="account-logout-export" type="button" disabled={busy} onClick={exportDiskImage}>
												{logoutAction === "export" ? "Exporting…" : "Download disk image (.kwsparse.gz)"}
											</button>
										</div>
										<div className="account-actions">
											<button className="btn" id="account-logout-cancel" type="button" disabled={busy} onClick={closeDialog}>Cancel</button>
											<button className="btn btn-danger" id="account-logout-without-saving" type="button" disabled={busy} onClick={() => setConfirmDiscard(true)}>
												Log out without saving…
											</button>
											<button ref={logoutBtnRef} className="btn btn-primary" id="account-logout-confirm" type="button" disabled={busy} onClick={logout}>
												{logoutAction === "save" ? "Saving…" : saveFailedOnce ? "Retry save & log out" : "Save & log out"}
											</button>
										</div>
									</>
								) : (
									<div className="account-warning-box">
										<p className="account-error" role="alert">
											Unsaved disk changes since the last server checkpoint will be permanently lost if you log out without saving.
										</p>
										<div className="account-actions">
											<button className="btn" type="button" disabled={busy} onClick={() => setConfirmDiscard(false)}>Back</button>
											<button className="btn btn-danger" id="account-logout-discard-confirm" type="button" disabled={busy} onClick={forceLogoutWithoutSaving}>
												{logoutAction === "discard" ? "Logging out…" : "Discard changes & log out"}
											</button>
										</div>
									</div>
								)}
							</div>
						)}

						{activeView === "password" && (
							<div className="account-section">
								<PasswordForm busy={busy} submit={submitPassword(user, action, false)} onCancel={closeDialog} />
							</div>
						)}

						{activeView === "admin" && (
							<div className="account-section">
								<div className="account-actions">
									<button className="btn" type="button" onClick={refreshUsers} disabled={busy}>Refresh list</button>
								</div>
								<AccountList users={users} />
							</div>
						)}

						{activeView === "delete" && (
							<form className="account-form" onSubmit={remove}>
								<p className="account-warning-note">
									Deleting account <strong>{user.id}</strong> permanently deletes your profile, active sessions, and saved Linux data disk image on the server. This cannot be undone.
								</p>
								<label>Current password<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
								<div className="account-actions">
									<button className="btn" type="button" disabled={busy} onClick={closeDialog}>Cancel</button>
									<button className="btn btn-danger" type="submit" disabled={busy}>Permanently delete account</button>
								</div>
							</form>
						)}

						<ActionStatus action={action} />
					</div>
				)}
			</Dialog>
		</>
	);
}
