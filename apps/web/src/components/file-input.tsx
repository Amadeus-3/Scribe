'use client';

import { useState } from 'react';
import { inputClass } from '@/components/ui';
import { uploadProblem } from '@/lib/upload-check';

/** A file field that refuses a file the server would refuse, before sending it. */
export function FileInput({
  name,
  accept,
  maxBytes,
  required = false,
}: {
  name: string;
  accept: string;
  maxBytes: number;
  required?: boolean;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <>
      <input
        id={name}
        name={name}
        type="file"
        accept={accept}
        required={required}
        aria-invalid={problem !== null}
        aria-describedby={problem ? `${name}-problem` : undefined}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          const found = file ? uploadProblem(file, maxBytes) : null;
          // The browser does not send a form with an invalid field.
          event.currentTarget.setCustomValidity(found ?? '');
          setProblem(found);
        }}
        className={inputClass}
      />
      {problem ? (
        <span id={`${name}-problem`} role="alert" className="text-xs leading-5 text-danger">
          {problem}
        </span>
      ) : null}
    </>
  );
}
