import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LinkList, ReadoutBar, StatusChip } from "@/ui";

describe("StatusChip", () => {
  it("shows its words, and its tone only as a class", () => {
    const { container } = render(
      <>
        <StatusChip>Draft</StatusChip>
        <StatusChip tone="good">Approved</StatusChip>
      </>,
    );
    expect(screen.getByText("Draft")).toHaveClass("bb-chip", "bb-chip--neutral");
    expect(screen.getByText("Approved")).toHaveClass("bb-chip--good");
    expect(container.textContent).toBe("DraftApproved");
  });
});

describe("LinkList", () => {
  it("makes each whole row one link with its label, detail and aside", () => {
    render(
      <LinkList
        label="Quotes"
        items={[
          {
            id: "1",
            href: "/app/quotes/1",
            label: "Walnut table",
            detail: "Maple Street Dental",
            aside: <StatusChip>Draft</StatusChip>,
          },
          { id: "2", href: "/app/quotes/2", label: "Hall bench" },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "Quotes" });
    const links = within(list).getAllByRole("link");
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "/app/quotes/1");
    expect(links[0]).toHaveTextContent("Walnut table");
    expect(links[0]).toHaveTextContent("Maple Street Dental");
    expect(links[0]).toHaveTextContent("Draft");
    expect(links[1]).toHaveTextContent("Hall bench");
    expect(links[1]).not.toHaveTextContent("Draft");
  });
});

describe("ReadoutBar", () => {
  it("shows the big answer, the smaller figures and its actions, named for screen readers", () => {
    render(
      <ReadoutBar
        label="Your price"
        valueLabel="Price"
        value="$615.20"
        details={[
          { label: "Cost", value: "$430.64" },
          { label: "Profit", value: "$184.56" },
        ]}
      >
        <button type="button">Show the math</button>
      </ReadoutBar>,
    );
    const bar = screen.getByRole("region", { name: "Your price" });
    expect(within(bar).getByRole("status")).toHaveTextContent(
      "Price$615.20Cost$430.64Profit$184.56",
    );
    expect(within(bar).getByRole("button", { name: "Show the math" })).toBeInTheDocument();
    expect(bar).toHaveClass("bb-bar");
  });

  it("has no actions row when it has no children", () => {
    const { container } = render(<ReadoutBar label="Price" valueLabel="Price" value="$1.00" />);
    expect(container.querySelector(".bb-bar__actions")).toBeNull();
  });
});
