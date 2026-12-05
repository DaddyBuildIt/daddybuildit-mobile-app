"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Notice, TextInput } from "@/ui";
import { apiPost, type ApiFailure } from "@/lib/api-client";

/** Seconds before "Send a new code" can be pressed again. */
const RESEND_WAIT = 30;

type Step = "email" | "code";

const EMAIL_ID = "sign-in-email";
const CODE_ID = "sign-in-code";

function focusField(id: string) {
  document.getElementById(id)?.focus();
}

export function SignInForm({ next }: { next: string }) {
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [emailError, setEmailError] = useState<string>();
  const [codeError, setCodeError] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [info, setInfo] = useState<string>();
  const [busy, setBusy] = useState(false);
  // When "Send a new code" opens again, and the clock the countdown is shown from.
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const shownStep = useRef<Step>("email");
  const router = useRouter();

  useEffect(() => {
    if (resendAt === 0) return;
    const t = window.setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= resendAt) window.clearInterval(t);
    }, 1000);
    return () => window.clearInterval(t);
  }, [resendAt]);

  // Move to the field of the new step (but not on first load, so Tab still starts at the top).
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    focusField(step === "code" ? CODE_ID : EMAIL_ID);
  }, [step]);

  function show(error: ApiFailure, field: "email" | "code") {
    const fieldMessage = error.fields?.[field];
    if (fieldMessage) {
      if (field === "email") setEmailError(fieldMessage);
      else setCodeError(fieldMessage);
    } else {
      setProblem(error.message);
    }
  }

  async function sendCode(again: boolean) {
    setBusy(true);
    setProblem(undefined);
    setInfo(undefined);
    setEmailError(undefined);
    setCodeError(undefined);
    const result = await apiPost<{ message: string }>("/api/v1/auth/request-code", { email });
    setBusy(false);
    if (!result.ok) {
      show(result.error, "email");
      return;
    }
    const sentAt = Date.now();
    setNow(sentAt);
    setResendAt(sentAt + RESEND_WAIT * 1000);
    setCode("");
    if (again) setInfo("We sent a new code. Use the newest email.");
    setStep("code");
  }

  async function onEmail(e: FormEvent) {
    e.preventDefault();
    await sendCode(false);
  }

  async function onCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(undefined);
    setInfo(undefined);
    setCodeError(undefined);
    const result = await apiPost<{ signedIn: true; hasShop: boolean }>("/api/v1/auth/verify-code", {
      email,
      code,
    });
    if (!result.ok) {
      setBusy(false);
      show(result.error, "code");
      focusField(CODE_ID);
      return;
    }
    const target = result.data.hasShop
      ? next
      : next === "/app"
        ? "/welcome"
        : `/welcome?next=${encodeURIComponent(next)}`;
    router.replace(target);
  }

  function differentEmail() {
    setStep("email");
    setCode("");
    setCodeError(undefined);
    setProblem(undefined);
    setInfo(undefined);
  }

  if (step === "email") {
    return (
      <form className="stack" onSubmit={onEmail} noValidate>
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        <TextInput
          id={EMAIL_ID}
          label="Your email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          name="email"
          value={email}
          onValueChange={setEmail}
          error={emailError}
          required
        />
        <Button type="submit" block loading={busy}>
          Send me a code
        </Button>
      </form>
    );
  }

  return (
    <form className="stack" onSubmit={onCode} noValidate>
      <Notice tone="info" title="Check your email.">
        We sent a 6-number code to <strong className="bb-break">{email}</strong>. It works for 10
        minutes.
      </Notice>
      {info ? <Notice tone="success">{info}</Notice> : null}
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <TextInput
        id={CODE_ID}
        label="6-number code"
        inputMode="numeric"
        autoComplete="one-time-code"
        name="code"
        value={code}
        onValueChange={setCode}
        error={codeError}
        required
      />
      <Button type="submit" block loading={busy}>
        Sign in
      </Button>
      <div className="stack">
        <Button
          variant="secondary"
          block
          disabled={busy || wait > 0}
          onClick={() => void sendCode(true)}
        >
          Send a new code
        </Button>
        {wait > 0 ? <p className="bb-help">You can ask for a new code in {wait} seconds.</p> : null}
        <Button variant="quiet" block onClick={differentEmail} disabled={busy}>
          Use a different email
        </Button>
      </div>
    </form>
  );
}
