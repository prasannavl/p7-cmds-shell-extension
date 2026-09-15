import Gdk from "gi://Gdk";
import {
  acceleratorsEqual as compareAccelerators,
  createAcceleratorKeyNormalizer,
} from "../common/config.js";

export const normalizeAcceleratorKey = createAcceleratorKeyNormalizer(
  Gdk,
  Gdk.keyval_to_lower,
);

export function acceleratorsEqual(left, right) {
  return compareAccelerators(left, right, normalizeAcceleratorKey);
}
