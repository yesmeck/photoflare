// The app's controls: icons, buttons, fields, the questions it asks and the short messages it shows.
import { Clipboard, Image, safeArea, Scroll, signal, Text, token, View, windowSize, type AutoComplete, type JSX, type Tokens } from "nsh";
import { Button as Press, Dialog, Input } from "nsh/base";

import { iconSource, type IconName } from "./icons";

export type { IconName };

type Tone = keyof Tokens;

/** The margin beside a page, which its list runs into so the scrollbar covers nothing. */
export const EDGE_GAP = 16;

/** Wide windows have a sidebar; narrow ones have tabs at the bottom. */
export const isWide = () => windowSize().width >= 760;

export function Icon(props: { name: IconName; size?: number; tone?: Tone; filled?: boolean }) {
  return (
    <Image
      src={iconSource(props.name, props.filled ?? false)}
      fadeDuration={0}
      style={{ width: props.size ?? 20, height: props.size ?? 20, tintColor: token(props.tone ?? "foreground") as string }}
    />
  );
}

export function IconButton(props: {
  icon: IconName; label: string; onPress: () => void; filled?: boolean; pressed?: boolean; tone?: Tone; disabled?: boolean; testID?: string; class?: string;
}) {
  return (
    <Press
      testID={props.testID}
      accessibilityLabel={props.label}
      selected={props.pressed}
      disabled={props.disabled}
      onPress={props.onPress}
      class={`h-11 w-11 items-center justify-center rounded-lg hover:bg-muted-foreground/20 active:bg-muted-foreground/30 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-ring ${props.class ?? ""}`}
    >
      <Icon name={props.icon} filled={props.filled} tone={props.pressed ? (props.tone?.startsWith("stage") ? "stage-primary" : "primary") : props.tone} />
    </Press>
  );
}

export function Button(props: { label: string; onPress: () => void; primary?: boolean; icon?: IconName; disabled?: boolean; testID?: string }) {
  return (
    <Press
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      class={`min-h-10 flex-row items-center justify-center gap-2 rounded-lg border px-3.5 active:opacity-80 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
        props.primary ? "border-transparent bg-primary hover:opacity-90" : "border-border bg-secondary hover:bg-accent"
      }`}
    >
      <If when={props.icon}>
        <Icon name={props.icon!} size={18} tone={props.primary ? "primary-foreground" : "foreground"} />
      </If>
      <Text class={`text-[15px] font-semibold ${props.primary ? "text-primary-foreground" : "text-secondary-foreground"}`}>{props.label}</Text>
    </Press>
  );
}

export function TextButton(props: { label: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  return (
    <Press
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={6}
      class="min-h-8 justify-center rounded px-1 active:opacity-70 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <Text class="text-[15px] font-semibold text-primary">{props.label}</Text>
    </Press>
  );
}

export const Title = (props: { children: string }) => (
  <Text role="header" accessibilityLevel={1} class="text-[28px] font-semibold tracking-tight text-foreground">{props.children}</Text>
);
export const Heading = (props: { children: string }) => (
  <Text role="header" accessibilityLevel={2} class="text-lg font-semibold text-foreground">{props.children}</Text>
);
export const Hint = (props: { children: string }) => <Text class="text-[15px] text-muted-foreground">{props.children}</Text>;
export const ErrorText = (props: { children: string }) => (
  <Text accessibilityLiveRegion="assertive" class="text-[15px] text-primary">{props.children}</Text>
);

export const FIELD = "min-h-10 rounded-lg border border-border bg-background px-3 py-2 text-[16px] text-foreground placeholder:text-muted-foreground focus:border-ring";

export function Field(props: {
  label: string; value: string; onChange: (value: string) => void; onSubmit?: () => void; autoFocus?: boolean; maxLength?: number;
  placeholder?: string; code?: boolean; testID?: string; autoComplete?: AutoComplete; masked?: boolean; action?: JSX.Element;
}) {
  return (
    <View class="gap-1.5">
      <View class="flex-row items-center justify-between">
        <Text class="text-[13px] text-muted-foreground">{props.label}</Text>
        {props.action}
      </View>
      <Input
        testID={props.testID}
        accessibilityLabel={props.label}
        value={props.value}
        onChange={(e) => props.onChange(e.value)}
        onSubmit={() => props.onSubmit?.()}
        autoFocus={props.autoFocus}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
        autoCapitalize={props.code ? "none" : "sentences"}
        autoCorrect={!props.code}
        autoComplete={props.autoComplete}
        masked={props.masked}
        returnKeyType="done"
        class={FIELD}
      />
    </View>
  );
}

/** Can be shown while typing, instead of being asked for twice. */
export function PasswordField(props: { label: string; value: string; onChange: (value: string) => void; onSubmit: () => void; isNew?: boolean; testID: string }) {
  const shown = signal(false);
  return (
    <Field
      testID={props.testID} code label={props.label} value={props.value} onChange={props.onChange} onSubmit={props.onSubmit}
      masked={!shown()} autoComplete={props.isNew ? "new-password" : "current-password"}
      action={<TextButton label={shown() ? "Hide" : "Show"} onPress={() => shown.set(!shown())} />}
    />
  );
}

/** Runs one action at a time and keeps its error next to the button that caused it. */
export function createAction() {
  const busy = signal(false);
  const error = signal("");
  const run = async (action: () => Promise<unknown>) => {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await action();
    } catch (err) {
      error.set((err as Error).message);
    } finally {
      busy.set(false);
    }
  };
  return { busy, error, run };
}

