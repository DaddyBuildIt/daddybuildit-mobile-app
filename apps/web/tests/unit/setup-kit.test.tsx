import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ButtonRow, Checklist, PickList, ReorderList, TextArea } from "@/ui";

function Stages({ onRemove = true }: { onRemove?: boolean }) {
  const [items, setItems] = useState(["Design", "Milling", "Finish"]);
  return (
    <>
      <ReorderList
        items={items}
        itemKey={(s) => s}
        itemLabel={(s) => s}
        onMove={(from, to) =>
          setItems((list) => {
            const next = [...list];
            next.splice(to, 0, next.splice(from, 1)[0]!);
            return next;
          })
        }
        onRemove={onRemove ? (i) => setItems((l) => l.filter((_, at) => at !== i)) : undefined}
      >
        {(s) => <span data-testid="row">{s}</span>}
      </ReorderList>
    </>
  );
}

const order = () => screen.getAllByTestId("row").map((r) => r.textContent);

describe("ReorderList", () => {
  it("moves a row up and down and names each button by its row", async () => {
    render(<Stages />);
    await userEvent.click(screen.getByRole("button", { name: "Move down Design" }));
    expect(order()).toEqual(["Milling", "Design", "Finish"]);
    await userEvent.click(screen.getByRole("button", { name: "Move up Finish" }));
    expect(order()).toEqual(["Milling", "Finish", "Design"]);
  });

  it("cannot move the first row up or the last row down", () => {
    render(<Stages />);
    expect(screen.getByRole("button", { name: "Move up Design" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move down Finish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move down Design" })).toBeEnabled();
  });

  it("removes a row, and shows no Remove button unless asked", async () => {
    const { unmount } = render(<Stages />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Milling" }));
    expect(order()).toEqual(["Design", "Finish"]);
    unmount();
    render(<Stages onRemove={false} />);
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
  });

  it("only calls onMove for a move that can happen", async () => {
    const onMove = vi.fn();
    render(
      <ReorderList items={["a", "b"]} itemKey={(s) => s} itemLabel={(s) => s} onMove={onMove}>
        {(s) => s}
      </ReorderList>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Move up a" }));
    expect(onMove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Move down a" }));
    expect(onMove).toHaveBeenCalledWith(0, 1);
  });
});

describe("Checklist", () => {
  it("links each step and says Done on finished ones", () => {
    render(
      <Checklist
        items={[
          { label: "Set your shop rate", href: "/app/more/shop-rate", done: true },
          { label: "Add a kind of job", href: "/app/more/kinds", help: "Like a bookshelf." },
        ]}
      />,
    );
    const first = screen.getByRole("link", { name: /Set your shop rate/ });
    expect(first).toHaveAttribute("href", "/app/more/shop-rate");
    expect(first).toHaveTextContent("Done");
    const second = screen.getByRole("link", { name: /Add a kind of job/ });
    expect(second).toHaveAttribute("href", "/app/more/kinds");
    expect(second).not.toHaveTextContent("Done");
    expect(second).toHaveTextContent("Like a bookshelf.");
  });
});

describe("TextArea", () => {
  it("is labelled, hands back what was typed and shows its problem", async () => {
    const seen: string[] = [];
    function Harness() {
      const [v, setV] = useState("");
      return (
        <TextArea
          label="Note"
          error="Too long."
          value={v}
          onValueChange={(next) => {
            seen.push(next);
            setV(next);
          }}
        />
      );
    }
    render(<Harness />);
    const box = screen.getByLabelText("Note");
    expect(box.tagName).toBe("TEXTAREA");
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box).toHaveAccessibleDescription("Problem: Too long.");
    await userEvent.type(box, "Likes oak");
    expect(seen.at(-1)).toBe("Likes oak");
  });
});

describe("ButtonRow", () => {
  it("holds its buttons in a wrapping row", () => {
    render(
      <ButtonRow>
        <button type="button">Edit</button>
        <button type="button">Archive</button>
      </ButtonRow>,
    );
    const row = screen.getByRole("button", { name: "Edit" }).parentElement!;
    expect(row).toHaveClass("bb-actions");
    expect(row.children).toHaveLength(2);
  });
});

describe("PickList", () => {
  it("makes each row one button and hands back its id", async () => {
    const onPick = vi.fn();
    render(
      <PickList
        label="Customers"
        onPick={onPick}
        items={[
          { id: "a", label: "Maple Street Dental", detail: "front.desk@example.com" },
          { id: "b", label: "Cedar Hollow Farm" },
        ]}
      />,
    );
    expect(screen.getByRole("list", { name: "Customers" })).toBeInTheDocument();
    const row = screen.getByRole("button", { name: /Maple Street Dental/ });
    expect(row).toHaveTextContent("front.desk@example.com");
    await userEvent.click(row);
    expect(onPick).toHaveBeenCalledWith("a");
    await userEvent.click(screen.getByRole("button", { name: "Cedar Hollow Farm" }));
    expect(onPick).toHaveBeenLastCalledWith("b");
  });
});
