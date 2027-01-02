import { expect, it } from "vitest";
import { decodeTile } from "./vectorTile";

// Kleiner Schreiber für Vector Tiles
const varint = (v: number): number[] => (v < 128 ? [v] : [(v % 128) + 128, ...varint(Math.floor(v / 128))]);
const bytes = (no: number, b: number[]) => [...varint(no * 8 + 2), ...varint(b.length), ...b];
const text = (s: string) => [...new TextEncoder().encode(s)];
const zigzag = (v: number) => (v < 0 ? -2 * v - 1 : 2 * v);

/** Ebene mit einem Objekt der Art `class`. */
function layer(name: string, kind: string, type: number, commands: number[]): number[] {
  const feature = [...bytes(2, [0, 0]), 3 * 8, type, ...bytes(4, commands.flatMap(varint))];
  return bytes(3, [...bytes(1, text(name)), ...bytes(2, feature), ...bytes(3, text("class")), ...bytes(4, bytes(1, text(kind))), 5 * 8, ...varint(512)]);
}

it("liest Flächen und Linien der gewünschten Ebenen", () => {
  const ring = [9, zigzag(10), zigzag(20), 18, zigzag(300), zigzag(0), zigzag(0), zigzag(-5), 15];
  const line = [9, 2, 2, 10, 4, 4, 9, 2, 2, 10, 6, 6];
  const tile = decodeTile(new Uint8Array([...layer("water", "lake", 3, ring), ...layer("transportation", "primary", 2, line), ...layer("poi", "x", 1, [9, 2, 2])]), ["water", "transportation"]);
  expect([...tile.keys()]).toEqual(["water", "transportation"]);
  expect(tile.get("water")).toEqual({ extent: 512, features: [{ kind: "lake", type: 3, paths: [[10, 20, 310, 20, 310, 15]] }] });
  expect(tile.get("transportation")!.features[0]).toEqual({ kind: "primary", type: 2, paths: [[1, 1, 3, 3], [4, 4, 7, 7]] });
  expect(decodeTile(new Uint8Array(), ["water"]).size).toBe(0);
});

it("meldet beschädigte Kacheln", () => {
  for (const b of [[0x1a, 0xff], [0x1a, 5, 1], [0x1b]]) expect(() => decodeTile(new Uint8Array(b), ["water"])).toThrow();
});
