import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Passkey, PendingInvite, Person, User } from "../shared";
import { INVITE_DAYS } from "../shared";
import { request, send } from "./api";
import { formatBytes, plural } from "./format";
import { navigate, useResource } from "./hooks";
import { addPasskey, signIn } from "./passkey";
import { ConfirmDialog, CopyDialog, TextDialog } from "./ui";

/** Runs one action at a time and keeps its error next to the button that caused it. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const Welcome = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="login">
    <div>
      <img src="/icon.svg" alt="" width="48" height="48" />
      <h1>{title}</h1>
      {children}
    </div>
  </main>
);

export function SignIn({ onDone }: { onDone: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <Welcome title="Photoflare">
      <button type="button" className="button primary" disabled={busy} onClick={() => void run(async () => { await signIn(); onDone(); })}>
        {busy ? "Waiting for your passkey…" : "Sign in with a passkey"}
      </button>
      <p className="error" role="alert">{error}</p>
      <p className="hint">New here, or lost your passkey? Ask the person who runs this library for a link.</p>
    </Welcome>
  );
}

export function Join({ token, onDone }: { token: string; onDone: () => void }) {
  const [invite, setInvite] = useState<{ name: string; enrolled: boolean } | string | null>(null);
  useEffect(() => {
    request<{ name: string; enrolled: boolean }>(`/api/invites/${encodeURIComponent(token)}`).then(setInvite, (e: Error) => setInvite(e.message));
  }, [token]);
  const { busy, error, run } = useAction();

  if (invite === null) return null;
  if (typeof invite === "string") {
    return (
      <Welcome title="This link doesn’t work">
        <p>{invite}</p>
        <button type="button" className="button" onClick={() => navigate("/", true)}>Go to sign in</button>
      </Welcome>
    );
  }
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = invite.enrolled ? invite.name : String(new FormData(e.currentTarget).get("name")).trim();
    void run(async () => {
      await addPasskey({ token, name });
      navigate("/", true);
      onDone();
    });
  };
  return (
    <Welcome title={invite.enrolled ? `Add this device, ${invite.name}` : "Welcome to Photoflare"}>
      <p>
        {invite.enrolled
          ? "Create a passkey here to open your library on this device too."
          : "This is your own private library. You’ll sign in with a passkey: your fingerprint, face or device PIN instead of a password."}
      </p>
      <form onSubmit={submit}>
        {!invite.enrolled && (
          <label className="field">
            <span>Your name</span>
            <input name="name" defaultValue={invite.name} required maxLength={60} autoComplete="name" />
          </label>
        )}
        <button className="button primary" disabled={busy}>{busy ? "Waiting for your passkey…" : "Create passkey"}</button>
        <p className="error" role="alert">{error}</p>
      </form>
    </Welcome>
  );
}

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

type Ask =
  | { type: "rename" | "invite" }
  | { type: "remove-passkey"; passkey: Passkey }
  | { type: "block" | "delete"; person: Person }
  | { type: "link"; title: string; body: string; url: string };

const joinUrl = (token: string) => `${location.origin}/join/${token}`;

export function Account({ user, onUserChange, onSignOut }: { user: User; onUserChange: () => void; onSignOut: () => void }) {
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((v) => v + 1);
  const passkeys = useResource<Passkey[]>("/api/account/passkeys", version);
  const [ask, setAsk] = useState<Ask | null>(null);
  const { busy, error, run } = useAction();
  const close = () => setAsk(null);
  const act = (action: () => Promise<unknown>) =>
    run(async () => {
      setAsk(null);
      await action();
      refresh();
    });

  return (
    <div className="account">
      <p className="error" role="alert">{error}</p>
      <section>
        <header>
          <h2>{user.name}</h2>
          <button type="button" className="button" onClick={() => setAsk({ type: "rename" })}>Rename</button>
          <button type="button" className="button" onClick={onSignOut}>Sign out</button>
        </header>
      </section>

      <section>
        <header>
          <h2>Passkeys</h2>
          <button type="button" className="button" disabled={busy} onClick={() => void act(() => addPasskey())}>Add a passkey</button>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const { token } = await send<{ token: string }>("POST", "/api/account/link");
                setAsk({
                  type: "link",
                  title: "Add another device",
                  body: "Open this link on your other device within 24 hours. It works once and opens your library, so don’t send it to anyone else.",
                  url: joinUrl(token),
                });
              })
            }
          >
            Add another device
          </button>
        </header>
        <p className="hint">Keep at least two, so losing one device doesn’t lock you out.</p>
        <ul className="list">
          {passkeys?.map((p) => (
            <li key={p.id}>
              <div>
                <strong>{p.label}</strong>
                <span>
                  {p.current ? "Used for this session" : p.lastUsedAt ? `Last used ${date.format(p.lastUsedAt)}` : `Added ${date.format(p.createdAt)}`}
                </span>
              </div>
              {passkeys.length > 1 && !p.current && (
                <button type="button" className="text-button" onClick={() => setAsk({ type: "remove-passkey", passkey: p })}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      </section>

      {user.isAdmin && <People version={version} me={user.id} busy={busy} setAsk={setAsk} act={act} run={run} />}

      {ask?.type === "rename" && (
        <TextDialog title="Rename yourself" label="Name" initial={user.name} submit="Rename" maxLength={60} onClose={close} onSubmit={(name) => void act(async () => { await send("PATCH", "/api/account", { name }); onUserChange(); })} />
      )}
      {ask?.type === "invite" && (
        <TextDialog
          title="Invite someone" label="Their name" submit="Create link" maxLength={60} onClose={close}
          onSubmit={(name) =>
            void run(async () => {
              const { token } = await send<{ token: string }>("POST", "/api/people/invites", { name });
              refresh();
              setAsk({
                type: "link",
                title: `Invite ${name}`,
                body: `Send this link to ${name}. It works once, for ${INVITE_DAYS} days, and gives them their own private library. You won’t be able to see the link again.`,
                url: joinUrl(token),
              });
            })
          }
        />
      )}
      {ask?.type === "link" && <CopyDialog title={ask.title} body={ask.body} value={ask.url} onClose={close} />}
      {ask?.type === "remove-passkey" && (
        <ConfirmDialog
          title={`Remove “${ask.passkey.label}”?`} body="Anything signed in with it is signed out straight away." confirm="Remove passkey" onClose={close}
          onConfirm={() => void act(() => send("DELETE", `/api/account/passkeys/${ask.passkey.id}`))}
        />
      )}
      {ask?.type === "block" && (
        <ConfirmDialog
          title={`Block ${ask.person.name}?`} body="They’re signed out and their share links stop working. Their photos are kept, and you can unblock them at any time." confirm="Block" onClose={close}
          onConfirm={() => void act(() => send("PATCH", `/api/people/${ask.person.id}`, { blocked: true }))}
        />
      )}
      {ask?.type === "delete" && (
        <ConfirmDialog
          title={`Delete ${ask.person.name} and all their photos?`}
          body={`${plural(ask.person.photos, "item")} (${formatBytes(ask.person.bytes)}) will be erased from storage. This can’t be undone.`}
          confirm="Delete everything" onClose={close}
          onConfirm={() => void act(() => send("DELETE", `/api/people/${ask.person.id}`))}
        />
      )}
    </div>
  );
}

function People({ version, me, busy, setAsk, act, run }: {
  version: number; me: string; busy: boolean; setAsk: (ask: Ask) => void;
  act: (action: () => Promise<unknown>) => Promise<void>; run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const data = useResource<{ people: Person[]; invites: PendingInvite[] }>("/api/people", version);
  const recover = (person: Person) =>
    run(async () => {
      const { token } = await send<{ token: string }>("POST", `/api/people/${person.id}/link`);
      setAsk({
        type: "link",
        title: `New sign-in link for ${person.name}`,
        body: `This adds a passkey to ${person.name}’s account, so only give it to them. It works once, for 24 hours.`,
        url: joinUrl(token),
      });
    });
  return (
    <section>
      <header>
        <h2>People</h2>
        <button type="button" className="button primary" disabled={busy} onClick={() => setAsk({ type: "invite" })}>Invite someone</button>
      </header>
      <p className="hint">Everyone has their own private library. You see how much they store, not what.</p>
      <ul className="list">
        {data?.people.map((p) => (
          <li key={p.id}>
            <div>
              <strong>{p.name}{p.id === me && " (you)"}</strong>
              <span>{p.status === "blocked" && "Blocked · "}{plural(p.photos, "item")}, {formatBytes(p.bytes)}</span>
            </div>
            {p.id !== me && (p.status === "active" ? (
              <>
                <button type="button" className="text-button" disabled={busy} onClick={() => void recover(p)}>New sign-in link</button>
                <button type="button" className="text-button" onClick={() => setAsk({ type: "block", person: p })}>Block</button>
              </>
            ) : (
              <>
                <button type="button" className="text-button" disabled={busy} onClick={() => void act(() => send("PATCH", `/api/people/${p.id}`, { blocked: false }))}>Unblock</button>
                <button type="button" className="text-button" onClick={() => setAsk({ type: "delete", person: p })}>Delete</button>
              </>
            ))}
          </li>
        ))}
        {data?.invites.map((i) => (
          <li key={i.id}>
            <div>
              <strong>{i.name}</strong>
              <span>Invited, link expires {date.format(i.expiresAt)}</span>
            </div>
            <button type="button" className="text-button" disabled={busy} onClick={() => void act(() => send("DELETE", `/api/people/invites/${i.id}`))}>Cancel invite</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

