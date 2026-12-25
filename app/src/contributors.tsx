// Albums several people can add to: who they are, inviting them, and what someone sees who was invited.
import { Scroll, signal, View } from "nsh";

import { INVITE_DAYS, type Album, type AlbumInvite, type AlbumPeople } from "../../src/shared";
import { date, Item, pageOrigin, Section } from "./account";
import { request, send } from "./api";
import { createResource } from "./feed";
import { plural } from "./format";
import type { Library } from "./library";
import { back, go } from "./route";
import { Welcome } from "./signin";
import { askConfirm, askText, Button, createAction, Empty, ErrorText, Hint, IconButton, showLink, TextButton, Title } from "./ui";

export function AlbumPeoplePage(props: { lib: Library; bottom: number }) {
  const { lib } = props;
  const id = () => {
    const view = lib.view();
    return view.kind === "people" ? view.value : null;
  };
  const album = () => lib.albums()?.find((a) => a.id === id());
  return (
    <Scroll class="-mr-4 flex-1" testID="album-people">
      <View class="max-w-[736px] pr-4" style={{ paddingBottom: props.bottom }}>
        <Each of={album() ? [album()!] : []} key={(a) => a.id}>
          {(a) => <People lib={lib} album={a()} />}
        </Each>
        <If when={lib.albums() && !album()}>
          <Empty title="This album isn’t here" body="It may have been deleted, or you’re no longer one of the people who add to it." />
        </If>
      </View>
    </Scroll>
  );
}

function People(props: { lib: Library; album: Album }) {
  const { lib } = props;
  const base = `/api/albums/${props.album.id}`;
  const mine = () => props.album.owner === null;
  const version = signal(0);
  const people = createResource<AlbumPeople>(() => `${base}/people`, version);
  const { busy, error, run } = createAction();
  const act = (action: () => Promise<unknown>) =>
    void run(async () => {
      await action();
      version.update((v) => v + 1);
      lib.recount();
    });

  const invite = () =>
    act(async () => {
      const name = await askText({ title: "Invite someone to add photos", label: "Their name", submit: "Create link", maxLength: 60 });
      if (!name) return;
      const { token } = await send<{ token: string }>("POST", `${base}/invites`, { name });
      void showLink({
        title: `Invite ${name}`,
        body: `Send this link to ${name}. It works once, for ${INVITE_DAYS} days, and needs an account here. You won’t be able to see the link again.`,
        url: `${pageOrigin()}/invited/${token}`,
      });
    });
  const remove = (p: AlbumPeople["contributors"][number]) =>
    act(async () => {
      const sure = await askConfirm({
        title: `Remove ${p.name}?`,
        body: `${p.photos ? `${plural(p.photos, "item")} they added will leave the album. ` : ""}Their photos stay in their own library, and they can’t see this album any more.`,
        confirm: "Remove",
      });
      if (sure) await send("DELETE", `${base}/people/${encodeURIComponent(p.id)}`);
    });
  return (
    <>
      <View class="flex-row items-center gap-x-1 pb-1.5 pt-3">
        <IconButton icon="left" label="Back" onPress={() => back(`/albums/${props.album.id}`)} class="-ml-3" />
        <View class="min-w-0 flex-1"><Title>{props.album.title}</Title></View>
      </View>
      <ErrorText>{error()}</ErrorText>
      <Section
        title="People"
        hint={
          mine()
            ? "They can add photos and remove their own. When someone leaves or is removed, the photos they added leave with them."
            : "Everyone here can add photos and remove their own. If you leave, the photos you added leave with you."
        }
        actions={mine() ? <Button testID="invite" primary label="Invite someone" disabled={busy()} onPress={invite} /> : <Button label="Leave album" onPress={() => void lib.leaveAlbum(props.album)} />}
      >
        <Item title={mine() ? `${lib.user.name} (you)` : props.album.owner!} note="Owner" />
        <Each of={people()?.contributors} key={(p) => p.id}>
          {(p) => (
            <Item title={`${p().name}${p().id === lib.user.id ? " (you)" : ""}`} note={`${plural(p().photos, "item")} added`}>
              <If when={mine()}><TextButton label="Remove" disabled={busy()} onPress={() => remove(p())} /></If>
            </Item>
          )}
        </Each>
        <Each of={people()?.invites} key={(i) => i.id}>
          {(i) => (
            <Item title={i().name} note={`Invited, link expires ${date.format(i().expiresAt)}`}>
              <TextButton label="Cancel invite" disabled={busy()} onPress={() => act(() => send("DELETE", `${base}/invites/${i().id}`))} />
            </Item>
          )}
        </Each>
      </Section>
    </>
  );
}

/** Opened from a link, by someone who is signed in. */
export function Invited(props: { token: string }) {
  const path = `/api/album-invites/${encodeURIComponent(props.token)}`;
  const invite = signal<AlbumInvite | null>(null);
  const problem = signal("");
  request<AlbumInvite>(path).then(
    (found) => (found.joined ? go(`/albums/${found.id}`, { replace: true }) : invite.set(found)),
    (e: Error) => problem.set(e.message),
  );
  const { busy, error, run } = createAction();
  const accept = () =>
    void run(async () => {
      const { id } = await send<{ id: string }>("POST", path);
      go(`/albums/${id}`, { replace: true });
    });
  return (
    <>
      <If when={problem()}>
        <Welcome title="This link doesn’t work">
          <Hint>{problem()}</Hint>
          <Button label="Go to your library" onPress={() => go("/", { replace: true })} />
        </Welcome>
      </If>
      <If when={invite()}>
        <Welcome title={`Add to “${invite()?.title}”`}>
          <Hint>{`${invite()?.owner} invites you to add photos to this album. The photos you add stay in your library, and you can take them out at any time.`}</Hint>
          <Hint>
            {`People in the album see resized copies of what you add, with your name but without location or camera data. ${
              invite()?.viaLink ? "Anyone with the album’s link can look at it too." : `${invite()?.owner} can also share the album by link.`
            }`}
          </Hint>
          <View class="flex-row gap-2">
            <Button label="Not now" onPress={() => go("/", { replace: true })} />
            <Button testID="accept" primary disabled={busy()} label="Join album" onPress={accept} />
          </View>
          <ErrorText>{error()}</ErrorText>
        </Welcome>
      </If>
    </>
  );
}