export function Tick(props: { on: boolean; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Press
      role="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.on }}
      disabled={props.disabled}
      onPress={props.onPress}
      class="h-11 w-11 items-center justify-center rounded-lg disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <View class={`h-6 w-6 items-center justify-center rounded-md border ${props.on ? "border-primary bg-primary" : "border-muted-foreground"}`}>
        <If when={props.on}><Icon name="check" size={16} tone="primary-foreground" /></If>
      </View>
    </Press>
  );
}

export function Empty(props: { title: string; body: string; children?: JSX.Element }) {
  return (
    <View class="w-full max-w-[440px] items-center gap-2 self-center px-5 pt-28">
      <Text role="header" class="text-center text-xl font-semibold text-foreground">{props.title}</Text>
      <Text class="text-center text-[15px] text-muted-foreground">{props.body}</Text>
      <View class="mt-2 flex-row gap-2">{props.children}</View>
    </View>
  );
}

// ---- Messages ----

const message = signal<{ text: string; undo?: () => void } | null>(null);
let hideAt: ReturnType<typeof setTimeout> | undefined;

export function toast(text: string, undo?: () => void) {
  clearTimeout(hideAt);
  message.set({ text, undo });
  hideAt = setTimeout(() => message.set(null), 7000);
}

export function Toasts() {
  return (
    <If when={message()}>
      <View class="absolute inset-x-3 items-center" style={{ bottom: safeArea().bottom + (isWide() ? 24 : 76), zIndex: 50, pointerEvents: "box-none" }}>
        <View testID="toast" accessibilityLiveRegion="polite" class="max-w-full flex-row items-center gap-3 rounded-lg bg-foreground px-4 py-2.5 shadow-lg">
          <Text class="shrink text-[15px] text-background">{message()?.text ?? ""}</Text>
          <If when={message()?.undo}>
            <Press accessibilityLabel="Undo" hitSlop={8} onPress={() => { message()?.undo?.(); message.set(null); }}>
              <Text class="text-[15px] font-semibold text-background underline">Undo</Text>
            </Press>
          </If>
        </View>
      </View>
    </If>
  );
}

// ---- Questions, asked one at a time from anywhere ----

interface TextQuestion { title: string; label: string; initial?: string; submit: string; maxLength?: number; suggestions?: string[] }
interface ConfirmQuestion { title: string; body: string; confirm: string }
interface ChoiceQuestion { title: string; choices: { id: string; label: string; note?: string }[]; other?: string }
interface LinkMessage { title: string; body: string; url: string; other?: string }

type Question =
  | { kind: "text"; ask: TextQuestion }
  | { kind: "confirm"; ask: ConfirmQuestion }
  | { kind: "choice"; ask: ChoiceQuestion }
  | { kind: "link"; ask: LinkMessage };

const question = signal<(Question & { answer: (value: string | null) => void }) | null>(null);

const put = (q: Question) =>
  new Promise<string | null>((resolve) => {
    question()?.answer(null);
    question.set({ ...q, answer: (value) => { question.set(null); resolve(value); } });
  });

export const askText = (ask: TextQuestion) => put({ kind: "text", ask });
export const askConfirm = async (ask: ConfirmQuestion) => (await put({ kind: "confirm", ask })) !== null;
/** Resolves with the choice's id, `"other"` for the extra button, or `null`. */
export const askChoice = (ask: ChoiceQuestion) => put({ kind: "choice", ask });
/** Shows a link to hand to someone. Resolves with `"other"` when the extra button was pressed. */
export const showLink = (ask: LinkMessage) => put({ kind: "link", ask });
export const asking = () => question() !== null;

