// Getting in: a passkey or a password in a browser, the browser's approval everywhere else.
import { Clipboard, effect, host, Image, openUrl, Scroll, signal, Storage, Text, untracked, View, type JSX } from "nsh";
import { Device } from "photoflare-native";

import { request, send, setConnection, type Connection } from "./api";
import icon from "../assets/icon.svg";
import { MOVE_MINUTES } from "../../src/shared";
import { createResource } from "./feed";
import { go, hostOf, movePath, movingTo, page, route } from "./route";
import { ChooseSignIn, PasswordSignIn } from "./password";
import { Button, createAction, ErrorText, Field, Hint, TextButton, Title } from "./ui";

const SCHEME = "photoflare";

export function Welcome(props: { title: string; children: JSX.Element }) {
  return (
    <Scroll class="flex-1 bg-background" keyboardShouldPersistTaps="handled">
      <View class="w-full max-w-[400px] gap-4 self-center px-6 pb-10 pt-32">
        <Image src={icon} accessibilityLabel="" style={{ width: 48, height: 48 }} />
        <Title>{props.title}</Title>
        {props.children}
      </View>
    </Scroll>
  );
}

/** The other addresses this library opens at, and whether this is one of them too. */
export function useAddresses() {
  const all = createResource<string[]>(() => "/api/addresses", () => 0);
  const others = () => (page().origin ? all()?.filter((a) => a !== page().origin) ?? [] : []);
  return { others, listed: () => all()?.includes(page().origin) ?? false };
}

export function SignIn(props: { onDone: () => void }) {
  const { busy, error, run } = createAction();
  const { others, listed } = useAddresses();
  const to = movingTo();
  // Whoever used a password here last time gets its fields at once, so that a password manager can fill them in.
  const withPassword = signal(false);
  void Storage.getItem("sign-in").then((last) => withPassword.set(last === "password"));
  const done = (used: "passkey" | "password") => {
    void Storage.setItem("sign-in", used).catch(() => {});
    props.onDone();
  };
  // Someone in the middle of something finishes it over there: an album's invitation, or connecting an app.
  const errand = () => /^\/(invited|connect)(\/|$)/.test(route().pathname);
  const continueAt = (address: string) =>
    address + (errand() ? route().pathname + route().search : listed() ? movePath(page().origin) : "/");
  return (
    <Welcome title="Photoflare">
      <Button
        testID="sign-in" primary disabled={busy()} label={busy() ? "Waiting for your passkey…" : "Sign in with a passkey"}
        onPress={() => void run(async () => { await host.call("passkey.signIn", null, { timeout: 0 }); done("passkey"); })}
      />
      <ErrorText>{error()}</ErrorText>
      <If when={withPassword()} else={<TextButton testID="use-password" label="Use a password instead" onPress={() => withPassword.set(true)} />}>
        <View class="gap-4 border-t border-border pt-4"><PasswordSignIn onDone={() => done("password")} /></View>
      </If>
      <If when={to}><Hint>{`Sign in here first, the way you always do. Then you can add one for ${hostOf(to!)}.`}</Hint></If>
      <If when={!to && others().length > 0}>
        <View class="gap-3 border-t border-border pt-4">
          <Text class="text-[15px] font-semibold text-foreground">{listed() ? "Passkey not working here?" : "This library has another address"}</Text>
          <Hint>{!listed() ? "You can’t sign in at this one." : `A passkey only works at the address where it was made, and this is ${hostOf(page().origin)}. If you made yours at another address, ${errand() ? "carry on there" : "continue there once to add one for here"}. A password works at every address.`}</Hint>
          <Each of={others()}>
            {(a) => <Button label={`Continue at ${hostOf(a())}`} disabled={busy()} onPress={() => void host.call("visit", continueAt(a()))} />}
          </Each>
        </View>
      </If>
      <If when={!to && others().length === 0 && error()}>
        <Hint>{`A passkey only works at the address where it was made, and this is ${hostOf(page().origin)}. If you used another address before, sign in there.`}</Hint>
      </If>
      <Hint>New here? You need an invitation from the person who runs this library. They can also send you a link if you can’t sign in anymore.</Hint>
    </Welcome>
  );
}

