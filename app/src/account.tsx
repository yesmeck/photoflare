// Who is signed in, what can get into the account, and for the admin, who else has a library here.
import { host, openUrl, Scroll, signal, Text, View, type JSX } from "nsh";

import { INVITE_DAYS, type DateCounts, type Device, type Passkey, type PasswordInfo, type PendingInvite, type Person, type User } from "../../src/shared";
import { connection, send } from "./api";
import { createResource } from "./feed";
import { formatBytes, plural } from "./format";
import { go, hostOf, isWeb, movePath, page } from "./route";
import { call, NewPassword } from "./password";
import { useAddresses } from "./signin";
import { appVersion, check, InstallButton, updates, updateStatus } from "./updates";
import { askConfirm, askText, Button, createAction, ErrorText, Heading, Hint, PasswordField, showLink, TextButton, toast } from "./ui";

export const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const joinUrl = (token: string) => `${pageOrigin()}/join/${token}`;
/** The address people open. */
export const pageOrigin = () => connection()?.server ?? page().origin;

export function Section(props: { title: string; actions?: JSX.Element; hint?: string; children?: JSX.Element }) {
  return (
    <View class="gap-2 py-4">
      <View class="flex-row flex-wrap items-center gap-2">
        <View class="min-w-[120px] flex-1"><Heading>{props.title}</Heading></View>
        {props.actions}
      </View>
      <If when={props.hint}><Hint>{props.hint!}</Hint></If>
      {props.children}
    </View>
  );
}

export function Item(props: { title: string; note: string; children?: JSX.Element }) {
  return (
    <View class="min-h-14 flex-row flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2">
      <View class="min-w-[160px] flex-1">
        <Text class="text-[15px] font-semibold text-foreground">{props.title}</Text>
        <Text class="text-[13px] text-muted-foreground">{props.note}</Text>
      </View>
      {props.children}
    </View>
  );
}

type Act = (action: () => Promise<unknown>) => Promise<void>;

export function Account(props: { user: User; busy: boolean; bottom: number; onUserChange: () => void; onSignOut: () => void }) {
  const version = signal(0);
  const refresh = () => version.update((v) => v + 1);
  const { busy, error, run } = createAction();
  const act: Act = (action) => run(async () => { await action(); refresh(); });

  const passkeys = createResource<Passkey[]>(() => (isWeb ? "/api/account/passkeys" : null), version);
  const dates = createResource<DateCounts>(() => "/api/dates/count", version);
  const password = createResource<PasswordInfo>(() => (isWeb ? "/api/account/password" : null), version);

  const signOut = async () => {
    const sure =
      isWeb ||
      (await askConfirm({ title: "Disconnect this device?", body: "Your photos stay online and on this device. Backing up stops until you connect it again.", confirm: "Disconnect" }));
    if (sure) props.onSignOut();
  };
  return (
    <Scroll class="-mr-4 flex-1" testID="account">
      <View class="max-w-[736px] pr-4" style={{ paddingBottom: props.bottom }}>
        <ErrorText>{error()}</ErrorText>
        <Section
          title={props.user.name}
          hint={isWeb ? undefined : connection()?.server}
          actions={
            <>
              <If when={isWeb}>
                <Button
                  label="Rename"
                  onPress={() => void act(async () => {
                    const name = await askText({ title: "Rename yourself", label: "Name", initial: props.user.name, submit: "Rename", maxLength: 60 });
                    if (!name) return;
                    await send("PATCH", "/api/account", { name });
                    props.onUserChange();
                  })}
                />
              </If>
              <Button testID="sign-out" label={isWeb ? "Sign out" : "Disconnect"} onPress={() => void signOut()} />
            </>
          }
        />
        <If when={(dates()?.unsure ?? 0) + (dates()?.redated ?? 0) > 0}>
          <Section
            title="Dates to check"
            hint={dates()!.unsure ? `${plural(dates()!.unsure, "photo")} may have a wrong date, because ${dates()!.unsure === 1 ? "its file doesn’t" : "their files don’t"} say when they were taken.` : `${plural(dates()!.redated, "date")} changed. You can still undo that.`}
            actions={<Button testID="dates" label="Check dates" onPress={() => go("/dates")} />}
          />
        </If>
        <If
          when={isWeb}
          else={
            <>
            <Section title="Passkeys, password and devices" hint="Passkeys, your password, connected devices and invitations are managed in the browser.">
              <View class="flex-row"><Button icon="open" label="Open in browser" onPress={() => void openUrl(`${pageOrigin()}/account`)} /></View>
            </Section>
            <If when={appVersion()}>
              <Section title={`Photoflare ${appVersion()}`} hint={updateStatus()}>
                <View class="flex-row flex-wrap gap-2">
                  <InstallButton busy={props.busy} />
                  <Button testID="check-updates" label="Check for updates" disabled={updates.doing() !== null} onPress={() => void check(true)} />
                </View>
              </Section>
            </If>
            </>
          }
        >
          <Passkeys all={passkeys()} hasPassword={Boolean(password()?.username)} busy={busy()} act={act} />
          <Password info={password()} hasPasskey={Boolean(passkeys()?.length)} onChange={refresh} />
          <Addresses />
          <Devices version={version()} act={act} />
          <If when={props.user.isAdmin}>
            <Section
              title="Import"
              hint="Bring photos and videos from another storage place into your library."
              actions={<Button testID="import" label="Import photos" onPress={() => go("/import")} />}
            />
          </If>
          <If when={props.user.isAdmin}><People version={version()} me={props.user.id} busy={busy()} act={act} /></If>
        </If>
      </View>
    </Scroll>
  );
}

