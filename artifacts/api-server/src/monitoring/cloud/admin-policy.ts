export const ADMIN_STATUS_ROLE = 'staging-status-reader';
export const ADMIN_ASSURANCE = '2';

// Only call this for the signed ID token from the independent operator client.
export function allowsAdminStatus(claims: Record<string, unknown>) {
  const roles = claims.sigil_operator_roles;
  return claims.acr === ADMIN_ASSURANCE && Array.isArray(roles) && roles.length <= 32 &&
    roles.every(role => typeof role === 'string') && roles.includes(ADMIN_STATUS_ROLE);
}
