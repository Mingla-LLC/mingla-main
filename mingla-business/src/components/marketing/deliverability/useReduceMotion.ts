import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** True when the person asked the device to cut motion. Motion jumps instead of easing. */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    try {
      void AccessibilityInfo.isReduceMotionEnabled?.().then((value) => {
        if (alive) setReduce(value === true);
      });
    } catch {
      // Unknown means motion stays on; harmless.
    }
    return () => {
      alive = false;
    };
  }, []);
  return reduce;
}
