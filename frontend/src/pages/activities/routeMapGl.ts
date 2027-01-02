// Zeichnet die Karte in der 3D-Ansicht mit WebGL 2, ohne Bibliothek (#128, RFC-0020 „Karte und Relief“).
// Die Grafikkarte verdeckt dabei, was hinter einem Berg liegt. Projektion wie `project` in elevationBandModel.ts.
import type { Camera } from "./elevationBandModel";
import { hillshade, type Box, type Ground, type Place3 } from "./routeMapModel";
import { gridCell, type Scene } from "./routeMapScene";

export type Rgb = readonly [number, number, number];

export interface Theme {
  top: Rgb;
  bottom: Rgb;
  rim: Rgb;
  line: Rgb;
  selected: Rgb;
  /** Dunkles Kartenbild: kräftigere Schummerung. */
  dark: boolean;
  /** Farbe der Straße je Stützstelle. */
  road: readonly Rgb[];
}

export interface Eye {
  width: number;
  height: number;
  camera: Camera;
  /** Bildpunkte je Meter, Zoom eingerechnet. */
  scale: number;
  exaggeration: number;
  /** Drehpunkt in Metern, `z` ohne Überhöhung, und seine Höhe im Bild. */
  pivot: Place3;
  mid: number;
}

const VIEW = `uniform vec4 rot; uniform vec3 pivot; uniform vec3 scale; uniform float ex; uniform float shift;
vec3 view(vec3 w) {
  w.z *= ex; w -= pivot;
  float d = w.x * rot.y + w.y * rot.x;
  return vec3((w.x * rot.x - w.y * rot.y) * scale.x, (d * rot.w + w.z * rot.z) * scale.y + shift, (d * rot.z - w.z * rot.w) * scale.z);
}`;
const GROUND = [
  `${VIEW} layout(location=0) in vec3 a; layout(location=1) in float s; uniform vec4 box; out vec2 t; out float lit;
void main() { t = vec2((a.x - box.x) / (box.y - box.x), (box.w - a.y) / (box.w - box.z)); lit = s; gl_Position = vec4(view(a), 1); }`,
  `in vec2 t; in float lit; uniform sampler2D image; uniform vec2 shade; out vec4 o;
void main() { vec3 c = texture(image, t).rgb; float f = 1. + (lit - 1.) * shade.x; o = vec4(f <= 1. ? c * f : c + (1. - c) * (f - 1.) * shade.y, 1); }`,
] as const;
const FACE = [
  `${VIEW} layout(location=0) in vec3 a; layout(location=1) in vec3 c; out vec3 k; void main() { k = c; gl_Position = vec4(view(a), 1); }`,
  `in vec3 k; out vec4 o; void main() { o = vec4(k, 1); }`,
] as const;
/** Striche fester Breite in Bildpunkten, `near` rückt sie vor den Boden, auf dem sie liegen. */
const LINE = [
  `${VIEW} layout(location=0) in vec3 a; layout(location=1) in vec3 b; layout(location=2) in vec2 e; layout(location=3) in vec3 c;
uniform vec2 px; uniform float width; uniform float near; out vec3 k;
void main() {
  k = c; vec3 p = view(a), q = view(b); vec2 d = (q.xy - p.xy) / px; d = length(d) < .001 ? vec2(1, 0) : normalize(d);
  vec3 m = mix(p, q, e.x); m.xy += (d * (e.x * 2. - 1.) * .5 + vec2(-d.y, d.x) * e.y) * width * px; m.z -= near; gl_Position = vec4(m, 1);
}`,
  `in vec3 k; uniform vec4 tint; uniform float alpha; out vec4 o; void main() { o = vec4(mix(k, tint.rgb, tint.a), 1) * alpha; }`,
] as const;

interface Mesh {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  count: number;
}
type Attribute = readonly [data: ArrayLike<number>, size: number];
type Segment = readonly [Place3, Place3, Rgb];

interface Meshes {
  outer: Mesh | null;
  ground: Mesh | null;
  walls: Mesh | null;
  road: Mesh | null;
  edges: Mesh | null;
  grid: Mesh | null;
  /** Ausgewähltes Segment: Linie unter der Straße bzw. Körper samt Kanten. */
  mark: Mesh | null;
  markEdges: Mesh | null;
}

const times = (c: Rgb, l: number): Rgb => [c[0] * l, c[1] * l, c[2] * l];

