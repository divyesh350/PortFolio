"use client";

import { useActionState } from "react";

import {
  loginAction,
  type AuthActionResult,
} from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const initialState: AuthActionResult | null = null;

export function LoginForm() {
  const [state, formAction, isPending] = useActionState(
    loginAction,
    initialState,
  );

  return (
    <form action={formAction} className="mx-auto w-full max-w-md space-y-4">
      <input type="hidden" name="ip" value="client" />
      <div>
        <label htmlFor="email" className="mb-1 block text-sm text-mute">
          Email
        </label>
        <Input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="username"
        />
      </div>
      <div>
        <label htmlFor="password" className="mb-1 block text-sm text-mute">
          Password
        </label>
        <Input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
        />
      </div>
      {state?.message ? (
        <p className="text-sm text-red" role="alert">
          {state.message}
        </p>
      ) : null}
      <Button
        type="submit"
        variant="primary"
        className="w-full"
        disabled={isPending}
      >
        {isPending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
