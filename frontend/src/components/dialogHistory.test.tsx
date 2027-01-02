import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { Dialog } from "./Dialog";
import { dialogStep } from "./dialogHistory";
import { DialogNavigation } from "./DialogNavigation";

function Page({ busy }: { busy: boolean }) {
  const [dialog, setDialog] = useState<"a" | "b" | null>(null);
  const navigate = useNavigate();
  const [n, setN] = useState(0);
  return (
    <>
      <div data-testid="where">{useLocation().pathname}</div>
      <button onClick={() => navigate("/seite")}>Seite</button>
      <button onClick={() => setDialog("a")}>Öffnen</button>
      {dialog && (
        <Dialog key={dialog} title={`Fenster ${dialog}`} busy={busy} onClose={() => setDialog(null)} footer={null}>
          <button onClick={() => setDialog("b")}>Weiter</button>
          <button
            onClick={() => {
              setN(n + 1);
              dialogStep(() => setN(n), () => setN(n + 1));
            }}
          >
            Schritt {n}
          </button>
          <button
            onClick={() => {
              setDialog(null);
              navigate("/ziel");
            }}
          >
            Ziel
          </button>
        </Dialog>
      )}
    </>
  );
}

const pause = () => act(() => new Promise((r) => setTimeout(r, 40)));
const where = () => screen.getByTestId("where").textContent;
const back = async () => {
  window.history.back();
  await pause();
};

async function setup(busy = false) {
  render(
    <BrowserRouter>
      <DialogNavigation>
        <Page busy={busy} />
      </DialogNavigation>
    </BrowserRouter>,
  );
  fireEvent.click(screen.getByText("Seite"));
  fireEvent.click(screen.getByText("Öffnen"));
  await pause();
}

describe("Zurück im Browser bei offenem Fenster", () => {
  beforeEach(() => window.history.pushState(null, "", "/start"));

  it("schließt das Fenster, erst danach die Seite", async () => {
    await setup();
    await back();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(where()).toBe("/seite");
    await back();
    expect(where()).toBe("/start");
  });

  it("schließt auch nach dem Wechsel in ein zweites Fenster nur dieses", async () => {
    await setup();
    fireEvent.click(screen.getByText("Weiter"));
    await pause();
    expect(screen.getByText("Fenster b")).toBeInTheDocument();
    await back();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(where()).toBe("/seite");
  });

  it("hinterlässt beim normalen Schließen keinen leeren Schritt", async () => {
    await setup();
    fireEvent.keyDown(document, { key: "Escape" });
    await pause();
    await back();
    expect(where()).toBe("/start");
  });

  it("öffnet aus dem Fenster eine Seite, Zurück führt direkt zur vorigen", async () => {
    await setup();
    fireEvent.click(screen.getByText("Ziel"));
    await waitFor(() => expect(where()).toBe("/ziel"));
    await pause();
    await back();
    expect(where()).toBe("/seite");
    await back();
    expect(where()).toBe("/start");
  });

  it("nimmt Schritte im Fenster einzeln zurück und wieder vor, dann erst das Fenster", async () => {
    await setup();
    fireEvent.click(screen.getByText("Schritt 0"));
    fireEvent.click(screen.getByText("Schritt 1"));
    await back();
    expect(screen.getByText("Schritt 1")).toBeInTheDocument();
    window.history.forward();
    await pause();
    expect(screen.getByText("Schritt 2")).toBeInTheDocument();
    await back();
    await back();
    expect(screen.getByText("Schritt 0")).toBeInTheDocument();
    await back();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(where()).toBe("/seite");
    await back();
    expect(where()).toBe("/start");
  });

  it("entfernt beim Schließen auch die Schritte im Fenster", async () => {
    await setup();
    fireEvent.click(screen.getByText("Schritt 0"));
    fireEvent.click(screen.getByText("Schritt 1"));
    fireEvent.keyDown(document, { key: "Escape" });
    await pause();
    await back();
    expect(where()).toBe("/start");
  });

  it("lässt das Fenster beim Speichern offen", async () => {
    await setup(true);
    await back();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await back();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(where()).toBe("/seite");
  });
});
