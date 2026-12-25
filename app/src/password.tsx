// Signing in with a password, and choosing one. The browser's half is in web/passwords.ts.
import { host, signal } from "nsh";

import { MIN_PASSWORD, USERNAME, USERNAME_RULE } from "../../src/shared";
import { Button, createAction, ErrorText, Field, Hint, PasswordField, TextButton } from "./ui";

/** What makes someone join: a link, or being the first person here. */
export type Way = { token: string } | { first: true };

/** People take their time, with a passkey or on a slow phone. */
export const call = (name: string, args: object | null = null) => host.call(name, args, { timeout: 0 });

const suggest = (name: string) => {
  const found = name.normalize("NFD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "").slice(0, 30);
  return USERNAME.test(found) ? found : "";
};

export function PasswordSignIn(props: { onDone: () => void }) {
  const { busy, error, run } = createAction();
  const username = signal("");
  const password = signal("");
  const submit = () =>
    void run(async () => {
      if (!username().trim() || !password()) throw new Error("Enter your username and password");
      await call("password.signIn", { username: username().trim(), password: password() });
      props.onDone();
    });
  return (
    <>
      <Field testID="username" code label="Username" autoComplete="username" value={username()} onChange={(v) => username.set(v)} onSubmit={submit} maxLength={60} />
      <PasswordField testID="password" label="Password" value={password()} onChange={(v) => password.set(v)} onSubmit={submit} />
      <Button testID="password-sign-in" primary disabled={busy()} label={busy() ? "Checking…" : "Sign in"} onPress={submit} />
      <ErrorText>{error()}</ErrorText>
      <Hint>Forgot your password? Where you’re still signed in, open Account and press “Add another browser”. Open that link here to set a new one.</Hint>
    </>
  );
}

/** A username and a new password. `onSubmit` does the rest and may fail. */
export function NewPassword(props: {
  username: string; label: string; ask?: "current"; onSubmit: (chosen: { username: string; password: string; current: string | null }) => Promise<unknown>; onCancel?: () => void }) {
  const { busy, error, run } = createAction();
  const username = signal(props.username);
  const current = signal("");
  const password = signal("");
  const submit = () =>
    void run(async () => {
      const name = username().trim().toLowerCase();
      if (!USERNAME.test(name)) throw new Error(USERNAME_RULE);
      if (props.ask && !current()) throw new Error("Enter your current password");
      if (!password()) throw new Error("Enter a password first");
      await props.onSubmit({ username: name, password: password(), current: props.ask ? current() : null });
    });
  return (
    <>
      <Field testID="username" code label="Username, to sign in with" autoComplete="username" value={username()} onChange={(v) => username.set(v)} onSubmit={submit} maxLength={60} />
      <If when={props.ask}>
        <PasswordField testID="current-password" label="Current password" value={current()} onChange={(v) => current.set(v)} onSubmit={submit} />
      </If>
      <PasswordField testID="new-password" isNew label="New password" value={password()} onChange={(v) => password.set(v)} onSubmit={submit} />
      <Hint>{`At least ${MIN_PASSWORD} characters. A few unrelated words work well, or let your password manager make one.`}</Hint>
      <Button testID="set-password" primary disabled={busy()} label={busy() ? "One moment…" : props.label} onPress={submit} />
      <ErrorText>{error()}</ErrorText>
      <If when={props.onCancel}><TextButton label="Cancel" onPress={() => props.onCancel!()} /></If>
    </>
  );
}

/** A passkey, or for those who want it a password: for someone new, or someone who comes in with a link. */
export function ChooseSignIn(props: { way: Way; name: string; askName: boolean; username: string | null; onDone: () => void; passkeyLabel: string; passwordLabel: string }) {
  const { busy, error, run } = createAction();
  const withPassword = signal(false);
  const name = signal(props.name);
  const join = () => {
    if (!name().trim()) throw new Error("Enter your name first");
    return { ...props.way, name: name().trim() };
  };
  const passkey = () => void run(async () => { await call("passkey.add", join()); props.onDone(); });
  return (
    <>
      <If when={props.askName}>
        <Field testID="name" label="Your name" autoComplete="name" value={name()} onChange={(v) => name.set(v)} onSubmit={() => !withPassword() && passkey()} maxLength={60} />
      </If>
      <If
        when={withPassword()}
        else={
          <>
            <Button testID="create" primary disabled={busy()} label={busy() ? "Waiting for your passkey…" : props.passkeyLabel} onPress={passkey} />
            <TextButton testID="use-password" disabled={busy()} label={props.username ? "Set a new password instead" : "Use a password instead"} onPress={() => { error.set(""); withPassword.set(true); }} />
            <ErrorText>{error()}</ErrorText>
          </>
        }
      >
        <If when={props.username}>
          <Hint>The old password stops working, and you’re signed out everywhere else. Connected apps stay connected.</Hint>
        </If>
        <NewPassword
          username={props.username ?? suggest(name())} label={props.passwordLabel}
          onSubmit={async ({ username, password }) => { await call("password.set", { username, password, join: join() }); props.onDone(); }}
        />
        <TextButton label="Use a passkey instead" onPress={() => withPassword.set(false)} />
      </If>
    </>
  );
}
