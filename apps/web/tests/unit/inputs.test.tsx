import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Field, MoneyInput, NumberInput, PillGroup } from "@/ui";

describe("MoneyInput", () => {
  it("shows a dollar sign and asks for the number pad", () => {
    render(<MoneyInput label="Materials" />);
    const input = screen.getByLabelText("Materials");
    expect(input).toHaveAttribute("inputmode", "decimal");
    expect(screen.getByText("$")).toBeInTheDocument();
  });

  it("hands back exactly what was typed and never formats it", async () => {
    const seen: string[] = [];
    function Harness() {
      const [v, setV] = useState("");
      return (
        <MoneyInput
          label="Materials"
          value={v}
          onValueChange={(next) => {
            seen.push(next);
            setV(next);
          }}
        />
      );
    }
    render(<Harness />);
    const input = screen.getByLabelText("Materials");
    await userEvent.type(input, "1250.5x");
    expect(seen.at(-1)).toBe("1250.5x");
    expect(typeof seen.at(-1)).toBe("string");
    expect(input).toHaveValue("1250.5x");
  });

  it("leaves a value like 1000 without a comma or cents", () => {
    render(<MoneyInput label="Price" defaultValue="1000" />);
    expect(screen.getByLabelText("Price")).toHaveValue("1000");
  });
});

describe("NumberInput", () => {
  it("shows the suffix and gives back a string", async () => {
    const onValueChange = vi.fn();
    render(<NumberInput label="Share" suffix="%" onValueChange={onValueChange} />);
    expect(screen.getByText("%")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Share"), "5");
    expect(onValueChange).toHaveBeenLastCalledWith("5");
  });
});

describe("Field", () => {
  it("ties the label, help and error text to the control", () => {
    render(
      <Field label="Job name" help="A short name." error="Give the job a name.">
        {(control) => <input {...control} />}
      </Field>,
    );
    const input = screen.getByLabelText("Job name");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const described = (input.getAttribute("aria-describedby") ?? "").split(" ");
    expect(described).toHaveLength(2);
    const text = described.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(text).toContain("A short name.");
    expect(text).toContain("Give the job a name.");
  });

  it("does not mark a control invalid without an error", () => {
    render(<Field label="Name">{(control) => <input {...control} />}</Field>);
    const input = screen.getByLabelText("Name");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-describedby");
  });
});

describe("PillGroup", () => {
  const options = [
    { value: "a", label: "By the hour" },
    { value: "b", label: "Fixed price" },
    { value: "c", label: "Cost plus" },
  ];

  it("is a named group of radios", () => {
    render(<PillGroup legend="How do you charge?" options={options} defaultValue="a" />);
    expect(screen.getByRole("group", { name: "How do you charge?" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByLabelText("By the hour")).toBeChecked();
  });

  it("moves with the arrow keys and reports the choice", async () => {
    const onValueChange = vi.fn();
    render(
      <PillGroup
        legend="How do you charge?"
        options={options}
        defaultValue="a"
        onValueChange={onValueChange}
      />,
    );
    await userEvent.tab();
    expect(screen.getByLabelText("By the hour")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByLabelText("Fixed price")).toBeChecked();
    expect(onValueChange).toHaveBeenLastCalledWith("b");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByLabelText("Cost plus")).toBeChecked();
  });

  it("works when the parent holds the value", async () => {
    function Harness() {
      const [v, setV] = useState("a");
      return <PillGroup legend="Pick" options={options} value={v} onValueChange={setV} />;
    }
    render(<Harness />);
    await userEvent.click(screen.getByLabelText("Cost plus"));
    expect(screen.getByLabelText("Cost plus")).toBeChecked();
    expect(screen.getByLabelText("By the hour")).not.toBeChecked();
  });
});