export interface MapGl {
  /** Baut alles, was nicht vom Blickwinkel abhängt; ersetzt den vorigen Inhalt. */
  setScene(scene: Scene, outer: { box: Box; ground: Ground | null } | null, theme: Theme): void;
  /** Hebt ein Stück der Strecke hervor, Stützstellen `from` bis `to`; nach `setScene` neu zu setzen. */
  setMark(range: { from: number; to: number } | null): void;
  setImage(which: "ground" | "outer", image: HTMLCanvasElement | null): void;
  draw(eye: Eye): void;
}

/** `null`, wenn der Browser kein WebGL 2 kann. */
export function createMapGl(canvas: HTMLCanvasElement): MapGl | null {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, premultipliedAlpha: true });
  if (!gl) return null;

  const program = ([vertex, fragment]: readonly [string, string]) => {
    const p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, `#version 300 es\nprecision highp float;\n${source}`);
      gl.compileShader(s);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    const known = new Map<string, WebGLUniformLocation | null>();
    const at = (name: string) => {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(p, name));
      return known.get(name)!;
    };
    return { p, at };
  };
  type Program = ReturnType<typeof program>;
  const [groundProgram, faceProgram, lineProgram] = [program(GROUND), program(FACE), program(LINE)];

  const mesh = (attributes: readonly Attribute[], index: ArrayLike<number>): Mesh => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffers = attributes.map(([data, size], i) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data instanceof Float32Array ? data : new Float32Array(data), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, 0, 0);
      return b;
    });
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index instanceof Uint32Array ? index : new Uint32Array(index), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, buffers: [...buffers, b], count: index.length };
  };
  const free = (m: Mesh | null) => {
    if (!m) return;
    gl.deleteVertexArray(m.vao);
    m.buffers.forEach((b) => gl.deleteBuffer(b));
  };

  const lines = (segments: readonly Segment[]): Mesh => {
    const [a, b, e, c, index]: number[][] = [[], [], [], [], []];
    segments.forEach(([p, q, color], s) => {
      for (const [x, y] of [[0, 1], [0, -1], [1, 1], [1, -1]] as const) {
        a!.push(p.x, p.y, p.z);
        b!.push(q.x, q.y, q.z);
        e!.push(x, y);
        c!.push(...color);
      }
      const o = s * 4;
      index!.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    });
    return mesh([[a!, 3], [b!, 3], [e!, 2], [c!, 3]], index!);
  };

  /** Boden als Raster mit Schummerung; ohne Höhen vier Ecken. `z` legt ihn flach. */
  const surface = (box: Box, g: Ground | null, z: number | null): Mesh => {
    if (!g) {
      const at = z ?? 0;
      return mesh([[[box.x0, box.y1, at, box.x1, box.y1, at, box.x0, box.y0, at, box.x1, box.y0, at], 3], [[1, 1, 1, 1], 1]], [0, 1, 2, 1, 3, 2]);
    }
    const { columns: n, rows: m } = g;
    const a = new Float32Array(n * m * 3);
    const index = new Uint32Array((n - 1) * (m - 1) * 6);
    for (let j = 0, k = 0; j < m; j++)
      for (let i = 0; i < n; i++) {
        a[k++] = box.x0 + ((box.x1 - box.x0) * i) / (n - 1);
        a[k++] = box.y1 - ((box.y1 - box.y0) * j) / (m - 1);
        a[k++] = z ?? g.heights[j * n + i]!;
      }
    for (let j = 0, k = 0; j < m - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const o = j * n + i;
        for (const v of [o, o + 1, o + n, o + 1, o + n + 1, o + n]) index[k++] = v;
      }
    return mesh([[a, 3], [hillshade(g), 1]], index);
  };

  /** Senkrechte Flächen und die Oberseite des Körpers. */
  const faces = () => {
    const [v, c, index]: number[][] = [[], [], []];
    const quad = (corners: readonly Place3[], colors: readonly Rgb[]) => {
      const o = v!.length / 3;
      corners.forEach((p) => v!.push(p.x, p.y, p.z));
      colors.forEach((k) => c!.push(...k));
      index!.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    };
    return { quad, done: () => mesh([[v!, 3], [c!, 3]], index!) };
  };

  /** Schnittkanten des Geländeblocks im Blau des Profils. */
  const cut = (g: Ground, base: number, theme: Theme): Mesh => {
    const { quad, done } = faces();
    const { columns: n, rows: m, box } = g;
    const at = (i: number, j: number): Place3 => ({ x: box.x0 + ((box.x1 - box.x0) * i) / (n - 1), y: box.y1 - ((box.y1 - box.y0) * j) / (m - 1), z: g.heights[j * n + i]! });
    const wall = (p: Place3, q: Place3, light: number) => {
      const color = (z: number): Rgb => {
        const f = (z - base) / (g.hi - base || 1);
        return times([0, 1, 2].map((k) => theme.bottom[k]! * (1 - f) + theme.top[k]! * f) as unknown as Rgb, light);
      };
      const deep = times(theme.bottom, light * 0.8);
      quad([p, q, { ...p, z: base }, { ...q, z: base }], [color(p.z), color(q.z), deep, deep]);
    };
    for (let i = 0; i < n - 1; i++) for (const j of [0, m - 1]) wall(at(i, j), at(i + 1, j), 1);
    for (let j = 0; j < m - 1; j++) for (const i of [0, n - 1]) wall(at(i, j), at(i, j + 1), 0.82);
    return done();
  };

  const body = (s: Scene, theme: Theme, parts: readonly number[]): { walls: Mesh; edges: Mesh } => {
    const { quad, done } = faces();
    const { left, right, light } = s.edges!;
    const side = (edge: readonly { x: number; y: number }[], j: number): Place3 => ({ ...edge[j]!, z: s.road[j]!.z });
    const wall = (p: Place3, q: Place3, l: number) =>
      quad([p, q, { ...p, z: s.base }, { ...q, z: s.base }], [times(theme.top, l), times(theme.top, l), times(theme.bottom, l), times(theme.bottom, l)]);
    const present = new Set(parts);
    const rims: Segment[] = [];
    for (const j of parts) {
      const [l0, l1, r0, r1] = [side(left, j), side(left, j + 1), side(right, j), side(right, j + 1)];
      const color = theme.road[j]!;
      quad([l0, r0, l1, r1], [color, color, color, color]);
      wall(l0, l1, light[j]! * 0.88);
      wall(r0, r1, light[j]!);
      rims.push([l0, l1, theme.rim], [r0, r1, theme.rim]);
      // Offene Enden (Start, Ziel, Beginn einer Wiederholung) bekommen eine Stirnseite
      if (!present.has(j - 1)) wall(l0, r0, 0.8);
      if (!present.has(j + 1)) wall(l1, r1, 0.8);
    }
    return { walls: done(), edges: lines(rims) };
  };

  const grid = (box: Box, base: number, color: Rgb): Mesh => {
    const cell = gridCell(box);
    const [u0, u1, v0, v1] = [Math.floor(box.x0 / cell), Math.ceil(box.x1 / cell), Math.floor(box.y0 / cell), Math.ceil(box.y1 / cell)];
    const out: Segment[] = [];
    for (let u = u0; u <= u1; u++) out.push([{ x: u * cell, y: v0 * cell, z: base }, { x: u * cell, y: v1 * cell, z: base }, color]);
    for (let v = v0; v <= v1; v++) out.push([{ x: u0 * cell, y: v * cell, z: base }, { x: u1 * cell, y: v * cell, z: base }, color]);
    return lines(out);
  };

  let scene: Scene | null = null;
  let theme: Theme | null = null;
  let outerBox: Box | null = null;
  let m: Meshes = { outer: null, ground: null, walls: null, road: null, edges: null, grid: null, mark: null, markEdges: null };
  const images: Record<"ground" | "outer", WebGLTexture | null> = { ground: null, outer: null };
  const anisotropic = gl.getExtension("EXT_texture_filter_anisotropic");

  const prepare = (p: Program, e: Eye, far: number) => {
    const { azimuth, tilt } = e.camera;
    gl.useProgram(p.p);
    gl.uniform4f(p.at("rot"), Math.cos(azimuth), Math.sin(azimuth), Math.cos(tilt), Math.sin(tilt));
    gl.uniform3f(p.at("pivot"), e.pivot.x, e.pivot.y, e.pivot.z * e.exaggeration);
    gl.uniform3f(p.at("scale"), (2 * e.scale) / e.width, (2 * e.scale) / e.height, 1 / far);
    gl.uniform1f(p.at("ex"), e.exaggeration);
    gl.uniform1f(p.at("shift"), 1 - (2 * e.mid) / e.height);
  };
  const run = (x: Mesh) => {
    gl.bindVertexArray(x.vao);
    gl.drawElements(gl.TRIANGLES, x.count, gl.UNSIGNED_INT, 0);
  };

  return {
    setScene(next, outer, colors) {
      Object.values(m).forEach(free);
      scene = next;
      theme = colors;
      outerBox = outer?.box ?? null;
      const relief = next.shape === "relief" && next.ground;
      const solid = next.shape === "body" ? body(next, colors, next.route.parts) : null;
      m = {
        // ein wenig tiefer, damit der genauere Ausschnitt obenauf liegt
        outer: outer && surface(outer.box, outer.ground, next.base - 3),
        ground: next.map ? surface(next.box, next.ground, relief ? null : next.base) : null,
        walls: relief ? cut(relief, next.base, colors) : (solid?.walls ?? null),
        edges: solid?.edges ?? null,
        road: solid ? null : lines(next.route.parts.map((j) => [next.road[j]!, next.road[j + 1]!, colors.road[j]!])),
        grid: next.map ? null : grid(next.box, next.base, colors.line),
        mark: null,
        markEdges: null,
      };
    },
    setMark(range) {
      free(m.mark);
      free(m.markEdges);
      m.mark = m.markEdges = null;
      if (!range || !scene || !theme) return;
      const s = scene;
      const { selected } = theme;
      // Auch auf einer wiederholten Straße, die sonst nur einmal gezeichnet ist
      const parts = Array.from({ length: range.to - range.from }, (_, k) => range.from + k);
      if (s.shape === "body") {
        const solid = body(s, { ...theme, top: selected, bottom: times(selected, 0.55), rim: selected }, parts);
        m.mark = solid.walls;
        m.markEdges = solid.edges;
      } else m.mark = lines(parts.map((j) => [s.road[j]!, s.road[j + 1]!, selected]));
    },
    setImage(which, image) {
      if (images[which]) gl.deleteTexture(images[which]);
      images[which] = null;
      if (!image) return;
      const t = gl.createTexture();
      images[which] = t;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (anisotropic) gl.texParameterf(gl.TEXTURE_2D, anisotropic.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    },
    draw(e) {
      if (!scene || !theme) return;
      const s = scene;
      const colors = theme;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const [w, h] = [Math.round(e.width * ratio), Math.round(e.height * ratio)];
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const b = outerBox ?? s.box;
      const top = s.shape === "relief" && s.ground ? s.ground.hi : s.center.z + s.reach.z;
      const far = 1.6 * (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) + (top - s.base) * e.exaggeration);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      const land = (x: Mesh | null, box: Box, image: WebGLTexture | null) => {
        if (!x || !image) return;
        prepare(groundProgram, e, far);
        gl.uniform4f(groundProgram.at("box"), box.x0, box.x1, box.y0, box.y1);
        gl.uniform2f(groundProgram.at("shade"), colors.dark ? 0.9 : 0.5, colors.dark ? 0.55 : 0.6);
        gl.bindTexture(gl.TEXTURE_2D, image);
        run(x);
      };
      /** `tint` ersetzt die Farben der Stücke. */
      const stroke = (x: Mesh, width: number, near: number, tint: Rgb | null, alpha = 1) => {
        prepare(lineProgram, e, far);
        gl.uniform2f(lineProgram.at("px"), 2 / e.width, 2 / e.height);
        gl.uniform1f(lineProgram.at("width"), width);
        gl.uniform1f(lineProgram.at("near"), near / far);
        gl.uniform4f(lineProgram.at("tint"), ...(tint ?? ([0, 0, 0] as const)), tint ? 1 : 0);
        gl.uniform1f(lineProgram.at("alpha"), alpha);
        run(x);
      };
      if (outerBox) land(m.outer, outerBox, images.outer);
      land(m.ground, s.box, images.ground);
      gl.depthMask(false);
      if (m.grid) stroke(m.grid, 0.5, 0, null, 0.45);
      gl.depthMask(true);
      if (m.walls) {
        prepare(faceProgram, e, far);
        run(m.walls);
      }
      if (m.edges) stroke(m.edges, 0.7, 1.5 / e.scale, null);
      if (m.mark && !m.road) {
        prepare(faceProgram, e, far);
        run(m.mark);
      }
      if (m.markEdges) stroke(m.markEdges, 1.4, 1.5 / e.scale, null);
      if (m.road) {
        const grow = Math.min(1.5, Math.max(1, e.camera.zoom ** 0.4));
        // So weit vor den Hang wie der Strich breit ist, sonst schneidet er sich ins Gelände. Ohne Tiefe schreiben:
        // der Rand eines Stücks überdeckte sonst die Farbe des nächsten
        const near = (2.5 * grow) / e.scale + 6;
        gl.depthMask(false);
        stroke(m.road, 4.6 * grow, near, colors.rim);
        // Am ausgewählten Segment ist der dunkle Rand magenta, etwas breiter, damit er auch von weitem auffällt
        // und bei flachem Blick weiter vor dem Hang, sonst verschwindet seine untere Hälfte darin
        if (m.mark) stroke(m.mark, 5.6 * grow, (2.8 * grow) / (e.scale * Math.sin(e.camera.tilt)) + 6, null);
        stroke(m.road, 3 * grow, near, null);
        gl.depthMask(true);
      }
      gl.bindVertexArray(null);
    },
  };
}
