// Vektorkacheln (Mapbox Vector Tile, Protobuf) lesen, nur was das Kartenbild im Höhenprofil-Fenster braucht (#128, RFC-0020).

export interface TileFeature {
  /** Merkmal `class` im Schema OpenMapTiles. */
  kind: string;
  /** 1 Punkt, 2 Linie, 3 Fläche. */
  type: number;
  /** Linienzüge oder Ringe, je als x, y, x, y … in Kacheleinheiten. */
  paths: number[][];
}

export interface TileLayer {
  /** Kantenlänge der Kachel in ihren Einheiten. */
  extent: number;
  features: TileFeature[];
}

class Reader {
  constructor(
    private readonly b: Uint8Array,
    private p = 0,
    private readonly end = b.length,
  ) {}
  get more() {
    return this.p < this.end;
  }
  varint(): number {
    let v = 0;
    for (let f = 1; ; f *= 128) {
      if (this.p >= this.end || f > 2 ** 63) throw new Error("Kachel beschädigt");
      const c = this.b[this.p++]!;
      v += (c & 127) * f;
      if (c < 128) return v;
    }
  }
  /** Ruft `on` je Feld auf; `sub` liest dessen Inhalt. */
  fields(on: (no: number, value: number, sub: Reader) => void) {
    while (this.more) {
      const key = this.varint();
      const wire = key % 8;
      let value = 0;
      let length = 0;
      if (wire === 0) value = this.varint();
      else if (wire === 2) length = this.varint();
      else if (wire === 1) length = 8;
      else if (wire === 5) length = 4;
      else throw new Error("Kachel beschädigt");
      const from = this.p;
      if (from + length > this.end) throw new Error("Kachel beschädigt");
      this.p += length;
      on(Math.floor(key / 8), value, new Reader(this.b, from, from + length));
    }
  }
  numbers(): number[] {
    const out: number[] = [];
    while (this.more) out.push(this.varint());
    return out;
  }
  text(): string {
    return new TextDecoder().decode(this.b.subarray(this.p, this.end));
  }
}

const zigzag = (v: number) => (v % 2 ? -(v + 1) / 2 : v / 2);

function paths(commands: number[], closed: boolean): number[][] {
  const out: number[][] = [];
  let [x, y] = [0, 0];
  for (let i = 0; i < commands.length; ) {
    const command = commands[i]! % 8;
    const count = Math.floor(commands[i++]! / 8);
    if (command === 7) continue; // ClosePath: Ringe schließt der Zeichner
    for (let k = 0; k < count && i + 1 < commands.length; k++) {
      x += zigzag(commands[i++]!);
      y += zigzag(commands[i++]!);
      if (command === 1) out.push([x, y]);
      else out[out.length - 1]?.push(x, y);
    }
  }
  return out.filter((p) => p.length >= (closed ? 6 : 4));
}

/** Linien und Flächen der genannten Ebenen. Wirft bei beschädigten Daten. */
export function decodeTile(bytes: Uint8Array, wanted: readonly string[]): Map<string, TileLayer> {
  const out = new Map<string, TileLayer>();
  new Reader(bytes).fields((no, _, layer) => {
    if (no !== 3) return;
    let name = "";
    let extent = 4096;
    const features: Reader[] = [];
    const keys: string[] = [];
    const values: Reader[] = [];
    layer.fields((n, v, sub) => {
      if (n === 1) name = sub.text();
      else if (n === 2) features.push(sub);
      else if (n === 3) keys.push(sub.text());
      else if (n === 4) values.push(sub);
      else if (n === 5 && v > 0) extent = v;
    });
    if (!wanted.includes(name)) return;
    const kinds = new Map<number, string>();
    const kind = (i: number) => {
      let text = kinds.get(i);
      if (text == null) {
        text = "";
        values[i]?.fields((n, _v, sub) => {
          if (n === 1) text = sub.text();
        });
        kinds.set(i, text);
      }
      return text;
    };
    const key = keys.indexOf("class");
    const list: TileFeature[] = [];
    for (const f of features) {
      let type = 0;
      let tags: number[] = [];
      let commands: number[] = [];
      f.fields((n, v, sub) => {
        if (n === 2) tags = sub.numbers();
        else if (n === 3) type = v;
        else if (n === 4) commands = sub.numbers();
      });
      if (type !== 2 && type !== 3) continue;
      let text = "";
      for (let i = 0; i + 1 < tags.length; i += 2) if (tags[i] === key) text = kind(tags[i + 1]!);
      list.push({ kind: text, type, paths: paths(commands, type === 3) });
    }
    out.set(name, { extent, features: list });
  });
  return out;
}
