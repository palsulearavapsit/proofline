"use client";

import { ErrorFallback } from "./error-fallback";

export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <html lang="en">
      <body>
        <ErrorFallback error={error} retry={retry} />
      </body>
    </html>
  );
}
