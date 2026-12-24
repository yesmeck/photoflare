import { expect, it } from "vitest";
import { normalize, problemWith } from "../app/web/password-rules";

const allowed = async (password: string, username = "ana") => (await problemWith(password, username)) === null;

it("asks for length and nothing else", async () => {
  expect(await problemWith("fourteen chars", "ana")).toContain("at least 15");
  for (const fine of [
    "plum tractor eleven moths", "alllowercasewords", "  spaces count  ", "ÅÄÖ räksmörgås i juni", "密码密语苹果树蓝天白云小河流水人家",
    "🦊🐻🌲🚲🎈🍋🧭🪁🧵🪴🛶🏕️🎻🧊", "7391 0284 5518 6620", "x".repeat(100) + "plum tractor".repeat(12),
  ]) expect(await allowed(fine), fine).toBe(true);
  expect(await problemWith("plum tractor".repeat(30), "ana")).toContain("at most 256");
});

it("refuses common ones, patterns and the obvious", async () => {
  for (const bad of ["1q2w3e4r5t6y7u8i", "QWERTYUIOPASDFGHJKL", "passwordstandard"]) expect(await problemWith(bad, "ana"), bad).toContain("Many people");
  for (const bad of ["aaaaaaaaaaaaaaaaaaaa", "abcabcabcabcabcabc", "123456789012345678", "abcdefghijklmnopqrst", "Passwordpassword", "987654321098765"]) {
    expect(await problemWith(bad, "ana"), bad).toContain("pattern");
  }
  expect(await problemWith("anabelle.jones1", "anabelle.jones")).toContain("username");
  expect(await problemWith("photoflare-12345", "ana")).toContain("name of this app");
  expect(await allowed("photoflare keeps my otters", "ana")).toBe(true);
});

it("treats the two ways of writing an accent as the same", () => {
  expect(normalize("cafe\u0301")).toBe(normalize("café"));
});
