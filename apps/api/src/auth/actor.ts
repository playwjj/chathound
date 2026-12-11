import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { WILDCARD } from './permissions.js';

/** Who is making the request: a signed-in agent, an API token, or the system (automation, AI). */
export interface Actor {
  kind: 'user' | 'token' | 'system';
  id: string;
  name: string;
  userId: string | null;
  permissions: string[];
  /** Stores this actor may see; null = all. */
  storeIds?: string[] | null;
  sessionId?: string;
  mustChangePassword?: boolean;
  /** Two-factor sign-in is required and this user has not set it up yet. */
  twoFactorSetupRequired?: boolean;
  ip: string | null;
}

export const SYSTEM_ACTOR: Actor = {
  kind: 'system',
  id: 'system',
  name: 'system',
  userId: null,
  permissions: [WILDCARD],
  ip: null,
};

export function can(actor: Actor, permission: string): boolean {
  return actor.permissions.includes(WILDCARD) || actor.permissions.includes(permission);
}

export type AuthedRequest = Request & { actor?: Actor };

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.actor) throw new Error('No actor on request');
  return req.actor;
});

export function clientIp(req: Request): string | null {
  return req.ip ?? req.socket?.remoteAddress ?? null;
}
