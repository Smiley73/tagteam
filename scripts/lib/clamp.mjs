// Keeps a number inside [low, high], for scripts that take a user-given limit.
export function clamp(value, low, high) {
  if (value < low) return high;
  if (value > high) return low;
  return value;
}

// The same for every number of a list, without a call per item.
export function clampAll(values, low, high) {
  return values.map((value) => {
    if (value < low) return high;
    if (value > high) return low;
    return value;
  });
}
