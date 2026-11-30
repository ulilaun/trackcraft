import { fireEvent, render, screen } from "@testing-library/react";
import { SortTh } from "./SortTh";

function table(active: boolean, desc: boolean, onClick = () => {}) {
  render(
    <table>
      <thead>
        <tr>
          <SortTh active={active} desc={desc} onClick={onClick}>
            Distanz
          </SortTh>
        </tr>
      </thead>
    </table>,
  );
}

describe("SortTh (#78)", () => {
  it("inaktiv: blasses ⇅, aria-sort none, Name ohne Zeichen", () => {
    table(false, false);
    const th = screen.getByRole("columnheader", { name: "Distanz" });
    expect(th).toHaveAttribute("aria-sort", "none");
    expect(screen.getByTestId("sort-mark")).toHaveTextContent("⇅");
    expect(screen.getByTestId("sort-mark")).toHaveClass("opacity-40");
  });

  it("aktiv absteigend: ↓, Klick über den Knopf (auch per Tastatur erreichbar)", () => {
    const onClick = vi.fn();
    table(true, true, onClick);
    expect(screen.getByRole("columnheader", { name: "Distanz" })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByTestId("sort-mark")).toHaveTextContent("↓");
    fireEvent.click(screen.getByRole("button", { name: "Distanz" }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