/** The first person to open a new library makes the account that runs it. */
export function CreateAccount(props: { onDone: () => void }) {
  return (
    <Welcome title="Create your account">
      <Hint>This is a new Photoflare library, and nobody uses it yet. Your account will be its admin: you decide who else gets one.</Hint>
      <Hint>You’ll sign in with a passkey: your fingerprint, face or device PIN. A password works too, but a passkey is safer.</Hint>
      <ChooseSignIn way={{ first: true }} name="" askName username={null} onDone={props.onDone} passkeyLabel="Create account with a passkey" passwordLabel="Create account" />
    </Welcome>
  );
}

const REOPEN = "UPDATE installation SET open_until = unixepoch() * 1000 + 3600000";

/** Nobody made the first account in time. Opening it again takes access to the Cloudflare account, which proves whose it is. */
export function SetupClosed(props: { onRetry: () => void }) {
  const copied = signal(false);
  return (
    <Welcome title="Finish setting up">
      <Hint>This library has no account yet. For safety, the first one can only be created within an hour after setup, and that time is over. If this is your library, there are two ways to go on.</Hint>
      <Text class="text-[15px] font-semibold text-foreground">In the Cloudflare dashboard</Text>
      <Hint>Open Storage & databases → D1 SQL database, choose the database of this library (usually “photos” or “photoflare”) and open Console. Run this line, then reload this page within an hour:</Hint>
      <Text testID="reopen" class="select-text rounded-lg bg-muted px-3 py-2.5 font-mono text-[13px] text-foreground">{REOPEN}</Text>
      <View class="flex-row flex-wrap gap-2">
        <Button label={copied() ? "Copied" : "Copy"} onPress={() => void Clipboard.writeText(REOPEN).then(() => copied.set(true))} />
        <Button testID="retry" primary label="Reload" onPress={props.onRetry} />
      </View>
      <Text class="text-[15px] font-semibold text-foreground">In a terminal</Text>
      <Hint>If you set it up from a computer, run this in the project folder. It prints a private link that works once:</Hint>
      <Text class="select-text rounded-lg bg-muted px-3 py-2.5 font-mono text-[13px] text-foreground">npm run admin-link</Text>
    </Welcome>
  );
}

interface Invite { name: string; enrolled: boolean; username: string | null }

export function Join(props: { token: string; onDone: () => void }) {
  const invite = signal<Invite | string | null>(null);
  request<Invite>(`/api/invites/${encodeURIComponent(props.token)}`).then(
    (found) => invite.set(found),
    (e: Error) => invite.set(e.message),
  );
  const found = () => (typeof invite() === "object" ? (invite() as Invite) : null);
  const done = () => { go("/", { replace: true }); props.onDone(); };
  return (
    <>
      <If when={typeof invite() === "string"}>
        <Welcome title="This link doesn’t work">
          <Hint>{String(invite())}</Hint>
          <Button label="Go to sign in" onPress={() => go("/", { replace: true })} />
        </Welcome>
      </If>
      <If when={found()}>
        <Welcome title={found()?.enrolled ? `Add this device, ${found()?.name}` : "Welcome to Photoflare"}>
          <Hint>
            {found()?.enrolled
              ? "Open your library on this device too. A passkey is the safer choice."
              : "This is your own private library. You’ll sign in with a passkey: your fingerprint, face or device PIN. A password works too, but a passkey is safer."}
          </Hint>
          <ChooseSignIn
            way={{ token: props.token }} name={found()?.name ?? ""} askName={!found()?.enrolled} username={found()?.username ?? null} onDone={done} passkeyLabel="Create passkey"
            passwordLabel={found()?.enrolled ? "Set password and sign in" : "Create account"}
          />
        </Welcome>
      </If>
    </>
  );
}

/** Leaves for another address of this library with a one-time link, to add a passkey there. */
export function Move(props: { to: string }) {
  const { busy, error, run } = createAction();
  const leave = () =>
    void run(async () => {
      const { url } = await send<{ url: string }>("POST", "/api/account/move", { to: props.to });
      await host.call("visit", url);
    });
  return (
    <Welcome title={`Use your library at ${hostOf(props.to)}?`}>
      <Hint>{`You’ll add a passkey or password there, for the same account and photos. Your passkeys for ${hostOf(page().origin)} keep working. You have ${MOVE_MINUTES} minutes to finish.`}</Hint>
      <View class="flex-row gap-2">
        <Button label="Cancel" onPress={() => go("/", { replace: true })} />
        <Button testID="move" primary disabled={busy()} label="Continue" onPress={leave} />
      </View>
      <ErrorText>{error()}</ErrorText>
    </Welcome>
  );
}