function Passkeys(props: { all: Passkey[] | null; hasPassword: boolean; busy: boolean; act: Act }) {
  const link = () =>
    props.act(async () => {
      const { token } = await send<{ token: string }>("POST", "/api/account/link");
      void showLink({
        title: "Add another browser",
        body: "Open this link in your other browser within 24 hours. It works once and opens your library, so don’t send it to anyone else. You can also set a new password with it.",
        url: joinUrl(token),
      });
    });
  const remove = (p: Passkey) =>
    props.act(async () => {
      const sure = await askConfirm({ title: `Remove “${p.label}”?`, body: "Anything signed in with it is signed out straight away.", confirm: "Remove passkey" });
      if (sure) await send("DELETE", `/api/account/passkeys/${encodeURIComponent(p.id)}`);
    });
  return (
    <Section
      title="Passkeys"
      hint="Keep at least two, so losing one device doesn’t lock you out."
      actions={
        <>
          <Button label="Add a passkey" disabled={props.busy} onPress={() => void props.act(() => host.call("passkey.add", null, { timeout: 0 }))} />
          <Button label="Add another browser" disabled={props.busy} onPress={() => void link()} />
        </>
      }
    >
      <Each of={props.all} key={(p) => p.id}>
        {(p) => (
          <Item title={p().label} note={p().current ? "Used for this session" : p().lastUsedAt ? `Last used ${date.format(p().lastUsedAt!)}` : `Added ${date.format(p().createdAt)}`}>
            <If when={((props.all?.length ?? 0) > 1 || props.hasPassword) && !p().current}>
              <TextButton label="Remove" onPress={() => void remove(p())} />
            </If>
          </Item>
        )}
      </Each>
    </Section>
  );
}

const Panel = (props: { children: JSX.Element }) => (
  <View class="w-full max-w-[440px] gap-4 rounded-lg border border-border p-4">{props.children}</View>
);