export function Questions() {
  return (
    <Dialog
      open={question() !== null}
      animation="fade"
      onOpenChange={() => question()?.answer(null)}
      accessibilityLabel={question()?.ask.title}
      role={question()?.kind === "confirm" ? "alertdialog" : "dialog"}
      backdropClass="bg-black/50"
      class="m-auto max-h-[80%] w-[92%] max-w-[440px] gap-4 rounded-xl bg-card p-5 shadow-2xl"
    >
      <Each of={question() ? [question()!] : []}>
        {(q) => {
          const now = q();
          switch (now.kind) {
            case "text": return <TextForm ask={now.ask} answer={now.answer} />;
            case "confirm": return <ConfirmForm ask={now.ask} answer={now.answer} />;
            case "choice": return <ChoiceForm ask={now.ask} answer={now.answer} />;
            case "link": return <LinkForm ask={now.ask} answer={now.answer} />;
          }
        }}
      </Each>
    </Dialog>
  );
}

const Actions = (props: { children: JSX.Element }) => <View class="flex-row flex-wrap justify-end gap-2">{props.children}</View>;

function TextForm(props: { ask: TextQuestion; answer: (value: string | null) => void }) {
  const { ask, answer } = props;
  const value = signal(ask.initial ?? "");
  const submit = () => value().trim() && answer(value().trim());
  return (
    <>
      <Heading>{ask.title}</Heading>
      <Field label={ask.label} value={value()} onChange={(v) => value.set(v)} onSubmit={submit} autoFocus maxLength={ask.maxLength ?? 100} testID="answer" />
      <Suggestions all={ask.suggestions ?? []} typed={value()} onPick={(v) => answer(v)} />
      <Actions>
        <Button label="Cancel" onPress={() => answer(null)} />
        <Button primary label={ask.submit} onPress={submit} disabled={!value().trim()} />
      </Actions>
    </>
  );
}

/** Known values that contain what is being typed. */
export function Suggestions(props: { all: string[]; typed: string; onPick: (value: string) => void }) {
  const shown = () => {
    const typed = props.typed.trim().toLowerCase();
    return props.all.filter((value) => value !== typed && value.includes(typed)).slice(0, 8);
  };
  return (
    <If when={shown().length > 0}>
      <View class="flex-row flex-wrap gap-1.5">
        <Each of={shown()}>
          {(value) => (
            <Press accessibilityLabel={value()} onPress={() => props.onPick(value())} class="rounded-full bg-muted px-3 py-1.5 active:opacity-70">
              <Text class="text-[13px] text-foreground">{value()}</Text>
            </Press>
          )}
        </Each>
      </View>
    </If>
  );
}

const ConfirmForm = (props: { ask: ConfirmQuestion; answer: (value: string | null) => void }) => (
  <>
    <Heading>{props.ask.title}</Heading>
    <Hint>{props.ask.body}</Hint>
    <Actions>
      <Button label="Cancel" onPress={() => props.answer(null)} />
      <Button testID="confirm" primary label={props.ask.confirm} onPress={() => props.answer("yes")} />
    </Actions>
  </>
);

const ChoiceForm = (props: { ask: ChoiceQuestion; answer: (value: string | null) => void }) => (
  <>
    <Heading>{props.ask.title}</Heading>
    <Scroll class="max-h-[340px] shrink">
      <Each of={props.ask.choices}>
        {(choice) => (
          <Press
            accessibilityLabel={choice().label}
            onPress={() => props.answer(choice().id)}
            class="min-h-11 flex-row items-center gap-3 rounded-lg px-2.5 hover:bg-muted active:bg-muted"
          >
            <Text class="flex-1 text-[15px] text-foreground" style={{ numberOfLines: 1 }}>{choice().label}</Text>
            <Text class="text-[13px] text-muted-foreground">{choice().note ?? ""}</Text>
          </Press>
        )}
      </Each>
    </Scroll>
    <Actions>
      <Button label="Cancel" onPress={() => props.answer(null)} />
      <If when={props.ask.other}>
        <Button primary label={props.ask.other!} onPress={() => props.answer("other")} />
      </If>
    </Actions>
  </>
);

function LinkForm(props: { ask: LinkMessage; answer: (value: string | null) => void }) {
  const state = signal("Copy link");
  const copy = async () => state.set((await Clipboard.writeText(props.ask.url)) === "failed" ? "Select it and copy" : "Copied");
  return (
    <>
      <Heading>{props.ask.title}</Heading>
      <Hint>{props.ask.body}</Hint>
      <Input testID="link" accessibilityLabel="Link" value={props.ask.url} readonly selectTextOnFocus class={FIELD} />
      <Actions>
        <Button label={props.ask.other ?? "Done"} onPress={() => props.answer(props.ask.other ? "other" : null)} />
        <Button primary label={state()} onPress={() => void copy()} />
      </Actions>
    </>
  );
}
