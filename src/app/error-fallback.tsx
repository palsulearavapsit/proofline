"use client";

import Link from "next/link";
import { useEffect } from "react";

export function ErrorFallback({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f7f9f6] px-5 py-12">
      <section role="alert" className="w-full max-w-lg rounded-2xl border border-[#e4e9e3] bg-white p-7 shadow-sm">
        <p className="text-xs font-bold uppercase tracking-[0.15em] text-[#0b7a4b]">Proofline</p>
        <h1 className="mt-3 font-display text-2xl font-bold tracking-tight">We couldn’t load this page</h1>
        <p className="mt-2 text-sm leading-6 text-ink-2">
          Something went wrong while loading your workspace. Try again, or return to sign in.
        </p>
        {error.digest && <p className="mt-3 font-mono text-xs text-ink-2">Reference: {error.digest}</p>}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary" onClick={retry}>Try again</button>
          <Link className="btn" href="/login">Back to Login</Link>
        </div>
      </section>
    </main>
  );
}
