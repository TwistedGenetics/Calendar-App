// Sign in / create account / create household / invite partner / accept invite,
// in the approved welcome language (gradient, app icon, cards, cyan primary buttons).
// Everything goes through the contract AuthAdapter and PairingAdapter of the chosen
// connection: "Demo (on this device)" (real sync stack, synthetic data) or a
// "Household server" (self-hosted; see services/remoteConnection.ts). Passwords and
// tokens are never stored by the UI.
import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { LuArrowLeft, LuCircleAlert, LuCopy, LuHouse, LuLogOut, LuMonitorSmartphone, LuRefreshCw, LuServer, LuUserPlus, LuUsers } from 'react-icons/lu';
import { PASSWORD_MIN_LENGTH } from '@synclife/contracts';
import { useStore, type AuthScreen } from '../state/store';
import type { FormOutcome } from '../state/controller';
import { AppIcon, Segmented, Switch } from '../components/ui';
import { formatFullDate, formatTime } from '../domain/dates';
import { offersPersistentSignIn, type ConnectionMode } from '../services/connection';
import { remoteConnectionAvailable } from '../services/remoteConnection';

type Errors = Record<string, string>;

function useForm() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Resolves to the outcome on success, or null when the form shows errors. */
  const run = async (fn: () => Promise<FormOutcome>, check?: () => Errors): Promise<FormOutcome | null> => {
    const local = check?.() ?? {};
    if (Object.keys(local).length) {
      setErrors(local);
      setMessage(null);
      return null;
    }
    setBusy(true);
    setMessage(null);
    setErrors({});
    const r = await fn();
    // A successful sign-in replaces this screen; don't update a form that is gone.
    if (!mounted.current) return r.ok ? r : null;
    setBusy(false);
    if (!r.ok) {
      setMessage(r.message);
      setErrors(r.fieldErrors);
      return null;
    }
    return r;
  };
  return { busy, message, errors, run };
}

