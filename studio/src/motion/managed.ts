/** Family deployment: the operator wires one AI provider (Bifrost) on the server and hides everything that needs other
 * providers/accounts. Set at build time (VITE_OM_MANAGED=1 in the Dockerfile); off for upstream builds. */
export const MANAGED = import.meta.env.VITE_OM_MANAGED === '1';
export const MANAGED_PROVIDER = 'bifrost';
