import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RangeRail } from "./RangeRail";

describe("RangeRail", () => {
  it("zeigt zwei Griffe und verschiebt sie mit den Pfeiltasten, ohne sich zu überholen", () => {
    const onChange = vi.fn();
    const { rerender } = render(<RangeRail min={0} max={100} value={[0, 100]} onChange={onChange} format={(x) => `${x} km`} />);
    const from = screen.getByRole("slider", { name: "Ausschnitt von" });
    const to = screen.getByRole("slider", { name: "Ausschnitt bis" });
    expect(to).toHaveAttribute("aria-valuetext", "100 km");

    fireEvent.keyDown(from, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith([0.5, 100]);
    fireEvent.keyDown(to, { key: "ArrowLeft", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith([0, 95]);

    rerender(<RangeRail min={0} max={100} value={[50, 50.5]} onChange={onChange} format={(x) => `${x} km`} />);
    fireEvent.keyDown(screen.getByRole("slider", { name: "Ausschnitt von" }), { key: "PageUp" });
    expect(onChange).toHaveBeenLastCalledWith([49.5, 50.5]);
  });
});