function Field({ label, error, hint, children, id }: { label: string; error?: string; hint?: ReactNode; children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode; id?: string }) {
  const auto = useId();
  const fid = id ?? auto;
  const describedBy = error ? `${fid}-err` : hint ? `${fid}-hint` : undefined;
  return (
    <div className="field">
      <label className="field-label" htmlFor={fid}>
        {label}
      </label>
      {children({ id: fid, 'aria-invalid': !!error, ...(describedBy ? { 'aria-describedby': describedBy } : {}) })}
      {error ? (
        <p className="error-text" id={`${fid}-err`}>
          {error}
        </p>
      ) : hint ? (
        <p className="hint" id={`${fid}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function FormAlert({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="perm-banner ro acct-alert" role="alert">
      <LuCircleAlert aria-hidden="true" />
      {message}
    </div>
  );
}

const FrameContext = createContext<{ titlebar: ReactNode; mobile: boolean }>({ titlebar: null, mobile: false });

function Shell({ title, sub, children, onBack, backLabel }: { title: string; sub?: ReactNode; children: ReactNode; onBack?: () => void; backLabel?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { titlebar, mobile } = useContext(FrameContext);
  useEffect(() => heading.current?.focus({ preventScroll: true }), [title]);
  return (
    <div className="app welcome acct" data-layout={mobile ? 'mobile' : 'desktop'} aria-busy="false">
      {titlebar}
      <main className="acct-body" id="main">
        {onBack ? (
          <button type="button" className="acct-back" onClick={onBack}>
            <LuArrowLeft aria-hidden="true" />
            {backLabel ?? 'Back'}
          </button>
        ) : null}
        <AppIcon className="acct-icon" />
        <p className="acct-brand">SYNC LIFE</p>
        <h1 className="acct-title" ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {sub ? <p className="acct-sub">{sub}</p> : null}
        <div className="acct-panel">{children}</div>
      </main>
    </div>
  );
}

function ChooseConnection({ onBack }: { onBack?: () => void }) {
  const { state, dispatch, commands } = useStore();
  // Coming back from a pending server's sign-in shows that server again (ISS-030).
  const shown = state.pendingConnection ?? state.connection;
  const [mode, setMode] = useState<ConnectionMode>(shown.mode);
  const [url, setUrl] = useState(shown.serverUrl ?? '');
  const form = useForm();
  const go = async (next: AuthScreen) => {
    const r = await form.run(
      () => commands.useConnection(mode === 'server' ? { mode, serverUrl: url } : { mode }),
      (): Errors => (mode === 'server' && !url.trim() ? { serverUrl: 'Enter your household server’s address.' } : {}),
    );
    if (r?.ok && !r.switched) dispatch({ type: 'showAuth', screen: next });
  };
  return (
    <Shell title="Sign in or create an account" sub="Choose where your household’s calendars live." onBack={onBack} backLabel="Back">
      <div className="card acct-card">
        <FormAlert message={form.message} />
        <div className="field">
          <span className="field-label" id="conn-label">
            Connect to
          </span>
          <Segmented<ConnectionMode>
            label="Connect to"
            className="acct-choice"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'demo', label: 'Demo', icon: <LuMonitorSmartphone aria-hidden="true" />, ariaLabel: 'Demo (on this device)' },
              { value: 'server', label: 'Household server', icon: <LuServer aria-hidden="true" /> },
            ]}
          />
          <p className="hint">
            {mode === 'demo'
              ? 'Runs on this device with a synthetic household. Nothing leaves this device, and it resets when you close the app.'
              : 'Your own SYNC LIFE server. Your partner connects to the same address.'}
          </p>
        </div>
        {mode === 'server' ? (
          <Field label="Server address" error={form.errors.serverUrl} hint={!remoteConnectionAvailable() ? 'Household servers aren’t available in this version yet.' : 'For example https://calendar.example.org'}>
            {(p) => <input {...p} className="input" type="url" inputMode="url" autoComplete="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />}
          </Field>
        ) : null}
        <div className="acct-actions">
          <button type="button" className="btn btn-primary btn-lg btn-block" disabled={form.busy} aria-busy={form.busy} onClick={() => void go('sign-in')}>
            Sign in
          </button>
          <button type="button" className="btn btn-outline btn-lg btn-block" disabled={form.busy} onClick={() => void go('create-account')}>
            Create Account
          </button>
        </div>
      </div>
    </Shell>
  );
}

/** The connection sign-in and create-account act on: the pending one chosen on "Connect to", else the current one. */
function useAuthTarget() {
  const { state, authConnection, platform } = useStore();
  const target = authConnection();
  return { view: state.pendingConnection ?? state.connection, demo: target.demo, persistOffered: offersPersistentSignIn(platform.secureStorage?.protection, target) };
}

/** ADR-020 opt-in, in the editor's switch style. Offered only where the platform keeps it protected. */
function StaySignedIn({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="field">
      <div className="inline-check">
        <Switch checked={checked} onChange={onChange} label="Stay signed in on this device" id="stay-signed-in" describedBy="stay-signed-in-hint" />
        <label htmlFor="stay-signed-in">Stay signed in on this device</label>
      </div>
      <p className="hint" id="stay-signed-in-hint">
        Kept in this device’s secure storage. Signing out removes it.
      </p>
    </div>
  );
}

/** The session ended under this account (ISS-058): what happened, and that waiting changes are kept. */
function SessionEnded() {
  const { state } = useStore();
  const ended = state.sessionEnded;
  if (!ended) return null;
  if (ended.removed) {
    // The household's data is no longer this member's to sync; nothing is promised about waiting changes.
    return (
      <div className="perm-banner ro acct-alert" role="status">
        <LuCircleAlert aria-hidden="true" />
        {ended.name}, you’re no longer in this household: you left it on another device, or your partner removed you. This device’s copy of its calendars was removed. Sign in to create or join a household.
      </div>
    );
  }
  const waiting = ended.pending ? ` ${ended.pending} change${ended.pending === 1 ? '' : 's'} waiting on this device ${ended.pending === 1 ? 'is' : 'are'} kept and will sync after you sign in.` : '';
  return (
    <div className="perm-banner ro acct-alert" role="status">
      <LuCircleAlert aria-hidden="true" />
      Your session on this device has ended. Sign in again as {ended.name} to carry on.{waiting}
    </div>
  );
}

function SignIn() {
  const { dispatch, commands } = useStore();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [persist, setPersist] = useState(false);
  const form = useForm();
  const { view, demo, persistOffered } = useAuthTarget();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void form.run(
      () => commands.signIn(email, password, persistOffered && persist),
      () => {
        const errs: Errors = {};
        if (!email.trim()) errs.email = 'Enter your email address.';
        if (!password) errs.password = 'Enter your password.';
        return errs;
      },
    );
  };
  return (
    <Shell title="Sign in" sub={view.mode === 'demo' ? 'Demo (on this device)' : `Household server: ${view.label}`} onBack={() => dispatch({ type: 'showAuth', screen: 'choose' })}>
      <form className="card acct-card" onSubmit={submit} noValidate aria-label="Sign in">
        <SessionEnded />
        <FormAlert message={form.message} />
        <Field label="Email" error={form.errors.email}>
          {(p) => <input {...p} className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="Password" error={form.errors.password}>
          {(p) => <input {...p} className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {persistOffered ? <StaySignedIn checked={persist} onChange={setPersist} /> : null}
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={form.busy} aria-busy={form.busy}>
          Sign in
        </button>
        <p className="acct-switch">
          New here?{' '}
          <button type="button" className="link-btn" onClick={() => dispatch({ type: 'showAuth', screen: 'create-account' })}>
            Create an account
          </button>
        </p>
      </form>
      {demo ? (
        <div className="card acct-card acct-demo" aria-label="Demo household">
          <p className="acct-demo-title">
            <LuUsers aria-hidden="true" /> Demo household (synthetic)
          </p>
          <p className="hint">
            Sign in as {demo.members.map((m) => m.displayName).join(' or ')}: {demo.members.map((m) => m.email).join(', ')}, password <code>{demo.password}</code>.
          </p>
          <div className="acct-demo-buttons">
            {demo.members.map((m) => (
              <button key={m.userId} type="button" className="btn" disabled={form.busy} onClick={() => void form.run(() => commands.signIn(m.email, demo.password))}>
                Continue as {m.displayName}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </Shell>
  );
}

function CreateAccount() {
  const { dispatch, commands } = useStore();
  const { view } = useAuthTarget();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [persist, setPersist] = useState(false);
  const { persistOffered } = useAuthTarget();
  const form = useForm();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void form.run(
      () => commands.signUp(name, email, password, persistOffered && persist),
      () => {
        const errs: Errors = {};
        if (!name.trim()) errs.displayName = 'Enter your name.';
        if (!email.trim()) errs.email = 'Enter your email address.';
        if (password.length < PASSWORD_MIN_LENGTH) errs.password = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
        return errs;
      },
    );
  };
  return (
    <Shell title="Create Account" sub={view.mode === 'demo' ? 'Demo (on this device): this account lasts until you close the app.' : `Household server: ${view.label}`} onBack={() => dispatch({ type: 'showAuth', screen: 'choose' })}>
      <form className="card acct-card" onSubmit={submit} noValidate aria-label="Create account">
        <FormAlert message={form.message} />
        <Field label="Your name" error={form.errors.displayName} hint="Shown to your partner.">
          {(p) => <input {...p} className="input" autoComplete="name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Email" error={form.errors.email}>
          {(p) => <input {...p} className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="Password" error={form.errors.password} hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}>
          {(p) => <input {...p} className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {persistOffered ? <StaySignedIn checked={persist} onChange={setPersist} /> : null}
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={form.busy} aria-busy={form.busy}>
          Create Account
        </button>
        <p className="acct-switch">
          Already have an account?{' '}
          <button type="button" className="link-btn" onClick={() => dispatch({ type: 'showAuth', screen: 'sign-in' })}>
            Sign in
          </button>
        </p>
      </form>
    </Shell>
  );
}

function SignOutLink() {
  const { commands } = useStore();
  return (
    <button type="button" className="link-btn acct-signout" onClick={() => void commands.signOut()}>
      <LuLogOut aria-hidden="true" />
      Sign out
    </button>
  );
}

function SetUpHousehold() {
  const { state, commands } = useStore();
  const first = state.account.info?.displayName.split(/\s+/)[0] ?? 'My';
  const [householdName, setHouseholdName] = useState(`${first}’s household`);
  const [work, setWork] = useState(`${first} Work`);
  const [code, setCode] = useState('');
  const [joinWork, setJoinWork] = useState(`${first} Work`);
  const create = useForm();
  const join = useForm();
  return (
    <Shell title="Set up your household" sub={`Signed in as ${state.account.info?.displayName ?? ''}. A household is exactly two people: you and your partner.`}>
      <form
        className="card acct-card"
        noValidate
        aria-label="Create a household"
        onSubmit={(e) => {
          e.preventDefault();
          void create.run(
            () => commands.createHousehold(householdName, work),
            () => {
              const errs: Errors = {};
              if (!householdName.trim()) errs.householdName = 'Give your household a name.';
              if (!work.trim()) errs.workCalendarName = 'Name your work calendar.';
              return errs;
            },
          );
        }}
      >
        <h2 className="acct-card-title">
          <LuHouse aria-hidden="true" /> Create a household
        </h2>
        <FormAlert message={create.message} />
        <Field label="Household name" error={create.errors.householdName}>
          {(p) => <input {...p} className="input" maxLength={60} value={householdName} onChange={(e) => setHouseholdName(e.target.value)} />}
        </Field>
        <Field label="Your work calendar" error={create.errors.workCalendarName} hint="Only you can add or import shifts here. Your partner can see it.">
          {(p) => <input {...p} className="input" maxLength={40} value={work} onChange={(e) => setWork(e.target.value)} />}
        </Field>
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={create.busy || join.busy} aria-busy={create.busy}>
          Create Household
        </button>
      </form>
      <form
        className="card acct-card"
        noValidate
        aria-label="Join your partner"
        onSubmit={(e) => {
          e.preventDefault();
          void join.run(
            () => commands.acceptInvite(code, joinWork),
            () => {
              const errs: Errors = {};
              if (!code.trim()) errs.code = 'Enter the invite code from your partner.';
              if (!joinWork.trim()) errs.workCalendarName = 'Name your work calendar.';
              return errs;
            },
          );
        }}
      >
        <h2 className="acct-card-title">
          <LuUserPlus aria-hidden="true" /> Join your partner
        </h2>
        <FormAlert message={join.message} />
        <Field label="Invite code" error={join.errors.code} hint="Your partner creates it in their app. It works once and expires.">
          {(p) => <input {...p} className="input acct-code-input" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
        <Field label="Your work calendar" error={join.errors.workCalendarName}>
          {(p) => <input {...p} className="input" maxLength={40} value={joinWork} onChange={(e) => setJoinWork(e.target.value)} />}
        </Field>
        <button type="submit" className="btn btn-outline btn-lg btn-block" disabled={create.busy || join.busy} aria-busy={join.busy}>
          Join Household
        </button>
      </form>
      <SignOutLink />
    </Shell>
  );
}

function InvitePartner() {
  const { state, commands } = useStore();
  const invite = state.account.invite;
  const form = useForm();
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const expires = invite ? new Date(invite.expiresAt) : null;
  return (
    <Shell title="Invite your partner" sub="Your household is ready. Your calendars appear as soon as your partner joins.">
      <div className="card acct-card" aria-label="Invite code">
        <FormAlert message={form.message} />
        {invite ? (
          <>
            <p className="field-label">Invite code (works once)</p>
            <p className="acct-code" aria-live="polite">
              {invite.code}
            </p>
            <p className="hint">
              Expires {expires ? `${formatFullDate(expires)} at ${formatTime(expires)}` : ''}. Give it to your partner in person or by message; anyone with the code can join until it is used.
            </p>
            <button
              type="button"
              className="btn btn-block"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(invite.code);
                  setCopied(true);
                } catch {
                  setCopied(false);
                }
              }}
            >
              <LuCopy aria-hidden="true" />
              {copied ? 'Copied' : 'Copy code'}
            </button>
          </>
        ) : (
          <p className="hint">Create a code for your partner. Creating a new code cancels any earlier one.</p>
        )}
        <button type="button" className="btn btn-primary btn-lg btn-block" disabled={form.busy} aria-busy={form.busy} onClick={() => void form.run(() => commands.createInvite())}>
          {invite ? 'Create a New Code' : 'Create Invite Code'}
        </button>
        <button
          type="button"
          className="btn btn-outline btn-block"
          aria-busy={checking}
          onClick={async () => {
            setChecking(true);
            await commands.refreshAccount();
            setChecking(false);
          }}
        >
          <LuRefreshCw aria-hidden="true" />
          Check if my partner has joined
        </button>
      </div>
      <SignOutLink />
    </Shell>
  );
}

/**
 * Shown instead of the calendar until the account belongs to a paired household,
 * and whenever the user opens sign-in on purpose (welcome screen, Settings).
 */
export function AccountFlow({ titlebar = null, mobile = false }: { titlebar?: ReactNode; mobile?: boolean }) {
  return (
    <FrameContext.Provider value={{ titlebar, mobile }}>
      <AccountScreens />
    </FrameContext.Provider>
  );
}

function AccountScreens() {
  const { state, dispatch, commands } = useStore();
  const status = state.account.status;
  // Back to the household this device is still signed in to: nothing was switched (ISS-030).
  const back =
    status === 'ready'
      ? () => {
          commands.cancelConnection();
          dispatch({ type: 'showAuth', screen: null });
        }
      : undefined;
  if (status === 'needs-household' && !state.authScreen) return <SetUpHousehold />;
  if (status === 'waiting-for-partner' && !state.authScreen) return <InvitePartner />;
  const screen = state.authScreen ?? 'choose';
  if (screen === 'sign-in') return <SignIn />;
  if (screen === 'create-account') return <CreateAccount />;
  return <ChooseConnection {...(back ? { onBack: back } : {})} />;
}

/** True when the account flow replaces the calendar. */
export function accountFlowVisible(state: { account: { status: string }; authScreen: AuthScreen | null }): boolean {
  if (state.authScreen) return true;
  return state.account.status === 'signed-out' || state.account.status === 'needs-household' || state.account.status === 'waiting-for-partner';
}
