'use client';

// Unknown or mistyped addresses get a "page not found" screen instead of the sign-in form.
import { NotFoundScreen } from '@supplyline/core/screens';

export default function NotFound() {
  return <NotFoundScreen />;
}