function Password(props: { info: PasswordInfo | null; hasPasskey: boolean; onChange: () => void }) {
  const { busy, error, run } = createAction();
  const open = signal<"change" | "remove" | null>(null);
  const current = signal("");
  const { others } = useAddresses();
  const has = () => Boolean(props.info?.username);
  const close = () => { open.set(null); current.set(""); error.set(""); };
  const confirmed = () => props.info?.confirmed ?? false;
  const start = (what: "change" | "remove") => { props.onChange(); error.set(""); open.set(what); };
  const confirmPasskey = () => void run(async () => { await call("passkey.confirm"); props.onChange(); });
  const remove = () =>
    void run(async () => {
      const typed = confirmed() ? null : current();
      if (typed === "") throw new Error("Enter your current password");
      if (!(await askConfirm({ title: "Remove your password?", body: `You’ll sign in with a passkey only.${others().length > 0 ? " Make sure you have one for every address you use." : ""} Other browsers that used the password are signed out.`, confirm: "Remove password" }))) return;
      await call("password.remove", { current: typed });
      close();
      props.onChange();
    });
  const WithPasskey = () => (
    <If when={props.hasPasskey}>
      <Button testID="confirm-passkey" disabled={busy()} label={busy() ? "Waiting for your passkey…" : "Confirm with a passkey"} onPress={confirmPasskey} />
    </If>
  );
  return (
    <Section
      title="Password"
      hint="Optional. It works in any browser and at every address of this library. Passkeys are the safer choice, because nobody can guess them or trick you into giving them away."
      actions={<If when={props.info && !has() && !open()}><Button testID="add-password" label="Add a password" onPress={() => start("change")} /></If>}
    >
      <If when={has()}>
        <Item
          title={props.info?.username ?? ""}
          note={`${props.info?.lastUsedAt ? `Last used ${date.format(props.info.lastUsedAt)}` : `Set ${date.format(props.info?.changedAt ?? 0)}`}${props.info?.byAdmin ? " · Set with a link from the admin" : ""}`}
        >
          <If when={!open()}>
            <TextButton testID="change-password" label="Change" onPress={() => start("change")} />
            <If when={props.hasPasskey}><TextButton testID="remove-password" label="Remove" onPress={() => start("remove")} /></If>
          </If>
        </Item>
      </If>
      <If when={open() === "change"}>
        <Panel>
          <If
            when={has() || confirmed()}
            else={
              <>
                <Hint>You signed in here a while ago, so confirm first that it’s you.</Hint>
                <WithPasskey />
                <TextButton label="Cancel" onPress={close} />
              </>
            }
          >
            <If when={!confirmed()}>
              <Hint>{props.hasPasskey
                ? "You signed in here a while ago. Confirm with a passkey, or enter your current password."
                : "Forgot your current password? Press “Add another browser” above and open that link here to set a new one."}</Hint>
              <WithPasskey />
            </If>
            <If when={has()}><Hint>Changing it signs you out in your other browsers. Connected apps stay connected; you can disconnect them below.</Hint></If>
            <NewPassword
              username={props.info?.username ?? ""} ask={confirmed() ? undefined : "current"} label={has() ? "Change password" : "Add password"} onCancel={close}
              onSubmit={async (chosen) => {
                await call("password.set", chosen);
                toast(has() ? "Password changed" : "Password added");
                close();
                props.onChange();
              }}
            />
          </If>
        </Panel>
      </If>
      <If when={open() === "remove"}>
        <Panel>
          <If when={!confirmed()}>
            <WithPasskey />
            <PasswordField testID="current-password" label="Current password" value={current()} onChange={(v) => current.set(v)} onSubmit={remove} />
          </If>
          <Button testID="confirm-remove" primary disabled={busy()} label="Remove password" onPress={remove} />
          <TextButton label="Cancel" onPress={close} />
        </Panel>
      </If>
      <ErrorText>{error()}</ErrorText>
    </Section>
  );
}

function Addresses() {
  const { others } = useAddresses();
  return (
    <If when={others().length > 0}>
      <Section title="Other addresses" hint="Your library also opens here. A passkey only works at the address where it was made, so add one for each address you use.">
        <Each of={others()}>
          {(a) => (
            <Item title={hostOf(a())} note="Same account, same photos">
              <TextButton label="Add a passkey there" onPress={() => go(movePath(a()))} />
            </Item>
          )}
        </Each>
      </Section>
    </If>
  );
}

