"use client";

import { useState } from "react";
import {
  BigNumber,
  Button,
  ButtonRow,
  Card,
  Checklist,
  EmptyState,
  LinkList,
  Field,
  MoneyInput,
  Notice,
  NumberInput,
  PageHeader,
  PickList,
  PillGroup,
  ReadoutBar,
  ReorderList,
  Rows,
  Select,
  Sheet,
  StatusChip,
  StickyReadout,
  TextArea,
  TextInput,
  Toast,
  Working,
} from "@/ui";
import { KitSyncDemo } from "./KitSyncDemo";

const STEPS = [
  { label: "Overhead per year", formula: "$1,100 a month x 12 months", value: "$13,200" },
  { label: "Billable hours", formula: "48 weeks x 40 hours x 50%", value: "960 hours" },
  { label: "Shop rate", formula: "($13,200 + $55,000) / 960 hours", value: "$71.04 an hour" },
];

/** Every UI kit component in every state. Builders and tests use this page. */
export function KitDemo() {
  const [money, setMoney] = useState("1250.5");
  const [pill, setPill] = useState("hourly");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [toast, setToast] = useState<{
    tone: "neutral" | "success" | "error";
    text: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [stages, setStages] = useState(["Design", "Milling", "Finish"]);

  return (
    <main id="main" tabIndex={-1} className="page">
      <PageHeader
        title="UI kit"
        subtitle="Every piece, in every state."
        backHref="/"
        backLabel="Home"
        action={<Button variant="secondary">Action</Button>}
      />

      <StickyReadout label="Your price so far" value="$1,250.50" />

      <Card title="Buttons">
        <div className="bb-demo">
          <div className="bb-demo__row">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="quiet">Quiet</Button>
            <Button variant="danger">Danger</Button>
          </div>
          <div className="bb-demo__row">
            <Button disabled>Disabled</Button>
            <Button
              loading={loading}
              onClick={() => {
                setLoading(true);
                window.setTimeout(() => setLoading(false), 1500);
              }}
            >
              {loading ? "Saving" : "Tap to save"}
            </Button>
            <Button loading>Loading</Button>
          </div>
          <Button block>Full width</Button>
          <ButtonRow>
            <Button variant="secondary">Edit</Button>
            <Button variant="secondary">Archive</Button>
          </ButtonRow>
        </div>
      </Card>

      <Card title="Fields">
        <div className="bb-demo">
          <TextInput
            label="Customer"
            help="A name you will know it by."
            placeholder="Maple Street"
          />
          <TextInput label="Job name" error="Give the job a name." defaultValue="" />
          <MoneyInput
            label="Materials"
            help="What you paid for wood and hardware."
            value={money}
            onValueChange={setMoney}
          />
          <MoneyInput label="Delivery" error="Use numbers only." defaultValue="12x" />
          <NumberInput label="Share you can bill" suffix="%" defaultValue="50" />
          <NumberInput label="Hours" suffix="hrs" help="Your best guess is fine." />
          <Select
            label="Wood"
            placeholder="Pick one"
            options={[
              { value: "oak", label: "Red oak" },
              { value: "maple", label: "Hard maple" },
              { value: "walnut", label: "Black walnut", disabled: true },
            ]}
          />
          <Select
            label="Finish"
            error="Pick a finish."
            placeholder="Pick one"
            options={[{ value: "oil", label: "Oil" }]}
          />
          <Field
            label="Anything you build yourself"
            help="Field ties a label, help and errors to any control."
          >
            {(control) => (
              <span className="bb-ctl">
                <input {...control} type="text" />
              </span>
            )}
          </Field>
          <TextInput label="Disabled" disabled defaultValue="Cannot change" />
          <TextArea label="Note" help="Only you see this." placeholder="Likes oak" />
          <TextArea
            label="Note with a problem"
            error="Keep it under 2000 characters."
            defaultValue="Too long"
          />
        </div>
      </Card>

      <Card title="Pills">
        <div className="bb-demo">
          <PillGroup
            legend="How do you charge?"
            value={pill}
            onValueChange={setPill}
            options={[
              { value: "hourly", label: "By the hour" },
              { value: "fixed", label: "Fixed price" },
              { value: "cost", label: "Cost plus" },
            ]}
          />
          <PillGroup
            legend="Stacked, with an error"
            stack
            error="Pick one."
            options={[
              { value: "a", label: "Pick up at the shop" },
              { value: "b", label: "Deliver", disabled: true },
            ]}
          />
        </div>
      </Card>

      <Card title="Reorder list">
        <ReorderList
          items={stages}
          itemKey={(s) => s}
          itemLabel={(s) => s}
          onMove={(from, to) =>
            setStages((list) => {
              const next = [...list];
              const [moved] = next.splice(from, 1);
              next.splice(to, 0, moved!);
              return next;
            })
          }
          onRemove={(i) => setStages((list) => list.filter((_, at) => at !== i))}
        >
          {(stage) => <strong>{stage}</strong>}
        </ReorderList>
      </Card>

      <Card title="Pick list">
        <PickList
          label="Customers"
          onPick={() => undefined}
          items={[
            { id: "1", label: "Maple Street Dental", detail: "front.desk@example.com" },
            { id: "2", label: "Cedar Hollow Farm" },
          ]}
        />
      </Card>

      <Card title="Checklist">
        <Checklist
          items={[
            { label: "Set your shop rate", href: "/kit", done: true },
            {
              label: "Add a kind of job",
              href: "/kit",
              help: "Like a dining table or a bookshelf.",
            },
          ]}
        />
      </Card>

      <Card title="Status chips">
        <div className="bb-demo__row">
          <StatusChip>Draft</StatusChip>
          <StatusChip tone="info">Sent</StatusChip>
          <StatusChip tone="good">Approved</StatusChip>
          <StatusChip tone="warn">Expired</StatusChip>
          <StatusChip tone="danger">Declined</StatusChip>
        </div>
      </Card>

      <Card title="Link list">
        <LinkList
          label="Quotes"
          items={[
            {
              id: "1",
              href: "/kit",
              label: "Walnut dining table",
              detail: "Maple Street Dental",
              aside: (
                <>
                  <StatusChip>Draft</StatusChip>
                  <span>$615.20</span>
                </>
              ),
            },
            { id: "2", href: "/kit", label: "Hall bench" },
          ]}
        />
      </Card>

      <Card title="Numbers" dark>
        <div className="bb-demo">
          <BigNumber label="Your shop rate" value="$71.04" note="an hour" />
          <BigNumber label="This job paid" value="$38.20" tone="warn" note="below your rate" />
          <BigNumber label="This job paid" value="$92.10" tone="good" />
          <BigNumber label="Nothing yet" value="-" />
        </div>
      </Card>

      <Card title="Rows and working">
        <div className="bb-demo">
          <Rows
            rows={[
              { label: "Overhead per hour", value: "$13.75" },
              { label: "Pay per hour", value: "$57.29" },
              { label: "Billable hours per year", value: "960" },
            ]}
          />
          <Working steps={STEPS} />
          <Working steps={STEPS} defaultOpen title="Open to start with" />
        </div>
      </Card>

      <Card title="Notices">
        <div className="bb-demo">
          <Notice tone="info" title="Good to know">
            Your quote is saved as you type.
          </Notice>
          <Notice tone="success" title="Saved">
            The quote is ready to send.
          </Notice>
          <Notice tone="warning" title="Check this">
            The price is below your cost.
          </Notice>
          <Notice tone="error" title="That did not work">
            We could not save. Try again.
          </Notice>
        </div>
      </Card>

      <EmptyState title="No quotes yet" action={<Button>Start a quote</Button>}>
        Your quotes will be listed here.
      </EmptyState>

      <Card title="Toast and sheet">
        <div className="bb-demo__row">
          <Button variant="secondary" onClick={() => setToast({ tone: "success", text: "Saved." })}>
            Show a toast
          </Button>
          <Button
            variant="secondary"
            onClick={() => setToast({ tone: "error", text: "That did not save." })}
          >
            Show an error toast
          </Button>
          <Button onClick={() => setSheetOpen(true)}>Open a sheet</Button>
        </div>
      </Card>

      <KitSyncDemo />

      <Toast
        open={toast !== null}
        tone={toast?.tone}
        message={toast?.text ?? ""}
        onClose={() => setToast(null)}
      />

      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="Add a cost">
        <MoneyInput label="Amount" />
        <Button block onClick={() => setSheetOpen(false)}>
          Add cost
        </Button>
      </Sheet>

      <ReadoutBar
        label="Your price"
        valueLabel="Price"
        value="$615.20"
        details={[
          { label: "Cost", value: "$430.64" },
          { label: "Profit", value: "$184.56" },
        ]}
      >
        <span className="bb-bar__status">Saved</span>
        <Button variant="secondary">Show the math</Button>
      </ReadoutBar>
    </main>
  );
}
