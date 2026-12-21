import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { DayInput, TimeInput, plausibleDay } from "./DayInput";

/** Halbe Eingabe wie im Browser: Wert leer, `validity.badInput` gesetzt (jsdom kennt das nicht). */
function half(el: HTMLElement, bad: boolean) {
  Object.defineProperty(el, "validity", { configurable: true, value: { badInput: bad } });
}

function Host({ start, onChange }: { start: string | null; onChange: (d: string | null) => void }) {
  const [v, setV] = useState(start);
  return (
    <DayInput
      aria-label="Tag"
      value={v}
      onChange={(d) => {
        onChange(d);
        setV(d);
      }}
    />
  );
}

describe("DayInput (#154)", () => {
  it("plausibleDay: nur fertige Tage mit Jahr 1900–2999", () => {
    expect(plausibleDay("2025-05-01")).toBe(true);
    expect(plausibleDay("0002-05-01")).toBe(false);
    expect(plausibleDay("0202-05-01")).toBe(false);
    expect(plausibleDay("")).toBe(false);
    expect(plausibleDay("2025-05")).toBe(false);
  });

  it("Tippen Ziffer für Ziffer gibt nur den fertigen Tag weiter und leert nichts", () => {
    const onChange = vi.fn();
    render(<Host start="2026-09-27" onChange={onChange} />);
    const el = screen.getByLabelText("Tag") as HTMLInputElement;
    // Tag angefangen: Browser meldet leer mit badInput
    half(el, true);
    fireEvent.change(el, { target: { value: "" } });
    half(el, false);
    // Zwischenstände des Jahres
    for (const v of ["2026-05-01", "0002-05-01", "0020-05-01", "0202-05-01"]) fireEvent.change(el, { target: { value: v } });
    fireEvent.change(el, { target: { value: "2025-05-01" } });
    // 2026-05-01 ist ein fertiger Tag (Tag und Monat schon gesetzt, Jahr noch alt) und darf durch
    expect(onChange.mock.calls).toEqual([["2026-05-01"], ["2025-05-01"]]);
    expect(el.value).toBe("2025-05-01");
  });

  it("bewusst geleert (ohne badInput) gilt sofort als kein Tag", () => {
    const onChange = vi.fn();
    render(<Host start="2026-09-27" onChange={onChange} />);
    const el = screen.getByLabelText("Tag");
    half(el, false);
    fireEvent.change(el, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("halbe oder unplausible Eingabe wird beim Verlassen verworfen", () => {
    const onChange = vi.fn();
    render(<Host start="2026-09-27" onChange={onChange} />);
    const el = screen.getByLabelText("Tag") as HTMLInputElement;
    half(el, false);
    fireEvent.change(el, { target: { value: "0020-09-27" } });
    fireEvent.blur(el);
    expect(onChange).not.toHaveBeenCalled();
    expect(el.value).toBe("2026-09-27");
  });

  it("commit=blur: Tippen speichert nichts, erst Verlassen oder Enter", () => {
    const onChange = vi.fn();
    render(<DayInput aria-label="Tag" commit="blur" value="2026-05-01" onChange={onChange} />);
    const el = screen.getByLabelText("Tag");
    half(el, false);
    // Tag 01 → 28: „02“ ist schon ein fertiger Tag, darf aber noch nicht speichern
    fireEvent.change(el, { target: { value: "2026-05-02" } });
    fireEvent.change(el, { target: { value: "2026-05-28" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(el);
    expect(onChange.mock.calls).toEqual([["2026-05-28"]]);
    fireEvent.change(el, { target: { value: "2026-06-28" } });
    fireEvent.keyDown(el, { key: "Enter" });
    expect(onChange.mock.calls.at(-1)).toEqual(["2026-06-28"]);
  });

  it("TimeInput: Zwischenstände der Stunde speichern nicht, halbe Eingabe wird verworfen", () => {
    const onChange = vi.fn();
    render(<TimeInput aria-label="Zeit" commit="blur" value="03:00" onChange={onChange} />);
    const el = screen.getByLabelText("Zeit") as HTMLInputElement;
    half(el, false);
    for (const v of ["00:00", "06:00", "06:03", "06:30"]) fireEvent.change(el, { target: { value: v } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(el);
    expect(onChange.mock.calls).toEqual([["06:30"]]);
    half(el, true);
    fireEvent.change(el, { target: { value: "" } });
    fireEvent.blur(el);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("ungültiger Zwischenstand (31.11.) schreibt nicht ins Feld (#163)", () => {
    const onChange = vi.fn();
    render(<Host start="2027-10-31" onChange={onChange} />);
    const el = screen.getByLabelText("Tag") as HTMLInputElement;
    // Jeder Schreibzugriff leert in Firefox die Eingabe: Schreiben über die Instanz und `defaultValue` zählen
    // (fireEvent geht über den Setter des Prototyps und zählt nicht mit).
    const valueDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    const defaultDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "defaultValue")!;
    const writes: string[] = [];
    Object.defineProperty(el, "value", {
      configurable: true,
      get: () => valueDesc.get!.call(el),
      set: (v: string) => {
        writes.push(`value=${v}`);
        valueDesc.set!.call(el, v);
      },
    });
    Object.defineProperty(el, "defaultValue", {
      configurable: true,
      get: () => defaultDesc.get!.call(el),
      set: (v: string) => {
        writes.push(`defaultValue=${v}`);
        defaultDesc.set!.call(el, v);
      },
    });
    // Monat 10 → 11 bei Tag 31: ungültig, Browser meldet leer mit badInput
    half(el, true);
    fireEvent.change(el, { target: { value: "" } });
    half(el, false);
    // Tag 31 → 05: fertiger Tag
    fireEvent.change(el, { target: { value: "2027-11-05" } });
    expect(writes).toEqual([]);
    expect(onChange.mock.calls).toEqual([["2027-11-05"]]);
    expect(valueDesc.get!.call(el)).toBe("2027-11-05");
  });

  it("Änderung von außen zieht die Eingabe nach", () => {
    const { rerender } = render(<DayInput aria-label="Tag" value="2026-01-01" onChange={() => {}} />);
    rerender(<DayInput aria-label="Tag" value="2019-06-30" onChange={() => {}} />);
    expect((screen.getByLabelText("Tag") as HTMLInputElement).value).toBe("2019-06-30");
  });
});
