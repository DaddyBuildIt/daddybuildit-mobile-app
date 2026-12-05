"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, EmptyState, Notice, PickList, TextInput, Toast } from "@/ui";
import { apiGet } from "@/lib/api-client";
import type { CustomerView } from "@/lib/customers";
import { CustomerEditor } from "./CustomerEditor";

const LIMIT = 100;

type Editing = { customer: CustomerView | null } | null;

export function CustomersManager({ initial }: { initial: CustomerView[] }) {
  const [customers, setCustomers] = useState(initial);
  const [q, setQ] = useState("");
  const [problem, setProblem] = useState<string>();
  const [editing, setEditing] = useState<Editing>(null);
  const [toast, setToast] = useState<string>();
  const latest = useRef(0);
  const started = useRef(false);

  const load = useCallback(async (query: string) => {
    const mine = ++latest.current;
    const path = `/api/v1/customers?limit=${LIMIT}${query ? `&q=${encodeURIComponent(query)}` : ""}`;
    const res = await apiGet<{ customers: CustomerView[] }>(path);
    if (mine !== latest.current) return; // a newer search is on its way
    if (res.ok) {
      setCustomers(res.data.customers);
      setProblem(undefined);
    } else {
      setProblem(res.error.message);
    }
  }, []);

  // Search a moment after the last key, so each letter does not make a call.
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      return;
    }
    const timer = window.setTimeout(() => void load(q.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [q, load]);

  const searching = q.trim() !== "";

  return (
    <>
      <Button block onClick={() => setEditing({ customer: null })}>
        Add a customer
      </Button>

      <TextInput
        label="Find a customer"
        type="search"
        name="search"
        placeholder="Start typing a name"
        value={q}
        onValueChange={setQ}
        autoComplete="off"
      />

      {problem ? <Notice tone="error">{problem}</Notice> : null}

      {customers.length === 0 && !problem ? (
        searching ? (
          <EmptyState title="No one by that name">Check the spelling, or add them.</EmptyState>
        ) : (
          <EmptyState title="No customers yet">
            Add the people you quote for. You can pick them when you start a quote.
          </EmptyState>
        )
      ) : (
        <Card title={searching ? "Matches" : "Your customers"}>
          <div className="stack">
            <PickList
              label="Customers"
              items={customers.map((c) => ({
                id: c.id,
                label: c.name,
                detail: c.email ?? c.phone ?? undefined,
              }))}
              onPick={(id) => setEditing({ customer: customers.find((c) => c.id === id) ?? null })}
            />
            {customers.length >= LIMIT ? (
              <p className="bb-help">Showing the first {LIMIT}. Type a name to narrow it down.</p>
            ) : null}
          </div>
        </Card>
      )}

      {editing ? (
        <CustomerEditor
          key={editing.customer?.id ?? "new"}
          customer={editing.customer}
          onClose={() => setEditing(null)}
          onDone={(message) => {
            setEditing(null);
            setToast(message);
            void load(q.trim());
          }}
        />
      ) : null}

      <Toast
        open={toast !== undefined}
        tone="success"
        message={toast ?? ""}
        onClose={() => setToast(undefined)}
      />
    </>
  );
}
