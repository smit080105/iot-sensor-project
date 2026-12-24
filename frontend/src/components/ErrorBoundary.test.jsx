import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import ErrorBoundary from "./ErrorBoundary";

function Bomb({ explode }) {
  if (explode) throw new Error("boom");
  return <p>panel content</p>;
}

beforeEach(() => {
  // React logs caught render errors; keep test output clean.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("<ErrorBoundary />", () => {
  it("renders children when nothing fails", () => {
    render(
      <ErrorBoundary name="Chart">
        <Bomb explode={false} />
      </ErrorBoundary>
    );
    expect(screen.getByText("panel content")).toBeInTheDocument();
  });

  it("contains a crash to its own section and names it", () => {
    render(
      <>
        <ErrorBoundary name="Sensor trend chart">
          <Bomb explode />
        </ErrorBoundary>
        <p>sibling still renders</p>
      </>
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Sensor trend chart is unavailable");
    expect(screen.getByText("sibling still renders")).toBeInTheDocument();
  });

  it("recovers when Try again is clicked and the problem is gone", async () => {
    let explode = true;
    function Flaky() {
      if (explode) throw new Error("transient");
      return <p>recovered</p>;
    }
    render(
      <ErrorBoundary name="Panel">
        <Flaky />
      </ErrorBoundary>
    );
    explode = false;
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(screen.getByText("recovered")).toBeInTheDocument();
  });

  it("resets automatically when resetKey changes (e.g. another device is selected)", () => {
    const { rerender } = render(
      <ErrorBoundary name="Panel" resetKey="DNG001">
        <Bomb explode />
      </ErrorBoundary>
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();

    rerender(
      <ErrorBoundary name="Panel" resetKey="DNG002">
        <Bomb explode={false} />
      </ErrorBoundary>
    );
    expect(screen.getByText("panel content")).toBeInTheDocument();
  });

  it("supports a custom fallback", () => {
    render(
      <ErrorBoundary fallback={({ error }) => <p>custom: {error.message}</p>}>
        <Bomb explode />
      </ErrorBoundary>
    );
    expect(screen.getByText("custom: boom")).toBeInTheDocument();
  });
});
