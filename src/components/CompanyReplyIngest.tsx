"use client";

import { useState } from "react";
import { runAllocationAgent } from "@/app/actions/officer";
import { Field } from "./ui";

interface CompanyOption { id: string; name: string }

export function CompanyReplyIngest({ companies }: { companies: CompanyOption[] }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>Simulate / Ingest Company Reply</button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="company-reply-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="eyebrow">Recruiter reply · human approval required</p>
                <h2 id="company-reply-title" className="mt-1 font-display text-xl font-bold">Propose a drive slot</h2>
              </div>
              <button type="button" className="btn" onClick={() => setOpen(false)}>Close</button>
            </div>
            <p className="mt-2 text-sm text-ink-2">Paste the raw email. The parser extracts role, dates, student capacity, and rounds, then checks the tenant drive calendar. It never publishes a drive.</p>
            <form action={runAllocationAgent} className="mt-4 space-y-3">
              <Field label="Company"><select name="company" className="input" required defaultValue=""><option value="" disabled>Select company</option>{companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}</select></Field>
              <Field label="Raw recruiter email"><textarea name="reply" rows={8} className="input" placeholder="We can visit Dec 16 for 120 students for backend roles. Rounds: online test, technical interview, HR." required minLength={10} maxLength={3000} /></Field>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
                <button className="btn btn-primary">Parse &amp; add slot proposal to Approvals</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
