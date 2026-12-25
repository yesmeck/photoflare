import { batch, mount, signal, UrlScheme, View } from "nsh";
import { Window } from "nsh/desktop";

import type { SetupState, User } from "../src/shared";
import { ApiError, connection, loadConnection, request, send, setConnection, setSignedOutHandler } from "./src/api";
import { Invited } from "./src/contributors";
import { forgetDevice } from "./src/device";
import { Main } from "./src/main";
import { isWeb, movingTo, restart, route } from "./src/route";
import { SharedAlbum } from "./src/shared-album";
import { Approve, Connect, CreateAccount, Join, Move, SetupClosed, SignIn } from "./src/signin";
import { Button, Empty, Questions, Toasts } from "./src/ui";
import { followUpdates } from "./src/updates";

/** The link that brings an approved connection back from the browser. */
const link = signal<string | null>(null);
if (!isWeb) UrlScheme.on("open", ({ url }) => link.set(url));

/** For a browser that isn't signed in. */
const Entrance = (props: { setup: SetupState | null; onDone: () => void }) => (
  <If when={props.setup} else={<SignIn onDone={props.onDone} />}>
    <If when={props.setup === "open"} else={<SetupClosed onRetry={props.onDone} />}><CreateAccount onDone={props.onDone} /></If>
  </If>
);

function Gate(props: { joining?: string }) {
  const user = signal<User | null | undefined>(undefined);
  /** Set while nobody has made the first account of a new library. */
  const setup = signal<SetupState | null>(null);
  const error = signal("");
  /** The token of a link that lets someone with an account add to an album. */
  const invitation = () => route().pathname.match(/^\/invited\/([^/]+)$/)?.[1];
  const load = async () => {
    error.set("");
    try {
      await loadConnection();
      if (!isWeb && !connection()) return user.set(null);
      const session = await request<{ user: User | null; setup?: SetupState | null }>("/api/session");
      batch(() => { setup.set(session.setup ?? null); user.set(session.user); });
    } catch (err) {
      // Signed out is already handled.
      if (!(err instanceof ApiError && err.status === 401)) error.set((err as Error).message);
    }
  };
  const leave = async () => {
    if (!isWeb) {
      await forgetDevice();
      await setConnection(null);
    }
    user.set(null);
    restart();
  };
  setSignedOutHandler(() => void leave());
  const signOut = async () => {
    // Disconnected here even when the server can't be told; it can then be done from the browser.
    await (isWeb ? send("POST", "/api/logout") : send("DELETE", "/api/devices/current")).catch(() => {});
    await leave();
  };
  void load();
  return (
    <If
      when={!error()}
      else={
        <Empty title="Photoflare didn’t load" body={error()}>
          <Button label="Try again" onPress={() => void load()} />
        </Empty>
      }
    >
      <If when={!props.joining} else={<Join token={props.joining!} onDone={() => void load()} />}>
        <If when={user() === null}>{isWeb ? <Entrance setup={setup()} onDone={() => void load()} /> : <Connect onDone={() => void load()} link={link} />}</If>
        {/* Made anew for another person, so nothing of one library survives into the next. */}
        <Each of={user() ? [user()!] : []} key={(u) => u.id}>
          {(u) => (
            <If when={route().pathname !== "/connect" && !invitation()} else={invitation() ? <Invited token={invitation()!} /> : <Approve userName={u().name} />}>
              <If when={!movingTo()} else={<Move to={movingTo()!} />}>
                <Main user={u()} onUserChange={() => void load()} onSignOut={() => void signOut()} />
              </If>
            </If>
          )}
        </Each>
      </If>
    </If>
  );
}

function App() {
  followUpdates();
  const part = (n: number) => route().pathname.split("/")[n];
  return (
    <View class="flex-1 bg-background">
      <If when={part(1) === "s" && part(2)} else={<Gate joining={part(1) === "join" ? part(2) : undefined} />}>
        <SharedAlbum token={part(2)!} />
      </If>
      <Toasts />
      <Questions />
    </View>
  );
}

mount(() => (
  <Window id="main">
    <App />
  </Window>
));
