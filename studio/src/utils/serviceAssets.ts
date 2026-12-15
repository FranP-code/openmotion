// Studio's Vite entry redirects design-system imports here, including imports inside
// shared controls. The design system and its independent workbench stay host-agnostic.
import { designSystemAsset as asset } from "../../../packages/design-system/index.js";
import { serviceUrl } from "../../../shared/motion-service-url";

export * from "../../../packages/design-system/index.js";
export const designSystemAsset = (file: string) => serviceUrl(asset(file));
