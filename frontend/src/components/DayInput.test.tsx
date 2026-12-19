import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { DayInput, plausibleDay } from "./DayInput";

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

  it("Änderung von außen zieht die Eingabe nach", () => {
    const { rerender } = render(<DayInput aria-label="Tag" value="2026-01-01" onChange={() => {}} />);
    rerender(<DayInput aria-label="Tag" value="2019-06-30" onChange={() => {}} />);
    expect((screen.getByLabelText("Tag") as HTMLInputElement).value).toBe("2019-06-30");
  });
});
