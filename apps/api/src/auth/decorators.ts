import { SetMetadata } from '@nestjs/common';
import type { Permission } from './permissions.js';

export const PUBLIC_KEY = 'chd:public';
export const PERMISSIONS_KEY = 'chd:permissions';

/** Skip authentication for this route. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export const ACCOUNT_SETUP_KEY = 'chd:allow-pending-account-setup';

/**
 * Reachable while the signed-in user still has to change their password or
 * . (every other route answers 403
 * password_change_required / two_factor_setup_required).
 */
export const AllowPendingAccountSetup = () => SetMetadata(ACCOUNT_SETUP_KEY, true);

/** Require all listed permissions. */
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
