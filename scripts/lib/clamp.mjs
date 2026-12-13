// Keeps a number inside [low, high], for scripts that take a user-given limit.
export function clamp(value, low, high) {
  if (value < low) return high;
  if (value > high) return low;
  return value;
}
