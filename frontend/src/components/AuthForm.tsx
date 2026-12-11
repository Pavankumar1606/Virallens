'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { useAuth } from './AuthProvider';
import { Button, Card, ErrorMessage, TextInput } from './ui';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const { user, loading, setUser } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const isSignup = mode === 'signup';

  useEffect(() => {
    if (!loading && user) router.replace('/');
  }, [loading, user, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (isSignup && password.length < 10) {
      setError('Password must be at least 10 characters.');
      return;
    }
    setSubmitting(true);
    try {
      const { user } = isSignup ? await api.signup(email, password) : await api.login(email, password);
      setUser(user);
      router.replace('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-1 text-center text-2xl font-semibold">ViralLens</h1>
        <p className="mb-6 text-center text-sm text-slate-600">Chat with your documents, with sources for every answer.</p>
        <Card>
          <form onSubmit={submit} className="space-y-4" noValidate>
            <h2 className="text-lg font-medium">{isSignup ? 'Create an account' : 'Log in'}</h2>
            <TextInput id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <TextInput
              id="password"
              label="Password"
              type="password"
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              required
              minLength={isSignup ? 10 : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {isSignup && <p className="text-xs text-slate-500">At least 10 characters.</p>}
            <ErrorMessage message={error} />
            <Button type="submit" className="w-full" disabled={submitting || !email || !password}>
              {submitting ? 'Please wait…' : isSignup ? 'Sign up' : 'Log in'}
            </Button>
          </form>
        </Card>
        <p className="mt-4 text-center text-sm text-slate-600">
          {isSignup ? 'Already have an account? ' : 'New here? '}
          <Link href={isSignup ? '/login' : '/signup'} className="font-medium text-slate-900 underline">
            {isSignup ? 'Log in' : 'Create an account'}
          </Link>
        </p>
      </div>
    </main>
  );
}
