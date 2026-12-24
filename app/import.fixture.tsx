// The import page by itself, for import.test.tsx. In a browser the app asks its own server without naming it, which the
// network of a test can't answer, so here the server has a name.
import { mount, View } from "nsh";

import { setConnection } from "./src/api";
import { Import } from "./src/import";
import { Questions } from "./src/ui";

void setConnection({ server: "https://library.test", token: "t", mediaKey: "k" });
mount(() => (
  <View class="flex-1 bg-background px-4">
    <Import admin bottom={0} onImported={() => {}} />
    <Questions />
  </View>
));
