import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SyncNote } from "@/ui";

describe("SyncNote", () => {
  it("shows nothing when all is sent", () => {
    const { container } = render(<SyncNote waiting={0} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("counts one entry and many entries", () => {
    const { rerender } = render(<SyncNote waiting={1} onRemove={() => {}} />);
    expect(screen.getByText("1 entry waiting to send")).toBeInTheDocument();
    rerender(<SyncNote waiting={3} onRemove={() => {}} />);
    expect(screen.getByText("3 entries waiting to send")).toBeInTheDocument();
    expect(screen.queryByText(/No signal/)).toBeNull();
  });
  it("says there is no signal and the time is safe when offline with entries waiting", () => {
    render(<SyncNote waiting={2} online={false} onRemove={() => {}} />);
    expect(screen.getByText("2 entries waiting to send")).toBeInTheDocument();
    expect(
      screen.getByText("No signal. Your time is saved on this phone and will send by itself."),
    ).toBeInTheDocument();
  });
  it("says nothing about signal when offline with nothing waiting", () => {
    const { container } = render(<SyncNote waiting={0} online={false} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("lists refused entries with the server's words and a Remove button", async () => {
    const onRemove = vi.fn();
    render(
      <SyncNote
        waiting={0}
        refused={[
          { id: "a", message: "That job is closed." },
          { id: "b", message: "Pick a stage." },
        ]}
        onRemove={onRemove}
      />,
    );
    expect(screen.getByText("2 entries could not be saved")).toBeInTheDocument();
    expect(screen.getByText("That job is closed.")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: /Remove/ });
    expect(buttons).toHaveLength(2);
    expect(buttons[1]).toHaveAccessibleDescription("Pick a stage.");
    await userEvent.click(buttons[1]!);
    expect(onRemove).toHaveBeenCalledWith("b");
  });
  it("warns when the phone would not let us save", () => {
    render(<SyncNote waiting={0} storeAvailable={false} onRemove={() => {}} />);
    expect(
      screen.getByText("This phone would not let us save. Stay on this screen until it sends."),
    ).toBeInTheDocument();
  });
  it("uses no em or en dashes", () => {
    const { container } = render(
      <SyncNote
        waiting={2}
        online={false}
        storeAvailable={false}
        refused={[{ id: "a", message: "No." }]}
        onRemove={() => {}}
      />,
    );
    expect(container.textContent).not.toMatch(/[–—]/);
  });
});
