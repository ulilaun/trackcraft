// Windows unterscheidet Groß- und Kleinschreibung nicht: `Foo.tsx` neben `foo.ts` baut unter Linux, im Windows-Release aber nicht.
import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

/** Namen ohne Endung, die sich in einem Ordner nur in der Schreibweise unterscheiden. */
function collisions(files: string[]): string[] {
  const seen = new Map<string, string>();
  return files.flatMap((f) => {
    const name = f.replace(/\.(tsx?|css|json)$/, "");
    const first = seen.get(name.toLowerCase());
    seen.set(name.toLowerCase(), name);
    return first && first !== name ? [`${first} / ${name}`] : [];
  });
}

it("Dateinamen bleiben auch ohne Groß- und Kleinschreibung eindeutig", () => {
  const src = path.resolve(__dirname);
  expect(collisions(readdirSync(src, { recursive: true, encoding: "utf8" }))).toEqual([]);
  expect(collisions(["a/Foo.tsx", "a/foo.ts", "b/foo.ts"])).toEqual(["a/Foo / a/foo"]);
});
