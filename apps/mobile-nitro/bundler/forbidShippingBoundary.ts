import { createForbidShippingBoundaryPlugin } from "../../../scripts/lib/shippingBoundary.ts";

export default function forbidShippingBoundary() {
  return createForbidShippingBoundaryPlugin();
}
