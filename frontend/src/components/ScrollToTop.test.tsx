import { fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, useNavigate } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { ScrollToTop } from "./ScrollToTop";

function Nav() {
  const navigate = useNavigate();
  return (
    <>
      <Link to="/b">Seite</Link>
      <Link to="/b?x=1">Parameter</Link>
      <Link to="/c" replace>
        Ersetzen
      </Link>
      <button onClick={() => navigate(-1)}>Zurück</button>
    </>
  );
}

it("nur eine neu geöffnete Seite beginnt oben", () => {
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  render(
    <MemoryRouter initialEntries={["/a"]}>
      <ScrollToTop />
      <Nav />
    </MemoryRouter>,
  );
  expect(scroll).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Seite"));
  expect(scroll).toHaveBeenCalledExactlyOnceWith(0, 0);
  fireEvent.click(screen.getByText("Parameter"));
  fireEvent.click(screen.getByText("Ersetzen"));
  fireEvent.click(screen.getByText("Zurück"));
  expect(scroll).toHaveBeenCalledTimes(1);
});
