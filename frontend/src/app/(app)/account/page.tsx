'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { Button, Card, ErrorMessage, Notice, Spinner, TextInput } from '@/components/ui';
import { api, ApiError, formatBytes, formatDate } from '@/lib/api';
import type { Account } from '@/lib/types';

function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next.length < 10) return setError('New password must be at least 10 characters.');
    setBusy(true);
    try {
      await api.changePassword(current, next);
      setDone(true);
      setCurrent('');
      setNext('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the password.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-3">
        <h2 className="text-base font-semibold">Change password</h2>
        <TextInput id="current" label="Current password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <TextInput id="new" label="New password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <ErrorMessage message={error} />
        {done && <Notice tone="success">Password changed. Other devices have been logged out.</Notice>}
        <Button type="submit" disabled={busy || !current || !next}>
          {busy ? 'Saving…' : 'Change password'}
        </Button>
      </form>
    </Card>
  );
}

function DeleteAccount() {
  const router = useRouter();
  const { setUser } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.deleteAccount(password);
      setUser(null);
      router.replace('/signup');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the account.');
      setBusy(false);
    }
  }

  return (
    <Card className="border-red-200">
      <form onSubmit={submit} className="space-y-3">
        <h2 className="text-base font-semibold text-red-800">Delete account</h2>
        <p className="text-sm text-slate-600">
          Permanently deletes your account, every document and version, extracted text, search index, conversations and sessions. This cannot be undone.
        </p>
        <TextInput id="delete-password" label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <TextInput id="delete-confirm" label='Type "DELETE" to confirm' value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <ErrorMessage message={error} />
        <Button type="submit" variant="danger" disabled={busy || !password || confirm !== 'DELETE'}>
          {busy ? 'Deleting…' : 'Delete my account'}
        </Button>
      </form>
    </Card>
  );
}

export default function AccountPage() {
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .account()
      .then(({ account }) => setAccount(account))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load your account.'));
  }, []);

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <h1 className="text-xl font-semibold">Account</h1>
      <Card>
        <ErrorMessage message={error} />
        {!account && !error && <Spinner label="Loading…" />}
        {account && (
          <dl className="grid grid-cols-2 gap-y-2 text-sm">
            <dt className="text-slate-500">Email</dt>
            <dd className="truncate">{account.email}</dd>
            <dt className="text-slate-500">Member since</dt>
            <dd>{formatDate(account.createdAt)}</dd>
            <dt className="text-slate-500">Documents</dt>
            <dd>{account.documents}</dd>
            <dt className="text-slate-500">Storage used</dt>
            <dd>{formatBytes(account.storageBytes)}</dd>
            <dt className="text-slate-500">Conversations</dt>
            <dd>{account.conversations}</dd>
          </dl>
        )}
      </Card>
      <ChangePassword />
      <DeleteAccount />
    </div>
  );
}