function Devices(props: { version: number; act: Act }) {
  const devices = createResource<Device[]>(() => "/api/devices", () => props.version);
  const remove = (d: Device) =>
    props.act(async () => {
      const sure = await askConfirm({ title: `Disconnect ${d.name}?`, body: "The app there is signed out straight away. Photos on that device stay as they are.", confirm: "Disconnect" });
      if (sure) await send("DELETE", `/api/devices/${d.id}`);
    });
  return (
    <Section title="Connected apps" hint="Phones, tablets and computers where the Photoflare app uses this library. To add one, open the app there.">
      <Each of={devices()} key={(d) => d.id}>
        {(d) => (
          <Item title={d().name} note={`Last used ${date.format(d().lastUsedAt)}`}>
            <TextButton label="Disconnect" onPress={() => void remove(d())} />
          </Item>
        )}
      </Each>
    </Section>
  );
}

function People(props: { version: number; me: string; busy: boolean; act: Act }) {
  const data = createResource<{ people: Person[]; invites: PendingInvite[] }>(() => "/api/people", () => props.version);
  const invite = () =>
    props.act(async () => {
      const name = await askText({ title: "Invite someone", label: "Their name", submit: "Create link", maxLength: 60 });
      if (!name) return;
      const { token } = await send<{ token: string }>("POST", "/api/people/invites", { name });
      void showLink({
        title: `Invite ${name}`,
        body: `Send this link to ${name}. It works once, for ${INVITE_DAYS} days, and gives them their own private library. You won’t be able to see the link again.`,
        url: joinUrl(token),
      });
    });
  const recover = (p: Person) =>
    props.act(async () => {
      const { token } = await send<{ token: string }>("POST", `/api/people/${p.id}/link`);
      void showLink({ title: `New sign-in link for ${p.name}`, body: `Whoever opens this gets into ${p.name}’s account, so only give it to them. There they add a passkey or set a new password, which you never see. It works once, for 24 hours.`, url: joinUrl(token) });
    });
  const block = (p: Person) =>
    props.act(async () => {
      const sure = await askConfirm({
        title: `Block ${p.name}?`, body: "They’re signed out and their share links stop working. Photos they added to other people’s albums are hidden. Nothing is deleted, and you can unblock them at any time.", confirm: "Block",
      });
      if (sure) await send("PATCH", `/api/people/${p.id}`, { blocked: true });
    });
  const remove = (p: Person) =>
    props.act(async () => {
      const sure = await askConfirm({
        title: `Delete ${p.name} and all their photos?`,
        body: `${plural(p.photos, "item")} (${formatBytes(p.bytes)}) will be erased from storage. This can’t be undone.`,
        confirm: "Delete everything",
      });
      if (sure) await send("DELETE", `/api/people/${p.id}`);
    });
  return (
    <Section
      title="People"
      hint="Everyone has their own private library. You see how much they store, not what."
      actions={<Button testID="invite" primary label="Invite someone" disabled={props.busy} onPress={() => void invite()} />}
    >
      <Each of={data()?.people} key={(p) => p.id}>
        {(p) => (
          <Item title={`${p().name}${p().id === props.me ? " (you)" : ""}`} note={`${p().status === "blocked" ? "Blocked · " : ""}${plural(p().photos, "item")}, ${formatBytes(p().bytes)}`}>
            <If when={p().id !== props.me}>
              <If
                when={p().status === "active"}
                else={
                  <>
                    <TextButton label="Unblock" disabled={props.busy} onPress={() => void props.act(() => send("PATCH", `/api/people/${p().id}`, { blocked: false }))} />
                    <TextButton label="Delete" onPress={() => void remove(p())} />
                  </>
                }
              >
                <TextButton label="New sign-in link" disabled={props.busy} onPress={() => void recover(p())} />
                <TextButton label="Block" onPress={() => void block(p())} />
              </If>
            </If>
          </Item>
        )}
      </Each>
      <Each of={data()?.invites} key={(i) => i.id}>
        {(i) => (
          <Item title={i().name} note={`Invited, link expires ${date.format(i().expiresAt)}`}>
            <TextButton label="Cancel invite" disabled={props.busy} onPress={() => void props.act(() => send("DELETE", `/api/people/invites/${i().id}`))} />
          </Item>
        )}
      </Each>
    </Section>
  );
}
