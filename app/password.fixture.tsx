// The pages for getting in and the Account page by themselves, for password.test.tsx. See import.fixture.tsx.
import { host, mount, View } from "nsh";

import { Account } from "./src/account";
import { setConnection } from "./src/api";
import { CreateAccount, Join, SignIn } from "./src/signin";
import { Questions } from "./src/ui";

const page = (host.params as { page: string }).page;
const done = () => {};

void setConnection({ server: "https://library.test", token: "t", mediaKey: "k" });
mount(() => (
  <View class="flex-1 bg-background px-4">
    {page === "create" ? <CreateAccount onDone={done} />
      : page === "join" ? <Join token="link" onDone={done} />
      : page === "sign-in" ? <SignIn onDone={done} />
      : <Account user={{ id: "u", name: "Ada", isAdmin: false }} busy={false} bottom={0} onUserChange={done} onSignOut={done} />}
    <Questions />
  </View>
));
