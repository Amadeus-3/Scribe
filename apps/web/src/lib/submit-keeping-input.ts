import { startTransition, type FormEvent } from 'react';

/**
 * Submit handler for `useActionState`. With `<form action>` React clears every
 * field afterwards, even when the action failed, and people lose what they typed.
 */
export function submitKeepingInput(action: (formData: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { submitter } = event.nativeEvent as SubmitEvent;
    const formData = new FormData(event.currentTarget, submitter);
    startTransition(() => action(formData));
  };
}
