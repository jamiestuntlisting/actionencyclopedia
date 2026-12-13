export type Role = 'user' | 'super_user' | 'team' | 'admin';

export interface Env {
  DB: D1Database;
  SHOTS: R2Bucket;
  ADMIN_EMAILS?: string;
  DEV_LOGIN_LINKS?: string;
  PREVIEW_KEY?: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** The daily collector's password for the private interface. */
  COLLECTOR_KEY?: string;
  YOUTUBE_API_KEY?: string;
  VIMEO_TOKEN?: string;
  /** For writing the plain words under the stills of a breakdown. */
  ANTHROPIC_API_KEY?: string;
}

export interface User {
  id: string;
  email: string;
  role: Role;
  tier: 'student_film' | 'indie' | 'blockbuster';
  credit_balance: number;
}

export type AppEnv = { Bindings: Env; Variables: { user: User | null } };

const RANK: Record<Role, number> = { user: 0, super_user: 1, team: 2, admin: 3 };
export const ROLES = Object.keys(RANK) as Role[];
export const hasRole = (user: User | null, min: Role) => !!user && RANK[user.role] >= RANK[min];
export const now = () => Math.floor(Date.now() / 1000);
