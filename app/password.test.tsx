import { expect, open, test } from "nsh/test";

// Passkeys come first everywhere. A password is there for those who ask for it.

const SERVER = "https://library.test";
const passkey = { id: "k", label: "Laptop", createdAt: 1, lastUsedAt: null, current: true };
const none = { username: null, lastUsedAt: null, changedAt: null, byAdmin: false, confirmed: true };

async function start(page: string, options: { password?: object; passkeys?: object[]; invite?: object } = {}) {
  const app = await open("./password.fixture.tsx", {
    platform: "web",
    width: 390,
    height: 1600,
    locale: "en-US",
    host: {
      params: { page },
      handlers: {
        page: { origin: SERVER, hover: false }, "passkey.add": null, "passkey.signIn": null, "passkey.confirm": null,
        "password.signIn": null, "password.set": null, "password.remove": null,
      },
    },
    network: {
      [`${SERVER}/api/addresses`]: { body: [] },
      [`${SERVER}/api/devices`]: { body: [] },
      [`${SERVER}/api/invites/link`]: { body: options.invite ?? { name: "Ada", enrolled: false, username: null } },
      [`${SERVER}/api/account/passkeys`]: { body: options.passkeys ?? [passkey] },
      [`${SERVER}/api/account/password`]: { body: { ...none, ...options.password } },
    },
  });
  const calls = () => app.host.calls().filter((c) => /^pass/.test(c.name)).map((c) => [c.name, c.data]);
  const says = (text: string) => app.texts().some((shown) => shown.includes(text));
  return { app, calls, says };
}

test("the first person makes an account with a passkey unless they ask for a password", async () => {
  const { app, calls } = await start("create");
  await app.waitFor("Create your account");
  expect(app.shows("id:new-password")).toBe(false);
  await app.press("id:create");
  await app.waitFor("Enter your name first");
  await app.type("id:name", "Zoë B");
  await app.press("id:create");
  expect(calls()).toEqual([["passkey.add", { first: true, name: "Zoë B" }]]);
  await app.press("id:use-password");
  await app.type("id:new-password", "plum tractor eleven moths");
  await app.press("id:set-password");
  expect(calls().at(-1)).toEqual(["password.set", { username: "zoe.b", password: "plum tractor eleven moths", join: { first: true, name: "Zoë B" } }]);
});

test("a link into an account with a password says what a new one does", async () => {
  const { app, calls, says } = await start("join", { invite: { name: "Ada", enrolled: true, username: "ada" } });
  await app.waitFor("Add this device, Ada");
  await app.press("Set a new password instead");
  expect(says("The old password stops working")).toBe(true);
  await app.type("id:new-password", "quiet harbour under glass");
  await app.press("id:set-password");
  expect(calls()).toEqual([["password.set", { username: "ada", password: "quiet harbour under glass", join: { token: "link", name: "Ada" } }]]);
});

test("signing in offers the passkey first, and says that others need an invitation", async () => {
  const { app, calls, says } = await start("sign-in");
  await app.waitFor("Sign in with a passkey");
  expect(says("You need an invitation from the person who runs this library")).toBe(true);
  await app.press("id:use-password");
  await app.type("id:username", " ada ");
  await app.type("id:password", " spaces count ");
  await app.press("id:password-sign-in");
  expect(calls()).toEqual([["password.signIn", { username: "ada", password: " spaces count " }]]);
});

test("the last way to sign in can't be removed", async () => {
  const only = await start("account");
  await only.app.waitFor("Laptop");
  expect(only.app.shows("id:add-password")).toBe(true);
  expect(only.app.shows("Remove")).toBe(false);
  const password = await start("account", { passkeys: [], password: { username: "ada", changedAt: 1 } });
  await password.app.waitFor("id:change-password");
  expect(password.app.shows("id:remove-password")).toBe(false);
});

test("a change asks for the current password, or a passkey, unless someone just signed in", async () => {
  const old = await start("account", { password: { username: "ada", changedAt: 1, confirmed: false } });
  await old.app.waitFor("id:change-password");
  await old.app.press("id:change-password");
  await old.app.waitFor("id:confirm-passkey");
  await old.app.type("id:new-password", "quiet harbour under glass");
  await old.app.press("id:set-password");
  await old.app.waitFor("Enter your current password");
  await old.app.type("id:current-password", "plum tractor eleven moths");
  await old.app.press("id:set-password");
  expect(old.calls()).toEqual([["password.set", { username: "ada", password: "quiet harbour under glass", current: "plum tractor eleven moths" }]]);

  const recent = await start("account", { password: { username: "ada", changedAt: 1, confirmed: true } });
  await recent.app.waitFor("id:change-password");
  await recent.app.press("id:change-password");
  await recent.app.waitFor("id:new-password");
  expect(recent.app.shows("id:current-password")).toBe(false);
});
