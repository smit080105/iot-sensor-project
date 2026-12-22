import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import Login from "./Login";

function mockFetchOnce(status, body) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
    );
}

describe("<Login />", () => {
  it("asks for both fields before calling the API", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<Login onLogin={vi.fn()} />);

    // Bypass native `required` validation to exercise the component's own check.
    screen.getByRole("button", { name: /sign in/i }).closest("form").noValidate = true;
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(/enter your username\/email and password/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends credentials with cookies enabled and never stores a token", async () => {
    const fetchSpy = mockFetchOnce(200, { user: { id: 1, username: "admin", role: "admin" } });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await userEvent.type(screen.getByLabelText(/username or email/i), "  admin  ");
    await userEvent.type(screen.getByLabelText(/^password$/i), "s3cret-passw0rd");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(onLogin).toHaveBeenCalledWith({ id: 1, username: "admin", role: "admin" });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toMatch(/\/api\/auth\/login$/);
    expect(init.credentials).toBe("include");
    expect(init.headers.get("X-Requested-With")).toBe("XMLHttpRequest");
    expect(JSON.parse(init.body)).toEqual({ identifier: "admin", password: "s3cret-passw0rd" });
    expect(setItem).not.toHaveBeenCalled();
  });

  it("shows the server's error message on failure", async () => {
    mockFetchOnce(401, { error: "Invalid username/email or password." });
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await userEvent.type(screen.getByLabelText(/username or email/i), "admin");
    await userEvent.type(screen.getByLabelText(/^password$/i), "wrong");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid username/email or password.");
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("toggles password visibility", async () => {
    render(<Login onLogin={vi.fn()} />);
    const password = screen.getByLabelText(/^password$/i);
    expect(password).toHaveAttribute("type", "password");
    await userEvent.click(screen.getByRole("button", { name: /show/i }));
    expect(password).toHaveAttribute("type", "text");
  });
});
