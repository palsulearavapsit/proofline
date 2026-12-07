"use client";

import { useState } from "react";
import { ingestLiveJD } from "@/app/actions/market";
import { Field } from "./ui";

interface CompanyOption { id: string; name: string }

export function IngestLiveJD({ companies }: { companies: CompanyOption[] }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>Ingest Live JD</button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="live-jd-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="eyebrow">Live job demand</p>
                <h2 id="live-jd-title" className="mt-1 font-display text-xl font-bold">Ingest a job description</h2>
              </div>
              <button type="button" className="btn" onClick={() => setOpen(false)}>Close</button>
            </div>
            <p className="mt-2 text-sm text-ink-2">Skills are matched deterministically to Proofline&rsquo;s taxonomy. Demand and the cohort gap update on save; workshop ideas wait in the officer approval queue.</p>
            <form action={ingestLiveJD} className="mt-4 space-y-3">
              <Field label="Company"><select name="company" className="input"><option value="">Market-wide (no company)</option>{companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}</select></Field>
              <Field label="Role title"><input name="title" className="input" placeholder="e.g. Backend Engineer" required maxLength={120} /></Field>
              <Field label="Job description"><textarea name="text" rows={9} className="input" placeholder="Paste the live job description…" required minLength={30} maxLength={8000} /></Field>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
                <button className="btn btn-primary">Normalize skills &amp; update demand</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
