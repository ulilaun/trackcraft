import { keepFocusOnChartClick } from "./chartFocus";

describe("Klick ins Diagramm", () => {
  it("verhindert den Fokus nur innerhalb eines Diagramms", () => {
    document.body.innerHTML = '<div class="recharts-wrapper"><svg><g id="in"></g></svg></div><button id="out"></button>';
    document.addEventListener("mousedown", keepFocusOnChartClick);
    const pressed = (id: string) => !document.getElementById(id)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(pressed("in")).toBe(true);
    expect(pressed("out")).toBe(false);
    document.removeEventListener("mousedown", keepFocusOnChartClick);
  });
});
