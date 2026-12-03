export type Role = 'user' | 'super_user' | 'team' | 'admin';
export interface Me { id: string; email: string; role: Role; tier: string; credit_balance: number }
export interface Tag { id: string; kind: 'action_type' | 'style'; name: string; grp: string }
export interface UserRow { id: string; email: string; role: Role; tier: string; contributions?: number }

export const ROLE_NAMES: Record<Role, string> = { user: 'Regular user', super_user: 'Super user', team: 'Team member', admin: 'Admin' };
export const TIER_NAMES: Record<string, string> = { student_film: 'Student Film', indie: 'Indie', blockbuster: 'Blockbuster' };

/** Calls the API and returns its JSON, throwing the server's message on failure. */
export async function api<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Something went wrong. Try again.');
  return data;
}
