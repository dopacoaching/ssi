import type { KeyboardEvent } from 'react';

// Attach as a <form>'s onKeyDown to stop Enter in a text/number/select field
// from submitting the form, so only clicking the submit button saves. Used on
// bulk-entry grids, where an accidental Enter would save every filled row.
export function blockEnterSubmit(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key !== 'Enter') return;
  const el = e.target as HTMLElement;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'BUTTON') return;
  if (el instanceof HTMLInputElement && ['submit', 'button', 'reset', 'checkbox', 'radio'].includes(el.type)) return;
  e.preventDefault();
}
