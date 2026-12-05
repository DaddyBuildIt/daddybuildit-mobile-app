import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Button, Notice, Sheet, Working } from "@/ui";

describe("Button", () => {
  it("is busy and cannot be pressed while loading", async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Save
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("Notice", () => {
  it("announces errors at once and the rest politely", () => {
    render(
      <>
        <Notice tone="error">Broken</Notice>
        <Notice tone="info">Fyi</Notice>
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Broken");
    expect(screen.getByRole("status")).toHaveTextContent("Fyi");
  });
});

describe("Working", () => {
  it("lists each step with its formula and value", () => {
    render(<Working defaultOpen steps={[{ label: "Rate", formula: "a / b", value: "$10" }]} />);
    expect(screen.getByText("How this was worked out")).toBeInTheDocument();
    expect(screen.getByText("a / b")).toBeInTheDocument();
    expect(screen.getByText("$10")).toBeInTheDocument();
  });
});

describe("Sheet", () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <Sheet open={open} onClose={() => setOpen(false)} title="Add a cost">
          <input aria-label="Amount" />
          <button>Add</button>
        </Sheet>
      </>
    );
  }

  it("moves focus in, keeps Tab inside, closes on Escape and gives focus back", async () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    await userEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Add a cost" });
    expect(dialog).toHaveFocus();

    // Tab through everything: Close, Amount, Add, then back to Close.
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByLabelText("Amount")).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Add" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Add" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
