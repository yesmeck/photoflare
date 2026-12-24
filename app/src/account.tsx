// Who is signed in, what can get into the account, and for the admin, who else has a library here.
import { host, openUrl, Scroll, signal, Text, View, type JSX } from "nsh";

import { INVITE_DAYS, type Device, type Passkey, type PendingInvite, type Person, type User } from "../../src/shared";
import { connection, send } from "./api";
import { createResource } from "./feed";
import { formatBytes, plural } from "./format";
import { go, hostOf, isWeb, movePath, page } from "./route";
import { createAction, useAddresses } from "./signin";
import { appVersion, check, InstallButton, updates, updateStatus } from "./updates";
import { askConfirm, askText, Button, ErrorText, Heading, Hint, showLink, TextButton } from "./ui";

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
        <If
          when={isWeb}
          else={
            <>
            <Section title="Passkeys and devices" hint="Passkeys, connected devices and invitations are managed in the browser, where your passkey is.">
              <View class="flex-row"><Button icon="open" label="Open in browser" onPress={() => void openUrl(`${pageOrigin()}/account`)} /></View>
            </Section>
            <If when={appVersion()}>
              <Section title={`Photoflare ${appVersion()}`} hint={updateStatus()}>
                <View class="flex-row flex-wrap gap-2">
                  <InstallButton busy={props.busy} />
                  <Button testID="check-updates" label="Check for updates" disabled={updates.doing() !== null} onPress={() => void check()} />
                </View>
              </Section>
            </If>
            </>
          }
        >
          <Passkeys version={version()} busy={busy()} act={act} />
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

function Passkeys(props: { version: number; busy: boolean; act: Act }) {
  const passkeys = createResource<Passkey[]>(() => "/api/account/passkeys", () => props.version);
  const link = () =>
    props.act(async () => {
      const { token } = await send<{ token: string }>("POST", "/api/account/link");
      void showLink({
        title: "Add another browser",
        body: "Open this link in your other browser within 24 hours. It works once and opens your library, so don’t send it to anyone else.",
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
      <Each of={passkeys()} key={(p) => p.id}>
        {(p) => (
          <Item title={p().label} note={p().current ? "Used for this session" : p().lastUsedAt ? `Last used ${date.format(p().lastUsedAt!)}` : `Added ${date.format(p().createdAt)}`}>
            <If when={(passkeys()?.length ?? 0) > 1 && !p().current}>
              <TextButton label="Remove" onPress={() => void remove(p())} />
            </If>
          </Item>
        )}
      </Each>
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
      void showLink({ title: `New sign-in link for ${p.name}`, body: `This adds a passkey to ${p.name}’s account, so only give it to them. It works once, for 24 hours.`, url: joinUrl(token) });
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
