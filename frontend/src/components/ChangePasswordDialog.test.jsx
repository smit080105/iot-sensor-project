import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import ChangePasswordDialog from "./ChangePasswordDialog";

function setup(props = {}) {
  const handlers = { onClose: vi.fn(), onPasswordChanged: vi.fn() };
  render(<ChangePasswordDialog open {...handlers} {...props} />);
  return handlers;
}

async function fill(current, next, confirm = next) {
  await userEvent.type(screen.getByLabelText(/current password/i), current);
  await userEvent.type(screen.getByLabelText(/^new password$/i), next);
  await userEvent.type(screen.getByLabelText(/confirm new password/i), confirm);
  await userEvent.click(screen.getByRole("button", { name: /^change password$/i }));
}

describe("<ChangePasswordDialog />", () => {
  it("renders nothing when closed", () => {
    render(<ChangePasswordDialog open={false} onClose={vi.fn()} onPasswordChanged={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is an accessible modal that focuses the first field", () => {
    setup();
    expect(screen.getByRole("dialog", { name: /change password/i })).toHaveAttribute("aria-modal", "true");
    expect(screen.getByLabelText(/current password/i)).toHaveFocus();
  });

  it.each([
    ["too short", "old-password-1", "short", "short", /at least 12 characters/i],
    ["unchanged", "same-password-12", "same-password-12", "same-password-12", /different from the current/i],
    ["mismatched", "old-password-1", "new-password-123", "new-password-124", /do not match/i],
  ])("rejects a %s password without calling the API", async (_label, current, next, confirm, message) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    setup();
    await fill(current, next, confirm);
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("submits to the API and reports success", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "ok" }), { status: 200 }));
    const { onPasswordChanged } = setup();

    await fill("old-password-1", "brand-new-password-1");

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toMatch(/\/api\/auth\/change-password$/);
    expect(init.method).toBe("POST");
    expect(init.headers.get("X-Requested-With")).toBe("XMLHttpRequest");
    expect(JSON.parse(init.body)).toEqual({
      current_password: "old-password-1",
      new_password: "brand-new-password-1",
    });
    expect(onPasswordChanged).toHaveBeenCalledTimes(1);
  });

  it("shows the server's error, e.g. a wrong current password", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Current password is incorrect." }), { status: 401 })
    );
    const { onPasswordChanged } = setup();
    await fill("wrong-password", "brand-new-password-1");
    expect(await screen.findByRole("alert")).toHaveTextContent("Current password is incorrect.");
    expect(onPasswordChanged).not.toHaveBeenCalled();
  });

  it("closes on Escape and on Cancel", async () => {
    const { onClose } = setup();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