/** The browser's half of connecting an app: the signed-in person says yes and the app gets a code. */
export function Approve(props: { userName: string }) {
  const { busy, error, run } = createAction();
  const code = signal("");
  const copied = signal(false);
  const name = () => (route().searchParams.get("name") ?? "").slice(0, 60) || "a device";
  const challenge = () => route().searchParams.get("challenge") ?? "";
  const approve = () =>
    void run(async () => {
      const made = await send<{ code: string }>("POST", "/api/devices", { name: name(), challenge: challenge() });
      code.set(made.code);
      await openUrl(`${SCHEME}://connected?code=${encodeURIComponent(made.code)}`);
    });
  return (
    <If
      when={code()}
      else={
        <Welcome title={`Connect ${name()}?`}>
          <Hint>{`It will be able to see, add, change and delete everything in ${props.userName}’s library. Only continue if you’ve just started this in the Photoflare app.`}</Hint>
          <View class="flex-row gap-2">
            <Button label="Cancel" onPress={() => go("/", { replace: true })} />
            <Button testID="approve" primary disabled={busy()} label="Connect" onPress={approve} />
          </View>
          <ErrorText>{error()}</ErrorText>
        </Welcome>
      }
    >
      <Welcome title="Go back to the app">
        <Hint>If it didn’t open by itself, enter this code there. It works once, for five minutes.</Hint>
        <Text testID="code" class="select-text rounded-lg bg-muted px-3 py-2.5 font-mono text-[15px] text-foreground">{code()}</Text>
        <Button label={copied() ? "Copied" : "Copy code"} onPress={() => void Clipboard.writeText(code()).then(() => copied.set(true))} />
      </Welcome>
    </If>
  );
}

/** Plain HTTP would hand the token to anyone on the way; only this machine is exempt. */
export function readServer(text: string): string {
  const typed = text.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    throw new Error("Enter an address like photos.example.com");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("The address has to start with https://");
  return url.origin;
}

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

interface Attempt { server: string; verifier: string }

/** The app's half. The secret it starts with never leaves it, so a code someone else sees is worthless. */
export function Connect(props: { onDone: () => void; link: () => string | null }) {
  const { busy, error, run } = createAction();
  const server = signal("");
  const code = signal("");
  const attempt = signal<Attempt | null>(null);

  const finish = (text: string) =>
    run(async () => {
      const now = attempt();
      if (!now) throw new Error("Start again from this device");
      const keys = await send<{ token: string; mediaKey: string }>("POST", "/api/devices/connect", { code: text.replace(/\s+/g, ""), verifier: now.verifier }, now.server);
      await Storage.removeItem("connecting");
      await setConnection({ server: now.server, ...keys } satisfies Connection);
      props.onDone();
    });
  // The system may have closed the app while the browser was in front.
  void Storage.getItem("connecting").then((saved) => {
    if (saved && !attempt()) attempt.set(JSON.parse(saved) as Attempt);
  });
  effect(() => {
    const link = props.link();
    const ready = attempt();
    if (!link || !ready) return;
    const given = new URL(link).searchParams.get("code");
    untracked(() => void (given && finish(given)));
  });

  const start = () =>
    void run(async () => {
      const verifier = hex(crypto.getRandomValues(new Uint8Array(32)));
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      const next = { server: readServer(server()), verifier };
      await Storage.setItem("connecting", JSON.stringify(next));
      attempt.set(next);
      const query = new URLSearchParams({ challenge: hex(new Uint8Array(digest)), name: Device.name() });
      await openUrl(`${next.server}/connect?${query}`);
    });
  return (
    <Welcome title="Photoflare">
      <If
        when={attempt()}
        else={
          <>
            <Hint>Your browser will open so you can sign in and connect this device.</Hint>
            <Field testID="server" code label="Library address" placeholder="https://photos.example.com" value={server()} onChange={(v) => server.set(v)} onSubmit={start} />
            <Button testID="connect" primary disabled={busy()} label="Continue in browser" onPress={start} />
          </>
        }
      >
        <Hint>Approve this device in your browser. If this app doesn’t open again by itself, enter the code shown there.</Hint>
        <Field testID="code" code label="Code" value={code()} onChange={(v) => code.set(v)} onSubmit={() => void finish(code())} />
        <Button testID="finish" primary disabled={busy() || !code().trim()} label={busy() ? "Connecting…" : "Connect"} onPress={() => void finish(code())} />
        <TextButton label="Start again" onPress={() => { attempt.set(null); void Storage.removeItem("connecting"); }} />
      </If>
      <ErrorText>{error()}</ErrorText>
    </Welcome>
  );
}
